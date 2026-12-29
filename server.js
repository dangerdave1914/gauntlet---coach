/**
 * Gauntlet Coach — server
 * DigitalOcean App Platform (Node 20+)
 *
 * Sheet access goes through the Apps Script bridge (Code.gs), not a service
 * account — the script runs as David, so it already sees both files.
 *
 * Env vars to set in App Platform → Settings → App-Level Environment Variables:
 *   APPS_SCRIPT_URL      the /exec URL from the Apps Script deployment
 *   APPS_SCRIPT_SECRET   must match SHARED_SECRET in the script properties (mark Encrypt)
 *   CONFIRMERS           who can confirm a week's programming rollout
 *   ANNOUNCERS           who can post announcements (defaults to CONFIRMERS)
 *   SCHEDULERS           who can build the schedule and assign coaches
 *   MT_API_KEY           Mariana Tek Admin API key, for the Members pane (mark Encrypt)
 *   MT_SUBDOMAIN         (optional) defaults to gauntletfitness
 *   MT_LOCATION          (optional) defaults to 48717
 *   MILESTONES           (optional) defaults to 25,50,100,200,300,400,500
 *   MILESTONE_WINDOW_DAYS (optional) how far ahead to look, default 14
 *   MILESTONE_LEAD       (optional) list anyone this close even if not booked that far, default 5
 *   MT_PRIVATE_MATCH     (optional) regex for private-lesson class names, default "private"
 *   PRIVATE_LOW          (optional) lessons left that triggers the renewal flag, default 2
 *   MT_CREDITS_PATH      (optional) where lesson-pack balances live, default /credits
 *   MT_SESSION_INCLUDE   (optional) e.g. employee_public_profiles, for instructor names
 *   MT_PACK_URL          (optional) Mariana Tek link where clients buy a private pack
 *   MT_CHECKIN_PATHS     (optional) check-in endpoint suffixes to try, default check_in,check-in
 *   MT_SHIFT_TYPES       (optional) pin categories to shift type ids, e.g. coaching:12,private:13,admin:14
 *   MT_EMPLOYEE_IDS      (optional) pin staff to Mariana Tek employee ids, e.g. david@x.com:123
 *   MT_TIMECLOCK_PATH    (optional) defaults to /time_clock_shifts
 *   QUO_API_KEY, QUO_FROM, QUO_WEBHOOK_SECRET, ANTHROPIC_API_KEY, TEXTERS
 *                        member texting with an approval queue — see texts.js
 *   CONTROL_SCRIPT_URL, CONTROL_SCRIPT_SECRET
 *                        curriculum control from Combos — see curriculum.js
 *   TV_URL               (optional) the lobby TV Worker. Defaults to
 *                        https://gauntlet-bingo.dangerdave1914.workers.dev
 *   ADMINS               who sees Settings → Advanced (health checks, portals,
 *                        recent errors). Defaults to OWNER_EMAIL + ANNOUNCERS
 *   DO_APP_URL, QUO_APP_URL (optional) exact links for the admin portals
 *
 * Monthly rollover (rollover.js): a week before a month's first week starts,
 * next month's programming tab is built from the month six back. Closed days
 * go in the app Settings tab under the key "Closed dates", e.g. 01/01, 07/04.
 *   PORT                 (App Platform sets this automatically)
 */

const express = require('express');
const path = require('path');
const mariana = require('./mariana');

/* The last server errors, kept in memory for the admin panel, so a problem
 * can be seen from the app without digging through DigitalOcean's logs. */
const recentErrors = [];
const _consoleError = console.error.bind(console);
console.error = (...args) => {
  try {
    const msg = args.map(a => (a && a.stack) ? a.stack.split('\n').slice(0, 2).join(' ') : typeof a === 'string' ? a : JSON.stringify(a)).join(' ');
    recentErrors.unshift({ at: new Date().toISOString(), msg: msg.slice(0, 400) });
    recentErrors.length = Math.min(recentErrors.length, 40);
  } catch {}
  _consoleError(...args);
};

const app = express();
// Member photos arrive as JPEG data URLs (resized on the phone to ~100 KB),
// above express's 100 KB default; every other route keeps the default.
const jsonSmall = express.json(), jsonPhoto = express.json({ limit: '3mb' });
// Quo's webhook signature is over the exact bytes it sent, so that one route
// keeps its body raw.
const rawWebhook = express.raw({ type: '*/*', limit: '1mb' });
app.use((req, res, next) => (req.path === '/api/quo/webhook' ? rawWebhook
  : req.path === '/api/members/photo' ? jsonPhoto : jsonSmall)(req, res, next));
app.use(express.static(path.join(__dirname, 'public')));

const SCRIPT_URL = process.env.APPS_SCRIPT_URL;
const SCRIPT_SECRET = process.env.APPS_SCRIPT_SECRET;
const TV_URL = (process.env.TV_URL || 'https://gauntlet-bingo.dangerdave1914.workers.dev').replace(/\/+$/, '');
const CURRICULUM = 'curriculum';
const PROGRAMMING = 'programming';
const emails = v => (v || '').split(',').map(s => s.trim().toLowerCase()).filter(Boolean);
const CONFIRMERS = emails(process.env.CONFIRMERS);
const ANNOUNCERS = emails(process.env.ANNOUNCERS).length
  ? emails(process.env.ANNOUNCERS) : CONFIRMERS;
const SCHEDULERS = emails(process.env.SCHEDULERS).length
  ? emails(process.env.SCHEDULERS) : CONFIRMERS;

const DAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June',
  'July', 'August', 'September', 'October', 'November', 'December'];

/* ---------------------------------------------------------------- bridge */

/**
 * Apps Script answers a POST with a 302, and the actual payload lives at the
 * redirect — which only accepts GET. fetch already downgrades POST to GET on a
 * 302 per spec, so plain redirect following is exactly right here. Re-sending
 * the POST to that redirect gets you an HTML page instead of your data.
 */
async function rpc(payload) {
  if (!SCRIPT_URL) throw new Error('APPS_SCRIPT_URL is not set');

  const res = await fetch(SCRIPT_URL, {
    method: 'POST',
    headers: { 'Content-Type': 'text/plain;charset=utf-8' }, // avoids an Apps Script CORS preflight
    body: JSON.stringify({ ...payload, secret: SCRIPT_SECRET }),
    redirect: 'follow',
  });

  const text = await res.text();
  let data;
  try {
    data = JSON.parse(text);
  } catch {
    // Show what actually came back — a sign-in page and a script error look
    // nothing alike, and guessing between them wastes an afternoon.
    const clue = /accounts\.google\.com|sign in|signin/i.test(text)
      ? 'Got a Google sign-in page: set "Who has access" to Anyone, then redeploy as a NEW version.'
      : `Got ${res.status}: ${text.slice(0, 140).replace(/\s+/g, ' ')}`;
    throw new Error('Bridge returned non-JSON. ' + clue);
  }
  if (data.error) {
    // The bridge answering but not knowing the verb means the live deployment
    // is older than the code — the single most common failure in this setup.
    if (data.error === 'unknown_action') {
      throw new Error('The Apps Script bridge is running an old version. In the editor: ' +
        'Deploy \u2192 Manage deployments \u2192 pencil \u2192 Version: New version \u2192 Deploy.');
    }
    throw new Error('Bridge: ' + data.error);
  }
  return data;
}

/** Tab lists barely change, and every loader used to ask for its own copy:
 *  a dozen extra bridge round trips per refresh. Shared for a minute, and one
 *  in-flight request serves everyone asking at the same time. */
const tabMemo = {};
function tabNames(sheet) {
  const m = tabMemo[sheet];
  if (m && (m.loading || Date.now() - m.at < 60 * 1000)) return m.loading || Promise.resolve(m.tabs);
  const loading = rpc({ action: 'tabs', sheet }).then(d => {
    tabMemo[sheet] = { tabs: d.tabs, at: Date.now() }; return d.tabs;
  }).catch(e => { delete tabMemo[sheet]; throw e; });
  tabMemo[sheet] = { ...(m || {}), loading };
  return loading;
}
const grid = (sheet, tab) => rpc({ action: 'grid', sheet, tab }).then(d => d.values || []);
const updateRange = (sheet, tab, range, values) => rpc({ action: 'update', sheet, tab, range, values });
// An append can create a tab, so the shared tab list is dropped.
const appendRow = (sheet, tab, row, notify) => { delete tabMemo[sheet]; return rpc({ action: 'append', sheet, tab, row, notify }); };
const deleteRow = (sheet, tab, rowIndex) => rpc({ action: 'delete', sheet, tab, rowIndex });

/* Member texting (Quo + drafting agent + approval queue). Mounted here so its
 * routes sit ahead of the /api 404 catch-all; the helpers it uses are hoisted
 * functions or are defined above. */
const texts = require('./texts')(app, {
  appendRow, updateRange, tabNames, emails, sheet: CURRICULUM,
  readTab: (...a) => readTab(...a),
  writeSetting: (...a) => writeSetting(...a),
  getSettings: () => cache.settings || {},
  refreshSettings: async () => { cache.settings = await loadSettings(); },
  classSchedule: (...a) => classScheduleText(...a),
  get ANNOUNCERS() { return ANNOUNCERS; },
});

/* ------------------------------------------------------- cache (no DB yet) */

const cache = { curriculum: null, programming: null, notation: null, settings: null, at: 0 };
const TTL_MS = 5 * 60 * 1000; // shortened from 15 — Kendall needs changes visible sooner.
/**
 * Coaches never wait on a refresh. Once anything is cached, requests get it
 * straight away and a stale cache reloads in the background; only the very
 * first load after a restart waits. One reload runs at a time.
 */
let warming = null;
function refresh() {
  if (!warming) warming = (async () => {
    const settings = await loadSettings();
    const [curr, prog, news, staff, sched, changes, notes, events, library] = await Promise.all([
      loadCurriculum(), loadProgramming(settings), loadAnnouncements(),
      loadStaff(), loadSchedule(), loadChanges(), loadNotes(), loadEvents(), loadSeriesLibrary(),
    ]);
    Object.assign(cache, { settings, news, staff, schedule: sched, changes, notes, events, library,
      curriculum: curr.towers, notation: curr.notation, weekTitle: curr.weekTitle,
      programming: prog, at: Date.now() });
  })().finally(() => { warming = null; });
  return warming;
}
async function warm(force = false) {
  if (force || !cache.at) return refresh();
  if (Date.now() - cache.at >= TTL_MS) refresh().catch(e => console.error('refresh failed', e.message));
}
setInterval(() => refresh().catch(e => console.error('refresh failed', e.message)), TTL_MS);
setTimeout(() => refresh().catch(e => console.error('first load failed', e.message)), 1000);

/* ------------------------------------------------------------------ staff */

/** Reads a tab, tolerating it not existing yet. */
async function readTab(sheet, tab) {
  try {
    const tabs = await tabNames(sheet);
    if (!tabs.includes(tab)) return [];
    return (await grid(sheet, tab)).slice(1);
  } catch (e) {
    console.error(`${tab}:`, e.message);
    return [];
  }
}

/** The registry every coach lands in at intake. Email is the identity key. */
async function loadStaff() {
  return (await readTab(CURRICULUM, 'Staff'))
    .map((r, i) => ({
      row: i + 2, name: cell(r, 0), email: cell(r, 1).toLowerCase(),
      phone: cell(r, 2), joined: cell(r, 3),
    }))
    .filter(s => s.email);
}

/**
 * The gym's standing week, built in. The app shows the real schedule from the
 * first load; a `Schedule` tab in Master Control overrides this once one
 * exists, so nothing has to be set up before anyone can use it.
 */
const DEFAULT_SCHEDULE = [
  { day: 'Monday', time: '5:15 AM', klass: 'The Gauntlet 45', coach: 'David Clark', assisting: '' },
  { day: 'Monday', time: '6:00 AM', klass: 'The Gauntlet 45', coach: 'David Clark', assisting: '' },
  { day: 'Monday', time: '7:00 AM', klass: 'Express 35', coach: 'David Clark', assisting: '' },
  { day: 'Monday', time: '9:00 AM', klass: 'The Gauntlet 45', coach: 'David Clark', assisting: '' },
  { day: 'Monday', time: '4:30 PM', klass: 'The Gauntlet 45', coach: 'Kendal Harris', assisting: '' },
  { day: 'Monday', time: '5:30 PM', klass: 'The Gauntlet 45', coach: 'Kendal Harris', assisting: '' },
  { day: 'Tuesday', time: '5:15 AM', klass: 'The Gauntlet 45', coach: 'Paul Shunnarah', assisting: '' },
  { day: 'Tuesday', time: '6:00 AM', klass: 'Strength 45', coach: 'Paul Shunnarah', assisting: '' },
  { day: 'Tuesday', time: '12:00 PM', klass: 'Express 35', coach: 'David Clark', assisting: '' },
  { day: 'Tuesday', time: '4:30 PM', klass: 'The Gauntlet 45', coach: 'Kendall Lindsey', assisting: '' },
  { day: 'Tuesday', time: '5:30 PM', klass: 'Strength 45', coach: 'Kendall Lindsey', assisting: '' },
  { day: 'Wednesday', time: '5:15 AM', klass: 'The Gauntlet 45', coach: 'Paul Shunnarah', assisting: '' },
  { day: 'Wednesday', time: '6:00 AM', klass: 'The Gauntlet 45', coach: 'Paul Shunnarah', assisting: '' },
  { day: 'Wednesday', time: '7:00 AM', klass: 'Express 35', coach: 'Paul Shunnarah', assisting: '' },
  { day: 'Wednesday', time: '9:00 AM', klass: 'The Gauntlet 45', coach: 'David Clark', assisting: '' },
  { day: 'Wednesday', time: '4:30 PM', klass: 'The Gauntlet 45', coach: 'David Clark', assisting: '' },
  { day: 'Wednesday', time: '5:30 PM', klass: 'The Gauntlet 45', coach: 'David Clark', assisting: '' },
  { day: 'Thursday', time: '6:00 AM', klass: 'Strength 45', coach: 'Kendal Harris', assisting: '' },
  { day: 'Thursday', time: '12:00 PM', klass: 'Express 35', coach: 'David Clark', assisting: '' },
  { day: 'Thursday', time: '4:30 PM', klass: 'The Gauntlet 45', coach: 'Kendall Waldrop', assisting: '' },
  { day: 'Thursday', time: '5:30 PM', klass: 'The Gauntlet 45', coach: 'Kendall Waldrop', assisting: '' },
  { day: 'Friday', time: '6:00 AM', klass: 'The Gauntlet 45', coach: 'Kendal Harris', assisting: '' },
  { day: 'Friday', time: '7:00 AM', klass: 'Express 35', coach: 'Kendal Harris', assisting: '' },
  { day: 'Friday', time: '9:00 AM', klass: 'The Gauntlet 45', coach: 'David Clark', assisting: '' },
  { day: 'Friday', time: '12:00 PM', klass: 'Express 35', coach: 'David Clark', assisting: '' },
  { day: 'Saturday', time: '9:00 AM', klass: 'Red Bull Slay & Soda', coach: 'April Mack', assisting: '' }
];

/**
 * The standing weekly grid. Class is optional — the paper schedule identifies
 * slots by time and coach alone, so requiring a class name would mean typing
 * "Muay Thai" into forty rows that never say it.
 */
async function loadSchedule() {
  const rows = (await readTab(CURRICULUM, 'Schedule'))
    .map((r, i) => ({
      row: i + 2, day: cell(r, 0), time: cell(r, 1),
      klass: cell(r, 2), coach: cell(r, 3), assisting: cell(r, 4),
    }))
    .filter(s => s.day && s.time);

  // No tab yet: fall back to the built-in week. row === null marks these as
  // not editable, since there's no sheet row behind them to write to.
  return rows.length ? rows : DEFAULT_SCHEDULE.map(s => ({ ...s, row: null, builtin: true }));
}


/**
 * One-offs that aren't a standing shift: an off-site event with several
 * coaches, an admin meeting, or a cancelled class. Kind is Event, Meeting or
 * Closed — a closure hides the standing slot for that date only.
 */
async function loadEvents() {
  return (await readTab(CURRICULUM, 'Events'))
    .map((r, i) => ({
      row: i + 2, date: cell(r, 0), time: cell(r, 1), title: cell(r, 2),
      who: cell(r, 3), location: cell(r, 4), kind: cell(r, 5) || 'Event',
    }))
    .filter(e => e.date && e.title);
}

/** Dated exceptions. A swap writes here, never into the standing grid. */
async function loadChanges() {
  return (await readTab(CURRICULUM, 'Shift Changes'))
    .map((r, i) => ({
      row: i + 2, date: cell(r, 0), time: cell(r, 1), klass: cell(r, 2),
      from: cell(r, 3), to: cell(r, 4), type: cell(r, 5),
      status: cell(r, 6), note: cell(r, 7),
      // Added rows carry their own slot; they aren't overrides of anything.
    }))
    .filter(c => c.date && c.time);
}

/** "5:15am" / "12:00pm" / "4:30 PM" -> minutes past midnight, for sorting. */
function mins(t) {
  const m = String(t || '').match(/(\d{1,2})(?::(\d{2}))?\s*([ap])/i);
  if (!m) return 9999;
  let h = Number(m[1]) % 12;
  if (/p/i.test(m[3])) h += 12;
  return h * 60 + Number(m[2] || 0);
}

/**
 * The standing grid for that weekday with dated exceptions layered on top:
 * cancellations greyed out, one-off classes inserted, covers reassigned.
 * Sorted by clock time, since the sheet rows aren't in time order.
 */
