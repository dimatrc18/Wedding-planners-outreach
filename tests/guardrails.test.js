import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  DEFAULT_STEPS,
  buildDraft,
  renderDorogoLuxuryHtmlEmail,
  lintMessage,
  validateHookOutput,
  validateClassifyOutput,
  validateDraftOutput,
  validatePartnerReplyOutput,
  findUnansweredReplies,
  SIGNATURE,
  generateBulletproofHook,
  formatRateCardFactsForAi,
} from '../supabase/functions/_shared/core/index.js';

test('2+1 thread split: T1 and T3 are in the same thread, T4 breakup starts a separate fresh thread', () => {
  const t1Step = DEFAULT_STEPS.find((s) => s.key === 'T1_intro');
  const t3Step = DEFAULT_STEPS.find((s) => s.key === 'T3_followup');
  const t4Step = DEFAULT_STEPS.find((s) => s.key === 'T4_breakup');

  assert.equal(t1Step.thread, false, 'T1 starts Thread #1');
  assert.equal(t3Step.thread, true, 'T3 replies inside Thread #1');
  assert.equal(t4Step.thread, false, 'T4 starts a fresh Thread #2');

  const prospect = {
    id: 'p-como-1',
    agency_name: 'Villa Lario Events',
    contact_name: 'Elena',
    language: 'en',
    personalization_hook: 'Your September celebration at Villa Balbiano was paced with real care.',
  };

  const d1 = buildDraft({ prospect, key: 'T1_intro', step: t1Step });
  const d3 = buildDraft({ prospect, key: 'T3_followup', threadSubject: d1.subject, step: t3Step });
  const d4 = buildDraft({ prospect, key: 'T4_breakup', threadSubject: d1.subject, step: t4Step });

  assert.equal(d3.subject, `Re: ${d1.subject}`, 'T3 keeps Re: subject from T1');
  assert.ok(!d4.subject.startsWith('Re:'), 'T4 uses its own fresh subject line, not Re:');
  assert.match(d4.subject, /private guest transport|Guest transport/i, 'T4 uses clean unbranded subject');
  assert.deepEqual(d4.lint.errors, []);

  // Verify DOROGO Executive Email HTML signature (Version 1: Adaptive Wordmark & Version 2: Drawn Logo Badge)
  const htmlV1 = renderDorogoLuxuryHtmlEmail(d1.body, { fromEmail: 'booking@dorogo.eu', footerStyle: 'wordmark' });
  assert.ok(htmlV1.includes('PRIVATE TRANSFERS') && htmlV1.includes('dm-brand'), 'Version 1 includes adaptive serif wordmark');
  assert.ok(htmlV1.includes('Senior Dispatcher'), 'Includes Senior Dispatcher');
  assert.ok(!htmlV1.includes('Senior Dispatcher, DOROGO'), 'Under name it has just Senior Dispatcher without redundant , DOROGO');
  assert.ok(!htmlV1.includes('dmitri@dorogo.eu | WhatsApp: wa.me/32456141497'), 'Plain-text contact line is not inside body paragraphs');
  assert.ok(htmlV1.includes('https://wa.me/32456141497'), 'Includes clickable WhatsApp link');
  assert.ok(htmlV1.toLowerCase().includes('mailto:booking@dorogo.eu'), 'Includes Mail link');
  assert.ok(htmlV1.includes('Milan &bull; Lake Como &bull; Italian Alps'), 'Includes regional line');

  const htmlV2 = renderDorogoLuxuryHtmlEmail(d1.body, { fromEmail: 'booking@dorogo.eu', footerStyle: 'badge' });
  assert.ok(htmlV2.includes('logo-badge.png') && htmlV2.includes('logo-white.png'), 'Version 2 includes warm-ivory badge logo and dark-mode white logo swap');

  // Verify Concierge no-em-dash lint rule
  const dashLint = lintMessage({ subject: 'Transfer', body: `Hi Elena,\n\nWe run Mercedes-Benz V-Class — always on standby.\n\n${SIGNATURE}`, channel: 'email' });
  assert.ok(dashLint.warnings.some((w) => w.includes('em-dashes')), 'Flags em-dashes per Concierge writing rules');
});

