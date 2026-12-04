// App shell: sidebar, top bar, hash router, background jobs.
import { $, $$, icon, toast, today, esc } from './ui.js';
import { settings, pending, isLive, db, onChange } from './state.js';
import { dailyCheck } from './agent.js';
import { approvalCards, wireApprovals } from './widgets.js';
import { modal } from './ui.js';

export const SCREENS = [
  ['dashboard', 'Dashboard', 'home'], ['discovery', 'Product Discovery', 'search'], ['products', 'Products & Costs', 'box'],
  ['pricing', 'Price Optimizer', 'tag'], ['listing', 'Listing Builder', 'edit'], ['studio', 'Content Studio', 'image'], ['register', 'Coupang Register', 'upload'],
  ['ads', 'Ads & Coupons', 'mega'], ['social', 'Social Posts', 'share'], ['orders', 'Orders', 'truck'],
  ['strategy', 'Strategy Lab', 'flask'], ['agent', 'Agent Copilot', 'bot'],
];
const ACCOUNT = [['settings', 'Settings & APIs', 'gear']];
const cache = {};
let current = '';

function sidebar() {
  const n = pending().length;
  const item = ([id, label, ic]) => `<a href="#/${id}" class="${current === id ? 'active' : ''}"><span class="ib">${icon(ic, 15)}</span>${label}${id === 'agent' && n ? `<span class="cnt">${n}</span>` : ''}</a>`;
  $('#sidebar').innerHTML = `<div class="brand"><span class="logo">${icon('bolt', 16)}</span>MISSION 100 AGENT</div><div class="sep"></div>
  <nav class="nav">${SCREENS.map(item).join('')}<div class="nav-h">ACCOUNT</div>${ACCOUNT.map(item).join('')}<a href="#" id="logout"><span class="ib">${icon('user', 15)}</span>Log out</a></nav>
  <div class="help"><div class="q">?</div><b>Ask the Agent</b><span>Plans, drafts, you approve</span><button onclick="location.hash='#/agent'">Open Copilot</button></div>`;
  $('#logout').onclick = (e) => { e.preventDefault(); db.set('settings', { ...db.get('settings', {}), teamToken: '' }); location.reload(); };
}

function topbar(label) {
  $('#crumb').textContent = label; $('#pageTitle').textContent = label;
  const s = settings(), live = isLive(), demo = db.get('demo', false);
  const pill = $('#modePill');
  pill.textContent = live ? (demo ? 'LIVE API · DEMO DATA' : 'LIVE API') : demo ? 'DEMO DATA · OFFLINE' : 'OFFLINE';
  pill.style.background = live ? 'var(--green)' : demo ? 'var(--orange)' : 'var(--muted)';
  $('#teamBtn').innerHTML = `${icon('user', 15)} ${esc(s.member || s.team)}`;
  const n = pending().length;
  $('#bellBtn').innerHTML = icon('bell', 16) + (n ? '<span class="dot"></span>' : '');
}

