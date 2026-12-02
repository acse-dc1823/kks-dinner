// Pure season logic: weeks, tallies and fines. No browser APIs, so it is
// testable in Node. Dates are 'YYYY-MM-DD' strings in the players' local time;
// weeks run Monday to Sunday, counted from season.start.
//
// A season: { start, weeks, target, fine (cents), people: [{id, name}],
//             sessions: [{ by, sport, date } | { by, sport, week }] }
// A closed week with fewer than `target` sessions costs `fine`.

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
];
export const sport = (code) => SPORTS.find((s) => s.code === Number(code)) || SPORTS.find((s) => s.code === 9);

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

  const byPerson = Object.fromEntries(season.people.map((p) => [p.id, weeks.map(() => [])]));
  for (const s of season.sessions || []) {
    const w = s.week ?? weekOf(season, s.date);
    if (byPerson[s.by] && w >= 0 && w < n) byPerson[s.by][w].push(s);
  }

  const rows = season.people.map((p) => {
    const sessions = byPerson[p.id];
    for (const list of sessions) list.sort((a, b) => (a.date || '').localeCompare(b.date || '') || (a.at || '').localeCompare(b.at || ''));
    const counts = sessions.map((list) => list.length);
    const missedWeeks = weeks.filter((w) => w.status === 'past' && counts[w.i] < season.target).map((w) => w.i);
    return {
      id: p.id,
      name: p.name,
      sessions,
      counts,
      total: counts.reduce((a, b) => a + b, 0),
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
  };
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
