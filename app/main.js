// App shell: sign-in, navigation, hash router, re-render on data changes.
import { S, init, onChange, signIn, signOut, startDemo, leaveDemo, syncScores, isDemo, ALLOWED_EMAILS, isUserAuthorized } from './store.js';
import { esc, icon, toast, debounce } from './ui.js';
import { todayData } from './actions.js';
import * as today from './views/today.js?v=9.1';
import * as pipeline from './views/pipeline.js?v=9.0';
import * as prospect from './views/prospect.js?v=9.0';
import * as add from './views/add.js?v=9.0';
import * as templates from './views/templates.js?v=9.0';
import * as analytics from './views/analytics.js?v=9.0';
import * as partners from './views/partners.js?v=9.0';
import * as tools from './views/tools.js?v=9.1';
import * as visibility from './views/visibility.js?v=9.7';
import * as settings from './views/settings.js?v=9.1';
import * as busPartners from './views/bus_partners.js?v=9.1';
import * as fleetShowcase from './views/fleet_showcase.js?v=10.16';
import * as eventPartners from './views/event_partners.js?v=20261103_v8';
import * as eventTemplates from './views/event_templates.js?v=20261103_v8';
import * as eventOutbox from './views/event_outbox.js?v=20261103_v8';

const ROUTES = {
  today: { view: today, label: 'Today', icon: 'today' },
  pipeline: { view: pipeline, label: 'Pipeline', icon: 'board' },
  analytics: { view: analytics, label: 'Analytics', icon: 'chart' },
  visibility: { view: visibility, label: 'AI Search Visibility', icon: 'radar', hidden: true },
  fleet_showcase: { view: fleetShowcase, label: 'Partner Fleet & Rates', icon: 'sparkle', hidden: true },
  partners: { view: partners, label: 'Partners', icon: 'partners' },
  coverage: { view: partners, label: 'Coverage', icon: 'map', sub: 'coverage' },
  templates: { view: templates, label: 'Sequence & templates', icon: 'template' },
  settings: { view: settings, label: 'Settings', icon: 'settings' },
  bus_partners: { view: busPartners, label: 'Bus Fleet Partners', icon: 'partners', hidden: true },
  event_partners: { view: eventPartners, label: 'Foreign Exhibiting Teams', icon: 'partners', hidden: true },
  event_templates: { view: eventTemplates, label: 'Fair Sequences & Rates', icon: 'template', hidden: true },
  event_outbox: { view: eventOutbox, label: 'Event Outbox & Replies', icon: 'send', hidden: true },
  tools: { view: tools, label: 'Tools', icon: 'sparkle', hidden: true },
  add: { view: add, label: 'Add prospects', icon: 'plus', hidden: true },
  prospect: { view: prospect, label: 'Prospect', hidden: true },
};

const SECTIONS = [
  {
    id: 'bus',
    label: 'Fleet & Rates',
    items: [
      { key: 'bus_partners', label: 'Fleet Partners', icon: 'partners' },
      { key: 'fleet_showcase', label: 'Rate Ledger', icon: 'board' },
    ],
  },
  {
    id: 'wedding',
    label: 'Weddings',
    items: [
      { key: 'today', label: 'Today', icon: 'today', hasBadge: true },
      { key: 'pipeline', label: 'Pipeline', icon: 'board' },
      { key: 'analytics', label: 'Analytics', icon: 'chart' },
      { key: 'partners', label: 'Partners', icon: 'partners' },
      { key: 'coverage', label: 'Coverage', icon: 'map' },
      { key: 'templates', label: 'Sequence & templates', icon: 'template' },
      { key: 'settings', label: 'Settings', icon: 'settings' },
      { key: 'add', label: 'Add prospects', icon: 'plus' },
    ],
  },
  {
    id: 'events',
    label: 'Home & Fairs',
    items: [
      { key: 'event_partners', label: 'Foreign Exhibiting Teams (84)', icon: 'partners', bold: true },
      { key: 'event_templates', label: 'Fair Sequences & Rates', icon: 'template', bold: true },
      { key: 'event_outbox', label: 'Event Outbox & Dispatcher', icon: 'send', bold: true },
    ],
  },
];

