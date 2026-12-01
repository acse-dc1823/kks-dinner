import { compute, parseEuros } from './ledger.js?v=6';
import * as S from './store.js?v=6';
import * as K from './season.js?v=6';
import * as P from './photos.js?v=6';

const $ = (sel, el = document) => el.querySelector(sel);
const esc = (s) =>
  String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
const money = (cents) =>
  new Intl.NumberFormat('en-IE', {
    style: 'currency',
    currency: 'EUR',
    minimumFractionDigits: cents % 100 ? 2 : 0,
    maximumFractionDigits: 2,
  }).format(Math.abs(cents) / 100);
const day = (iso) => new Date(iso).toLocaleDateString('en-GB', { day: 'numeric', month: 'short' });
const noon = (date) => new Date(`${date}T12:00:00`);
const dayShort = (date) => noon(date).toLocaleDateString('en-GB', { day: 'numeric', month: 'short' });
const dayLong = (date) => noon(date).toLocaleDateString('en-GB', { weekday: 'short', day: 'numeric', month: 'short' });
const span = (a, b) =>
  noon(a).getMonth() === noon(b).getMonth() ? `${noon(a).getDate()}–${dayShort(b)}` : `${dayShort(a)} – ${dayShort(b)}`;
const plural = (n, word) => `${n} ${word}${n === 1 ? '' : 's'}`;
const store = {
  get: (k) => { try { return localStorage.getItem(k); } catch { return null; } },
  set: (k, v) => { try { localStorage.setItem(k, v); } catch {} },
  del: (k) => { try { localStorage.removeItem(k); } catch {} },
};
const parseJSON = (s) => { try { return JSON.parse(s); } catch { return null; } };

const st = {
  mode: null, // 'user': own login, both seasons; 'group': old group password, season 1 only
  user: null, // { id, name }
  box: null, // the opened login box: { id, name, gk, k1, slot }
  key: null, // season 1 key
  gk: null, // season 2 key
  token: null,
  data: null, // season 1 dinner pot
  s1: null, // season 1 log
  s2: null, // season 2 log
  busy: false,
  editingPot: false,
  confirm: null, // id of the item waiting for a second click
  me: store.get('kks.me') || '',
  showSetup: false,
  route: 'week',
  focus: null, // week shown in the "this week" card; null = the current one
  sheet: null, // open week detail: { season, id, week }
  scrolled: {}, // week grids already scrolled to the current week
  newPw: {}, // passwords just reset by the admin, shown once
  feedLimit: 20, // posts shown in "Latest from everyone"
};

// ---------- login ----------

async function openUserBox(uk) {
  const box = await S.openBox(uk, await S.fetchUsers().catch(() => null));
  return box || S.openBox(uk, await S.fetchUsers({ fresh: true }).catch(() => null));
}

async function startUser(uk) {
  const box = await openUserBox(uk);
  if (!box) return false;
  st.mode = 'user';
  st.box = box;
  st.user = { id: box.id, name: box.name };
  st.me = box.id;
  st.key = await S.importKey(box.k1);
  st.gk = await S.importKey(box.gk);
  await start();
  return true;
}

async function startGroup(key) {
  st.mode = 'group';
  st.key = key;
  await start();
}

async function tryRemembered() {
  const u = parseJSON(store.get('kks.user'));
  if (u?.k) {
    try {
      if (await startUser(await S.importKey(u.k))) return true;
    } catch {}
    store.del('kks.user');
  }
  const saved = store.get('kks.key');
  if (!saved) return false;
  try {
    const key = await S.importKey(saved);
    await S.unseal(key, S.CONF.check);
    await startGroup(key);
    return true;
  } catch {
    store.del('kks.key');
    return false;
  }
}

$('#login').addEventListener('submit', async (ev) => {
  ev.preventDefault();
  const btn = $('#login button');
  const err = $('#login-error');
  const name = $('#user').value;
  const pw = $('#pw').value;
  const remember = $('#remember').checked;
  err.textContent = '';
  btn.disabled = true;
  btn.textContent = 'Unlocking…';
  try {
    if (S.normName(name)) {
      const uk = await S.deriveUserKey(name, pw);
      if (await startUser(uk)) {
        if (remember) store.set('kks.user', JSON.stringify({ k: await S.exportKey(uk) }));
        return;
      }
    }
    // Old group password: opens Season 1 (the dinner pot) only.
    const key = await S.deriveKey(pw);
    try {
      await S.unseal(key, S.CONF.check);
    } catch {
      throw new Error(S.normName(name) ? 'Wrong name or password' : 'Wrong password. Did you forget your name?');
    }
    if (remember) store.set('kks.key', await S.exportKey(key));
    await startGroup(key);
  } catch (e) {
    err.textContent = e.message;
  } finally {
    btn.disabled = false;
    btn.textContent = 'Unlock';
  }
});

async function loadToken(key) {
  try {
    const res = await fetch('config.enc.json', { cache: 'no-store' });
    if (!res.ok) return null;
    return (await S.unseal(key, await res.json())).token;
  } catch {
    return null;
  }
}

async function start() {
  st.token = await loadToken(st.key);
  if (st.mode === 'user') P.init(st.gk, () => st.token);
  st.route = routeFromHash() || defaultRoute();
  await refresh();
  $('#gate').hidden = true;
  $('#app').hidden = false;
  render(); // again, now that the page is visible (grids need their width)
  // Unauthenticated reads are rate-limited, so poll less often without a token.
  const tick = () =>
    setTimeout(async () => {
      if (document.visibilityState === 'visible') await refresh();
      tick();
    }, st.token ? 60_000 : 300_000);
  tick();
  document.addEventListener('visibilitychange', () => document.visibilityState === 'visible' && refresh());
}

function loadAll() {
  const jobs = [S.loadData(st.key, st.token).then(({ data }) => (st.data = data))];
  if (st.mode === 'user') jobs.push(S.loadJSON(st.gk, st.token, S.CONF.s2Path).then(({ data }) => (st.s2 = data)));
  if (!st.s1)
    jobs.push(
      S.loadJSON(st.key, st.token, S.CONF.s1LogPath)
        .then(({ data }) => (st.s1 = K.fromSheet(data)))
        .catch(() => {}),
    );
  return Promise.all(jobs);
}