function scheduleFor(dateStr) {
  const day = DAYS[new Date(dateStr + 'T12:00:00').getDay()];
  const changes = (cache.changes || []).filter(c => c.date === dateStr);
  const closures = (cache.events || []).filter(e => e.date === dateStr && /^closed$/i.test(e.kind));
  const match = (c, s) => c.time === s.time && (c.klass || '') === (s.klass || '');

  const standing = (cache.schedule || []).filter(s => s.day === day).map(s => {
    const cancelled = changes.find(c => match(c, s) && /^cancel/i.test(c.type));
    const filled = changes.find(c => match(c, s) && /^(accepted|filled)$/i.test(c.status));
    const pending = changes.find(c => match(c, s) && /^(open|pending)$/i.test(c.status));
    const closed = closures.find(c => !c.time || c.time === s.time);
    return {
      ...s,
      coach: filled ? filled.to : s.coach,
      covered: !!filled,
      closed: closed ? closed.title : null,
      cancelled: !!cancelled,
      cancelRow: cancelled ? cancelled.row : null,
      cancelNote: cancelled ? (cancelled.note || 'No class') : '',
      request: pending ? { row: pending.row, type: pending.type, from: pending.from, to: pending.to, note: pending.note } : null,
    };
  });

  // A pop-up class exists only on its date, so it lives in the change log
  // rather than the standing grid.
  const oneOffs = changes.filter(c => /^added$/i.test(c.type)).map(c => ({
    row: null, changeRow: c.row, day, time: c.time, klass: c.klass,
    coach: c.to || c.from, assisting: '', oneOff: true,
    covered: false, cancelled: false, cancelNote: '', closed: null, request: null,
  }));

  return [...standing, ...oneOffs].sort((a, b) => mins(a.time) - mins(b.time));
}

/* ------------------------------------------------- live schedule (Mariana Tek) */

/**
 * When Mariana Tek is connected, its class schedule IS the schedule: who's
 * teaching after a swap, pop-ups like Spicy Sunday, cancellations. The sheet
 * still supplies what Mariana Tek doesn't know about: open cover requests,
 * trades coaches agreed in the app (flagged until the desk makes them in
 * Mariana Tek), closures and staff meetings. If Mariana Tek can't be reached,
 * the sheet's grid is shown instead, labelled as such.
 */
async function liveDays(min, max, { fresh = false } = {}) {
  const out = {};
  let source = 'sheet', syncedAt = null, error = null;
  if (mariana.enabled()) {
    try {
      const r = await mariana.scheduleRange(min, max, { fresh });
      source = 'mariana'; syncedAt = r.syncedAt;
      for (const [date, list] of Object.entries(r.days)) out[date] = list.map(x => mtSlot(date, x));
    } catch (e) { error = e.message; console.error('live schedule:', e.message); }
  }
  for (let d = min; d <= max; d = addDays(d, 1)) if (!out[d]) out[d] = scheduleFor(d).map(x => ({ ...x, source: 'sheet' }));
  return { days: out, source, syncedAt, error };
}
const addDays = (iso, n) => { const d = new Date(iso + 'T12:00:00Z'); d.setUTCDate(d.getUTCDate() + n); return d.toISOString().slice(0, 10); };

function mtSlot(date, x) {
  const day = DAYS[new Date(date + 'T12:00:00').getDay()];
  const at = c => mins(c.time) === x.mins;
  const changes = (cache.changes || []).filter(c => c.date === date && at(c));
  const pick = list => list.find(c => c.klass && c.klass === x.name) || list.find(c => !c.klass) || list[0] || null;
  const pending = pick(changes.filter(c => /^(open|pending)$/i.test(c.status)));
  const agreed = pick(changes.filter(c => /^(accepted|filled)$/i.test(c.status) && c.to));
  const closed = (cache.events || []).find(e => e.date === date && /^closed$/i.test(e.kind) && (!e.time || mins(e.time) === x.mins));
  const standing = (cache.schedule || []).some(r => r.day === day && mins(r.time) === x.mins);
  const coach = x.instructors.join(', ');
  return {
    row: null, source: 'mariana', sid: x.sid, day, time: x.time, endTime: x.endTime, mins: x.mins, endMins: x.endMins,
    klass: x.name, coach, coaches: x.instructors, assisting: '',
    covered: false, cancelled: x.cancelled, cancelNote: x.cancelled ? 'Cancelled in Mariana Tek' : '',
    closed: closed ? closed.title : null, popUp: !standing,
    request: pending ? { row: pending.row, type: pending.type, from: pending.from, to: pending.to, note: pending.note } : null,
    // Agreed in the app but Mariana Tek still shows someone else: the desk
    // hasn't made the swap yet, so payroll and the member app don't know.
    agreed: agreed && !x.instructors.some(n => sameCoach(n, agreed.to)) ? { from: agreed.from, to: agreed.to } : null,
  };
}

/** The next `n` days of classes as plain text for the texting agent: the same
 *  live schedule the Schedule tab shows (Mariana Tek, plus closures from the
 *  sheet). Coach names are left in, since members ask who's teaching. */
async function classScheduleText(n = 8) {
  // A failed sheet refresh shouldn't cost the agent Mariana Tek's schedule.
  try { await warm(); } catch (e) { console.error('agent schedule warm:', e.message); }
  const start = gymToday(), end = addDays(start, n - 1);
  const live = await liveDays(start, end);
  const lines = [];
  for (let d = start; d <= end; d = addDays(d, 1)) {
    const label = new Date(d + 'T12:00:00Z').toLocaleDateString('en-US', { weekday: 'short', month: 'short', day: 'numeric', timeZone: 'UTC' });
    const dayClosed = (cache.events || []).find(e => e.date === d && /^closed$/i.test(e.kind) && !e.time);
    if (dayClosed) { lines.push(`${label}: CLOSED (${dayClosed.title || 'gym closed'})`); continue; }
    const slots = (live.days[d] || []).map(x => {
      const off = x.cancelled || x.closed;
      const name = x.klass || 'Class';
      return `${x.time}${x.endTime ? '-' + x.endTime : ''} ${name}${x.coach ? ' (' + x.coach + ')' : ''}${off ? ' [CANCELLED]' : ''}`;
    });
    lines.push(`${label}: ${slots.length ? slots.join('; ') : 'no classes scheduled'}`);
  }
  // An empty week means the read failed, not that the gym is shut: better no
  // schedule (agent flags a human) than one that says "no classes".
  if (!Object.values(live.days).some(l => l && l.length)) return '';
  const src = live.source === 'mariana' ? 'Mariana Tek (live)' : 'the standing schedule sheet (Mariana Tek unreachable)';
  return `Today is ${new Date(start + 'T12:00:00Z').toLocaleDateString('en-US', { weekday: 'long', month: 'long', day: 'numeric', year: 'numeric', timeZone: 'UTC' })}. ` +
    `Class schedule for the next ${n} days, from ${src}:\n${lines.join('\n')}`;
}

/** Marks the slots that are this coach's, by name (Staff tab vs Mariana Tek). */
function markMine(slots, me) {
  if (!me) return slots;
  return slots.map(x => ({ ...x, mine: (x.coaches || [x.coach]).concat(String(x.assisting || '').split(/\s*,\s*/))
    .some(n => n && sameCoach(n, me.name)) }));
}

/* ------------------------------------------------------------ announcements */

/**
 * Reads the Announcements tab, newest first, dropping anything past its
 * expiry. Missing tab is not an error — it just means nobody's posted yet.
 */
async function loadAnnouncements() {
  try {
    const tabs = await tabNames(CURRICULUM);
    if (!tabs.includes('Announcements')) return [];
    const rows = await grid(CURRICULUM, 'Announcements');
    const today = new Date(); today.setHours(0, 0, 0, 0);

    return rows.slice(1).map(r => ({
      posted: cell(r, 0), by: cell(r, 1),
      title: cell(r, 2), message: cell(r, 3), expires: cell(r, 4),
    })).filter(a => {
      if (!a.title && !a.message) return false;
      if (!a.expires) return true;
      const d = new Date(a.expires);
      return isNaN(d) || d >= today;
    }).reverse();
  } catch (e) {
    console.error('announcements:', e.message);
    return [];
  }
}

/* ------------------------------------------------------------ coach notes */

/**
 * Coach notes and repair flags, from the Requests tab the Coach note button
 * already writes to. Swap bookkeeping rows ("Swap filled") live in the same
 * tab but aren't notes, so they stay out. Newest first.
 */
const NOTE_TYPES = /^(coach note|repair)$/i;
async function loadNotes() {
  return (await readTab(CURRICULUM, 'Requests'))
    .map((r, i) => ({
      row: i + 2, when: cell(r, 0), type: cell(r, 1), from: cell(r, 2),
      details: cell(r, 3), status: cell(r, 4) || 'Open',
    }))
    .filter(n => n.details && NOTE_TYPES.test(n.type))
    .reverse()
    .slice(0, 60);
}

/* --------------------------------------------------- curriculum (combos) */

const cell = (row, i) => (row && row[i] != null ? String(row[i]).trim() : '');

async function loadCurriculum() {
  const tabs = await tabNames(CURRICULUM);
  const scheduleTab = tabs.find(t => /master\s*schedule/i.test(t)) || tabs[0];
  const keyTab = tabs.find(t => /notation/i.test(t));

  const rows = await grid(CURRICULUM, scheduleTab);

  // Title banner, e.g. "WEEK 7: DOUBLE-PUMP PRESSURE" — shown so a coach can
  // see at a glance whether they're looking at current work.
  let weekTitle = '';
  for (const r of rows.slice(0, 4)) {
    // v2 heads the tab "ROTATION 1: DUCKS (NOV 16 – NOV 29, 2026)"; older weeks say "WEEK 7: ...".
    const t = r.find(v => v && /rotation\s*\d|week/i.test(String(v)));
    if (t) { weekTitle = String(t).trim(); break; }
  }

  const headerIdx = rows.findIndex(r =>
    cell(r, 0).toLowerCase() === 'tower' && r.some(v => /^monday$/i.test(String(v || '').trim())));
  if (headerIdx < 0) throw new Error('Master Schedule: no Tower/Monday header row found');
  const header = rows[headerIdx].map(v => String(v || '').trim());

  // Tower names are merged across the tier rows, so only the first row of each
  // group carries a value. Carry it forward or two towers in three go unlabeled.
  const towers = {};
  let current = null;
  for (const row of rows.slice(headerIdx + 1)) {
    const name = cell(row, 0);
    if (name) current = name;
    const tier = cell(row, 1).toUpperCase();
    // WHITE is handled elsewhere, never parsed here. Except on Tower 2, where it
    // isn't a level: the WHITE row is the 2A side's workout and BLUE is 2B's.
    const two = /^tower\s*2$/i.test(current || '');
    if (!current || !(/^(BLUE|BLACK)$/.test(tier) || (two && tier === 'WHITE'))) continue;
    towers[current] = towers[current] || { tower: current, BLUE: {}, BLACK: {}, ...(two && { WHITE: {} }) };
    for (let d = 0; d <= 6; d++) {   // Sunday included whenever the sheet has a Sunday column
      const col = header.findIndex(h => h.toLowerCase() === DAYS[d].toLowerCase());
      if (col < 0) continue;
      towers[current][tier][DAYS[d]] = cell(row, col).replace(/\\n/g, '\n');
    }
  }

  const notation = keyTab ? parseNotation(await grid(CURRICULUM, keyTab)) : {};
  return { towers: Object.values(towers), notation, weekTitle };
}

function parseNotation(rows) {
  const map = {};
  for (const row of rows) {
    // Key is laid out as repeating CODE | MEANING pairs across the row.
    for (let i = 0; i + 1 < row.length; i += 2) {
      const code = cell(row, i), meaning = cell(row, i + 1);
      if (!code || !meaning || /^code$/i.test(code)) continue;
      map[normalizeToken(code)] = meaning;
    }
  }
  return map;
}

/**
 * The schedule and the key don't spell tokens the same way: the key defines
 * L/BLOCK, the schedule writes BLOCK L; the key has L/UP ELBOW, the schedule
 * writes L/UP-ELBOW. Normalizing both sides beats hand-expanding the key.
 */
function normalizeToken(raw) {
  let t = String(raw).toUpperCase().trim();
  t = t.replace(/[-_]+/g, ' ').replace(/\s*\/\s*/g, '/').replace(/\s+/g, ' ');
  t = t.replace(/\bELBOW\b/g, '').trim();          // L/SLASH ELBOW -> L/SLASH
  t = t.replace(/^(LOW|HIGH|BODY|STEP)\s+/, '');    // modifiers aren't separate moves
  const m = t.match(/^BLOCK\s+([LR])$/);            // BLOCK L -> L/BLOCK
  if (m) t = `${m[1]}/BLOCK`;
  const c = t.match(/^CHECK\s+([LR])$/);
  if (c) t = `CHECK ${c[1]}`;
  return t;
}

/**
 * Splits a combo string into tokens and attaches a meaning where one exists.
 * Anything unmatched comes back as plain text — a token that taps and says
 * nothing is worse than one that doesn't look tappable.
 */
function tokenize(combo, notation) {
  if (!combo) return [];
  return combo.split('\n').map(line =>
    line.split(/\s{2,}|\s+-\s+/).filter(Boolean).flatMap(chunk => {
      const parts = chunk.trim().split(/\s+/);
      const out = [];
      for (let i = 0; i < parts.length; i++) {
        // Greedy: try the longest run of words that resolves to a known code.
        let hit = null;
        for (let len = Math.min(3, parts.length - i); len >= 1; len--) {
          const phrase = parts.slice(i, i + len).join(' ');
          const meaning = notation[normalizeToken(phrase)];
          if (meaning) { hit = { text: phrase, meaning, len }; break; }
        }
        if (hit) { out.push({ text: hit.text, meaning: hit.meaning }); i += hit.len - 1; }
        else out.push({ text: parts[i], meaning: null });
      }
      return out;
    }));
}

const workoutLines = s => String(s || '').split(' • ').join('\n').split(' -> ').join('\n→ ');

/* -------------------------------------------------- app settings (Key/Value) */

const SETTINGS_TAB = 'Settings';
const ACTIVE_TAB_KEY = 'ActiveMonthTab';

/** Small Key/Value store on the Programming sheet. Empty until first write —
 *  that's not an error, it just means nothing's been overridden yet. */
async function loadSettings() {
  try {
    const rows = await grid(PROGRAMMING, SETTINGS_TAB);
    const map = {};
    rows.slice(1).forEach(r => { if (r[0]) map[String(r[0]).trim()] = String(r[1] || '').trim(); });
    return map;
  } catch {
    return {};
  }
}

/** Updates a key in place if the row exists, otherwise appends it (which also
 *  creates the tab with headers the first time, via Code.gs's LOGS map). */
async function writeSetting(key, value) {
  let rows = [];
  try { rows = await grid(PROGRAMMING, SETTINGS_TAB); } catch { /* tab doesn't exist yet */ }
  const idx = rows.findIndex((r, i) => i > 0 && String(r[0]).trim() === key);
  if (idx > 0) await updateRange(PROGRAMMING, SETTINGS_TAB, `B${idx + 1}`, [[value]]);
  else await appendRow(PROGRAMMING, SETTINGS_TAB, [key, value]);
}

/* ---------------------------------------------- series format guides */

/**
 * Each month runs one class format (4 on the Floor, Build the Fire, Switch,
 * EMOM, Isodynamic...). The Workout tab shows that format's floor layout and
 * coach's guide. Built-in guides live in public/series/<key>-guide.jpg (the
 * cleaned-up versions of the graphics on the Series Library tab); a floor
 * photo is <key>-floor.jpg when one exists.
 *
 * Which format: the month tab's own name first ("February - Build the Fire"),
 * then that month's row on the Series Library tab. A brand-new format (May's)
 * needs no code: give it a row on the Series Library tab and the app shows
 * that row's Big Idea / Timer / Structure / Reminders, plus any image links
 * pasted into a "Guide Images" column (one per line). Send the graphic over
 * to be cleaned up and it becomes a built-in guide like the others.
 */
const SERIES = [
  { key: 'floor',  name: '4 on the Floor',  match: /\b(4|four)\s*on\s*the\s*floor\b/i, floor: true },
  { key: 'fire',   name: 'Build the Fire',  match: /\bbuild\s*(the|a)\s*fire\b/i },
  { key: 'switch', name: 'The Switch',      match: /\bswitch\b/i, floor: true },
  { key: 'emom',   name: 'EMOM',            match: /\bemom\b/i, floor: true },
  { key: 'iso',    name: 'Isodynamic',      match: /\biso\s*-?\s*dynamic\b/i },
];

/* Series colors: the heading cells on the Series Library tab (the row with
 * "4 ON THE FLOOR", "BUILD THE FIRE", "THE SWITCH LAYOUT", "EMOM LAYOUT")
 * set each series' color in the On Demand library. Add a heading for
 * Isodynamic or May's new series and its color is picked up automatically.
 * Reading cell colors needs the bridge's "colors" action (Code.gs build-7);
 * until that's deployed, these are the colors those headings have today. */
