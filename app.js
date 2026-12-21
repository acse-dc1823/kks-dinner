import { compute, parseEuros } from './ledger.js?v=14';
import * as S from './store.js?v=14';
import * as K from './season.js?v=14';
import * as P from './photos.js?v=14';
import { t, locale, getLang, setLang, applyStatic } from './i18n.js?v=14';

const $ = (sel, el = document) => el.querySelector(sel);
const esc = (s) =>
  String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
const money = (cents) =>
  new Intl.NumberFormat(getLang() === 'es' ? 'es-ES' : 'en-IE', {
    style: 'currency',
    currency: 'EUR',
    minimumFractionDigits: cents % 100 ? 2 : 0,
    maximumFractionDigits: 2,
  }).format(Math.abs(cents) / 100);
const day = (iso) => new Date(iso).toLocaleDateString(locale(), { day: 'numeric', month: 'short' });
const noon = (date) => new Date(`${date}T12:00:00`);
const dayShort = (date) => noon(date).toLocaleDateString(locale(), { day: 'numeric', month: 'short' });
const dayLong = (date) => noon(date).toLocaleDateString(locale(), { weekday: 'short', day: 'numeric', month: 'short' });
const span = (a, b) =>
  noon(a).getMonth() === noon(b).getMonth() ? `${noon(a).getDate()}–${dayShort(b)}` : `${dayShort(a)} – ${dayShort(b)}`;
const sportName = (code) => t(`sport.${K.sport(code).code}`);

// Distance, time and pace. Swimming shows metres until 10 km.
const num = (n, digits = 2) => n.toLocaleString(locale(), { maximumFractionDigits: digits });
const two = (n) => String(n).padStart(2, '0');
const fmtDist = (km, code) =>
  K.distanceOf(code)?.unit === 'm' && km < 10 ? `${num(Math.round(km * 1000), 0)} m` : `${num(km, km >= 100 ? 0 : km >= 10 ? 1 : 2)} km`;
