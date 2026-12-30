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
import * as fleetShowcase from './views/fleet_showcase.js?v=10.17';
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

const PRIMARY_MOBILE_TABS = new Set(['today', 'bus_partners', 'fleet_showcase', 'pipeline']);
const MOBILE_BACK_ROUTES = new Map([
  ['prospect', 'pipeline'],
  ['add', 'today'],
  ['settings', 'today'],
  ['templates', 'today'],
  ['analytics', 'today'],
  ['coverage', 'partners'],
  ['visibility', 'tools'],
  ['event_templates', 'event_partners'],
  ['event_outbox', 'event_partners'],
]);

function mobileSheetHtml(r, n, busN, evN) {
  const rowLink = (href, key, ic, label, badge = '', badgeCls = '') => `
    <a class="msheet-row ${r.name === key ? 'active' : ''}" href="${href}" data-msheet-close>
      <span class="msheet-ico">${icon(ic, 18)}</span>
      <span class="msheet-label">${esc(label)}</span>
      ${badge ? `<span class="count ${badgeCls}">${badge}</span>` : ''}
      <span class="msheet-chev">${icon('chevron_right', 15)}</span>
    </a>`;

  return `
    <div class="mobile-sheet-backdrop" id="mobile-sheet-backdrop" aria-hidden="true">
      <div class="mobile-sheet" id="mobile-sheet" role="dialog" aria-modal="true" aria-label="Navigation menu">
        <div class="mobile-sheet-handle-wrap" id="mobile-sheet-handle">
          <div class="mobile-sheet-handle"></div>
        </div>
        <div class="mobile-sheet-head">
          <span class="mobile-sheet-title">DOROGO Menu</span>
          <button type="button" class="icon-btn" data-msheet-close aria-label="Close menu">${icon('x', 18)}</button>
        </div>
        <div class="mobile-sheet-scroll">
          <div class="msheet-group-label">Fleet &amp; Rates</div>
          <div class="msheet-group">
            ${rowLink('#bus_partners', 'bus_partners', 'partners', 'Fleet Partners', busN || '', 'ok')}
            ${rowLink('#fleet_showcase', 'fleet_showcase', 'board', 'Rate Ledger & Calculator')}
          </div>

          <div class="msheet-group-label">Weddings</div>
          <div class="msheet-group">
            ${rowLink('#today', 'today', 'today', 'Today', n || '')}
            ${rowLink('#pipeline', 'pipeline', 'board', 'Pipeline')}
            ${rowLink('#analytics', 'analytics', 'chart', 'Analytics')}
            ${rowLink('#partners', 'partners', 'partners', 'Partners')}
            ${rowLink('#coverage', 'coverage', 'map', 'Coverage')}
            ${rowLink('#templates', 'templates', 'template', 'Sequence & templates')}
            ${rowLink('#add', 'add', 'plus', 'Add prospects')}
            ${rowLink('#settings', 'settings', 'settings', 'Settings')}
          </div>

          <div class="msheet-group-label">Home &amp; Fairs</div>
          <div class="msheet-group">
            ${rowLink('#event_partners', 'event_partners', 'partners', 'Foreign Exhibiting Teams', evN || '', 'info')}
            ${rowLink('#event_templates', 'event_templates', 'template', 'Fair Sequences & Rates')}
            ${rowLink('#event_outbox', 'event_outbox', 'send', 'Event Outbox & Dispatcher')}
          </div>

          <div class="msheet-group-label">Creative &amp; AI Tools</div>
          <div class="msheet-group">
            ${rowLink('#tools', 'tools', 'sparkle', 'AI Watermark Cleaner')}
            ${rowLink('#visibility', 'visibility', 'radar', 'AI Search Visibility')}
          </div>

          <div class="msheet-account">
            <span class="tiny faint">${esc(S.user?.email || '')}</span>
            ${isDemo() ? '<button class="btn sm" data-act="leave-demo">Leave demo</button>' : '<button class="btn sm ghost" data-act="sign-out">Sign out</button>'}
          </div>
        </div>
      </div>
    </div>`;
}