function getSectionState() {
  try {
    const raw = localStorage.getItem('dorogo_rail_sections');
    if (raw) return JSON.parse(raw);
  } catch {}
  return { wedding: false, bus: false, events: true };
}

function setSectionState(state) {
  try {
    localStorage.setItem('dorogo_rail_sections', JSON.stringify(state));
  } catch {}
}

let current = null;
let cleanup = null;
let pending = false;

const MOBILE_TABS = [
  { k: 'today', label: 'Today', icon: 'today' },
  { k: 'pipeline', label: 'Pipeline', icon: 'board' },
  { k: 'fleet_showcase', label: 'Rates', icon: 'sparkle' },
  { k: 'bus_partners', label: 'Fleet', icon: 'partners' },
];
const MOBILE_TAB_KEYS = new Set(MOBILE_TABS.map((t) => t.k));
const BACK_FALLBACK = {
  prospect: 'pipeline',
  add: 'today',
  coverage: 'partners',
  templates: 'today',
  analytics: 'today',
  event_templates: 'event_partners',
  event_outbox: 'event_partners',
  visibility: 'tools',
};
const SHORT_TITLES = {
  today: 'Today',
  pipeline: 'Pipeline',
  analytics: 'Analytics',
  visibility: 'AI Visibility',
  fleet_showcase: 'Rate Ledger',
  partners: 'Partners',
  coverage: 'Coverage',
  templates: 'Templates',
  settings: 'Settings',
  bus_partners: 'Fleet Partners',
  event_partners: 'Exhibitors',
  event_templates: 'Fair Rates',
  event_outbox: 'Event Outbox',
  tools: 'AI Tools',
  add: 'Add Prospects',
  prospect: 'Prospect',
};

let mSheetOpen = false;
let mSheetEscBound = false;

function setMobileSheet(open) {
  mSheetOpen = Boolean(open);
  const sheet = document.getElementById('m-sheet');
  const backdrop = document.getElementById('m-sheet-backdrop');
  if (!sheet || !backdrop) return;
  sheet.style.transition = '';
  sheet.style.transform = '';
  sheet.classList.toggle('is-open', mSheetOpen);
  backdrop.classList.toggle('is-open', mSheetOpen);
  sheet.setAttribute('aria-hidden', String(!mSheetOpen));
  backdrop.setAttribute('aria-hidden', String(!mSheetOpen));
  document.body.classList.toggle('m-sheet-locked', mSheetOpen);
  document.querySelectorAll('.tabbar-more').forEach((btn) => btn.setAttribute('aria-expanded', String(mSheetOpen)));
}

function updateBadges() {
  const n = badgeCount();
  const busN = busBadgeCount();
  const evN = eventBadgeCount();
  document.querySelectorAll('.nav-link .count, .tabbar .dot, .rail-section-btn .count, .m-sheet-item .count').forEach((el) => el.remove());
  if (n) {
    document.querySelector('.nav-link[href="#today"]')?.insertAdjacentHTML('beforeend', `<span class="count">${n}</span>`);
    document.querySelector('.rail-section-btn[data-rail-section="wedding"] .rail-section-meta')?.insertAdjacentHTML('afterbegin', `<span class="count">${n}</span>`);
    document.querySelector('.tabbar a[href="#today"]')?.insertAdjacentHTML('beforeend', `<span class="dot">${n}</span>`);
    document.querySelector('.m-sheet-item[href="#today"] .m-sheet-item-meta')?.insertAdjacentHTML('afterbegin', `<span class="count">${n}</span>`);
  }
  if (busN) {
    document.querySelector('.rail-section-btn[data-rail-section="bus"] .rail-section-meta')?.insertAdjacentHTML('afterbegin', `<span class="count ok">${busN}</span>`);
    document.querySelector('.tabbar a[href="#bus_partners"]')?.insertAdjacentHTML('beforeend', `<span class="dot ok">${busN}</span>`);
    document.querySelector('.m-sheet-item[href="#bus_partners"] .m-sheet-item-meta')?.insertAdjacentHTML('afterbegin', `<span class="count ok">${busN}</span>`);
  }
  if (evN) {
    document.querySelector('.rail-section-btn[data-rail-section="events"] .rail-section-meta')?.insertAdjacentHTML('afterbegin', `<span class="count info">${evN}</span>`);
    document.querySelector('.tabbar-more')?.insertAdjacentHTML('beforeend', `<span class="dot info">${evN}</span>`);
    document.querySelector('.m-sheet-item[href="#event_partners"] .m-sheet-item-meta')?.insertAdjacentHTML('afterbegin', `<span class="count info">${evN}</span>`);
  }
}

