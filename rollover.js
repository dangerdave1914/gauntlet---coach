/**
 * Monthly programming rollover.
 *
 * Gauntlet programming runs on a 6-month rotation: January repeats July,
 * February repeats August, and so on. A week before a month ends, this builds
 * next month's tab in the Programming sheet from the month six back:
 *
 *  - formatting copied from the current month's tab (copyTab in Code.gs)
 *  - week blocks dated the way the TV reads them ("Monday 01/04 ..."). A week
 *    belongs to the month its Friday falls in, so 12/28–1/1 is January Week 1.
 *  - the source month's weeks fill the new weeks in order, cycling if the
 *    source has fewer weeks than the new month needs
 *  - every week starts as Draft, TV Link rows empty (new designs go there),
 *    coach notes carried over labelled with the month they came from
 *  - dates listed under "Closed dates" in the app Settings tab (e.g.
 *    "01/01, 07/04") get CLOSED instead of a workout
 *
 * It never touches a tab that already exists, so editing a built month is safe.
 */
const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July',
  'August', 'September', 'October', 'November', 'December'];
const DAYS = ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday'];
const FOCUS = ['Squat + Push Emphasis Full Body', 'Pull + Biceps', 'Conditioning + Core',
  'Lower Body Strength', 'Push + Chest/Triceps Full Body Finish'];
const ROWS = ['Section', 'Status', 'Workout Name', 'Warm-Up', 'Main Workout / Flow', 'TV Link',
  'Finisher', 'Coaching Cues', 'Equipment Needed', 'Coach Notes / Edits'];
const LEAD_DAYS = 7;

const mm = d => String(d.getUTCMonth() + 1).padStart(2, '0') + '/' + String(d.getUTCDate()).padStart(2, '0');
const utc = (y, m, d) => new Date(Date.UTC(y, m, d));
const addDays = (d, n) => new Date(d.getTime() + n * 864e5);

/** Mondays of the weeks whose Friday is in month m of year y. */
function weeksOf(y, m) {
  const out = [];
  let mon = utc(y, m, 1);
  mon = addDays(mon, -((mon.getUTCDay() + 6) % 7));          // Monday on/before the 1st
  for (; ; mon = addDays(mon, 7)) {
    const fri = addDays(mon, 4);
    if (fri.getUTCFullYear() * 12 + fri.getUTCMonth() > y * 12 + m) break;
    if (fri.getUTCMonth() === m) out.push(mon);
  }
  return out;
}

function monthTab(tabs, m) {
  return tabs.find(t => new RegExp('^\\s*' + MONTHS[m] + '\\b', 'i').test(t)) || null;
}

/** Splits a month tab into week blocks: { Section: [5], Status: [5], ... }. */
function parseWeeks(grid) {
  const weeks = []; let cur = null;
  for (const r of grid) {
    const a = String((r && r[0]) || '').trim();
    if (/^week\s*\d+/i.test(a)) { cur = {}; weeks.push(cur); continue; }
    if (cur && a) cur[a.replace(/\s+/g, ' ')] = [1, 2, 3, 4, 5].map(i => String(r[i] || ''));
  }
  return weeks.filter(w => w['Main Workout / Flow'] || w['Warm-Up'] || w['Workout Name']);
}

/**
 * What should exist right now. today is YYYY-MM-DD in the gym's time zone.
 */
function plan(today, tabs) {
  const [y, m, d] = today.split('-').map(Number);
  const last = new Date(Date.UTC(y, m, 0)).getUTCDate();       // days in this month
  const ty = m === 12 ? y + 1 : y, tm = m % 12;                // target year, 0-based month
  const srcM = (tm + 6) % 12;
  // Due a week before the new month's first week starts (which can be in
  // this month: January's Week 1 starts Monday 12/28, so it builds 12/21).
  const startAt = addDays(weeksOf(ty, tm)[0], -LEAD_DAYS);
  const due = utc(y, m - 1, d) >= startAt;
  const buildOn = `${MONTHS[startAt.getUTCMonth()]} ${startAt.getUTCDate()}`;
  return {
    due, buildOn, target: MONTHS[tm], targetYear: ty, targetMonth: tm,
    existing: monthTab(tabs, tm),
    source: monthTab(tabs, srcM), sourceMonth: MONTHS[srcM],
    template: monthTab(tabs, m - 1),
  };
}