const SERIES_COLORS = {
  floor:  { bg: '#0000ff', fg: '#ffffff' },
  fire:   { bg: '#d9d9d9', fg: '#111111' },
  switch: { bg: '#000000', fg: '#ffffff' },
  emom:   { bg: '#6d9eeb', fg: '#ffffff' },
};
let paletteMemo = { at: 0, list: null };
async function seriesPalette() {
  if (paletteMemo.list && Date.now() - paletteMemo.at < 10 * 60 * 1000) return paletteMemo.list;
  const list = Object.entries(SERIES_COLORS).map(([key, c]) => ({ key, name: (SERIES.find(x => x.key === key) || {}).name, ...c }));
  try {
    const tab = (await tabNames(PROGRAMMING)).find(t => /series\s*library/i.test(t));
    const d = tab ? await rpc({ action: 'colors', sheet: PROGRAMMING, tab }) : null;
    const v = (d && d.values) || [], bg = (d && d.backgrounds) || [], fg = (d && d.fontColors) || [];
    // The heading row: the one that names two or more known series.
    const r = v.findIndex(row => row.filter(x => SERIES.some(s => s.match.test(String(x || '')))).length >= 2);
    if (r >= 0) v[r].forEach((txt, c) => {
      const text = String(txt || '').trim(); if (!text) return;
      const color = { bg: String(bg[r][c] || '').toLowerCase(), fg: String(fg[r][c] || '').toLowerCase() };
      if (!/^#[0-9a-f]{6}$/.test(color.bg) || color.bg === '#ffffff') return;
      const known = SERIES.find(s => s.match.test(text));
      const name = known ? known.name : text.replace(/\s+layout\s*$/i, '').trim();
      const key = known ? known.key : 'x-' + name.toLowerCase().replace(/[^a-z0-9]+/g, '-');
      const at = list.findIndex(x => x.key === key);
      const entry = { key, name, bg: color.bg, fg: /^#[0-9a-f]{6}$/.test(color.fg) ? color.fg : '#ffffff', heading: text };
      if (at >= 0) list[at] = entry; else list.push(entry);
    });
  } catch (e) { /* old bridge or sheet hiccup: today's colors above */ }
  paletteMemo = { at: Date.now(), list };
  return list;
}
/** Which series a month tab or Series Library name belongs to. */
function seriesKeyOf(text, palette) {
  const known = SERIES.find(s => s.match.test(text || ''));
  if (known) return known.key;
  const t = String(text || '').toLowerCase();
  const custom = (palette || []).find(p => p.key.startsWith('x-') && p.name && t.includes(p.name.toLowerCase()));
  return custom ? custom.key : null;
}
/** The day's focus line -> one of the five weekly categories. */
function categoryOf(focus, day) {
  const f = String(focus || '').toLowerCase();
  if (/chest|tricep/.test(f)) return 'Chest + Triceps';
  if (/squat|push/.test(f)) return 'Squat + Push';
  if (/pull|bicep/.test(f)) return 'Pull + Biceps';
  if (/condition|core|hiit|cardio/.test(f)) return 'Conditioning + Core';
  if (/lower|leg|glute/.test(f)) return 'Lower Body';
  return ({ Monday: 'Squat + Push', Tuesday: 'Pull + Biceps', Wednesday: 'Conditioning + Core',
            Thursday: 'Lower Body', Friday: 'Chest + Triceps' })[day] || '';
}

async function loadSeriesLibrary() {
  try {
    const tabs = await tabNames(PROGRAMMING);
    const tab = tabs.find(t => /series\s*library/i.test(t));
    if (!tab) return [];
    const rows = await grid(PROGRAMMING, tab);
    const h = rows.findIndex(r => r.some(v => /^month$/i.test(String(v || '').trim())));
    if (h < 0) return [];
    const head = rows[h].map(v => String(v || '').trim().toLowerCase());
    const col = re => head.findIndex(x => re.test(x));
    const c = { month: col(/^month$/), series: col(/^series$/), idea: col(/big idea/), timer: col(/timer/),
      structure: col(/structure/), best: col(/best for/), reminders: col(/reminder/), notes: col(/example|notes/),
      images: col(/image|graphic/) };
    const get = (r, i) => (i >= 0 ? String(r[i] || '').trim() : '');
    const out = [];
    for (const r of rows.slice(h + 1)) {
      const month = get(r, c.month);
      if (!MONTHS.some(m => m.toLowerCase() === month.toLowerCase())) continue;
      out.push({ month, series: get(r, c.series), idea: get(r, c.idea), timer: get(r, c.timer),
        structure: get(r, c.structure), bestFor: get(r, c.best), reminders: get(r, c.reminders),
        notes: get(r, c.notes), images: imageLinks(get(r, c.images)) });
    }
    return out;
  } catch (e) {
    console.error('series library:', e.message);
    return [];
  }
}

/** Pasted links -> image addresses. Google Drive share links become their
 *  thumbnail address, which shows as long as the file is shared by link. */
function imageLinks(text) {
  return String(text || '').split(/[\s,]+/).filter(u => /^https?:\/\//i.test(u)).map(u => {
    const id = (u.match(/drive\.google\.com\/(?:file\/d\/|open\?id=|uc\?(?:export=\w+&)?id=)([\w-]{20,})/) || [])[1];
    return id ? `https://drive.google.com/thumbnail?id=${id}&sz=w2000` : u;
  });
}

/** The format for a programming tab on a date. */
function seriesFor(tabName, iso) {
  const month = MONTHS[new Date((iso || gymToday()) + 'T12:00:00').getMonth()];
  const row = (cache.library || []).find(r => r.month.toLowerCase() === month.toLowerCase()) || null;
  const known = SERIES.find(s => s.match.test(tabName || '')) ||
                (row && row.series ? SERIES.find(s => s.match.test(row.series)) : null);
  const libRow = known ? ((cache.library || []).find(r => known.match.test(r.series)) || row) : row;
  if (!known && !(row && row.series)) return null;
  return {
    key: known ? known.key : null,
    name: known ? known.name : row.series,
    guide: known ? `/series/${known.key}-guide.jpg` : null,
    floor: known && known.floor ? `/series/${known.key}-floor.jpg` : null,
    images: libRow ? libRow.images : [],
    library: libRow ? { idea: libRow.idea, timer: libRow.timer, structure: libRow.structure,
                        bestFor: libRow.bestFor, reminders: libRow.reminders } : null,
  };
}

/* ------------------------------------------------- programming (workouts) */

const PLACEHOLDER = /^(?:exercise\s*\d*\s*:?\s*)+$/i;
const isBlank = v => !v || !v.trim() || PLACEHOLDER.test(v.trim());

/**
 * Which Programming tab is "live". Defaults to whichever tab starts with the
 * current calendar month — so it resets itself automatically on rollover,
 * with zero upkeep. A scheduler can override that via ActiveMonthTab in the
 * Settings tab (set through the app, not by hand) when the team is working
 * ahead of the calendar; clearing the override goes straight back to auto.
 */
async function loadProgramming(settings = {}) {
  const tabs = await tabNames(PROGRAMMING);
  const calendarMonth = MONTHS[new Date().getMonth()];
  const autoTab = tabs.find(t => new RegExp(`^${calendarMonth}`, 'i').test(t.trim()));
  const monthTabs = tabs.filter(t => MONTHS.some(m => new RegExp(`^${m}`, 'i').test(t.trim())));

  const requestedOverride = (settings[ACTIVE_TAB_KEY] || '').trim();
  const overrideTab = requestedOverride && tabs.includes(requestedOverride) ? requestedOverride : null;
  const tab = overrideTab || autoTab;

  if (!tab) return { month: calendarMonth, tab: null, weeks: [], monthTabs, autoTab, overrideTab };

  const rows = await grid(PROGRAMMING, tab);
  const weeks = parseWeeks(rows);
  return { month: calendarMonth, tab, weeks, monthTabs, autoTab, overrideTab };
}

/**
 * Splits a programming tab into its Week blocks. A day header can carry a
 * date — "Monday 10/26" — and when it does, that column belongs to that date
 * no matter which tab or week block it sits in. That's how a one-off tab like
 * HALLOWEEN WEEK takes over its own dates.
 */
function parseWeeks(rows) {
  const weeks = [];
  let block = null;

  rows.forEach((row, idx) => {
    const first = cell(row, 0);
    const wk = first.match(/^week\s*(\d+)/i);
    if (wk) {
      block = { label: first, number: Number(wk[1]), rowIndex: idx, days: {}, sections: {}, statusRow: null };
      weeks.push(block);
      return;
    }
    if (!block) return;

    if (/^section$/i.test(first)) {
      // "Monday Squat + Push Emphasis Full Body" -> column for Monday
      row.forEach((v, i) => {
        const label = String(v || '').trim();
        const day = DAYS.find(d => new RegExp(`^${d}\\b`, 'i').test(label));
        if (!day) return;
        const dm = label.match(new RegExp(`^${day}\\s+(\\d{1,2})\\/(\\d{1,2})`, 'i'));
        block.days[day] = {
          col: i,
          md: dm ? `${Number(dm[1])}/${Number(dm[2])}` : null,
          focus: label.replace(new RegExp(`^${day}\\s*(\\d{1,2}\\/\\d{1,2})?\\s*`, 'i'), ''),
        };
      });
      return;
    }
    // Row labels are NOT consistent between blocks (July W3 has no Coaching
    // Cues row at all), so key on the label in column A, never a row offset.
    if (first) {
      block.sections[first] = row;
      if (/^status$/i.test(first)) block.statusRow = idx;
    }
  });
  return weeks;
}

/** Which week block is live: the first one with any day still marked Ready.
 *  Falls back to the calendar guess if nothing is Ready. */
function pickWeek(prog) {
  if (!prog || !prog.weeks.length) return { week: null, confirmed: false, by: null };

  const isReady = w => {
    const key = Object.keys(w.sections).find(k => /^status$/i.test(k));
    return key && w.sections[key].slice(1).some(v => /^ready/i.test(String(v || '').trim()));
  };
  // A week whose day headers carry today's date ("Monday 10/19") is live, full
  // stop — a Ready left behind on last week's Friday can't hold it back.
  const t = new Date(gymToday() + 'T12:00:00');
  const md = `${t.getMonth() + 1}/${t.getDate()}`;
  const dated = prog.weeks.find(w => Object.values(w.days).some(c => c.md === md));
  if (dated) return { week: dated, confirmed: true, by: null };

  const ready = prog.weeks.find(isReady);
  if (ready) return { week: ready, confirmed: true, by: null };

  // Fallback: which Monday-week of the month are we in. Anchor on the first
  // Monday, not the 1st — a month starting Sat/Sun would otherwise count that
  // stray weekend as week 1 and shift every block forward by one.
  const today = new Date();
  const first = new Date(today.getFullYear(), today.getMonth(), 1);
  const firstMonday = 1 + ((8 - first.getDay()) % 7 || 7) % 7;
  const n = Math.max(1, Math.floor((today.getDate() - firstMonday) / 7) + 1);

  // Prefer the block actually labelled "Week n"; index math breaks on tabs
  // whose blocks don't start at 1 (July runs Week 3-5).
  const byLabel = prog.weeks.find(w => w.number === n);
  const week = byLabel || prog.weeks[Math.min(n - 1, prog.weeks.length - 1)];
  return { week, confirmed: false, by: null };
}

/**
 * The series a programming tab is running, from its name: "December - EMOM"
 * -> "EMOM". The tab is what gets deployed, so it's the source of truth; the
 * Workout Name row is often a copied template still saying last month's series.
 */
function seriesOf(tab) {
  const m = String(tab || '').match(/^\s*[A-Za-z]+\s*[-–—:|]\s*(.+?)\s*$/);
  return m ? m[1] : '';
}

/** "Build a Fire W2 Monday" on the EMOM tab -> "EMOM W2 Monday". Names a coach
 *  wrote by hand (no "W<n> <Day>" pattern) are left alone. */
function nameFor(raw, series, day) {
  const name = String(raw || '').trim();
  if (!series) return name;
  if (!name) return `${series} · ${day}`;
  const m = name.match(/^(.*?)\s+(W\d+)\s+([A-Za-z]+day)$/i);
  if (m && m[1].trim().toLowerCase() !== series.toLowerCase()) return `${series} ${m[2]} ${m[3]}`;
  return name;
}

function workoutFor(week, day, tab) {
  if (!week || !week.days[day]) return null;
  const col = week.days[day].col;
  const get = label => {
    const key = Object.keys(week.sections).find(k => k.toLowerCase() === label.toLowerCase());
    return key ? cell(week.sections[key], col) : '';
  };
  const main = get('Main Workout / Flow');
  return {
    focus: week.days[day].focus,
    name: nameFor(get('Workout Name'), seriesOf(tab), day),
    series: seriesOf(tab),
    status: get('Status'),
    warmUp: get('Warm-Up'),
    main,
    finisher: get('Finisher'),
    cues: get('Coaching Cues'),
    equipment: get('Equipment Needed'),
    notes: get('Coach Notes / Edits'),
    empty: isBlank(main),
  };
}

/* ------------------------------------------------- any date, any week ---- */

const ISO = /^\d{4}-\d{2}-\d{2}$/;
/** Today's date in the gym's time zone, as YYYY-MM-DD. */
const gymToday = () => new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Chicago' }).format(new Date());
const mondayOf = iso => { const d = new Date(iso + 'T12:00:00'); d.setDate(d.getDate() - ((d.getDay() + 6) % 7)); return d.toISOString().slice(0, 10); };
const sameWeek = (a, b) => mondayOf(a) === mondayOf(b);

/** Every programming tab with workouts in it, read together and kept 10 minutes.
 *  Only needed when someone looks at a day outside this week, so it loads then. */
const ALL_PROG_TTL = 10 * 60 * 1000;
const NOT_PROGRAMMING = /^(start here|tv display|weekend|blank workout card|settings)$|library/i;
const allProg = { at: 0, tabs: null, loading: null };
async function loadAllProgramming() {
  if (allProg.tabs && Date.now() - allProg.at < ALL_PROG_TTL) return allProg.tabs;
  if (allProg.loading) return allProg.loading;
  allProg.loading = (async () => {
    const names = (await tabNames(PROGRAMMING)).filter(t => !NOT_PROGRAMMING.test(t.trim()));
    const tabs = await Promise.all(names.map(async tab => {
      try { return { tab, weeks: parseWeeks(await grid(PROGRAMMING, tab)) }; }
      catch (e) { console.error(tab + ':', e.message); return { tab, weeks: [] }; }
    }));
    allProg.tabs = tabs; allProg.at = Date.now();
    return tabs;
  })().finally(() => { allProg.loading = null; });
  return allProg.loading;
}

/** "Week n" the way the sheet counts it: Week 1 is the week holding the 1st. */
function weekOfMonth(d) {
  const first = new Date(d.getFullYear(), d.getMonth(), 1);
  const mon = new Date(first); mon.setDate(1 - ((first.getDay() + 6) % 7));
  return Math.floor((d - mon) / (7 * 864e5)) + 1;
}

/**
 * Which workout a date gets, in order of trust:
 *   1. a column whose header carries that exact date ("Thursday 10/29"),
 *   2. this week: whatever is live now (the Ready week, same as always),
 *   3. any other week: that month's tab, Week n counted from the 1st.
 */
async function programmingFor(iso) {
  const d = new Date(iso + 'T12:00:00');
  const day = DAYS[d.getDay()];
  const md = `${d.getMonth() + 1}/${d.getDate()}`;

  let all = [];
  try { all = await loadAllProgramming(); } catch (e) { console.error('all programming:', e.message); }
  for (const t of all) for (const w of t.weeks) {
    if (w.days[day] && w.days[day].md === md) return { tab: t.tab, week: w, source: 'dated', confirmed: true };
  }
  if (sameWeek(iso, gymToday())) {
    const { week, confirmed } = pickWeek(cache.programming);
    return { tab: cache.programming.tab, week, source: 'live', confirmed };
  }
  const t = all.find(x => new RegExp(`^${MONTHS[d.getMonth()]}`, 'i').test(x.tab.trim()));
  if (!t) return { tab: null, week: null, source: 'none', confirmed: false };
  const n = weekOfMonth(d);
  return { tab: t.tab, week: t.weeks.find(w => w.number === n) || null, source: 'calendar', confirmed: false, weekNumber: n };
}

/** The archive of past combo weeks ("Curriculum Index"): each block is headed
 *  "WEEK n | title | date it was archived", so a week was live up to that date. */
const ARCHIVE_TTL = 30 * 60 * 1000;
const archive = { at: 0, weeks: null };
async function loadArchive() {
  if (archive.weeks && Date.now() - archive.at < ARCHIVE_TTL) return archive.weeks;
  // Master Control v2 has no "Curriculum Index". Without this check every
  // combos load waited on a bridge call that could only fail.
  if (!(await tabNames(CURRICULUM)).includes('Curriculum Index')) {
    archive.weeks = []; archive.at = Date.now(); return archive.weeks;
  }
  const rows = await grid(CURRICULUM, 'Curriculum Index');
  const weeks = [];
  let cur = null, header = null;
  for (const row of rows) {
    const a = cell(row, 0);
    if (/^week\s*\d+/i.test(a)) {
      const until = new Date(cell(row, 2));
      cur = { title: cell(row, 1) || a, until: isNaN(until) ? null : until.toISOString().slice(0, 10), towers: {} };
      weeks.push(cur); header = null; continue;
    }
    if (!cur) continue;
    if (/^tower$/i.test(a)) { header = row.map(v => String(v || '').trim().toLowerCase()); continue; }
    if (!header) continue;
    if (a) cur.last = a;
    const tier = cell(row, 1).toUpperCase();
    if (!cur.last || !/^(BLUE|BLACK)$/.test(tier)) continue;
    const t = cur.towers[cur.last] = cur.towers[cur.last] || { tower: cur.last, BLUE: {}, BLACK: {} };
    DAYS.forEach(dn => {
      const col = header.indexOf(dn.toLowerCase());
      if (col >= 0) t[tier][dn] = cell(row, col).replace(/\\n/g, '\n');
    });
  }
  archive.weeks = weeks.filter(w => w.until).sort((x, y) => x.until.localeCompare(y.until))
    .map(w => ({ ...w, towers: Object.values(w.towers) }));
  archive.at = Date.now();
  return archive.weeks;
}

/** Combos for a date: an archived week if the date is before the current one
 *  started; otherwise the Master Schedule, which stays until it's replaced. */
async function combosFor(iso) {
  let weeks = [];
  try { weeks = await loadArchive(); } catch (e) { console.error('archive:', e.message); }
  const last = weeks.length ? weeks[weeks.length - 1].until : null;
  if (last && iso < last) {
    const w = weeks.find(x => iso < x.until);
    if (w) return { towers: w.towers, title: w.title, source: 'archived' };
  }
  return { towers: cache.curriculum, title: cache.weekTitle,
           source: mondayOf(iso) > mondayOf(gymToday()) ? 'ahead' : 'current' };
}

/* ------------------------------------------------------------------ API */

app.get('/api/day', async (req, res) => {
  try {
    await warm();
    // A date picks the day and the week. Old links that only send ?day= still
    // work: that weekday, this week.
    let iso = ISO.test(req.query.date || '') ? req.query.date : null;
    if (!iso) {
      const today = gymToday();
      iso = today;
      if (DAYS.includes(req.query.day)) {
        const d = new Date(mondayOf(today) + 'T12:00:00');
        d.setDate(d.getDate() + ((DAYS.indexOf(req.query.day) + 6) % 7));
        iso = d.toISOString().slice(0, 10);
      }
    }
    const day = DAYS[new Date(iso + 'T12:00:00').getDay()];
    const prog = cache.programming;
    const [p, c] = await Promise.all([programmingFor(iso), combosFor(iso)]);

    // Weekends are coach-led unless a dated column in the sheet says otherwise.
    const weekend = (day === 'Saturday' || day === 'Sunday') && !(p.source === 'dated');
    const workout = weekend ? null : workoutFor(p.week, day, p.tab);

    res.json({
      date: iso, day,
      thisWeek: sameWeek(iso, gymToday()),
      weekTitle: c.title,
      combosSource: c.source,
      updatedAt: new Date(cache.at).toISOString(),
      announcements: cache.news || [],
      towers: (c.towers || []).map(t => ({
        tower: t.tower,
        BLUE: tokenize(t.BLUE[day], cache.notation),
        BLACK: tokenize(t.BLACK[day], cache.notation),
        // Tower 2: a workout for each side, broken into lines like its screens.
        ...(t.WHITE && { A: tokenize(workoutLines(t.WHITE[day]), cache.notation), B: tokenize(workoutLines(t.BLUE[day]), cache.notation) }),
      })),
      programming: {
        month: prog.month,
        activeTab: p.tab,
        overridden: p.source === 'live' && !!prog.overrideTab,
        weekLabel: p.week ? p.week.label : (p.weekNumber ? `Week ${p.weekNumber}` : null),
        source: p.source,
        confirmed: p.confirmed, confirmedBy: null,
        saturday: weekend, weekend,
        workout,
        series: weekend ? null : seriesFor(p.tab, iso),
      },
    });
  } catch (e) {
    console.error(e);
    res.status(500).json({ error: e.message });
  }
});

/** What Kendall or Ivan sees before they confirm — all five days, as coaches get them. */
app.get('/api/week/review', async (req, res) => {
  try {
    await warm();
    const prog = cache.programming;
    const { week } = pickWeek(prog);
    if (!week) return res.json({ week: null, days: [] });
    const days = ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday']
      .map(d => ({ day: d, ...(workoutFor(week, d, prog.tab) || { empty: true }) }));
    res.json({
      month: prog.month,
      weekLabel: week.label,
      days,
      blocking: days.filter(d => d.empty).map(d => d.day),
    });
  } catch (e) {
    res.status(500).json({ error: e.message });
  }
});

app.post('/api/week/confirm', async (req, res) => {
  try {
    const email = String(req.body.email || '').toLowerCase().trim();
    if (!CONFIRMERS.includes(email)) return res.status(403).json({ error: 'Not on the confirm list.' });

    await warm(true);
    const prog = cache.programming;
    const { week } = pickWeek(prog);
    if (!week || week.statusRow == null) return res.status(400).json({ error: 'No week block to confirm.' });

    const days = ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday'];
    const empty = days.filter(d => (workoutFor(week, d) || { empty: true }).empty);
    if (empty.length && !req.body.force) {
      return res.status(409).json({ error: 'empty_days', days: empty });
    }

    const stamp = `Confirmed by ${email.split('@')[0]} ${new Date().toLocaleDateString('en-US')}`;
    const cols = days.map(d => week.days[d] && week.days[d].col).filter(c => c != null);
    const startCol = Math.min(...cols), endCol = Math.max(...cols);
    const a1 = (c) => {
      let s = '', n = c + 1;
      while (n > 0) { const r = (n - 1) % 26; s = String.fromCharCode(65 + r) + s; n = Math.floor((n - 1) / 26); }
      return s;
    };
    await updateRange(
      PROGRAMMING,
      prog.tab,
      `${a1(startCol)}${week.statusRow + 1}:${a1(endCol)}${week.statusRow + 1}`,
      [cols.map(() => stamp)],
    );

    await warm(true);
    res.json({ ok: true, weekLabel: week.label, stamp });
  } catch (e) {
    console.error(e);
    res.status(500).json({ error: e.message });
  }
});

/* ------------------------------------------------------- TV screen check */

/**
 * Asks the lobby TV Worker what it will show on a given day. Deliberately not
 * worked out here: this app has its own pickWeek, and a preview that computes
 * its own answer can say "fine" while the TV does something else. Asking the
 * Worker means the preview and the screen can never disagree.
 *
 * Then checks, in plain words, every way the screen has failed so far:
 * no month tab, no week, a day column that went missing, an empty link, a
 * link that couldn't be turned into a viewer, and a design that isn't shared.
 */
const TV_CACHE = new Map();           // date -> { at, body }
const TV_INFLIGHT = new Map();        // date -> promise, so two taps don't run two checks
const TV_FRESH_MS = 5 * 60 * 1000;    // a good result is served as-is for 5 minutes
const TV_BAD_MS = 60 * 1000;          // a bad one is rechecked after a minute, so a fix shows quickly
const TV_TIMEOUT_MS = 30 * 1000;      // the Worker reads the sheet through Apps Script; that can take a while
const SHARE_CACHE = new Map();        // embed base -> { at, public }
const SHARE_TTL_MS = 10 * 60 * 1000;

const fmtMin = m => {
  const h = Math.floor(m / 60), mm = String(m % 60).padStart(2, '0');
  return `${((h + 11) % 12) + 1}:${mm} ${h < 12 ? 'AM' : 'PM'}`;
};

/** A date in the gym's time zone, `offset` days from today, as YYYY-MM-DD. */
const gymDate = (offset = 0) => new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Chicago' })
  .format(new Date(Date.now() + offset * 864e5));

/** Canva sends a private design's viewer to a log-in page. A shared one loads. */
async function canvaIsPublic(embed) {
  const base = String(embed || '').split('#')[0];
  if (!base) return null;
  const hit = SHARE_CACHE.get(base);
  if (hit && Date.now() - hit.at < SHARE_TTL_MS) return hit.public;
  let result = null;   // null = couldn't tell
  try {
    const r = await fetch(base, { redirect: 'follow', signal: AbortSignal.timeout(8000) });
    if (/\/login|\/signup/i.test(r.url) || r.status === 401 || r.status === 403 || r.status === 404) result = false;
    else if (r.ok) result = true;
  } catch { /* network hiccup — leave as unknown rather than raise a false alarm */ }
  SHARE_CACHE.set(base, { at: Date.now(), public: result });
  return result;
}

/**
 * The slow part: one full check of one DATE, straight from the Worker.
 * Asks by date, never by weekday name: the Worker treats ?day= as a test
 * override that skips the dated headers, so it isn't what the TV really does.
 */
async function checkScreen(date) {
  const d = new Date(date + 'T12:00:00');
  const dayName = DAYS[d.getDay()];
  const md = `${d.getMonth() + 1}/${d.getDate()}`;
  const links = {
    lobby: `${TV_URL}/tv`,
    test: `${TV_URL}/tv?workout=1&date=${date}`,
    week: `${TV_URL}/tv-week?start=${mondayOf(date)}`,
    data: `${TV_URL}/tv-data?date=${date}`,
  };

  let tv;
  try {
    const r = await fetch(links.data, { signal: AbortSignal.timeout(TV_TIMEOUT_MS) });
    tv = await r.json();
  } catch (e) {
    return {
      date, day: dayName, ok: false, unreachable: true, links, embed: '', windows: [],
      checks: [{ ok: false, label: 'TV Worker', detail: /abort|timeout/i.test(e.message)
        ? 'The TV took too long to answer (it reads the sheet through Apps Script). Tap Recheck.'
        : 'Could not reach the TV Worker: ' + e.message }],
      checkedAt: new Date().toISOString(),
    };
  }

  const checks = [];
  const add = (ok, label, detail) => checks.push({ ok, label, detail });
  const weekend = tv.tab === 'Weekend';
  const windows = (tv.windows || []).map(w => ({ start: fmtMin(w[0]), end: fmtMin(w[1]) }));
  let summary = '';

  if (tv.error && /nothing dated/i.test(tv.error)) {
    add(false, 'Date', `Nothing in the programming sheet is dated ${md}. Add it to that day's header, like "${dayName} ${md}".`);
  } else if (tv.error) {
    add(false, 'Sheet', 'The TV could not read the programming sheet: ' + tv.error);
  } else if (weekend && !tv.link && !windows.length) {
    // A weekend day with nothing set is a day off, not a fault: the lobby slides are right.
    add(true, 'Screen', `Nothing set for ${dayName} in the Weekend tab, so the TV stays on the lobby slides.`);
    summary = 'No class · lobby slides';
  } else {
    add(!!tv.tab, 'Tab', tv.tab ? tv.tab : 'No tab for this month in the programming sheet.');
    if (tv.tab && !weekend) {
      add(!!tv.week, 'Week', tv.week
        ? tv.week + (tv.header ? ' · ' + String(tv.header).split('\n')[0] : '')
        : 'No week block found in ' + tv.tab + '.');
    }
    if (tv.tab && (weekend || tv.week)) {
      add(!!tv.link, 'Link', tv.link ||
        (weekend
          ? `No Canva link for ${dayName} in the Weekend tab.`
          : `No TV Link for ${dayName} in ${tv.week}.`));
    }
    if (tv.link) {
      add(!!tv.embed, 'Viewer', tv.embed ? 'Built' + (/#(\d+)/.test(tv.embed) ? ', opens on page ' + tv.embed.match(/#(\d+)/)[1] : '') :
        'The link is there but could not be turned into a viewer. Paste the plain Canva share link, not a smart chip or embed code.');
    }
    if (tv.embed) {
      const pub = await canvaIsPublic(tv.embed);
      add(pub !== false, 'Sharing',
        pub === true ? 'Public' :
        pub === false ? 'The design is not shared. In Canva: Share > Anyone with the link > Can view.' :
        'Could not confirm. Check the preview below.');
    }
    add(windows.length > 0, 'Class times',
      windows.length ? windows.map(w => w.start).join(', ')
        : `No class windows for ${dayName}, so the workout never takes over the screen.`);
  }

  return {
    date, day: dayName, tab: tv.tab || null, week: tv.week || null,
    embed: tv.embed || '', windows, links, checks, summary,
    ok: checks.every(c => c.ok),
    checkedAt: new Date().toISOString(),
  };
}

/** Runs a check once even if several people ask at the same moment, and
 *  keeps the result. A timeout isn't kept, so the next ask tries again. */
function runCheck(date) {
  if (TV_INFLIGHT.has(date)) return TV_INFLIGHT.get(date);
  const p = checkScreen(date)
    .then(body => { if (!body.unreachable) TV_CACHE.set(date, { at: Date.now(), body }); return body; })
    .finally(() => TV_INFLIGHT.delete(date));
  TV_INFLIGHT.set(date, p);
  return p;
}

/**
 * Answers from memory whenever it can, so the panel shows up instantly.
 * A result past its age is still shown, and refreshed in the background
 * for the next look. Recheck (?fresh=1) always waits for a real answer.
 * ?date=YYYY-MM-DD picks any day in any week. Old ?day=Monday links still
 * work and mean that weekday of this week.
 */
app.get('/api/screens', async (req, res) => {
  let date = ISO.test(req.query.date || '') ? req.query.date : null;
  if (!date) {
    date = gymToday();
    if (DAYS.includes(req.query.day)) {
      const m = new Date(mondayOf(date) + 'T12:00:00');
      m.setDate(m.getDate() + ((DAYS.indexOf(req.query.day) + 6) % 7));
      date = m.toISOString().slice(0, 10);
    }
  }
  const hit = TV_CACHE.get(date);
  if (!req.query.fresh && hit) {
    const age = Date.now() - hit.at;
    if (age > (hit.body.ok ? TV_FRESH_MS : TV_BAD_MS)) runCheck(date).catch(() => {});
    return res.json(hit.body);
  }
  try { res.json(await runCheck(date)); }
  catch (e) { res.status(500).json({ error: e.message }); }
});

/* Keep today and tomorrow checked in the background, so the panel is already
 * answered before anyone opens the app — the two days a coach actually checks. */
async function prefetchScreens() {
  for (const d of [gymDate(0), gymDate(1)]) {
    try { await runCheck(d); } catch { /* next round */ }
  }
}
setTimeout(prefetchScreens, 5000);
setInterval(prefetchScreens, TV_FRESH_MS);

/* ------------------------------------------------ month-tab override ---- */

/** What the picker needs: every candidate month tab, which one the calendar
 *  would pick on its own, and which one (if any) is currently forced. */
app.get('/api/programming/status', async (req, res) => {
  try {
    await warm();
    const prog = cache.programming;
    res.json({
      activeTab: prog.tab,
      autoTab: prog.autoTab,
      overrideTab: prog.overrideTab,
      monthTabs: prog.monthTabs,
    });
  } catch (e) {
    res.status(500).json({ error: e.message });
  }
});

/** Body: { email, tab }. Empty/omitted tab clears the override and goes
 *  back to the calendar automatically — same as just waiting it out. */
app.post('/api/programming/override', async (req, res) => {
  try {
    const email = String(req.body.email || '').toLowerCase().trim();
    if (!SCHEDULERS.includes(email)) return res.status(403).json({ error: 'Not on the schedulers list.' });

    const tab = String(req.body.tab || '').trim();
    if (tab) {
      const tabs = await tabNames(PROGRAMMING);
      if (!tabs.includes(tab)) return res.status(400).json({ error: 'No tab named ' + tab });
    }
    await writeSetting(ACTIVE_TAB_KEY, tab);

    await warm(true);
    res.json({ ok: true, activeTab: cache.programming.tab, overrideTab: cache.programming.overrideTab });
  } catch (e) {
    console.error(e);
    res.status(500).json({ error: e.message });
  }
});

/* -------------------------------------------------------- write actions */

const LABEL = { repair: 'Repair', swap: 'Shift swap', note: 'Coach note' };

/** Repair notes, swap requests, coach notes — one log, one notification. */
app.post('/api/request', async (req, res) => {
  try {
    const type = LABEL[req.body.type] ? req.body.type : 'note';
    const from = String(req.body.from || '').trim();
    const details = String(req.body.details || '').trim();
    if (!details) return res.status(400).json({ error: 'Say what you need — the note is empty.' });
    if (!from) return res.status(400).json({ error: 'Add your name so somebody knows who to answer.' });

    const when = new Date().toLocaleString('en-US');
    await appendRow(CURRICULUM, 'Requests', [when, LABEL[type], from, details, 'Open'], {
      subject: `[Gauntlet] ${LABEL[type]} — ${from}`,
      body: `${from} submitted a ${LABEL[type].toLowerCase()} on ${when}:\n\n${details}`,
    });
    try { cache.notes = await loadNotes(); } catch { /* the list catches up on the next refresh */ }
    res.json({ ok: true, notes: cache.notes || [] });
  } catch (e) {
    console.error(e);
    res.status(500).json({ error: e.message });
  }
});

app.get('/api/notes', async (_, res) => {
  try { await warm(); res.json({ notes: cache.notes || [] }); }
  catch (e) { res.status(500).json({ error: e.message }); }
});

/** Mark a note Done (or reopen it). Schedulers and confirmers only —
 *  they're the ones who act on what coaches flag. */
app.post('/api/notes/status', async (req, res) => {
  try {
    const email = String(req.body.email || '').toLowerCase().trim();
    if (!SCHEDULERS.includes(email) && !CONFIRMERS.includes(email))
      return res.status(403).json({ error: 'Only schedulers can close notes.' });
    const row = Number(req.body.row);
    if (!(row > 1)) return res.status(400).json({ error: 'Which note?' });
    const status = req.body.status === 'Open' ? 'Open' : 'Done';
    await updateRange(CURRICULUM, 'Requests', `E${row}:E${row}`, [[status]]);
    cache.notes = await loadNotes();
    res.json({ ok: true, notes: cache.notes });
  } catch (e) { console.error(e); res.status(500).json({ error: e.message }); }
});

app.get('/api/announcements', async (_, res) => {
  try { await warm(); res.json({ announcements: cache.news || [] }); }
  catch (e) { res.status(500).json({ error: e.message }); }
});

app.post('/api/announcements', async (req, res) => {
  try {
    const email = String(req.body.email || '').toLowerCase().trim();
    if (!ANNOUNCERS.includes(email)) return res.status(403).json({ error: 'Not on the announcements list.' });

    const title = String(req.body.title || '').trim();
    const message = String(req.body.message || '').trim();
    if (!title) return res.status(400).json({ error: 'Give it a headline.' });

    const expires = String(req.body.expires || '').trim();
    await appendRow(CURRICULUM, 'Announcements',
      [new Date().toLocaleDateString('en-US'), email.split('@')[0], title, message, expires]);

    await warm(true);
    res.json({ ok: true, announcements: cache.news || [] });
  } catch (e) {
    console.error(e);
    res.status(500).json({ error: e.message });
  }
});

app.get('/api/whoami', async (req, res) => {
  const email = String(req.query.email || '').toLowerCase().trim();
  try { await warm(); } catch {}
  const me = (cache.staff || []).find(s => s.email === email) || null;
  res.json({
    known: !!me, me,
    canConfirm: CONFIRMERS.includes(email),
    canAnnounce: ANNOUNCERS.includes(email),
    canSchedule: SCHEDULERS.includes(email),
    canCloseNotes: SCHEDULERS.includes(email) || CONFIRMERS.includes(email),
    canText: texts.canText(email),
    canAdmin: isAdmin(email),
  });
});

/* ---------------------------------------------------- staff and schedule */

/** Intake. Registering twice updates the record instead of duplicating it. */
app.post('/api/staff', async (req, res) => {
  try {
    const name = String(req.body.name || '').trim();
    const email = String(req.body.email || '').toLowerCase().trim();
    const phone = String(req.body.phone || '').trim();
    if (!name) return res.status(400).json({ error: 'Name is required.' });
    if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) return res.status(400).json({ error: 'That email doesn\'t look right.' });

    await warm();
    // Two Kendalls is a real case here. Shifts are matched by display name, so
    // a name collision would let one coach see another's shifts as their own.
    const nameTaken = (cache.staff || []).find(s =>
      s.name.toLowerCase() === name.toLowerCase() && s.email !== email);
    if (nameTaken) return res.status(409).json({
      error: `Somebody already goes by "${name}". Add a last name or initial so shifts don't get crossed.`,
    });

    const existing = (cache.staff || []).find(s => s.email === email);
    if (existing) {
      await updateRange(CURRICULUM, 'Staff', `A${existing.row}:C${existing.row}`, [[name, email, phone]]);
    } else {
      await appendRow(CURRICULUM, 'Staff', [name, email, phone, new Date().toLocaleDateString('en-US')]);
    }
    await warm(true);
    res.json({ ok: true, me: (cache.staff || []).find(s => s.email === email) || null });
  } catch (e) {
    console.error(e); res.status(500).json({ error: e.message });
  }
});

/** Seven days at once — how a scheduler actually thinks about the week. */
app.get('/api/week', async (req, res) => {
  try {
    await warm();
    const anchor = /^\d{4}-\d{2}-\d{2}$/.test(req.query.start || '')
      ? new Date(req.query.start + 'T12:00:00') : new Date();
    // Back up to Monday; the paper schedule runs Monday through Sunday.
    const monday = new Date(anchor);
    monday.setDate(monday.getDate() - ((monday.getDay() + 6) % 7));

    const mondayIsoStr = new Date(monday.getTime() - monday.getTimezoneOffset() * 6e4).toISOString().slice(0, 10);
    const live = await liveDays(mondayIsoStr, addDays(mondayIsoStr, 6), { fresh: req.query.fresh === '1' });
    // Privates from Mariana Tek Appointments: your own, or everyone's for a
    // scheduler. Client names only go to registered staff.
    const email = String(req.query.email || '').toLowerCase().trim();
    const me = email && (cache.staff || []).find(s => s.email === email);
    let lessons = [];
    if (me && mariana.enabled()) {
      try {
        const all = SCHEDULERS.includes(email) || CONFIRMERS.includes(email);
        const d = await mariana.privates({ today: gymToday() });
        lessons = (d.lessons || []).filter(l => all || l.coaches.some(n => sameCoach(n, me.name)))
          .map(l => ({ date: l.date, time: l.time, mins: l.mins, endTime: l.endTime, client: l.client,
                       coach: l.coaches.join(', '), mine: l.coaches.some(n => sameCoach(n, me.name)) }));
      } catch (e) { console.error('week privates:', e.message); }
    }
    const days = [];
    for (let i = 0; i < 7; i++) {
      const d = new Date(monday);
      d.setDate(monday.getDate() + i);
      const date = new Date(d.getTime() - d.getTimezoneOffset() * 6e4).toISOString().slice(0, 10);
      days.push({
        date, day: DAYS[d.getDay()], label: d.getDate(),
        slots: live.days[date] || scheduleFor(date),
        events: (cache.events || []).filter(e => e.date === date && !/^closed$/i.test(e.kind)),
        privates: lessons.filter(l => l.date === date),
      });
    }
    res.json({ start: days[0].date, end: days[6].date, days, staff: (cache.staff || []).map(s => s.name),
               source: live.source, syncedAt: live.syncedAt, syncError: live.error });
  } catch (e) {
    console.error(e); res.status(500).json({ error: e.message });
  }
});

app.get('/api/schedule', async (req, res) => {
  try {
    await warm();
    const date = /^\d{4}-\d{2}-\d{2}$/.test(req.body?.date || req.query.date || '')
      ? (req.query.date) : gymToday();
    const me = (cache.staff || []).find(s => s.email === String(req.query.email || '').toLowerCase().trim());
    const live = await liveDays(date, date, { fresh: req.query.fresh === '1' });
    res.json({
      date, source: live.source, syncedAt: live.syncedAt, syncError: live.error,
      slots: markMine(live.days[date], me),
      events: (cache.events || []).filter(e => e.date === date && !/^closed$/i.test(e.kind)),
      staff: (cache.staff || []).map(s => s.name),
    });
  } catch (e) {
    console.error(e); res.status(500).json({ error: e.message });
  }
});

/** Kendall adding a class slot to the standing weekly grid. */
app.post('/api/schedule/slot', async (req, res) => {
  try {
    if (!SCHEDULERS.includes(String(req.body.email || '').toLowerCase().trim()))
      return res.status(403).json({ error: 'Only schedulers can change the schedule.' });
    const { day, time, klass, coach } = req.body;
    if (!day || !time) return res.status(400).json({ error: 'Day and time are needed.' });
    await appendRow(CURRICULUM, 'Schedule', [day, time, klass || '', coach || '']);
    await warm(true);
    res.json({ ok: true });
  } catch (e) { res.status(500).json({ error: e.message }); }
});

/** Tap a slot, pick a name. Same interaction on a laptop and a phone. */
app.post('/api/schedule/assign', async (req, res) => {
  try {
    if (!SCHEDULERS.includes(String(req.body.email || '').toLowerCase().trim()))
      return res.status(403).json({ error: 'Only schedulers can assign coaches.' });
    const row = Number(req.body.row);
    if (!row) return res.status(400).json({ error: 'Which slot?' });
    await updateRange(CURRICULUM, 'Schedule', `D${row}:D${row}`, [[String(req.body.coach || '')]]);
    await warm(true);
    res.json({ ok: true });
  } catch (e) { res.status(500).json({ error: e.message }); }
});

/** Edit a standing slot — retime it, relabel it, or reassign it. */
app.post('/api/schedule/slot/update', async (req, res) => {
  try {
    if (!SCHEDULERS.includes(String(req.body.email || '').toLowerCase().trim()))
      return res.status(403).json({ error: 'Only schedulers can change the schedule.' });
    const row = Number(req.body.row);
    if (!row) return res.status(400).json({ error: 'Which slot?' });
    const { day, time, klass, coach } = req.body;
    if (!day || !time) return res.status(400).json({ error: 'Day and time are needed.' });
    await updateRange(CURRICULUM, 'Schedule', `A${row}:E${row}`,
      [[day, time, klass || '', coach || '', req.body.assisting || '']]);
    await warm(true);
    res.json({ ok: true });
  } catch (e) { res.status(500).json({ error: e.message }); }
});

app.post('/api/schedule/slot/delete', async (req, res) => {
  try {
    if (!SCHEDULERS.includes(String(req.body.email || '').toLowerCase().trim()))
      return res.status(403).json({ error: 'Only schedulers can change the schedule.' });
    const row = Number(req.body.row);
    if (!row) return res.status(400).json({ error: 'Which slot?' });
    await deleteRow(CURRICULUM, 'Schedule', row);
    await warm(true);   // row numbers shift after a delete — never reuse the old ones
    res.json({ ok: true });
  } catch (e) { res.status(500).json({ error: e.message }); }
});

/**
 * "NO NOON CLASS" — kills a slot for one date only. Deliberately separate from
 * deleting the slot: one is this week, the other is forever, and confusing the
 * two costs you a class nobody shows up to teach.
 */
app.post('/api/schedule/cancel', async (req, res) => {
  try {
    if (!SCHEDULERS.includes(String(req.body.email || '').toLowerCase().trim()))
      return res.status(403).json({ error: 'Only schedulers can cancel a class.' });
    const { date, time, klass, note } = req.body;
    if (!date || !time) return res.status(400).json({ error: 'Which class, which date?' });
    await appendRow(CURRICULUM, 'Shift Changes',
      [date, time, klass || '', '', '', 'Cancelled', 'Cancelled', note || 'No class']);
    await warm(true);
    res.json({ ok: true });
  } catch (e) { res.status(500).json({ error: e.message }); }
});

/** Undo a cancellation, or clear a stale request, by dropping the log row. */
app.post('/api/schedule/restore', async (req, res) => {
  try {
    if (!SCHEDULERS.includes(String(req.body.email || '').toLowerCase().trim()))
      return res.status(403).json({ error: 'Only schedulers can restore a class.' });
    await deleteRow(CURRICULUM, 'Shift Changes', Number(req.body.row));
    await warm(true);
    res.json({ ok: true });
  } catch (e) { res.status(500).json({ error: e.message }); }
});

/** A pop-up class on one date — never touches the standing weekly grid. */
app.post('/api/schedule/oneoff', async (req, res) => {
  try {
    if (!SCHEDULERS.includes(String(req.body.email || '').toLowerCase().trim()))
      return res.status(403).json({ error: 'Only schedulers can add a class.' });
    const { date, time, klass, coach, note } = req.body;
    if (!date || !time) return res.status(400).json({ error: 'A date and a time, at minimum.' });
    await appendRow(CURRICULUM, 'Shift Changes',
      [date, time, klass || '', coach || '', coach || '', 'Added', 'Added', note || '']);
    await warm(true);
    res.json({ ok: true });
  } catch (e) { res.status(500).json({ error: e.message }); }
});

/* ----------------------------------------------------------------- events */

app.post('/api/events', async (req, res) => {
  try {
    if (!SCHEDULERS.includes(String(req.body.email || '').toLowerCase().trim()))
      return res.status(403).json({ error: 'Only schedulers can add events.' });
    const { date, time, title, location } = req.body;
    if (!date || !title) return res.status(400).json({ error: 'A date and a name, at minimum.' });
    const kind = ['Event', 'Meeting', 'Closed'].includes(req.body.kind) ? req.body.kind : 'Event';
    const who = Array.isArray(req.body.who) ? req.body.who.join(', ') : String(req.body.who || '');
    await appendRow(CURRICULUM, 'Events',
      [date, time || '', title, who, location || '', kind]);
    await warm(true);
    res.json({ ok: true });
  } catch (e) { res.status(500).json({ error: e.message }); }
});

app.post('/api/events/delete', async (req, res) => {
  try {
    if (!SCHEDULERS.includes(String(req.body.email || '').toLowerCase().trim()))
      return res.status(403).json({ error: 'Only schedulers can remove events.' });
    await deleteRow(CURRICULUM, 'Events', Number(req.body.row));
    await warm(true);
    res.json({ ok: true });
  } catch (e) { res.status(500).json({ error: e.message }); }
});

/* ------------------------------------------------------------------ swaps */

/**
 * Two different transactions. A cover is an open offer to everyone; a trade is
 * aimed at one person. They notify different people and resolve differently,
 * so they're separate rather than one ambiguous button.
 */
app.post('/api/swap', async (req, res) => {
  try {
    await warm();
    const email = String(req.body.email || '').toLowerCase().trim();
    const me = (cache.staff || []).find(s => s.email === email);
    if (!me) return res.status(403).json({ error: 'Finish setup first so people know who is asking.' });

    const { date, time, klass, note } = req.body;
    const type = req.body.type === 'trade' ? 'trade' : 'cover';
    if (!date || !time) return res.status(400).json({ error: 'Pick a shift first.' });

    const target = type === 'trade' ? String(req.body.target || '').trim() : '';
    if (type === 'trade' && !target) return res.status(400).json({ error: 'Who are you asking?' });

    const dupe = (cache.changes || []).find(c =>
      c.date === date && c.time === time && c.klass === klass && /^(open|pending)$/i.test(c.status));
    if (dupe) return res.status(409).json({ error: 'There is already an open request on that shift.' });

    await appendRow(CURRICULUM, 'Shift Changes',
      [date, time, klass, me.name, target, type === 'trade' ? 'Trade' : 'Cover',
       type === 'trade' ? 'Pending' : 'Open', String(note || '')],
      {
        subject: `[Gauntlet] ${me.name} needs ${date} ${time} ${klass} covered`,
        body: `${me.name} asked for a ${type} on ${date} at ${time} (${klass}).` +
              (target ? `\nAimed at: ${target}` : '\nOpen to anyone.') +
              (note ? `\n\n"${note}"` : ''),
      });
    await warm(true);
    res.json({ ok: true });
  } catch (e) {
    console.error(e); res.status(500).json({ error: e.message });
  }
});

/** Whoever taps first takes it. The re-read is what stops two people claiming one shift. */
app.post('/api/swap/accept', async (req, res) => {
  try {
    const email = String(req.body.email || '').toLowerCase().trim();
    await warm(true);
    const me = (cache.staff || []).find(s => s.email === email);
    if (!me) return res.status(403).json({ error: 'Finish setup first.' });

    const change = (cache.changes || []).find(c => c.row === Number(req.body.row));
    if (!change) return res.status(404).json({ error: 'That request is gone.' });
    if (!/^(open|pending)$/i.test(change.status))
      return res.status(409).json({ error: `Already ${change.status.toLowerCase()} — somebody beat you to it.` });
    if (change.from === me.name) return res.status(400).json({ error: 'That is your own request.' });

    await updateRange(CURRICULUM, 'Shift Changes', `E${change.row}:G${change.row}`,
      [[me.name, change.type, change.type.toLowerCase() === 'trade' ? 'Accepted' : 'Filled']]);
    await appendRow(CURRICULUM, 'Requests',
      [new Date().toLocaleString('en-US'), 'Swap filled', me.name,
       `${me.name} took ${change.from}'s ${change.date} ${change.time} ${change.klass}`, 'Closed'],
      {
        subject: `[Gauntlet] ${me.name} is covering ${change.date} ${change.time}`,
        body: `${me.name} accepted ${change.from}'s ${change.klass} shift on ${change.date} at ${change.time}.`,
      });
    await warm(true);
    res.json({ ok: true });
  } catch (e) {
    console.error(e); res.status(500).json({ error: e.message });
  }
});

/* ------------------------------------------------- members (Mariana Tek) */

/**
 * Who's booked into each class that day. Member names are the one thing in
 * this app that isn't the gym's own content, so the route only answers to an
 * email that's on the Staff tab. That's the same typed-email check as
 * everything else here — weak until Cloudflare Access is in front of it.
 */
const isStaff = email => (cache.staff || []).some(s => s.email === email);

app.get('/api/members', async (req, res) => {
  try {
    if (!mariana.enabled()) return res.json({ enabled: false });
    const email = String(req.query.email || '').toLowerCase().trim();
    await warm();
    if (!isStaff(email)) return res.status(403).json({ error: 'Register as staff to see member rosters.' });
    const date = ISO.test(req.query.date || '') ? req.query.date : gymToday();
    res.json({ enabled: true, ...(await mariana.day(date, { fresh: req.query.fresh === '1' })) });
  } catch (e) {
    console.error('members:', e.message);
    res.status(424).json({ error: e.message });
  }
});

/** Members booked in the coming two weeks who are about to hit 25/50/100/...
 *  classes, with the class where it lands, so there's time to prep. */
app.get('/api/milestones', async (req, res) => {
  try {
    if (!mariana.enabled()) return res.json({ enabled: false });
    const email = String(req.query.email || '').toLowerCase().trim();
    await warm();
    if (!isStaff(email)) return res.status(403).json({ error: 'Register as staff to see milestones.' });
    res.json({ enabled: true, ...(await mariana.milestones({ fresh: req.query.fresh === '1', today: gymToday() })) });
  } catch (e) {
    console.error('milestones:', e.message);
    res.status(424).json({ error: e.message });
  }
});
// The Schedule mirrors Mariana Tek; keep it fresh without anyone tapping.
if (mariana.enabled()) mariana.startScheduleSync();

// Walking two weeks of rosters is slow, so do it in the background rather
// than on a coach's first tap.
if (mariana.enabled()) {
  const refreshMiles = () => mariana.milestones({ fresh: true, today: gymToday() })
    .catch(e => console.error('milestones refresh:', e.message));
  setTimeout(refreshMiles, 15 * 1000);
  setInterval(refreshMiles, 30 * 60 * 1000);
}

/** A coach taps a booked name on a roster. Staff only; the reservation must
 *  be one the app has already shown, so this can't touch anything else. */
app.post('/api/checkin', async (req, res) => {
  try {
    if (!mariana.enabled()) return res.status(400).json({ error: 'Mariana Tek isn\'t connected.' });
    const email = String(req.body.email || '').toLowerCase().trim();
    await warm();
    if (!isStaff(email)) return res.status(403).json({ error: 'Register as staff to check members in.' });
    const me = (cache.staff || []).find(s => s.email === email);
    const r = await mariana.checkIn(req.body.rid);
    console.log(`check-in ${req.body.rid} by ${me ? me.name : email}${r.already ? ' (already in)' : ''}`);
    res.json(r);
  } catch (e) {
    console.error('checkin:', e.message);
    res.status(424).json({ error: e.message });
  }
});

/** Does "Paul Shunnarah" (Mariana Tek) name the same person as "Boulos Paul
 *  Shunnarah" (Staff tab)? Yes if every word of the shorter is in the longer. */
function sameCoach(a, b) {
  const w = x => String(x || '').toLowerCase().replace(/[^a-z\s]/g, '').split(/\s+/).filter(Boolean);
  const [s, l] = [w(a), w(b)].sort((x, y) => x.length - y.length);
  return s.length > 0 && s.every(t => l.includes(t));
}

/* ------------------------------------------------ private lesson hours */

/**
 * Each coach's standing weekly hours for private lessons: the times they
 * point new clients to. One row per coach on Master Control's "Private
 * Hours" tab, readable and fixable by hand:
 *   Coach | Email | Hours | Updated By | Updated At
 * Hours reads like "Mon 10:00-13:00; Tue 07:00-08:00, 10:00-12:00".
 * A coach sees and sets their own; schedulers and confirmers see and set
 * anyone's.
 */
const HOURS_TAB = 'Private Hours';
const HOURS_HEADERS = ['Coach', 'Email', 'Hours', 'Updated By', 'Updated At'];
const WEEK = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];
const toMin = t => { const m = String(t).match(/^(\d{1,2}):(\d{2})$/); return m ? Number(m[1]) * 60 + Number(m[2]) : NaN; };
const toHM = m => `${String(Math.floor(m / 60)).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}`;

