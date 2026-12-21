// Pure season logic: weeks, tallies and fines. No browser APIs, so it is
// testable in Node. Dates are 'YYYY-MM-DD' strings in the players' local time;
// weeks run Monday to Sunday, counted from season.start.
//
// A season: { start, weeks, target, fine (cents), people: [{id, name}],
//             sessions: [{ by, sport, date, km?, min? } | { by, sport, week }],
//             exempt?: [{ by, week, note, at, setBy }] (injured weeks) }
// Logged sessions also carry `shots` (when each photo was taken), see photoCheck.
// A closed week with fewer than `target` sessions costs `fine`. Running,
// cycling and swimming sessions can also carry a distance (km) and a time (min).

export const SPORTS = [
  { code: 1, name: 'Running', icon: '🏃' },
  { code: 2, name: 'Cycling', icon: '🚴' },
  { code: 3, name: 'Swimming', icon: '🏊' },
  { code: 4, name: 'Gym', icon: '🏋️' },
  { code: 5, name: 'Football', icon: '⚽' },
  { code: 6, name: 'Tennis/padel', icon: '🎾' },
  { code: 7, name: 'Golf', icon: '⛳' }, // Season 1 only; no longer in the picker
  { code: 8, name: 'Mobility/yoga', icon: '🧘' },
  { code: 9, name: 'Other sport', icon: '🏅' },
  { code: 10, name: 'Climbing', icon: '🧗' }, // Season 2 onwards
  { code: 11, name: 'Skiing', icon: '⛷️' }, // from Season 2 week 3
];
export const sport = (code) => SPORTS.find((s) => s.code === Number(code)) || SPORTS.find((s) => s.code === 9);

// Sports that log a distance and a time, with the unit people type it in.
// Everything is stored in km; swimming is typed (and shown) in metres.
export const DISTANCE = { 1: { unit: 'km', max: 150 }, 2: { unit: 'km', max: 500 }, 3: { unit: 'm', max: 30 } };
export const distanceOf = (code) => DISTANCE[sport(code).code] || null;

// "7", "7,5", "7.5 km" → km. In a metres field, "1500", "1.500" or "1500 m" are
// metres, but "1,5" is km (nobody swims a metre and a half). '' → null, junk → NaN.
export function parseDistance(str, code) {
  const d = distanceOf(code);
  const s = String(str ?? '').trim().toLowerCase().replace(/\s+/g, '');
  if (!s) return null;
  const m = s.match(/^(\d+(?:[.,]\d+)*)(kms?|k|m|mts?|metros)?$/);
  if (!d || !m) return NaN;
  const [, n, suffix] = m;
  const unit = suffix ? (suffix[0] === 'k' ? 'km' : 'm') : d.unit;
  let km;
  if (unit === 'm' && /^\d+[.,]\d{1,2}$/.test(n)) km = Number(n.replace(',', '.'));
  else if (unit === 'm' && /^\d{1,3}([.,]\d{3})*$/.test(n)) km = Number(n.replace(/[.,]/g, '')) / 1000;
  else if (/^\d+([.,]\d+)?$/.test(n)) km = Number(n.replace(',', '.')) / (unit === 'm' ? 1000 : 1);
  else return NaN;
  km = Math.round(km * 1000) / 1000;
  return km > 0 && km <= d.max ? km : NaN;
}

// Hours and minutes fields → minutes. Both empty → null, junk or over a day → NaN.
export function parseTime(h, m) {
  const hs = String(h ?? '').trim();
  const ms = String(m ?? '').trim();
  if (!hs && !ms) return null;
  if ((hs && !/^\d{1,2}$/.test(hs)) || (ms && !/^\d{1,4}$/.test(ms))) return NaN;
  const min = Number(hs || 0) * 60 + Number(ms || 0);
  return min > 0 && min <= 24 * 60 ? min : NaN;
}