function updateMobileChrome(r, n, busN) {
  const route = ROUTES[r.name];
  const titleEl = document.getElementById('mobile-topbar-title');
  if (titleEl) titleEl.textContent = route ? route.label : 'DOROGO';

  const leftEl = document.getElementById('mobile-topbar-left');
  if (leftEl) {
    const backTarget = MOBILE_BACK_ROUTES.get(r.name);
    if (backTarget) {
      leftEl.innerHTML = `<button type="button" class="mobile-back-btn" data-act="mobile-back" data-back="${backTarget}" aria-label="Back">${icon('chevron_right', 20)}<span>Back</span></button>`;
      leftEl.querySelector('[data-act="mobile-back"]')?.addEventListener('click', (e) => {
        const fallback = e.currentTarget.dataset.back || 'today';
        if (history.length > 1) history.back();
        else location.hash = `#${fallback}`;
      });
    } else {
      leftEl.innerHTML = `<a href="#today" class="mobile-brand-mark" aria-label="DOROGO Home">D</a>`;
    }
  }

  document.querySelectorAll('.tabbar a').forEach((a) => a.classList.toggle('active', a.getAttribute('href') === `#${r.name}`));
  const moreBtn = document.getElementById('tabbar-more-btn');
  if (moreBtn) moreBtn.classList.toggle('active', !PRIMARY_MOBILE_TABS.has(r.name));

  document.querySelectorAll('.tabbar .dot').forEach((el) => el.remove());
  if (n) {
    document.querySelector('.tabbar a[href="#today"]')?.insertAdjacentHTML('beforeend', `<span class="dot">${n}</span>`);
  }
  if (busN) {
    document.querySelector('.tabbar a[href="#bus_partners"]')?.insertAdjacentHTML('beforeend', `<span class="dot ok">${busN}</span>`);
  }

  document.querySelectorAll('.msheet-row').forEach((a) => a.classList.toggle('active', a.getAttribute('href') === `#${r.name}`));
}

function setMobileSheetOpen(open) {
  const backdrop = document.getElementById('mobile-sheet-backdrop');
  const sheet = document.getElementById('mobile-sheet');
  if (!backdrop || !sheet) return;
  backdrop.classList.toggle('is-open', open);
  backdrop.setAttribute('aria-hidden', String(!open));
  document.body.classList.toggle('mobile-sheet-open', open);
  if (open) sheet.style.transform = '';
}