// The token expired or was revoked: GitHub then refuses even reads made with
// it, so carry on read-only without it until someone pastes a new one.
function dropToken() {
  st.token = null;
  st.expired = true;
}

async function refresh() {
  if (st.busy) return;
  try {
    try {
      await loadAll();
    } catch (e) {
      if (e.status !== 401 || !st.token) throw e;
      dropToken();
      await loadAll();
    }
    setStatus(st.token ? 'Synced' : 'Read-only', st.token ? 'ok' : 'warn');
  } catch (e) {
    setStatus(e.status === 403 ? 'Rate-limited, retrying' : 'Offline', 'bad');
  }
  if (!st.busy) render();
}

function setStatus(text, kind) {
  const el = $('#status');
  if (!el) return;
  el.textContent = text;
  el.dataset.kind = kind;
}

// Runs a save, with the busy state and error handling shared by every action.
async function persist(run, okText = 'Saved') {
  if (!st.token) return false;
  st.busy = true;
  setStatus('Saving…', 'busy');
  document.body.classList.add('saving');
  try {
    await run();
    setStatus(okText, 'ok');
    return true;
  } catch (e) {
    const auth = e.status === 401 || e.status === 403;
    setStatus(auth ? 'Token expired, set it up again' : 'Save failed, try again', 'bad');
    if (e.status === 401) dropToken();
    if (auth) st.showSetup = true;
    return false;
  } finally {
    st.busy = false;
    st.confirm = null;
    document.body.classList.remove('saving');
    render();
  }
}

const save = (fn, okText) =>
  persist(async () => {
    st.data = (await S.mutate(st.key, st.token, fn)).data;
  }, okText);

const saveS2 = (fn, okText) =>
  persist(async () => {
    st.s2 = (await S.mutateJSON(st.gk, st.token, S.CONF.s2Path, fn)).data;
  }, okText);

// ---------- routing ----------

const ROUTES = ['week', 'log', 's1'];
const routeFromHash = () => (ROUTES.includes(location.hash.slice(1)) ? location.hash.slice(1) : null);
const defaultRoute = () => (st.mode === 'user' ? 'week' : 's1');
window.addEventListener('hashchange', () => {
  st.route = routeFromHash() || defaultRoute();
  render();
  window.scrollTo(0, 0);
});

// ---------- rendering ----------

function render() {
  if (!st.mode) return;
  renderChrome();
  if (st.data) renderPot();
  renderS1Log();
  if (st.mode === 'user' && st.s2) {
    renderWeek();
    renderLogView();
    if ($('#account').open) renderAccount();
  }
  renderSheet();
  P.hydrate();
}

function renderChrome() {
  const user = st.mode === 'user';
  if (!user) st.route = 's1';
  $('#me-pick').hidden = user;
  if (!user && st.data)
    $('#me').innerHTML =
      `<option value="">someone</option>` +
      st.data.people.map((p) => `<option value="${p.id}" ${p.id === st.me ? 'selected' : ''}>${esc(p.name)}</option>`).join('');
  const acc = $('#account-btn');
  acc.hidden = !user;
  if (user) acc.textContent = st.user.name;
  $('#tabs').hidden = !user;
  $('#group-note').hidden = user;
  for (const r of ROUTES) {
    $(`#view-${r}`).hidden = st.route !== r;
    const tab = $(`#tabs a[href="#${r}"]`);
    if (st.route === r) tab.setAttribute('aria-current', 'page');
    else tab.removeAttribute('aria-current');
  }
  $('#readonly').hidden = Boolean(st.token) || st.showSetup;
  $('#readonly-text').textContent = st.expired
    ? 'The GitHub access token expired, so nothing can be saved. Paste a new one to switch editing back on.'
    : 'View only: editing is not switched on yet.';
  $('#setup').hidden = !st.showSetup;
}

const tile = (label, big, small, cls = '') =>
  `<div class="tile ${cls}"><span>${label}</span><b>${big}</b><small>${small}</small></div>`;

// Weeks × people grid, shared by both seasons.
function gridHTML(s, t, season) {
  const head = t.weeks
    .map((w) => `<th scope="col" class="${w.status === 'current' ? 'cur' : ''}">${w.i + 1}<small>${noon(w.start).getDate()}/${noon(w.start).getMonth() + 1}</small></th>`)
    .join('');
  const cell = (r, w) => {
    if (w.status === 'future') return `<td><span class="c fut"></span></td>`;
    const n = r.counts[w.i];
    const cls = n >= s.target ? 'ok' : w.status === 'past' ? 'miss' : 'now';
    return `<td><button class="c ${cls}${w.status === 'current' ? ' cur' : ''}" data-act="sheet" data-season="${season}" data-id="${r.id}" data-week="${w.i}" aria-label="${esc(r.name)}, week ${w.i + 1}: ${n}">${n}</button></td>`;
  };
  const body = t.rows
    .map((r) => `<tr class="${r.id === st.me ? 'me' : ''}"><th scope="row" class="name">${esc(r.name)}</th>${t.weeks.map((w) => cell(r, w)).join('')}</tr>`)
    .join('');
  return `<div class="weeks-wrap"><table class="weeks"><thead><tr><th class="name">Week</th>${head}</tr></thead><tbody>${body}</tbody></table></div>
    <div class="legend"><span><i class="c ok"></i>${s.target}+ sessions</span><span><i class="c miss"></i>under ${s.target}: ${money(s.fine)}</span>${
      t.current !== null ? `<span><i class="c now cur"></i>this week</span>` : ''
    }</div>`;
}

// Replaces a grid, keeping the reader's horizontal scroll; the first time it is
// visible, scrolls so the current week shows.
function setGrid(el, html, key) {
  const old = $('.weeks-wrap', el);
  const left = old ? old.scrollLeft : 0;
  el.innerHTML = html;
  const wrap = $('.weeks-wrap', el);
  if (!wrap.offsetWidth) return;
  if (st.scrolled[key]) return void (wrap.scrollLeft = left);
  const cur = $('th.cur', wrap);
  wrap.scrollLeft = cur ? cur.offsetLeft - wrap.clientWidth / 2 : wrap.scrollWidth;
  st.scrolled[key] = true;
}