const fmtTime = (min) => {
  const m = Math.round(min);
  return m < 60 ? `${m} min` : `${Math.floor(m / 60)} h${m % 60 ? ` ${two(m % 60)}` : ''}`;
};
// Running: min/km. Swimming: min/100 m. Cycling: average km/h.
const fmtPace = (km, min, code) => {
  if (!(km > 0 && min > 0)) return '';
  const c = K.sport(code).code;
  if (c === 2) return `${num(km / (min / 60), 1)} km/h`;
  const s = Math.round((min * 60) / (c === 3 ? km * 10 : km));
  return `${Math.floor(s / 60)}:${two(s % 60)} /${c === 3 ? '100 m' : 'km'}`;
};
// "7 km · 35 min · 5:00 /km" for one session, or '' when it has none of these.
const metrics = (x) =>
  K.distanceOf(x.sport)
    ? [x.km > 0 && fmtDist(x.km, x.sport), x.min > 0 && fmtTime(x.min), fmtPace(x.km, x.min, x.sport)].filter(Boolean).join(' · ')
    : '';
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
  shots: [], // photos picked in the log form: [{ file, url }]
  editing: null, // id of the session open in the edit dialog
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
  btn.textContent = t('login.unlocking');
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
      throw new Error(S.normName(name) ? t('login.wrong') : t('login.wrongNoName'));
    }
    if (remember) store.set('kks.key', await S.exportKey(key));
    await startGroup(key);
  } catch (e) {
    err.textContent = e.message;
  } finally {
    btn.disabled = false;
    btn.textContent = t('login.unlock');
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
    setStatus(st.token ? t('status.synced') : t('status.readonly'), st.token ? 'ok' : 'warn');
  } catch (e) {
    setStatus(e.status === 403 ? t('status.ratelimited') : t('status.offline'), 'bad');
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
async function persist(run, okText = t('status.saved')) {
  if (!st.token) return false;
  st.busy = true;
  setStatus(t('status.saving'), 'busy');
  document.body.classList.add('saving');
  try {
    await run();
    setStatus(okText, 'ok');
    return true;
  } catch (e) {
    const auth = e.status === 401 || e.status === 403;
    setStatus(auth ? t('status.tokenExpired') : t('status.saveFailed'), 'bad');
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
      `<option value="">${t('me.someone')}</option>` +
      st.data.people.map((p) => `<option value="${p.id}" ${p.id === st.me ? 'selected' : ''}>${esc(p.name)}</option>`).join('');
  const acc = $('#account-btn');
  acc.hidden = !user;
  if (user) {
    const n = pendingChecks().length;
    acc.innerHTML = esc(st.user.name) + (n ? ` <span class="dot" aria-label="${t('chk.alert', { n })}">${n}</span>` : '');
  }
  $('#tabs').hidden = !user;
  $('#group-note').hidden = user;
  for (const r of ROUTES) {
    $(`#view-${r}`).hidden = st.route !== r;
    const tab = $(`#tabs a[href="#${r}"]`);
    if (st.route === r) tab.setAttribute('aria-current', 'page');
    else tab.removeAttribute('aria-current');
  }
  $('#readonly').hidden = Boolean(st.token) || st.showSetup;
  $('#readonly-text').textContent = st.expired ? t('readonly.expired') : t('readonly.off');
  $('#setup').hidden = !st.showSetup;
}

const tile = (label, big, small, cls = '') =>
  `<div class="tile ${cls}"><span>${label}</span><b>${big}</b><small>${small}</small></div>`;

// Weeks × people grid, shared by both seasons.
function gridHTML(s, tl, season) {
  const head = tl.weeks
    .map((w) => `<th scope="col" class="${w.status === 'current' ? 'cur' : ''}">${w.i + 1}<small>${noon(w.start).getDate()}/${noon(w.start).getMonth() + 1}</small></th>`)
    .join('');
  const cell = (r, w) => {
    if (w.status === 'future') return `<td><span class="c fut${r.injured[w.i] ? ' inj' : ''}">${r.injured[w.i] ? '🩹' : ''}</span></td>`;
    const n = r.counts[w.i];
    const inj = r.injured[w.i] && n < s.target; // an injured week only shows as such when it made a difference
    const cls = n >= s.target ? 'ok' : inj ? 'inj' : w.status === 'past' ? 'miss' : 'now';
    const label = t('grid.cell', { name: r.name, w: w.i + 1, n }) + (inj ? `, ${t('legend.inj')}` : '');
    return `<td><button class="c ${cls}${w.status === 'current' ? ' cur' : ''}" data-act="sheet" data-season="${season}" data-id="${r.id}" data-week="${w.i}" aria-label="${esc(label)}">${inj ? '🩹' : n}</button></td>`;
  };
  const body = tl.rows
    .map((r) => `<tr class="${r.id === st.me ? 'me' : ''}"><th scope="row" class="name">${esc(r.name)}</th>${tl.weeks.map((w) => cell(r, w)).join('')}</tr>`)
    .join('');
  return `<div class="weeks-wrap"><table class="weeks"><thead><tr><th class="name">${t('grid.week')}</th>${head}</tr></thead><tbody>${body}</tbody></table></div>
    <div class="legend"><span><i class="c ok"></i>${t('legend.ok', { n: s.target })}</span><span><i class="c miss"></i>${t('legend.miss', { n: s.target, fine: money(s.fine) })}</span>${
      tl.current !== null ? `<span><i class="c now cur"></i>${t('legend.now')}</span>` : ''
    }${tl.rows.some((r) => r.injuredWeeks.length) ? `<span>🩹 ${t('legend.inj')}</span>` : ''}</div>`;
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

function finesHTML(tl) {
  const rows = tl.rows
    .map(
      (r) => `<tr class="${r.id === st.me ? 'me' : ''}">
        <td><div class="who">${esc(r.name)}</div>${r.missed ? `<div class="sub">${t('fines.weeks', { n: r.missed, list: r.missedWeeks.map((i) => i + 1).join(', ') })}</div>` : ''}${
          r.injuredWeeks.length ? `<div class="sub">${t('fines.inj', { n: r.injuredWeeks.length, list: r.injuredWeeks.map((i) => i + 1).join(', ') })}</div>` : ''
        }</td>
        <td class="num">${r.total}</td>
        <td class="num">${r.missed}</td>
        <td class="num">${r.fine ? `<span class="amt owe">${money(r.fine)}</span>` : '<span class="pill ok">✓</span>'}</td>
      </tr>`,
    )
    .join('');
  return `<table class="grid">
    <thead><tr><th>${t('th.who')}</th><th class="num">${t('th.sessions')}</th><th class="num">${t('th.missed')}</th><th class="num">${t('th.fine')}</th></tr></thead>
    <tbody>${rows}</tbody>
    <tfoot><tr><td>${t('total')}</td><td class="num">${tl.rows.reduce((a, r) => a + r.total, 0)}</td><td class="num">${tl.missed}</td><td class="num">${money(tl.pot)}</td></tr></tfoot>
  </table>`;
}

function renderS1Log() {
  $('#s1-log').hidden = !st.s1;
  if (!st.s1) return;
  const tl = K.tally(st.s1, K.localDate());
  $('#s1-lead').textContent = t('s1log.lead', { w: st.s1.weeks, n: tl.rows.reduce((a, r) => a + r.total, 0) });
  if (!$('#view-s1').hidden) setGrid($('#s1-grid'), gridHTML(st.s1, tl, 's1'), 's1');
  $('#s1-fines').innerHTML = finesHTML(tl);
}

// ---------- season 2: this week ----------

function renderWeek() {
  const s = st.s2;
  const today = K.localDate();
  const tl = K.tally(s, today);
  const last = s.weeks - 1;

  let first;
  if (!tl.started) {
    const d = K.dayNum(s.start) - K.dayNum(today);
    first = tile(t('tile.starts'), dayShort(s.start), d === 1 ? t('tile.tomorrow') : t('tile.inDays', { n: d }), 'accent');
  } else if (tl.over) first = tile(t('tile.season2'), t('tile.over'), t('tile.ended', { d: dayShort(K.seasonEnd(s)) }), 'accent');
  else first = tile(t('tile.week'), `${tl.current + 1}<small>${t('tile.of', { n: s.weeks })}</small>`, span(tl.weeks[tl.current].start, tl.weeks[tl.current].end), 'accent');
  $('#s2-stats').innerHTML =
    first +
    tile(t('tile.pot'), money(tl.pot), t('tile.missed', { n: tl.missed })) +
    tile(
      t('tile.done'),
      tl.current === null ? '–' : `${tl.doneThisWeek}/${s.people.length - tl.injuredThisWeek}`,
      t('tile.sessionsPlus', { n: s.target }) + (tl.injuredThisWeek ? ` · ${t('tile.injured', { n: tl.injuredThisWeek })}` : ''),
    );

  // focus card
  const fw = Math.max(0, Math.min(last, st.focus ?? tl.current ?? (tl.over ? last : 0)));
  const W = tl.weeks[fw];
  const left = K.dayNum(W.end) - K.dayNum(today) + 1;
  const state =
    W.status === 'current'
      ? left === 1 ? t('week.lastDay') : t('week.daysLeft', { n: left })
      : W.status === 'past' ? t('week.closed') : t('week.notStarted');
  $('#focus-head').innerHTML = `
    <button class="x nav" data-act="focus" data-d="-1" ${fw === 0 ? 'disabled' : ''} aria-label="${t('week.prev')}">‹</button>
    <div><h2>${t('week.title', { n: fw + 1 })} <span class="range">${span(W.start, W.end)}</span></h2><div class="sub">${state}</div></div>
    <button class="x nav" data-act="focus" data-d="1" ${fw === last ? 'disabled' : ''} aria-label="${t('week.next')}">›</button>`;
  $('#focus-list').innerHTML = tl.rows
    .map((r) => {
      const ss = r.sessions[fw];
      const k = ss.length;
      const pips =
        Array.from({ length: s.target }, (_, i) => `<i class="${i < k ? 'on' : ''}"></i>`).join('') +
        (k > s.target ? `<em>+${k - s.target}</em>` : '');
      let note = '';
      if (k >= s.target) note = `<span class="pill ok">${t('week.done')}</span>`;
      else if (r.injured[fw]) note = `<span class="pill inj">${t('inj.pill')}</span>`;
      else if (W.status === 'past') note = `<span class="amt owe">${money(s.fine)}</span>`;
      else if (W.status === 'current') note = `<span class="togo">${t('week.toGo', { n: s.target - k })}</span>`;
      return `<li><button class="wk-row ${r.id === st.me ? 'me' : ''}" data-act="sheet" data-season="s2" data-id="${r.id}" data-week="${fw}" ${W.status === 'future' && !canInjure(r.id, fw) ? 'disabled' : ''}>
        <span class="who">${esc(r.name)}</span>
        <span class="pips" aria-label="${t('week.pips', { k, n: s.target })}">${pips}</span>
        <span class="icons">${ss.map((x) => K.sport(x.sport).icon).join('')}</span>
        <span class="st">${note}</span>
      </button></li>`;
    })
    .join('');
  $('#focus-foot').textContent = !tl.started
    ? t('foot.notStarted', { start: dayLong(s.start), n: s.weeks, end: dayLong(K.seasonEnd(s)) })
    : W.status === 'current'
      ? t('foot.current', { n: s.target, fine: money(s.fine) })
      : t('foot.tap');

  if (!$('#view-week').hidden) setGrid($('#s2-grid'), gridHTML(s, tl, 's2'), 's2');
  $('#s2-fines').innerHTML = finesHTML(tl);
  renderStats(s);
}

// ---------- season 2: leaderboard and stats ----------

function renderStats(s) {
  const x = K.stats(s);
  const max = Math.max(1, ...x.ranked.map((p) => p.total));
  const icon = (code, n) => `<span title="${esc(sportName(code))}">${K.sport(code).icon} ${n}</span>`;
  $('#rank').innerHTML = x.total
    ? x.ranked
        .map((p) => {
          const sports = Object.entries(p.bySport)
            .sort((a, b) => b[1] - a[1] || a[0] - b[0])
            .map(([code, n]) => icon(code, n))
            .join(' · ');
          return `<li class="${p.id === st.me ? 'me' : ''} ${p.rank === 1 ? 'first' : ''}">
            <span class="pos">${p.rank}</span>
            <div><div class="rk-top"><span class="who">${esc(p.name)}</span><b>${p.total}</b></div>
              <span class="rk-bar"><i style="width:${(p.total / max) * 100}%"></i></span>
              ${sports ? `<div class="rk-sports">${sports}</div>` : ''}</div>
          </li>`;
        })
        .join('')
    : `<li class="stats-empty">${t('stats.empty')}</li>`;

  const leaders = (ids) => (ids.length > 3 ? `${ids.slice(0, 3).map(nameOf).map(esc).join(', ')} +${ids.length - 3}` : ids.map(nameOf).map(esc).join(', '));
  $('#by-sport').innerHTML = x.bySport.length
    ? `<table class="grid">
        <thead><tr><th>${t('th.sport')}</th><th class="num">${t('th.sessions')}</th><th>${t('th.most')}</th></tr></thead>
        <tbody>${x.bySport
          .map((r) => `<tr><td>${K.sport(r.code).icon} ${sportName(r.code)}</td><td class="num">${r.n}</td><td>${leaders(r.leaders)} <span class="sub">(${r.top})</span></td></tr>`)
          .join('')}</tbody>
      </table>`
    : `<p class="stats-empty">${t('stats.empty')}</p>`;

  const any = x.distance.some((d) => d.km || d.min);
  $('#dist-stats').innerHTML = any
    ? `<p class="sub">${t('stats.distLead')}</p>` + x.distance.map(distBlock).join('')
    : `<p class="stats-empty">${t('stats.distEmpty')}</p>`;
}

// One distance sport: everyone who did it, most km first.
function distBlock(d) {
  const dash = '<span class="sub">–</span>';
  const cells = (r) =>
    `<td class="num">${r.km ? fmtDist(r.km, d.code) : dash}</td><td class="num">${r.min ? fmtTime(r.min) : dash}</td><td class="num">${fmtPace(r.paceKm, r.paceMin, d.code) || dash}</td>`;
  const rows = d.rows
    .map((r) => `<tr class="${r.id === st.me ? 'me' : ''}"><td><div class="who">${esc(r.name)}</div><div class="sub">${t('stats.sessions', { n: r.n })}</div></td>${cells(r)}</tr>`)
    .join('');
  return `<div class="dist-block">
    <h4><span>${K.sport(d.code).icon} ${sportName(d.code)}</span><small>${t('stats.sessions', { n: d.n })}</small></h4>
    <table class="grid">
      <thead><tr><th>${t('th.who')}</th><th class="num">${t('th.dist')}</th><th class="num">${t('th.time')}</th><th class="num">${d.code === 2 ? t('th.speed') : t('th.pace')}</th></tr></thead>
      <tbody>${rows}</tbody>
      ${d.rows.length > 1 ? `<tfoot><tr><td>${t('total')}</td>${cells(d)}</tr></tfoot>` : ''}
    </table>
  </div>`;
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

// Admins only: a photo taken on another day than the session's (see K.photoCheck).
const pendingChecks = () => (isAdmin() && st.s2 ? st.s2.sessions.filter(K.photoPending) : []);
function chkChip(x) {
  if (!isAdmin() || !K.photoPending(x)) return '';
  return ` · <span class="pill chk">${t('chk.chip', { d: dayShort(K.photoCheck(x).at.slice(0, 10)) })}</span>`;
}

const pencilIcon = '<svg viewBox="0 0 16 16" aria-hidden="true"><path d="M11.2 2.3a1.6 1.6 0 0 1 2.3 0l.2.2a1.6 1.6 0 0 1 0 2.3L5.6 12.9 2.5 13.5l.6-3.1z" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linejoin="round"/></svg>';
const photoIcon = '<svg viewBox="0 0 12 12" aria-hidden="true"><rect x="3.5" y="0.5" width="8" height="8" rx="1.5" fill="none" stroke="currentColor"/><rect x="0.5" y="3.5" width="8" height="8" rx="1.5" fill="currentColor"/></svg>';

// The photos of a post: one large, or several as cards you swipe through,
// with the next one peeking in so it is clear there are more.
function postPhotos(x) {
  const paths = P.photoPaths(x);
  const slide = (path, i) =>
    `<button class="post-img" data-act="view" data-id="${x.id}" data-i="${i}" aria-label="${t('ses.open')}">${P.img(path, 'big')}</button>`;
  if (paths.length < 2) return paths.map(slide).join('');
  return `<div class="gallery-wrap">
      <div class="gallery" data-id="${x.id}">${paths.map(slide).join('')}</div>
      <span class="count" aria-label="${t('ses.photos', { n: paths.length })}">1/${paths.length}</span>
    </div>`;
}

// A post in the "Latest from everyone" feed: who, what, when, the photos large.
function feedPost(x) {
  const sp = K.sport(x.sport);
  const late = lateDays(x);
  const sure = st.confirm === x.id;
  const m = metrics(x);
  return `<article class="post ${x.by === st.me ? 'me' : ''}">
    <header>
      <div class="post-who"><b>${esc(nameOf(x.by))}</b> <span>${sp.icon} ${sportName(x.sport)}</span>
        ${m ? `<div class="metrics">${m}</div>` : ''}
        <div class="sub">${dayLong(x.date)}${late >= 2 ? ` · ${t('ses.late', { n: late })}` : ''}${chkChip(x)}</div></div>
      ${canDelete(x) ? `<div class="post-acts">
        <button class="del" data-act="ses-edit" data-id="${x.id}" ${st.token ? '' : 'disabled'}>${t('ses.edit')}</button>
        <button class="del ${sure ? 'sure' : ''}" data-act="ses-del" data-id="${x.id}" ${st.token ? '' : 'disabled'}>${sure ? t('ses.deleteQ') : t('ses.delete')}</button>
      </div>` : ''}
    </header>
    ${postPhotos(x)}
    ${x.note ? `<p class="note">${esc(x.note)}</p>` : ''}
  </article>`;
}

function sessionItem(x, { who = true } = {}) {
  const sp = K.sport(x.sport);
  const late = lateDays(x);
  const mine = canDelete(x);
  const m = metrics(x);
  const n = P.photoCount(x);
  const pic = n
    ? `<button class="thumb-btn" data-act="view" data-id="${x.id}" aria-label="${t('ses.open')}">${P.img(P.photoPath(x.id, true))}${n > 1 ? `<span class="n" aria-label="${t('ses.photos', { n })}">${photoIcon}${n}</span>` : ''}</button>`
    : `<span class="thumb icon">${sp.icon}</span>`;
  return `<li class="${x.by === st.me ? 'me' : ''}">
    ${pic}
    <div><div class="what">${sp.icon} ${sportName(x.sport)}${who ? ` · ${esc(nameOf(x.by))}` : ''}</div>
      <div class="sub">${dayLong(x.date)}${m ? ` · <span class="metrics">${m}</span>` : ''}${late >= 2 ? ` · ${t('ses.late', { n: late })}` : ''}${chkChip(x)}${x.note ? ` · ${esc(x.note)}` : ''}</div></div>
    ${mine ? `<button class="x" data-act="ses-edit" data-id="${x.id}" ${st.token ? '' : 'disabled'} aria-label="${t('ses.edit')}">${pencilIcon}</button>` : ''}
    ${mine ? `<button class="x ${st.confirm === x.id ? 'sure' : ''}" data-act="ses-del" data-id="${x.id}" ${st.token ? '' : 'disabled'} aria-label="${t('ses.delete')}">${st.confirm === x.id ? t('ses.deleteQ') : '×'}</button>` : ''}
  </li>`;
}

function renderLogHint() {
  const s = st.s2;
  const date = $('#log-form').date.value;
  if (!s || !date) return ($('#log-hint').textContent = '');
  const w = K.weekOf(s, date);
  const n = s.sessions.filter((x) => x.by === st.user.id && K.weekOf(s, x.date) === w).length;
  $('#log-hint').textContent = w >= 0 && w < s.weeks ? t('log.hint', { w: w + 1, n }) : '';
}

function renderLogView() {
  const s = st.s2;
  const today = K.localDate();
  const tl = K.tally(s, today);
  const f = $('#log-form');
  const range = logRange(s, today);
  const open = Boolean(range && st.token);
  for (const el of f.querySelectorAll('input, textarea, button')) el.disabled = !open || st.busy;
  $('#picker').classList.toggle('off', !open);
  $('#shots .add')?.classList.toggle('off', !open);
  const closed = $('#log-closed');
  closed.hidden = open;
  closed.textContent = !tl.started
    ? t('log.closedStart', { d: dayLong(s.start) })
    : !range ? t('log.closedOver')
      : st.expired ? t('log.closedExpired') : t('log.closedOff');
  if (range) {
    f.date.min = range.min;
    f.date.max = range.max;
    if (!f.date.value || f.date.value < range.min || f.date.value > range.max) f.date.value = range.max;
  }
  renderLogHint();

  const cur = tl.current;
  $('#mine-card').hidden = cur === null;
  if (cur !== null) {
    const mine = tl.rows.find((r) => r.id === st.user.id)?.sessions[cur] || [];
    const hurt = tl.rows.find((r) => r.id === st.user.id)?.injured[cur];
    $('#mine-title').textContent = t('mine.title', { w: cur + 1, n: mine.length, t: s.target }) + (hurt ? ` · ${t('inj.pill')}` : '');
    $('#mine').innerHTML = mine.length
      ? mine.map((x) => sessionItem(x, { who: false })).join('')
      : `<li class="empty">${t('mine.empty')}</li>`;
  }
  const latest = [...s.sessions].sort((a, b) => b.at.localeCompare(a.at));
  const swiped = new Map([...document.querySelectorAll('#feed .gallery')].filter((g) => g.scrollLeft).map((g) => [g.dataset.id, g.scrollLeft]));
  $('#feed').innerHTML = latest.length
    ? latest.slice(0, st.feedLimit).map(feedPost).join('')
    : `<p class="feed-empty">${t('feed.empty')}</p>`;
  for (const g of document.querySelectorAll('#feed .gallery')) {
    if (!swiped.has(g.dataset.id)) continue;
    g.scrollLeft = swiped.get(g.dataset.id);
    galleryCount(g);
  }
  $('#feed-more').hidden = latest.length <= st.feedLimit;
}

function logMsg(text, kind = '') {
  const el = $('#log-msg');
  el.textContent = text;
  el.dataset.kind = kind;
}

const pickerEmpty = () => `<b>📷</b><span>${t('log.addPhoto')}</span><small>${t('log.photosHint', { max: P.MAX_PHOTOS })}</small>`;

// The photos picked so far, as small tiles with a remove button, plus a tile
// to add more. Every pick adds to the list, so a photo taken with the camera
// and a screenshot from the gallery can go in the same session.
function renderShots() {
  const n = st.shots.length;
  $('#picker').hidden = n > 0;
  $('#picker .ph').innerHTML = pickerEmpty();
  const box = $('#shots');
  box.hidden = n === 0;
  const off = $('#log-form').photo.disabled;
  box.innerHTML =
    st.shots
      .map(
        (s, i) => `<div class="shot">
        <img src="${s.url}" alt="" data-i="${i}">
        <span class="shot-name"><b>✓</b>${esc(s.file.name || '')}<small>${t('picker.noPreview')}</small></span>
        <button type="button" class="shot-x" data-act="shot-del" data-i="${i}" aria-label="${t('photo.remove')}" ${off ? 'disabled' : ''}>×</button>
      </div>`,
      )
      .join('') +
    (n < P.MAX_PHOTOS ? `<label class="shot add ${off ? 'off' : ''}" for="photo-in"><b>+</b><span>${t('log.morePhotos')}</span></label>` : '') +
    `<p class="shots-note">${n > 1 ? t('log.oneSession', { n }) : t('log.photosHint', { max: P.MAX_PHOTOS })}</p>`;
  // Browsers that can't show a HEIC still upload it (it gets converted), so
  // show the file name instead of a broken preview.
  for (const img of box.querySelectorAll('img')) img.onerror = () => img.parentElement.classList.add('nopv');
}

function clearPicker() {
  for (const s of st.shots) URL.revokeObjectURL(s.url);
  st.shots = [];
  $('#log-form').photo.value = '';
  renderShots();
}

$('#log-form').photo.addEventListener('change', (ev) => {
  const files = [...ev.target.files];
  ev.target.value = ''; // so picking the same photo again still fires
  const room = P.MAX_PHOTOS - st.shots.length;
  for (const file of files.slice(0, room)) st.shots.push({ file, url: URL.createObjectURL(file) });
  logMsg(files.length > room ? t('log.tooMany', { max: P.MAX_PHOTOS }) : '', files.length > room ? 'bad' : '');
  renderShots();
});
$('#log-form').date.addEventListener('input', renderLogHint);

// ---------- the sport, distance and time fields ----------
// Shared by the log form and the edit dialog. Texts carry data-i18n, so a
// language switch updates them with the rest of the page.

const PICKER = [1, 2, 3, 4, 5, 6, 10, 11, 8, 9]; // Golf (7) is Season 1 only
const chipsHTML = () =>
  PICKER.map((c) => `<label class="chip"><input class="vh" type="radio" name="sport" value="${c}"><span><b>${K.sport(c).icon}</b><span data-i18n="sport.${c}"></span></span></label>`).join('');
const distRowHTML = () => `
  <label><span class="field-label dist-label"></span><input name="dist" inputmode="decimal" autocomplete="off" enterkeyhint="next"></label>
  <fieldset class="time"><legend class="field-label" data-i18n="log.time"></legend>
    <div class="hm"><input name="h" inputmode="numeric" maxlength="2" placeholder="0" autocomplete="off" data-i18n-aria="log.hours"><span>h</span><input name="m" inputmode="numeric" maxlength="4" placeholder="45" autocomplete="off" data-i18n-aria="log.minutes"><span>min</span></div>
  </fieldset>
  <p class="dist-hint" data-i18n="log.distHint"></p>`;
const SES_FORMS = [$('#log-form'), $('#edit-form')];
for (const f of SES_FORMS) {
  $('.chips', f).innerHTML = chipsHTML();
  $('.dist-row', f).innerHTML = distRowHTML();
  f.addEventListener('change', (ev) => ev.target.name === 'sport' && syncDist(f));
}

// Running, cycling and swimming also ask for the distance and the time.
function syncDist(f) {
  const d = K.distanceOf(f.sport.value || 0);
  const row = $('.dist-row', f);
  row.hidden = !d;
  if (!d) return;
  if (f.dataset.unit && f.dataset.unit !== d.unit) f.dist.value = ''; // km typed for a run aren't metres for a swim
  f.dataset.unit = d.unit;
  $('.dist-label', row).textContent = t('log.dist', { u: d.unit });
  f.dist.placeholder = t(`log.distPh.${d.unit}`);
}
const syncAllDist = () => SES_FORMS.forEach(syncDist);

// The distance and time a form holds, checked: { km, min } or { error }.
function readDist(f, sport) {
  const d = K.distanceOf(sport);
  if (!d) return { km: null, min: null };
  const km = K.parseDistance(f.dist.value, sport);
  const min = K.parseTime(f.h.value, f.m.value);
  if (Number.isNaN(km)) return { error: t('log.badDist', { u: d.unit }) };
  if (Number.isNaN(min)) return { error: t('log.badTime') };
  return { km, min };
}

// A stored distance as it would be typed: "7,5" (km) or "1500" (metres).
const distInput = (km, code) =>
  K.distanceOf(code)?.unit === 'm' ? String(Math.round(km * 1000)) : String(km).replace('.', getLang() === 'es' ? ',' : '.');

// ---------- editing a logged session ----------
// The sport, distance, time and note can change; the day and the photos can't,
// since the day decides the week and how late it was logged.

function openEdit(id) {
  const x = st.s2?.sessions.find((s) => s.id === id);
  if (!x || !canDelete(x)) return;
  st.editing = id;
  const f = $('#edit-form');
  f.reset();
  const code = K.sport(x.sport).code;
  const radio = f.querySelector(`input[name=sport][value="${code}"]`);
  if (radio) radio.checked = true;
  f.dataset.unit = K.distanceOf(code)?.unit || '';
  f.dist.value = x.km > 0 ? distInput(x.km, code) : '';
  f.h.value = x.min > 0 ? Math.floor(x.min / 60) || '' : '';
  f.m.value = x.min > 0 ? x.min % 60 || '' : '';
  f.note.value = x.note || '';
  $('#edit-sub').textContent = `${x.by === st.user.id ? '' : `${nameOf(x.by)} · `}${dayLong(x.date)}`;
  $('#edit-msg').textContent = '';
  syncDist(f);
  $('#edit').showModal();
}

$('#edit-form').addEventListener('submit', async (ev) => {
  ev.preventDefault();
  const f = ev.target;
  const id = st.editing;
  const x = st.s2?.sessions.find((s) => s.id === id);
  if (st.busy || !st.token || !x || !canDelete(x)) return;
  const msg = (text) => ($('#edit-msg').textContent = text);
  const sport = Number(f.sport.value);
  if (!PICKER.includes(sport)) return msg(t('log.needSport'));
  const { km, min, error } = readDist(f, sport);
  if (error) return msg(error);
  const note = f.note.value.trim();
  msg('');
  const ok = await saveS2((d) => {
    const s = d.sessions.find((s) => s.id === id);
    if (!s || !canDelete(s)) return;
    Object.assign(s, { sport, note });
    if (km) s.km = km;
    else delete s.km;
    if (min) s.min = min;
    else delete s.min;
  }, t('status.saved'));
  if (ok) $('#edit').close();
  else msg(st.showSetup ? t('log.tokenExpired') : t('edit.failed'));
});
$('#edit').addEventListener('close', () => (st.editing = null));

$('#log-form').addEventListener('submit', async (ev) => {
  ev.preventDefault();
  if (st.busy || !st.token || !st.s2) return;
  const f = ev.target;
  const files = st.shots.map((s) => s.file);
  const sport = Number(f.sport.value);
  const date = f.date.value;
  const note = f.note.value.trim();
  const range = logRange(st.s2, K.localDate());
  if (!range) return logMsg(t('log.isClosed'), 'bad');
  if (!files.length) return logMsg(t('log.needPhoto'), 'bad');
  if (!sport) return logMsg(t('log.needSport'), 'bad');
  const { km, min, error } = readDist(f, sport);
  if (error) return logMsg(error, 'bad');
  if (!date || date < range.min || date > range.max)
    return logMsg(t('log.pickDay', { a: dayLong(range.min), b: dayLong(range.max) }), 'bad');

  const btn = $('#log-btn');
  let ok = false;
  btn.textContent = t('log.uploading');
  btn.disabled = true;
  const n = files.length;
  const of = (i) => (n > 1 ? ` (${i + 1}/${n})` : '');
  for (const b of $('#shots').querySelectorAll('button')) b.disabled = true;
  // Shrink (and convert a HEIC) first, so a photo that can't be read says so
  // instead of looking like a connection problem. Only the first photo needs
  // a thumbnail: it is the one the lists show.
  const pics = [];
  for (const [i, file] of files.entries()) {
    logMsg(t('log.preparing') + of(i));
    try {
      pics.push(await P.prepare(file, { thumb: i === 0 }));
    } catch (e) {
      btn.textContent = t('log.submit');
      btn.disabled = false;
      renderShots();
      return logMsg(n > 1 ? `${t('log.photoN', { i: i + 1 })}: ${e.message}` : e.message, 'bad');
    }
  }
  const done = await persist(async () => {
    const id = S.uid();
    for (const [i, pic] of pics.entries()) {
      logMsg(t('log.encrypting') + of(i));
      await P.upload(st.gk, st.token, P.photoId(id, i), pic);
    }
    logMsg(t('log.saving'));
    const by = st.user.id;
    const at = new Date().toISOString();
    const shots = pics.map((p) => p.taken || null); // when each photo was taken, for the admin's check
    const entry = { id, by, sport, date, note, at, photo: true, ...(n > 1 ? { photos: n } : {}), ...(km ? { km } : {}), ...(min ? { min } : {}), shots };
    st.s2 = (await S.mutateJSON(st.gk, st.token, S.CONF.s2Path, (d) => d.sessions.push(entry))).data;
    ok = true;
  }, t('status.logged'));
  btn.textContent = t('log.submit');
  if (done && ok) {
    const w = K.weekOf(st.s2, date);
    const n = st.s2.sessions.filter((x) => x.by === st.user.id && K.weekOf(st.s2, x.date) === w).length;
    f.reset();
    clearPicker();
    syncDist(f);
    logMsg(t('log.done', { w: w + 1, n, t: st.s2.target, ok: n >= st.s2.target ? ' ✓' : '' }), 'ok');
    render();
  } else if (!done) {
    renderShots();
    logMsg(st.showSetup ? t('log.tokenExpired') : t('log.failed'), 'bad');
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
  const tl = K.tally(s, K.localDate());
  const r = tl.rows.find((x) => x.id === id);
  const W = tl.weeks[week];
  if (!r || !W) return;
  const list = r.sessions[week];
  const status =
    list.length >= s.target ? `<span class="pill ok">${t('sheet.done', { n: list.length })}</span>`
      : r.injured[week] ? `<span class="pill inj">${t('sheet.injured')}</span>`
        : W.status === 'past' ? `<span class="amt owe">${t('sheet.missed', { n: list.length, t: s.target, fine: money(s.fine) })}</span>`
          : W.status === 'future' ? t('week.notStarted')
            : t('sheet.soFar', { n: list.length, t: s.target });
  $('#sheet-title').textContent = t('sheet.title', { name: r.name, w: week + 1 });
  $('#sheet-sub').innerHTML = `${span(W.start, W.end)} · ${status}`;
  $('#sheet-list').innerHTML = list.length
    ? season === 's2'
      ? list.map((x) => sessionItem(x, { who: false })).join('')
      : list.map((x) => `<li><span class="thumb icon">${K.sport(x.sport).icon}</span><div class="what">${sportName(x.sport)}</div></li>`).join('')
    : `<li class="empty">${t('sheet.empty')}</li>`;
  // Leave the injury box alone while someone is typing the reason (the page
  // refreshes every minute).
  const box = $('#sheet-inj');
  if (document.activeElement?.id !== 'inj-reason') box.innerHTML = season === 's2' ? injuryHTML(r, week) : '';
}

// ---------- injured weeks ----------
// Anyone can mark themselves injured for this week or a later one. Closed
// weeks, and other people, only the admin. Everyone sees it, with the reason.

function canInjure(by, week) {
  if (!st.user || !st.s2) return false;
  return isAdmin() || (by === st.user.id && week >= K.weekOf(st.s2, K.localDate()));
}

function injuryHTML(r, week) {
  const e = r.injured[week];
  const can = canInjure(r.id, week);
  const off = st.token ? '' : 'disabled';
  if (e) {
    const sure = st.confirm === `inj:${r.id}:${week}`;
    const by = e.setBy && e.setBy !== r.id ? t('inj.by', { name: esc(nameOf(e.setBy)) }) : '';
    return `<div class="inj-box">
      <div><b>${t('inj.is')}</b>${e.note || by ? `<div class="sub">${[esc(e.note || ''), by].filter(Boolean).join(' · ')}</div>` : ''}</div>
      ${can ? `<button class="btn small ghost ${sure ? 'sure' : ''}" data-act="inj-del" ${off}>${sure ? t('inj.removeQ') : t('inj.remove')}</button>` : ''}
    </div>`;
  }
  if (!can) {
    const admin = st.s2.people.find((p) => p.admin)?.name || 'admin';
    return r.id === st.user?.id ? `<p class="sub inj-note">${t('inj.closed', { admin: esc(admin) })}</p>` : '';
  }
  return `<form id="inj-form" class="inj-form">
    <input id="inj-reason" name="reason" maxlength="80" required autocomplete="off" placeholder="${esc(t('inj.reasonPh'))}" aria-label="${esc(t('inj.reasonPh'))}" ${off}>
    <button class="btn small" type="submit" ${off}>${r.id === st.user.id ? t('inj.mark') : t('inj.markOther', { name: esc(r.name) })}</button>
    <p class="sub">${t('inj.lead', { w: week + 1 })}</p>
  </form>`;
}

document.addEventListener('submit', (ev) => {
  if (ev.target.id !== 'inj-form') return;
  ev.preventDefault();
  const { season, id, week } = st.sheet || {};
  if (st.busy || !st.token || season !== 's2' || !canInjure(id, week)) return;
  const note = ev.target.reason.value.trim();
  if (!note) return ev.target.reason.focus();
  document.activeElement?.blur(); // so the box re-renders once saved
  const setBy = st.user.id;
  saveS2((d) => {
    d.exempt ??= [];
    if (!d.exempt.some((e) => e.by === id && e.week === week)) d.exempt.push({ by: id, week, note, at: new Date().toISOString(), setBy });
  }, t('status.injSaved'));
});

// Full-size photos of one session, side by side in a strip you swipe (or step
// through with the arrows), opened at the photo that was tapped.
async function openViewer(id, at = 0) {
  const x = st.s2?.sessions.find((s) => s.id === id);
  if (!x) return;
  const sp = K.sport(x.sport);
  const paths = P.photoPaths(x);
  const m = metrics(x);
  $('#viewer-cap').innerHTML = `<span id="viewer-n"></span>${sp.icon} ${sportName(x.sport)} · ${esc(nameOf(x.by))} · ${dayLong(x.date)}${m ? ` · ${m}` : ''}${x.note ? ` · ${esc(x.note)}` : ''}`;
  const strip = $('#viewer-strip');
  strip.dataset.n = paths.length;
  strip.innerHTML = paths.map(() => '<img alt="">').join('');
  const imgs = [...strip.children];
  imgs[0].src = P.cached(paths[0]) || P.cached(P.photoPath(id, true)) || '';
  for (const b of $('#viewer').querySelectorAll('.vnav')) b.hidden = paths.length < 2;
  if (!$('#viewer').open) $('#viewer').showModal();
  strip.scrollLeft = Math.min(at, paths.length - 1) * strip.clientWidth;
  viewerCount();
  // The tapped photo first, then the others.
  const order = paths.map((_, i) => i).sort((a, b) => (a === at ? -1 : b === at ? 1 : a - b));
  for (const i of order) {
    try {
      imgs[i].src = await P.load(paths[i]);
    } catch {
      $('#viewer-cap').textContent = t('viewer.failed');
    }
  }
}

function viewerCount() {
  const strip = $('#viewer-strip');
  const n = Number(strip.dataset.n);
  const i = Math.round(strip.scrollLeft / Math.max(1, strip.clientWidth));
  const el = $('#viewer-n');
  if (el) el.textContent = n > 1 ? `${i + 1}/${n} · ` : '';
  const [prev, next] = $('#viewer').querySelectorAll('.vnav');
  prev.disabled = i <= 0;
  next.disabled = i >= n - 1;
}

function viewerStep(d) {
  const strip = $('#viewer-strip');
  strip.scrollBy({ left: d * strip.clientWidth, behavior: 'smooth' });
}

// "2/3" on a feed gallery: the card whose left edge is nearest, or the last one
// once the strip is scrolled to its end.
function galleryCount(g) {
  const slides = [...g.children];
  const end = g.scrollLeft >= g.scrollWidth - g.clientWidth - 2;
  let i = 0;
  if (end) i = slides.length - 1;
  else for (const [k, el] of slides.entries()) if (Math.abs(el.offsetLeft - g.offsetLeft - g.scrollLeft) < Math.abs(slides[i].offsetLeft - g.offsetLeft - g.scrollLeft)) i = k;
  const c = g.parentElement.querySelector('.count');
  if (c) c.textContent = `${i + 1}/${slides.length}`;
}

// Scroll events don't bubble, so listen while they go down instead.
document.addEventListener(
  'scroll',
  (ev) => {
    const el = ev.target;
    if (!(el instanceof Element)) return;
    if (el.id === 'viewer-strip') viewerCount();
    else if (el.classList.contains('gallery')) galleryCount(el);
  },
  { capture: true, passive: true },
);

document.addEventListener('keydown', (ev) => {
  if (!$('#viewer').open || !['ArrowLeft', 'ArrowRight'].includes(ev.key)) return;
  ev.preventDefault();
  viewerStep(ev.key === 'ArrowLeft' ? -1 : 1);
});

function renderAccount() {
  $('#acc-name').textContent = st.user.name;
  $('#acc-login').textContent = st.user.id;
  const admin = isAdmin();
  $('#admin').hidden = !admin;
  if (!admin) return;
  renderPhotoCheck();
  $('#admin-list').innerHTML = (st.s2?.people || [])
    .filter((p) => p.id !== st.user.id)
    .map((p) => {
      const pw = st.newPw[p.id];
      const sure = st.confirm === `reset:${p.id}`;
      return `<li><div>
          <div class="what">${esc(p.name)}</div>
          ${pw ? `<div class="newpw">${t('adm.user')} <code>${p.id}</code> · ${t('adm.pass')} <code>${esc(pw)}</code> <button class="btn small ghost" data-act="copy" data-text="${esc(t('adm.copyText', { url: `${location.origin}${location.pathname}`, id: p.id, pw }))}">${t('adm.copy')}</button></div>` : `<div class="sub">${t('adm.user')} ${p.id}</div>`}
        </div>
        <button class="btn small ghost ${sure ? 'sure' : ''}" data-act="reset" data-id="${p.id}" ${st.token ? '' : 'disabled'}>${sure ? t('adm.sure') : t('adm.new')}</button></li>`;
    })
    .join('');
}

// Admins only: sessions whose photo was taken on another day, newest first,
// and how many sessions brought a photo date at all.
function renderPhotoCheck() {
  const list = pendingChecks().sort((a, b) => String(b.at).localeCompare(String(a.at)));
  $('#chk-list').innerHTML = list.length
    ? list
        .map((x) => {
          const f = K.photoCheck(x);
          return `<li><div>
          <div class="what">${esc(nameOf(x.by))} · ${K.sport(x.sport).icon} ${sportName(x.sport)}</div>
          <div class="sub">${t('chk.session', { d: dayLong(x.date) })} · <b class="owe">${t('chk.photo', { d: dayLong(f.at.slice(0, 10)), h: f.at.slice(11, 16) })}</b> · ${t(`chk.${f.kind}`, { n: f.days })}</div>
        </div>
        <div class="acts">
          <button class="btn small ghost" data-act="view" data-id="${x.id}" data-i="${f.i}">${t('chk.view')}</button>
          <button class="btn small ghost" data-act="chk-ok" data-id="${x.id}" ${st.token ? '' : 'disabled'}>${t('chk.ok')}</button>
        </div></li>`;
        })
        .join('')
    : `<li class="empty">${t('chk.none')}</li>`;
  const c = K.photoCoverage(st.s2.sessions);
  $('#chk-cover').textContent = c.checked ? t('chk.cover', { d: c.dated, n: c.checked }) : t('chk.coverNone');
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
  if (a.length < 8) return void (msg.textContent = t('pw.short'));
  if (a !== f.pw2.value) return void (msg.textContent = t('pw.mismatch'));
  if (!st.token) return void (msg.textContent = t('pw.off'));
  const me = st.s2.people.find((p) => p.id === st.user.id);
  let uk;
  msg.textContent = t('pw.saving');
  const ok = await persist(async () => {
    uk = await setPassword(me, a);
  }, t('status.pwChanged'));
  if (!ok) return void (msg.textContent = t('pw.failed'));
  if (store.get('kks.user')) store.set('kks.user', JSON.stringify({ k: await S.exportKey(uk) }));
  f.reset();
  msg.textContent = t('pw.done');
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
    <div class="tile"><span>${t('pot.tPot')}</span><b>${money(c.totalFine)}</b><small>${t('pot.tPotSub', { n: d.people.length })}</small></div>
    <div class="tile"><span>${t('pot.tSpent')}</span><b>${money(c.totalSpent)}</b><small>${t('pot.tPurchases', { n: d.expenses.length })}</small></div>
    <div class="tile ${left < 0 ? 'neg' : 'accent'}"><span>${left < 0 ? t('pot.tOver') : c.final ? (left ? t('pot.tUnspent') : t('pot.tSpotOn')) : t('pot.tLeft')}</span><b>${money(left)}</b><small>${
      left < 0 ? t('pot.tMoreEach', { e: each }) : c.final ? (left ? t('pot.tLessEach', { e: each }) : t('pot.tCostPot')) : t('pot.tToSpend')
    }</small></div>
    <div class="bar" role="progressbar" aria-valuenow="${Math.round(pct)}" aria-valuemin="0" aria-valuemax="100"><i style="width:${pct}%"></i></div>`;

  // 1. pot
  const potRows = c.rows
    .map((r) => {
      const bits = [];
      if (r.paidIn) bits.push(r.isHolder ? t('pot.inPot', { m: money(r.paidIn) }) : t('pot.paidTo', { m: money(r.paidIn), h: esc(holderName) }));
      if (r.spent) bits.push(t('pot.onFood', { m: money(r.spent) }));
      if (r.share) bits.push(r.share > 0 ? t('pot.extra', { m: money(r.share) }) : t('pot.unspentShare', { m: money(r.share) }));
      if (!r.isHolder && r.sent) bits.push(t('pot.settled', { m: money(r.sent) }));
      let owes = `<span class="pill ok">✓</span>`;
      if (r.owes) owes = `<span class="amt owe">${money(r.owes)}</span>`;
      else if (r.credit && !r.isHolder) owes = `<span class="amt get">${t('pot.back', { m: money(r.credit) })}</span>`;
      const tag = r.isHolder ? ` <span class="tag">${t('pot.holds')}</span>` : '';
      if (st.editingPot) {
        return `<tr data-id="${r.id}">
          <td>${esc(r.name)}${tag}</td>
          <td><input class="num" name="fine" inputmode="decimal" value="${r.fine / 100}" aria-label="${esc(t('pot.fineFor', { name: r.name }))}"></td>
          <td><input class="num" name="paidIn" inputmode="decimal" value="${r.paidIn / 100}" aria-label="${esc(t('pot.cashBy', { name: r.name }))}"></td>
        </tr>`;
      }
      return `<tr class="${r.id === st.me ? 'me' : ''}">
        <td><div class="who">${esc(r.name)}${tag}</div>${bits.length ? `<div class="sub">${bits.join(' · ')}</div>` : ''}</td>
        <td class="num">${money(r.fine)}</td>
        <td class="num">${owes}</td>
      </tr>`;
    })
    .join('');
  $('#pot').innerHTML = `
    <table class="grid">
      <thead><tr><th>${t('th.who')}</th><th class="num">${t('pot.thFine')}</th><th class="num">${st.editingPot ? t('pot.thPaidTo', { h: esc(holderName) }) : t('pot.thOwes')}</th></tr></thead>
      <tbody>${potRows}</tbody>
      ${st.editingPot ? '' : `<tfoot><tr><td>${t('total')}</td><td class="num">${money(c.totalFine)}</td><td class="num">${money(c.totalOwed)}</td></tr></tfoot>`}
    </table>
    <div class="row-actions">
      ${st.editingPot
        ? `<button class="btn" data-act="pot-save" ${disabled}>${t('save')}</button><button class="btn ghost" data-act="pot-cancel">${t('cancel')}</button>`
        : `<button class="btn ghost small" data-act="pot-edit" ${disabled}>${t('pot.editFines')}</button>`}
    </div>`;

  // 2. shopping
  const opts = (sel) =>
    d.people.map((p) => `<option value="${p.id}" ${p.id === sel ? 'selected' : ''}>${esc(p.name)}</option>`).join('');
  const exps = [...d.expenses].sort((a, b) => b.at.localeCompare(a.at));
  $('#shop-by').innerHTML = `<option value="" disabled ${st.me ? '' : 'selected'}>${t('shop.whoPaid')}</option>` + opts(st.me);
  $('#shop-form').querySelectorAll('input,select,button').forEach((el) => (el.disabled = ro));
  $('#shop-list').innerHTML = exps.length
    ? exps
        .map(
          (e) => `<li>
          <div><div class="what">${esc(e.what)}</div><div class="sub">${esc(name[e.by] || '?')} · ${day(e.at)}</div></div>
          <span class="amt">${money(e.amount)}</span>
          <button class="x ${st.confirm === e.id ? 'sure' : ''}" data-act="exp-del" data-id="${e.id}" ${disabled} aria-label="${t('ses.delete')}">${st.confirm === e.id ? t('ses.deleteQ') : '×'}</button>
        </li>`,
        )
        .join('')
    : `<li class="empty">${t('shop.empty')}</li>`;
  $('#shop-total').innerHTML = t('shop.total', { spent: money(c.totalSpent), rest: money(left), word: left < 0 ? t('shop.wOver') : c.final ? t('shop.wUnspent') : t('shop.wLeft'), pot: money(c.totalFine) });
  const doneBtn = $('#done-btn');
  doneBtn.disabled = ro;
  doneBtn.classList.toggle('sure', st.confirm === 'done');
  doneBtn.textContent =
    st.confirm === 'done' ? t('done.confirm') : d.done ? t('done.reopen') : t('done.close');
  $('#done-hint').textContent = d.done ? t('done.hintClosed') : t('done.hintOpen');

  // 3. settle up
  $('#settle-lead').textContent = c.final ? t('settle.leadFinal') : t('settle.leadOpen');

  const tr = c.transfers;
  $('#transfers').innerHTML = tr.length
    ? tr
        .map(
          (x) => `<li class="${x.from === st.me || x.to === st.me ? 'me' : ''}">
          <div class="flow"><b>${esc(name[x.from])}</b><span class="arrow">${t('settle.pays')}</span><b>${esc(name[x.to])}</b></div>
          <span class="amt">${money(x.amount)}</span>
          <button class="btn small" data-act="pay" data-from="${x.from}" data-to="${x.to}" data-amount="${x.amount}" ${disabled}>${t('settle.markPaid')}</button>
        </li>`,
        )
        .join('')
    : `<li class="empty">${t('settle.none')}</li>`;

  const notes = [];
  const h = c.rows.find((r) => r.isHolder);
  const H = esc(holderName);
  if (c.final) {
    notes.push(
      c.adjust < 0
        ? t('n.under', { cost: money(c.totalSpent), gap: money(c.adjust), pot: money(c.totalFine), each })
        : c.adjust > 0
          ? t('n.over', { cost: money(c.totalSpent), gap: money(c.adjust), pot: money(c.totalFine), each })
          : t('n.exact'),
    );
    const out = tr.filter((x) => x.from === h?.id).reduce((s, x) => s + x.amount, 0);
    if (h && h.cashNow)
      notes.push(
        out < h.cashNow
          ? t('n.keeps', {
              H,
              cash: money(h.cashNow),
              keep: money(h.cashNow - out),
              why: [h.spent ? t('n.whyFood') : '', c.adjust < 0 ? t('n.whyUnspent') : ''].filter(Boolean).join(t('n.and')) || t('n.whyOwn'),
              out: out ? money(out) : '',
            })
          : t('n.handsOut', { H, cash: money(h.cashNow), extra: out > h.cashNow ? money(out - h.cashNow) : '' }),
      );
    if (c.adjust % (100 * d.people.length))
      notes.push(t('n.cents', { gap: money(c.adjust), n: d.people.length, each }));
  } else {
    if (h && h.cashNow) {
      const avail = Math.max(0, -h.net); // pot cash left once he has paid himself back
      const keep = Math.max(0, h.cashNow - avail);
      const kept = keep ? t('n.kept', { cash: money(h.cashNow), keep: money(keep) }) : '';
      notes.push(tr.length ? t('n.paysFirst', { H, avail: money(avail), kept }) : t('n.nothingYet', { H, avail: money(avail), kept }));
    }
    if (c.overspend) notes.push(t('n.overspend', { over: money(c.overspend), each }));
    notes.push(t('n.pressDone'));
    if (h && h.owes) notes.push(t('n.holderOwes', { H, m: money(h.owes) }));
  }
  $('#settle-notes').innerHTML = notes.map((n) => `<p>${n}</p>`).join('');

  // Holder with cash shows what he holds; everyone else what they are owed / still owe.
  const shown = c.rows.map((r) => {
    // pot cash he can still hand out = cash held minus what he is owed himself (e.g. his own food)
    if (r.isHolder && r.net <= 0 && !c.final) return { r, v: -r.net, cls: 'hold', label: t('bal.potCash', { m: money(r.net) }) };
    if (r.isHolder && r.net < 0) return { r, v: r.net, cls: 'hold', label: t('bal.handsOut', { m: money(r.net) }) };
    if (r.net > 0) return { r, v: r.net, cls: 'get', label: t('bal.isOwed', { m: money(r.net) }) };
    if (r.net < 0) return { r, v: r.net, cls: 'owe', label: t('bal.owes', { m: money(r.net) }) };
    return { r, v: 0, cls: '', label: t('bal.square') };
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
          <button class="x ${st.confirm === p.id ? 'sure' : ''}" data-act="pay-del" data-id="${p.id}" ${disabled} aria-label="${t('pay.undo')}">${st.confirm === p.id ? t('pay.undoQ') : '×'}</button>
        </li>`,
        )
        .join('')
    : `<li class="empty">${t('pay.none')}</li>`;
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
  if (act === 'view') return openViewer(b.dataset.id, Number(b.dataset.i) || 0);
  if (act === 'ses-edit') return openEdit(b.dataset.id);
  if (act === 'vnav') return viewerStep(Number(b.dataset.d));
  if (act === 'shot-del') {
    const [gone] = st.shots.splice(Number(b.dataset.i), 1);
    if (gone) URL.revokeObjectURL(gone.url);
    logMsg('');
    return renderShots();
  }
  if (act === 'close') return b.closest('dialog').close();
  if (act === 'account') {
    renderAccount();
    return $('#account').showModal();
  }
  if (act === 'focus') {
    const tl = K.tally(st.s2, K.localDate());
    st.focus = Math.max(0, Math.min(st.s2.weeks - 1, (st.focus ?? tl.current ?? 0) + Number(b.dataset.d)));
    if (st.focus === tl.current) st.focus = null;
    return render();
  }
  if (act === 'lang') {
    setLang(getLang() === 'es' ? 'en' : 'es');
    renderShots();
    syncAllDist();
    return render();
  }
  if (act === 'copy') {
    try {
      await navigator.clipboard.writeText(b.dataset.text);
      b.textContent = t('adm.copied');
    } catch {
      b.textContent = t('adm.copyFail');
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
      if (fine === null || paidIn === null) return setStatus(t('status.checkAmounts'), 'bad');
      edits[tr.dataset.id] = { fine, paidIn };
    }
    st.editingPot = false;
    return save((d) => d.people.forEach((p) => edits[p.id] && Object.assign(p, edits[p.id])));
  }
  if (act === 'exp-del') {
    if (!askConfirm(b.dataset.id)) return;
    return save((d) => (d.expenses = d.expenses.filter((e) => e.id !== b.dataset.id)), t('status.deleted'));
  }
  if (act === 'done-toggle') {
    if (!askConfirm('done')) return;
    const done = !st.data.done;
    return save((d) => (d.done = done), done ? t('status.finalReady') : t('status.shopReopened'));
  }
  if (act === 'pay-del') {
    if (!askConfirm(b.dataset.id)) return;
    return save((d) => (d.payments = d.payments.filter((p) => p.id !== b.dataset.id)), t('status.undone'));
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
    }, t('status.paymentRecorded'));
  }
  if (act === 'inj-del') {
    const { id, week } = st.sheet || {};
    if (!canInjure(id, week) || !askConfirm(`inj:${id}:${week}`)) return;
    return saveS2((d) => (d.exempt = (d.exempt || []).filter((e) => !(e.by === id && e.week === week))), t('status.injRemoved'));
  }
  if (act === 'chk-ok') {
    const id = b.dataset.id;
    if (!isAdmin()) return;
    return saveS2((d) => {
      const s = d.sessions.find((y) => y.id === id);
      if (s) s.shotsOk = st.user.id;
    }, t('status.chkOk'));
  }
  if (act === 'ses-del') {
    const id = b.dataset.id;
    const x = st.s2?.sessions.find((s) => s.id === id);
    if (!x || !canDelete(x)) return;
    if (!askConfirm(id)) return;
    return saveS2((d) => (d.sessions = d.sessions.filter((s) => s.id !== id || !canDelete(s))), t('status.deleted'));
  }
  if (act === 'reset') {
    const id = b.dataset.id;
    if (!askConfirm(`reset:${id}`)) return;
    const p = st.s2.people.find((x) => x.id === id);
    const pw = S.newPassword();
    if (await persist(() => setPassword(p, pw), t('status.newPwFor', { name: p.name }))) st.newPw[id] = pw;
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
  if (!by || !what || amount === null) return setStatus(!by ? t('status.pickWhoPaid') : !what ? t('status.sayWhat') : t('status.checkAmount'), 'bad');
  f.what.value = '';
  f.amount.value = '';
  save((d) => d.expenses.push({ id: S.uid(), by, what, amount, at: new Date().toISOString() }), t('status.added'));
});

$('#pay-form').addEventListener('submit', (ev) => {
  ev.preventDefault();
  const f = ev.target;
  const amount = parseEuros(f.amount.value);
  if (f.from.value === f.to.value || amount === null) return setStatus(t('status.checkPayment'), 'bad');
  const p = { id: S.uid(), from: f.from.value, to: f.to.value, amount, at: new Date().toISOString() };
  f.amount.value = '';
  save((d) => d.payments.push(p), t('status.paymentRecorded'));
});

$('#setup').addEventListener('submit', async (ev) => {
  ev.preventDefault();
  const tok = ev.target.token.value.trim();
  const msg = $('#setup-msg');
  msg.textContent = t('setup.checking');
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
    setStatus(t('status.editingOn'), 'ok');
    render();
  } catch (e) {
    msg.textContent =
      e.status === 403 || e.status === 404
        ? t('setup.noWrite')
        : e.status === 401
          ? t('setup.rejected')
          : e.message;
  }
});

applyStatic();
renderShots();
syncAllDist();
tryRemembered().then((ok) => {
  if (!ok) {
    $('#gate').hidden = false;
    $('#user').focus();
  }
});