/** { Mon: [{start:'10:00', end:'13:00'}], ... }: sorted, overlaps merged, bad ranges dropped. */
function cleanHours(h) {
  const out = {};
  for (const d of WEEK) {
    const list = (Array.isArray(h && h[d]) ? h[d] : [])
      .map(r => [toMin(r.start), toMin(r.end)])
      .filter(([a, b]) => a >= 0 && b <= 24 * 60 && a < b)
      .sort((x, y) => x[0] - y[0]);
    const merged = [];
    for (const r of list) {
      const last = merged[merged.length - 1];
      if (last && r[0] <= last[1]) last[1] = Math.max(last[1], r[1]); else merged.push([...r]);
    }
    if (merged.length) out[d] = merged.map(([a, b]) => ({ start: toHM(a), end: toHM(b) }));
  }
  return out;
}
const hoursText = h => WEEK.filter(d => h[d]).map(d => `${d} ${h[d].map(r => `${r.start}-${r.end}`).join(', ')}`).join('; ');
function parseHours(text) {
  const h = {};
  for (const part of String(text || '').split(';')) {
    const m = part.trim().match(/^([A-Za-z]{3})[a-z]*\s+(.+)$/);
    if (!m) continue;
    const d = WEEK.find(x => x.toLowerCase() === m[1].toLowerCase()); if (!d) continue;
    h[d] = m[2].split(',').map(r => r.trim().match(/^(\d{1,2}:\d{2})\s*-\s*(\d{1,2}:\d{2})$/)).filter(Boolean)
      .map(r => ({ start: r[1].padStart(5, '0'), end: r[2].padStart(5, '0') }));
  }
  return cleanHours(h);
}
async function loadHours() {
  return (await readTab(CURRICULUM, HOURS_TAB)).map((r, i) => ({
    row: i + 2, coach: cell(r, 0), email: cell(r, 1).toLowerCase(), hours: parseHours(cell(r, 2)),
    by: cell(r, 3), at: cell(r, 4),
  })).filter(x => x.email);
}