async function route() {
  const id = (location.hash.replace(/^#\/?/, '').split('?')[0] || 'dashboard');
  const all = [...SCREENS, ...ACCOUNT];
  const def = all.find((s) => s[0] === id) || all[0];
  current = def[0];
  document.body.classList.remove('nav-open');
  sidebar(); topbar(def[1]);
  const view = $('#view');
  try {
    const mod = cache[current] ||= (await import(`./screens/${current}.js`)).default;
    view.innerHTML = '';
    await mod.render(view);
  } catch (e) {
    console.error(e);
    view.innerHTML = `<div class="callout err">Could not load this screen: ${esc(e.message)}</div>`;
  }
  window.scrollTo(0, 0);
}
export const rerender = () => route();

// ---------- top bar actions ----------
$('#menuBtn').innerHTML = icon('menu', 20);
$('#searchIcon').innerHTML = icon('search', 14);
$('#setBtn').innerHTML = icon('gear', 16);
$('#menuBtn').addEventListener('click', () => document.body.classList.toggle('nav-open'));
$('#setBtn').addEventListener('click', () => (location.hash = '#/settings'));
$('#teamBtn').addEventListener('click', () => (location.hash = '#/settings'));
$('#globalSearch').addEventListener('keydown', (e) => {
  if (e.key === 'Enter' && e.target.value.trim()) { sessionStorage.setItem('m100:ask', e.target.value.trim()); e.target.value = ''; location.hash = '#/agent'; if (current === 'agent') route(); }
});
$('#bellBtn').addEventListener('click', () => {
  modal('Approval queue', `<div id="apq">${approvalCards()}</div>`, [{ label: 'Open Copilot', value: 'go', cls: 'ghost' }, { label: 'Close', value: null }], (root) => wireApprovals(root, () => { root.remove(); route(); }))
    .then((v) => { if (v === 'go') location.hash = '#/agent'; });
});

// ?demo=1 loads simulated data once (handy for presentations)
if (new URLSearchParams(location.search).get('demo') === '1' && !db.get('demo', false)) {
  const { loadDemo } = await import('./demo.js');
  loadDemo();
}

// On the team PC, the PC Worker hands over the team token, so nobody has to type it.
if (!settings().teamToken) {
  try {
    const base = (settings().coupangUrl || 'http://localhost:8787').replace(/\/$/, '');
    const r = await fetch(base + '/local-config', { signal: AbortSignal.timeout(2500) });
    if (r.ok) {
      const j = await r.json();
      if (j.teamToken) { db.set('settings', { ...db.get('settings', {}), teamToken: j.teamToken, ...(j.workerUrl ? { workerUrl: j.workerUrl } : {}) }); setTimeout(() => toast('Connected automatically from this PC', 'ok'), 300); }
    }
  } catch { /* not the team PC, or the PC Worker is off: enter the token in Settings */ }
}

// Team login: shared ID / password → the Worker hands back the team token (stored only in this browser).
if (!settings().teamToken && !db.get('demo', false)) {
  await new Promise((done) => {
    const bg = document.createElement('div');
    bg.className = 'login-bg';
    bg.innerHTML = `<form class="login" autocomplete="on"><div class="brand"><span class="logo">${icon('bolt', 16)}</span>MISSION 100</div>
      <div><h2>Sign in</h2><p>Team 2 shared account</p></div>
      <label class="field"><span>ID</span><input class="in" id="lg_id" autocomplete="username" required></label>
      <label class="field"><span>Password</span><input class="in" id="lg_pw" type="password" autocomplete="current-password" required></label>
      <div class="err" id="lg_err" role="alert"></div><button class="btn" type="submit">Sign in</button></form>`;
    document.body.append(bg);
    bg.querySelector('#lg_id').focus();
    bg.querySelector('form').addEventListener('submit', async (e) => {
      e.preventDefault();
      const btn = bg.querySelector('button'), err = bg.querySelector('#lg_err');
      btn.disabled = true; err.textContent = '';
      try {
        const r = await fetch(settings().workerUrl.replace(/\/$/, '') + '/login', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ id: bg.querySelector('#lg_id').value.trim(), pw: bg.querySelector('#lg_pw').value }) });
        const j = await r.json().catch(() => ({}));
        if (!r.ok || !j.teamToken) throw new Error(j.error || 'Sign-in failed');
        const cur = db.get('settings', {});
        db.set('settings', { ...cur, teamToken: j.teamToken, ...(j.workerUrl ? { workerUrl: j.workerUrl } : {}), coupangUrl: cur.coupangUrl || 'http://127.0.0.1:8787' });
        bg.remove(); done();
      } catch (er) { err.textContent = er.message === 'Failed to fetch' ? 'Cannot reach the server. Check your connection.' : er.message; btn.disabled = false; }
    });
  });
}

onChange((k) => { if (k === 'approvals') { sidebar(); topbar($('#crumb').textContent); } });
window.addEventListener('hashchange', route);
route();

// ---------- background jobs (while the app is open) ----------
async function morning() {
  if (db.get('lastDailyCheck') === today()) return;
  const made = await dailyCheck();
  if (made.length) toast(`Daily check: ${made.length} item(s) in the approval queue`, 'ok');
}
async function autoSync() {
  if (!isLive()) return;
  try { const { syncOrders } = await import('./screens/orders.js'); const n = await syncOrders(); if (n) toast(`Synced ${n} order(s) from Coupang`, 'ok'); } catch (e) { console.warn('Order sync:', e.message); }
}
setTimeout(morning, 800);
setTimeout(autoSync, 2500);
setInterval(autoSync, Math.max(5, settings().autoSyncMinutes) * 60 * 1000);