function shell() {
  const root = document.getElementById('root');
  const n = badgeCount();
  const busN = busBadgeCount();
  const evN = eventBadgeCount();
  const r = parseHash();
  const isTools = r.name === 'tools' || r.name === 'visibility';
  const secState = getSectionState();
  root.innerHTML = `<div class="app">
    <header class="mobile-topbar" aria-label="Top navigation">
      <div class="mobile-topbar-left" id="mobile-topbar-left"></div>
      <div class="mobile-topbar-title" id="mobile-topbar-title">${esc(ROUTES[r.name]?.label || 'DOROGO')}</div>
      <button type="button" class="mobile-menu-btn" data-act="open-more-sheet" aria-label="Open menu">${icon('menu', 20)}</button>
    </header>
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
                  ${sec.id === 'bus' && busN ? `<span class="count ok">${busN}</span>` : ''}
                  ${sec.id === 'events' && evN ? `<span class="count info">${evN}</span>` : ''}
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
    <main class="main" id="view" tabindex="-1"></main>
    <nav class="tabbar" aria-label="Main">
      <a href="#today" class="${r.name === 'today' ? 'active' : ''}">${icon('today', 21)}<span>Today</span>${n ? `<span class="dot">${n}</span>` : ''}</a>
      <a href="#bus_partners" class="${r.name === 'bus_partners' ? 'active' : ''}">${icon('partners', 21)}<span>Fleet</span>${busN ? `<span class="dot ok">${busN}</span>` : ''}</a>
      <a href="#fleet_showcase" class="${r.name === 'fleet_showcase' ? 'active' : ''}">${icon('board', 21)}<span>Rates</span></a>
      <a href="#pipeline" class="${r.name === 'pipeline' ? 'active' : ''}">${icon('flow', 21)}<span>Pipeline</span></a>
      <button type="button" id="tabbar-more-btn" class="${!PRIMARY_MOBILE_TABS.has(r.name) ? 'active' : ''}" data-act="open-more-sheet" aria-label="More pages">${icon('menu', 21)}<span>More</span></button>
    </nav>
    ${mobileSheetHtml(r, n, busN, evN)}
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
  root.querySelectorAll('[data-act="open-more-sheet"]').forEach((btn) => {
    btn.addEventListener('click', () => setMobileSheetOpen(true));
  });
  const backdrop = root.querySelector('#mobile-sheet-backdrop');
  const sheet = root.querySelector('#mobile-sheet');
  if (backdrop && sheet) {
    backdrop.addEventListener('click', (e) => {
      if (e.target === backdrop || e.target.closest('[data-msheet-close]')) setMobileSheetOpen(false);
    });
    const handle = root.querySelector('#mobile-sheet-handle');
    if (handle) {
      let startY = null;
      let dy = 0;
      handle.addEventListener('pointerdown', (e) => {
        startY = e.clientY;
        dy = 0;
        sheet.style.transition = 'none';
        try { handle.setPointerCapture(e.pointerId); } catch {}
      });
      handle.addEventListener('pointermove', (e) => {
        if (startY === null) return;
        dy = Math.max(0, e.clientY - startY);
        sheet.style.transform = `translateY(${dy}px)`;
      });
      const endDrag = () => {
        if (startY === null) return;
        sheet.style.transition = '';
        if (dy > 90) setMobileSheetOpen(false);
        else sheet.style.transform = '';
        startY = null;
        dy = 0;
      };
      handle.addEventListener('pointerup', endDrag);
      handle.addEventListener('pointercancel', endDrag);
    }
  }
  root.querySelectorAll('[data-act="sign-out"]').forEach((btn) => btn.addEventListener('click', () => { setMobileSheetOpen(false); signOut(); }));
  root.querySelectorAll('[data-act="leave-demo"]').forEach((btn) => btn.addEventListener('click', () => { setMobileSheetOpen(false); leaveDemo(); }));
  updateMobileChrome(r, n, busN);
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
  const n = badgeCount();
  const busN = busBadgeCount();
  const evN = eventBadgeCount();
  // Mount rail once per mode so clicking links never rebuilds .rail or resets scrollTop
  if (!document.getElementById('view') || !document.querySelector('.rail') || (current && prevWasTools !== isTools)) {
    shell();
  } else {
    // Keep nav badges fresh in-place without rebuilding the shell
    document.querySelectorAll('.nav-link .count, .rail-section-btn .count').forEach((el) => el.remove());
    if (n) {
      document.querySelector('.nav-link[href="#today"]')?.insertAdjacentHTML('beforeend', `<span class="count">${n}</span>`);
      document.querySelector('.rail-section-btn[data-rail-section="wedding"] .rail-section-meta')?.insertAdjacentHTML('afterbegin', `<span class="count">${n}</span>`);
    }
    if (busN) {
      document.querySelector('.rail-section-btn[data-rail-section="bus"] .rail-section-meta')?.insertAdjacentHTML('afterbegin', `<span class="count ok">${busN}</span>`);
    }
    if (evN) {
      document.querySelector('.rail-section-btn[data-rail-section="events"] .rail-section-meta')?.insertAdjacentHTML('afterbegin', `<span class="count info">${evN}</span>`);
    }
    updateMobileChrome(r, n, busN);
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
  setMobileSheetOpen(false);
  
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
    const n = badgeCount();
    const busN = busBadgeCount();
    document.querySelectorAll('.nav-link .count, .rail-section-btn .count').forEach((el) => el.remove());
    if (n) {
      document.querySelector('.nav-link[href="#today"]')?.insertAdjacentHTML('beforeend', `<span class="count">${n}</span>`);
      document.querySelector('.rail-section-btn[data-rail-section="wedding"] .rail-section-meta')?.insertAdjacentHTML('afterbegin', `<span class="count">${n}</span>`);
    }
    if (busN) {
      document.querySelector('.rail-section-btn[data-rail-section="bus"] .rail-section-meta')?.insertAdjacentHTML('afterbegin', `<span class="count ok" style="background:#0F766E">${busN}</span>`);
    }
    updateMobileChrome(r, n, busN);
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
document.addEventListener('keydown', (e) => { if (e.key === 'Escape') setMobileSheetOpen(false); });
window.addEventListener('error', (e) => toast(`Something broke: ${e.message}`, 'error'));
window.addEventListener('unhandledrejection', (e) => toast(e.reason?.message || String(e.reason), 'error'));

init().catch((e) => { document.getElementById('root').innerHTML = `<div class="signin"><div class="box"><p>${esc(e.message)}</p></div></div>`; });