function finesHTML(t) {
  const rows = t.rows
    .map(
      (r) => `<tr class="${r.id === st.me ? 'me' : ''}">
        <td><div class="who">${esc(r.name)}</div>${r.missed ? `<div class="sub">week${r.missed > 1 ? 's' : ''} ${r.missedWeeks.map((i) => i + 1).join(', ')}</div>` : ''}</td>
        <td class="num">${r.total}</td>
        <td class="num">${r.missed}</td>
        <td class="num">${r.fine ? `<span class="amt owe">${money(r.fine)}</span>` : '<span class="pill ok">✓</span>'}</td>
      </tr>`,
    )
    .join('');
  return `<table class="grid">
    <thead><tr><th>Who</th><th class="num">Sessions</th><th class="num">Missed</th><th class="num">Fine</th></tr></thead>
    <tbody>${rows}</tbody>
    <tfoot><tr><td>Total</td><td class="num">${t.rows.reduce((a, r) => a + r.total, 0)}</td><td class="num">${t.missed}</td><td class="num">${money(t.pot)}</td></tr></tfoot>
  </table>`;
}

function renderS1Log() {
  $('#s1-log').hidden = !st.s1;
  if (!st.s1) return;
  const t = K.tally(st.s1, K.localDate());
  $('#s1-lead').textContent = `${st.s1.weeks} weeks and ${t.rows.reduce((a, r) => a + r.total, 0)} sessions, from the spreadsheet. Tap a week to see the sports.`;
  if (!$('#view-s1').hidden) setGrid($('#s1-grid'), gridHTML(st.s1, t, 's1'), 's1');
  $('#s1-fines').innerHTML = finesHTML(t);
}

// ---------- season 2: this week ----------

function renderWeek() {
  const s = st.s2;
  const today = K.localDate();
  const t = K.tally(s, today);
  const last = s.weeks - 1;

  let first;
  if (!t.started) {
    const d = K.dayNum(s.start) - K.dayNum(today);
    first = tile('Starts', dayShort(s.start), d === 1 ? 'tomorrow' : `in ${d} days`, 'accent');
  } else if (t.over) first = tile('Season 2', 'Over', `ended ${dayShort(K.seasonEnd(s))}`, 'accent');
  else first = tile('Week', `${t.current + 1}<small> of ${s.weeks}</small>`, span(t.weeks[t.current].start, t.weeks[t.current].end), 'accent');
  $('#s2-stats').innerHTML =
    first +
    tile('Pot so far', money(t.pot), plural(t.missed, 'missed week')) +
    tile('Done this week', t.current === null ? '–' : `${t.doneThisWeek}/${s.people.length}`, `${s.target}+ sessions`);

  // focus card
  const fw = Math.max(0, Math.min(last, st.focus ?? t.current ?? (t.over ? last : 0)));
  const W = t.weeks[fw];
  const left = K.dayNum(W.end) - K.dayNum(today) + 1;
  const state =
    W.status === 'current'
      ? left === 1 ? 'this week · last day' : `this week · ${left} days left`
      : W.status === 'past' ? 'closed' : 'not started';
  $('#focus-head').innerHTML = `
    <button class="x nav" data-act="focus" data-d="-1" ${fw === 0 ? 'disabled' : ''} aria-label="Previous week">‹</button>
    <div><h2>Week ${fw + 1} <span class="range">${span(W.start, W.end)}</span></h2><div class="sub">${state}</div></div>
    <button class="x nav" data-act="focus" data-d="1" ${fw === last ? 'disabled' : ''} aria-label="Next week">›</button>`;
  $('#focus-list').innerHTML = t.rows
    .map((r) => {
      const ss = r.sessions[fw];
      const k = ss.length;
      const pips =
        Array.from({ length: s.target }, (_, i) => `<i class="${i < k ? 'on' : ''}"></i>`).join('') +
        (k > s.target ? `<em>+${k - s.target}</em>` : '');
      let note = '';
      if (k >= s.target) note = '<span class="pill ok">✓ done</span>';
      else if (W.status === 'past') note = `<span class="amt owe">${money(s.fine)}</span>`;
      else if (W.status === 'current') note = `<span class="togo">${s.target - k} to go</span>`;
      return `<li><button class="wk-row ${r.id === st.me ? 'me' : ''}" data-act="sheet" data-season="s2" data-id="${r.id}" data-week="${fw}" ${W.status === 'future' ? 'disabled' : ''}>
        <span class="who">${esc(r.name)}</span>
        <span class="pips" aria-label="${k} of ${s.target}">${pips}</span>
        <span class="icons">${ss.map((x) => K.sport(x.sport).icon).join('')}</span>
        <span class="st">${note}</span>
      </button></li>`;
    })
    .join('');
  $('#focus-foot').textContent = !t.started
    ? `Season 2 starts on ${dayLong(s.start)} and runs ${s.weeks} weeks, until ${dayLong(K.seasonEnd(s))}.`
    : W.status === 'current'
      ? `The week closes on Sunday night. Fewer than ${s.target} sessions costs ${money(s.fine)}. Tap a name to see the photos.`
      : 'Tap a name to see the photos.';

  if (!$('#view-week').hidden) setGrid($('#s2-grid'), gridHTML(s, t, 's2'), 's2');
  $('#s2-fines').innerHTML = finesHTML(t);
}

// ---------- season 2: log a session ----------

// Sessions can be logged for today or the 6 days before, within the season.
function logRange(s, today) {
  const end = K.seasonEnd(s);
  const max = today < end ? today : end;
  const back = K.addDays(today, -6);
  const min = back > s.start ? back : s.start;
  return max >= min ? { min, max } : null;
}

const nameOf = (id) => st.s2?.people.find((p) => p.id === id)?.name || '?';
const isAdmin = () => Boolean(st.s2?.people.find((p) => p.id === st.user?.id)?.admin);

// Only the person who logged a session, or the admin, can delete it.
const canDelete = (x) => Boolean(st.user) && (x.by === st.user.id || isAdmin());
const lateDays = (x) => K.dayNum(K.localDate(new Date(x.at))) - K.dayNum(x.date);