app.get('/api/private-hours', async (req, res) => {
  try {
    const email = String(req.query.email || '').toLowerCase().trim();
    await warm();
    const me = (cache.staff || []).find(s => s.email === email);
    if (!me) return res.status(403).json({ error: 'Register as staff to see private lesson hours.' });
    const all = SCHEDULERS.includes(email) || CONFIRMERS.includes(email);
    const rows = await loadHours();
    res.json({
      all, me: { name: me.name, email },
      coaches: all ? (cache.staff || []).map(s => ({ name: s.name, email: s.email })) : [{ name: me.name, email }],
      hours: rows.filter(r => all || r.email === email).map(({ row, ...r }) => r),
      // David's printed "Private & Class Schedule" (Dec 2026), offered until
      // he saves his own. Two cells had no end time: Tue "7a" is read as
      // 7-8 AM, Wed "6:30p till" as 6:30-8:30 PM.
      suggested: email === OWNER_EMAIL && !rows.some(r => r.email === email) ? {
        Mon: [{ start: '10:00', end: '13:00' }],
        Tue: [{ start: '07:00', end: '08:00' }, { start: '10:00', end: '12:00' }, { start: '13:00', end: '15:00' }],
        Wed: [{ start: '10:00', end: '13:00' }, { start: '18:30', end: '20:30' }],
        Thu: [{ start: '10:00', end: '12:00' }, { start: '13:00', end: '15:00' }],
        Fri: [{ start: '10:00', end: '12:00' }, { start: '13:00', end: '16:00' }],
        Sat: [{ start: '13:00', end: '16:00' }],
      } : null,
    });
  } catch (e) { console.error('private hours:', e.message); res.status(500).json({ error: e.message }); }
});

