#!/usr/bin/env node
/**
 * DOROGO Car Fleet Outreach Sender (E / V / S-Class)
 * - Uses Hostinger SMTP credentials from .env.local (dmitri@dorogo.eu)
 * - Weekend sending ENABLED (Fri Batch 1: 5, Sat Batch 2: 10, Sun Batch 3: 10)
 * - Follow-up mode (--followups): Day +3 after sent_at if no reply recorded
 *
 * Usage:
 *   node scripts/send_car_outreach.cjs --batch 1 --dry-run
 *   node scripts/send_car_outreach.cjs --batch 1 --delay 90
 *   node scripts/send_car_outreach.cjs --batch 2 --dry-run
 *   node scripts/send_car_outreach.cjs --batch 3 --dry-run
 *   node scripts/send_car_outreach.cjs --followups --dry-run
 */
'use strict';

const fs = require('fs');
const path = require('path');
const tls = require('tls');
const readline = require('readline');

const ROOT = path.resolve(__dirname, '..');
const DATA_PATH = path.join(ROOT, 'data', 'car_partners.json');
const ENV_PATH = path.join(ROOT, '.env.local');

function loadEnv() {
  const out = {};
  if (!fs.existsSync(ENV_PATH)) return out;
  for (const raw of fs.readFileSync(ENV_PATH, 'utf8').split(/\r?\n/)) {
    const line = raw.trim();
    if (!line || line.startsWith('#')) continue;
    const eq = line.indexOf('=');
    if (eq === -1) continue;
    out[line.slice(0, eq).trim()] = line.slice(eq + 1).trim();
  }
  return out;
}

function parseArgs(argv) {
  const args = { dryRun: false, batch: null, followups: false, delay: 90, limit: Infinity };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--dry-run') args.dryRun = true;
    else if (a === '--followups') args.followups = true;
    else if (a === '--batch') args.batch = parseInt(argv[++i], 10);
    else if (a === '--delay') args.delay = Math.max(0, parseInt(argv[++i], 10) || 0);
    else if (a === '--limit') args.limit = Math.max(1, parseInt(argv[++i], 10) || Infinity);
  }
  return args;
}

function cleanBrandName(name = '') {
  return String(name).replace(/\s*\([^)]*\)\s*/g, '').trim();
}

function buildIntroEmail(partner) {
  const brand = cleanBrandName(partner.name);
  const greeting = brand ? `Buongiorno team ${brand},` : 'Buongiorno,';
  const subject = 'Richiesta listino B2B netto 2027 (Mercedes Classe E / V / S) – Milano e Lago di Como';
  const text = [
    greeting,
    '',
    'mi chiamo Dmitri, Senior Transport Coordinator di DOROGO (servizi NCC privati VIP tra Milano, aeroporti e Lago di Como).',
    '',
    'Stiamo ampliando la nostra rete di partner diretti con flotta propria per collaborazioni B2B continuative e trasferimenti in esubero su Mercedes Classe E, Classe V e Classe S.',
    '',
    'Se operate con mezzi di proprietà e siete interessati a collaborare, potreste inviarci:',
    '1. Tariffario B2B netto 2027 (MXP / LIN / BGY ⇄ Milano e Lago di Como, più disposizione 4h/8h), indicando se IVA 10% esclusa o inclusa;',
    '2. Anni dei mezzi e numero di vetture di proprietà per ciascuna classe (E / V / S);',
    '3. Eventuali maggiorazioni o minimi orari durante Fashion Week, Salone del Mobile e GP Monza;',
    '4. Un numero WhatsApp operativo per conferme rapide.',
    '',
    'Grazie in anticipo e buon lavoro,',
    'Dmitri',
    'Senior Transport Coordinator · DOROGO',
    'dmitri@dorogo.eu · dorogo.eu',
  ].join('\n');
  return { subject, text };
}

function buildFollowupEmail(partner) {
  const brand = cleanBrandName(partner.name);
  const greeting = brand ? `Buongiorno team ${brand},` : 'Buongiorno,';
  const subject = 'Re: Richiesta listino B2B netto 2027 (Mercedes Classe E / V / S) – Milano e Lago di Como';
  const text = [
    greeting,
    '',
    'riprendo brevemente la mia email di qualche giorno fa: stiamo definendo i partner diretti per il 2027 sulla tratta Milano / aeroporti / Lago di Como (Mercedes Classe E, V e S).',
    '',
    'Se avete piacere a collaborare, vi basta risponderci anche con il listino B2B netto 2027 (indicando IVA esclusa/inclusa), numero/anno dei mezzi di proprietà ed eventuali supplementi per Fashion Week, Salone e GP Monza.',
    '',
    'Grazie e buona giornata,',
    'Dmitri',
    'Senior Transport Coordinator · DOROGO',
    'dmitri@dorogo.eu · dorogo.eu',
  ].join('\n');
  return { subject, text };
}

function encodeHeader(str) {
  if (/^[\x20-\x7E]*$/.test(str)) return str;
  return `=?UTF-8?B?${Buffer.from(str, 'utf8').toString('base64')}?=`;
}