test('validateHookOutput enforces verbatim page evidence, filters hallucinated venues, and sanitizes contact names', () => {
  const pageText = `Atelier Lario plans destination weddings at Villa Balbiano and Villa d'Este on Lake Como.`;

  const valid = validateHookOutput(
    {
      hook: "Your destination weddings at Villa Balbiano and Villa d'Este on Lake Como caught our eye.",
      hook_type: 'venue',
      confidence: 'high',
      evidence: "destination weddings at Villa Balbiano and Villa d'Este on Lake Como",
      language_detected: 'en',
      segment_guess: 'international',
      weddings_per_year_guess: 18,
      key_venues: ['Villa Balbiano', 'Hallucinated Castle'],
      contact_name: 'Info',
    },
    pageText,
  );

  assert.equal(valid.confidence, 'high');
  assert.equal(valid.evidence_found, true);
  assert.equal(valid.needs_review, false);
  assert.deepEqual(valid.key_venues, ['Villa Balbiano'], 'Hallucinated venue not in pageText is stripped');
  assert.equal(valid.contact_name, null, 'Generic contact_name "Info" is stripped');

  const hallucinatedEvidence = validateHookOutput(
    {
      hook: 'Your wedding at Villa Erba was featured in Vogue.',
      hook_type: 'press',
      confidence: 'high',
      evidence: 'featured in Vogue at Villa Erba',
    },
    pageText,
  );
  assert.equal(hallucinatedEvidence.confidence, 'low');
  assert.equal(hallucinatedEvidence.evidence_found, false);
  assert.equal(hallucinatedEvidence.needs_review, true);
});

test('validateClassifyOutput and validateDraftOutput reject malformed or off-brand AI outputs', () => {
  assert.throws(() => validateClassifyOutput({ sentiment: 'excited' }), /invalid sentiment/);

  const cls = validateClassifyOutput({
    sentiment: 'positive',
    intent: 'specific_question',
    wedding_date: '2026-09-19',
    summary: 'Asks if we also have 50-seat coaches for daytime church transfers.',
    needs_human: true,
  });
  assert.equal(cls.sentiment, 'positive');
  assert.equal(cls.intent, 'specific_question');
  assert.equal(cls.wedding_date, '2026-09-19');
  assert.equal(cls.needs_human, true);

  assert.throws(
    () => validateDraftOutput({ subject: 'Hi', body: 'I hope this email finds you well.\n\nDmitri' }),
    /banned phrase/i,
  );
});

test('validatePartnerReplyOutput escalates to human when confidence is low or lint fails', () => {
  const confident = validatePartnerReplyOutput({
    can_answer_confidently: true,
    needs_human: false,
    escalation_reason: null,
    body: `Hi Elena,\n\nA Mercedes-Benz V-Class from Malpensa to Bellagio is €320 net, and our late-night villa shuttle is €450 flat net from midnight to 4 am.\n\n${SIGNATURE}`,
    attach_rate_card: false,
  });
  assert.equal(confident.can_answer_confidently, true);
  assert.equal(confident.needs_human, false);

  const customCoachQuestion = validatePartnerReplyOutput({
    can_answer_confidently: false,
    needs_human: true,
    escalation_reason: 'Planner asked for 50-seat coach pricing not on the rate card',
    body: `Hi Elena,\n\nThank you for the details on the September date. I am checking availability and partner pricing for the 50-seat coach alongside our Mercedes-Benz V-Class fleet and will confirm shortly.\n\n${SIGNATURE}`,
    attach_rate_card: false,
  });
  assert.equal(customCoachQuestion.needs_human, true);
  assert.match(customCoachQuestion.escalation_reason, /50-seat coach/);
});