app.post('/api/private-hours', async (req, res) => {
  try {
    const email = String(req.body.email || '').toLowerCase().trim();
    await warm();
    const me = (cache.staff || []).find(s => s.email === email);
    if (!me) return res.status(403).json({ error: 'Register as staff to set private lesson hours.' });
    const all = SCHEDULERS.includes(email) || CONFIRMERS.includes(email);
    const forEmail = String(req.body.coachEmail || email).toLowerCase().trim();
    if (forEmail !== email && !all) return res.status(403).json({ error: 'You can only set your own hours.' });
    const coach = (cache.staff || []).find(s => s.email === forEmail);
    if (!coach) return res.status(400).json({ error: 'That coach isn\'t on the Staff tab.' });
    const hours = cleanHours(req.body.hours || {});
    const stamp = new Date().toLocaleString('en-US', { timeZone: 'America/Chicago' });
    const row = [coach.name, forEmail, hoursText(hours), me.name, stamp];
    const existing = (await loadHours()).find(r => r.email === forEmail);
    if (existing) await updateRange(CURRICULUM, HOURS_TAB, `A${existing.row}:E${existing.row}`, [row]);
    else {
      if (!(await tabNames(CURRICULUM)).includes(HOURS_TAB)) await appendRow(CURRICULUM, HOURS_TAB, HOURS_HEADERS);
      await appendRow(CURRICULUM, HOURS_TAB, row);
    }
    console.log(`private hours for ${coach.name} set by ${me.name}: ${row[2]}`);
    // Then make them the coach's appointment availability in Mariana Tek.
    // The sheet is already saved; a Mariana Tek failure is reported, not fatal.
    let mt = null;
    if (mariana.enabled()) {
      try {
        const coaches = await mariana.privateCoaches(gymToday());
        const pid = mariana.coachIdFor(coach.name, coaches, sameCoach);
        const ptype = ((coaches.find(c => String(c.pid) === String(pid)) || {}).type) || 'employee';
        mt = await mariana.pushAvailability({ pid, ptype, hours });
        if (mt.previous) console.log(`availability ${coach.name} previous:`, JSON.stringify(mt.previous));
      } catch (e) { mt = { ok: false, error: e.message }; console.error('push availability:', e.message); }
    }
    res.json({ ok: true, hours, mt });
  } catch (e) { console.error('save private hours:', e.message); res.status(424).json({ error: e.message }); }
});

/** Read-only: how Mariana Tek stores a coach's appointment availability,
 *  and what creating one requires. Groundwork for pushing these hours there. */
app.get('/api/private-hours/mt-check', async (req, res) => {
  try {
    const email = String(req.query.email || '').toLowerCase().trim();
    await warm();
    const me = (cache.staff || []).find(s => s.email === email);
    if (!me) return res.status(403).json({ error: 'Staff only.' });
    if (!mariana.enabled()) return res.json({ enabled: false });
    const coaches = await mariana.privateCoaches(gymToday());
    const pid = mariana.coachIdFor(me.name, coaches, sameCoach);
    res.json({ coach: me.name, providerId: pid || null, ...(await mariana.availabilityCheck(pid, coaches)) });
  } catch (e) { res.status(424).json({ error: e.message }); }
});

/* ------------------------------------------------- private-lesson ledger */

/**
 * The app's own record of private lessons, because Mariana Tek doesn't
 * deduct a credit when an appointment is booked or completed (hybrid
 * memberships like "8 classes + 4 privates" never touch appointments).
 * Each row grants lessons from a date; renewals add rows, corrections can be
 * negative. Left = everything granted - privates completed since the first
 * grant. Lives in Master Control as "Private Ledger" so it's readable and
 * fixable by hand.
 */
const LEDGER_TAB = 'Private Ledger';
const LEDGER_HEADERS = ['Member ID', 'Client', 'Lessons', 'Since', 'Set By', 'Set At', 'Note'];
let ledgerCache = { at: 0, rows: [] };

async function loadLedger(force = false) {
  if (!force && Date.now() - ledgerCache.at < 60 * 1000) return ledgerCache.rows;
  const rows = (await readTab(CURRICULUM, LEDGER_TAB)).map((r, i) => ({
    row: i + 2, uid: cell(r, 0), client: cell(r, 1), lessons: Number(cell(r, 2)) || 0,
    since: normDate(cell(r, 3)), by: cell(r, 4), at: cell(r, 5), note: cell(r, 6),
  })).filter(x => x.uid && x.lessons);
  ledgerCache = { at: Date.now(), rows };
  return rows;
}
/** Sheets hands back dates as "11/1/2026" or "2026-11-01"; normalize. */
function normDate(v) {
  const s = String(v || '').trim();
  if (/^\d{4}-\d{2}-\d{2}/.test(s)) return s.slice(0, 10);
  const m = s.match(/^(\d{1,2})\/(\d{1,2})\/(\d{2,4})$/);
  if (m) return `${m[3].length === 2 ? '20' + m[3] : m[3]}-${m[1].padStart(2, '0')}-${m[2].padStart(2, '0')}`;
  const d = new Date(s); return isNaN(d) ? '' : d.toISOString().slice(0, 10);
}
/** The bridge only adds headers for tabs it knows; write them ourselves once. */
async function appendLedger(row) {
  const tabs = await tabNames(CURRICULUM);
  if (!tabs.includes(LEDGER_TAB)) await appendRow(CURRICULUM, LEDGER_TAB, LEDGER_HEADERS);
  await appendRow(CURRICULUM, LEDGER_TAB, row);
  ledgerCache.at = 0;
}

/** Fold ledger grants into the Privates clients; strips server-only fields. */
async function withLedger(d) {
  let ledger = [];
  try { ledger = await loadLedger(); } catch (e) { console.error('ledger:', e.message); }
  const byUid = new Map();
  for (const g of ledger) { if (!byUid.has(g.uid)) byUid.set(g.uid, []); byUid.get(g.uid).push(g); }

  const clients = d.clients.map(c => {
    const grants = byUid.get(String(c.uid)) || [];
    byUid.delete(String(c.uid));
    return ledgerize(c, grants, d.low);
  });
  // Clients granted lessons who have no privates booked in the window yet.
  for (const [uid, grants] of byUid) {
    clients.push(ledgerize({
      uid, cid: mariana.tokenFor(uid), name: grants[0].client || 'Client', coaches: [],
      lastLesson: null, nextLesson: null, upcoming: 0, booked: 0, lessonLog: [],
      left: null, expires: null, renew: false, expiringSoon: false,
    }, grants, d.low));
  }
  clients.sort((a, b) => (b.expiringSoon - a.expiringSoon) || (b.renew - a.renew) ||
    ((a.left ?? 99) - (b.left ?? 99)) || a.name.localeCompare(b.name));
  return { ...d, clients };
}

function ledgerize(c, grants, low) {
  const { uid, lessonLog, ...pub } = c;
  if (!grants.length) return { ...pub, source: 'pack' };
  const since = grants.map(g => g.since).filter(Boolean).sort()[0] || '0000-00-00';
  const granted = grants.reduce((n, g) => n + g.lessons, 0);
  const done = (lessonLog || []).filter(l => !l.upcoming && l.date >= since).length;
  const booked = (lessonLog || []).filter(l => l.upcoming).length;
  const left = granted - done;
  return {
    ...pub, source: 'ledger', granted, since, done, booked, left,
    toBook: Math.max(0, left - booked), renew: left <= low,
    grants: grants.map(g => ({ lessons: g.lessons, since: g.since, by: g.by, note: g.note })),
  };
}

/** Grant (or correct) a client's private lessons. Schedulers for anyone;
 *  a coach for clients they teach. */
app.post('/api/privates/grant', async (req, res) => {
  try {
    if (!mariana.enabled()) return res.status(400).json({ error: 'Mariana Tek isn\'t connected.' });
    const email = String(req.body.email || '').toLowerCase().trim();
    await warm();
    const me = (cache.staff || []).find(s => s.email === email);
    if (!me) return res.status(403).json({ error: 'Register as staff to set lessons.' });
    const lessons = Math.trunc(Number(req.body.lessons));
    if (!lessons || Math.abs(lessons) > 100) return res.status(400).json({ error: 'Enter a number of lessons (use a minus sign to take some away).' });
    const since = /^\d{4}-\d{2}-\d{2}$/.test(req.body.since || '') ? req.body.since : gymToday();
    const uid = mariana.uidForToken(req.body.cid);
    if (!uid) return res.status(400).json({ error: 'That client isn\'t on the current list. Refresh Privates and try again.' });
    const d = await mariana.privates({ today: gymToday() });
    const client = d.clients.find(c => String(c.uid) === String(uid));
    const all = SCHEDULERS.includes(email) || CONFIRMERS.includes(email);
    if (!all && !(client && client.coaches.some(n => sameCoach(n, me.name)))) {
      return res.status(403).json({ error: 'Only a scheduler or this client\'s coach can change their lessons.' });
    }
    const name = client ? client.name : await mariana.clientName(uid);
    await appendLedger([String(uid), name, lessons, since, me.name,
      new Date().toLocaleString('en-US', { timeZone: 'America/Chicago' }), String(req.body.note || '').slice(0, 200)]);
    console.log(`ledger: ${lessons > 0 ? '+' : ''}${lessons} for ${name} from ${since} by ${me.name}`);
    res.json({ ok: true });
  } catch (e) {
    console.error('grant:', e.message);
    res.status(424).json({ error: e.message });
  }
});

/** Look up members by name or email (Mariana Tek), with their private
 *  lesson credits, to book someone who hasn't had a private yet. */
app.get('/api/members/search', async (req, res) => {
  try {
    const email = String(req.query.email || '').toLowerCase().trim();
    await warm();
    if (!(cache.staff || []).some(s => s.email === email)) return res.status(403).json({ error: 'Register as staff to search members.' });
    if (!mariana.enabled()) return res.json({ enabled: false, results: [] });
    res.json({ enabled: true, ...mariana.searchMembers(req.query.q) });
  } catch (e) { console.error('member search:', e.message); res.status(424).json({ error: e.message }); }
});

/** One member's card: memberships, credits, classes, photo. Staff only. */
app.get('/api/members/card', async (req, res) => {
  try {
    const email = String(req.query.email || '').toLowerCase().trim();
    await warm();
    if (!(cache.staff || []).some(s => s.email === email)) return res.status(403).json({ error: 'Staff only.' });
    if (!mariana.enabled()) return res.status(424).json({ error: 'Mariana Tek isn\'t connected.' });
    res.json(await mariana.memberCard(req.query.cid));
  } catch (e) { console.error('member card:', e.message); res.status(424).json({ error: e.message }); }
});

/** Set a member's Mariana Tek profile photo from the phone's camera. */
app.post('/api/members/photo', async (req, res) => {
  try {
    const email = String(req.body.email || '').toLowerCase().trim();
    await warm();
    const me = (cache.staff || []).find(s => s.email === email);
    if (!me) return res.status(403).json({ error: 'Staff only.' });
    const r = await mariana.setMemberPhoto(req.body.cid, req.body.image);
    console.log(`member photo set by ${me.name}`);
    res.json(r);
  } catch (e) { console.error('member photo:', e.message); res.status(424).json({ error: e.message, code: e.code || null }); }
});

/** Private Lesson credits for the members a search is showing. */
app.get('/api/members/packs', async (req, res) => {
  try {
    const email = String(req.query.email || '').toLowerCase().trim();
    await warm();
    if (!(cache.staff || []).some(s => s.email === email)) return res.status(403).json({ error: 'Staff only.' });
    res.json({ packs: await mariana.packsFor(String(req.query.cids || '').split(',').filter(Boolean)) });
  } catch (e) { res.status(424).json({ error: e.message }); }
});

/** Private-lesson clients, upcoming privates and pack balances, from Mariana
 *  Tek Appointments. Coaches see their own clients and lessons; schedulers
 *  and confirmers see everyone's. */
app.get('/api/privates', async (req, res) => {
  try {
    if (!mariana.enabled()) return res.json({ enabled: false });
    const email = String(req.query.email || '').toLowerCase().trim();
    await warm();
    const me = (cache.staff || []).find(s => s.email === email);
    if (!me) return res.status(403).json({ error: 'Register as staff to see private lessons.' });
    const all = SCHEDULERS.includes(email) || CONFIRMERS.includes(email);
    if (req.query.fresh === '1') ledgerCache.at = 0;
    const d = await withLedger(await mariana.privates({ fresh: req.query.fresh === '1', today: gymToday() }));
    const myPid = mariana.coachIdFor(me.name, d.coaches, sameCoach);
    const anyCoachKnown = d.clients.some(c => c.coaches.length);
    const mine = n => sameCoach(n, me.name);
    const scoped = !all && anyCoachKnown;
    res.json({
      enabled: true, ...d,
      clients: scoped ? d.clients.filter(c => c.coaches.some(mine)) : d.clients,
      upcoming: scoped ? d.upcoming.filter(u => u.coaches.some(mine)) : d.upcoming,
      today: (d.today || []).filter(u => !scoped || u.coaches.some(mine)),
      // Coaches book their own privates; schedulers pick any coach.
      coaches: all ? d.coaches : d.coaches.filter(c => c.pid === myPid),
      myPid,
      scope: all ? 'all' : anyCoachKnown ? 'mine' : 'all-unknown-coach',
    });
  } catch (e) {
    console.error('privates:', e.message);
    res.status(424).json({ error: e.message });
  }
});

/** Book a private: client, date, start time, coach. Coaches can only book
 *  themselves; schedulers can book any coach on the service. */
app.post('/api/privates/book', async (req, res) => {
  try {
    if (!mariana.enabled()) return res.status(400).json({ error: 'Mariana Tek isn\'t connected.' });
    const email = String(req.body.email || '').toLowerCase().trim();
    await warm();
    const me = (cache.staff || []).find(s => s.email === email);
    if (!me) return res.status(403).json({ error: 'Register as staff to book privates.' });
    const all = SCHEDULERS.includes(email) || CONFIRMERS.includes(email);
    const t0 = Date.now();
    const coaches = await mariana.privateCoaches(gymToday());   // cheap; not the full Privates rebuild
    console.log(`book private: coaches in ${Date.now() - t0}ms`);
    const myPid = mariana.coachIdFor(me.name, coaches, sameCoach);
    const pid = String(req.body.pid || myPid || '');
    if (!all && pid !== String(myPid)) {
      return res.status(403).json({ error: myPid ? 'You can only book your own privates.' :
        'Your name on the Staff tab doesn\'t match a coach on the private-lesson service in Mariana Tek.' });
    }
    if (String(req.body.date || '') < gymToday()) return res.status(400).json({ error: 'That date has passed.' });
    const force = req.body.force === true;
    const r = await mariana.bookPrivate({ cid: req.body.cid, date: req.body.date, time: req.body.time, pid, serviceId: req.body.serviceId, force });
    console.log(`private booked ${req.body.date} ${req.body.time} coach ${pid} by ${me.name}${force ? ' (override)' : ''}`);
    res.json(r);
  } catch (e) {
    console.error('book private:', e.message);
    if (e.conflict) return res.status(409).json({ error: e.message, conflict: true, codes: e.codes });
    res.status(424).json({ error: e.message });
  }
});

/* ------------------------------------------------------------ time clock */

/**
 * Coaches clock in and out from the app, straight into Mariana Tek's Time
 * Clock, tagged Coaching / Private Lesson / Admin (Mariana Tek shift types),
 * which is what the payroll report splits pay rates on. A coach can only
 * clock themselves: the employee is looked up server-side from their Staff
 * tab name, never taken from the phone.
 */
