// SMTP sending and IMAP reading for the outreach mailbox (booking@dorogo.eu or an outreach@ address).
// Plain-text mail with proper threading headers. Open tracking is off unless settings.track_opens is on.
import nodemailer from 'npm:nodemailer@6.9.16';
import MailComposer from 'npm:nodemailer@6.9.16/lib/mail-composer/index.js';
import { ImapFlow } from 'npm:imapflow@1.0.171';
import { simpleParser } from 'npm:mailparser@3.7.2';
import { env } from './server.ts';
import { renderDorogoLuxuryHtmlEmail } from './core/drafts.js';

export function smtpConfig(account = 'default') {
  if (account === 'events' || account === 'igor@b2b-dorogo.it') {
    const port = +env('EVENTS_SMTP_PORT', '465');
    return {
      host: env('EVENTS_SMTP_HOST', 'smtp.hostinger.com'),
      port,
      secure: port === 465,
      auth: { user: env('EVENTS_SMTP_USER', 'igor@b2b-dorogo.it'), pass: env('EVENTS_SMTP_PASS') },
    };
  }
  const port = +env('OUTREACH_SMTP_PORT', '465');
  return {
    host: env('OUTREACH_SMTP_HOST'), port, secure: port === 465,
    auth: { user: env('OUTREACH_SMTP_USER'), pass: env('OUTREACH_SMTP_PASS') },
  };
}

export function imapConfig(account = 'default') {
  if (account === 'events' || account === 'igor@b2b-dorogo.it') {
    return {
      host: env('EVENTS_IMAP_HOST', 'imap.hostinger.com'),
      port: +env('EVENTS_IMAP_PORT', '993'),
      secure: true,
      auth: { user: env('EVENTS_IMAP_USER', 'igor@b2b-dorogo.it'), pass: env('EVENTS_IMAP_PASS') },
      logger: false,
      connectionTimeout: 8000,
      greetingTimeout: 5000,
      socketTimeout: 8000,
    };
  }
  return {
    host: env('OUTREACH_IMAP_HOST'), port: +env('OUTREACH_IMAP_PORT', '993'), secure: true,
    auth: { user: env('OUTREACH_IMAP_USER') || env('OUTREACH_SMTP_USER'), pass: env('OUTREACH_IMAP_PASS') || env('OUTREACH_SMTP_PASS') },
    logger: false,
    connectionTimeout: 8000,
    greetingTimeout: 5000,
    socketTimeout: 8000,
  };
}

export async function verifySmtp(account = 'default') {
  const t = nodemailer.createTransport(smtpConfig(account));
  await t.verify();
  return true;
}

/**
 * Build and send one message using the DOROGO Executive Email template (Design 1 + plain-text fallback).
 * Returns { messageId, raw }.
 * opts: { fromName, fromEmail, replyTo, to, cc, subject, text, inReplyTo, references[], attachments[], pixelUrl }
 */