// A post in the "Latest from everyone" feed: who, what, when, the photo large.
function feedPost(x) {
  const sp = K.sport(x.sport);
  const late = lateDays(x);
  const sure = st.confirm === x.id;
  return `<article class="post ${x.by === st.me ? 'me' : ''}">
    <header>
      <div class="post-who"><b>${esc(nameOf(x.by))}</b> <span>${sp.icon} ${sp.name}</span>
        <div class="sub">${dayLong(x.date)}${late >= 2 ? ` · added ${late} days later` : ''}</div></div>
      ${canDelete(x) ? `<button class="del ${sure ? 'sure' : ''}" data-act="ses-del" data-id="${x.id}" ${st.token ? '' : 'disabled'}>${sure ? 'Delete?' : 'Delete'}</button>` : ''}
    </header>
    ${x.photo ? `<button class="post-img" data-act="view" data-id="${x.id}" aria-label="Open photo">${P.img(P.photoPath(x.id), 'big')}</button>` : ''}
    ${x.note ? `<p class="note">${esc(x.note)}</p>` : ''}
  </article>`;
}

function sessionItem(x, { who = true } = {}) {
  const sp = K.sport(x.sport);
  const late = lateDays(x);
  const mine = canDelete(x);
  const pic = x.photo
    ? `<button class="thumb-btn" data-act="view" data-id="${x.id}" aria-label="Open photo">${P.img(P.photoPath(x.id, true))}</button>`
    : `<span class="thumb icon">${sp.icon}</span>`;
  return `<li class="${x.by === st.me ? 'me' : ''}">
    ${pic}
    <div><div class="what">${sp.icon} ${sp.name}${who ? ` · ${esc(nameOf(x.by))}` : ''}</div>
      <div class="sub">${dayLong(x.date)}${late >= 2 ? ` · added ${late} days later` : ''}${x.note ? ` · ${esc(x.note)}` : ''}</div></div>
    ${mine ? `<button class="x ${st.confirm === x.id ? 'sure' : ''}" data-act="ses-del" data-id="${x.id}" ${st.token ? '' : 'disabled'} aria-label="Delete">${st.confirm === x.id ? 'Delete?' : '×'}</button>` : ''}
  </li>`;
}

function renderLogHint() {
  const s = st.s2;
  const date = $('#log-form').date.value;
  if (!s || !date) return ($('#log-hint').textContent = '');
  const w = K.weekOf(s, date);
  const n = s.sessions.filter((x) => x.by === st.user.id && K.weekOf(s, x.date) === w).length;
  $('#log-hint').textContent = w >= 0 && w < s.weeks ? `Counts for week ${w + 1} · you have ${n} there` : '';
}

function renderLogView() {
  const s = st.s2;
  const today = K.localDate();
  const t = K.tally(s, today);
  const f = $('#log-form');
  const range = logRange(s, today);
  const open = Boolean(range && st.token);
  for (const el of f.querySelectorAll('input, textarea, button')) el.disabled = !open || st.busy;
  $('#picker').classList.toggle('off', !open);
  const closed = $('#log-closed');
  closed.hidden = open;
  closed.textContent = !t.started
    ? `Logging opens on ${dayLong(s.start)}, the first day of Season 2.`
    : !range ? 'Season 2 is over.'
      : st.expired
        ? 'The GitHub access token expired, so nothing can be logged until David pastes a new one. Sessions from the last 7 days can still be logged once it is back.'
        : 'Editing is off, so nothing can be logged right now.';
  if (range) {
    f.date.min = range.min;
    f.date.max = range.max;
    if (!f.date.value || f.date.value < range.min || f.date.value > range.max) f.date.value = range.max;
  }
  renderLogHint();

  const cur = t.current;
  $('#mine-card').hidden = cur === null;
  if (cur !== null) {
    const mine = t.rows.find((r) => r.id === st.user.id)?.sessions[cur] || [];
    $('#mine-title').textContent = `Your week ${cur + 1}: ${mine.length} of ${s.target}`;
    $('#mine').innerHTML = mine.length
      ? mine.map((x) => sessionItem(x, { who: false })).join('')
      : `<li class="empty">Nothing logged this week yet.</li>`;
  }
  const latest = [...s.sessions].sort((a, b) => b.at.localeCompare(a.at));
  $('#feed').innerHTML = latest.length
    ? latest.slice(0, st.feedLimit).map(feedPost).join('')
    : `<p class="feed-empty">No sessions yet. The first photo goes here.</p>`;
  $('#feed-more').hidden = latest.length <= st.feedLimit;
}

function logMsg(text, kind = '') {
  const el = $('#log-msg');
  el.textContent = text;
  el.dataset.kind = kind;
}

const PICKER_EMPTY = $('#picker .ph').innerHTML;

function clearPicker() {
  const f = $('#log-form');
  f.photo.value = '';
  const pv = $('#preview');
  if (pv.src) URL.revokeObjectURL(pv.src);
  pv.removeAttribute('src');
  pv.hidden = true;
  $('#picker').classList.remove('has');
  $('#picker .ph').innerHTML = PICKER_EMPTY;
}

$('#log-form').photo.addEventListener('change', (ev) => {
  const file = ev.target.files[0];
  const pv = $('#preview');
  if (pv.src) URL.revokeObjectURL(pv.src);
  if (!file) return clearPicker();
  // Browsers that can't show a HEIC still upload it (it gets converted), so
  // show the file name instead of a broken preview.
  pv.onerror = () => {
    pv.hidden = true;
    $('#picker').classList.remove('has');
    $('#picker .ph').innerHTML = `<b>✓</b>${esc(file.name)}<br><small>No preview in this browser, but it uploads fine</small>`;
  };
  $('#picker .ph').innerHTML = PICKER_EMPTY;
  pv.src = URL.createObjectURL(file);
  pv.hidden = false;
  $('#picker').classList.add('has');
  logMsg('');
});
$('#log-form').date.addEventListener('input', renderLogHint);

