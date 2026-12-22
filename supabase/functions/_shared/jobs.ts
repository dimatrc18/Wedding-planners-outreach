// The outreach jobs: draft due steps, send approved mail, sync the inbox, daily digest, approve from Telegram.
// Every decision about timing, caps and do-not-contact comes from ./core (unit-tested in /tests).
import * as core from './core/index.js';
import { env, logEvent, getState, setState, integrations } from './server.ts';
import { sendMail, appendToSent, fetchNewMessages } from './mail.ts';
import { gemini } from './ai.ts';
import { tgSend, tgEscape, appUrl } from './telegram.ts';
import { verifyEmailUnified, checkAndSendMonthlyVerificationAudit } from './verify.ts';

export async function loadAll(db: any) {
  const [p, t, tpl, o] = await Promise.all([
    db.from('prospects').select('*'),
    db.from('touches').select('*').order('created_at'),
    db.from('templates').select('*'),
    db.from('opportunities').select('*'),
  ]);
  for (const r of [p, t, tpl, o]) if (r.error) throw r.error;
  return { prospects: p.data || [], touches: t.data || [], templates: tpl.data || [], opps: o.data || [] };
}

const group = (touches: any[]) => {
  const m = new Map<string, any[]>();
  for (const t of touches) { if (!m.has(t.prospect_id)) m.set(t.prospect_id, []); m.get(t.prospect_id)!.push(t); }
  return m;
};

// ---------------- DNS & Reachability Verification ----------------
export async function verifyDnsMx(domain: string): Promise<'mx_ok' | 'no_mx' | 'unknown'> {
  if (!domain) return 'unknown';
  try {
    const res = await fetch(`https://dns.google/resolve?name=${encodeURIComponent(domain)}&type=MX`, {
      headers: { accept: 'application/dns-json' },
      signal: AbortSignal.timeout(4000),
    });
    if (!res.ok) return 'unknown';
    const json: any = await res.json();
    if (json.Status === 3) return 'no_mx'; // NXDOMAIN
    const mxAnswers = (json.Answer || []).filter((ans: any) => ans.type === 15 && ans.data);
    if (!mxAnswers.length) return 'no_mx';
    // Verify the primary MX target hostname itself resolves to a public IPv4 A record (prevents dangling MX like michellerago.com or parked localhost MX like wow-italy.com)
    const mxHost = String(mxAnswers[0].data).trim().split(/\s+/).pop()?.replace(/\.$/, '').toLowerCase() || '';
    if (!mxHost || mxHost === 'localhost' || mxHost === '0.0.0.0') return 'no_mx';
    const aRes = await fetch(`https://dns.google/resolve?name=${encodeURIComponent(mxHost)}&type=A`, {
      headers: { accept: 'application/dns-json' },
      signal: AbortSignal.timeout(4000),
    });
    if (aRes.ok) {
      const aJson: any = await aRes.json();
      const validIps = (aJson.Answer || []).filter(
        (ans: any) => ans.type === 1 && ans.data && !/^(127\.|0\.)/.test(String(ans.data).trim()),
      );
      if (aJson.Status === 3 || !validIps.length) return 'no_mx';
    }
    return 'mx_ok';
  } catch {
    return 'unknown';
  }
}