const mondayIso = () => mondayOf(gymToday());

/**
 * Arrive-early / stay-late defaults for "confirm I taught it": the form opens
 * at class start minus PRE and class end plus POST, and the coach tweaks.
 * MAX_EARLY / MAX_LATE bound how far a logged shift may stretch past the
 * class itself, so a confirm can't become an open-ended timesheet entry.
 */
const PRE = { coaching: Number(process.env.CLASS_PRE_MINUTES || 30), private: Number(process.env.PRIVATE_PRE_MINUTES || 30) };
const POST = { coaching: Number(process.env.CLASS_POST_MINUTES || 15), private: Number(process.env.PRIVATE_POST_MINUTES || 15) };
const MAX_EARLY = Number(process.env.LOG_MAX_EARLY_MINUTES || 90);
const MAX_LATE = Number(process.env.LOG_MAX_LATE_MINUTES || 90);
const hhmm = m => `${String(Math.floor(m / 60)).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}`;
const clamp = m => Math.max(0, Math.min(1439, m));

/** What a coach taught (or will) on `date`: their classes and privates,
 *  each with suggested in/out times and whether it's already on the clock. */
async function myDay(me, date = gymToday(), { withShifts = true, shifts: given = null } = {}) {
  const live = await liveDays(date, date);
  const classes = markMine(live.days[date] || [], me)
    .filter(x => x.mine && !x.cancelled && !x.closed)
    .map(x => {
      const start = x.mins != null ? x.mins : mins(x.time);
      const end = x.endMins != null ? x.endMins : start + 60;
      return { category: 'coaching', time: x.time, endTime: x.endTime || null, startMins: start, endMins: end,
               label: `${x.time} ${x.klass || 'Class'}`.trim() };
    });
  let privates = [];
  try {
    const d = await mariana.privates({ today: gymToday() });
    privates = (d.lessons || []).filter(u => u.date === date && u.coaches.some(n => sameCoach(n, me.name)))
      .map(u => ({ category: 'private', time: u.time, endTime: u.endTime, startMins: u.mins, endMins: u.endMins,
                   label: `${u.time} Private: ${u.client}` }));
  } catch (e) { console.error('clock day privates:', e.message); }
  const items = [...classes, ...privates].sort((a, b) => a.startMins - b.startMins).map(it => ({
    ...it, date, key: `${date}|${it.label}`,
    suggestIn: hhmm(clamp(it.startMins - PRE[it.category])), suggestOut: hhmm(clamp(it.endMins + POST[it.category])),
    earliest: hhmm(clamp(it.startMins - MAX_EARLY)), latest: hhmm(clamp(it.endMins + MAX_LATE)),
  }));
  if (withShifts && mariana.enabled()) {
    try {
      const shifts = given || await mariana.shiftsOn(me, sameCoach, date) || [];
      for (const it of items) {
        // Any shift overlapping the class counts: a live clock-in covers it too.
        const hit = shifts.find(sh => sh.start < it.endMins && sh.end > it.startMins);
        if (hit) it.logged = { in: hit.in, out: hit.out, open: hit.open };
      }
    } catch (e) { console.error('clock day shifts:', e.message); }
  }
  return items;
}

async function clockMe(req, res) {
  if (!mariana.enabled()) { res.status(400).json({ error: 'Mariana Tek isn\'t connected.' }); return null; }
  const email = String(req.body.email || req.query.email || '').toLowerCase().trim();
  await warm();
  const me = (cache.staff || []).find(s => s.email === email);
  if (!me) { res.status(403).json({ error: 'Register as staff to use the time clock.' }); return null; }
  return me;
}

app.get('/api/clock', async (req, res) => {
  try {
    const me = await clockMe(req, res); if (!me) return;
    const [status, day] = await Promise.all([
      mariana.clockStatus(me, sameCoach, mondayIso()),
      myDay(me, gymToday()),
    ]);
    res.json({ enabled: true, today: gymToday(), ...status, day });
  } catch (e) {
    console.error('clock:', e.message);
    res.status(424).json({ error: e.message });
  }
});

app.post('/api/clock/in', async (req, res) => {
  try {
    const me = await clockMe(req, res); if (!me) return;
    const r = await mariana.clockIn(me, sameCoach, { category: req.body.category, note: req.body.note });
    console.log(`clock in ${me.name} · ${r.type}${req.body.note ? ' · ' + req.body.note : ''}${r.switched ? ' (switched)' : ''}`);
    res.json(r);
  } catch (e) {
    console.error('clock in:', e.message);
    res.status(424).json({ error: e.message });
  }
});

app.post('/api/clock/out', async (req, res) => {
  try {
    const me = await clockMe(req, res); if (!me) return;
    const r = await mariana.clockOut(me, sameCoach);
    console.log(`clock out ${me.name}`);
    res.json(r);
  } catch (e) {
    console.error('clock out:', e.message);
    res.status(424).json({ error: e.message });
  }
});

/** A coach's classes and privates on any date, with logged status. */
app.get('/api/clock/day', async (req, res) => {
  try {
    const me = await clockMe(req, res); if (!me) return;
    const date = ISO.test(req.query.date || '') ? req.query.date : gymToday();
    const shifts = await mariana.shiftsOn(me, sameCoach, date).catch(() => null) || [];
    res.json({ date, items: await myDay(me, date, { shifts }), shifts,
               earliestDate: addDays(gymToday(), -LOG_DAYS_BACK) });
  } catch (e) {
    console.error('clock day:', e.message);
    res.status(424).json({ error: e.message });
  }
});

/** How far back a coach may fill in missed time. Past this, Kendall adds it. */
const LOG_DAYS_BACK = Number(process.env.LOG_MAX_DAYS_BACK || 31);
const FREE_MAX_MINUTES = Number(process.env.LOG_MAX_FREE_MINUTES || 12 * 60);
const gymNowMins = () => mins(new Intl.DateTimeFormat('en-US', { timeZone: 'America/Chicago', hour: 'numeric', minute: '2-digit' })
  .format(new Date()).replace(/[  ]/g, ' '));
const CATS = ['coaching', 'private', 'admin'];

/**
 * Your classes and privates over the last `days` days (default 14) that
 * aren't on your timesheet yet: the catch-up list. One schedule read and one
 * shift read for the whole span.
 */
app.get('/api/clock/missed', async (req, res) => {
  try {
    const me = await clockMe(req, res); if (!me) return;
    const today = gymToday();
    const days = Math.max(1, Math.min(LOG_DAYS_BACK, Number(req.query.days) || 14));
    const from = addDays(today, -days);
    await liveDays(from, today);                    // one range read, then every day below is cached
    const shifts = await mariana.shiftsSince(me, sameCoach, from);
    if (shifts == null) return res.json({ from, items: [], empKnown: false });
    const nowM = gymNowMins();
    const items = [];
    for (let d = from; d <= today; d = addDays(d, 1)) {
      const list = await myDay(me, d, { shifts: shifts.filter(x => x.date === d) });
      items.push(...list.filter(it => !it.logged && (d < today || it.startMins <= nowM)));
    }
    res.json({ from, days, items });
  } catch (e) {
    console.error('clock missed:', e.message);
    res.status(424).json({ error: e.message });
  }
});

/**
 * Record time with the coach's own in/out, any day in the last LOG_DAYS_BACK.
 *  - With a `key`: one of their classes/privates that day. Type of work
 *    defaults to the item's but can be changed; times stay within
 *    MAX_EARLY/MAX_LATE of it.
 *  - Without: other time (admin, an extra private). Needs a note saying what
 *    it was, and runs at most FREE_MAX_MINUTES.
 * Never in the future, never overlapping time already on their sheet.
 */
app.post('/api/clock/log', async (req, res) => {
  try {
    const me = await clockMe(req, res); if (!me) return;
    const { key, start, end } = req.body;
    const date = String(req.body.date || '');
    const today = gymToday();
    if (!ISO.test(date)) return res.status(400).json({ error: 'Pick a date.' });
    if (date > today) return res.status(400).json({ error: 'That hasn\'t happened yet.' });
    if (date < addDays(today, -LOG_DAYS_BACK)) return res.status(400).json({ error: `The app can fill in the last ${LOG_DAYS_BACK} days. For older time, ask Kendall to add it in Mariana Tek.` });
    const tm = v => { const m = String(v || '').match(/^(\d{1,2}):(\d{2})$/); return m ? Number(m[1]) * 60 + Number(m[2]) : null; };
    const a = tm(start), b = tm(end);
    if (a == null || b == null) return res.status(400).json({ error: 'Set both times.' });
    if (b <= a) return res.status(400).json({ error: 'Clock-out has to be after clock-in.' });
    const userNote = String(req.body.note || '').trim().slice(0, 140);
    let category = CATS.includes(req.body.category) ? req.body.category : null;
    const nowM = gymNowMins();
    if (date === today && b > nowM + 5) return res.status(400).json({ error: 'Clock-out is later than now. Set it to when you left, or clock in live instead.' });

    let label = '';
    if (key) {
      const it = (await myDay(me, date)).find(x => x.key === key);
      if (!it) return res.status(403).json({ error: 'That class isn\'t one of yours on that day in Mariana Tek. Refresh and try again.' });
      if (it.logged) return res.status(409).json({ error: `Already on your timesheet: ${it.logged.in}–${it.logged.out || 'now'}.` });
      if (a < it.startMins - MAX_EARLY || b > it.endMins + MAX_LATE)
        return res.status(400).json({ error: `Time on a ${it.category === 'private' ? 'lesson' : 'class'} can start ${MAX_EARLY} minutes before it and end ${MAX_LATE} after. For time outside that, use "Log other time" up top.` });
      if (date === today && it.startMins > nowM) return res.status(400).json({ error: 'That one hasn\'t started yet. Clock in live, or log it once it\'s done.' });
      category = category || it.category;
      label = it.label;
    } else {
      if (!category) return res.status(400).json({ error: 'Pick the type of work.' });
      if (userNote.length < 3) return res.status(400).json({ error: 'Add a note saying what the time was for.' });
      if (b - a > FREE_MAX_MINUTES) return res.status(400).json({ error: `That's over ${FREE_MAX_MINUTES / 60} hours. Split it, or ask Kendall.` });
    }

    const shifts = await mariana.shiftsOn(me, sameCoach, date) || [];
    const clash = shifts.find(sh => sh.start < b && sh.end > a);
    if (clash) return res.status(409).json({ error: `That overlaps time already on your sheet (${clash.in}–${clash.out || 'now'}). Adjust the times.` });

    const note = [label, userNote].filter(Boolean).join(' · ') + ' · logged in app';
    const r = await mariana.logShift(me, sameCoach, { category, date, start: hhmm(a), end: hhmm(b), note });
    console.log(`logged ${me.name} ${date} ${hhmm(a)}-${hhmm(b)} ${category} ${note}${r.patched ? ' (patched)' : ''}`);
    res.json(r);
  } catch (e) {
    console.error('clock log:', e.message);
    res.status(424).json({ error: e.message });
  }
});

/** Shift type names and record field names, no values. Any registered coach,
 *  since it only shows their own match and the gym's category names. */
app.get('/api/clock/probe', async (req, res) => {
  try {
    const me = await clockMe(req, res); if (!me) return;
    res.json(await mariana.probeClock(me, sameCoach));
  } catch (e) { res.status(424).json({ error: e.message }); }
});

/** Field names only, for wiring up against the live API. Schedulers only. */
/** Read-only: what Mariana Tek lets this key do with credits and bookings. */
app.get('/api/privates/credit-probe', async (req, res) => {
  const email = String(req.query.email || '').toLowerCase().trim();
  await warm();
  if (!(cache.staff || []).some(s => s.email === email)) return res.status(403).json({ error: 'Staff only.' });
  if (!mariana.enabled()) return res.json({ enabled: false });
  res.json(await mariana.probeCredits());
});

/** Dry run of a credit deduction on the OWNER's own account. Writes nothing. */
const OWNER_EMAIL = String(process.env.OWNER_EMAIL || 'dangerdave1914@gmail.com').toLowerCase();
app.get('/api/privates/credit-test', async (req, res) => {
  const email = String(req.query.email || '').toLowerCase().trim();
  if (email !== OWNER_EMAIL) return res.status(403).json({ error: 'Owner only.' });
  if (!mariana.enabled()) return res.json({ enabled: false });
  try { res.json(await mariana.creditTestDry(email)); }
  catch (e) { res.status(424).json({ error: e.message }); }
});

app.get('/api/members/probe', async (req, res) => {
  const email = String(req.query.email || '').toLowerCase().trim();
  if (!SCHEDULERS.includes(email) && !CONFIRMERS.includes(email)) return res.status(403).json({ error: 'forbidden' });
  if (!mariana.enabled()) return res.json({ enabled: false, hint: 'Set MT_API_KEY in App Platform, then redeploy.' });
  res.json(await mariana.probe(ISO.test(req.query.date || '') ? req.query.date : gymToday()));
});

/* ---------------------------------------------------------- TV on demand
 * Any Canva workout from the Programming sheet can be put on the TV right
 * now, outside class times. The TV casts /tv.html from this app (not the
 * Worker directly): it shows the Worker's lobby page as usual and switches to
 * an on-demand workout within seconds when one is set, then back on its own.
 * The setting is saved in the Settings tab so a restart doesn't drop it. */
const MONTH_RE = /^\s*(January|February|March|April|May|June|July|August|September|October|November|December)\b/i;
const ONDEMAND_KEY = 'TV on demand';
let onDemand;   // undefined until loaded from Settings; null = schedule
function currentOnDemand() {
  if (!onDemand) return null;
  if (onDemand.until && Date.now() > Date.parse(onDemand.until)) return null;
  return onDemand;
}
/* DigitalOcean can run more than one copy of this app at once, and each copy
 * has its own memory. So the Settings tab is the one source of truth: every
 * copy re-reads the choice at most every 8 seconds, and a change is written
 * there before the app says "done". Two copies can never show two workouts. */