test('findUnansweredReplies flags real replies waiting longer than human_escalation_hours', () => {
  const now = new Date('2026-10-07T14:00:00Z');
  const prospects = [
    { id: 'p1', agency_name: 'Como Chic Weddings', email: 'elena@comochic.it' },
    { id: 'p2', agency_name: 'Answered Studio', email: 'marco@answered.it' },
  ];
  const touches = [
    // Unanswered real reply from 3 hours ago -> should escalate (threshold = 2h)
    {
      id: 'in-1',
      prospect_id: 'p1',
      direction: 'in',
      channel: 'email',
      reply_sentiment: 'positive',
      replied_at: '2026-10-07T10:30:00Z',
      body: 'Thanks Dmitri! Do you also cover transfers from Bergamo airport for 40 guests?',
      classification: { needs_human: true, escalation_reason: 'Asked about Bergamo airport for 40 guests' },
    },
    // Answered reply -> should NOT escalate
    {
      id: 'in-2',
      prospect_id: 'p2',
      direction: 'in',
      channel: 'email',
      reply_sentiment: 'positive',
      replied_at: '2026-10-07T09:00:00Z',
      body: 'Please send the rate card.',
    },
    {
      id: 'out-2',
      prospect_id: 'p2',
      direction: 'out',
      channel: 'email',
      state: 'sent',
      sent_at: '2026-10-07T09:10:00Z',
      body: 'Here is the rate card.',
    },
  ];

  const overdue = findUnansweredReplies({
    prospects,
    touches,
    settings: { human_escalation_hours: 2 },
    now,
    notifiedIds: [],
  });

  assert.equal(overdue.length, 1);
  assert.equal(overdue[0].prospect.agency_name, 'Como Chic Weddings');
  assert.equal(overdue[0].hoursWaiting, 3.5);
  assert.match(overdue[0].needsHumanReason, /Bergamo/);

  // Once notified, it is not returned again
  const secondPass = findUnansweredReplies({
    prospects,
    touches,
    settings: { human_escalation_hours: 2 },
    now,
    notifiedIds: ['in-1'],
  });
  assert.equal(secondPass.length, 0);
});

test('partner rate card CTAs across planner, venue, and hotel drafts do not contain hardcoded year 2026 and partner_reply sanitizes filler', () => {
  const types = ['planner', 'venue', 'concierge_hotel'];
  const langs = ['en', 'it'];
  for (const type of types) {
    for (const language of langs) {
      for (let i = 0; i < 4; i++) {
        const d = buildDraft({
          prospect: {
            id: `p-${type}-${language}-${i}`,
            agency_name: `Studio ${i}`,
            type,
            language,
            location: 'Cernobbio',
            personalization_hook: 'For weddings at Villa Erba, we can take the guest transport workload off your plate.',
          },
          key: 'T1_intro',
        });
        assert.doesNotMatch(d.body, /\b2026\b(?!\/2027)/, `T1_intro for ${type}/${language}/${i} must not include standalone year 2026`);
      }
      const rc = buildDraft({
        prospect: { id: `rc-${type}-${language}`, agency_name: 'Studio', type, language },
        key: 'rate_card_delivery',
        threadSubject: 'Guest transport',
      });
      assert.doesNotMatch(rc.body, /\b2026\b(?!\/2027)/, `rate_card_delivery (${language}) must not include standalone year 2026`);
    }
  }

  const sanitized = validatePartnerReplyOutput({
    can_answer_confidently: true,
    needs_human: false,
    escalation_reason: null,
    body: `Hi Elena,\n\nCertainly, our V-Class — with seamless radar tracking! — is €320 net from Malpensa to Bellagio.\n\n${SIGNATURE}`,
    attach_rate_card: true,
  });
  assert.equal(sanitized.can_answer_confidently, true);
  assert.equal(sanitized.needs_human, false);
  assert.deepEqual(sanitized.lint.errors, []);
  assert.deepEqual(sanitized.lint.warnings, []);
  assert.match(sanitized.body, /Mercedes-Benz V-Class/);
  assert.doesNotMatch(sanitized.body, /—|!|\bCertainly\b|\bseamless\b/i);
  assert.doesNotMatch(sanitized.body, /Dmitri Traciuc|wa\.me|Senior Dispatcher/);

  // Verify that conversational sign-offs like "Kind regards, Dmitri" are stripped from partner replies
  const carouselStyleReply = validatePartnerReplyOutput({
    can_answer_confidently: true,
    needs_human: false,
    body: 'Much appreciated, Hyacinth. Wishing you and the Carousel team a wonderful season ahead, and feel free to reach out whenever a date comes up.\n\nKind regards,\nDmitri',
    attach_rate_card: false,
  });
  assert.equal(carouselStyleReply.body, 'Much appreciated, Hyacinth. Wishing you and the Carousel team a wonderful season ahead, and feel free to reach out whenever a date comes up.');
  assert.doesNotMatch(carouselStyleReply.body, /Kind regards|Dmitri/);

  // Verify validateDraftOutput also strips trailing sign-offs from AI rewrites
  const rewrittenDraft = validateDraftOutput({
    subject: 'DOROGO x Test Studio',
    body: 'Hi Sarah,\n\nWe operate an executive Mercedes-Benz fleet.\n\nWarm regards,\nDmitri\nSenior Dispatcher',
  });
  assert.equal(rewrittenDraft.body, 'Hi Sarah,\n\nWe operate an executive Mercedes-Benz fleet.');
});