$('#log-form').addEventListener('submit', async (ev) => {
  ev.preventDefault();
  if (st.busy || !st.token || !st.s2) return;
  const f = ev.target;
  const file = f.photo.files[0];
  const sport = Number(f.sport.value);
  const date = f.date.value;
  const note = f.note.value.trim();
  const range = logRange(st.s2, K.localDate());
  if (!range) return logMsg('Logging is closed', 'bad');
  if (!file) return logMsg('Add a photo first', 'bad');
  if (!sport) return logMsg('Pick the sport', 'bad');
  if (!date || date < range.min || date > range.max)
    return logMsg(`Pick a day between ${dayLong(range.min)} and ${dayLong(range.max)}`, 'bad');

  const btn = $('#log-btn');
  let ok = false;
  btn.textContent = 'Uploading…';
  const done = await persist(async () => {
    logMsg('Preparing the photo…');
    const pic = await P.prepare(file);
    logMsg('Encrypting and uploading…');
    const id = S.uid();
    await P.upload(st.gk, st.token, id, pic);
    logMsg('Saving…');
    const by = st.user.id;
    const at = new Date().toISOString();
    st.s2 = (await S.mutateJSON(st.gk, st.token, S.CONF.s2Path, (d) => d.sessions.push({ id, by, sport, date, note, at, photo: true }))).data;
    ok = true;
  }, 'Logged');
  btn.textContent = 'Log session';
  if (done && ok) {
    const w = K.weekOf(st.s2, date);
    const n = st.s2.sessions.filter((x) => x.by === st.user.id && K.weekOf(st.s2, x.date) === w).length;
    f.reset();
    clearPicker();
    logMsg(`Logged. Week ${w + 1}: ${n} of ${st.s2.target}${n >= st.s2.target ? ' ✓' : ''}`, 'ok');
    render();
  } else if (!done) {
    logMsg(st.showSetup ? 'The access token expired: see the box at the top.' : 'Upload failed. Check your connection and try again.', 'bad');
  }
});

// ---------- dialogs ----------

function openSheet(season, id, week) {
  st.sheet = { season, id, week };
  renderSheet();
  if (!$('#sheet').open) $('#sheet').showModal();
  P.hydrate();
}

function renderSheet() {
  if (!st.sheet) return;
  const { season, id, week } = st.sheet;
  const s = season === 's2' ? st.s2 : st.s1;
  if (!s) return;
  const t = K.tally(s, K.localDate());
  const r = t.rows.find((x) => x.id === id);
  const W = t.weeks[week];
  if (!r || !W) return;
  const list = r.sessions[week];
  const status =
    list.length >= s.target ? `<span class="pill ok">✓ ${list.length} sessions</span>`
      : W.status === 'past' ? `<span class="amt owe">${list.length} of ${s.target} · ${money(s.fine)}</span>`
        : `${list.length} of ${s.target} so far`;
  $('#sheet-title').innerHTML = `${esc(r.name)} · week ${week + 1}`;
  $('#sheet-sub').innerHTML = `${span(W.start, W.end)} · ${status}`;
  $('#sheet-list').innerHTML = list.length
    ? season === 's2'
      ? list.map((x) => sessionItem(x, { who: false })).join('')
      : list.map((x) => `<li><span class="thumb icon">${K.sport(x.sport).icon}</span><div class="what">${K.sport(x.sport).name}</div></li>`).join('')
    : `<li class="empty">Nothing logged that week.</li>`;
}

async function openViewer(id) {
  const x = st.s2?.sessions.find((s) => s.id === id);
  if (!x) return;
  const sp = K.sport(x.sport);
  $('#viewer-cap').innerHTML = `${sp.icon} ${sp.name} · ${esc(nameOf(x.by))} · ${dayLong(x.date)}${x.note ? ` · ${esc(x.note)}` : ''}`;
  const img = $('#viewer-img');
  img.src = P.cached(P.photoPath(id, true)) || '';
  if (!$('#viewer').open) $('#viewer').showModal();
  try {
    img.src = await P.load(P.photoPath(id));
  } catch {
    $('#viewer-cap').textContent = 'Could not load the photo. Try again in a minute.';
  }
}

function renderAccount() {
  $('#acc-name').textContent = st.user.name;
  $('#acc-login').textContent = st.user.id;
  const admin = isAdmin();
  $('#admin').hidden = !admin;
  if (!admin) return;
  $('#admin-list').innerHTML = (st.s2?.people || [])
    .filter((p) => p.id !== st.user.id)
    .map((p) => {
      const pw = st.newPw[p.id];
      const sure = st.confirm === `reset:${p.id}`;
      return `<li><div>
          <div class="what">${esc(p.name)}</div>
          ${pw ? `<div class="newpw">name <code>${p.id}</code> · password <code>${esc(pw)}</code> <button class="btn small ghost" data-act="copy" data-text="${esc(`KKS Fitness login: ${location.origin}${location.pathname}\nName: ${p.id}\nPassword: ${pw}`)}">Copy</button></div>` : `<div class="sub">name ${p.id}</div>`}
        </div>
        <button class="btn small ghost ${sure ? 'sure' : ''}" data-act="reset" data-id="${p.id}" ${st.token ? '' : 'disabled'}>${sure ? 'Replace it?' : 'New password'}</button></li>`;
    })
    .join('');
}

async function setPassword(person, pw) {
  const uk = await S.deriveUserKey(person.id, pw);
  const box = await S.makeBox(uk, person.slot, { id: person.id, name: person.name, gk: st.box.gk, k1: st.box.k1 });
  await S.mutatePlain(
    st.token,
    S.CONF.usersPath,
    S.CONF.usersBranch,
    (file) => {
      file.boxes = file.boxes.filter((b) => b.slot !== person.slot).concat(box);
    },
    'login',
  );
  return uk;
}

$('#pw-form').addEventListener('submit', async (ev) => {
  ev.preventDefault();
  const f = ev.target;
  const msg = $('#pw-msg');
  const a = f.pw1.value;
  if (a.length < 8) return void (msg.textContent = 'Use at least 8 characters.');
  if (a !== f.pw2.value) return void (msg.textContent = "The two passwords don't match.");
  if (!st.token) return void (msg.textContent = 'Editing is off right now.');
  const me = st.s2.people.find((p) => p.id === st.user.id);
  let uk;
  msg.textContent = 'Saving…';
  const ok = await persist(async () => {
    uk = await setPassword(me, a);
  }, 'Password changed');
  if (!ok) return void (msg.textContent = 'Could not save. Try again.');
  if (store.get('kks.user')) store.set('kks.user', JSON.stringify({ k: await S.exportKey(uk) }));
  f.reset();
  msg.textContent = 'Password changed. Use it next time you log in.';
});

for (const d of document.querySelectorAll('dialog')) {
  d.addEventListener('click', (ev) => ev.target === d && d.close()); // tap outside closes
}
$('#sheet').addEventListener('close', () => (st.sheet = null));