export async function sendMail(opts: any) {
  const domain = (opts.fromEmail.split('@')[1] || 'dorogo.eu').trim();
  const messageId = `<${crypto.randomUUID()}@${domain}>`;

  const toList = (Array.isArray(opts.to) ? opts.to : String(opts.to || '').split(','))
    .map((s: string) => s.trim())
    .filter(Boolean);

  const ccList = opts.cc
    ? (Array.isArray(opts.cc) ? opts.cc : String(opts.cc).split(','))
        .map((s: string) => s.trim())
        .filter(Boolean)
    : [];

  const envelopeRecipients = [...toList, ...ccList];

  const isEvent = String(opts.fromEmail || '').toLowerCase().includes('b2b-dorogo.it') || String(opts.fromEmail || '').toLowerCase().startsWith('igor@');
  const account = isEvent ? 'events' : 'default';

  const igorHtmlSig = `
<div style="margin: 24px 0 0 0; color: #71717A; font-size: 13px; line-height: 1.5;">
  <p style="margin: 0 0 8px 0; color: #71717A;">―</p>
  <p style="margin: 0 0 2px 0;"><strong style="color: #18181B;">Igor</strong></p>
  <p style="margin: 0 0 16px 0; color: #71717A;">Trade & Event Logistics</p>
  <p style="margin: 0 0 4px 0;"><strong style="color: #18181B;">DOROGO | PRIVATE TRANSPORTATION</strong></p>
  <p style="margin: 0 0 2px 0; color: #71717A;">WhatsApp: +39 378 094 0554</p>
  <p style="margin: 0 0 2px 0; color: #71717A;">Email: <a href="mailto:igor@b2b-dorogo.it" style="color: #18181B; text-decoration: none !important;">igor@b2b-dorogo.it</a></p>
  <p style="margin: 0; color: #71717A;">Web: <a href="https://dorogo.eu" style="color: #18181B; text-decoration: none !important;">dorogo.eu</a></p>
</div>`;

  let renderedHtml = opts.html;
  if (!renderedHtml) {
    if (isEvent) {
      const bodyHtmlEscaped = String(opts.text || '')
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/\n\n/g, '</p><p style="margin: 0 0 16px 0;">')
        .replace(/\n/g, '<br>');
      renderedHtml = `<!DOCTYPE html><html><body style="margin:0;padding:24px 16px;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,sans-serif;font-size:14px;line-height:1.6;color:#18181B;"><div style="margin-bottom:16px;"><p style="margin:0 0 16px 0;">${bodyHtmlEscaped}</p></div>${igorHtmlSig}</body></html>`;
    } else {
      renderedHtml = renderDorogoLuxuryHtmlEmail(opts.text, { fromEmail: opts.fromEmail, pixelUrl: opts.pixelUrl, footerStyle: opts.footerStyle || 'wordmark' });
    }
  }

  const mail: any = {
    from: { name: opts.fromName, address: opts.fromEmail },
    to: toList.join(', '),
    replyTo: opts.replyTo || opts.fromEmail,
    subject: opts.subject,
    text: opts.text,
    html: renderedHtml,
    messageId,
    headers: { 'List-Unsubscribe': `<mailto:${opts.fromEmail}?subject=unsubscribe>` },
    attachments: opts.attachments || [],
  };
  if (ccList.length > 0) {
    mail.cc = ccList.join(', ');
  }
  if (opts.inReplyTo) mail.inReplyTo = opts.inReplyTo;
  if (opts.references?.length) mail.references = opts.references;
  const raw: Uint8Array = await new Promise((resolve, reject) =>
    new MailComposer(mail).compile().build((err: Error, msg: Uint8Array) => (err ? reject(err) : resolve(msg))));
  const t = nodemailer.createTransport(smtpConfig(account));
  await t.sendMail({ envelope: { from: opts.fromEmail, to: envelopeRecipients }, raw });
  return { messageId, raw };
}

// Put a copy in the mailbox's Sent folder so sender sees outreach in their normal mail client.
export async function appendToSent(raw: Uint8Array, fromEmail = 'dmitri@dorogo.eu') {
  const isEvent = String(fromEmail || '').toLowerCase().includes('b2b-dorogo.it') || String(fromEmail || '').toLowerCase().startsWith('igor@');
  const folder = isEvent ? env('EVENTS_IMAP_SENT_FOLDER', 'Sent') : env('OUTREACH_IMAP_SENT_FOLDER', 'Sent');
  const imapHost = isEvent ? env('EVENTS_IMAP_HOST', 'imap.hostinger.com') : env('OUTREACH_IMAP_HOST');
  if (!folder || !imapHost) return false;
  const client = new ImapFlow(imapConfig(isEvent ? 'events' : 'default'));
  await client.connect();
  try { await client.append(folder, raw, ['\\Seen']); } finally { await client.logout(); }
  return true;
}