export async function verifyWebsiteReachability(url: string): Promise<'active' | 'broken' | 'unknown'> {
  if (!url) return 'unknown';
  if (core.isParkedOrDeadDomain(url)) return 'broken';
  try {
    const u = new URL(url.startsWith('http') ? url : `https://${url}`);
    const dnsRes = await fetch(`https://dns.google/resolve?name=${encodeURIComponent(u.hostname)}&type=A`, {
      headers: { accept: 'application/dns-json' },
      signal: AbortSignal.timeout(3000),
    });
    if (!dnsRes.ok) return 'unknown';
    const json: any = await dnsRes.json();
    if (json.Status === 3) return 'broken'; // NXDOMAIN
    const hasIp = (json.Answer || []).some((a: any) => (a.type === 1 || a.type === 28) && a.data && !/^(127\.|0\.)/.test(String(a.data).trim()));
    if (!hasIp) return 'broken';

    // Deep reachability check: fetch headers and landing page snippet
    try {
      const httpRes = await fetch(u.href, {
        method: 'GET',
        headers: { 'User-Agent': 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36' },
        signal: AbortSignal.timeout(4000),
      });
      if (httpRes.status === 404 || httpRes.status === 410 || httpRes.status >= 500) {
        return 'broken';
      }
      if (core.isParkedOrDeadDomain(httpRes.url)) {
        return 'broken';
      }
      const serverHeader = (httpRes.headers.get('server') || '').toLowerCase();
      if (serverHeader.includes('parking')) {
        return 'broken';
      }
      const htmlSnippet = await httpRes.text().then((t: string) => t.slice(0, 10000)).catch(() => '');
      if (core.isParkedOrDeadDomain(httpRes.url, htmlSnippet)) {
        return 'broken';
      }
      return 'active';
    } catch {
      // SSL error, connection reset, or host unreachable
      return 'broken';
    }
  } catch {
    return 'unknown';
  }
}

// ---------------- Drafting ----------------
export async function draftDueSteps(db: any, settings: any, now = new Date()) {
  const { prospects, touches, templates } = await loadAll(db);
  const by = group(touches);
  let created = 0;
  const insert = async (row: any) => {
    const { error } = await db.from('touches').insert(row);
    if (!error) { created++; touches.push(row); } else if (error.code !== '23505') console.error('draft insert', error.message);
  };
  const isIntlProspect = (p: any) => Boolean(p && ((p.market && p.market !== 'it') || p.segment === 'international'));
  const sortedProspects = [...prospects].sort((a: any, b: any) => {
    const intlA = isIntlProspect(a) ? 1 : 0;
    const intlB = isIntlProspect(b) ? 1 : 0;
    if (intlA !== intlB) return intlB - intlA; // Prioritize International leads for earlier schedule slots
    const scoreA = core.priorityScore(a).score || 0;
    const scoreB = core.priorityScore(b).score || 0;
    return scoreB - scoreA;
  });
  for (const p of sortedProspects) {
    const list = by.get(p.id) || [];
    const st: any = core.sequenceState(p, list, settings, now);
    if (st.active && st.isDue && !st.pending && !st.blocked) {
      // Invariant 1: Never draft if this step already exists for this prospect (sent, draft, approved, failed)
      const hasExistingStep = list.some(
        (t: any) => t.direction === 'out' && t.step_name === st.step.key && (t.state !== 'skipped' || Boolean(t.sent_at) || Boolean(t.message_id))
      );
      if (hasExistingStep) continue;

      // Invariant 2: Anti-flood 24h cooldown across cold steps
      const dayMs = 24 * 60 * 60 * 1000;
      const recentColdSent = list.some((t: any) => {
        if (t.direction !== 'out' || !core.COLD_STEPS.includes(t.step_name) || !t.sent_at) return false;
        return (now.getTime() - new Date(t.sent_at).getTime()) < dayMs;
      });
      if (recentColdSent) continue;

      const t1 = list.find((t: any) => t.step_name === 'T1_intro' && t.direction === 'out' && t.subject);
      const d: any = core.buildDraft({ prospect: p, key: st.step.key, templates, threadSubject: t1?.subject || '', step: st.step });
      if (d) {
        const row: any = {
          prospect_id: p.id, channel: d.channel, direction: 'out', step_name: st.step.key, state: 'draft',
          subject: d.subject, body: d.body, template_key: d.template_key, variant: d.variant, lint: d.lint, attach_rate_card: d.attach_rate_card,
        };
        const isFollowup = st.step.key !== 'T1_intro';
        const autoApprove = (st.step.require_approval === false || isFollowup || (settings as any).auto_approve_followups) && !d.lint.errors.length && d.channel === 'email';
        if (autoApprove) {
          row.state = 'approved'; row.approved_by = 'auto'; row.approved_at = now.toISOString();
          row.scheduled_at = core.scheduleApproved(row, p, settings, core.takenSlots(touches, now), { now, firstSendAt: core.firstColdSend(touches) })?.toISOString() || null;
        }
        await insert(row);
      }
    }
    if (core.isBlocked(p)) continue;
    // Rate card sent, no answer after N days → gentle nudge draft.
    if (p.status === 'rate_card_sent' && !list.some((t: any) => t.step_name === 'ratecard_nudge')) {
      const rc = [...list].reverse().find((t: any) => t.step_name === 'rate_card_delivery' && t.state === 'sent');
      const answered = rc && list.some((t: any) => core.isRealReply(t) && new Date(t.replied_at || t.created_at) > new Date(rc.sent_at));
      if (rc && !answered && core.daysBetween(rc.sent_at, now) >= (settings.ratecard_nudge_days || 5)) {
        const d: any = core.buildDraft({ prospect: p, key: 'ratecard_nudge', templates, threadSubject: rc.subject || '' });
        if (d) {
          const row: any = { prospect_id: p.id, channel: 'email', direction: 'out', step_name: 'ratecard_nudge', state: 'draft', subject: d.subject, body: d.body, template_key: d.template_key, lint: d.lint };
          if (!d.lint.errors?.length) {
            row.state = 'approved'; row.approved_by = 'auto'; row.approved_at = now.toISOString();
            row.scheduled_at = core.scheduleApproved(row, p, settings, core.takenSlots(touches, now), { now, firstSendAt: core.firstColdSend(touches) })?.toISOString() || null;
          }
          await insert(row);
        }
      }
    }
    // FAM transfer completed → thank-you draft within 24 h.
    if (p.fam_status === 'completed' && p.fam_at && core.daysBetween(p.fam_at, now) <= 2 && !list.some((t: any) => t.step_name === 'fam_followup')) {
      const last = [...list].reverse().find((t: any) => t.subject);
      const d: any = core.buildDraft({ prospect: p, key: 'fam_followup', templates, threadSubject: last?.subject || 'Your DOROGO transfer' });
      if (d) {
        const row: any = { prospect_id: p.id, channel: 'email', direction: 'out', step_name: 'fam_followup', state: 'draft', subject: d.subject, body: d.body, template_key: d.template_key, lint: d.lint };
        if (!d.lint.errors?.length) {
          row.state = 'approved'; row.approved_by = 'auto'; row.approved_at = now.toISOString();
          row.scheduled_at = core.scheduleApproved(row, p, settings, core.takenSlots(touches, now), { now, firstSendAt: core.firstColdSend(touches) })?.toISOString() || null;
        }
        await insert(row);
      }
    }
  }
  if (created > 0 && integrations().telegram && (settings as any).notify_drafts_ready === true) {
    await tgSend(
      `✍️ <b>${created} new outreach draft${created === 1 ? '' : 's'} ready for review</b>\nGenerated for pending sequence steps. Review and approve directly in the app.`,
      [[{ text: 'Open Today Queue', url: appUrl('today') }]],
    );
  }
  return { created };
}

// ---------------- Sending ----------------
export async function rateCardAttachment(db: any, settings: any, lang: string = 'en', audience: string = 'partner') {
  const { path, filename } = core.getRateCardInfo(settings, lang, audience);
  let { data, error } = await db.storage.from('outreach').download(path);

  // Fallback to generic rate_card_path if specific path download failed
  if ((error || !data) && settings.rate_card_path && settings.rate_card_path !== path) {
    const fallback = await db.storage.from('outreach').download(settings.rate_card_path);
    if (!fallback.error && fallback.data) {
      data = fallback.data;
      error = null;
    }
  }

  if (error || !data) {
    try {
      // Local filesystem fallback for dev/local or before storage upload
      // @ts-ignore
      if (typeof Deno !== 'undefined' && Deno.readFile) {
        const localCandidates = [
          `/Users/User/Downloads/Wedding-planners-outreach/${filename}`,
          `/Users/User/Downloads/${filename}`,
          filename,
        ];
        for (const cand of localCandidates) {
          try {
            // @ts-ignore
            const bytes = await Deno.readFile(cand);
            if (bytes && bytes.length > 0) {
              return { filename, content: bytes, contentType: 'application/pdf' };
            }
          } catch (_) {}
        }
      }
    } catch (_) {}
    console.warn(`Rate card not found in storage (${path}), sending without PDF attachment`);
    return null;
  }
  return { filename, content: new Uint8Array(await data.arrayBuffer()), contentType: 'application/pdf' };
}

export const sortDueTouchesWithMarketBalancer = core.sortDueTouchesWithMarketBalancer;

export async function sendDue(db: any, settings: any, now = new Date(), { onlyTouchId = null as string | null, actor = 'cron' } = {}) {
  if (!integrations().smtp) return { sent: 0, skipped: 'smtp_not_configured', results: [] };
  if (!onlyTouchId) {
    const { data: dueCheck } = await db
      .from('touches')
      .select('id')
      .eq('direction', 'out')
      .eq('state', 'approved')
      .eq('channel', 'email')
      .or(`scheduled_at.is.null,scheduled_at.lte.${now.toISOString()}`)
      .limit(1);
    if (!dueCheck?.length) return { sent: 0, skipped: 'none_due', results: [] };
  }
  const { prospects, touches } = await loadAll(db);
  const pmap = new Map(prospects.map((p: any) => [p.id, p]));
  const firstSendAt = core.firstColdSend(touches);
  const today = core.localDateKey(now, settings.timezone);
  const coldSent = touches.filter((t: any) => t.direction === 'out' && t.state === 'sent' && t.channel === 'email' && core.COLD_STEPS.includes(t.step_name));
  let sentToday = coldSent.filter((t: any) => t.sent_at && core.localDateKey(new Date(t.sent_at), settings.timezone) === today).length;
  let sentTodayT1 = coldSent.filter((t: any) => t.step_name === 'T1_intro' && t.sent_at && core.localDateKey(new Date(t.sent_at), settings.timezone) === today).length;
  let sentTodayFollowup = coldSent.filter((t: any) => t.step_name !== 'T1_intro' && t.sent_at && core.localDateKey(new Date(t.sent_at), settings.timezone) === today).length;
  const emailsSent = touches.filter((t: any) => t.direction === 'out' && t.state === 'sent' && t.channel === 'email')
    .sort((a: any, b: any) => new Date(b.sent_at || b.created_at).getTime() - new Date(a.sent_at || a.created_at).getTime());
  const windowSent = emailsSent.slice(0, 100);
  let sentTotal = windowSent.length;
  // Count EVERY bounce in the rolling 100 window (never exclude quarantined leads)
  const bouncedTotal = windowSent.filter((t: any) => t.bounced).length;

  let due = touches.filter((t: any) => t.direction === 'out' && t.state === 'approved' && t.channel === 'email' && (!t.scheduled_at || new Date(t.scheduled_at) <= now));
  if (onlyTouchId) {
    due = touches.filter((t: any) => t.id === onlyTouchId);
  } else {
    const recentColdT1 = coldSent
      .filter((t: any) => t.step_name === 'T1_intro' && t.sent_at)
      .sort((a: any, b: any) => new Date(b.sent_at).getTime() - new Date(a.sent_at).getTime())
      .slice(0, 20);
    due = sortDueTouchesWithMarketBalancer(due, pmap, recentColdT1, 0.70);
  }

  const fromEmail = env('OUTREACH_FROM_EMAIL') || settings.sender?.email || 'dmitri@dorogo.eu';
  const fromName = settings.sender?.display_name || 'Dmitri | DOROGO';
  const results: any[] = [];
  const sentRecipientsThisRun = new Set<string>();
  const sentProspectsThisRun = new Set<string>();
  let sent = 0;
  let attempts = 0;
  const maxBatch = Math.max(25, settings.daily_cap || 25);
  for (const t of due) {
    if (attempts >= maxBatch) break;
    const p: any = pmap.get(t.prospect_id);
    if (!p) continue;
    const list = touches.filter((x: any) => x.prospect_id === p.id);
    let gate: any = core.canSend(t, p, list, settings, { now, sentToday, sentTodayT1, sentTodayFollowup, firstSendAt, sentTotal, bouncedTotal });
    if (!gate.ok && gate.reason === 'not_due' && onlyTouchId) gate = { ok: true }; // "Send now" overrides the slot, nothing else
    if (!gate.ok) {
      results.push({ id: t.id, reason: gate.reason });
      if (['replied', 'do_not_contact', 'bounced_email', 'invalid_email', 'catch_all_unverified', 'broken_website', 'no_email', 'step_already_sent', 'touch_already_sent'].includes(gate.reason)) {
        await db.from('touches').update({ state: 'skipped', error: core.BLOCK_REASONS[gate.reason] }).eq('id', t.id);
      }
      continue;
    }
    attempts++;
    const thread = list.filter((x: any) => x.message_id && x.id !== t.id)
      .sort((a: any, b: any) => new Date(a.sent_at || a.replied_at || a.created_at).getTime() - new Date(b.sent_at || b.replied_at || b.created_at).getTime());
    const stepCfg = (settings.steps || core.DEFAULT_STEPS).find((s: any) => s.key === t.step_name);
    const shouldThread = stepCfg ? Boolean(stepCfg.thread) : !['T1_intro', 'T4_breakup'].includes(t.step_name);
    const threaded = shouldThread && thread.length > 0;
    const lastInbound = [...thread].reverse().find((x: any) => x.direction === 'in');
    const inReplyTo = threaded ? (lastInbound || thread[thread.length - 1]).message_id : null;
    const targetTo = t.to_address || (t.step_name === 'reply' && lastInbound?.from_address ? lastInbound.from_address : p.email);
    const targetToNorm = String(targetTo || '').trim().toLowerCase();

    // In-batch anti-flood deduplication: never email the same recipient or prospect twice in one run
    if (core.COLD_STEPS.includes(t.step_name)) {
      if (sentRecipientsThisRun.has(targetToNorm) || sentProspectsThisRun.has(p.id)) {
        results.push({ id: t.id, reason: 'batch_duplicate' });
        continue;
      }
    }

    // Strict Zero-Bounce Mailbox Verification Gate (MillionVerifier):
    const existingVer = p.enrichment?.verification;
    let isDeliverable = existingVer?.resultcode === 1 || existingVer?.result === 'ok';

    if (existingVer?.resultcode === 2 || existingVer?.result === 'catch_all') {
      const hasVerbatimProof = Boolean(
        existingVer.verbatim_proof ||
        (p.source_detail && /contact|footer|header|mailto/i.test(p.source_detail)) ||
        (p.notes && /verbatim/i.test(p.notes))
      );
      if (hasVerbatimProof) {
        isDeliverable = true;
      } else {
        await db.from('touches').update({ state: 'skipped', error: 'Blocked: Catch-all domain without verbatim contact page proof' }).eq('id', t.id);
        results.push({ id: t.id, reason: 'catch_all_unverified' });
        continue;
      }
    }

    if (!isDeliverable) {
      const verRes = await verifyEmailUnified(targetTo, { db });
      if (verRes.resultcode === 1) { // ok
        const updatedEnrichment = { ...(p.enrichment || {}), verification: verRes };
        await db.from('prospects').update({ email_status: 'mx_ok', enrichment: updatedEnrichment }).eq('id', p.id);
        p.enrichment = updatedEnrichment;
        p.email_status = 'mx_ok';
      } else if (verRes.resultcode === 2) { // catch_all
        const hasVerbatimProof = Boolean(
          (p.source_detail && /contact|footer|header|mailto/i.test(p.source_detail)) ||
          (p.notes && /verbatim/i.test(p.notes))
        );
        const updatedVer = { ...verRes, verbatim_proof: hasVerbatimProof };
        const updatedEnrichment = { ...(p.enrichment || {}), verification: updatedVer };
        await db.from('prospects').update({ enrichment: updatedEnrichment }).eq('id', p.id);
        p.enrichment = updatedEnrichment;
        if (!hasVerbatimProof) {
          await db.from('touches').update({ state: 'skipped', error: 'Blocked: Catch-all domain without verbatim contact page proof' }).eq('id', t.id);
          results.push({ id: t.id, reason: 'catch_all_unverified' });
          continue;
        }
      } else if (verRes.resultcode === 6 || verRes.resultcode === 5) { // invalid / disposable
        const updatedEnrichment = { ...(p.enrichment || {}), verification: verRes };
        await db.from('prospects').update({ email_status: 'invalid', enrichment: updatedEnrichment }).eq('id', p.id);
        await db.from('touches').update({ state: 'skipped', error: `Blocked by verification (${verRes.provider}): Invalid mailbox (${verRes.subresult})` }).eq('id', t.id);
        results.push({ id: t.id, reason: 'invalid_email' });
        continue;
      } else {
        // unknown, timeout, or no credits -> Hold touch, never send unverified email!
        const reason = (verRes.credits === 0 || verRes.error?.includes('credits')) ? 'unverified_no_credits' : 'unverified';
        await db.from('touches').update({ error: `Send held: Verification (${verRes.provider}) returned ${verRes.result} (${verRes.subresult || verRes.error || 'unverified'}). Touch will not be sent unverified.` }).eq('id', t.id);
        results.push({ id: t.id, reason });
        continue;
      }
    }

    const lint = core.lintMessage({ subject: t.subject, body: t.body, channel: 'email', step: t.step_name });
    if (lint.errors.length) {
      await db.from('touches').update({ state: 'draft', lint, error: `Blocked by copy-lint: ${lint.errors[0]}` }).eq('id', t.id);
      results.push({ id: t.id, reason: 'lint' });
      continue;
    }
    let sentMessageId: string | null = null;
    let sentRaw: string | null = null;
    try {
      const prospectLang = p.language || t.language || 'en';
      // Only the B2B Partner Rate Card edition is active (Direct Client edition archived).
      const audience = 'partner';
      const rcAtt = t.attach_rate_card ? await rateCardAttachment(db, settings, prospectLang, audience) : null;
      const attachments = rcAtt ? [rcAtt] : [];
      const pixelUrl = settings.track_opens ? `${env('SUPABASE_URL')}/functions/v1/outreach-api?open=${t.id}` : null;
      const fromName = prospectLang === 'ru' ? 'Дмитрий | DOROGO Transfers' : 'Dmitri | DOROGO Transfers';
      const html = core.renderDorogoLuxuryHtmlEmail(t.body, { lang: prospectLang, fromEmail, pixelUrl, footerStyle: settings.email_footer_style || 'wordmark' });
      const cleanText = core.stripSignOff ? core.stripSignOff(t.body) : t.body;
      const targetCc = t.cc_address || t.classification?.cc || p.enrichment?.cc_email || p.enrichment?.cc || null;
      const sendResult = await sendMail({
        fromName, fromEmail, replyTo: settings.sender?.reply_to || fromEmail, to: targetTo, cc: targetCc, subject: t.subject, text: cleanText, html,
        lang: prospectLang,
        inReplyTo, references: threaded ? thread.map((x: any) => x.message_id).slice(-10) : [], attachments, pixelUrl,
        footerStyle: settings.email_footer_style || 'wordmark',
      });
      sentMessageId = sendResult?.messageId || `<sent-${Date.now()}@dorogo.eu>`;
      sentRaw = sendResult?.raw || null;
      const at = new Date().toISOString();
      await db.from('touches').update({ state: 'sent', sent_at: at, message_id: sentMessageId, in_reply_to: inReplyTo, to_address: targetTo, from_address: fromEmail, error: null, send_attempts: (t.send_attempts || 0) + 1 }).eq('id', t.id);
      await db.from('prospects').update({ status: core.statusAfterSend(p.status, t.step_name, core.FUNNEL_RANK), last_touch_at: at }).eq('id', p.id);
      if (t.suggested_for) await db.from('touches').update({ handled_at: at }).eq('id', t.suggested_for);
      if (sentRaw) appendToSent(sentRaw).catch((e) => console.error('append to Sent failed', e.message));
      if (core.COLD_STEPS.includes(t.step_name)) {
        sentToday++;
        if (t.step_name === 'T1_intro') {
          sentTodayT1++;
        } else {
          sentTodayFollowup++;
        }
        sentRecipientsThisRun.add(targetToNorm);
        sentProspectsThisRun.add(p.id);
      }
      sentTotal++; sent++;
      await logEvent(db, 'email_sent', { touch_id: t.id, step: t.step_name, to: targetTo, cc: targetCc, message_id: sentMessageId }, p.id, actor);
      if (t.step_name === 'reply' && t.approved_by === 'auto_ratecard' && integrations().telegram) {
        const attName = rcAtt?.filename || 'Partner Rate Card PDF';
        await tgSend(
          `✅ <b>Rate card sent automatically</b>\n\n` +
          `Agency: <b>${tgEscape(p.agency_name)}</b>\n` +
          `To: <code>${tgEscape(targetTo)}</code>\n` +
          `Attachment: <code>${tgEscape(attName)}</code>`,
          [[{ text: 'Open in app', url: appUrl(`prospect/${p.id}`) }]],
        ).catch((tgErr) => console.error('auto_ratecard tgSend failed', (tgErr as Error).message));
      }
      results.push({ id: t.id, sent: true });
    } catch (e) {
      if (sentMessageId) {
        // CRITICAL POST-SEND RECOVERY:
        // Email was physically transmitted over SMTP. NEVER revert state to approved or failed!
        console.error(`Post-send warning on touch ${t.id} (${sentMessageId}):`, (e as Error).message);
        try {
          await db.from('touches').update({
            state: 'sent',
            sent_at: new Date().toISOString(),
            message_id: sentMessageId,
            to_address: targetTo,
            error: `Post-send warning: ${(e as Error).message}`,
          }).eq('id', t.id);
        } catch (_) {}
        if (core.COLD_STEPS.includes(t.step_name)) {
          sentToday++;
          if (t.step_name === 'T1_intro') {
            sentTodayT1++;
          } else {
            sentTodayFollowup++;
          }
          sentRecipientsThisRun.add(targetToNorm);
          sentProspectsThisRun.add(p.id);
        }
        results.push({ id: t.id, sent: true, warning: (e as Error).message });
      } else {
        const attempts = (t.send_attempts || 0) + 1;
        await db.from('touches').update({ state: attempts >= 3 ? 'failed' : 'approved', send_attempts: attempts, error: (e as Error).message }).eq('id', t.id);
        results.push({ id: t.id, error: (e as Error).message });
      }
    }
  }
  return { sent, results };
}

/**
 * Sends due Italian CEO outreach messages to queued Bus Partners.
 * Respects Mon–Sat window, spaces out sends (max 1 per cron run = 10+ min interval),
 * verifies email deliverability before sending, and logs transmission to Hostinger SMTP & IMAP.
 */
export async function sendDueBusPartners(db: any, settings: any, now = new Date(), { actor = 'cron', onlyPartnerId = null as string | null } = {}) {
  if (!integrations().smtp) return { sent: 0, skipped: 'smtp_not_configured' };

  let query = db.from('bus_partners').select('*');
  if (onlyPartnerId) {
    query = query.eq('id', onlyPartnerId);
  } else {
    // Both new intros (WANT_TO_CONTACT) and active follow-up candidates (CONTACTED)
    query = query.in('status', ['WANT_TO_CONTACT', 'CONTACTED']);
  }

  const { data: partners, error } = await query;
  if (error || !partners || !partners.length) return { sent: 0, checked: 0 };

  // 1. Check 72h manual escalation on any contacted partners who received T2 and did not reply
  for (const p of partners) {
    const card = p.score_breakdown?.partner_card || {};
    if (card.outreach_stage === 't2_sent' && !card.replied_at && p.status !== 'APPROVED_PARTNER') {
      const t2Time = card.t2_sent_at ? new Date(card.t2_sent_at).getTime() : (card.last_outreach_at ? new Date(card.last_outreach_at).getTime() : 0);
      if (t2Time > 0 && now.getTime() - t2Time >= 72 * 3600 * 1000) {
        const updatedCard = { ...card, outreach_stage: 'manual_escalation' };
        await db.from('bus_partners').update({
          score_breakdown: { ...(p.score_breakdown || {}), partner_card: updatedCard },
          updated_at: now.toISOString(),
        }).eq('id', p.id);
        await logEvent(db, 'bus_partner_manual_escalation', {
          partner_id: p.id,
          name: p.name,
          phone: p.phone,
          whatsapp: card.whatsapp || p.phone,
        }, null, 'cron');
        await tgSend(
          `📞 <b>Bus Partner Needs Manual Call / WhatsApp</b>\n\n` +
          `Operator: <b>${tgEscape(p.name)}</b> (${tgEscape(p.base_city || 'Northern Italy')})\n` +
          `Phone: <code>${p.phone || 'N/A'}</code>\n` +
          `WhatsApp: <code>${card.whatsapp || p.phone || 'N/A'}</code>\n` +
          `Reason: 72 hours passed after 2 emails with no reply. Open dashboard to call or message.`,
        );
      }
    }
  }

  let sent = 0;

  // 2. Filter for due sends
  const due = partners.filter((p: any) => {
    if (onlyPartnerId) return true;
    const card = p.score_breakdown?.partner_card || {};

    // T1: status is WANT_TO_CONTACT
    if (p.status === 'WANT_TO_CONTACT') {
      const sched = card.scheduled_at || p.scheduled_at;
      if (!sched) return true;
      return new Date(sched) <= now;
    }

    // T2 Follow-up: status is CONTACTED and stage is t1_sent, 24-36h elapsed without reply
    if (p.status === 'CONTACTED' && card.outreach_stage === 't1_sent' && !card.replied_at) {
      if (!card.last_outreach_at) return false;
      const hoursElapsed = (now.getTime() - new Date(card.last_outreach_at).getTime()) / (3600 * 1000);
      return hoursElapsed >= 24; // Prompt next-morning follow-up
    }

    return false;
  });

  if (!due.length) return { sent, checked: partners.length, message: sent > 0 ? 'scheduled_reply_sent' : 'none_due' };

  // Prioritize lower relevance score if user requested least relevant first
  due.sort((a: any, b: any) => (a.relevance_score || 70) - (b.relevance_score || 70));

  // Send at most 3 per cron cycle to guarantee safe pacing toward 50 by Friday
  const batch = due.slice(0, 3);

  for (const partner of batch) {
    const card = partner.score_breakdown?.partner_card || {};
    const isFollowup = partner.status === 'CONTACTED' && card.outreach_stage === 't1_sent';
    const stepKey = isFollowup ? 'T2_followup' : 'T1_intro';

    const gate = core.canSendBusOutreach(partner, now, { allowUnverifiedOverride: Boolean(onlyPartnerId) });
    if (!gate.ok && !onlyPartnerId) {
      console.log(`Bus outreach paused for ${partner.name}: ${gate.message}`);
      continue;
    }

    if (!partner.email) continue;

    // 1. Live Pre-Send Verification via Triple-Tier Router
    const ver = await verifyEmailUnified(partner.email, { db });
    if (ver.resultcode === 6 || ver.resultcode === 5 || ver.status === 'invalid') {
      const updatedCard = { ...card, email_status: 'invalid' };
      await db.from('bus_partners').update({
        status: 'TO_REVIEW',
        score_breakdown: { ...(partner.score_breakdown || {}), partner_card: updatedCard },
        updated_at: now.toISOString()
      }).eq('id', partner.id);
      continue;
    }

    // 2. Build personalized Italian CEO pitch
    const draft = core.buildBusOutreachDraft(partner, stepKey);
    const fromEmail = env('OUTREACH_FROM_EMAIL') || settings?.sender?.email || 'dmitri@dorogo.eu';
    const fromName = 'Dmitri | DOROGO Transfers';

    try {
      const sendResult = await sendMail({
        fromName,
        fromEmail,
        replyTo: fromEmail,
        to: partner.email,
        subject: draft.subject,
        text: draft.body,
        lang: 'it',
        footerStyle: settings?.email_footer_style || 'wordmark',
        inReplyTo: isFollowup ? card.last_message_id : undefined,
        references: isFollowup && card.last_message_id ? [card.last_message_id] : undefined,
      });

      const sentAt = now.toISOString();
      const messageId = sendResult?.messageId || `<sent-bus-${Date.now()}@dorogo.eu>`;

      if (sendResult?.raw) {
        await appendToSent(sendResult.raw).catch((e: Error) => console.error('appendToSent failed:', e.message));
      }

      const updatedCard = {
        ...card,
        outreach_stage: isFollowup ? 't2_sent' : 't1_sent',
        last_outreach_at: sentAt,
        ...(isFollowup ? { t2_sent_at: sentAt } : {}),
        last_message_id: messageId,
        email_status: ver.resultcode === 1 ? 'verified' : (ver.resultcode === 2 ? 'catch_all' : 'mx_ok'),
        verification: ver,
      };

      await db.from('bus_partners').update({
        status: 'CONTACTED',
        score_breakdown: { ...(partner.score_breakdown || {}), partner_card: updatedCard },
        updated_at: sentAt,
      }).eq('id', partner.id);

      await logEvent(db, isFollowup ? 'bus_partner_followup_sent' : 'bus_partner_contacted', {
        partner_id: partner.id,
        name: partner.name,
        email: partner.email,
        step: stepKey,
        message_id: messageId,
        score: partner.relevance_score,
      }, null, actor);

      sent++;
    } catch (sendErr) {
      console.error(`Failed to send bus outreach to ${partner.name}:`, (sendErr as Error).message);
      await logEvent(db, 'bus_partner_send_failed', {
        partner_id: partner.id,
        name: partner.name,
        email: partner.email,
        error: (sendErr as Error).message,
      }, null, actor).catch(() => {});
    }
  }

  return { sent, due: due.length };
}

function cleanCompanyDisplay(name = '') {
  return String(name || '')
    .replace(/&amp;/gi, '&')
    .replace(/&quot;/gi, '"')
    .replace(/&#39;/gi, "'")
    .trim();
}

function formatCountryForHook(country = '') {
  const c = String(country || '').trim();
  if (!c) return 'abroad';
  if (/^netherlands$/i.test(c)) return 'the Netherlands';
  if (/^united kingdom/i.test(c) || /^uk$/i.test(c)) return 'the UK';
  if (/^united states/i.test(c) || /^usa$/i.test(c)) return 'the US';
  return c;
}

function extractFirstName(contactPerson = '', agencyName = '') {
  const raw = String(contactPerson || '').trim();
  if (!raw) return 'Team';
  const lower = raw.toLowerCase();
  const nonHuman = new Set([
    'team', 'desk', 'info', 'sales', 'office', 'trade', 'export', 'europe',
    'events', 'event', 'marketing', 'admin', 'support', 'contact', 'exhibitor',
    'fair', 'italia', 'italy', 'srl', 'gmbh', 'bv', 'sas', 'sl', 'ab', 'ltd',
    'group', 'studio', 'home', 'service', 'booking', 'logistics', 'travel',
  ]);
  const parts = raw.split(/\s+/);
  let first = parts[0] || '';
  if (/^(mr|mrs|ms|dr|prof)\.?$/i.test(first) && parts[1]) first = parts[1];
  const firstClean = first.toLowerCase().replace(/[^a-z0-9à-ÿ]/gi, '');
  if (!firstClean || firstClean.length < 2 || nonHuman.has(firstClean)) return 'Team';
  if (parts.some((w) => nonHuman.has(w.toLowerCase().replace(/[^a-z0-9]/gi, '')))) return 'Team';
  const agencyTokens = cleanCompanyDisplay(agencyName).toLowerCase().replace(/[^a-z0-9\s]/g, ' ').split(/\s+/).filter((t) => t.length >= 3);
  if (agencyTokens.some((t) => firstClean.includes(t) || t.includes(firstClean) || lower.replace(/[^a-z0-9]/g, '').includes(t))) {
    return 'Team';
  }
  return first.charAt(0).toUpperCase() + first.slice(1).toLowerCase();
}

/**
 * Sends due B2B event outreach messages (Touch 1 & Touch 2 follow-ups) to queued Milano Home exhibitors.
 * 100% ISOLATED:
 * - Queries ONLY event_planners table (never prospects, never bus_partners).
 * - Dual-mailbox routing:
 *   - dmitri@dorogo.eu: Established mailbox, cap 20/day, Waves 2 & 3 (15:00 & 17:00 Local) + US (12:00 EST)
 *   - igor@b2b-dorogo.it: Warm-up mailbox, cap 8/day, Wave 1 (12:00 Local) + Asia Morning (09:00/10:00 CET)
 * - Strictly respects Tue-Thu send window (send_days = [2, 3, 4]) and 3 local send waves [12, 15, 17].
 * - Runs 3-tier deliverability verification before Touch 1 dispatch.
 * - Appends sent email to the corresponding Hostinger IMAP Sent folder.
 */
function getEventWaveCetHour(planner: any, slotIndex: number, isDmitri: boolean): number {
  const c = String(planner.country || '').toLowerCase();
  if (isDmitri) {
    if (c.includes('united states') || c.includes('usa')) return 18; // 12:00 EST (Wave 1)
    const isWave2 = slotIndex % 2 === 0;
    if (c.includes('greece') || c.includes('bulgaria') || c.includes('lithuania')) return isWave2 ? 14 : 16; // 15:00/17:00 EET
    if (c.includes('united kingdom') || c.includes('uk') || c.includes('ireland') || c.includes('portugal')) return isWave2 ? 16 : 18; // 15:00/17:00 GMT
    return isWave2 ? 15 : 17; // 15:00/17:00 CET
  } else {
    if (c.includes('china') || c.includes('hong kong') || c.includes('singapore')) return 10; // 17:00 Asia (Wave 3)
    if (c.includes('japan')) return 9; // 17:00 Tokyo (Wave 3)
    if (c.includes('united kingdom') || c.includes('uk') || c.includes('ireland') || c.includes('portugal')) return 13; // 12:00 GMT (Wave 1)
    if (c.includes('greece') || c.includes('bulgaria') || c.includes('lithuania')) return 11; // 12:00 EET (Wave 1)
    return 12; // 12:00 CET (Wave 1)
  }
}

/**
 * Automated E / V / S-Class car fleet outreach (direct NCC owners in public.car_partners).
 * - Weekend sending enabled (Mon-Sun, 08:30-19:00 Europe/Rome).
 * - Daily cap: 10 emails/day across intros and Day +3 follow-ups.
 * - Max 1 email per 15-minute cron tick (natural spacing, zero burst risk).
 */
export async function sendDueCarPartners(db: any, settings: any, now = new Date(), { actor = 'cron', onlyCarId = null as string | null } = {}) {
  if (settings?.kill_switch) return { sent: 0, skipped: 'kill_switch' };
  if (!integrations().smtp) return { sent: 0, skipped: 'smtp_not_configured' };

  const tz = settings?.timezone || 'Europe/Rome';
  if (!onlyCarId) {
    const lp = core.localParts(now, tz);
    const mins = lp.hh * 60 + lp.mm;
    if (mins < 8 * 60 + 30 || mins > 19 * 60) {
      return { sent: 0, skipped: 'outside_window', local_time: `${String(lp.hh).padStart(2, '0')}:${String(lp.mm).padStart(2, '0')}` };
    }
  }

  let query = db.from('car_partners').select('*');
  if (onlyCarId) {
    query = query.eq('id', onlyCarId);
  } else {
    query = query.in('outreach_stage', ['new', 't1_sent']);
  }

  const { data: candidates, error } = await query;
  if (error || !candidates || !candidates.length) return { sent: 0, checked: 0 };

  const DAILY_CAP = 10;
  if (!onlyCarId) {
    const todayKey = core.localDateKey(now, tz);
    const { data: sentRows } = await db
      .from('car_partners')
      .select('id, sent_at, followup_sent_at')
      .or('sent_at.not.is.null,followup_sent_at.not.is.null');
    let sentToday = 0;
    for (const r of sentRows || []) {
      const t1Today = r.sent_at && core.localDateKey(new Date(r.sent_at), tz) === todayKey;
      const fuToday = r.followup_sent_at && core.localDateKey(new Date(r.followup_sent_at), tz) === todayKey;
      if (t1Today) sentToday++;
      if (fuToday) sentToday++;
    }
    if (sentToday >= DAILY_CAP) {
      return { sent: 0, skipped: 'daily_cap', sent_today: sentToday, cap: DAILY_CAP };
    }
  }

  const FOLLOWUP_MS = 72 * 3600 * 1000;
  const followups = candidates
    .filter((c: any) =>
      c.email &&
      c.email_status !== 'invalid' &&
      c.email_status !== 'bounced' &&
      c.outreach_stage === 't1_sent' &&
      !c.replied_at &&
      !c.followup_sent_at &&
      c.sent_at &&
      (now.getTime() - new Date(c.sent_at).getTime()) >= FOLLOWUP_MS
    )
    .sort((a: any, b: any) => new Date(a.sent_at).getTime() - new Date(b.sent_at).getTime());

  const intros = candidates
    .filter((c: any) =>
      c.email &&
      c.email_status !== 'invalid' &&
      c.email_status !== 'bounced' &&
      c.outreach_stage === 'new'
    )
    .sort((a: any, b: any) => ((a.batch || 1) - (b.batch || 1)) || String(a.id).localeCompare(String(b.id)));

  const queue = onlyCarId ? candidates.slice(0, 1) : [...followups, ...intros];
  let target: any = null;
  let verifiedStatus: string | null = null;

  for (const cand of queue) {
    if (!cand || !cand.email) continue;
    if (cand.email_status === 'verified' || cand.email_status === 'catch_all') {
      target = cand;
      verifiedStatus = cand.email_status;
      break;
    }
    const ver = await verifyEmailUnified(cand.email, { db });
    if (ver.resultcode === 6 || ver.resultcode === 5 || ver.status === 'invalid') {
      const badNote = `Invalid email (${now.toISOString().slice(0, 10)}): ${cand.email} failed pre-send check.`;
      const updatedNotes = (cand.notes || '').includes(cand.email) ? cand.notes : ((cand.notes ? cand.notes + ' | ' : '') + badNote);
      await db.from('car_partners').update({
        outreach_stage: 'bounced',
        email_status: 'invalid',
        notes: updatedNotes,
        updated_at: now.toISOString(),
      }).eq('id', cand.id);
      await logEvent(db, 'car_partner_invalid_email', {
        partner_id: cand.id,
        name: cand.name,
        email: cand.email,
        ver,
      }, null, actor);
      continue;
    }
    target = cand;
    verifiedStatus = ver.resultcode === 1 ? 'verified' : (ver.resultcode === 2 ? 'catch_all' : 'mx_ok');
    break;
  }

  if (!target || !target.email) {
    return { sent: 0, checked: candidates.length, skipped: 'none_due' };
  }

  const isFollowup = target.outreach_stage === 't1_sent' && !target.followup_sent_at && !target.replied_at;
  const brand = String(target.name || '').replace(/\s*\([^)]*\)\s*/g, '').trim();
  const greeting = brand ? `Buongiorno team ${brand},` : 'Buongiorno,';
  const subject = isFollowup
    ? 'Re: Collaborazione B2B 2027 (Mercedes E / V / S) Milano e Como'
    : 'Collaborazione B2B 2027 (Mercedes E / V / S) Milano e Como';
  const text = isFollowup
    ? [
        greeting,
        '',
        'riprendo il mio messaggio di qualche giorno fa: stiamo confermando i partner diretti 2027 su Milano, aeroporti e Lago di Como (Mercedes Classe E, V e S).',
        '',
        'Se siete interessati, vi basta rispondere con listino netto 2027 (IVA esclusa o inclusa), minimo ore di disposizione, anni/numero mezzi propri e supplementi fiere.',
        '',
        'Grazie,',
        'Dmitri',
        'Senior Transport Coordinator · DOROGO',
        'dmitri@dorogo.eu · dorogo.eu',
      ].join('\n')
    : [
        greeting,
        '',
        'sono Dmitri, Senior Transport Coordinator di DOROGO (NCC VIP tra Milano, aeroporti e Lago di Como).',
        '',
        'Cerchiamo partner diretti con flotta propria per collaborazioni B2B su Mercedes Classe E, V e S. Potete inviarci:',
        '1. Listino netto 2027 (MXP/LIN/BGY, Milano, Como e disposizione), indicando se IVA 10% esclusa o inclusa;',
        '2. Minimo ore per la disposizione;',
        '3. Anni e numero di mezzi di proprietà per classe;',
        '4. Supplementi per Fashion Week, Salone e GP Monza;',
        '5. WhatsApp operativo.',
        '',
        'Grazie,',
        'Dmitri',
        'Senior Transport Coordinator · DOROGO',
        'dmitri@dorogo.eu · dorogo.eu',
      ].join('\n');

  const fromEmail = env('OUTREACH_FROM_EMAIL') || settings?.sender?.email || 'dmitri@dorogo.eu';
  const fromName = settings?.sender?.display_name || 'Dmitri | DOROGO';

  try {
    const mailOpts: any = {
      fromName,
      fromEmail,
      replyTo: settings?.sender?.reply_to || fromEmail,
      to: target.email,
      subject,
      text,
      footerStyle: settings?.email_footer_style || 'wordmark',
    };
    if (isFollowup && target.message_id) {
      mailOpts.inReplyTo = target.message_id;
      mailOpts.references = [target.message_id];
    }
    const { messageId, raw } = await sendMail(mailOpts);
    await appendToSent(raw, fromEmail).catch((e) => console.warn('car_partner appendToSent failed:', (e as Error).message));

    const patch: Record<string, any> = isFollowup
      ? { outreach_stage: 'followup_sent', followup_sent_at: now.toISOString(), message_id: messageId, email_status: verifiedStatus || target.email_status, updated_at: now.toISOString() }
      : { outreach_stage: 't1_sent', sent_at: now.toISOString(), message_id: messageId, email_status: verifiedStatus || target.email_status, updated_at: now.toISOString() };

    await db.from('car_partners').update(patch).eq('id', target.id);
    await logEvent(db, isFollowup ? 'car_partner_followup_sent' : 'car_partner_t1_sent', {
      partner_id: target.id,
      name: target.name,
      email: target.email,
      batch: target.batch,
      message_id: messageId,
    }, null, actor);

    return {
      sent: 1,
      checked: candidates.length,
      stage: isFollowup ? 'followup_sent' : 't1_sent',
      partner: { id: target.id, name: target.name, email: target.email, batch: target.batch },
      message_id: messageId,
    };
  } catch (e) {
    const errMsg = (e as Error).message;
    await logEvent(db, 'car_partner_send_error', {
      partner_id: target.id,
      name: target.name,
      email: target.email,
      error: errMsg,
    }, null, actor);
    throw e;
  }
}

export async function sendDueEvents(db: any, settings: any, now = new Date(), { actor = 'cron', onlyEventId = null as string | null } = {}) {
  const tz = settings?.timezone || 'Europe/Rome';
  const lp = core.localParts(now, tz);
  const allowedDays = settings?.send_days || [2, 3, 4];

  if (!onlyEventId && !allowedDays.includes(lp.dow)) {
    const dayNames = ['', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday', 'Sunday'];
    return {
      sent: 0,
      skipped: 'outside_send_days',
      note: `Event outreach is strictly limited to Tue–Thu (today is ${dayNames[lp.dow] || lp.dow})`,
    };
  }

  const dmitriConfigured = !!env('OUTREACH_SMTP_PASS');
  const igorConfigured = !!env('EVENTS_SMTP_PASS');
  if (!dmitriConfigured && !igorConfigured) {
    return { sent: 0, skipped: 'events_smtp_not_configured', note: 'Configure OUTREACH_SMTP_PASS and/or EVENTS_SMTP_PASS in Supabase secrets' };
  }

  const DMITRI_CAP = 20;
  const IGOR_CAP = 8;
  const DMITRI_MIN_SPACING_MS = (6 + Math.floor(Math.random() * 4)) * 60 * 1000; // 6-9 min randomized spacing
  const IGOR_MIN_SPACING_MS = (10 + Math.floor(Math.random() * 5)) * 60 * 1000;  // 10-14 min randomized spacing
  const todayYmd = core.localDateKey(now, tz);

  // Count how many emails each mailbox has already sent today, track last send timestamp, and collect contacted emails
  const { data: allContacted } = await db
    .from('event_planners')
    .select('id, email, sender_email, sent_at, followup_sent_at, updated_at')
    .in('status', ['CONTACTED', 'APPROVED_PARTNER']);

  let dmitriSentToday = 0;
  let igorSentToday = 0;
  let dmitriLastSentMs = 0;
  let igorLastSentMs = 0;
  const contactedEmailsT1 = new Set<string>();

  for (const row of allContacted || []) {
    if (row.email) contactedEmailsT1.add(String(row.email).toLowerCase().trim());
    const t1Ts = row.sent_at ? new Date(row.sent_at).getTime() : (row.updated_at ? new Date(row.updated_at).getTime() : 0);
    const t2Ts = row.followup_sent_at ? new Date(row.followup_sent_at).getTime() : 0;
    const t1Day = t1Ts ? core.localDateKey(new Date(t1Ts), tz) : '';
    const t2Day = t2Ts ? core.localDateKey(new Date(t2Ts), tz) : '';
    const isDmitriRow = String(row.sender_email || '').toLowerCase().includes('dmitri');

    if (t1Day === todayYmd) {
      if (isDmitriRow) {
        dmitriSentToday++;
        if (t1Ts > dmitriLastSentMs) dmitriLastSentMs = t1Ts;
      } else {
        igorSentToday++;
        if (t1Ts > igorLastSentMs) igorLastSentMs = t1Ts;
      }
    }
    if (t2Day === todayYmd) {
      if (isDmitriRow) {
        dmitriSentToday++;
        if (t2Ts > dmitriLastSentMs) dmitriLastSentMs = t2Ts;
      } else {
        igorSentToday++;
        if (t2Ts > igorLastSentMs) igorLastSentMs = t2Ts;
      }
    }
  }

  let query = db.from('event_planners').select('*');
  if (onlyEventId) {
    query = query.eq('id', onlyEventId);
  } else {
    query = query.in('status', ['WANT_TO_CONTACT', 'CONTACTED']).order('id', { ascending: true });
  }

  const { data: planners, error } = await query;
  if (error || !planners || !planners.length) return { sent: 0, checked: 0 };

  let sent = 0;
  let dmitriSentThisRun = 0;
  let igorSentThisRun = 0;
  let dmitriSlotIdx = 0;
  let igorSlotIdx = 0;
  const sixDaysMs = 6 * 24 * 3600 * 1000;

  for (const p of planners) {
    if (!onlyEventId && dmitriSentThisRun >= 1 && igorSentThisRun >= 1) break;
    if (!p.email) continue;

    const cleanEmail = String(p.email).toLowerCase().trim();
    const senderEmail = String(p.sender_email || 'igor@b2b-dorogo.it').toLowerCase().trim();
    const isDmitri = senderEmail.includes('dmitri');
    const slotIdx = isDmitri ? dmitriSlotIdx++ : igorSlotIdx++;

    // Determine if this is Touch 1 or Touch 2 (Follow-up)
    const isTouch1 = p.status === 'WANT_TO_CONTACT';
    const isTouch2Due =
      p.status === 'CONTACTED' &&
      !p.followup_sent_at &&
      p.sent_at &&
      (now.getTime() - new Date(p.sent_at).getTime()) >= sixDaysMs;

    if (!onlyEventId && !isTouch1 && !isTouch2Due) continue;

    // Duplicate-email guard: never send Touch 1 to an email address already contacted
    if (isTouch1 && contactedEmailsT1.has(cleanEmail)) {
      await db.from('event_planners').update({
        status: 'NOT_RELEVANT',
        notes: (p.notes ? p.notes + ' | ' : '') + 'Skipped duplicate email address',
        updated_at: now.toISOString(),
      }).eq('id', p.id).eq('status', 'WANT_TO_CONTACT');
      continue;
    }

    // Enforce mailbox credentials, daily cap, per-tick cap (1 per mailbox), and strict spacing
    if (isDmitri) {
      if (!dmitriConfigured) continue;
      if (!onlyEventId && (dmitriSentToday >= DMITRI_CAP || dmitriSentThisRun >= 1)) continue;
      if (!onlyEventId && dmitriLastSentMs && (now.getTime() - dmitriLastSentMs) < DMITRI_MIN_SPACING_MS) continue;
    } else {
      if (!igorConfigured) continue;
      if (!onlyEventId && (igorSentToday >= IGOR_CAP || igorSentThisRun >= 1)) continue;
      if (!onlyEventId && igorLastSentMs && (now.getTime() - igorLastSentMs) < IGOR_MIN_SPACING_MS) continue;
    }

    // Enforce 3 local send waves [12, 15, 17] in recipient's timezone (via CET equivalent)
    if (!onlyEventId) {
      const targetCetHour = getEventWaveCetHour(p, slotIdx, isDmitri);
      if (lp.hh < targetCetHour || lp.hh >= 20) continue;
    }

    // Live deliverability verification before Touch 1 (strict fail-closed: only send if verified or catch_all)
    if (isTouch1) {
      const ver = await verifyEmailUnified(p.email, { db });
      if (ver.resultcode === 6 || ver.resultcode === 5 || ver.status === 'invalid') {
        await db.from('event_planners').update({
          status: 'NOT_RELEVANT',
          notes: (p.notes ? p.notes + ' | ' : '') + `Verification failed (${ver.status || 'invalid'})`,
          updated_at: now.toISOString(),
        }).eq('id', p.id);
        continue;
      }
      if (ver.status !== 'verified' && ver.status !== 'catch_all') {
        // Do NOT fail open on 'unknown' or 'error'/timeout — skip sending to protect bounce rate
        if (ver.status === 'unknown') {
          await db.from('event_planners').update({
            status: 'TO_REVIEW',
            notes: (p.notes ? p.notes + ' | ' : '') + `Held for review: verification returned ${ver.status} (${ver.subresult || 'unconfirmed'})`,
            updated_at: now.toISOString(),
          }).eq('id', p.id);
        }
        continue;
      }
    }

    // ATOMIC CLAIM before SMTP send: prevents concurrent cron/manual runs from ever double-sending
    const sentAtIso = now.toISOString();
    if (isTouch2Due) {
      const { data: claimed } = await db
        .from('event_planners')
        .update({ followup_sent_at: sentAtIso, updated_at: sentAtIso })
        .eq('id', p.id)
        .eq('status', 'CONTACTED')
        .is('followup_sent_at', null)
        .select('id');
      if (!claimed || !claimed.length) continue;
    } else {
      const { data: claimed } = await db
        .from('event_planners')
        .update({ status: 'CONTACTED', sent_at: sentAtIso, updated_at: sentAtIso })
        .eq('id', p.id)
        .eq('status', 'WANT_TO_CONTACT')
        .select('id');
      if (!claimed || !claimed.length) continue;
    }

    const companyName = cleanCompanyDisplay(p.name);
    const countryLabel = formatCountryForHook(p.country);
    const firstName = extractFirstName(p.contact_person, companyName);
    const fairEvent = p.fair_event || 'Milano Home 2027';
    const sentBeforeCopyUpgrade = isTouch2Due && p.sent_at && new Date(p.sent_at).getTime() < new Date('2026-11-19T12:30:00Z').getTime();
    // Drop the old ALL-CAPS subject on remaining Touch 2 follow-ups; use a fresh human subject instead
    const baseSubject = p.custom_subject || 'Milano Home transfers';
    const subject = (isTouch2Due && !sentBeforeCopyUpgrade) ? `Re: ${baseSubject}` : baseSubject;

    const defaultT1Body = `Hello ${firstName},

With your team coming in from ${countryLabel} for Milano Home, are you already sorted for getting around Milan?

I am a coordinator at DOROGO, a local transport company in Milan. We run unbranded black Mercedes sedans, V Class vans, and Sprinters for airport pickups, fair transfers, and full day standby.

Send over your team size and rough schedule for a net quote, or forward this to whoever handles your travel.`;

    const defaultT2Body = `Hello ${firstName},

Quick follow up on your Milano Home travel in January.

Send over your team size and rough schedule and I will quote it, or forward this to whoever handles your travel.`;

    const textBody = isTouch2Due ? defaultT2Body : (p.custom_body || defaultT1Body);
    const fromName = isDmitri ? 'Dmitri' : 'Igor';

    try {
      const mailRes = await sendMail({
        fromName,
        fromEmail: senderEmail,
        replyTo: senderEmail,
        to: p.email,
        subject,
        text: textBody,
        ...(isTouch2Due && !sentBeforeCopyUpgrade && p.sent_message_id ? { inReplyTo: p.sent_message_id, references: [p.sent_message_id] } : {}),
      });

      await appendToSent(mailRes.raw, senderEmail).catch(() => {});

      if (isTouch2Due) {
        await db.from('event_planners').update({
          notes: (p.notes ? p.notes + ' | ' : '') + `T2 Follow-up sent via ${senderEmail} (${sentAtIso.slice(0, 10)})`,
        }).eq('id', p.id);
      } else {
        await db.from('event_planners').update({
          sent_message_id: mailRes.messageId,
          notes: (p.notes ? p.notes + ' | ' : '') + `T1 sent via ${senderEmail} (${sentAtIso.slice(0, 10)})`,
        }).eq('id', p.id);
      }

      await logEvent(db, isTouch2Due ? 'event_planner_followup_sent' : 'event_planner_contacted', {
        planner_id: p.id,
        name: p.name,
        email: p.email,
        sender: senderEmail,
        touch: isTouch2Due ? 2 : 1,
        message_id: mailRes.messageId,
      }, null, actor).catch(() => {});

      sent++;
      if (isTouch1) contactedEmailsT1.add(cleanEmail);
      if (isDmitri) {
        dmitriSentToday++;
        dmitriSentThisRun++;
        dmitriLastSentMs = now.getTime();
      } else {
        igorSentToday++;
        igorSentThisRun++;
        igorLastSentMs = now.getTime();
      }
    } catch (err) {
      // Revert atomic claim if SMTP failed before transmission
      if (isTouch2Due) {
        await db.from('event_planners').update({ followup_sent_at: null }).eq('id', p.id);
      } else {
        await db.from('event_planners').update({ status: 'WANT_TO_CONTACT', sent_at: null }).eq('id', p.id);
      }
      console.error(`Failed to send event outreach to ${p.email}:`, (err as Error).message);
      await logEvent(db, 'event_planner_send_error', { planner_id: p.id, email: p.email, sender: senderEmail, error: (err as Error).message }, null, actor).catch(() => {});
    }
  }

  return {
    sent,
    total: planners.length,
    dmitri_sent_today: dmitriSentToday,
    dmitri_cap: DMITRI_CAP,
    igor_sent_today: igorSentToday,
    igor_cap: IGOR_CAP,
  };
}

/**
 * Polls both dmitri@dorogo.eu ('default') and igor@b2b-dorogo.it ('events') IMAP inboxes
 * for replies, bounces, and unsubscribes from Milano Home exhibitors (event_planners).
 * Automatically cancels Touch 2 follow-ups on real replies, bounces, or unsubscribes.
 */
export async function syncEventInbox(db: any, now = new Date()) {
  const fetchedByAccount: Array<{ account: 'default' | 'events'; messages: any[] }> = [];
  for (const account of ['default', 'events'] as const) {
    const stateKey = `event_inbox_uid_${account}`;
    const st = await getState(db, stateKey);
    const lastUid = st?.last_uid || null;

    let fetched: { messages: any[]; lastUid: number | null } = { messages: [], lastUid };
    try {
      fetched = await fetchNewMessages(lastUid, 20, account);
    } catch (_) {
      continue;
    }

    if (fetched.lastUid && fetched.lastUid !== lastUid) {
      await setState(db, stateKey, { last_uid: fetched.lastUid, updated_at: now.toISOString() });
    }
    if (fetched.messages?.length) {
      fetchedByAccount.push({ account, messages: fetched.messages });
    }
  }

  if (!fetchedByAccount.length) return { checked: 0, matched: 0, skipped: 'no_new_messages' };

  const { data: planners } = await db
    .from('event_planners')
    .select('id, name, email, status, followup_sent_at, notes')
    .eq('source', 'milano_home_2027');

  if (!planners || !planners.length) return { checked: 0, matched: 0 };

  const byEmail = new Map<string, any>();
  for (const p of planners) {
    if (p.email) byEmail.set(String(p.email).toLowerCase().trim(), p);
  }

  let matched = 0;
  let replies = 0;
  let bounces = 0;
  let unsubs = 0;

  for (const { messages } of fetchedByAccount) {
    for (const msg of messages) {
      const fromEmail = String(msg.fromEmail || '').toLowerCase().trim();
      const subj = String(msg.subject || '');
      const text = String(msg.text || '');
      const lowerSubj = subj.toLowerCase();
      const lowerText = text.toLowerCase();

      const isBounce =
        fromEmail.includes('mailer-daemon') ||
        fromEmail.includes('postmaster') ||
        lowerSubj.includes('undeliverable') ||
        lowerSubj.includes('returned mail') ||
        lowerSubj.includes('delivery status notification');

      let planner = byEmail.get(fromEmail);
      if (!planner && isBounce) {
        for (const [em, row] of byEmail.entries()) {
          if (lowerText.includes(em) || lowerSubj.includes(em)) {
            planner = row;
            break;
          }
        }
      }
      if (!planner) continue;
      matched++;

      const isUnsub =
        lowerSubj === 'unsubscribe' ||
        lowerSubj.includes('unsubscribe') ||
        lowerText.includes('unsubscribe me') ||
        lowerText.includes('remove me from');

      const isAutoReply =
        !isBounce &&
        !isUnsub &&
        (lowerSubj.includes('thank you for your email') ||
          lowerSubj.includes('automatic reply') ||
          lowerSubj.includes('out of office') ||
          lowerText.includes('allow us a day or two to get back') ||
          lowerText.includes('automatic reply') ||
          lowerText.includes('out of office'));

      if (isBounce || isUnsub) {
        const tag = isBounce ? 'Auto-detected Bounce' : 'Auto-detected Unsubscribe';
        await db.from('event_planners').update({
          status: 'NOT_RELEVANT',
          followup_sent_at: '2026-11-01T00:00:00Z',
          notes: (planner.notes ? planner.notes + ' | ' : '') + `${tag} (${now.toISOString().slice(0, 10)})`,
          updated_at: now.toISOString(),
        }).eq('id', planner.id);
        if (isBounce) bounces++;
        else unsubs++;
        await logEvent(db, isBounce ? 'event_planner_bounced' : 'event_planner_unsubscribed', {
          planner_id: planner.id,
          name: planner.name,
          email: planner.email,
          account,
          subject: subj,
        }, null, 'imap').catch(() => {});
      } else if (isAutoReply) {
        await logEvent(db, 'event_planner_auto_reply', {
          planner_id: planner.id,
          name: planner.name,
          email: planner.email,
          account,
          subject: subj,
        }, null, 'imap').catch(() => {});
      } else {
        // Real human reply — stop Touch 2 follow-ups and alert via Telegram
        const snippet = text.replace(/\s+/g, ' ').trim().slice(0, 160);
        await db.from('event_planners').update({
          followup_sent_at: '2026-11-01T00:00:00Z',
          notes: (planner.notes ? planner.notes + ' | ' : '') + `Replied (${now.toISOString().slice(0, 10)}): "${snippet}"`,
          updated_at: now.toISOString(),
        }).eq('id', planner.id);
        replies++;
        await logEvent(db, 'event_planner_replied', {
          planner_id: planner.id,
          name: planner.name,
          email: planner.email,
          account,
          subject: subj,
          snippet,
        }, null, 'imap').catch(() => {});
        await tgSend(
          `📩 <b>Milano Home Reply: ${planner.name}</b>\n` +
          `From: ${planner.email} (via ${account === 'events' ? 'igor@b2b-dorogo.it' : 'dmitri@dorogo.eu'})\n` +
          `Subject: ${subj}\n` +
          `<i>${snippet}</i>`
        ).catch(() => {});
      }
    }
  }

  return { matched, replies, bounces, unsubs };
}

// ---------------- Inbox & Conversational AI ----------------
export function formatThreadHistory(list: any[], excludeInboundId: string | null = null) {
  const hasSentOut = list.some((t: any) => t.direction === 'out' && t.state === 'sent');
  const filtered = list
    .filter((t: any) => {
      if (excludeInboundId && t.id === excludeInboundId) return false;
      if (t.direction === 'in') return !t.bounced;
      if (t.direction === 'out') return hasSentOut ? t.state === 'sent' : ['sent', 'approved', 'draft'].includes(t.state);
      return false;
    })
    .sort(
      (a: any, b: any) =>
        new Date(a.sent_at || a.replied_at || a.created_at || 0).getTime() -
        new Date(b.sent_at || b.replied_at || b.created_at || 0).getTime(),
    );

  return filtered
    .slice(-12)
    .map((t: any, idx: number) => {
      const who = t.direction === 'out' ? 'DOROGO (Dmitri)' : 'Planner';
      const at = (t.sent_at || t.replied_at || t.created_at || '').slice(0, 16);
      const subj = idx === 0 && t.subject ? `Subject: ${t.subject}\n` : '';
      return `[${who} · ${at}]\n${subj}${core.stripQuoted(t.body || '').slice(0, 1200)}`;
    })
    .join('\n\n---\n\n');
}

export async function classifyInboundMessage(
  db: any,
  msg: { from?: string; subject?: string; body?: string; autoSubmitted?: string },
  prospect_id: string | null = null,
  now = new Date(),
  { useAi = false }: { useAi?: boolean } = {},
) {
  let cls: any = core.classifyReply({ from: msg.from || '', subject: msg.subject || '', body: msg.body || '' }, now);
  if (/auto-(replied|generated)/i.test(msg.autoSubmitted || '') && cls.sentiment !== 'ooo' && cls.sentiment !== 'unsubscribe' && !cls.bounce) {
    cls = { ...cls, sentiment: 'ooo', intent: null, ooo_until: new Date(now.getTime() + 7 * 86400000).toISOString() };
  }
  const cleanText = core.stripQuoted(msg.body || '').trim();
  const shouldAskAi =
    useAi &&
    !cls.bounce &&
    !['ooo', 'unsubscribe'].includes(cls.sentiment) &&
    cleanText.length > 0 &&
    cls.confidence === 'low';

  if (shouldAskAi && integrations().gemini) {
    try {
      const ai: any = await gemini(db, 'classify', { body: cleanText.slice(0, 4000) }, prospect_id);
      if (ai?.sentiment) {
        cls = {
          ...cls,
          sentiment: ai.sentiment,
          intent: cls.intent || ai.intent || null,
          wedding_date: ai.wedding_date || cls.wedding_date || null,
          ai_summary: ai.summary,
          needs_human: Boolean(ai.needs_human),
          confidence: 'medium',
          by: 'ai',
        };
      }
    } catch (e) {
      console.error('classify AI error:', (e as Error).message);
    }
  }
  return cls;
}

export async function applyInbound(
  db: any,
  p: any,
  list: any[],
  inbound: any,
  cls: any,
  settings: any,
  templates: any[],
  now: Date,
  { dryRun = false }: { dryRun?: boolean } = {},
) {
  const fx: any = core.inboundEffects({ prospect: p, touches: list, cls, templates, settings, now, inbound });

  // Conversational AI for partner replies and challenging questions (single unified Gemini call)
  let needsHuman = Boolean(cls.needs_human);
  let escalationReason: string | null = cls.escalation_reason || null;
  let aiReplyMeta: any = null;
  const cleanReply = core.stripQuoted(inbound.body || '').trim();
  const isOngoingConversation = ['replied', 'rate_card_sent', 'in_conversation', 'quote_requested', 'active_partner'].includes(p.status);
  const needsConversationalDraft =
    !['ooo', 'unsubscribe'].includes(cls.sentiment) &&
    Boolean(fx.draft) &&
    (isOngoingConversation || !cls.intent || cls.intent === 'specific_question' || needsHuman || /\?/.test(cleanReply) || core.wordCount(cleanReply) >= 8);

  if (needsConversationalDraft && integrations().gemini && fx.draft) {
    try {
      const aiReply: any = await gemini(
        db,
        'partner_reply',
        {
          agency: p.agency_name,
          contact_name: p.contact_name || '',
          language: p.language || 'en',
          status: p.status,
          thread_history: formatThreadHistory(list, inbound?.id || null),
          latest_reply: cleanReply.slice(0, 3000),
        },
        p.id || null,
      );
      aiReplyMeta = aiReply;
      if (aiReply?.body) {
        fx.draft.body = aiReply.body;
        fx.draft.attach_rate_card = Boolean(aiReply.attach_rate_card || fx.draft.attach_rate_card);
        fx.draft.lint = core.lintMessage({ subject: fx.draft.subject, body: fx.draft.body, channel: fx.draft.channel, step: fx.draft.step_name });
        fx.draft.ai_generated = true;
      }
      // Enrich classification metadata from the unified partner_reply response
      const ruleIntent = cls.intent && cls.intent !== 'specific_question' ? cls.intent : null;
      if (aiReply?.intent || ruleIntent) {
        cls.intent = ruleIntent || aiReply.intent || cls.intent;
      }
      if (aiReply?.sentiment && !['ooo', 'unsubscribe'].includes(cls.sentiment)) {
        cls.sentiment =
          aiReply.sentiment === 'negative' && cls.intent && cls.intent !== 'has_supplier'
            ? 'neutral'
            : aiReply.sentiment;
      }
      if (aiReply?.wedding_date) cls.wedding_date = aiReply.wedding_date;
      if (aiReply?.summary) cls.ai_summary = aiReply.summary;
      cls.by = 'ai';
      cls.confidence = 'high';

      const rank = core.FUNNEL_RANK[p.status] ?? 0;
      const isNegativeOrNoEvents = Boolean(cls.has_no_events || cls.sentiment === 'negative' || cls.intent === 'not_now');
      if (!isNegativeOrNoEvents && cls.intent === 'asks_pricing' && rank < core.FUNNEL_RANK.quote_requested) fx.patch.status = 'quote_requested';
      if (!isNegativeOrNoEvents && cls.intent === 'meeting_request' && rank < core.FUNNEL_RANK.in_conversation) fx.patch.status = 'in_conversation';
      if (!isNegativeOrNoEvents && (['asks_pricing', 'meeting_request'].includes(cls.intent) || cls.wedding_date) && !fx.opportunity) {
        fx.opportunity = {
          prospect_id: p.id,
          stage: 'open',
          model: p.partner_model || null,
          wedding_date: cls.wedding_date || null,
          title: `${p.agency_name}${cls.wedding_date ? ` · ${cls.wedding_date}` : ''}`,
          notes: `Created from a reply (${cls.intent || 'wedding date'}).`,
        };
      } else if (fx.opportunity && cls.wedding_date && !fx.opportunity.wedding_date) {
        fx.opportunity.wedding_date = cls.wedding_date;
        fx.opportunity.title = `${p.agency_name} · ${cls.wedding_date}`;
      }

      needsHuman = Boolean(aiReply?.needs_human);
      escalationReason = aiReply?.escalation_reason || (needsHuman ? escalationReason : null);
      cls.needs_human = needsHuman;
      cls.escalation_reason = escalationReason;
    } catch (e) {
      console.error('partner_reply AI failed', (e as Error).message);
      needsHuman = true;
      escalationReason = escalationReason || 'AI could not draft a verified answer; human reply needed';
    }
  }

  fx.needs_human = needsHuman;
  fx.escalation_reason = escalationReason;
  fx.ai_reply = aiReplyMeta;

  if (dryRun) {
    return fx;
  }

  await db.from('prospects').update(fx.patch).eq('id', p.id);
  if (fx.skipIds.length) await db.from('touches').update({ state: 'skipped', error: 'Stopped: planner replied' }).in('id', fx.skipIds);
  for (const r of fx.reschedule) await db.from('touches').update({ scheduled_at: r.scheduled_at }).eq('id', r.id);
  if (fx.opportunity) {
    const { data: existing } = await db.from('opportunities').select('id').eq('prospect_id', p.id).neq('stage', 'lost').limit(1);
    if (!existing?.length) await db.from('opportunities').insert(fx.opportunity);
  }

  if (inbound?.id) {
    const updatedCls = { ...(inbound.classification || cls), needs_human: needsHuman, escalation_reason: escalationReason };
    await db.from('touches').update({ reply_sentiment: cls.sentiment, reply_intent: cls.intent, classification: updatedCls }).eq('id', inbound.id);
  }

  let insertedDraft: any = null;
  let autoApprovedRateCard = false;
  if (fx.draft) {
    if (inbound?.from_address && !fx.draft.to_address) fx.draft.to_address = inbound.from_address;
    const canAutoSendRateCard =
      cls.intent === 'wants_rate_card' &&
      !needsHuman &&
      !['unsubscribe', 'negative', 'ooo'].includes(cls.sentiment) &&
      Boolean(fx.draft.attach_rate_card) &&
      Boolean(fx.draft.body) &&
      !fx.draft.lint?.errors?.length;
    if (canAutoSendRateCard) {
      fx.draft.state = 'approved';
      fx.draft.approved_by = 'auto_ratecard';
      fx.draft.approved_at = now.toISOString();
      fx.draft.scheduled_at = new Date(now.getTime() + 4 * 60 * 1000).toISOString();
      autoApprovedRateCard = true;
    }
    const { data: insDraft } = await db.from('touches').insert(fx.draft).select().single();
    insertedDraft = insDraft || fx.draft;
  }

  await logEvent(db, 'reply_received', { sentiment: cls.sentiment, intent: cls.intent, summary: fx.summary, needs_human: needsHuman, escalation_reason: escalationReason, auto_ratecard: autoApprovedRateCard }, p.id);

  if (cls.sentiment !== 'ooo') {
    const head = autoApprovedRateCard
      ? '⚡ <b>Auto-sending rate card in 4 min</b>'
      : needsHuman
        ? '🚨 <b>Human reply needed</b>'
        : fx.alert
          ? '🟢 <b>Positive reply</b>'
          : cls.sentiment === 'unsubscribe'
            ? '⛔ <b>Opt-out</b>'
            : '💬 <b>New partner reply</b>';
    const reasonLine = needsHuman && escalationReason ? `\n⚠️ <b>Why:</b> ${tgEscape(escalationReason)}` : '';
    const draftLine = insertedDraft?.body ? `\n\n✍️ <b>${autoApprovedRateCard ? 'Queued reply (PDF attached):' : 'AI Draft ready:'}</b>\n<i>${tgEscape(insertedDraft.body.slice(0, 350))}</i>` : '';
    const buttons: any[] = [{ text: 'Open in app', url: appUrl(`prospect/${p.id}`) }];
    if (insertedDraft?.id && !insertedDraft.lint?.errors?.length && !needsHuman && !autoApprovedRateCard) {
      buttons.unshift({ text: '✅ Approve & Send Reply', data: `approve:${insertedDraft.id}` });
    }
    const footer = autoApprovedRateCard
      ? '\n\nNo action needed. Will send in ~4 min unless cancelled in the app.'
      : cls.sentiment !== 'unsubscribe'
        ? '\n\nAim to answer within 15 minutes.'
        : '';
    await tgSend(
      `${head} from <b>${tgEscape(p.agency_name)}</b>\n${tgEscape(fx.summary)}${reasonLine}\n\n💬 <i>"${tgEscape(core.stripQuoted(inbound.body || '').slice(0, 400))}"</i>${draftLine}${footer}`,
      [buttons],
    );
  }
  return fx;
}

export async function syncInbox(db: any, settings: any, now = new Date()) {
  if (!integrations().imap) return { skipped: 'imap_not_configured' };
  const state: any = await getState(db, 'imap');
  let fetched: any = { messages: [] };
  try {
    fetched = await fetchNewMessages(state.last_uid || null, 8, 'default');
  } catch (e) {
    await setState(db, 'imap', { ...state, last_error: (e as Error).message, last_attempt_at: now.toISOString() });
    throw e;
  }

  // Fetch from events mailbox (igor@b2b-dorogo.it) if configured
  if (env('EVENTS_IMAP_USER')) {
    try {
      const eventsState: any = await getState(db, 'imap_events');
      const eventsFetched = await fetchNewMessages(eventsState?.last_uid || null, 8, 'events');
      fetched.messages = [...(fetched.messages || []), ...(eventsFetched.messages || [])];
      if (eventsFetched.lastUid) {
        await setState(db, 'imap_events', { last_uid: eventsFetched.lastUid, last_check_at: now.toISOString() });
      }
    } catch (err) {
      console.warn('Events IMAP sync warning:', (err as Error).message);
    }
  }

  if (!fetched.messages?.length) {
    await setState(db, 'imap', { last_uid: fetched.lastUid || state.last_uid || null, last_sync_at: now.toISOString(), last_error: null, last_count: 0 });
    return { fetched: 0, stored: 0, bounces: 0, skipped: 'no_new_messages' };
  }

  const { prospects, touches, templates } = await loadAll(db);
  const { data: busPartners } = await db.from('bus_partners').select('*');
  const { data: carPartners } = await db.from('car_partners').select('id, name, base_city, email, outreach_stage, replied_at, notes');
  const { data: eventPlanners } = await db.from('event_planners').select('*');
  const stripSubjectPrefix = (s = '') => String(s || '').replace(/^(\s*(re|fwd|fw|r|rif|ответ|на)\s*:\s*)+/i, '').trim().toLowerCase();
  const PUBLIC_DOMAINS = new Set(['gmail.com', 'yahoo.com', 'hotmail.com', 'outlook.com', 'icloud.com', 'me.com', 'mail.ru', 'yandex.ru', 'bk.ru']);
  const byEmail = new Map();
  for (const p of prospects) {
    if (p.email) byEmail.set(p.email.toLowerCase(), p);
    if (p.alt_email) byEmail.set(p.alt_email.toLowerCase(), p);
    if (p.enrichment?.alt_email) byEmail.set(String(p.enrichment.alt_email).toLowerCase(), p);
  }
  const byMsg = new Map(touches.filter((t: any) => t.message_id).map((t: any) => [t.message_id, t]));
  const pById = new Map(prospects.map((p: any) => [p.id, p]));
  const saveAltEmail = async (prospect: any, altAddr: string) => {
    if (!prospect?.id || !altAddr || prospect.email?.toLowerCase() === altAddr.toLowerCase()) return;
    if (prospect.enrichment?.alt_email?.toLowerCase() === altAddr.toLowerCase()) return;
    const enrichment = { ...(prospect.enrichment || {}), alt_email: altAddr };
    prospect.enrichment = enrichment;
    prospect.alt_email = altAddr;
    byEmail.set(altAddr.toLowerCase(), prospect);
    await db.from('prospects').update({ enrichment }).eq('id', prospect.id);
  };
  let stored = 0, bounces = 0;
  for (const m of fetched.messages) {
    try {
      if (m.messageId && byMsg.has(m.messageId)) continue;
      const viaThread = [m.inReplyTo, ...m.references].map((id: string) => byMsg.get(id)).find(Boolean);
      const bounce = core.detectBounce({ from: m.from, subject: m.subject, body: m.text });
      if (bounce) {
        let failed = core.extractBounceFailedRecipient(m, settings?.from_email || 'dmitri@dorogo.eu');

        // Tier A: Match by outgoing sent touches to_address
        const sentTouch = failed ? touches.find((t: any) => t.direction === 'out' && t.to_address?.toLowerCase() === failed) : null;
        // Tier B: Match by In-Reply-To / References thread
        const viaThreadTouch = viaThread;
        // Tier C: Match by byEmail or known_bad_emails
        const pByEmail = failed ? (byEmail.get(failed) || prospects.find((x: any) => x.enrichment?.known_bad_emails?.includes(failed))) : null;
        // Tier D: Match by email occurrence in bounce body
        const pByBody = prospects.find((x: any) => x.email && m.text.toLowerCase().includes(x.email.toLowerCase()));

        const p: any = (sentTouch && pById.get(sentTouch.prospect_id)) ||
          (viaThreadTouch && pById.get(viaThreadTouch.prospect_id)) ||
          pByEmail ||
          pByBody;

        if (!p) {
          const bpBounce = (busPartners || []).find((bp: any) => bp.email && failed && bp.email.toLowerCase() === failed.toLowerCase());
          if (bpBounce) {
            const card = bpBounce.score_breakdown?.partner_card || {};
            const bounceNote = `Bounced (${now.toISOString().slice(0, 10)}): ${failed} rejected (${m.subject || 'Returned mail'}).`;
            const existingNotes = (card.client_notes || '').trim();
            const updatedNotes = existingNotes.includes(failed) ? existingNotes : (existingNotes ? `${existingNotes} | ${bounceNote}` : bounceNote);
            await db.from('bus_partners').update({
              status: 'TO_REVIEW',
              score_breakdown: {
                ...(bpBounce.score_breakdown || {}),
                partner_card: {
                  ...card,
                  email_status: 'bounced',
                  outreach_stage: 'bounced',
                  bounced_email: failed,
                  bounced_at: now.toISOString(),
                  client_notes: updatedNotes,
                },
              },
              updated_at: now.toISOString(),
            }).eq('id', bpBounce.id);
            await logEvent(db, 'bus_partner_bounce', { partner_id: bpBounce.id, name: bpBounce.name, failed, subject: m.subject }, null, 'imap');
            await tgSend(
              `⚠️ <b>Bus Partner Email Bounced</b>\n\n` +
              `Operator: <b>${tgEscape(bpBounce.name)}</b>\n` +
              `Recipient: <code>${failed}</code>\n` +
              `Type: ${bounce.hard ? 'Hard bounce' : 'Soft bounce'}\n` +
              `Status: Moved back to To Review.`,
            );
            bounces++;
            continue;
          }

          const cpBounce = (carPartners || []).find((cp: any) => cp.email && failed && cp.email.toLowerCase() === failed.toLowerCase());
          if (cpBounce) {
            const bounceNote = `Bounced (${now.toISOString().slice(0, 10)}): ${failed} rejected (${m.subject || 'Returned mail'}).`;
            const updatedNotes = (cpBounce.notes || '').includes(failed) ? cpBounce.notes : ((cpBounce.notes ? cpBounce.notes + ' | ' : '') + bounceNote);
            await db.from('car_partners').update({
              outreach_stage: 'bounced',
              email_status: 'bounced',
              notes: updatedNotes,
              updated_at: now.toISOString(),
            }).eq('id', cpBounce.id);
            await logEvent(db, 'car_partner_bounce', { partner_id: cpBounce.id, name: cpBounce.name, failed, subject: m.subject }, null, 'imap');
            await tgSend(
              `⚠️ <b>Car Partner Email Bounced</b>\n\n` +
              `Operator: <b>${tgEscape(cpBounce.name)}</b>\n` +
              `Recipient: <code>${failed}</code>\n` +
              `Type: ${bounce.hard ? 'Hard bounce' : 'Soft bounce'}`,
            );
            bounces++;
            continue;
          }

          const epBounce = (eventPlanners || []).find((ep: any) => ep.email && failed && ep.email.toLowerCase() === failed.toLowerCase());
          if (epBounce) {
            const bounceNote = `Bounced (${now.toISOString().slice(0, 10)}): ${failed} rejected (${m.subject || 'Returned mail'}).`;
            const updatedNotes = (epBounce.notes || '').includes(failed) ? epBounce.notes : ((epBounce.notes ? epBounce.notes + ' | ' : '') + bounceNote);
            await db.from('event_planners').update({
              status: 'NOT_RELEVANT',
              notes: updatedNotes,
              updated_at: now.toISOString(),
            }).eq('id', epBounce.id);
            await logEvent(db, 'event_planner_bounce', { planner_id: epBounce.id, name: epBounce.name, failed, subject: m.subject }, null, 'imap');
            if (integrations().telegram) {
              await tgSend(
                `⚠️ <b>Milano Home Exhibitor Email Bounced</b>\n\n` +
                `Company: <b>${tgEscape(epBounce.name)}</b>\n` +
                `Recipient: <code>${failed}</code>\n` +
                `Sender: <code>igor@b2b-dorogo.it</code>\n` +
                `Status: Marked NOT_RELEVANT to protect domain reputation.`,
              );
            }
            bounces++;
            continue;
          }

          await logEvent(db, 'bounce_unmatched', { failed, from: m.from, subject: m.subject, text: m.text?.slice(0, 500) });
          await tgSend(
            `⚠️ <b>Unmatched Email Bounce Received</b>\n\n` +
            `A bounce notice arrived for <code>${failed || m.from}</code> but could not be matched to an active prospect in the CRM.\n\n` +
            `Subject: <i>${tgEscape(m.subject)}</i>`,
          );
          continue;
        }

        // If failed recipient was not directly identified from bounce headers/body, fallback to matched prospect's email
        if (!failed && p.email) {
          failed = String(p.email).toLowerCase().trim();
        }

        const lastOut = sentTouch || [...touches].reverse().find((t: any) => t.prospect_id === p.id && t.direction === 'out' && t.state === 'sent' && t.channel === 'email');
        if (lastOut) await db.from('touches').update({ bounced: true }).eq('id', lastOut.id);

        // Safeguard: NEVER add our own sender address to known_bad_emails
        const sysSender = String(settings?.from_email || 'dmitri@dorogo.eu').toLowerCase().trim();
        const sysDomain = sysSender.includes('@') ? sysSender.split('@')[1] : 'dorogo.eu';
        const isBadEligible = (addr: string) => addr && addr !== sysSender && !addr.endsWith('@' + sysDomain) && !/^(mailer-daemon|postmaster|bounce)@/i.test(addr);

        const badToAdd = isBadEligible(failed) ? [failed] : (isBadEligible(p.email) ? [String(p.email).toLowerCase().trim()] : []);
        const existingBad = (p.enrichment?.known_bad_emails || []).filter((e: string) => isBadEligible(e));
        const knownBad = Array.from(new Set([...existingBad, ...badToAdd]));
        const updatedEnrichment = { ...(p.enrichment || {}), known_bad_emails: knownBad };

        const isCurrentEmail = !failed || p.email?.toLowerCase() === failed;
        const patch: any = {
          enrichment: updatedEnrichment,
        };
        if (isCurrentEmail) {
          patch.email_status = 'bounced';
          if (bounce.hard) {
            patch.do_not_contact = true;
            patch.status = 'do_not_contact';
          }
        }
        await db.from('prospects').update(patch).eq('id', p.id);
        await db.from('touches').update({ state: 'skipped', error: `Address bounced: ${failed || p.email}` }).eq('prospect_id', p.id).in('state', ['draft', 'approved']);
        await logEvent(db, 'bounce', { hard: bounce.hard, failed, subject: m.subject }, p.id);
        await tgSend(
          `⚠️ <b>Email Bounce Recorded</b>\n\n` +
          `Recipient: <code>${failed || p.email}</code>\n` +
          `Prospect: <b>${tgEscape(p.agency_name)}</b>\n` +
          `Type: ${bounce.hard ? 'Hard bounce (mailbox rejected)' : 'Soft bounce'}\n` +
          `Status: Quarantined, pending touches cancelled.`,
        );
        bounces++;
        continue;
      }

      // --- Check if incoming message is a reply from a Bus Partner ---
      const cleanFromEmail = (m.from || '').toLowerCase().trim();
      const bpMatch = (busPartners || []).find((bp: any) => {
        const bpEmail = (bp.email || '').toLowerCase().trim();
        if (bpEmail && (bpEmail === cleanFromEmail || cleanFromEmail.includes(bpEmail))) return true;
        const lastMsgId = bp.score_breakdown?.partner_card?.last_message_id;
        if (lastMsgId && (m.inReplyTo === lastMsgId || m.references?.includes(lastMsgId))) return true;
        return false;
      });

      if (bpMatch) {
        const parsed = core.parseBusPartnerReply(m.text || '', bpMatch);
        const card = bpMatch.score_breakdown?.partner_card || {};
        const updatedCard = {
          ...card,
          outreach_stage: 'replied',
          replied_at: m.date || now.toISOString(),
          ...(parsed.bus_models ? { bus_models: parsed.bus_models } : {}),
          ...(parsed.pax_capacity ? { pax_capacity: parsed.pax_capacity } : {}),
          ...(parsed.rate_hourly ? { rate_hourly: parsed.rate_hourly } : {}),
          ...(parsed.rate_standby ? { rate_standby: parsed.rate_standby } : {}),
          ...(parsed.whatsapp ? { whatsapp: parsed.whatsapp } : {}),
          last_reply_snippet: (m.text || '').slice(0, 500),
        };

        await db.from('bus_partners').update({
          status: 'CONTACTED',
          score_breakdown: { ...(bpMatch.score_breakdown || {}), partner_card: updatedCard },
          updated_at: now.toISOString(),
        }).eq('id', bpMatch.id);

        await logEvent(db, 'bus_partner_replied', {
          partner_id: bpMatch.id,
          name: bpMatch.name,
          email: bpMatch.email,
          subject: m.subject,
          parsed,
        }, null, 'imap');

        const ratesList = [
          parsed.rate_hourly ? `Hourly: <b>${tgEscape(parsed.rate_hourly)}</b>` : '',
          parsed.rate_standby ? `Standby: <b>${tgEscape(parsed.rate_standby)}</b>` : '',
        ].filter(Boolean).join(' · ');

        await tgSend(
          `🚌 <b>Bus Partner Replied!</b>\n\n` +
          `Operator: <b>${tgEscape(bpMatch.name)}</b> (${tgEscape(bpMatch.base_city || 'Northern Italy')})\n` +
          `From: <code>${tgEscape(m.from)}</code>\n` +
          `Subject: <i>${tgEscape(m.subject)}</i>\n\n` +
          `💬 <i>"${tgEscape(core.stripQuoted(m.text || '').slice(0, 600))}"</i>\n\n` +
          (ratesList ? `💶 <b>Extracted Rates:</b> ${ratesList}\n` : '') +
          (parsed.pax_capacity ? `👥 <b>Fleet Pax:</b> ${tgEscape(parsed.pax_capacity)}\n` : '') +
          (parsed.whatsapp ? `📱 <b>Direct WA:</b> ${tgEscape(parsed.whatsapp)}\n` : '') +
          `Target: Save standby/hourly rates for Lake Como dispatch file.`,
        );

        stored++;
        continue;
      }

      // Check E / V / S-Class Car Partner replies
      const cpMatch = (carPartners || []).find((cp: any) => cp.email && m.from && cp.email.toLowerCase() === m.from.toLowerCase());
      if (cpMatch) {
        const replySnippet = (core.stripQuoted(m.text || '') || m.text || '').slice(0, 500);
        await db.from('car_partners').update({
          outreach_stage: 'replied',
          replied_at: now.toISOString(),
          last_reply_snippet: replySnippet,
          updated_at: now.toISOString(),
        }).eq('id', cpMatch.id);

        await logEvent(db, 'car_partner_replied', {
          partner_id: cpMatch.id,
          name: cpMatch.name,
          email: cpMatch.email,
          from: m.from,
          subject: m.subject,
          snippet: replySnippet,
        }, null, 'imap');

        await tgSend(
          `🚗 <b>Car Partner Replied!</b>\n\n` +
          `Operator: <b>${tgEscape(cpMatch.name)}</b> (${tgEscape(cpMatch.base_city || 'Milano / Como')})\n` +
          `From: <code>${tgEscape(m.from)}</code>\n` +
          `Subject: <i>${tgEscape(m.subject)}</i>\n\n` +
          `💬 <i>"${tgEscape(replySnippet)}"</i>`,
        );

        stored++;
        continue;
      }

      // Check Milano Home / Event Exhibiting Teams replies
      const epMatch = (eventPlanners || []).find((ep: any) => {
        if (ep.email && m.from && ep.email.toLowerCase() === m.from.toLowerCase()) return true;
        return false;
      });

      if (epMatch) {
        const replySnippet = (core.stripQuoted(m.text || '') || m.text || '').slice(0, 500);
        await db.from('event_planners').update({
          status: 'APPROVED_PARTNER',
          notes: (epMatch.notes ? epMatch.notes + ' | ' : '') + `Replied (${now.toISOString().slice(0, 10)}): ${replySnippet.slice(0, 150)}`,
          updated_at: now.toISOString(),
        }).eq('id', epMatch.id);

        await logEvent(db, 'event_planner_replied', {
          planner_id: epMatch.id,
          name: epMatch.name,
          email: epMatch.email,
          from: m.from,
          subject: m.subject,
          snippet: replySnippet,
        }, null, 'imap');

        if (integrations().telegram) {
          await tgSend(
            `🏛️ <b>Milano Home Exhibitor Replied!</b>\n\n` +
            `Company: <b>${tgEscape(epMatch.name)}</b> (${tgEscape(epMatch.country || 'International')})\n` +
            `From: <code>${tgEscape(m.from)}</code> (${tgEscape(epMatch.contact_person || 'Team')})\n` +
            `Subject: <i>${tgEscape(m.subject)}</i>\n\n` +
            `💬 <i>"${tgEscape(replySnippet)}"</i>\n\n` +
            `Sender: <code>igor@b2b-dorogo.it</code>\n` +
            `Action: Send 1-page rate card or confirm vehicle allocation.`,
            [[{ text: 'Open Dashboard', url: appUrl('event_partners') }]]
          );
        }

        stored++;
        continue;
      }

      // Tier 1 & 2: Direct email match or In-Reply-To / References thread match
      let p: any = byEmail.get(m.from) || (viaThread && pById.get(viaThread.prospect_id));

      // Tier 3: Existing DB prospect match by Contact Name, Agency Name, Website in body/signature, or Sent Subject
      if (!p) {
        const cleanFromName = String(m.fromName || '').toLowerCase().trim();
        const cleanSubj = stripSubjectPrefix(m.subject);
        const bodyLower = String(m.text || '').toLowerCase();

        p = prospects.find((x: any) => {
          const cName = String(x.contact_name || '').toLowerCase().trim();
          const aName = String(x.agency_name || '').toLowerCase().trim();
          const wDom = x.website ? core.domainOf(x.website) : '';
          if (cleanFromName && cName.length >= 4 && (cleanFromName.includes(cName) || cName.includes(cleanFromName))) return true;
          if (cleanFromName && aName.length >= 4 && (cleanFromName.includes(aName) || aName.includes(cleanFromName))) return true;
          if (wDom && !PUBLIC_DOMAINS.has(wDom) && bodyLower.includes(wDom)) return true;
          return false;
        });

        if (!p && cleanSubj.length >= 10) {
          const matchingTouch = [...touches].reverse().find((t: any) =>
            t.direction === 'out' && t.state === 'sent' && t.subject && stripSubjectPrefix(t.subject) === cleanSubj
          );
          if (matchingTouch) p = pById.get(matchingTouch.prospect_id);
        }

        if (p) await saveAltEmail(p, m.from);
      }

      // Tier 4: Discovery Partner Catalog match (including substring match on fromName)
      if (!p && core.DISCOVERY_PARTNER_CATALOG) {
        const cleanFromName = String(m.fromName || '').toLowerCase().trim();
        const catMatch = core.DISCOVERY_PARTNER_CATALOG.find((c: any) => {
          const cName = String(c.contact_name || '').toLowerCase().trim();
          const aName = String(c.agency_name || '').toLowerCase().trim();
          return (
            (c.email && c.email.toLowerCase() === m.from.toLowerCase()) ||
            (c.alt_email && c.alt_email.toLowerCase() === m.from.toLowerCase()) ||
            (cleanFromName && cName.length >= 4 && (cleanFromName.includes(cName) || cName.includes(cleanFromName))) ||
            (cleanFromName && aName.length >= 4 && (cleanFromName.includes(aName) || aName.includes(cleanFromName)))
          );
        });
        if (catMatch) {
          const existingInDb = prospects.find((x: any) =>
            (catMatch.agency_name && x.agency_name?.toLowerCase() === catMatch.agency_name.toLowerCase()) ||
            (catMatch.website && x.website && core.domainOf(x.website) === core.domainOf(catMatch.website))
          );
          if (existingInDb) {
            p = existingInDb;
            await saveAltEmail(p, m.from);
          } else {
            const { alt_email, country, ...safeCat } = catMatch as any;
            const altAddr = catMatch.email && catMatch.email.toLowerCase() !== m.from.toLowerCase() ? m.from : alt_email;
            const newP = {
              ...safeCat,
              email: catMatch.email || m.from,
              enrichment: { ...(safeCat.enrichment || {}), ...(altAddr ? { alt_email: altAddr } : {}) },
              status: 'replied',
              created_at: now.toISOString(),
            };
            const { data: insP, error: pErr } = await db.from('prospects').insert(newP).select().single();
            if (!pErr && insP) {
              p = insP;
              prospects.push(p);
              pById.set(p.id, p);
              if (p.email) byEmail.set(p.email.toLowerCase(), p);
              if (altAddr) byEmail.set(altAddr.toLowerCase(), p);
            }
          }
        }
      }

      // Tier 5: Custom sender domain match
      if (!p) {
        const senderDomain = core.domainOf(m.from);
        if (senderDomain && !PUBLIC_DOMAINS.has(senderDomain)) {
          const domainMatch = prospects.find((x: any) => x.website && core.domainOf(x.website) === senderDomain);
          if (domainMatch) {
            p = domainMatch;
            await saveAltEmail(p, m.from);
          }
        }
      }

      // Tier 6: Organic Inbound Lead Auto-Creation (Only legitimate human inquiries, never automated/service/vendor mail)
      if (!p) {
        if (core.isSystemOrBotSender && core.isSystemOrBotSender(m.from, m.fromName, m.subject, m.autoSubmitted)) {
          continue;
        }
        const clsPre: any = await classifyInboundMessage(
          db,
          { from: m.from, subject: m.subject, body: m.text, autoSubmitted: m.autoSubmitted },
          null,
          now,
        );
        if (clsPre.bounce || ['unsubscribe', 'ooo'].includes(clsPre.sentiment)) {
          continue;
        }

        const inferredAgency = m.fromName || m.from.split('@')[0];
        const newLead = {
          agency_name: inferredAgency,
          contact_name: m.fromName || inferredAgency,
          email: m.from,
          source: 'inbound_inquiry',
          type: 'planner',
          segment: 'international',
          status: 'replied',
          notes: `Inbound email received on ${m.date}: "${m.subject}"`,
          created_at: now.toISOString(),
        };
        const { data: insLead, error: leadErr } = await db.from('prospects').insert(newLead).select().single();
        if (!leadErr && insLead) {
          p = insLead;
          prospects.push(p);
          pById.set(p.id, p);
          byEmail.set(p.email.toLowerCase(), p);
        }
      }
      if (!p) continue;
      const cls: any = await classifyInboundMessage(
        db,
        { from: m.from, subject: m.subject, body: m.text, autoSubmitted: m.autoSubmitted },
        p.id,
        now,
      );
      const row = {
        prospect_id: p.id, channel: 'email', direction: 'in', state: 'received', step_name: 'reply', subject: m.subject, body: m.text,
        replied_at: m.date, message_id: m.messageId, in_reply_to: m.inReplyTo, from_address: m.from,
        reply_sentiment: cls.sentiment, reply_intent: cls.intent, classification: cls,
      };
      const { data: ins, error } = await db.from('touches').insert(row).select().single();
      if (error) { if (error.code !== '23505') console.error(error.message); continue; }
      const fx = await applyInbound(db, p, touches.filter((t: any) => t.prospect_id === p.id), ins, cls, settings, templates, now);
      touches.push(ins);
      if (fx?.patch) Object.assign(p, fx.patch);
      stored++;
    } catch (msgErr) {
      console.error('syncInbox message error:', (msgErr as Error).message);
    }
  }
  await setState(db, 'imap', { last_uid: fetched.lastUid, last_sync_at: now.toISOString(), last_error: null, last_count: stored });
  return { fetched: fetched.messages.length, stored, bounces };
}

// ---------------- Human Check-up / Unanswered Reply Escalation ----------------
export async function checkUnansweredReplies(db: any, settings: any, now = new Date()) {
  if (!integrations().telegram) return { escalated: 0, skipped: 'telegram_not_configured' };
  const state: any = await getState(db, 'escalations');
  const notifiedIds: string[] = Array.isArray(state?.notified_ids) ? state.notified_ids : [];
  const { prospects, touches } = await loadAll(db);
  const overdue = core.findUnansweredReplies({ prospects, touches, settings, now, notifiedIds });
  if (!overdue.length) return { escalated: 0 };

  const newlyNotified: string[] = [];
  for (const item of overdue.slice(0, 10)) {
    const p = item.prospect;
    if (!p) continue;
    const snippet = core.stripQuoted(item.inbound.body || '').slice(0, 350);
    const reason = item.needsHumanReason
      ? `\n⚠️ <b>Reason:</b> ${tgEscape(item.needsHumanReason)}`
      : item.pendingDraft
        ? `\n✍️ A draft reply is waiting for your approval.`
        : `\n⚠️ No reply has been sent yet.`;
    const buttons: any[] = [{ text: 'Open Conversation', url: appUrl(`prospect/${p.id}`) }];
    if (item.pendingDraft?.id && item.pendingDraft.state === 'draft' && !item.pendingDraft.lint?.errors?.length && !item.needsHumanReason) {
      buttons.unshift({ text: '✅ Approve AI Draft', data: `approve:${item.pendingDraft.id}` });
    }
    await tgSend(
      `⏰ <b>Check-up: Partner reply waiting (${item.hoursWaiting}h)</b>\n<b>${tgEscape(p.agency_name)}</b> (${tgEscape(p.email || '')}) replied and hasn't received an answer yet.${reason}\n\n💬 <i>"${tgEscape(snippet)}"</i>`,
      [buttons],
    );
    await logEvent(db, 'unanswered_reply_escalated', { touch_id: item.inbound.id, hours_waiting: item.hoursWaiting }, p.id, 'cron');
    newlyNotified.push(item.inbound.id);
  }

  const mergedIds = [...new Set([...notifiedIds, ...newlyNotified])].slice(-500);
  await setState(db, 'escalations', { notified_ids: mergedIds, last_checked_at: now.toISOString() });
  return { escalated: newlyNotified.length };
}

// ---------------- Approve (Telegram, API) ----------------
export async function approveTouch(db: any, touchId: string, settings: any, actor: string, now = new Date()) {
  const { data: t } = await db.from('touches').select('*').eq('id', touchId).single();
  if (!t) throw new Error('Draft not found');
  if (t.state !== 'draft') return { ok: false, reason: `Already ${t.state}` };
  const lint = core.lintMessage({ subject: t.subject, body: t.body, channel: t.channel, step: t.step_name });
  if (lint.errors.length) return { ok: false, reason: lint.errors[0] };
  const { data: p } = await db.from('prospects').select('*').eq('id', t.prospect_id).single();
  if (core.isBlocked(p)) return { ok: false, reason: 'Do not contact' };
  const { data: all } = await db.from('touches').select('direction,channel,step_name,state,sent_at,scheduled_at');
  const at = core.scheduleApproved(t, p, settings, core.takenSlots(all || [], now), { now, firstSendAt: core.firstColdSend(all || []) });
  await db.from('touches').update({ state: 'approved', approved_by: actor, approved_at: now.toISOString(), scheduled_at: at ? at.toISOString() : null, lint }).eq('id', t.id);
  await logEvent(db, 'draft_approved', { touch_id: t.id, via: actor }, t.prospect_id, actor);
  // If this is a reply to a planner (or due immediately), send it right away instead of waiting for next cron tick
  if (integrations().smtp && (!core.COLD_STEPS.includes(t.step_name) || (at && at <= now))) {
    const sendRes = await sendDue(db, settings, now, { onlyTouchId: t.id, actor });
    if (sendRes.sent > 0) return { ok: true, sent_immediately: true, scheduled_at: now };
  }
  return { ok: true, scheduled_at: at };
}

// ---------------- Daily digest ----------------
export async function buildDigest(db: any, settings: any, now = new Date()) {
  const { prospects, touches, opps } = await loadAll(db);
  const { data: eventPlanners } = await db.from('event_planners').select('id, name, status, email');
  const by = group(touches);
  const pmap = new Map(prospects.map((p: any) => [p.id, p]));
  const drafts = touches.filter((t: any) => t.direction === 'out' && t.state === 'draft');
  const waiting = touches.filter((t: any) => core.isRealReply(t) && !t.handled_at && !(by.get(t.prospect_id) || []).some((o: any) => o.direction === 'out' && o.state === 'sent' && new Date(o.sent_at) > new Date(t.replied_at || t.created_at)));
  const late = waiting.filter((t: any) => core.daysBetween(t.replied_at || t.created_at, now) >= 1);
  const quotes = opps.filter((o: any) => o.stage === 'quote_sent' && o.quote_sent_at && core.daysBetween(o.quote_sent_at, now) >= 3);
  const nurture = prospects.filter((p: any) => p.status === 'nurture' && p.nurture_until && new Date(p.nurture_until) <= now);
  const name = (id: string) => tgEscape((pmap.get(id) as any)?.agency_name || '?');

  const epReady = (eventPlanners || []).filter((ep: any) => ep.status === 'WANT_TO_CONTACT').length;
  const epContacted = (eventPlanners || []).filter((ep: any) => ep.status === 'CONTACTED').length;
  const epWon = (eventPlanners || []).filter((ep: any) => ep.status === 'APPROVED_PARTNER').length;

  const lines = [
    `<b>📊 DOROGO Outreach Briefing · ${core.localDateKey(now, settings.timezone)}</b>`,
    settings.kill_switch ? '⛔ Kill switch is ON. Nothing is sending.' : '',
    '',
    `<b>💍 Dmitri (Wedding Desk · 24/day)</b>`,
    `• ✍️ ${drafts.length} draft${drafts.length === 1 ? '' : 's'} to approve`,
    `• 💬 ${waiting.length} repl${waiting.length === 1 ? 'y' : 'ies'} waiting${late.length ? ` (${late.length} over 24 h: ${late.slice(0, 4).map((t: any) => name(t.prospect_id)).join(', ')})` : ''}`,
    quotes.length ? `• 📄 ${quotes.length} quote${quotes.length === 1 ? '' : 's'} awaiting answer` : '',
    nurture.length ? `• 🌱 ${nurture.length} nurture lead${nurture.length === 1 ? '' : 's'} due: ${nurture.slice(0, 4).map((p: any) => tgEscape(p.agency_name)).join(', ')}` : '',
    '',
    `<b>🏛️ Igor (Milano Home Warm-Up · 6/day)</b>`,
    `• 📥 ${epReady} exhibiting teams queued`,
    `• 📤 ${epContacted} teams contacted`,
    epWon ? `• 🌟 ${epWon} exhibitor conversations active` : '',
  ].filter(Boolean);
  return { text: lines.join('\n'), drafts: drafts.slice(0, 8), pmap };
}

export async function sendDigest(db: any, settings: any, now = new Date(), force = false) {
  if (!integrations().telegram) return { skipped: 'telegram_not_configured' };
  const local = core.localParts(now, settings.timezone);
  const today = core.localDateKey(now, settings.timezone);
  const st: any = await getState(db, 'digest');
  if (!force && (st.last_date === today || local.hh * 60 + local.mm < 8 * 60 + 30)) return { skipped: 'not_time' };
  const d = await buildDigest(db, settings, now);
  await tgSend(d.text, [[{ text: 'Open Today', url: appUrl('today') }]]);
  await checkAndSendMonthlyVerificationAudit(db);
  if ((settings as any).notify_draft_cards === true) {
    for (const t of d.drafts) {
      if (t.step_name !== 'T1_intro') continue; // Never spam Telegram with approval cards for follow-ups
      const p: any = d.pmap.get(t.prospect_id);
      const lintNote = t.lint?.errors?.length ? `\n⚠️ ${tgEscape(t.lint.errors[0])}` : '';
      await tgSend(`<b>${tgEscape(p?.agency_name)}</b> · ${tgEscape(t.step_name)}${t.subject ? `\n<i>${tgEscape(t.subject)}</i>` : ''}\n\n${tgEscape((t.body || '').slice(0, 700))}${lintNote}`,
        [[{ text: '✅ Approve', data: `approve:${t.id}` }, { text: '⏭ Skip', data: `skip:${t.id}` }, { text: 'Edit', url: appUrl(`prospect/${t.prospect_id}`) }]]);
    }
  }
  await setState(db, 'digest', { last_date: today, sent_at: now.toISOString() });
  return { sent: true, drafts: d.drafts.length };
}

// ---------------- Jina Reader (r.jina.ai) + Offline Background Auto-Research ----------------
export async function fetchJinaSignals(rawUrl: string) {
  if (!rawUrl || core.isParkedOrDeadDomain(rawUrl)) return null;
  const cleanUrl = rawUrl.startsWith('http') ? rawUrl : `https://${rawUrl}`;
  try {
    const r = await fetch(`https://r.jina.ai/${cleanUrl}`, { signal: AbortSignal.timeout(7000) });
    if (!r.ok) return null;
    let md = await r.text();
    if (core.isParkedOrDeadDomain(cleanUrl, md)) return null;
    let contactSubUrl = '';
    const fullMatch = md.match(/https?:\/\/[^\s)]+\/(?:real-weddings|portfolio|weddings|stories|about-me|about|contact|contacts|contatti|for-vendors|collaborate)\/?/i);
    if (fullMatch && core.domainOf(fullMatch[0]) === core.domainOf(cleanUrl)) {
      contactSubUrl = fullMatch[0];
    } else {
      const relMatch = md.match(/\[[^\]]*(?:contact|contatti|vendor|fornitor)[^\]]*\]\(([^)]+)\)/i);
      if (relMatch && relMatch[1]) {
        const u = relMatch[1].trim();
        if (u.startsWith('http')) {
          if (core.domainOf(u) === core.domainOf(cleanUrl)) contactSubUrl = u;
        } else if (u.startsWith('/')) {
          try {
            contactSubUrl = `${new URL(cleanUrl).origin}${u}`;
          } catch { /* ignore malformed URL */ }
        }
      }
    }
    if (contactSubUrl) {
      try {
        const r2 = await fetch(`https://r.jina.ai/${contactSubUrl}`, { signal: AbortSignal.timeout(5500) });
        if (r2.ok) md += `\n${await r2.text()}`;
      } catch { /* ignore subpage timeout */ }
    }
    const emails = core.extractEmails(md);
    const venues = core.LAKE_VENUES.filter((v: any) => md.toLowerCase().includes(v.name.toLowerCase())).map((v: any) => v.name);
    const towns = core.LAKE_TOWNS.filter((t: string) => new RegExp(`\\b${t.toLowerCase()}\\b`, 'i').test(md));
    const story = core.extractUniqueStorySignals(md);
    return { emails, venues, towns, story, text: md.slice(0, 14000) };
  } catch {
    return null;
  }
}