// ---------- season 1: the dinner pot ----------

function renderPot() {
  const d = st.data;
  const c = compute(d);
  const name = Object.fromEntries(d.people.map((p) => [p.id, p.name]));
  const holderName = name[d.holder];
  const ro = !st.token;
  const disabled = ro ? 'disabled' : '';

  const left = c.totalFine - c.totalSpent;
  const each = money(Math.round(Math.abs(c.adjust) / d.people.length)); // equal share of the gap
  const pct = c.totalFine ? Math.min(100, (c.totalSpent / c.totalFine) * 100) : 0;
  $('#stats').innerHTML = `
    <div class="tile"><span>Pot</span><b>${money(c.totalFine)}</b><small>${d.people.length} people's fines</small></div>
    <div class="tile"><span>Spent</span><b>${money(c.totalSpent)}</b><small>${d.expenses.length} purchase${d.expenses.length === 1 ? '' : 's'}</small></div>
    <div class="tile ${left < 0 ? 'neg' : 'accent'}"><span>${left < 0 ? 'Over by' : c.final ? (left ? 'Unspent' : 'Spot on') : 'Left'}</span><b>${money(left)}</b><small>${
      left < 0 ? `${each} more each` : c.final ? (left ? `${each} less each` : 'cost = pot') : 'still to spend'
    }</small></div>
    <div class="bar" role="progressbar" aria-valuenow="${Math.round(pct)}" aria-valuemin="0" aria-valuemax="100"><i style="width:${pct}%"></i></div>`;

  // 1. pot
  const potRows = c.rows
    .map((r) => {
      const bits = [];
      if (r.paidIn) bits.push(`${money(r.paidIn)} ${r.isHolder ? 'in the pot' : `paid to ${esc(holderName)}`}`);
      if (r.spent) bits.push(`${money(r.spent)} on food`);
      if (r.share) bits.push(r.share > 0 ? `+${money(r.share)} extra cost` : `−${money(r.share)} unspent pot`);
      if (!r.isHolder && r.sent) bits.push(`${money(r.sent)} settled`);
      let owes = `<span class="pill ok">✓</span>`;
      if (r.owes) owes = `<span class="amt owe">${money(r.owes)}</span>`;
      else if (r.credit && !r.isHolder) owes = `<span class="amt get">+${money(r.credit)} back</span>`;
      if (st.editingPot) {
        return `<tr data-id="${r.id}">
          <td>${esc(r.name)}${r.isHolder ? ' <span class="tag">holds cash</span>' : ''}</td>
          <td><input class="num" name="fine" inputmode="decimal" value="${r.fine / 100}" aria-label="Fine for ${esc(r.name)}"></td>
          <td><input class="num" name="paidIn" inputmode="decimal" value="${r.paidIn / 100}" aria-label="Cash paid in by ${esc(r.name)}"></td>
        </tr>`;
      }
      return `<tr class="${r.id === st.me ? 'me' : ''}">
        <td><div class="who">${esc(r.name)}${r.isHolder ? ' <span class="tag">holds cash</span>' : ''}</div>${bits.length ? `<div class="sub">${bits.join(' · ')}</div>` : ''}</td>
        <td class="num">${money(r.fine)}</td>
        <td class="num">${owes}</td>
      </tr>`;
    })
    .join('');
  $('#pot').innerHTML = `
    <table class="grid">
      <thead><tr><th>Who</th><th class="num">Fine</th><th class="num">${st.editingPot ? `Paid to ${esc(holderName)}` : 'Owes'}</th></tr></thead>
      <tbody>${potRows}</tbody>
      ${st.editingPot ? '' : `<tfoot><tr><td>Total</td><td class="num">${money(c.totalFine)}</td><td class="num">${money(c.totalOwed)}</td></tr></tfoot>`}
    </table>
    <div class="row-actions">
      ${st.editingPot
        ? `<button class="btn" data-act="pot-save" ${disabled}>Save</button><button class="btn ghost" data-act="pot-cancel">Cancel</button>`
        : `<button class="btn ghost small" data-act="pot-edit" ${disabled}>Edit fines</button>`}
    </div>`;

  // 2. shopping
  const opts = (sel) =>
    d.people.map((p) => `<option value="${p.id}" ${p.id === sel ? 'selected' : ''}>${esc(p.name)}</option>`).join('');
  const exps = [...d.expenses].sort((a, b) => b.at.localeCompare(a.at));
  $('#shop-by').innerHTML = `<option value="" disabled ${st.me ? '' : 'selected'}>Who paid?</option>` + opts(st.me);
  $('#shop-form').querySelectorAll('input,select,button').forEach((el) => (el.disabled = ro));
  $('#shop-list').innerHTML = exps.length
    ? exps
        .map(
          (e) => `<li>
          <div><div class="what">${esc(e.what)}</div><div class="sub">${esc(name[e.by] || '?')} · ${day(e.at)}</div></div>
          <span class="amt">${money(e.amount)}</span>
          <button class="x ${st.confirm === e.id ? 'sure' : ''}" data-act="exp-del" data-id="${e.id}" ${disabled} aria-label="Delete">${st.confirm === e.id ? 'Delete?' : '×'}</button>
        </li>`,
        )
        .join('')
    : `<li class="empty">Nothing bought yet. Add the first item above.</li>`;
  $('#shop-total').innerHTML = `${money(c.totalSpent)} spent · <b>${money(left)} ${left < 0 ? 'over' : c.final ? 'unspent' : 'left'}</b> of ${money(c.totalFine)}`;
  const doneBtn = $('#done-btn');
  doneBtn.disabled = ro;
  doneBtn.classList.toggle('sure', st.confirm === 'done');
  doneBtn.textContent =
    st.confirm === 'done' ? 'Tap again to confirm' : d.done ? 'Reopen shopping' : 'Shopping done → final split';
  $('#done-hint').textContent = d.done
    ? 'Shopping is closed: section 3 shows the final transfers.'
    : 'When all the food is bought, close shopping to get the final transfers.';

  // 3. settle up
  $('#settle-lead').textContent = c.final
    ? 'Final transfers. After these, everyone has paid exactly their share. Tap “Mark paid” once the money is sent.'
    : 'Who pays back the people who bought food. Tap “Mark paid” once the money is sent.';

  const tr = c.transfers;
  $('#transfers').innerHTML = tr.length
    ? tr
        .map(
          (t) => `<li class="${t.from === st.me || t.to === st.me ? 'me' : ''}">
          <div class="flow"><b>${esc(name[t.from])}</b><span class="arrow">pays</span><b>${esc(name[t.to])}</b></div>
          <span class="amt">${money(t.amount)}</span>
          <button class="btn small" data-act="pay" data-from="${t.from}" data-to="${t.to}" data-amount="${t.amount}" ${disabled}>Mark paid</button>
        </li>`,
        )
        .join('')
    : `<li class="empty">Nobody needs paying back yet.</li>`;

  const notes = [];
  const h = c.rows.find((r) => r.isHolder);
  const H = esc(holderName);
  if (c.final) {
    notes.push(
      c.adjust < 0
        ? `The dinner cost ${money(c.totalSpent)}, ${money(c.adjust)} under the ${money(c.totalFine)} pot, so everyone pays ${each} less than their fine.`
        : c.adjust > 0
          ? `The dinner cost ${money(c.totalSpent)}, ${money(c.adjust)} over the ${money(c.totalFine)} pot, so everyone pays ${each} more than their fine.`
          : `The dinner cost exactly the pot, so everyone pays exactly their fine.`,
    );
    const out = tr.filter((t) => t.from === h?.id).reduce((s, t) => s + t.amount, 0);
    if (h && h.cashNow)
      notes.push(
        out < h.cashNow
          ? `${H} holds ${money(h.cashNow)} of pot cash. He keeps ${money(h.cashNow - out)}, which he is owed himself (${[
              h.spent ? 'the food he bought' : '',
              c.adjust < 0 ? 'his share of the unspent pot' : '',
            ].filter(Boolean).join(' and ') || 'his own money back'})${out ? `, and hands out ${money(out)}` : ''}.`
          : `${H} hands out the ${money(h.cashNow)} pot cash he holds${out > h.cashNow ? `, plus ${money(out - h.cashNow)} of his own` : ''}.`,
      );
    if (c.adjust % (100 * d.people.length))
      notes.push(`The amounts have cents because ${money(c.adjust)} split between ${d.people.length} is ${each} each.`);
  } else {
    if (h && h.cashNow) {
      const avail = Math.max(0, -h.net); // pot cash left once he has paid himself back
      const keep = Math.max(0, h.cashNow - avail);
      const kept = keep ? ` (${money(h.cashNow)} held, minus ${money(keep)} he keeps for the food he bought)` : '';
      notes.push(
        tr.length
          ? `${H} pays first, from the ${money(avail)} pot cash he has${kept}. After that, whoever still owes the most pays.`
          : `Nothing to pay yet. When someone buys food, ${H}'s ${money(avail)} pot cash${kept} pays them back first.`,
      );
    }
    if (c.overspend)
      notes.push(`Food is already ${money(c.overspend)} over the pot. The extra is split equally (${each} each) and is already included.`);
    notes.push(`Once all the food is bought, press “Shopping done” in section 2. If the dinner cost less than the pot, everyone then pays the same amount less.`);
    if (h && h.owes)
      notes.push(`${H}'s own ${money(h.owes)} needs no transfer: he just adds it to the pot, then updates it in “Edit fines”.`);
  }
  $('#settle-notes').innerHTML = notes.map((n) => `<p>${n}</p>`).join('');

  // Holder with cash shows what he holds; everyone else what they are owed / still owe.
  const shown = c.rows.map((r) => {
    // pot cash he can still hand out = cash held minus what he is owed himself (e.g. his own food)
    if (r.isHolder && r.net <= 0 && !c.final) return { r, v: -r.net, cls: 'hold', label: `${money(r.net)} pot cash` };
    if (r.isHolder && r.net < 0) return { r, v: r.net, cls: 'hold', label: `hands out ${money(r.net)}` };
    if (r.net > 0) return { r, v: r.net, cls: 'get', label: `is owed ${money(r.net)}` };
    if (r.net < 0) return { r, v: r.net, cls: 'owe', label: `owes ${money(r.net)}` };
    return { r, v: 0, cls: '', label: 'square' };
  });
  const maxAbs = Math.max(1, ...shown.map((s) => Math.abs(s.v)));
  $('#balances').innerHTML = shown
    .map(({ r, v, cls, label }) => {
      const w = (Math.abs(v) / maxAbs) * 50;
      const side = v >= 0 ? `left:50%;width:${w}%` : `right:50%;width:${w}%`;
      return `<li class="${r.id === st.me ? 'me' : ''}">
        <span class="who">${esc(r.name)}</span>
        <span class="track"><i class="${cls}" style="${side}"></i></span>
        <span class="amt ${cls}">${label}</span>
      </li>`;
    })
    .join('');

  const pays = [...d.payments].sort((a, b) => b.at.localeCompare(a.at));
  $('#payments').innerHTML = pays.length
    ? pays
        .map(
          (p) => `<li>
          <div><div class="what">${esc(name[p.from])} → ${esc(name[p.to])}</div><div class="sub">${day(p.at)}</div></div>
          <span class="amt">${money(p.amount)}</span>
          <button class="x ${st.confirm === p.id ? 'sure' : ''}" data-act="pay-del" data-id="${p.id}" ${disabled} aria-label="Undo">${st.confirm === p.id ? 'Undo?' : '×'}</button>
        </li>`,
        )
        .join('')
    : `<li class="empty">No payments recorded yet.</li>`;
  $('#pay-from').innerHTML = opts(st.me);
  $('#pay-to').innerHTML = opts(d.holder);
  $('#pay-form').querySelectorAll('input,select,button').forEach((el) => (el.disabled = ro));
}