function htmlToPlainText(html: string): string {
  if (!html) return '';
  return String(html)
    .replace(/<style[\s\S]*?<\/style>/gi, '')
    .replace(/<script[\s\S]*?<\/script>/gi, '')
    .replace(/<blockquote[\s\S]*?<\/blockquote>/gi, '')
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<\/(div|p|tr|li|h[1-6])>/gi, '\n')
    .replace(/<[^>]+>/g, '')
    .replace(/&nbsp;/gi, ' ')
    .replace(/&amp;/gi, '&')
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&quot;/gi, '"')
    .replace(/&#39;/gi, "'")
    .replace(/\r/g, '')
    .replace(/[ \t]+\n/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

/**
 * New messages in INBOX (and recent bounces in INBOX.Junk) since the last UID.
 * Returns { messages, lastUid }.
 * Only metadata and text are kept; attachments are ignored.
 */
export async function fetchNewMessages(lastUid: number | null, maxMessages = 50, account = 'default') {
  const client = new ImapFlow(imapConfig(account));
  await client.connect();
  const out: any[] = [];
  let newest = lastUid || 0;
  try {
    let isCatchUp = false;
    // 1. Fetch from INBOX (bounded UID batching to avoid edge timeout)
    const lock = await client.getMailboxLock('INBOX');
    try {
      const range = lastUid ? { uid: `${lastUid + 1}:*` } : { since: new Date(Date.now() - 3 * 86400000) };
      const found = await client.search(range as any, { uid: true });
      const newUids = (Array.isArray(found) ? found : [])
        .filter((u: number) => !lastUid || u > lastUid)
        .sort((a: number, b: number) => a - b);
      isCatchUp = newUids.length > maxMessages;
      const batchUids = newUids.slice(0, maxMessages);
      if (batchUids.length > 0) {
        for await (const msg of client.fetch(batchUids as any, { uid: true, source: { start: 0, maxLength: 65536 }, envelope: true }, { uid: true })) {
          if (lastUid && msg.uid <= lastUid) continue;
          newest = Math.max(newest, msg.uid);
          const parsed: any = await simpleParser(msg.source);
          const bodyText = String(parsed.text || '').trim() || htmlToPlainText(String(parsed.html || ''));
          out.push({
            uid: msg.uid,
            messageId: parsed.messageId || null,
            inReplyTo: parsed.inReplyTo || null,
            references: Array.isArray(parsed.references) ? parsed.references : parsed.references ? [parsed.references] : [],
            from: parsed.from?.value?.[0]?.address?.toLowerCase() || '',
            fromName: parsed.from?.value?.[0]?.name || '',
            subject: parsed.subject || '',
            date: (parsed.date || new Date()).toISOString(),
            text: bodyText.slice(0, 20000),
            autoSubmitted: String(parsed.headers?.get('auto-submitted') || ''),
            failedRecipients: String(parsed.headers?.get('x-failed-recipients') || ''),
          });
        }
      }
    } finally {
      lock.release();
    }

    // 2. Fetch recent messages from INBOX.Junk to catch misfiled bounce notices (skip during INBOX catch-up)
    if (!isCatchUp) {
      try {
        const junkLock = await client.getMailboxLock('INBOX.Junk');
        try {
          const junkRange = { since: new Date(Date.now() - 3 * 86400000) };
          const junkFound = await client.search(junkRange as any, { uid: true });
          const junkUids = (Array.isArray(junkFound) ? junkFound : [])
            .sort((a: number, b: number) => a - b)
            .slice(-5);
          if (junkUids.length > 0) {
            for await (const msg of client.fetch(junkUids as any, { uid: true, source: { start: 0, maxLength: 65536 }, envelope: true }, { uid: true })) {
              const parsed: any = await simpleParser(msg.source);
              const bodyText = String(parsed.text || '').trim() || htmlToPlainText(String(parsed.html || ''));
              out.push({
                uid: null, // Junk folder has separate UIDs, do not mix with INBOX newest
                folder: 'INBOX.Junk',
                messageId: parsed.messageId || null,
                inReplyTo: parsed.inReplyTo || null,
                references: Array.isArray(parsed.references) ? parsed.references : parsed.references ? [parsed.references] : [],
                from: parsed.from?.value?.[0]?.address?.toLowerCase() || '',
                fromName: parsed.from?.value?.[0]?.name || '',
                subject: parsed.subject || '',
                date: (parsed.date || new Date()).toISOString(),
                text: bodyText.slice(0, 20000),
                autoSubmitted: String(parsed.headers?.get('auto-submitted') || ''),
                failedRecipients: String(parsed.headers?.get('x-failed-recipients') || ''),
              });
            }
          }
        } finally {
          junkLock.release();
        }
      } catch {
        // INBOX.Junk is optional; ignore if not present or empty
      }
    }
  } finally {
    try { await client.logout(); } catch { client.close(); }
  }
  return { messages: out, lastUid: newest };
}