function build({ p, srcGrid, closed }) {
  const series = (p.source.split(/\s+-\s+/)[1] || p.sourceMonth).trim();
  const name = `${p.target} - ${series}`;
  const weeks = parseWeeks(srcGrid);
  if (!weeks.length) throw new Error(`${p.source} has no week blocks to copy.`);
  const mondays = weeksOf(p.targetYear, p.targetMonth);
  const map = mondays.map((_, i) => i % weeks.length);
  const out = [
    [`${p.target.toUpperCase()} — ${series.toUpperCase()}`],
    [`Whole month series: ${series} | Rotation: repeats ${p.sourceMonth} (` +
      map.map((s, i) => `W${i + 1}=${p.sourceMonth.slice(0, 3)} wk${s + 1}`).join(', ') + ') | Weekly split stays consistent.'],
    [''],
  ];
  mondays.forEach((mon, w) => {
    const src = weeks[map[w]];
    const ds = DAYS.map((_, i) => addDays(mon, i));
    const shut = ds.map(d => closed.has(mm(d)));
    const get = k => src[k] || ['', '', '', '', ''];
    const focus = get('Section').map((s, i) => s.replace(/^\s*\w+day\s*(\d{1,2}\/\d{1,2})?\s*/i, '').replace(/\s+/g, ' ').trim() || FOCUS[i]);
    const row = (label, vals) => [label, ...vals.map((v, i) => shut[i] ? '' : v)];
    out.push(
      [`Week ${w + 1}`],
      ['Section', ...ds.map((d, i) => `${DAYS[i]} ${mm(d)} ${shut[i] ? 'CLOSED' : focus[i]}`)],
      ['Status', 'Draft', '', '', '', ''],
      row('Workout Name', get('Workout Name').map((n, i) => /partner/i.test(n) ? n : `${series} W${w + 1} ${DAYS[i]}`)),
      row('Warm-Up', get('Warm-Up')),
      row('Main Workout / Flow', get('Main Workout / Flow')),
      ['TV Link', '', '', '', '', ''],
      row('Finisher', get('Finisher')),
      row('Coaching Cues', get('Coaching Cues')),
      row('Equipment Needed', get('Equipment Needed')),
      row('Coach Notes / Edits', get('Coach Notes / Edits').map(n => n.trim() ? `${p.sourceMonth}: ${n.replace(/^\w+:\s(?=\w+:)/, '')}` : '')),
      [''],
    );
  });
  return { name, blocks: mondays.length, values: out.map(r => [...r, '', '', '', '', '', ''].slice(0, 6)) };
}

module.exports = function rollover(deps) {
  const { rpc, grid, updateRange, tabNames, sheet, today, closedDates, log } = deps;
  let last = { at: null, result: null };

  async function status() {
    const tabs = await tabNames(sheet);
    const p = plan(today(), tabs);
    return { ...p, last };
  }

  /** Builds next month if it's due (or force) and missing. Safe to call often. */
  async function run({ force = false } = {}) {
    const tabs = await rpc({ action: 'tabs', sheet }).then(d => d.tabs);
    const p = plan(today(), tabs);
    let result;
    if (p.existing) result = { ok: true, did: 'nothing', detail: `${p.existing} already exists.` };
    else if (!p.due && !force) result = { ok: true, did: 'nothing', detail: `${p.target} builds itself on ${p.buildOn}.` };
    else if (!p.source) result = { ok: false, did: 'nothing', detail: `No ${p.sourceMonth} tab to copy ${p.target} from.` };
    else if (!p.template) result = { ok: false, did: 'nothing', detail: `No current-month tab to copy the layout from.` };
    else {
      const srcGrid = await grid(sheet, p.source);
      const b = build({ p, srcGrid, closed: new Set(closedDates()) });
      await rpc({ action: 'copyTab', sheet, template: p.template, name: b.name, blocks: b.blocks });
      await updateRange(sheet, b.name, `A1:F${b.values.length}`, b.values);
      result = { ok: true, did: 'built', tab: b.name, weeks: b.blocks,
        detail: `Built ${b.name} from ${p.source}: ${b.blocks} dated weeks. TV links are empty until new designs are added.` };
      log(`rollover: ${result.detail}`);
    }
    last = { at: new Date().toISOString(), result };
    return result;
  }

  function start() {
    const tick = () => run().catch(e => console.error('rollover failed:', e.message));
    setTimeout(tick, 60 * 1000);
    setInterval(tick, 6 * 60 * 60 * 1000);   // four times a day; does nothing unless due
  }

  return { run, status, start, _test: { plan, build, weeksOf, parseWeeks } };
};