// ---------- actions ----------

let confirmTimer;
function askConfirm(id) {
  if (st.confirm === id) return true;
  st.confirm = id;
  clearTimeout(confirmTimer);
  confirmTimer = setTimeout(() => ((st.confirm = null), render()), 3000);
  render();
  return false;
}

const parseMaybeZero = (s) => (/^\s*0*([.,]0*)?\s*$/.test(s) ? 0 : parseEuros(s));

document.addEventListener('click', async (ev) => {
  const b = ev.target.closest('[data-act]');
  if (!b || b.disabled) return;
  const act = b.dataset.act;

  // Actions that only look.
  if (act === 'sheet') return openSheet(b.dataset.season, b.dataset.id, Number(b.dataset.week));
  if (act === 'view') return openViewer(b.dataset.id);
  if (act === 'close') return b.closest('dialog').close();
  if (act === 'account') {
    renderAccount();
    return $('#account').showModal();
  }
  if (act === 'focus') {
    const t = K.tally(st.s2, K.localDate());
    st.focus = Math.max(0, Math.min(st.s2.weeks - 1, (st.focus ?? t.current ?? 0) + Number(b.dataset.d)));
    if (st.focus === t.current) st.focus = null;
    return render();
  }
  if (act === 'copy') {
    try {
      await navigator.clipboard.writeText(b.dataset.text);
      b.textContent = 'Copied';
    } catch {
      b.textContent = 'Select it by hand';
    }
    return;
  }
  if (act === 'feed-more') return ((st.feedLimit += 20), render());
  if (act === 'pot-edit') return ((st.editingPot = true), render());
  if (act === 'pot-cancel') return ((st.editingPot = false), render());
  if (act === 'setup-open') {
    $('#account').close();
    st.showSetup = true;
    render();
    return window.scrollTo(0, 0);
  }
  if (act === 'logout') {
    store.del('kks.key');
    store.del('kks.user');
    location.reload();
    return;
  }

  // Actions that save.
  if (st.busy) return;
  if (act === 'pot-save') {
    const edits = {};
    for (const tr of document.querySelectorAll('#pot tbody tr')) {
      const fine = parseMaybeZero(tr.querySelector('[name=fine]').value);
      const paidIn = parseMaybeZero(tr.querySelector('[name=paidIn]').value);
      if (fine === null || paidIn === null) return setStatus('Check the amounts', 'bad');
      edits[tr.dataset.id] = { fine, paidIn };
    }
    st.editingPot = false;
    return save((d) => d.people.forEach((p) => edits[p.id] && Object.assign(p, edits[p.id])));
  }
  if (act === 'exp-del') {
    if (!askConfirm(b.dataset.id)) return;
    return save((d) => (d.expenses = d.expenses.filter((e) => e.id !== b.dataset.id)), 'Deleted');
  }
  if (act === 'done-toggle') {
    if (!askConfirm('done')) return;
    const done = !st.data.done;
    return save((d) => (d.done = done), done ? 'Final split ready' : 'Shopping reopened');
  }
  if (act === 'pay-del') {
    if (!askConfirm(b.dataset.id)) return;
    return save((d) => (d.payments = d.payments.filter((p) => p.id !== b.dataset.id)), 'Undone');
  }
  if (act === 'pay') {
    const { from, to } = b.dataset;
    const amount = Number(b.dataset.amount);
    return save((d) => {
      // ignore a double tap / two friends marking the same transfer at once
      const recent = Date.now() - 120_000;
      const dup = d.payments.some(
        (p) => p.from === from && p.to === to && p.amount === amount && Date.parse(p.at) > recent,
      );
      if (!dup) d.payments.push({ id: S.uid(), from, to, amount, at: new Date().toISOString() });
    }, 'Payment recorded');
  }
  if (act === 'ses-del') {
    const id = b.dataset.id;
    const x = st.s2?.sessions.find((s) => s.id === id);
    if (!x || !canDelete(x)) return;
    if (!askConfirm(id)) return;
    return saveS2((d) => (d.sessions = d.sessions.filter((s) => s.id !== id || !canDelete(s))), 'Deleted');
  }
  if (act === 'reset') {
    const id = b.dataset.id;
    if (!askConfirm(`reset:${id}`)) return;
    const p = st.s2.people.find((x) => x.id === id);
    const pw = S.newPassword();
    if (await persist(() => setPassword(p, pw), `New password for ${p.name}`)) st.newPw[id] = pw;
    return renderAccount();
  }
});