const DAY = 86_400_000;
const pad = (n) => String(n).padStart(2, '0');
export const dayNum = (date) => {
  const [y, m, d] = date.split('-').map(Number);
  return Date.UTC(y, m - 1, d) / DAY;
};
export const dayStr = (n) => new Date(n * DAY).toISOString().slice(0, 10);
export const addDays = (date, n) => dayStr(dayNum(date) + n);
export const localDate = (d = new Date()) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
export const weekOf = (season, date) => Math.floor((dayNum(date) - dayNum(season.start)) / 7);
export const seasonEnd = (season) => addDays(season.start, 7 * season.weeks - 1);

// The spreadsheet's rule: every digit in a week's cell is one session ("4 4 1 9" = 4).
export const codesIn = (cell) => (String(cell ?? '').match(/[0-9]/g) || []).map(Number);

export function tally(season, today) {
  const n = season.weeks;
  const s0 = dayNum(season.start);
  const now = Math.floor((dayNum(today) - s0) / 7);
  const weeks = Array.from({ length: n }, (_, i) => ({
    i,
    start: dayStr(s0 + 7 * i),
    end: dayStr(s0 + 7 * i + 6),
    status: i < now ? 'past' : i === now ? 'current' : 'future',
  }));

  // Injured weeks: { by, week, note, at, setBy }. Such a week never costs a fine.
  const injured = {};
  for (const e of season.exempt || []) if (e.week >= 0 && e.week < n) (injured[e.by] ??= {})[e.week] = e;

  const byPerson = Object.fromEntries(season.people.map((p) => [p.id, weeks.map(() => [])]));
  for (const s of season.sessions || []) {
    const w = s.week ?? weekOf(season, s.date);
    if (byPerson[s.by] && w >= 0 && w < n) byPerson[s.by][w].push(s);
  }

  const rows = season.people.map((p) => {
    const sessions = byPerson[p.id];
    for (const list of sessions) list.sort((a, b) => (a.date || '').localeCompare(b.date || '') || (a.at || '').localeCompare(b.at || ''));
    const counts = sessions.map((list) => list.length);
    const inj = injured[p.id] || {};
    const missedWeeks = weeks.filter((w) => w.status === 'past' && counts[w.i] < season.target && !inj[w.i]).map((w) => w.i);
    return {
      id: p.id,
      name: p.name,
      sessions,
      counts,
      total: counts.reduce((a, b) => a + b, 0),
      injured: inj, // week index -> the injury entry
      injuredWeeks: Object.keys(inj).map(Number).sort((a, b) => a - b),
      missedWeeks,
      missed: missedWeeks.length,
      fine: missedWeeks.length * season.fine,
    };
  });

  const current = now >= 0 && now < n ? now : null;
  return {
    weeks,
    current,
    started: now >= 0,
    over: now >= n,
    rows,
    pot: rows.reduce((s, r) => s + r.fine, 0),
    missed: rows.reduce((s, r) => s + r.missed, 0),
    doneThisWeek: current === null ? 0 : rows.filter((r) => r.counts[current] >= season.target).length,
    // injured this week and not at 4 anyway: they don't need to make it
    injuredThisWeek: current === null ? 0 : rows.filter((r) => r.injured[current] && r.counts[current] < season.target).length,
  };
}