export async function autoResearchPending(db: any, _settings: any, now = new Date()) {
  const { data: researchingRows, error } = await db
    .from('prospects')
    .select('*')
    .eq('status', 'researching')
    .limit(25);
  if (error) return { researched: 0, promoted: 0, discovered: 0 };

  const st: any = (await getState(db, 'auto_research')) || {};
  const checkedMap: Record<string, string> = st.checked || {};
  const DAY = 86400000;

  // 1. Up to 10 researching leads per run
  const queue = (researchingRows || []).filter((p: any) => {
    if (p.email && p.personalization_hook && (p.priority_score || 0) >= 65) return true;
    const last = checkedMap[p.id];
    if (last && now.getTime() - new Date(last).getTime() < DAY) return false;
    return !p.email || !p.personalization_hook;
  }).slice(0, 10);

  const { data: slimProspects } = await db
    .from('prospects')
    .select('id, agency_name, website, email, market, segment');
  const prospects = slimProspects || [];

  let researched = 0;
  let promoted = 0;
  let discovered = 0;

  const processOne = async (p: any) => {
    researched++;
    checkedMap[p.id] = now.toISOString();
    const seed: any = core.resolveProspectResearchSeed(p);
    const targetUrl = p.website || seed.website || '';
    let webStatus = 'unknown';
    if (targetUrl) {
      webStatus = await verifyWebsiteReachability(targetUrl);
    }
    const jina = (targetUrl && webStatus === 'active') ? await fetchJinaSignals(targetUrl) : null;

    const patch: Record<string, any> = {};
    if (targetUrl && !p.website && webStatus === 'active') patch.website = targetUrl;
    if (webStatus === 'broken') {
      patch.email_status = 'invalid';
      patch.notes = `${p.notes ? p.notes + ' · ' : ''}Website domain unreachable or parked`;
    }
    const rankedJinaEmails = core.rankUsableEmails(jina?.emails || [], targetUrl, p.type);
    const bestEmail = p.email || seed.email || rankedJinaEmails[0] || '';
    if (bestEmail && webStatus !== 'broken') {
      const emailDomain = core.domainOf(bestEmail);
      const mxStatus = await verifyDnsMx(emailDomain);
      if (mxStatus === 'no_mx') {
        patch.email_status = 'invalid';
      } else if (mxStatus === 'mx_ok') {
        patch.email_status = 'mx_ok';
        if (!p.email) patch.email = bestEmail;
      }
    }
    const bestContact = p.contact_name || seed.contact_name || jina?.story?.founderName || '';
    if (bestContact && !p.contact_name) patch.contact_name = bestContact;
    const bestLoc = p.location || seed.location || jina?.towns?.[0] || '';
    if (bestLoc && !p.location) patch.location = bestLoc;
    if (seed.segment && !p.segment) patch.segment = seed.segment;
    if (seed.rating && !p.rating) patch.rating = seed.rating;
    if (seed.verified_reviews_count && !p.verified_reviews_count) patch.verified_reviews_count = seed.verified_reviews_count;

    const venues = [...new Set([...(p.key_venues || []), ...(seed.key_venues || []), ...(jina?.venues || [])])];
    if (venues.length) patch.key_venues = venues;

    const inferredLang = core.inferLanguage({ ...p, ...patch });
    if (!p.language && inferredLang) patch.language = inferredLang;

    const preHook = { ...p, ...patch, language: inferredLang || p.language || 'en', personalization_hook: '' };
    const existingHook = String(p.personalization_hook || '').trim();
    const hasRichExisting = existingHook && !/^We note(d)?\b/i.test(existingHook);
    let hookText = hasRichExisting ? existingHook : '';
    if (!hookText && (seed.personalization_hook || jina?.story?.couples?.length)) {
      hookText = core.buildVerifiedFallbackHook(preHook, jina?.story);
    }
    if (!hookText && integrations().gemini && jina?.text) {
      try {
        const aiOut: any = await gemini(db, 'hook', { agency: p.agency_name, language: preHook.language, page: jina.text }, p.id);
        if (aiOut?.hook && !/^We note(d)?\b/i.test(aiOut.hook)) hookText = aiOut.hook;
      } catch { /* fallback below */ }
    }
    if (!hookText) hookText = core.buildVerifiedFallbackHook(preHook, jina?.story);
    if (hookText && hookText !== existingHook) {
      patch.personalization_hook = hookText;
      patch.hook_type = seed.hook_type || (jina?.story?.couples?.length ? 'event' : venues.length ? 'venue' : 'aesthetic');
      patch.hook_confidence = 'high';
      patch.hook_needs_review = false;
      patch.hook_source_url = targetUrl || null;
    }

    const merged = { ...p, ...patch };
    const score = core.priorityScore(merged).score;
    patch.priority_score = score;

    if (merged.email && merged.personalization_hook && score >= 65 && merged.email_status !== 'invalid' && webStatus !== 'broken') {
      patch.status = 'ready';
      promoted++;
    }

    if (Object.keys(patch).length > 0) {
      await db.from('prospects').update(patch).eq('id', p.id);
    }
  };

  // Run in parallel waves of 3 so 10 leads finish in ~8-10 seconds without hitting Edge Function timeout
  for (let i = 0; i < queue.length; i += 3) {
    await Promise.all(queue.slice(i, i + 3).map(processOne));
  }

  // 2. Auto-import up to 2 new verified luxury partners (>= 65/100) per run (70% international / 30% local target)
  const isIntl = (p: any) => (p.market && p.market !== 'it') || p.segment === 'international';
  const existingIntl = prospects.filter(isIntl).length;
  const existingLocal = prospects.filter((p: any) => !isIntl(p)).length;

  const available = (core.DISCOVERY_PARTNER_CATALOG || [])
    .filter((c: any) => core.findDuplicates(c, prospects).length === 0)
    .sort((a: any, b: any) => (core.priorityScore(b).score || 0) - (core.priorityScore(a).score || 0));
  const intlPool = available.filter(isIntl);
  const localPool = available.filter((c: any) => !isIntl(c));

  const toImport: any[] = [];
  const maxPerRun = 2;

  for (let step = 0; step < maxPerRun; step++) {
    const totalNow = (existingIntl + existingLocal + toImport.length) || 1;
    const intlRatio = (existingIntl + toImport.filter(isIntl).length) / totalNow;

    if (intlRatio < 0.70 && intlPool.length > 0) {
      toImport.push(intlPool.shift()!);
    } else if (localPool.length > 0) {
      toImport.push(localPool.shift()!);
    } else if (intlPool.length > 0) {
      toImport.push(intlPool.shift()!);
    }
  }

  if (toImport.length > 0) {
    for (const item of toImport) {
      const emailDomain = core.domainOf(item.email);
      const [mxStatus, webStatus] = await Promise.all([
        verifyDnsMx(emailDomain),
        verifyWebsiteReachability(item.website),
      ]);
      if (mxStatus === 'no_mx' || webStatus === 'broken') continue;
      const jina = await fetchJinaSignals(item.website);
      const sanitized = core.sanitizeCatalogProspect(item);
      const rankedJinaEmails = core.rankUsableEmails(jina?.emails || [], item.website, item.type);
      const verifiedEmail = rankedJinaEmails.length ? rankedJinaEmails[0] : sanitized.email;
      const candidate: any = {
        ...sanitized,
        email: verifiedEmail || sanitized.email,
        key_venues: [...new Set([...(sanitized.key_venues || []), ...(jina?.venues || [])])],
      };
      candidate.language = core.inferLanguage(candidate);
      candidate.personalization_hook = core.buildVerifiedFallbackHook(candidate, jina?.story);
      const sc = core.priorityScore(candidate).score;
      if (sc >= 65 && candidate.email && candidate.personalization_hook) {
        candidate.priority_score = sc;
        candidate.status = 'ready';
        candidate.hook_confidence = 'high';
        candidate.hook_needs_review = false;
        candidate.hook_source_url = candidate.website;
        candidate.email_status = 'mx_ok';
        const { error: insErr } = await db.from('prospects').insert(candidate);
        if (!insErr) discovered++;
      }
    }
  }

  await setState(db, 'auto_research', { checked: checkedMap, last_run_at: now.toISOString() });
  return { researched, promoted, discovered };
}