$('#me').addEventListener('change', (ev) => {
  st.me = ev.target.value;
  store.set('kks.me', st.me);
  render();
});

$('#shop-form').addEventListener('submit', (ev) => {
  ev.preventDefault();
  const f = ev.target;
  const by = f.by.value;
  const what = f.what.value.trim();
  const amount = parseEuros(f.amount.value);
  if (!by || !what || amount === null) return setStatus(!by ? 'Pick who paid' : !what ? 'Say what it was' : 'Check the amount', 'bad');
  f.what.value = '';
  f.amount.value = '';
  save((d) => d.expenses.push({ id: S.uid(), by, what, amount, at: new Date().toISOString() }), 'Added');
});

$('#pay-form').addEventListener('submit', (ev) => {
  ev.preventDefault();
  const f = ev.target;
  const amount = parseEuros(f.amount.value);
  if (f.from.value === f.to.value || amount === null) return setStatus('Check the payment', 'bad');
  const p = { id: S.uid(), from: f.from.value, to: f.to.value, amount, at: new Date().toISOString() };
  f.amount.value = '';
  save((d) => d.payments.push(p), 'Payment recorded');
});

$('#setup').addEventListener('submit', async (ev) => {
  ev.preventDefault();
  const tok = ev.target.token.value.trim();
  const msg = $('#setup-msg');
  msg.textContent = 'Checking…';
  try {
    await S.loadData(st.key, tok); // can read
    let sha;
    try {
      sha = (await S.readFile(tok, S.CONF.configPath, S.CONF.configBranch)).sha;
    } catch (e) {
      if (e.status !== 404) throw e;
    }
    const box = await S.seal(st.key, { token: tok });
    await S.writeFile(tok, S.CONF.configPath, S.CONF.configBranch, box, sha, 'config'); // can write
    st.token = tok;
    st.expired = false;
    st.showSetup = false;
    ev.target.token.value = '';
    msg.textContent = '';
    setStatus('Editing on', 'ok');
    render();
  } catch (e) {
    msg.textContent =
      e.status === 403 || e.status === 404
        ? 'That token cannot write to the kks-dinner repo. It needs Contents: Read and write on that repository.'
        : e.status === 401
          ? 'GitHub rejected that token.'
          : e.message;
  }
});

tryRemembered().then((ok) => {
  if (!ok) {
    $('#gate').hidden = false;
    $('#user').focus();
  }
});