// Season totals: everyone ranked by sessions (ties share a place), what each
// did by sport, the sports overall, and distance and time per distance sport.
// For pace, only sessions with both a distance and a time count (`paceKm`, `paceMin`).
export function stats(season) {
  const people = season.people.map((p) => ({ id: p.id, name: p.name, total: 0, bySport: {}, dist: {} }));
  const of = Object.fromEntries(people.map((p) => [p.id, p]));
  const sports = {};
  for (const s of season.sessions || []) {
    const p = of[s.by];
    const w = s.week ?? weekOf(season, s.date);
    if (!p || w < 0 || w >= season.weeks) continue;
    const code = sport(s.sport).code;
    p.total++;
    p.bySport[code] = (p.bySport[code] || 0) + 1;
    (sports[code] ??= { code, n: 0, by: {} }).n++;
    sports[code].by[p.id] = (sports[code].by[p.id] || 0) + 1;
    if (!distanceOf(code)) continue;
    const d = (p.dist[code] ??= { n: 0, km: 0, min: 0, paceKm: 0, paceMin: 0 });
    const km = Number(s.km) > 0 ? Number(s.km) : 0;
    const min = Number(s.min) > 0 ? Number(s.min) : 0;
    d.n++;
    d.km += km;
    d.min += min;
    if (km && min) {
      d.paceKm += km;
      d.paceMin += min;
    }
  }
  const ranked = [...people].sort((a, b) => b.total - a.total || a.name.localeCompare(b.name));
  ranked.forEach((p, i) => (p.rank = i && p.total === ranked[i - 1].total ? ranked[i - 1].rank : i + 1));
  const bySport = Object.values(sports)
    .map((x) => {
      const top = Math.max(...Object.values(x.by));
      return { code: x.code, n: x.n, top, leaders: people.filter((p) => x.by[p.id] === top).map((p) => p.id) };
    })
    .sort((a, b) => b.n - a.n || a.code - b.code);
  const distance = Object.keys(DISTANCE)
    .map(Number)
    .filter((code) => sports[code])
    .map((code) => {
      const rows = people
        .filter((p) => p.dist[code])
        .map((p) => ({ id: p.id, name: p.name, ...p.dist[code] }))
        .sort((a, b) => b.km - a.km || b.n - a.n || a.name.localeCompare(b.name));
      const sum = (k) => rows.reduce((a, r) => a + r[k], 0);
      return { code, rows, n: sum('n'), km: sum('km'), min: sum('min'), paceKm: sum('paceKm'), paceMin: sum('paceMin') };
    });
  return { ranked, bySport, distance, total: people.reduce((a, p) => a + p.total, 0) };
}

// Photo dates, an admin-only check. Sessions logged since it exists carry
// `shots`: when each photo was taken, as the camera wrote it in local time
// ("2026-12-01T18:23:03+01:00"), or null for a photo without a date. A photo
// from another day than the session's is worth a look:
//   'before': an older photo, perhaps reused;
//   'after':  taken later, e.g. a screenshot made the next day, or a session
//             put on an earlier day to fill that week.
// A photo up to 04:00 the next morning still counts as the same day. Once the
// admin has looked, the session gets `shotsOk` (who looked) and drops off the list.
export const NIGHT_GRACE_H = 4;
export function photoCheck(x) {
  if (!Array.isArray(x.shots) || !x.date) return null;
  let flag = null;
  for (const [i, at] of x.shots.entries()) {
    if (typeof at !== 'string' || !/^\d{4}-\d\d-\d\dT\d\d/.test(at)) continue;
    const diff = dayNum(at.slice(0, 10)) - dayNum(x.date);
    if (diff === 0 || (diff === 1 && Number(at.slice(11, 13)) < NIGHT_GRACE_H)) continue;
    const kind = diff < 0 ? 'before' : 'after';
    if (!flag || (kind === 'before' && flag.kind === 'after')) flag = { kind, at, i, days: Math.abs(diff) };
  }
  return flag;
}
export const photoPending = (x) => !x.shotsOk && Boolean(photoCheck(x));

// Of the sessions logged since the check exists, how many brought a photo
// date at all: if phones strip it, the check sees nothing.
export function photoCoverage(sessions) {
  const checked = sessions.filter((x) => Array.isArray(x.shots));
  return { checked: checked.length, dated: checked.filter((x) => x.shots.some(Boolean)).length };
}

// Season 1 came from the spreadsheet: one cell of sport codes per person and week.
export function fromSheet(log) {
  const sessions = [];
  for (const p of log.people) {
    (log.cells[p.id] || []).forEach((cell, week) => {
      for (const code of codesIn(cell)) sessions.push({ by: p.id, sport: code, week });
    });
  }
  return { ...log, sessions };
}