test('MECE overhaul: Variant A (Intro), Variant B (Late returns), Variant C (Hotels/Venues), and Balbianello accuracy', async () => {
  const { buildVerifiedFallbackHook } = await import('../supabase/functions/_shared/core/index.js');

  const planner = {
    id: 'planner-test-1',
    agency_name: 'The Lake Como Wedding Planner',
    contact_name: 'Aimee',
    type: 'planner',
    language: 'en',
    location: 'Tremezzina',
    key_venues: ['Villa del Balbianello', 'Villa Sola Cabiati'],
  };

  // Variant A: Introduction & Observation
  const hookA = buildVerifiedFallbackHook(planner, null, 'A');
  assert.match(hookA, /I'm Dmitri from DOROGO, a private transport company covering Lake Como and Milan/i);
  assert.doesNotMatch(hookA, /Balbianello.*(narrow|gate|coach)/i);
  const draftA = buildDraft({
    prospect: { ...planner, personalization_hook: hookA },
    key: 'T1_intro',
    extraVars: { variant: 'A', hook: hookA },
  });
  assert.equal(draftA.variant, 'A');
  assert.doesNotMatch(draftA.subject, /·/, 'Subject line must not contain the template · separator');
  assert.match(draftA.body, /I handle wedding logistics at DOROGO\. We operate Mercedes-Benz E, S, and V-Class vehicles/);
  assert.match(draftA.body, /Would it be helpful if I sent over our 2026\/2027 partner/);
  assert.ok(!draftA.body.includes('dmitri@dorogo.eu | WhatsApp: wa.me/32456141497'), 'Plain-text contact block removed from draft body');
  assert.match(renderDorogoLuxuryHtmlEmail(draftA.body), /wa\.me\/32456141497/, 'Rendered HTML email includes WhatsApp link in footer');
  assert.doesNotMatch(draftA.body, /\+32 456 141 497/, 'Must not contain raw phone digits');
  assert.match(draftA.body, /If transport isn't something you handle, no problem at all, just let me know\./);
  assert.deepEqual(draftA.lint.errors, []);
  assert.deepEqual(draftA.lint.warnings, []);

  // Variant B: Subject line split test (backup V-Class fleet for 2027)
  const hookB = buildVerifiedFallbackHook(planner, null, 'B');
  assert.match(hookB, /loved the styling and lakeside atmosphere/i);
  const draftB = buildDraft({
    prospect: { ...planner, personalization_hook: hookB },
    key: 'T1_intro',
    extraVars: { variant: 'B', hook: hookB },
  });
  assert.equal(draftB.variant, 'B');
  assert.match(draftB.body, /I handle wedding logistics at DOROGO\. We operate Mercedes-Benz E, S, and V-Class vehicles/);
  assert.match(draftB.body, /Would it be helpful if I sent over our 2026\/2027 partner/);
  assert.deepEqual(draftB.lint.errors, []);
  assert.deepEqual(draftB.lint.warnings, []);

  // Variant C: Hotels, Concierges & Venues
  const hotel = {
    id: 'hotel-test-1',
    agency_name: 'Grand Hotel Tremezzo Events & Concierge',
    contact_name: '',
    type: 'concierge_hotel',
    language: 'en',
    location: 'Tremezzina',
    key_venues: ['Grand Hotel Tremezzo', 'Villa Sola Cabiati'],
  };
  const hookC = buildVerifiedFallbackHook(hotel, null, 'A');
  const draftC = buildDraft({
    prospect: { ...hotel, personalization_hook: hookC },
    key: 'T1_intro',
    extraVars: { variant: 'A', hook: hookC },
  });
  assert.equal(draftC.subject, 'Guest transfers for your events team');
  assert.match(draftC.body, /^Hello,/);
  assert.match(draftC.body, /How does your team handle airport runs and group shuttles around/);
  assert.match(draftC.body, /Reply here or text me on WhatsApp and I will send our rate card and vehicle guide\./);
  assert.deepEqual(draftC.lint.errors, []);
  assert.deepEqual(draftC.lint.warnings, []);
});

test('Zero-Hallucination Portfolio Guardrails: prevents phantom venue claims on unverified leads', () => {
  // 1. Unverified overseas agency with dummy venues in key_venues (e.g. Australian planner)
  const unverifiedAu = {
    id: 'au-style-co',
    agency_name: 'The Style Co Melbourne',
    contact_name: 'Marie',
    type: 'planner',
    language: 'en',
    market: 'au',
    location: 'Melbourne',
    key_venues: ['Villa Erba', 'Villa Balbiano'], // dummy/unverified
  };

  const hookAu = generateBulletproofHook(unverifiedAu);
  assert.doesNotMatch(hookAu, /Villa (Erba|Balbiano|del Balbianello|d'Este|Pizzo)|Passalacqua/i, 'Must not claim specific Lake Como villas for unverified agency');
  assert.match(hookAu, /Australia|destination|styling|productions/i, 'Must reference truthful Australian / destination standing');

  const draftAu = buildDraft({
    prospect: { ...unverifiedAu, personalization_hook: hookAu },
    key: 'T1_intro',
  });
  assert.deepEqual(draftAu.lint.errors, []);
  assert.doesNotMatch(draftAu.body, /Villa (Erba|Balbiano|del Balbianello|d'Este|Pizzo)|Passalacqua/i);

  // Follow-up 1 (T3) must not use phantom villa
  const draftAuT3 = buildDraft({
    prospect: { ...unverifiedAu, personalization_hook: hookAu },
    key: 'T3_followup',
  });
  assert.match(draftAuT3.body, /Quick follow-up on this note/i);
  assert.match(draftAuT3.body, /2026\/2027 partner fleet sheet/i);
  assert.doesNotMatch(draftAuT3.body, /Villa (Erba|Balbiano)/i);

  // 2. Verified agency with documented proof (e.g. WDC at Villa del Balbianello)
  const verifiedWdc = {
    id: 'in-wdc',
    agency_name: 'The Wedding Design Company (WDC)',
    contact_name: 'Vandana Mohan',
    type: 'planner',
    language: 'en',
    market: 'in',
    location: 'New Delhi / Mumbai',
    key_venues: ['Villa del Balbianello'],
    notes: 'Planned high-profile Bollywood wedding at Villa del Balbianello.',
  };

  const hookWdc = generateBulletproofHook(verifiedWdc);
  assert.match(hookWdc, /Villa del Balbianello/i, 'Verified agency must be allowed to reference verified venue');
  const draftWdc = buildDraft({
    prospect: { ...verifiedWdc, personalization_hook: hookWdc },
    key: 'T1_intro',
  });
  assert.deepEqual(draftWdc.lint.errors, []);
  assert.match(draftWdc.body, /Villa del Balbianello/i);

  // 3. Linter catches manual injection of unverified villa
  const fakeManualDraft = buildDraft({
    prospect: unverifiedAu,
    key: 'T1_intro',
    extraVars: { hook: 'Saw your celebration at Villa Erba, magnificent glasshouse pavilion setup and lighting.' },
  });
  assert.ok(
    fakeManualDraft.lint.errors.some((e) => e.includes('Unverified venue claim')),
    'Linter must block unverified venue claim'
  );
});

test('Rate Card AI Facts: zero provider leaks, 7–8p Sprinter Area C exclusion, >=25% markup, 35% half-8h rule, and 8h/150km bus blocks', () => {
  const facts = formatRateCardFactsForAi();
  assert.doesNotMatch(
    facts,
    /\b(avantgarde|guizzetti|perletti|moveolux|italeurobus|milanocab|castano|comobus|savino|vipbus|lombardi|vincenzo|cristian|salvatore|melissa|giacomo)\b/i,
    'Outward AI rate facts must never leak internal transport provider or contact names'
  );
  assert.match(facts, /Sedans & V-Class \(<=7p\) enter Milan Area C & Como ZTL free/);
  assert.doesNotMatch(facts, /Sedans & Vans \(<=8p\)/);
  assert.match(facts, /7–8p VIP Sprinters and all Buses \(>7p\) EXCLUDE weekday Mon–Fri Milan Area C passes/);
  assert.doesNotMatch(
    facts,
    /Lake Como Minibus|16p Ford White|12–16p/i,
    'Overpriced 12–16p Como Driver minibus tier must be excluded from outward AI rate facts'
  );
  assert.doesNotMatch(
    facts,
    /Coach Black VIP \(30p/i,
    'Removed Coach Black VIP (30p) tier must be excluded from outward AI rate facts'
  );
  for (const expected of [
    '10h / 200 km Full Day',
    '8h / 150 km Full Day on ALL buses',
    'Mercedes-Benz E-Class', '€2.90/km', 'MXP↔Como €145', '€85/h (4h min €340)',
    'Mercedes-Benz V-Class', '€3.30/km', 'MXP↔Como €165', '€95/h (4h min €380)',
    'Mercedes-Benz S-Class', '€5.73/km', 'MXP↔Como €285', '€200/h (4h min €800)',
    'MB Sprinter VIP Black (7–8p', 'MXP↔Como €500', '€135/h (4h min €540)', 'Full Day 8h/150km €950',
    'MB Sprinter Top Luxury (7–8p', 'Min €480', 'MXP↔Como €520', '€170/h (4h min €680)', 'Full Day 8h/150km €1,350',
    'Touring Minibus Std (16–20p', 'Min €550', 'MXP↔Como €600', '€140/h (4h min €560)', 'Full Day 8h/150km €850',
    'Minibus Black VIP (20p', 'MXP↔Como €690', 'Min €630', '€165/h (4h min €660)', 'Full Day 8h/150km €1,080',
    'Touring Midibus Std (28–30p', 'MXP↔Como €650', 'Min €590', '€155/h (4h min €620)', 'Full Day 8h/150km €950',
    'Grand Turismo Coach (50–55p', 'MXP↔Como €700', 'Min €650', '€180/h (4h min €720)', 'Full Day 8h/150km €1,050',
  ]) {
    assert.ok(facts.includes(expected), `Expected rate card fact to include "${expected}"`);
  }
});