const odSync = { at: 0, ok: false, p: null };
function syncOnDemand() {
  if (Date.now() - odSync.at < 8000) return Promise.resolve();
  if (odSync.p) return odSync.p;
  odSync.p = (async () => {
    try {
      const rows = await Promise.race([grid(PROGRAMMING, SETTINGS_TAB),
        new Promise((_, rej) => setTimeout(() => rej(new Error('sheet slow')), 4000))]);
      const row = rows.find((r, i) => i > 0 && String(r[0]).trim() === ONDEMAND_KEY);
      const raw = row ? String(row[1] || '').trim() : '';
      try { onDemand = raw ? JSON.parse(raw) : null; } catch { onDemand = null; }
      odSync.ok = true;
    } catch (e) { /* keep what we have; the TV treats "unknown" as "no change" */ }
    finally { odSync.at = Date.now(); odSync.p = null; }
  })();
  return odSync.p;
}
async function saveOnDemand(v) {
  await writeSetting(ONDEMAND_KEY, v ? JSON.stringify(v) : '');
  onDemand = v; odSync.at = Date.now(); odSync.ok = true;
}
/** "https://www.canva.com/design/ID/KEY/view 2" -> the embed URL for page 2. */
function canvaEmbed(cell) {
  const m = String(cell || '').match(/(https:\/\/www\.canva\.com\/design\/[^\s?#]+)\S*(?:\s+(\d+))?/);
  if (!m) return null;
  const base = m[1].replace(/[.,;:)\]]+$/, '').replace(/(\/(edit|view)\.?)+$/i, '') + '/view';
  const page = m[2] || (String(cell).match(/#(\d+)/) || [])[1] || '';
  return { url: m[1], page, embed: base + '?embed' + (page ? '#' + page : '') };
}

/** Any link a coach pastes -> something a TV can show full screen.
 *  YouTube, Google Slides/Drive and Canva get their player links; any other
 *  https page is shown as it is (some sites refuse to be shown inside another
 *  page; checkFramable says so before it goes up). */
function anyEmbed(raw) {
  const u = String(raw || '').trim();
  const c = canvaEmbed(u); if (c) return { embed: c.embed, kind: 'Canva' };
  if (!/^https:\/\/[^\s]+$/i.test(u)) return null;
  let m;
  if ((m = u.match(/(?:youtube\.com\/(?:watch\?(?:.*&)?v=|live\/|shorts\/|embed\/)|youtu\.be\/)([\w-]{11})/i)))
    return { embed: `https://www.youtube.com/embed/${m[1]}?autoplay=1&mute=1&loop=1&playlist=${m[1]}&controls=0&rel=0`, kind: 'YouTube' };
  if ((m = u.match(/docs\.google\.com\/presentation\/d\/([\w-]+)/)))
    return { embed: `https://docs.google.com/presentation/d/${m[1]}/embed?start=true&loop=true&delayms=10000&rm=minimal`, kind: 'Google Slides' };
  if ((m = u.match(/drive\.google\.com\/(?:file\/d\/|open\?id=)([\w-]+)/)))
    return { embed: `https://drive.google.com/file/d/${m[1]}/preview`, kind: 'Google Drive' };
  return { embed: u, kind: 'Web page' };
}
/** Does the site allow being shown inside the TV page? Best guess from its
 *  headers; "unknown" when it can't be reached from here. */
async function checkFramable(url) {
  try {
    const r = await fetch(url, { redirect: 'follow', signal: AbortSignal.timeout(5000), headers: { 'User-Agent': 'Mozilla/5.0 GauntletCoach' } });
    const xfo = String(r.headers.get('x-frame-options') || '').toLowerCase();
    const csp = String(r.headers.get('content-security-policy') || '').toLowerCase();
    const fa = (csp.match(/frame-ancestors([^;]*)/) || [])[1];
    if (/deny|sameorigin/.test(xfo)) return 'blocked';
    if (fa !== undefined && !/\*|https:/.test(fa) && !/workers\.dev/.test(fa)) return 'blocked';
    if (!r.ok) return 'unknown';
    return 'ok';
  } catch { return 'unknown'; }
}

app.get('/api/tv/link', async (req, res) => {
  const e = anyEmbed(req.query.url);
  if (!e) return res.status(400).json({ error: 'Paste a full link that starts with https://' });
  const known = e.kind !== 'Web page';
  res.json({ ...e, framable: known ? 'ok' : await checkFramable(e.embed) });
});

let libCache = { at: 0, body: null };
async function tvLibrary(fresh) {
  if (!fresh && libCache.body && Date.now() - libCache.at < 10 * 60 * 1000) return libCache.body;
  const tabs = (await tabNames(PROGRAMMING)).filter(t => MONTH_RE.test(t));
  const grids = await Promise.all(tabs.map(t => grid(PROGRAMMING, t).catch(() => [])));
  const items = [], seen = new Set();
  tabs.forEach((tab, ti) => {
    const series = (tab.split(/\s+-\s+/)[1] || '').trim() || tab;
    let week = '', blk = {};
    const flush = () => {
      (blk['TV Link'] || []).forEach((cell, i) => {
        const c = canvaEmbed(cell); if (!c || seen.has(c.embed)) return;
        seen.add(c.embed);
        const sec = (blk.Section || [])[i] || '';
        const day = (sec.match(/^\s*(\w+day)/i) || [])[1] || ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday'][i] || '';
        items.push({
          id: c.embed, embed: c.embed, page: c.page, tab, series, week,
          day, date: (sec.match(/(\d{1,2}\/\d{1,2})/) || [])[1] || '',
          focus: sec.replace(/^\s*\w+day\s*(\d{1,2}\/\d{1,2})?\s*/i, '').replace(/\s+/g, ' ').trim(),
          name: ((blk['Workout Name'] || [])[i] || '').trim() || `${series} ${week} ${day}`.trim(),
          warmup: ((blk['Warm-Up'] || [])[i] || '').trim(),
          workout: ((blk['Main Workout / Flow'] || [])[i] || '').trim(),
          finisher: ((blk.Finisher || [])[i] || '').trim(),
          order: ti * 1000 + items.length,
        });
      });
      blk = {};
    };
    for (const r of grids[ti]) {
      const a = String((r && r[0]) || '').trim();
      if (/^week\s*\d+/i.test(a)) { flush(); week = a; continue; }
      if (a) blk[a.replace(/\s+/g, ' ')] = [1, 2, 3, 4, 5].map(i => String((r && r[i]) || ''));
    }
    flush();
  });
  // Newest month first; inside a month, in calendar order (Week 1 Monday first).
  items.sort((x, y) => Math.floor(y.order / 1000) - Math.floor(x.order / 1000) || x.order - y.order);
  const palette = await seriesPalette();
  for (const it of items) {
    it.seriesKey = seriesKeyOf(it.tab, palette) || seriesKeyOf(it.series, palette);
    const p = palette.find(x => x.key === it.seriesKey);
    if (p) it.seriesName = p.name;
    it.category = categoryOf(it.focus, it.day);
  }
  libCache = { at: Date.now(), body: { items, tabs, palette } };
  return libCache.body;
}

app.get('/api/tv/library', async (req, res) => {
  try { res.json(await tvLibrary(!!req.query.fresh)); }
  catch (e) { res.status(500).json({ error: e.message }); }
});

/** What the TV should show right now. Public: the TV page reads it. */
app.get('/api/tv/now', async (req, res) => {
  res.set('Cache-Control', 'no-store');
  await syncOnDemand();
  // Never read the shared choice yet: say so, rather than "schedule", so the
  // TV keeps showing whatever it has instead of flickering.
  if (!odSync.ok) return res.status(503).json({ mode: 'unknown' });
  const o = currentOnDemand();
  res.json(o ? { mode: 'ondemand', embed: o.embed, label: o.label, by: o.by, until: o.until || null, at: o.at }
             : { mode: 'schedule', lobby: `${TV_URL}/lobby.html` });
});

app.post('/api/tv/now', async (req, res) => {
  try { await warm(); } catch {}
  if (!isStaff(String(req.query.email || '').toLowerCase().trim())) return res.status(403).json({ error: 'Only registered coaches can change the TV.' });
  const picked = anyEmbed(req.body.embed);
  if (!picked) return res.status(400).json({ error: 'That isn\'t a link the TV can show. Paste one that starts with https://' });
  const embed = picked.embed;
  const minutes = Number(req.body.minutes) || 0;
  const me = (cache.staff || []).find(s => s.email === String(req.query.email).toLowerCase().trim());
  try {
    await saveOnDemand({ embed, label: String(req.body.label || 'Workout').slice(0, 120), by: me ? me.name : '',
      at: new Date().toISOString(), until: minutes > 0 ? new Date(Date.now() + minutes * 60000).toISOString() : null });
  } catch (e) {
    console.error('saving TV on demand failed:', e.message);
    return res.status(502).json({ error: 'Couldn\'t save it to the sheet, so the TV won\'t switch. Try again.' });
  }
  res.json({ ok: true, now: currentOnDemand() });
});

app.delete('/api/tv/now', async (req, res) => {
  try { await warm(); } catch {}
  if (!isStaff(String(req.query.email || '').toLowerCase().trim())) return res.status(403).json({ error: 'Only registered coaches can change the TV.' });
  try { await saveOnDemand(null); }
  catch (e) {
    console.error('clearing TV on demand failed:', e.message);
    return res.status(502).json({ error: 'Couldn\'t save it to the sheet. Try Back to schedule again.' });
  }
  res.json({ ok: true });
});

/* ---------------------------------------------- admin: health and portals
 * Settings → Advanced, for ADMINS only. Every check says what's wrong in
 * plain words and links straight to the place to fix it. No secret values
 * ever leave the server: only whether each one is set and whether it works. */
const ADMINS = emails(process.env.ADMINS).length ? emails(process.env.ADMINS) : [...new Set([OWNER_EMAIL, ...ANNOUNCERS])];
function isAdmin(email) { return ADMINS.includes(String(email || '').toLowerCase().trim()); }
// Curriculum control (Combos -> Edit & deploy): changes the tower screens, so
// it checks a Google sign-in against ADMINS rather than a typed email.
require('./curriculum').mount(app, {
  allowed: () => ADMINS,
  nameFor: email => ((cache.staff || []).find(s => s.email === email) || {}).name,
  changed: () => refresh().catch(e => console.error('refresh failed', e.message)),
});
const STARTED = new Date();
const rollover = require('./rollover')({
  rpc, grid, updateRange, tabNames, sheet: PROGRAMMING, today: gymToday,
  closedDates: () => String((cache.settings || {})['Closed dates'] || '').split(/[,\s]+/).map(s => s.trim())
    .filter(Boolean).map(s => s.replace(/^(\d{1,2})\/(\d{1,2}).*$/, (_, m, d) => m.padStart(2, '0') + '/' + d.padStart(2, '0'))),
  log: m => console.log(m),
});
if (SCRIPT_URL && SCRIPT_SECRET) rollover.start();
const REPO = 'https://github.com/dangerdave1914/gauntlet---coach';
const LINKS = {
  doApp: process.env.DO_APP_URL || 'https://cloud.digitalocean.com/apps',
  quo: process.env.QUO_APP_URL || 'https://my.openphone.com',
  mt: `https://${process.env.MT_SUBDOMAIN || 'gauntletfitness'}.marianatek.com/admin`,
  appsScript: 'https://script.google.com/home',
  anthropic: 'https://console.anthropic.com/settings/keys',
  cloudflare: 'https://dash.cloudflare.com/',
  curriculum: 'https://docs.google.com/spreadsheets/d/1Bp7EJlnth2Q3pRQn0EEH9ftFNb2S_ir-NDXDxVtKZqs/edit',
  programming: 'https://docs.google.com/spreadsheets/d/156YWMbSQCeWdtu4_NY-kxvrueLfGzn3Jsv9FlHVKtu8/edit',
  figma: 'https://www.figma.com/design/nDc2bvGk0FxrNPjTb5PrMs',
};
const envFix = names => ({ label: `Set ${names} in DigitalOcean`, url: LINKS.doApp });
const within = (p, ms, what) => Promise.race([p, new Promise((_, rej) => setTimeout(() => rej(new Error(`${what} didn't answer within ${ms / 1000}s`)), ms))]);

async function healthChecks() {
  const up = Math.round((Date.now() - STARTED) / 60000);
  const check = async (name, fn) => {
    const t0 = Date.now();
    try { const r = await fn(); return { name, ms: Date.now() - t0, ...r }; }
    catch (e) { return { name, ok: false, ms: Date.now() - t0, detail: `Couldn't reach it: ${e.message}` }; }
  };
  return Promise.all([
    check('App server', async () => ({ ok: true,
      detail: `Running ${up < 120 ? up + ' min' : Math.round(up / 60) + ' h'} since the last deploy or restart · Node ${process.version}`,
      fix: { label: 'DigitalOcean: deploys and runtime logs', url: LINKS.doApp } })),
    check('Google Sheets bridge', async () => {
      if (!SCRIPT_URL || !SCRIPT_SECRET) return { ok: false, detail: 'APPS_SCRIPT_URL or APPS_SCRIPT_SECRET is missing.', fix: envFix('APPS_SCRIPT_URL / APPS_SCRIPT_SECRET') };
      const d = await within(rpc({ action: 'tabs', sheet: PROGRAMMING }), 10000, 'Apps Script');
      return { ok: true, detail: `Reading the sheets (${(d.tabs || []).length} tabs in Programming).` };
    }).then(r => r.ok ? r : { ...r, fix: r.fix || { label: 'Apps Script: check the deployment', url: LINKS.appsScript } }),
    check('Mariana Tek', async () => {
      if (!mariana.enabled()) return { ok: false, detail: 'MT_API_KEY is missing, so Members, Schedule sync and privates are off.', fix: envFix('MT_API_KEY') };
      const d = await within(mariana.day(gymToday()), 12000, 'Mariana Tek');
      const n = d && Array.isArray(d.classes) ? d.classes.length : d && Array.isArray(d.sessions) ? d.sessions.length : null;
      return { ok: true, detail: n == null ? 'Connected.' : `Connected · ${n} classes today.` };
    }).then(r => r.ok ? r : { ...r, fix: r.fix || { label: 'Mariana Tek admin', url: LINKS.mt } }),
    check('Quo (texting)', async () => {
      const key = process.env.QUO_API_KEY, from = process.env.QUO_FROM;
      if (!key || !from) return { ok: false, detail: 'QUO_API_KEY or QUO_FROM is missing, so replies can\'t send.', fix: envFix('QUO_API_KEY / QUO_FROM') };
      const r = await within(fetch('https://api.openphone.com/v1/phone-numbers', { headers: { Authorization: key } }), 8000, 'Quo');
      if (r.status === 401 || r.status === 403) return { ok: false, detail: 'Quo rejected the API key. It may have been revoked or regenerated.', fix: { label: 'Quo: Settings → API', url: LINKS.quo } };
      if (!r.ok) return { ok: false, detail: `Quo answered ${r.status}.`, fix: { label: 'Quo', url: LINKS.quo } };
      const d = await r.json().catch(() => ({}));
      const nums = (d.data || []);
      const mine = nums.find(n => n.id === from || String(n.number || n.phoneNumber || '').replace(/\D/g, '').endsWith(String(from).replace(/\D/g, '').slice(-10)));
      if (!mine) return { ok: false, detail: `The API key works, but QUO_FROM doesn't match any of the ${nums.length} number(s) on the account.`, fix: envFix('QUO_FROM') };
      const hook = process.env.QUO_WEBHOOK_SECRET ? '' : ' Webhook secret not set, so incoming texts won\'t arrive.';
      return { ok: !hook, detail: `Connected · sending from ${mine.formattedNumber || mine.number || mine.id}. If sends fail with a carrier error, check carrier registration under Settings → Trust in Quo.${hook}`,
        fix: hook ? envFix('QUO_WEBHOOK_SECRET') : { label: 'Quo: carrier registration (Trust)', url: LINKS.quo } };
    }),
    check('Texting agent (Claude)', async () => {
      const key = process.env.ANTHROPIC_API_KEY, model = process.env.AGENT_MODEL || 'claude-sonnet-5-5';
      if (!key) return { ok: false, detail: 'ANTHROPIC_API_KEY is missing, so texts arrive without drafts.', fix: envFix('ANTHROPIC_API_KEY') };
      const r = await within(fetch(`https://api.anthropic.com/v1/models/${encodeURIComponent(model)}`, { headers: { 'x-api-key': key, 'anthropic-version': '2023-06-01' } }), 8000, 'Anthropic');
      if (r.status === 401) return { ok: false, detail: 'The Anthropic key was rejected.', fix: { label: 'Anthropic console: API keys', url: LINKS.anthropic } };
      if (r.status === 404) return { ok: false, detail: `The model "${model}" doesn't exist or isn't available to this key.`, fix: envFix('AGENT_MODEL') };
      if (!r.ok) return { ok: false, detail: `Anthropic answered ${r.status}.`, fix: { label: 'Anthropic console', url: LINKS.anthropic } };
      const kb = (() => { try { return require('fs').statSync(path.join(__dirname, 'agent', 'knowledge.md')).size; } catch { return 0; } })();
      return { ok: kb > 0, detail: `Model ${model} · knowledge base ${kb ? Math.round(kb / 1024) + ' KB loaded' : 'MISSING'}.`,
        fix: { label: 'Edit the knowledge base on GitHub', url: `${REPO}/blob/main/agent/knowledge.md` } };
    }),
    check('Next month\'s programming', async () => {
      const st = await within(rollover.status(), 10000, 'The sheet');
      const lr = st.last && st.last.result;
      if (lr && !lr.ok) return { ok: false, detail: lr.detail, fix: { label: 'Programming sheet', url: LINKS.programming } };
      if (st.existing) {
        const g = await within(grid(PROGRAMMING, st.existing), 10000, 'The sheet');
        const links = g.filter(r => /^tv link$/i.test(String(r[0] || '').trim()));
        const total = links.length * 5, filled = links.reduce((n, r) => n + r.slice(1, 6).filter(c => String(c || '').trim()).length, 0);
        return { ok: true, detail: `${st.existing} is built · TV links filled for ${filled} of ${total} days.`,
          fix: { label: `Open ${st.existing}`, url: LINKS.programming } };
      }
      if (st.due) return { ok: false, detail: `${st.target} should exist by now but doesn't. ${!st.source ? `There's no ${st.sourceMonth} tab to copy it from.` : 'Use Build it now below.'}`,
        fix: { label: 'Programming sheet', url: LINKS.programming } };
      return { ok: true, detail: `${st.target} builds itself on ${st.buildOn} from ${st.source || st.sourceMonth + ' (tab missing!)'}.`,
        fix: { label: 'Programming sheet', url: LINKS.programming } };
    }),
    check('Lobby TV', async () => {
      const r = await within(fetch(TV_URL, { method: 'GET' }), 8000, 'The TV Worker');
      return r.status < 500 ? { ok: true, detail: `Worker answering at ${TV_URL.replace(/^https?:\/\//, '')}.` }
        : { ok: false, detail: `The TV Worker answered ${r.status}.`, fix: { label: 'Cloudflare dashboard', url: LINKS.cloudflare } };
    }).then(r => r.ok ? r : { ...r, fix: r.fix || { label: 'Cloudflare dashboard', url: LINKS.cloudflare } }),
  ]);
}

app.post('/api/admin/rollover', async (req, res) => {
  if (!isAdmin(req.query.email)) return res.status(403).json({ error: 'Admins only.' });
  try { res.json(await rollover.run({ force: true })); }
  catch (e) { console.error('rollover failed:', e.message); res.status(500).json({ error: e.message }); }
});

app.get('/api/admin', async (req, res) => {
  if (!isAdmin(req.query.email)) return res.status(403).json({ error: 'Admins only.' });
  try {
    res.json({
      checks: await healthChecks(),
      errors: recentErrors.slice(0, 25),
      started: STARTED.toISOString(),
      admins: ADMINS.length,
      portals: [
        { group: 'Running the app', items: [
          { label: 'DigitalOcean', note: 'Deploys, runtime logs, environment variables', url: LINKS.doApp },
          { label: 'GitHub', note: 'The app\'s code and change history', url: REPO },
          { label: 'Recent changes', note: 'What was pushed, newest first', url: `${REPO}/commits/main` },
        ] },
        { group: 'Texting', items: [
          { label: 'Quo', note: 'Inbox, number port, carrier registration, API key', url: LINKS.quo },
          { label: 'Agent knowledge base', note: 'What the texting agent knows', url: `${REPO}/blob/main/agent/knowledge.md` },
          { label: 'Anthropic console', note: 'Agent API key, usage and billing', url: LINKS.anthropic },
        ] },
        { group: 'Gym data', items: [
          { label: 'Mariana Tek admin', note: 'Classes, members, packs, time clock', url: LINKS.mt },
          { label: 'Programming sheet', note: 'Workouts and the app Settings tab', url: LINKS.programming },
          { label: 'Curriculum Control', note: 'Tower combos, plus the Texts and Promos tabs', url: LINKS.curriculum },
          { label: 'Apps Script', note: 'The bridge between the app and the sheets', url: LINKS.appsScript },
        ] },
        { group: 'Screens and design', items: [
          { label: 'Lobby TV', note: 'The TV display itself', url: TV_URL },
          { label: 'Cloudflare', note: 'Where the TV Worker runs', url: LINKS.cloudflare },
          { label: 'Figma', note: 'App design mockups', url: LINKS.figma },
        ] },
      ],
    });
  } catch (e) { res.status(500).json({ error: e.message }); }
});

app.get('/healthz', (_, res) => res.send('ok'));

/* Any /api path that isn't a route, and any error Express itself catches
 * (bad JSON body, etc.), answers in JSON. An HTML error page reaching the
 * phone shows up as "Unexpected token '<'", which tells nobody anything. */
app.use('/api', (req, res) => res.status(404).json({ error: `No such route: ${req.method} ${req.path}` }));
app.use((err, req, res, next) => {
  console.error('unhandled:', err && err.stack || err);
  if (res.headersSent) return next(err);
  res.status(err.status || 500).json({ error: err.message || 'Server error' });
});
process.on('unhandledRejection', e => console.error('unhandledRejection:', e && e.stack || e));

const PORT = process.env.PORT || 8080;
app.listen(PORT, () => console.log(`Gauntlet Coach on :${PORT}`));