function sendSmtp({ host, port, user, pass, from, to, subject, text }) {
  return new Promise((resolve, reject) => {
    const socket = tls.connect(port, host, { minVersion: 'TLSv1.2' });
    socket.setEncoding('utf8');
    let step = 0;
    let settled = false;
    const rl = readline.createInterface({ input: socket });

    const done = (err, val) => {
      if (settled) return;
      settled = true;
      try { socket.end(); } catch {}
      if (err) reject(err); else resolve(val);
    };

    const dateHdr = new Date().toUTCString();
    const msgId = `<${Date.now()}.${Math.random().toString(36).slice(2)}@dorogo.eu>`;
    const payload = [
      `From: "Dmitri - DOROGO" <${from}>`,
      `To: <${to}>`,
      `Reply-To: <${from}>`,
      `Subject: ${encodeHeader(subject)}`,
      `Date: ${dateHdr}`,
      `Message-ID: ${msgId}`,
      'MIME-Version: 1.0',
      'Content-Type: text/plain; charset=UTF-8',
      'Content-Transfer-Encoding: 8bit',
      '',
      text.replace(/\r?\n/g, '\r\n').replace(/^\./gm, '..'),
      '.',
      '',
    ].join('\r\n');

    rl.on('line', (line) => {
      const code = parseInt(line.substring(0, 3), 10);
      if (line.charAt(3) === '-') return;
      try {
        if (step === 0 && code === 220) {
          step++;
          socket.write('EHLO dorogo.eu\r\n');
        } else if (step === 1 && code === 250) {
          step++;
          socket.write('AUTH LOGIN\r\n');
        } else if (step === 2 && code === 334) {
          step++;
          socket.write(Buffer.from(user).toString('base64') + '\r\n');
        } else if (step === 3 && code === 334) {
          step++;
          socket.write(Buffer.from(pass).toString('base64') + '\r\n');
        } else if (step === 4 && code === 235) {
          step++;
          socket.write(`MAIL FROM:<${from}>\r\n`);
        } else if (step === 5 && code === 250) {
          step++;
          socket.write(`RCPT TO:<${to}>\r\n`);
        } else if (step === 6 && code === 250) {
          step++;
          socket.write('DATA\r\n');
        } else if (step === 7 && code === 354) {
          step++;
          socket.write(payload);
        } else if (step === 8 && code === 250) {
          step++;
          socket.write('QUIT\r\n');
          done(null, { ok: true, msgId });
        } else if (code >= 400) {
          done(new Error(`SMTP Error [${code}]: ${line}`));
        }
      } catch (err) {
        done(err);
      }
    });

    socket.on('error', (err) => done(err));
    socket.setTimeout(20000, () => done(new Error('SMTP Timeout')));
  });
}

function sleep(ms) {
  return new Promise((r) => setTimeout(r, ms));
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  const env = loadEnv();
  const smtp = {
    host: env.OUTREACH_SMTP_HOST || 'smtp.hostinger.com',
    port: parseInt(env.OUTREACH_SMTP_PORT || '465', 10),
    user: env.OUTREACH_SMTP_USER || 'dmitri@dorogo.eu',
    pass: env.OUTREACH_SMTP_PASS || '',
    from: env.OUTREACH_FROM_EMAIL || 'dmitri@dorogo.eu',
  };

  if (!args.dryRun && !smtp.pass) {
    console.error('ERROR: OUTREACH_SMTP_PASS missing in .env.local');
    process.exit(1);
  }

  const list = JSON.parse(fs.readFileSync(DATA_PATH, 'utf8'));
  const now = Date.now();
  const THREE_DAYS_MS = 3 * 24 * 60 * 60 * 1000;

  let queue = [];
  if (args.followups) {
    queue = list.filter((p) =>
      p.outreach_stage === 't1_sent' &&
      !p.replied_at &&
      !p.followup_sent_at &&
      p.sent_at &&
      (now - new Date(p.sent_at).getTime()) >= THREE_DAYS_MS &&
      p.email_status === 'mx_ok'
    );
  } else if (args.batch) {
    queue = list.filter((p) =>
      p.batch === args.batch &&
      p.outreach_stage === 'new' &&
      !p.sent_at &&
      p.email_status === 'mx_ok'
    );
  } else {
    console.log('Usage: --batch <1|2|3> | --followups  [--dry-run] [--delay <sec>] [--limit <n>]');
    process.exit(1);
  }

  queue = queue.slice(0, args.limit);
  console.log(`Mode: ${args.followups ? 'FOLLOW-UP (Day+3)' : `BATCH ${args.batch}`} | Dry-run: ${args.dryRun} | Sender: ${smtp.from} | Queue: ${queue.length}`);

  if (queue.length === 0) {
    console.log('Nothing to send.');
    return;
  }

  for (let i = 0; i < queue.length; i++) {
    const p = queue[i];
    const msg = args.followups ? buildFollowupEmail(p) : buildIntroEmail(p);

    if (args.dryRun) {
      console.log(`\n--- [${i + 1}/${queue.length}] TO: ${p.name} <${p.email}> (${p.base_city}) ---`);
      console.log(`SUBJECT: ${msg.subject}`);
      console.log(msg.text);
      continue;
    }

    try {
      const res = await sendSmtp({ ...smtp, to: p.email, subject: msg.subject, text: msg.text });
      const ts = new Date().toISOString();
      if (args.followups) {
        p.outreach_stage = 't2_sent';
        p.followup_sent_at = ts;
      } else {
        p.outreach_stage = 't1_sent';
        p.sent_at = ts;
      }
      fs.writeFileSync(DATA_PATH, JSON.stringify(list, null, 2));
      console.log(`[${i + 1}/${queue.length}] SENT -> ${p.name} <${p.email}> (${res.msgId})`);
    } catch (err) {
      console.error(`[${i + 1}/${queue.length}] FAILED -> ${p.name} <${p.email}>: ${err.message}`);
    }

    if (i < queue.length - 1 && args.delay > 0) {
      console.log(`Waiting ${args.delay}s before next send...`);
      await sleep(args.delay * 1000);
    }
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