function updateMobileChrome(r) {
  const topbarTitle = document.getElementById('m-topbar-title');
  const backBtn = document.getElementById('m-topbar-back');
  const brandMark = document.getElementById('m-topbar-brand');
  const label = SHORT_TITLES[r.name] || ROUTES[r.name]?.label || 'DOROGO';
  if (topbarTitle) topbarTitle.textContent = label;
  const fallback = BACK_FALLBACK[r.name];
  if (backBtn && brandMark) {
    backBtn.hidden = !fallback;
    brandMark.hidden = Boolean(fallback);
    if (fallback) backBtn.dataset.backTo = fallback;
  }
  document.querySelectorAll('.tabbar a').forEach((a) => a.classList.toggle('active', a.getAttribute('href') === `#${r.name}`));
  const moreBtn = document.querySelector('.tabbar-more');
  if (moreBtn) moreBtn.classList.toggle('active', !MOBILE_TAB_KEYS.has(r.name));
  document.querySelectorAll('.m-sheet-item').forEach((a) => a.classList.toggle('active', a.getAttribute('href') === `#${r.name}`));
}

function parseHash() {
  const h = location.hash.replace(/^#/, '').replace(/^demo&?/, '');
  const [name, ...rest] = h.split('/');
  return { name: ROUTES[name] ? name : 'today', param: rest.join('/') };
}

function badgeCount() {
  if (!['live', 'demo'].includes(S.mode)) return 0;
  const d = todayData();
  return d.drafts.length + d.replies.length;
}

function busBadgeCount() {
  if (!['live', 'demo'].includes(S.mode)) return 0;
  return (S.busPartners || []).filter((b) => b.outreach_stage === 'replied' || b.replied_at).length;
}

function eventBadgeCount() {
  if (!['live', 'demo'].includes(S.mode)) return 0;
  return (S.eventPartners || []).filter((b) => b.status === 'WANT_TO_CONTACT').length;
}

function shell() {
  const root = document.getElementById('root');
  const n = badgeCount();
  const r = parseHash();
  const isTools = r.name === 'tools' || r.name === 'visibility';
  const secState = getSectionState();
  root.innerHTML = `<div class="app">
    <nav class="rail" aria-label="Main">
      <div class="brand">
        <div class="mark">DOROGO</div>
        <div class="sub">${isTools ? 'Creative & AI tools' : 'Partner outreach'}</div>
      </div>
      <!-- Mode Switch Toggle: Outreach vs Tools -->
      <div class="rail-mode-switch" role="tablist" aria-label="Mode">
        <a href="#today" class="rail-mode-btn ${!isTools ? 'active' : ''}">${icon('mail', 14)}<span>Outreach</span></a>
        <a href="#tools" class="rail-mode-btn ${isTools ? 'active' : ''}">${icon('sparkle', 14)}<span>Tools</span></a>
      </div>
      ${isTools ? `
        <a class="nav-link ${r.name === 'tools' ? 'active' : ''}" href="#tools">${icon('sparkle')}<span>AI Watermark Cleaner</span></a>
        <a class="nav-link ${r.name === 'visibility' ? 'active' : ''}" href="#visibility">${icon('radar')}<span>AI Search Visibility</span></a>
        <div class="divider" style="margin: 12px 10px;"></div>
        <a class="nav-link" href="#today">${icon('mail')}<span>← Back to Outreach</span></a>
      ` : `
        ${SECTIONS.map((sec, idx) => {
          const isOpen = Boolean(secState[sec.id]);
          const hasActive = sec.items.some((it) => it.key === r.name);
          return `
            ${idx > 0 ? '<div class="divider" style="margin: 8px 6px;"></div>' : ''}
            <div class="rail-section-group" data-group="${sec.id}">
              <button type="button" class="rail-section-btn ${hasActive ? 'has-active' : ''}" data-rail-section="${sec.id}" aria-expanded="${isOpen}">
                <span class="rail-section-title">${esc(sec.label)}</span>
                <span class="rail-section-meta">
                  ${sec.id === 'wedding' && n ? `<span class="count">${n}</span>` : ''}
                  ${sec.id === 'bus' && busBadgeCount() ? `<span class="count ok">${busBadgeCount()}</span>` : ''}
                  ${sec.id === 'events' && eventBadgeCount() ? `<span class="count info">${eventBadgeCount()}</span>` : ''}
                  <span class="rail-section-chevron">${icon('chevron_right', 13)}</span>
                </span>
              </button>
              <div class="rail-section-content ${isOpen ? 'is-open' : 'is-collapsed'}" id="rail-section-${sec.id}">
                <div class="rail-section-inner">
                ${sec.items.map((it) => `
                  <a class="nav-link ${r.name === it.key ? 'active' : ''}" href="#${it.key}">
                    ${icon(it.icon)}<span class="nav-label">${esc(it.label)}</span>
                    ${it.hasBadge && n ? `<span class="count">${n}</span>` : ''}
                  </a>
                `).join('')}
                </div>
              </div>
            </div>
          `;
        }).join('')}
      `}
      <div class="rail-foot">
        <span class="tiny faint">${esc(S.user?.email || '')}</span>
        ${isDemo() ? '<button class="btn sm" data-act="leave-demo">Leave demo</button>' : '<button class="btn sm ghost" data-act="sign-out">Sign out</button>'}
      </div>
    </nav>
    <header class="m-topbar" id="m-topbar" aria-label="Mobile header">
      <div class="m-topbar-left">
        <button type="button" class="m-topbar-back" id="m-topbar-back" data-act="m-back" aria-label="Back" hidden>${icon('chevron_right', 20)}<span>Back</span></button>
        <a href="#today" class="m-topbar-brand" id="m-topbar-brand" aria-label="DOROGO home">DOROGO</a>
      </div>
      <div class="m-topbar-title" id="m-topbar-title">${esc(SHORT_TITLES[r.name] || 'Today')}</div>
      <div class="m-topbar-right">
        <button type="button" class="m-topbar-menu" data-act="m-sheet-open" aria-label="Open menu">${icon('menu', 20)}</button>
      </div>
    </header>
    <main class="main" id="view" tabindex="-1"></main>
    <nav class="tabbar" aria-label="Main">
      ${MOBILE_TABS.map((tab) => `<a href="#${tab.k}" class="${r.name === tab.k ? 'active' : ''}">${icon(tab.icon, 21)}<span>${esc(tab.label)}</span></a>`).join('')}
      <button type="button" class="tabbar-more ${!MOBILE_TAB_KEYS.has(r.name) ? 'active' : ''}" data-act="m-sheet-open" aria-haspopup="dialog" aria-controls="m-sheet" aria-expanded="false">${icon('menu', 21)}<span>More</span></button>
    </nav>
    <div class="m-sheet-backdrop" id="m-sheet-backdrop" aria-hidden="true"></div>
    <aside class="m-sheet" id="m-sheet" role="dialog" aria-modal="true" aria-label="Navigation menu" aria-hidden="true">
      <div class="m-sheet-handle" id="m-sheet-handle">
        <span class="m-sheet-grabber" aria-hidden="true"></span>
        <div class="m-sheet-head">
          <h2>Menu</h2>
          <button type="button" class="icon-btn m-sheet-close" data-act="m-sheet-close" aria-label="Close menu">${icon('x', 19)}</button>
        </div>
      </div>
      <div class="m-sheet-scroll">
        ${SECTIONS.map((sec) => `
          <div class="m-sheet-group">
            <div class="m-sheet-group-label">${esc(sec.label)}</div>
            <div class="m-sheet-card">
              ${sec.items.map((it) => `
                <a class="m-sheet-item ${r.name === it.key ? 'active' : ''}" href="#${it.key}">
                  <span class="m-sheet-item-ico">${icon(it.icon, 18)}</span>
                  <span class="m-sheet-item-label">${esc(it.label)}</span>
                  <span class="m-sheet-item-meta">${icon('chevron_right', 15)}</span>
                </a>
              `).join('')}
            </div>
          </div>
        `).join('')}
        <div class="m-sheet-group">
          <div class="m-sheet-group-label">Creative &amp; AI Tools</div>
          <div class="m-sheet-card">
            <a class="m-sheet-item ${r.name === 'tools' ? 'active' : ''}" href="#tools">
              <span class="m-sheet-item-ico">${icon('sparkle', 18)}</span>
              <span class="m-sheet-item-label">AI Watermark Cleaner</span>
              <span class="m-sheet-item-meta">${icon('chevron_right', 15)}</span>
            </a>
            <a class="m-sheet-item ${r.name === 'visibility' ? 'active' : ''}" href="#visibility">
              <span class="m-sheet-item-ico">${icon('radar', 18)}</span>
              <span class="m-sheet-item-label">AI Search Visibility</span>
              <span class="m-sheet-item-meta">${icon('chevron_right', 15)}</span>
            </a>
          </div>
        </div>
        <div class="m-sheet-foot">
          <span class="tiny faint">${esc(S.user?.email || '')}</span>
          ${isDemo() ? '<button type="button" class="btn sm" data-act="leave-demo">Leave demo</button>' : '<button type="button" class="btn sm ghost" data-act="sign-out">Sign out</button>'}
        </div>
      </div>
    </aside>
  </div>`;
  root.querySelectorAll('.rail-section-btn').forEach((btn) => {
    btn.addEventListener('click', (e) => {
      e.preventDefault();
      const id = btn.dataset.railSection;
      if (!id) return;
      const state = getSectionState();
      const willOpen = !state[id];
      state[id] = willOpen;
      setSectionState(state);
      btn.setAttribute('aria-expanded', String(willOpen));
      const content = root.querySelector(`#rail-section-${id}`);
      if (content) {
        content.classList.toggle('is-open', willOpen);
        content.classList.toggle('is-collapsed', !willOpen);
      }
    });
  });
  root.querySelectorAll('[data-act="sign-out"]').forEach((b) => b.addEventListener('click', () => { setMobileSheet(false); signOut(); }));
  root.querySelectorAll('[data-act="leave-demo"]').forEach((b) => b.addEventListener('click', () => { setMobileSheet(false); leaveDemo(); }));
  root.querySelectorAll('[data-act="m-sheet-open"]').forEach((b) => b.addEventListener('click', () => setMobileSheet(true)));
  root.querySelectorAll('[data-act="m-sheet-close"]').forEach((b) => b.addEventListener('click', () => setMobileSheet(false)));
  root.querySelector('#m-sheet-backdrop')?.addEventListener('click', () => setMobileSheet(false));
  root.querySelectorAll('.m-sheet-item').forEach((a) => a.addEventListener('click', () => setMobileSheet(false)));
  root.querySelector('#m-topbar-back')?.addEventListener('click', (e) => {
    const fallback = e.currentTarget.dataset.backTo || 'today';
    if (history.length > 1) history.back();
    else location.hash = `#${fallback}`;
  });
  if (!mSheetEscBound) {
    mSheetEscBound = true;
    document.addEventListener('keydown', (e) => {
      if (e.key === 'Escape' && mSheetOpen) setMobileSheet(false);
    });
  }
  // 1:1 Pointer Events drag-to-dismiss on the mobile bottom sheet handle
  const handle = root.querySelector('#m-sheet-handle');
  const sheet = root.querySelector('#m-sheet');
  if (handle && sheet) {
    let dragging = false;
    let startY = 0;
    let lastDy = 0;
    let samples = [];
    const rubberband = (v, dim = 420, c = 0.45) => (v * dim * c) / (dim + c * Math.abs(v));
    handle.addEventListener('pointerdown', (e) => {
      if (e.target.closest('button')) return;
      dragging = true;
      startY = e.clientY;
      lastDy = 0;
      samples = [{ y: e.clientY, t: performance.now() }];
      sheet.style.transition = 'none';
      handle.setPointerCapture(e.pointerId);
    });
    handle.addEventListener('pointermove', (e) => {
      if (!dragging) return;
      const rawDy = e.clientY - startY;
      const dy = rawDy >= 0 ? rawDy : rubberband(rawDy);
      lastDy = rawDy;
      sheet.style.transform = `translate3d(0, ${dy}px, 0)`;
      const now = performance.now();
      samples.push({ y: e.clientY, t: now });
      if (samples.length > 5) samples.shift();
    });
    const finishDrag = (e) => {
      if (!dragging) return;
      dragging = false;
      try { handle.releasePointerCapture(e.pointerId); } catch {}
      let vy = 0;
      if (samples.length >= 2) {
        const a = samples[0];
        const b = samples[samples.length - 1];
        const dt = (b.t - a.t) / 1000;
        if (dt > 0) vy = (b.y - a.y) / dt;
      }
      sheet.style.transition = 'transform 280ms cubic-bezier(0.22, 1, 0.36, 1)';
      if (lastDy > 90 || vy > 450) {
        setMobileSheet(false);
      } else {
        sheet.style.transform = 'translate3d(0, 0, 0)';
      }
    };
    handle.addEventListener('pointerup', finishDrag);
    handle.addEventListener('pointercancel', finishDrag);
  }
  updateBadges();
  updateMobileChrome(r);
}

function banners() {
  const out = [];
  if (isDemo()) out.push(`<div class="banner demo">${icon('sparkle')}<span><b>Demo data.</b> Fictional agencies; nothing is saved or sent.</span></div>`);
  if (S.loadError) out.push(`<div class="banner bad"><b>Could not load data:</b> ${esc(S.loadError)}. Check that your email is on the allowed list.</div>`);
  if (S.settings.kill_switch) out.push(`<div class="banner bad">${icon('power')}<span><b>Kill switch is on.</b> Nothing will be sent.</span><a class="btn sm" href="#settings">Settings</a></div>`);
  return out.join('');
}

function renderView() {
  if (!['live', 'demo'].includes(S.mode)) return;
  const r = parseHash();
  const route = ROUTES[r.name];
  const isTools = r.name === 'tools' || r.name === 'visibility';
  const prevWasTools = current === 'tools' || current === 'visibility';
  // Mount rail once per mode so clicking links never rebuilds .rail or resets scrollTop
  if (!document.getElementById('view') || !document.querySelector('.rail') || (current && prevWasTools !== isTools)) {
    shell();
  } else {
    updateBadges();
  }
  const el = document.getElementById('view');
  if (cleanup) { try { cleanup(); } catch { /* ignore */ } cleanup = null; }
  const prevScroll = current === r.name ? window.scrollY : 0;
  current = r.name;
  document.querySelectorAll('.nav-link').forEach((a) => a.classList.toggle('active', a.getAttribute('href') === `#${r.name}`));
  document.querySelectorAll('.rail-section-btn').forEach((btn) => {
    const id = btn.dataset.railSection;
    const sec = SECTIONS.find((s) => s.id === id);
    const hasActive = sec ? sec.items.some((it) => it.key === r.name) : false;
    btn.classList.toggle('has-active', hasActive);
  });
  updateMobileChrome(r);
  if (mSheetOpen) setMobileSheet(false);
  
  el.innerHTML = banners() + '<div id="view-body"></div>';
  cleanup = route.view.render(el.querySelector('#view-body'), r.param, route.sub) || null;
  document.title = isTools ? `DOROGO Tools · ${route.label}` : `${route.label} · DOROGO Partner Outreach`;
  window.scrollTo(0, prevScroll);
}

// Re-render on data changes, but never while someone is typing in the view.
const rerender = debounce(() => {
  const a = document.activeElement;
  if (a && a.closest && a.closest('#view') && /^(INPUT|TEXTAREA|SELECT)$/.test(a.tagName)) { pending = true; return; }
  pending = false;
  const r = parseHash();
  // Don't wipe client-side sanitizer tool on background store polls or window focus
  if (current === 'tools' && r.name === 'tools') {
    updateBadges();
    return;
  }
  renderView();
}, 60);
document.addEventListener('focusout', () => setTimeout(() => { if (pending) rerender(); }, 120));

function renderSignIn() {
  const root = document.getElementById('root');
  root.innerHTML = `<div class="signin"><div class="box">
    <div><div class="mark">DOROGO</div><div class="sub" style="margin-top:8px">Partner Outreach &amp; Dispatch Desk</div></div>
    <form class="card stack" id="login">
      <label class="field"><span>Authorized Email</span><input id="email" type="email" autocomplete="email" required placeholder="dmitri.traciuc@gmail.com"></label>
      <button class="btn primary" type="submit">Email me a sign-in link</button>
      <p class="small muted" id="login-msg">Access strictly restricted to team leads (@dmitri.traciuc &amp; @traciuc04).</p>
    </form>
  </div></div>`;
  root.querySelector('#login').addEventListener('submit', async (e) => {
    e.preventDefault();
    const msg = root.querySelector('#login-msg');
    const emailVal = root.querySelector('#email').value.trim().toLowerCase();
    if (!ALLOWED_EMAILS.includes(emailVal)) {
      msg.textContent = 'Access restricted: this address is not on the authorized allowlist.';
      msg.style.color = '#ef4444';
      return;
    }
    msg.style.color = '#10b981';
    msg.textContent = 'Sending secure sign-in link...';
    try {
      await signIn(emailVal);
      msg.textContent = 'Check your inbox for the sign-in link.';
    } catch (err) {
      msg.textContent = err.message;
      msg.style.color = '#ef4444';
    }
  });
}

onChange((why) => {
  if (why === 'auth' && (S.mode === 'signed_out' || !isUserAuthorized(S.user))) return renderSignIn();
  if (S.mode !== 'live' || !isUserAuthorized(S.user)) return renderSignIn();
  if (why === 'loaded') { syncScores(); current = null; return renderView(); }
  rerender();
});
window.addEventListener('hashchange', () => { if (S.mode === 'live' && isUserAuthorized(S.user)) renderView(); });
window.addEventListener('error', (e) => toast(`Something broke: ${e.message}`, 'error'));
window.addEventListener('unhandledrejection', (e) => toast(e.reason?.message || String(e.reason), 'error'));

init().catch((e) => { document.getElementById('root').innerHTML = `<div class="signin"><div class="box"><p>${esc(e.message)}</p></div></div>`; });
