/**
 * Mariana Tek — read-only client for the Members pane.
 *
 * Env vars (App Platform → App-Level Environment Variables):
 *   MT_API_KEY     the Admin API key from Mariana Tek. Mark it Encrypt.
 *   MT_SUBDOMAIN   defaults to "gauntletfitness" (gauntletfitness.marianatek.com)
 *   MT_LOCATION    defaults to 48717, Gauntlet's location ID
 *
 * Mariana Tek's Admin API speaks JSON:API: records come back as
 * { data: [{ id, type, attributes, relationships }], included: [...] }, and
 * related records (the member on a reservation) live in `included`, linked by
 * type + id. Everything below reads defensively, because the field names
 * here are taken from the public guides, not from a live response. Run
 * /api/members/probe once the key is set to see the real shape.
 *
 * Nothing here writes to Mariana Tek. The key should be issued read-only.
 */

/* Tidy a pasted key: quotes, "Bearer", a "MT_API_KEY=" label, stray spaces,
 * line breaks and invisible characters are never part of it. */
const KEY_NAMES = ['MTAPIKEY', 'MARIANATEKAPIKEY', 'MARIANAAPIKEY'];
/* A phone can change the name too (Mt_api_key, a trailing space), so accept
 * near-misses of it when the exact name is missing or blank. */
const nearNames = Object.keys(process.env).filter(n => n !== 'MT_API_KEY' && KEY_NAMES.includes(n.toUpperCase().replace(/[^A-Z]/g, '')));
const keyName = ['MT_API_KEY', ...nearNames].find(n => (process.env[n] || '').trim());
const RAW_KEY = keyName ? process.env[keyName] : '';
const KEY = RAW_KEY.replace(/[\s\u200B-\u200D\u2060\uFEFF]+/g, ' ').trim()
  .replace(/^MT_API_KEY\s*[=:]\s*/i, '').replace(/^["'\u201C\u2018`]+|["'\u201D\u2019`]+$/g, '')
  .replace(/^(authorization\s*:\s*)?bearer[\s:]+/i, '').replace(/ /g, '');
const STARTED = new Date();
/** What the app is holding, for a rejected key. Never any of the key itself. */
function keyShape() {
  const what = /^EV\[/.test(KEY) ? 'it is DigitalOcean\'s encrypted copy, not the real key'
    : /^https?:/i.test(KEY) ? 'it is a web address, not a key'
    : /^sk-ant-/.test(KEY) ? 'it is an Anthropic key'
    : /[^\x21-\x7E]/.test(KEY) ? 'it has characters a key can\'t have'
    : /[*\u2022]{3}/.test(KEY) ? 'it is the hidden dots, not the key' : '';
  const at = STARTED.toLocaleString('en-US', { timeZone: 'America/Chicago', month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' });
  return `The app's key is ${KEY.length} characters${what ? ' and ' + what : ''}. Loaded ${at}.`;
}
/** Why there's no key. Names only, never values. */
function whyNoKey() {
  if (process.env.MT_API_KEY !== undefined) return 'MT_API_KEY is there, but its value is blank. Paste the key in again and save.';
  const mt = Object.keys(process.env).filter(n => /^MT_|MARIANA/i.test(n)).map(n => `"${n}"`);
  return `DigitalOcean isn't giving this app an MT_API_KEY at all. `
    + (mt.length ? `Mariana Tek settings it does see: ${mt.join(', ')}.` : 'It sees no Mariana Tek settings.')
    + ' Check that it was saved, in the same list as the app\'s other keys, with scope Run and build time.';
}
if (!KEY) console.error('Mariana Tek key:', whyNoKey());
const SUB = (process.env.MT_SUBDOMAIN || 'gauntletfitness').trim();
const LOCATION = String(process.env.MT_LOCATION || '48717').trim();
const BASE = `https://${SUB}.marianatek.com/api`;
const TZ = 'America/Chicago';
const MAX_PAGES = 10;      // a single day at one gym never needs more; stops a runaway loop

const enabled = () => !!KEY;

/* Mariana Tek allows a burst of 200 requests, refilled by 180 a minute, and
 * disconnects apps that keep going over. Every call in this file goes through
 * this queue: up to 40 at once, then 2.5 a second, which stays under both.
 * After a 429 everything waits. (Per running copy of the app.) */
const BURST = 40, PER_SEC = 2.5;
let left = BURST, filledAt = Date.now(), pausedTo = 0, line = Promise.resolve();
function turn() {
  const mine = line.then(async () => {
    for (;;) {
      const now = Date.now();
      left = Math.min(BURST, left + (now - filledAt) / 1000 * PER_SEC); filledAt = now;
      const wait = Math.max(pausedTo - now, left >= 1 ? 0 : (1 - left) / PER_SEC * 1000);
      if (wait <= 0) { left -= 1; return; }
      await new Promise(r => setTimeout(r, Math.ceil(wait)));
    }
  });
  line = mine;
  return mine;
}
async function fetch(url, opts) {
  await turn();
  // Start the timeout now, so time spent waiting in line doesn't count.
  const res = await globalThis.fetch(url, { ...opts, signal: AbortSignal.timeout(30000) });
  if (res.status === 429) pausedTo = Date.now() + Math.min(60, Number(res.headers.get('retry-after')) || 30) * 1000;
  return res;
}

async function get(path, params = {}) {
  if (!KEY) throw new Error(`Mariana Tek key problem. ${whyNoKey()}`);
  const url = new URL(BASE + path);
  for (const [k, v] of Object.entries(params)) if (v != null && v !== '') url.searchParams.set(k, v);
  const res = await fetch(url, {
    headers: { Authorization: `Bearer ${KEY}`, Accept: 'application/vnd.api+json' },
    signal: AbortSignal.timeout(20000),
  });
  const text = await res.text();
  if (!res.ok) {
    // 401/403 almost always means the key or its service-user permissions.
    const hint = res.status === 401 ? ` (key rejected: check MT_API_KEY). ${keyShape()}`
      : res.status === 403 ? ' (key works but lacks permission for this endpoint)'
      : res.status === 429 ? ' (rate limited)' : '';
    throw new Error(`Mariana Tek ${res.status} on ${path}${hint}`);
  }
  try { return JSON.parse(text); }
  catch { throw new Error(`Mariana Tek returned non-JSON on ${path}`); }
}

/** The only write this app makes. JSON:API bodies, same auth as reads. */
async function post(path, body = {}) {
  const res = await fetch(BASE + path, {
    method: 'POST',
    headers: { Authorization: `Bearer ${KEY}`, Accept: 'application/vnd.api+json',
               'Content-Type': 'application/vnd.api+json' },
    body: JSON.stringify(body),
  });
  const text = await res.text();
  let json = null; try { json = text ? JSON.parse(text) : null; } catch {}
  return { status: res.status, ok: res.ok, json, text: text.slice(0, 300) };
}

/** Follows links.next so a busy day doesn't get cut off at page one. */
async function getAll(path, params = {}) {
  let body = await get(path, params);
  const data = [...(body.data || [])];
  const included = [...(body.included || [])];
  // Mariana Tek reports pages in meta.pagination (the probe showed no
  // links block), so walk page numbers; follow a next link if one appears.
  for (let i = 1; i < MAX_PAGES; i++) {
    const pg = body.meta && body.meta.pagination;
    const nextLink = (body.links && body.links.next) || body.next;
    let nextParams;
    if (nextLink) nextParams = Object.fromEntries(new URL(nextLink).searchParams);
    else if (pg && pg.page && pg.pages && pg.page < pg.pages) nextParams = { ...params, page: pg.page + 1 };
    else break;
    body = await get(path, nextParams);
    data.push(...(body.data || []));
    included.push(...(body.included || []));
  }
  return { data, included };
}

/** id lookup for included records, keyed "type:id". */
function indexIncluded(included) {
  const map = new Map();
  for (const r of included) map.set(`${r.type}:${r.id}`, r);
  return map;
}
const relId = (rec, name) => rec && rec.relationships && rec.relationships[name]
  && rec.relationships[name].data && rec.relationships[name].data.id;
const rel = (rec, name, idx) => {
  const d = rec && rec.relationships && rec.relationships[name] && rec.relationships[name].data;
  return d ? idx.get(`${d.type}:${d.id}`) || null : null;
};

/** class_type_display may be a string or an object with a name. */
const displayText = v => v == null ? '' : typeof v === 'object' ? String(v.name || v.display || '') : String(v);
const namesOf = v => (Array.isArray(v) ? v : v ? String(v).split(/\s*,\s*/) : [])
  .map(x => typeof x === 'object' ? (x.name || x.full_name || '') : String(x)).map(x => x.trim()).filter(Boolean);

const first = (obj, ...keys) => {
  for (const k of keys) if (obj && obj[k] != null && obj[k] !== '') return obj[k];
  return null;
};

/** 1050 -> "5:30 PM". */
const clockLabel = m => { m = ((m % 1440) + 1440) % 1440; const h = Math.floor(m / 60), mm = m % 60;
  return `${(h % 12) || 12}:${String(mm).padStart(2, '0')} ${h < 12 ? 'AM' : 'PM'}`; };

/** "2026-11-16T17:30:00-06:00" -> { date: "2026-11-16", time: "5:30 PM", mins } in gym time. */
function gymClock(iso) {
  const d = new Date(iso);
  if (isNaN(d)) return { date: null, time: '', mins: 9999 };
  const date = new Intl.DateTimeFormat('en-CA', { timeZone: TZ }).format(d);
  const time = new Intl.DateTimeFormat('en-US', { timeZone: TZ, hour: 'numeric', minute: '2-digit' }).format(d)
    .replace(/[\u202f\u00a0]/g, ' ');   // newer ICU puts a narrow no-break space before AM/PM
  const [h, m] = new Intl.DateTimeFormat('en-GB', { timeZone: TZ, hour: '2-digit', minute: '2-digit', hour12: false })
    .format(d).split(':').map(Number);
  return { date, time, mins: h * 60 + m };
}

/**
 * First name + last initial only. Coaches need to greet people, not see their
 * contact details — and this app has no real login yet, so whatever leaves
 * the server should be the least that's useful.
 */
function displayName(user, res) {
  const a = (user && user.attributes) || {};
  const fn = first(a, 'first_name', 'firstName') || '';
  const ln = first(a, 'last_name', 'lastName') || '';
  if (fn || ln) return `${fn}${ln ? ' ' + ln[0].toUpperCase() + '.' : ''}`.trim();
  // Guest bookings carry a guest_name on the reservation instead of a user.
  const g = first((res && res.attributes) || {}, 'guest_name');
  if (g) { const [f, ...rest] = String(g).trim().split(/\s+/); return rest.length ? `${f} ${rest.pop()[0].toUpperCase()}.` : f; }
  return 'Member';
}

/** Collapses Mariana Tek's reservation states into what a coach acts on. */
function statusOf(res) {
  const a = res.attributes || {};
  const s = String(first(a, 'status', 'reservation_status') || '').toLowerCase();
  const type = String(first(a, 'reservation_type') || '').toLowerCase();
  if (/cancel/.test(s)) return 'cancelled';
  if (/no.?show/.test(s)) return 'noshow';
  if (/check/.test(s) || a.is_checked_in === true || a.check_in_datetime || a.check_in_date) return 'in';
  if (/waitlist|standby/.test(type) || /waitlist|standby/.test(s)) return 'waitlist';
  return 'booked';
}

/** True only when Mariana Tek actually says so — never guessed. */
function isFirstVisit(res, user) {
  const a = (res && res.attributes) || {};
  const u = (user && user.attributes) || {};
  if (a.is_first_visit === true || a.is_first_class === true || a.is_first_reservation === true) return true;
  const n = first(u, 'completed_class_count', 'class_count', 'total_classes');
  return typeof n === 'number' && n === 0;
}

// Set to e.g. "employee_public_profiles" once the probe shows that include
// works; until then instructor names come from attributes when present.
const SESSION_INCLUDE = (process.env.MT_SESSION_INCLUDE || '').trim();

async function sessionsFor(date) {
  return (await sessionsRange(date, date)).filter(s => s.date === date);
}

async function sessionsRange(min, max) {
  const { data, included } = await getAll('/class_sessions', {
    location: LOCATION, min_date: min, max_date: max, page_size: 100,
    include: SESSION_INCLUDE || undefined,
  });
  const idx = indexIncluded(included);
  return data.map(s => {
    const a = s.attributes || {};
    const start = first(a, 'start_datetime', 'start');
    const clock = gymClock(start);
    const instructor = rel(s, 'employee_public_profiles', idx) || rel(s, 'instructors', idx);
    const name = displayText(first(a, 'class_type_display', 'class_name', 'name')) || 'Class';
    const endIso = first(a, 'end_datetime', 'end');
    // Length: the end timestamp if Mariana Tek gives one, else a duration
    // field, else the number in the class name ("The Gauntlet 45"), else 60.
    const durRaw = Number(first(a, 'duration', 'duration_minutes', 'class_duration', 'length'));
    const fromName = Number((name.match(/(\d{2,3})\s*$/) || [])[1]);
    const len = endIso ? null : durRaw > 300 ? Math.round(durRaw / 60) : durRaw > 0 ? durRaw : fromName >= 15 && fromName <= 180 ? fromName : 60;
    const endMins = endIso ? gymClock(endIso).mins : clock.mins + len;
    return {
      id: s.id,
      endMins,
      endTime: endIso ? gymClock(endIso).time : clockLabel(endMins),
      date: clock.date || first(a, 'start_date'),
      time: clock.time || first(a, 'start_time') || '',
      mins: clock.mins,
      name,
      capacity: first(a, 'capacity', 'standard_capacity'),
      spots: first(a, 'available_spots', 'available_spot_count', 'remaining_capacity'),
      // instructor_names is a list (a class can have two coaches).
      instructors: namesOf(first(a, 'instructor_names', 'instructor_name'))
        .concat(instructor ? [first(instructor.attributes, 'schedule_display_name', 'name')].filter(Boolean) : []),
      get instructor() { return this.instructors.length ? [...new Set(this.instructors)].join(', ') : null; },
      cancelled: a.is_cancelled === true,
    };
  })
  // Don't trust the date filter's edges (inclusive or not, which timezone):
  // keep only what actually starts inside the range, in gym-local dates.
  .filter(s => s.date && s.date >= min && s.date <= max)
  .sort((x, y) => x.date.localeCompare(y.date) || x.mins - y.mins);
}

/* ------------------------------------------------------- schedule feed */

/**
 * The class schedule as Mariana Tek has it, so the app's Schedule shows what
 * the desk actually published: instructor swaps, pop-ups (Spicy Sunday),
 * cancellations. Kept warm in the background (SCHEDULE_REFRESH_MIN, default
 * 10) for yesterday through two weeks out; other dates load on demand.
 */
const SCHED_TTL = Number(process.env.SCHEDULE_REFRESH_MIN || 10) * 60 * 1000;
const schedCache = new Map();    // date -> { at, list }
let schedSyncedAt = null;

async function scheduleRange(min, max, { fresh = false } = {}) {
  const dates = [];
  for (let d = min; d <= max; d = addDaysIso(d, 1)) dates.push(d);
  const missing = fresh || dates.some(d => !schedCache.get(d));
  const old = !missing && dates.some(d => Date.now() - schedCache.get(d).at > SCHED_TTL);
  if (old) {   // have every day: answer now, refresh behind
    sessionsRange(min, max).then(list => {
      const at = Date.now();
      for (const d of dates) schedCache.set(d, { at, list: list.filter(x => x.date === d) });
      schedSyncedAt = new Date(at).toISOString();
    }).catch(e => console.error('schedule refresh:', e.message));
  }
  if (missing) {
    const list = await sessionsRange(min, max);
    const at = Date.now();
    for (const d of dates) schedCache.set(d, { at, list: list.filter(x => x.date === d) });
    schedSyncedAt = new Date(at).toISOString();
  }
  const out = {};
  for (const d of dates) out[d] = schedCache.get(d).list.map(x => ({
    sid: String(x.id), date: x.date, time: x.time, mins: x.mins, endTime: x.endTime, endMins: x.endMins,
    name: x.name, instructors: [...new Set(x.instructors)], cancelled: x.cancelled,
  }));
  return { days: out, syncedAt: schedSyncedAt };
}

function startScheduleSync() {
  const run = () => {
    const today = new Intl.DateTimeFormat('en-CA', { timeZone: TZ }).format(new Date());
    scheduleRange(addDaysIso(today, -1), addDaysIso(today, 14), { fresh: true })
      .catch(e => console.error('schedule sync:', e.message));
  };
  setTimeout(run, 5 * 1000);
  setInterval(run, SCHED_TTL);
}

async function rosterFor(sessionId) {
  const { data, included } = await getAll('/reservations', {
    class_session: sessionId, include: 'user', page_size: 100,
  });
  const idx = indexIncluded(included);
  return data
    // If the class_session filter were ignored we'd get the whole gym; this
    // keeps the roster honest either way.
    .filter(r => !relId(r, 'class_session') || String(relId(r, 'class_session')) === String(sessionId))
    .map(r => {
      const user = rel(r, 'user', idx);
      const uid = relId(r, 'user') || null;
      if (uid && user) userCountFromAttrs(uid, user);
      return { rid: String(r.id), uid, name: displayName(user, r), status: statusOf(r), firstVisit: isFirstVisit(r, user) };
    })
    .filter(p => p.status !== 'cancelled')
    .sort((a, b) => (b.firstVisit - a.firstVisit) || a.name.localeCompare(b.name));
}

/* Short cache: rosters move right up to class time, but six coaches opening
 * the pane at 5:10 shouldn't be six rounds of API calls. */
const cache = new Map();
const TTL = 2 * 60 * 1000;
// Reservations the app has actually shown a coach. Check-in only accepts
// these, so the endpoint can't be pointed at an arbitrary reservation ID.
const known = new Map();   // rid -> { uid, date, status }

async function day(date, { fresh = false } = {}) {
  const hit = cache.get(date);
  if (!fresh && hit && Date.now() - hit.at < TTL) return hit.value;

  const sessions = await sessionsFor(date);
  const rosters = await Promise.all(sessions.map(s =>
    rosterFor(s.id).catch(e => ({ error: e.message }))));
  const uids = [...new Set(rosters.flatMap(r => Array.isArray(r) ? r.map(p => p.uid).filter(Boolean) : []))];
  const counts = await countsFor(uids);
  for (const r of rosters) if (Array.isArray(r)) for (const p of r) {
    const n = p.uid != null ? counts.get(p.uid) : null;
    p.classes = n == null ? null : n;
    p.tier = n == null ? null : tierFor(n);
    p.nextMilestone = n == null ? null : nextMilestone(n);
    if (p.rid) known.set(p.rid, { uid: p.uid, date, status: p.status });
    p.cid = p.uid ? tokenFor(p.uid) : null;   // opaque code, for the photo popup
    delete p.uid;                      // Mariana Tek's user IDs stay on the server
  }
  const value = {
    date,
    classes: sessions.map((s, i) => {
      const r = rosters[i];
      const people = Array.isArray(r) ? r : [];
      return {
        time: s.time, name: s.name, instructor: s.instructor, capacity: s.capacity,
        cancelled: s.cancelled,
        booked: people.filter(p => p.status !== 'waitlist').length,
        checkedIn: people.filter(p => p.status === 'in').length,
        firstTimers: people.filter(p => p.firstVisit).length,
        people,
        error: Array.isArray(r) ? null : r.error,
      };
    }),
    updatedAt: new Date().toISOString(),
  };
  cache.set(date, { at: Date.now(), value });
  return value;
}

/**
 * Shape check for the first run: field NAMES only, never values, so it's safe
 * to paste into a chat. Shows whether the filters took and what the records
 * actually call things.
 */
async function probe(date) {
  const shape = rec => rec ? {
    type: rec.type,
    attributes: Object.keys(rec.attributes || {}).sort(),
    relationships: Object.keys(rec.relationships || {}).sort(),
  } : null;
  const out = { subdomain: SUB, location: LOCATION, date };
  try {
    const s = await get('/class_sessions', { location: LOCATION, min_date: date, max_date: date, page_size: 5 });
    out.classSessions = { count: (s.data || []).length, meta: s.meta || null, sample: shape((s.data || [])[0]) };
    const id = (s.data || [])[0] && s.data[0].id;
    if (id) {
      const r = await get('/reservations', { class_session: id, include: 'user', page_size: 5 });
      const recs = r.data || [];
      out.reservations = {
        count: recs.length, meta: r.meta || null,
        filterHeld: recs.every(x => !relId(x, 'class_session') || String(relId(x, 'class_session')) === String(id)),
        sample: shape(recs[0]),
        includedTypes: [...new Set((r.included || []).map(x => x.type))],
        userSample: shape((r.included || []).find(x => x.type === 'users')),
      };
      const uid = recs.map(x => relId(x, 'user')).find(Boolean);
      if (uid) {
        const h = await get('/reservations', { user: uid, page_size: 5 });
        out.userHistory = {
          count: (h.data || []).length, meta: h.meta ? Object.keys(h.meta) : null,
          filterHeld: (h.data || []).every(x => !relId(x, 'user') || String(relId(x, 'user')) === String(uid)),
          statuses: [...new Set((h.data || []).map(x => (x.attributes || {}).status))],
        };
      }
    }
    // Class names over the next two weeks, so MT_PRIVATE_MATCH can be set
    // to whatever Mariana Tek actually calls a private.
    const span = await get('/class_sessions', { location: LOCATION, min_date: date, max_date: addDaysIso(date, 14), page_size: 100 });
    const names = [...new Set((span.data || []).map(x => displayText(first(x.attributes || {}, 'class_type_display', 'class_name', 'name'))).filter(Boolean))];
    // Private names can carry the client's name, so those are counted, not listed.
    out.classNames = names.filter(n => !PRIVATE_MATCH.test(n)).sort();
    out.privateMatch = { pattern: PRIVATE_MATCH.source, matchingClassNames: names.filter(n => PRIVATE_MATCH.test(n)).length };
    // Does the instructor include work? (400 = no; that's fine.)
    try {
      const inc = await get('/class_sessions', { location: LOCATION, min_date: date, max_date: date, page_size: 1, include: 'employee_public_profiles' });
      out.instructorInclude = { ok: true, includedTypes: [...new Set((inc.included || []).map(x => x.type))],
        sample: shape((inc.included || [])[0]) };
    } catch (e) { out.instructorInclude = { ok: false, error: e.message }; }
    // Lesson-pack balances: where they live and what they're called.
    const someUid = id && out.reservations && (await get('/reservations', { class_session: id, include: 'user', page_size: 1 }))
      .data.map(x => relId(x, 'user')).find(Boolean);
    if (someUid) {
      try {
        const cr = await get(CREDITS_PATH, { user: someUid, page_size: 25 });
        const recs = cr.data || [];
        out.credits = { path: CREDITS_PATH, count: recs.length, sample: shape(recs[0]),
          filterHeld: recs.every(x => !relId(x, 'user') || String(relId(x, 'user')) === String(someUid)),
          originationTypes: [...new Set(recs.map(x => (x.attributes || {}).origination_type).filter(Boolean))],
          withBalance: recs.filter(x => typeof (x.attributes || {}).remaining_credits_cache === 'number').length,
          // Product names (not personal), so the private pack's name can be matched.
          creditNames: [...new Set(recs.map(x => (x.attributes || {}).credit_name).filter(Boolean))] };
      } catch (e) { out.credits = { path: CREDITS_PATH, error: e.message }; }
    }
    // Privates may be Mariana Tek Appointments, which live on their own
    // schedule, apart from class_sessions. Read-only GETs on likely paths;
    // a 404 just means "not here".
    out.appointments = {};
    // /appointments answers, but not with a list: likely a directory of
    // appointment endpoints. Report its keys (and any paths it names), then
    // read each one it points to. Keys and URLs only, no values.
    try {
      const root = await get('/appointments', {});
      const d = root.data;
      const desc = v => Array.isArray(v) ? `list(${v.length})` : v && typeof v === 'object' ? 'object' : typeof v;
      const links = {};
      const walk = (obj, prefix = '') => {
        if (!obj || typeof obj !== 'object' || Array.isArray(obj)) return;
        for (const [k, v] of Object.entries(obj)) {
          if (typeof v === 'string' && /^(https?:\/\/|\/)/.test(v)) links[prefix + k] = v.replace(/^https?:\/\/[^/]+/, '');
          else if (v && typeof v === 'object' && !Array.isArray(v) && prefix.split('.').length < 3) walk(v, prefix + k + '.');
        }
      };
      walk(root);
      out.appointmentsRoot = {
        topKeys: Object.keys(root),
        dataIs: desc(d),
        dataKeys: d && typeof d === 'object' && !Array.isArray(d) ? Object.keys(d) : null,
        dataShape: d && typeof d === 'object' && !Array.isArray(d) && d.type ? shape(d) : null,
        links,
      };
      // Follow what it names (max 12), relative to /api.
      out.appointmentsFollow = {};
      for (const [k, url] of Object.entries(links).slice(0, 12)) {
        const path = url.replace(/^\/api/, '').split('?')[0];
        try {
          const r = await get(path, { page_size: 3 });
          const list = Array.isArray(r.data) ? r.data : null;
          out.appointmentsFollow[k] = { path, ok: true, dataIs: desc(r.data), count: list ? list.length : null,
            meta: r.meta ? Object.keys(r.meta) : null, sample: list ? shape(list[0]) : null,
            names: list ? [...new Set(list.map(x => displayText(first(x.attributes || {}, 'name', 'display_name', 'service_name'))).filter(Boolean))] : null };
        } catch (e) { out.appointmentsFollow[k] = { path, ok: false, error: e.message.replace(/^Mariana Tek /, '') }; }
      }
    } catch (e) { out.appointmentsRoot = { error: e.message }; }

    // Appointments speak a different dialect: plain objects, not JSON:API,
    // and some lists need parameters (422 = validation). Read raw, keep
    // the validation message (it names the missing field), and try the
    // usual date/service parameter spellings.
    const raw = async (path, params) => {
      const url = new URL(BASE + path);
      for (const [k, v] of Object.entries(params || {})) url.searchParams.set(k, v);
      const res = await fetch(url, { headers: { Authorization: `Bearer ${KEY}`, Accept: 'application/vnd.api+json' } });   // plain JSON gets a 406
      const text = await res.text();
      let json = null; try { json = JSON.parse(text); } catch {}
      return { status: res.status, json, text };
    };
    const keysOf = v => v && typeof v === 'object' && !Array.isArray(v) ? Object.keys(v) : null;
    const listOf = j => Array.isArray(j) ? j : j && Array.isArray(j.data) ? j.data : j && Array.isArray(j.results) ? j.results : null;
    // Error text, but only keys/messages: validation bodies name fields, not people.
    const errOf = r => r.json ? JSON.stringify(r.json).slice(0, 400) : r.text.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').slice(0, 160);
    const itemShape = x => !x ? null : x.attributes ? { keys: Object.keys(x), attributes: Object.keys(x.attributes) } : { keys: Object.keys(x) };

    const svc = await raw('/appointments/services', { page_size: 10 });
    const services = listOf(svc.json) || [];
    const svcAttr = x => x.attributes || x;
    out.appointmentServices = {
      status: svc.status, topKeys: keysOf(svc.json), count: services.length, item: itemShape(services[0]),
      names: services.map(x => String(svcAttr(x).service_name || svcAttr(x).name || '')).filter(Boolean),
      // How a provider (coach) is described: keys and the type value only.
      providerShape: (() => { const p = (svcAttr(services[0] || {}).providers || [])[0];
        return p && typeof p === 'object' ? { keys: Object.keys(p), type: p.type || p.provider_type || null } : (p == null ? null : typeof p); })(),
      providerCounts: services.map(x => (svcAttr(x).providers || []).length),
      ids: services.map(x => x.id).filter(Boolean),
    };
    // Round 3, using what Mariana Tek's errors told us:
    //  bookings: start_date/end_date as UTC "YYYY-MM-DDTHH:MM:SSZ", no page_size
    //  availabilities/timeblocks: provider_id + provider_type required
    //  categories: per_page <= 25
    const startZ = new Date(date + 'T00:00:00-06:00').toISOString().replace(/\.\d{3}Z$/, 'Z');
    const endZ = new Date(addDaysIso(date, 14) + 'T23:59:59-06:00').toISOString().replace(/\.\d{3}Z$/, 'Z');
    // Nested keys one level down, never values (bookings carry client info).
    const deepKeys = x => {
      if (!x || typeof x !== 'object') return null;
      const o = {};
      for (const [k, v] of Object.entries(x.attributes || x)) {
        o[k] = Array.isArray(v) ? (v[0] && typeof v[0] === 'object' ? ['list of', Object.keys(v[0])] : `list(${v.length})`)
          : v && typeof v === 'object' ? Object.keys(v) : (v === null ? 'null' : typeof v);
      }
      return o;
    };
    const tryOne = async (path, params) => {
      const r = await raw(path, params);
      const list = listOf(r.json);
      const t = { params: Object.keys(params).join(',') || '(none)', status: r.status };
      if (r.status < 300) { t.topKeys = keysOf(r.json); t.count = list ? list.length : null; t.meta = r.json && r.json.meta ? keysOf(r.json.meta) : null; t.item = deepKeys(list && list[0]); }
      else t.error = errOf(r);
      return t;
    };
    out.appointmentTries = {};
    // Round 4. Bookings want UTC timestamps; timeblocks want plain dates.
    // Look back 60 days for bookings so a past private shows its shape, and
    // check every coach on both services for slots.
    const back60Z = new Date(addDaysIso(date, -60) + 'T00:00:00-06:00').toISOString().replace(/\.\d{3}Z$/, 'Z');
    const firstHit = arr => arr.find(t => t.count) || arr[0];
    out.appointmentTries.bookings = [
      await tryOne('/appointments/bookings', { start_date: back60Z, end_date: endZ }),
    ];
    for (const sv of services.map(x => x.id)) {
      out.appointmentTries.bookings.push(Object.assign(
        await tryOne('/appointments/bookings', { start_date: back60Z, end_date: endZ, service_id: sv }), { service: sv }));
    }
    out.appointmentTries.categories = [ await tryOne('/appointments/categories', { per_page: 25 }) ];

    const providers = [];
    for (const x of services) for (const p of (svcAttr(x).providers || [])) {
      const id = p && typeof p === 'object' ? p.id : p;
      if (id != null && !providers.some(q => String(q.id) === String(id))) providers.push({ id, type: (p && p.type) || 'employee', service: x.id });
    }
    out.appointmentTries.providers = providers.length;
    const slots = { availabilities: [], timeblocks: [] };
    for (const p of providers) {
      const a = await tryOne('/appointments/availabilities', { provider_id: p.id, provider_type: p.type, start_date: startZ, end_date: endZ });
      const b = await tryOne('/appointments/timeblocks', { provider_id: p.id, provider_type: p.type, start_date: date, end_date: addDaysIso(date, 14) });
      slots.availabilities.push(Object.assign(a, { provider: `#${providers.indexOf(p) + 1}` }));
      slots.timeblocks.push(Object.assign(b, { provider: `#${providers.indexOf(p) + 1}` }));
    }
    // Per-coach counts, plus the shape of the first non-empty one.
    for (const k of ['availabilities', 'timeblocks']) {
      out.appointmentTries[k] = {
        perProvider: slots[k].map(t => t.status < 300 ? `${t.provider}: ${t.count}` : `${t.provider}: ${t.status} ${t.error || ''}`.slice(0, 140)),
        firstFound: (() => { const h = slots[k].find(t => t.count); return h ? { provider: h.provider, item: h.item, meta: h.meta } : null; })(),
      };
    }
    // Value FORMATS (digits masked) and enum values from bookings — none of
    // these identify anyone — so booking can be sent in the same shape.
    try {
      const bl = listOfAppt(await appt('/appointments/bookings', { start_date: back60Z, end_date: endZ, per_page: 25 }));
      const mask = v => v == null ? null : String(v).replace(/\d/g, '9');
      const uniq = f => [...new Set(bl.map(f).filter(x => x != null))].slice(0, 8);
      out.appointmentFormats = {
        count: bl.length,
        status: uniq(b => b.status), recurrence_type: uniq(b => b.recurrence_type), timezone: uniq(b => b.timezone),
        start_date: uniq(b => mask(b.start_date)), start_time: uniq(b => mask(b.start_time)), end_time: uniq(b => mask(b.end_time)),
        duration: uniq(b => b.duration), number_of_people: uniq(b => b.number_of_people), is_active: uniq(b => b.is_active),
        location_id_matches: uniq(b => String(b.location_id) === String(LOCATION)),
        participantsShape: (() => { const p = bl.find(b => b.metadata && b.metadata.participants); const x = p && p.metadata.participants;
          return Array.isArray(x) ? (x[0] && typeof x[0] === 'object' ? ['list of', Object.keys(x[0])] : `list(${x.length})`) : x ? typeof x : null; })(),
      };
      // How participants are filled in: enum-like values, value TYPES, and
      // whether payment_method_id points at that customer's own credit
      // package. No emails or ids leave here.
      const parts = bl.flatMap(b => ((b.metadata && b.metadata.participants) || []).map(x => ({ b, x })));
      const pv = f => [...new Set(parts.map(({ x }) => f(x)).filter(v => v != null))].slice(0, 10);
      const typ = v => v === null ? 'null' : Array.isArray(v) ? 'list' : typeof v;
      const links = [];
      for (const { b, x } of parts.slice(0, 4)) {
        const l = { payment_method: x.payment_method ?? null };
        try {
          const ct = await getAll('/credit_transactions', { user: b.customer_id, page_size: 100 });
          const ids = ct.data.map(t => String(t.id));
          l.idIsCustomersCreditTransaction = x.payment_method_id != null && ids.includes(String(x.payment_method_id));
          l.idIsCustomersCredit = x.payment_method_id != null && ct.data.some(t => String(relId(t, 'credit')) === String(x.payment_method_id));
          l.txnIsCustomersCreditTransaction = x.payment_transaction_id != null && ids.includes(String(x.payment_transaction_id));
        } catch (e) { l.error = e.message.slice(0, 120); }
        try {
          const u = await get(`/users/${encodeURIComponent(b.customer_id)}`);
          const em = ((u.data || {}).attributes || {}).email;
          l.emailIsCustomers = !!(x.email && em && String(x.email).toLowerCase() === String(em).toLowerCase());
        } catch {}
        links.push(l);
      }
      out.appointmentParticipants = {
        count: parts.length, perBooking: [...new Set(bl.map(b => ((b.metadata && b.metadata.participants) || []).length))],
        is_guest: pv(x => x.is_guest), payment_method: pv(x => x.payment_method),
        payment_method_name: pv(x => x.payment_method_name),
        types: parts[0] ? Object.fromEntries(Object.entries(parts[0].x).map(([k, v]) => [k, typ(v)])) : null,
        defer_payment: [...new Set(bl.map(b => b.metadata && b.metadata.defer_payment))],
        broker_id: [...new Set(bl.map(b => typ(b.metadata && b.metadata.broker_id)))],
        links,
      };
    } catch (e) { out.appointmentFormats = { error: e.message }; }
    out.appointmentTries.bookingsFound = (() => { const h = firstHit(out.appointmentTries.bookings); return h && h.count ? h.item : null; })();
    // Common sub-paths, in case the directory doesn't name them.
    for (const sub of ['/appointments/appointments', '/appointments/bookings', '/appointments/slots', '/appointments/services', '/appointments/availability', '/appointments/sessions']) {
      try {
        const r = await get(sub, { page_size: 3 });
        const list = Array.isArray(r.data) ? r.data : null;
        out.appointments[sub] = { ok: true, dataIs: list ? `list(${list.length})` : typeof r.data, sample: list ? shape(list[0]) : null,
          topKeys: Object.keys(r) };
      } catch (e) { out.appointments[sub] = { ok: false, error: e.message.replace(/^Mariana Tek /, '') }; }
    }
    for (const path of (process.env.MT_APPT_PATHS || '/appointments,/appointment_bookings,/appointment_sessions,/appointment_reservations,/appointment_types,/services').split(',')) {
      try {
        const r = await get(path.trim(), { page_size: 3, min_date: date, max_date: addDaysIso(date, 14) });
        const list = Array.isArray(r.data) ? r.data : [];
        out.appointments[path.trim()] = { ok: true, dataIsList: Array.isArray(r.data), count: list.length, meta: r.meta || null, sample: shape(list[0]),
          // Type/service names aren't personal; list them so we know what privates are called.
          names: [...new Set(list.map(x => displayText(first(x.attributes || {}, 'name', 'service_name', 'appointment_type_display', 'display_name'))).filter(Boolean))] };
      } catch (e) { out.appointments[path.trim()] = { ok: false, error: e.message.replace(/^Mariana Tek /, '') }; }
    }
    out.checkIn = 'Not probed — it would change a real record. The first tap in the app will report whether it works.';
  } catch (e) { out.error = e.message; }
  return out;
}

/* -------------------------------------------------------- class counts */

/**
 * Lifetime classes = checked-in reservations. If Mariana Tek's user record
 * carries a count, that wins; otherwise each member's reservation history is
 * counted once and cached, since it only moves by one a day.
 */
// 5 = Blue Screen card, 50 = Black Screen card; 25/100/200/300 = The G stickers.
const MILESTONES = (process.env.MILESTONES || '5,25,50,100,200,300,400,500')
  .split(',').map(Number).filter(n => n > 0).sort((a, b) => a - b);
const COUNT_TTL = 6 * 60 * 60 * 1000;
const counts = new Map();   // uid -> { n, at }

function userCountFromAttrs(uid, user) {
  const u = (user && user.attributes) || {};
  const n = first(u, 'completed_class_count', 'lifetime_class_count', 'total_class_count',
    'class_count', 'total_classes', 'checked_in_count');
  if (typeof n === 'number') counts.set(String(uid), { n, at: Date.now(), source: 'attribute' });
}

async function countOne(uid) {
  const hit = counts.get(String(uid));
  if (hit && Date.now() - hit.at < COUNT_TTL) return hit.n;
  const { data } = await getAll('/reservations', { user: uid, page_size: 100 });
  const n = data
    .filter(r => !relId(r, 'user') || String(relId(r, 'user')) === String(uid))
    .filter(r => statusOf(r) === 'in').length;
  counts.set(String(uid), { n, at: Date.now(), source: 'history' });
  return n;
}

/** A few at a time: a full week of members shouldn't hit the API all at once. */
async function countsFor(uids, concurrency = 4) {
  const out = new Map(), queue = [...uids];
  await Promise.all(Array.from({ length: concurrency }, async () => {
    while (queue.length) {
      const uid = queue.shift();
      try { out.set(uid, await countOne(uid)); } catch { out.set(uid, null); }
    }
  }));
  return out;
}

/** The roadmap's screen tiers: WHITE through class 15, BLACK from 50. */
const tierFor = n => n < 15 ? 'WHITE' : n < 50 ? 'BLUE' : 'BLACK';
const nextMilestone = n => MILESTONES.find(m => m > n) || null;

/* ---------------------------------------------------------- milestones */

/**
 * Members booked in the next `days` days who are closing in on a milestone.
 * Their upcoming bookings are walked in order: if count + k lands on a
 * milestone, the k-th booking is the class where it happens, which is the
 * one to prep for. Anyone within `lead` classes who isn't booked far enough
 * ahead still shows up, just without a date.
 */
const LEAD = Number(process.env.MILESTONE_LEAD || 5);
const WINDOW = Number(process.env.MILESTONE_WINDOW_DAYS || 14);
let mileCache = null;
const MILE_TTL = 30 * 60 * 1000;

function addDaysIso(iso, n) {
  const d = new Date(iso + 'T12:00:00Z'); d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
}

async function milestones({ fresh = false, today } = {}) {
  if (!fresh && mileCache && Date.now() - mileCache.at < MILE_TTL) return mileCache.value;
  today = today || new Intl.DateTimeFormat('en-CA', { timeZone: TZ }).format(new Date());

  // Every upcoming booking in the window, per member.
  const upcoming = new Map();   // uid -> { name, bookings: [{date,time,mins,name}] }
  for (let i = 0; i < WINDOW; i++) {
    const date = addDaysIso(today, i);
    const sessions = await sessionsFor(date);
    for (const s of sessions) {
      if (s.cancelled) continue;
      let roster;
      try { roster = await rosterFor(s.id); } catch { continue; }
      for (const p of roster) {
        if (!p.uid || p.status !== 'booked') continue;   // checked in = already counted
        const e = upcoming.get(p.uid) || { name: p.name, bookings: [] };
        e.bookings.push({ date, time: s.time, mins: s.mins, klass: s.name });
        upcoming.set(p.uid, e);
      }
    }
  }

  const n = await countsFor([...upcoming.keys()]);
  const pool = [];
  for (const [uid, e] of upcoming) {
    const have = n.get(uid);
    if (have == null) continue;
    const target = nextMilestone(have);
    if (!target) continue;
    e.bookings.sort((a, b) => a.date.localeCompare(b.date) || a.mins - b.mins);
    const k = target - have;                       // classes still to go
    const hit = e.bookings[k - 1] || null;         // the booking that lands on it
    if (!hit && k > LEAD) continue;
    pool.push({
      name: e.name, classes: have, milestone: target, toGo: k,
      on: hit ? { date: hit.date, time: hit.time, klass: hit.klass } : null,
      booked: e.bookings.length,
    });
  }
  pool.sort((a, b) =>
    (a.on ? 0 : 1) - (b.on ? 0 : 1) ||
    (a.on && b.on ? (a.on.date.localeCompare(b.on.date) || 0) : a.toGo - b.toGo) ||
    b.milestone - a.milestone);

  const value = { from: today, days: WINDOW, lead: LEAD, milestones: MILESTONES, pool, updatedAt: new Date().toISOString() };
  mileCache = { at: Date.now(), value };
  return value;
}

/* ------------------------------------------------------------ check-in */

/**
 * Marks one reservation checked in. Mariana Tek documents
 * POST /reservations/{id}/cancel; check-in is assumed to follow the same
 * pattern. A 404/405 means the path is wrong (safe to try the next), and is
 * reported rather than guessed past.
 */
const CHECKIN_PATHS = (process.env.MT_CHECKIN_PATHS || 'check_in,check-in').split(',').map(x => x.trim()).filter(Boolean);

async function checkIn(rid) {
  rid = String(rid || '');
  const r = known.get(rid);
  if (!r) throw new Error('That reservation isn\'t on a roster the app has loaded. Refresh and try again.');
  if (r.status === 'in') return { ok: true, already: true };
  let last;
  for (const suffix of CHECKIN_PATHS) {
    last = await post(`/reservations/${encodeURIComponent(rid)}/${suffix}`);
    if (last.ok) break;
    if (last.status !== 404 && last.status !== 405) break;
  }
  if (!last.ok) {
    if (last.status === 403) throw new Error('Mariana Tek refused: the API key doesn\'t have check-in permission. Ask integrations@marianatek.com to add it.');
    if (last.status === 404 || last.status === 405) throw new Error('Mariana Tek has no check-in endpoint where the app looked. Check in at the desk for now.');
    const msg = last.json && last.json.errors && last.json.errors[0] && (last.json.errors[0].detail || last.json.errors[0].title);
    throw new Error(`Mariana Tek ${last.status}${msg ? ': ' + msg : ''}`);
  }
  r.status = 'in';
  cache.delete(r.date);                          // roster shows it on next load
  if (r.uid) {                                   // one more class toward their milestone
    const c = counts.get(String(r.uid));
    if (c) c.n += 1;
  }
  mileCache = null;
  return { ok: true };
}

/* ------------------------------------------------------------ privates */

/**
 * Private lessons are Mariana Tek Appointments under a service whose name
 * matches PRIVATE_MATCH, paid from a lesson pack (credits). For each client: their
 * recent and upcoming privates, who teaches them, and what's left in the pack.
 * Two lessons left or fewer = time to talk renewal.
 */
const PRIVATE_MATCH = new RegExp(process.env.MT_PRIVATE_MATCH || 'private', 'i');
const PRIVATE_LOW = Number(process.env.PRIVATE_LOW || 2);
const EXPIRY_WARN_DAYS = Number(process.env.PACK_EXPIRY_WARN_DAYS || 14);
const LOOKBACK_DAYS = Number(process.env.PRIVATE_LOOKBACK_DAYS || 180);
// /credits turned out to be credit TYPES (no balances). Balances live on
// credit_transactions: one per package purchase/gift, carrying
// remaining_credits_cache, credit_name, expiration_datetime and is_expired.
const CREDITS_PATH = process.env.MT_CREDITS_PATH || '/credit_transactions';
let privCache = null;
const PRIV_TTL = 10 * 60 * 1000;
// Where a client buys a lesson pack themselves (a Mariana Tek web link).
const PACK_URL = (process.env.MT_PACK_URL || '').trim();

// The browser only ever sees opaque client tokens and slot IDs the app has
// listed, so booking can't be aimed at arbitrary members or classes.
const crypto = require('crypto');
const tokens = new Map();     // token -> uid
const tokenOf = new Map();    // uid -> token
// Deterministic (HMAC of the member id, keyed off the API key), so a
// restart or redeploy doesn't invalidate the codes a phone already holds.
function tokenFor(uid) {
  uid = String(uid);
  if (!tokenOf.has(uid)) {
    const t = crypto.createHmac('sha256', String(KEY || 'gauntlet')).update('client:' + uid).digest('base64url').slice(0, 16);
    tokenOf.set(uid, t); tokens.set(t, uid);
  }
  return tokenOf.get(uid);
}

/** Lessons left in a client's private packs, or null if Mariana Tek won't say.
 *  Each package keeps its own balance, so live private packages are summed. */
async function packFor(uid) {
  const { data } = await getAll(CREDITS_PATH, { user: uid, page_size: 100 });
  const mine = data.filter(t => !relId(t, 'user') || String(relId(t, 'user')) === String(uid));
  const now = new Date().toISOString();
  // A balance-carrying record: has a remaining count, isn't expired. If
  // origination_type is present, only package-creating records count, so a
  // usage record that echoes the same cache isn't added twice.
  let live = mine.filter(t => {
    const a = t.attributes || {};
    if (typeof a.remaining_credits_cache !== 'number') return false;
    if (a.is_expired === true) return false;
    if (a.expiration_datetime && String(a.expiration_datetime) < now) return false;
    return PRIVATE_MATCH.test(String(a.credit_name || ''));
  });
  if (live.some(t => t.attributes.origination_type)) live = live.filter(t => t.attributes.origination_type);
  if (!live.length) return { left: null, packs: 0, expires: null, label: null };
  let left = 0, expires = null;
  for (const t of live) {
    const a = t.attributes;
    left += a.remaining_credits_cache;
    const e = a.expiration_datetime;
    if (e && a.remaining_credits_cache > 0 && (!expires || e < expires)) expires = e;
  }
  // Lessons sitting in the soonest-expiring pack: "Loss of Credit" packs
  // forfeit them at expiry, so that's the number a coach needs to see.
  const expiringLeft = expires ? live.filter(t => t.attributes.expiration_datetime === expires)
    .reduce((n, t) => n + (t.attributes.remaining_credits_cache || 0), 0) : 0;
  const soonest = expires ? live.find(t => t.attributes.expiration_datetime === expires) : null;
  return { left, packs: live.length, expires: expires ? gymClock(expires).date || String(expires).slice(0, 10) : null,
           expiringLeft, expiringLabel: soonest ? String(soonest.attributes.credit_name || '') : null,
           label: String(live[0].attributes.credit_name || '') };
}

/* ------------------------------------------------ appointments (privates) */

/**
 * Privates live in Mariana Tek Appointments, a separate API from classes:
 * plain objects in `data` (not JSON:API attributes), UTC timestamps for
 * booking date filters, no page_size, per_page capped at 25. The probe
 * found Gauntlet's two services, "Personal Training" and "PRIVATE LESSONS";
 * MT_PRIVATE_MATCH picks which count as privates (default "private").
 */
async function appt(path, params = {}, { method = 'GET', body, contentType = 'application/vnd.api+json' } = {}) {
  const url = new URL(BASE + path);
  for (const [k, v] of Object.entries(params)) if (v != null && v !== '') url.searchParams.set(k, v);
  const res = await fetch(url, {
    method,
    headers: { Authorization: `Bearer ${KEY}`, Accept: 'application/vnd.api+json',
               ...(body ? { 'Content-Type': contentType } : {}) },
    body: body ? JSON.stringify(body) : undefined,
    signal: AbortSignal.timeout(20000),
  });
  const text = await res.text();
  let json = null; try { json = text ? JSON.parse(text) : null; } catch {}
  if (!res.ok) {
    // Validation errors come in several shapes ({error}, {errors:{field:[..]}},
    // {errors:[{detail}]}, {message}, {detail}); fall back to the raw body so
    // the reason is never lost again.
    const fieldList = o => o && typeof o === 'object' && !Array.isArray(o) && Object.values(o).some(Array.isArray)
      ? Object.entries(o).map(([k, v]) => `${k}: ${[].concat(v).join(', ')}`).join('; ') : null;
    let msg = json && ((json.error && typeof json.error === 'object' ? (json.error.type || JSON.stringify(json.error)) : json.error) || json.message || json.detail || fieldList(json.data) ||
      (Array.isArray(json.errors) ? json.errors.map(x => x.detail || x.title || JSON.stringify(x)).join('; ')
        : json.errors && typeof json.errors === 'object'
          ? (json.errors.detail || Object.entries(json.errors).map(([k, v]) => `${k}: ${[].concat(v).join(', ')}`).join('; '))
          : null));
    if (!msg) msg = (text || '').replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 300);
    const e = new Error(`Mariana Tek ${res.status} on ${path}${msg ? ': ' + (typeof msg === 'string' ? msg : JSON.stringify(msg)) : ''}`);
    e.status = res.status; e.body = json;
    throw e;
  }
  return json;
}
const listOfAppt = j => Array.isArray(j) ? j : j && Array.isArray(j.data) ? j.data : j && Array.isArray(j.results) ? j.results : [];

async function apptAll(path, params = {}) {
  const out = [];
  let page = 1;
  for (let i = 0; i < MAX_PAGES; i++) {
    const j = await appt(path, { ...params, ...(page > 1 ? { page } : {}) });
    out.push(...listOfAppt(j));
    const pg = j && j.meta && j.meta.pagination;
    if (!pg || !pg.pages || page >= pg.pages) break;
    page++;
  }
  return out;
}

const utcZ = (iso, hhmmss, offset = '-06:00') =>
  new Date(`${iso}T${hhmmss}${offset}`).toISOString().replace(/\.\d{3}Z$/, 'Z');

/** "14:30:00" / "14:30" / "2:30 PM" / ISO -> { date, time label, mins } in gym time. */
function apptWhen(b) {
  const sd = String(b.start_date || ''), st = String(b.start_time || '');
  // Live format (probe): start_date "YYYY-MM-DDTHH:MM:SSZ" is the lesson's
  // start in UTC; start_time "HH:MM". The timestamp is authoritative.
  if (/T\d.*(Z|[+-]\d{2}:?\d{2})$/.test(sd)) return gymClock(sd);
  if (/T\d/.test(st)) return gymClock(st);
  const date = sd.slice(0, 10);
  const m = st.match(/^(\d{1,2}):(\d{2})(?::\d{2})?\s*([ap]m)?$/i);
  if (!m) return { date, time: st, mins: 9999 };
  let h = Number(m[1]); const mm = Number(m[2]);
  if (m[3]) { h = h % 12 + (/p/i.test(m[3]) ? 12 : 0); }
  const label = `${(h % 12) || 12}:${String(mm).padStart(2, '0')} ${h < 12 ? 'AM' : 'PM'}`;
  return { date, time: label, mins: h * 60 + mm };
}
const cancelledBooking = b => b.is_active === false || /cancel|void|delete|no.?show/i.test(String(b.status || ''));

let svcCache = null;
async function privateServices() {
  if (svcCache && Date.now() - svcCache.at < 60 * 60 * 1000) return svcCache.list;
  const all = listOfAppt(await appt('/appointments/services', { per_page: 25 }));
  const list = all.filter(x => PRIVATE_MATCH.test(String(x.service_name || x.name || '')) && x.is_active !== false);
  svcCache = { at: Date.now(), list };
  return list;
}

/**
 * Employee id -> display name. Appointment providers carry only an id, so
 * names come from the class schedule's employee_public_profiles (each links
 * to its employee), with /employees/{id} as a fallback.
 */
const coachNames = new Map();
let coachMapAt = 0;
async function loadCoachNames(today) {
  if (Date.now() - coachMapAt < 6 * 60 * 60 * 1000) return;
  try {
    const { included } = await getAll('/class_sessions', {
      location: LOCATION, min_date: addDaysIso(today, -30), max_date: addDaysIso(today, 14),
      page_size: 100, include: 'employee_public_profiles',
    });
    for (const p of included || []) {
      if (p.type !== 'employee_public_profiles') continue;
      const emp = relId(p, 'employee');
      const name = first(p.attributes || {}, 'schedule_display_name', 'name');
      if (emp && name) coachNames.set(String(emp), String(name));
    }
    coachMapAt = Date.now();
  } catch (e) { console.error('coach names:', e.message); }
}
async function coachName(id) {
  id = String(id);
  if (coachNames.has(id)) return coachNames.get(id);
  try {
    const j = await get(`/employees/${encodeURIComponent(id)}`);
    const a = (j.data && j.data.attributes) || {};
    const n = first(a, 'full_name', 'display_name', 'name') ||
      [first(a, 'first_name'), first(a, 'last_name')].filter(Boolean).join(' ');
    if (n) { coachNames.set(id, n); return n; }
  } catch {}
  coachNames.set(id, null);
  return null;
}

/** Client display names, from the member record. */
const clientNames = new Map();
async function clientName(uid) {
  uid = String(uid);
  if (clientNames.has(uid)) return clientNames.get(uid);
  let name = 'Client';
  try { const j = await get(`/users/${encodeURIComponent(uid)}`); name = displayName(j.data, null); } catch {}
  clientNames.set(uid, name);
  return name;
}

async function pool(items, fn, n = 4) {
  const q = [...items];
  await Promise.all(Array.from({ length: n }, async () => { while (q.length) { const x = q.shift(); await fn(x); } }));
}

let lastBookings = [];   // kept as a format template for creating bookings

let privLoading = null;
/** Cached privates are served at once; a stale copy reloads in the background
 *  (it's ~180 days of appointments plus name lookups, several seconds). */
async function privates({ fresh = false, today } = {}) {
  if (!fresh && privCache) {
    if (Date.now() - privCache.at >= PRIV_TTL && !privLoading) {
      privLoading = loadPrivates({ today }).catch(e => console.error('privates refresh:', e.message))
        .finally(() => { privLoading = null; });
    }
    return privCache.value;
  }
  if (privLoading && !fresh) { await privLoading; if (privCache) return privCache.value; }
  return loadPrivates({ today });
}
async function loadPrivates({ today } = {}) {
  today = today || new Intl.DateTimeFormat('en-CA', { timeZone: TZ }).format(new Date());
  // Long enough to count a whole pack's lessons for the ledger.
  const from = addDaysIso(today, -LOOKBACK_DAYS), to = addDaysIso(today, 30);
  const services = await privateServices();
  await loadCoachNames(today);

  const bookings = [];
  for (const sv of services) {
    const list = await apptAll('/appointments/bookings', {
      start_date: utcZ(from, '00:00:00'), end_date: utcZ(to, '23:59:59'), service_id: sv.id, per_page: 25,
    });
    for (const b of list) if (String(b.service_id) === String(sv.id) || b.service_id == null) bookings.push({ ...b, _svc: sv });
  }
  lastBookings = bookings.filter(b => !cancelledBooking(b));

  // Names, a few at a time.
  const uids = [...new Set(bookings.map(b => b.customer_id).filter(Boolean).map(String))];
  const pids = [...new Set(bookings.flatMap(b => (b.providers || []).map(p => p.id)).concat(
    services.flatMap(s => (s.providers || []).map(p => p && typeof p === 'object' ? p.id : p))).filter(x => x != null).map(String))];
  await pool(uids, clientName);
  await pool(pids, coachName);

  const now = new Date();
  const nowDate = today, nowMins = (() => { const c = gymClock(now.toISOString()); return c.mins; })();
  const clients = new Map();
  const upcomingAll = [];
  const todayAll = [];          // every private today, started or not: what a coach clocks in for
  const lessonsAll = [];        // every live private in the window, for logging hours on any day
  for (const b of bookings) {
    if (cancelledBooking(b) || !b.customer_id) continue;
    const w = apptWhen(b);
    const coaches = (b.providers || []).map(p => coachNames.get(String(p.id))).filter(Boolean);
    const future = w.date > nowDate || (w.date === nowDate && w.mins >= nowMins);
    const uid = String(b.customer_id);
    const c = clients.get(uid) || { uid, name: clientNames.get(uid) || 'Client', coaches: new Set(), lessons: [] };
    coaches.forEach(n => c.coaches.add(n));
    c.lessons.push({ date: w.date, time: w.time, mins: w.mins, coach: coaches.join(', ') || null, upcoming: future,
                     status: String(b.status || '') });
    clients.set(uid, c);
    const endMins = (() => {
      const et = String(b.end_time || '').match(/^(\d{1,2}):(\d{2})/);
      if (et && !/T\d/.test(String(b.start_date || ''))) return Number(et[1]) * 60 + Number(et[2]);
      const d = Number(b.duration || b._svc.duration || 3600);
      return w.mins + (d > 300 ? Math.round(d / 60) : d);
    })();
    lessonsAll.push({ date: w.date, time: w.time, mins: w.mins, endMins, endTime: clockLabel(endMins), client: c.name, coaches });
    if (w.date === nowDate) todayAll.push({ time: w.time, mins: w.mins, endMins, endTime: clockLabel(endMins), client: c.name, coaches });
    if (future) upcomingAll.push({ date: w.date, time: w.time, mins: w.mins, client: c.name, coach: coaches.join(', ') || null,
                                   coaches, service: b._svc.service_name });
  }

  const list = [...clients.values()];
  let packError = null;
  await pool(list, async c => { try { c.pack = await packFor(c.uid); } catch (e) { c.pack = null; packError = packError || e.message; } });

  const out = list.map(c => {
    const done = c.lessons.filter(l => !l.upcoming);
    const next = c.lessons.filter(l => l.upcoming).sort((a, b) => a.date.localeCompare(b.date) || a.mins - b.mins)[0] || null;
    const left = c.pack ? c.pack.left : null;
    return {
      uid: c.uid,                                         // server-only; stripped before it leaves
      lessonLog: c.lessons.map(l => ({ date: l.date, upcoming: l.upcoming })),   // server-only
      cid: tokenFor(c.uid), name: c.name, coaches: [...c.coaches],
      lastLesson: done.map(l => l.date).sort().pop() || null,
      nextLesson: next ? { date: next.date, time: next.time, coach: next.coach } : null,
      upcoming: c.lessons.filter(l => l.upcoming).length, doneLast30: done.length,
      left, expires: c.pack ? c.pack.expires : null, packLabel: c.pack ? c.pack.label : null,
      renew: left != null && left <= PRIVATE_LOW,
      // Lessons that will be lost if not used before the pack expires.
      expiringSoon: !!(c.pack && c.pack.expires && c.pack.expiringLeft > 0 && c.pack.expires <= addDaysIso(today, EXPIRY_WARN_DAYS)),
      expiringLeft: c.pack ? c.pack.expiringLeft : 0,
      expiringLabel: c.pack ? c.pack.expiringLabel : null,
      booked: c.lessons.filter(l => l.upcoming).length,
    };
  }).sort((a, b) => (b.expiringSoon - a.expiringSoon) || (b.renew - a.renew) || ((a.left ?? 99) - (b.left ?? 99)) || a.name.localeCompare(b.name));

  // Coaches who can take a private, for the booking form.
  const svcCoaches = [];
  for (const sv of services) for (const p of sv.providers || []) {
    const id = String(p && typeof p === 'object' ? p.id : p);
    if (!svcCoaches.some(x => x.pid === id)) svcCoaches.push({ pid: id, type: (p && p.type) || 'employee', name: coachNames.get(id) || null, service: sv.id });
  }

  upcomingAll.sort((a, b) => a.date.localeCompare(b.date) || a.mins - b.mins);
  const value = {
    from, to, low: PRIVATE_LOW, expiryWarnDays: EXPIRY_WARN_DAYS, clients: out, upcoming: upcomingAll.slice(0, 60), packError,
    today: todayAll.sort((a, b) => a.mins - b.mins), todayDate: nowDate,
    lessons: lessonsAll,
    services: services.map(s => ({ id: s.id, name: s.service_name,
      minutes: Number(s.duration) > 300 ? Math.round(Number(s.duration) / 60) : Number(s.duration) || null,
      coachIds: (s.providers || []).map(p => String(p && typeof p === 'object' ? p.id : p)) })),
    coaches: svcCoaches, bookings: bookings.length,
    counts: { live: lastBookings.length, upcoming: upcomingAll.length,
              past: bookings.filter(b => !cancelledBooking(b)).length - upcomingAll.length },
    packUrl: PACK_URL || null, updatedAt: new Date().toISOString(),
  };
  privCache = { at: Date.now(), value };
  return value;
}

/* ---------------------------------------------------- booking a private */

/**
 * Creates an appointment booking. Field formats are copied from an existing
 * booking (date as YYYY-MM-DD or not, time with or without seconds,
 * timezone, location, recurrence type), because Mariana Tek's appointment
 * API isn't documented publicly and its own records are the best spec.
 * Mariana Tek's error text is passed through word for word.
 */
/** Gym-local date + HH:MM -> UTC "YYYY-MM-DDTHH:MM:SSZ", DST-correct for Chicago. */
function chicagoToUtcZ(date, h, m) {
  for (const off of ['-06:00', '-05:00']) {
    const d = new Date(`${date}T${pad(h)}:${pad(m)}:00${off}`);
    const c = gymClock(d.toISOString());
    if (c.date === date && c.mins === h * 60 + m) return d.toISOString().replace(/\.\d{3}Z$/, 'Z');
  }
  throw new Error('Couldn\'t work out that time in Central time.');
}

function hhmm(t) { const m = String(t).match(/^(\d{1,2}):(\d{2})$/); return m ? [Number(m[1]), Number(m[2])] : null; }
const pad = n => String(n).padStart(2, '0');

/**
 * One participant, the client, mirroring the gym's own 21 bookings (probe):
 * is_guest false and every payment field null — Mariana Tek doesn't attach
 * the pack at booking. Email copies the template's habit: if existing
 * bookings carry an empty string, so does this; otherwise the client's own.
 */
async function participantFor(uid, tpl) {
  const tp = (tpl && tpl.metadata && Array.isArray(tpl.metadata.participants) && tpl.metadata.participants[0]) || null;
  let email = '';
  if (!tp || (tp.email != null && String(tp.email).trim() !== '')) {
    try { const u = await get(`/users/${encodeURIComponent(uid)}`); email = String(((u.data || {}).attributes || {}).email || ''); } catch {}
  }
  return { is_guest: false, email, payment_method: null, payment_method_id: null,
           payment_transaction_id: null, payment_method_name: null };
}

async function bookPrivate({ cid, date, time, pid, serviceId, force = false }) {
  if (!cid) throw new Error('Pick a client from the list.');
  let uid = tokens.get(String(cid));
  if (!uid) {                       // server restarted since the page loaded: rebuild the list once
    await privates({ fresh: true });
    uid = tokens.get(String(cid));
  }
  if (!uid) throw new Error('That client isn\'t on the current list. Refresh Privates and try again.');
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date || '')) throw new Error('Pick a date.');
  const hm = hhmm(time); if (!hm) throw new Error('Pick a start time.');
  const services = await privateServices();
  const sv = services.find(s => String(s.id) === String(serviceId)) || services[0];
  if (!sv) throw new Error('No private-lesson service found in Mariana Tek.');
  const prov = (sv.providers || []).find(p => String(p && typeof p === 'object' ? p.id : p) === String(pid));
  if (!prov) throw new Error('That coach isn\'t set up to teach this service in Mariana Tek.');

  const tpl = lastBookings.find(b => String(b.service_id) === String(sv.id)) || lastBookings[0] || {};
  // Mariana Tek gives duration in SECONDS (the probe's service said 3600).
  const durRaw = Number(sv.duration || tpl.duration || 3600);
  const dur = durRaw > 300 ? Math.round(durRaw / 60) : durRaw;     // minutes
  if (dur < 10 || dur > 240) throw new Error(`Service length looks wrong (${durRaw}). Not booking.`);
  const endMins = hm[0] * 60 + hm[1] + dur;
  if (endMins >= 1440) throw new Error('That lesson would run past midnight. Pick an earlier time.');
  // Live bookings: start_time/end_time "HH:MM", start_date a UTC timestamp.
  const withSecs = /:\d{2}:\d{2}$/.test(String(tpl.start_time || ''));
  const fmtT = (h, m) => `${pad(h)}:${pad(m)}${withSecs ? ':00' : ''}`;
  const tsDates = !tpl.start_date || /T\d/.test(String(tpl.start_date));
  const eh = Math.floor(endMins / 60), em = endMins % 60;
  const body = {
    service_id: sv.id,
    customer_id: String(uid),
    providers: [{ id: prov.id != null ? prov.id : prov, type: prov.type || 'employee' }],
    number_of_people: 1,
    start_date: tsDates ? chicagoToUtcZ(date, hm[0], hm[1]) : date,
    end_date: tsDates ? chicagoToUtcZ(date, eh, em) : date,
    start_time: fmtT(hm[0], hm[1]), end_time: fmtT(eh, em),
    duration: durRaw > 300 ? durRaw : dur * 60,      // back to seconds, as Mariana Tek stores it
    timezone: tpl.timezone || TZ,
    ...(tpl.location_id ? { location_id: tpl.location_id } : (sv.locations && sv.locations[0] ? { location_id: String(sv.locations[0].id || sv.locations[0]) } : { location_id: LOCATION })),
    // Never copy a repeating setting: the template may be a weekly series,
    // and a one-off booking must not become one. Only a clearly one-time
    // value is passed along; otherwise Mariana Tek's default applies.
    recurrence_type: 'NONE',          // every live booking is NONE; a one-off must never repeat
    status: 'SCHEDULED',
    metadata: { defer_payment: false, participants: [await participantFor(uid, tpl)] },
    // Only when the coach confirmed "book anyway" after a conflict — the same
    // override the desk uses (no coach has appointment availability set).
    ...(force ? { is_forced_booking: true } : {}),
  };
  let r;
  const t0 = Date.now();
  console.log('book private: POST start', JSON.stringify({ ...body, customer_id: '…',
    metadata: { ...body.metadata, participants: body.metadata.participants.map(p => ({ ...p, email: p.email ? '…' : '' })) } }));
  // Live 422 said EVERY field was required while all were sent: the body
  // wasn't being read. Errors come back under "data", so try the body
  // wrapped in {data: ...}, then plain JSON. A reply that still lists every
  // field as missing means nothing was read, so nothing was created and the
  // next shape is safe to try. Any other reply (success or a real error) stops.
  const notRead = e => {
    const d = e && e.body && (e.body.data || e.body.errors || e.body);
    return e && e.status === 422 && d && typeof d === 'object' && ['service_id', 'customer_id', 'start_date'].every(k => k in d);
  };
  const shapes = [
    { label: 'jsonapi+data', contentType: 'application/vnd.api+json', body: { data: body } },
    { label: 'json+data', contentType: 'application/json', body: { data: body } },
    { label: 'json', contentType: 'application/json', body },
  ];
  try {
    let lastErr;
    for (const sh of shapes) {
      try {
        r = await appt('/appointments/bookings', {}, { method: 'POST', body: sh.body, contentType: sh.contentType });
        console.log(`book private: POST ok (${sh.label}) in ${Date.now() - t0}ms`);
        lastErr = null; break;
      } catch (e) {
        lastErr = e;
        console.log(`book private: ${sh.label} -> ${e.status || ''} ${notRead(e) ? '(body not read)' : e.message.slice(0, 200)}`);
        if (!notRead(e)) break;
      }
    }
    if (lastErr) throw lastErr;
  }
  catch (e) {
    console.log(`book private: POST failed in ${Date.now() - t0}ms: ${e.message}`);
    if (e.body) console.log('book private: Mariana Tek said', JSON.stringify(e.body).slice(0, 800));
    if (e.name === 'TimeoutError' || /aborted|timeout/i.test(e.message)) throw new Error('Mariana Tek didn\'t answer within 20 seconds. Check Mariana Tek before trying again: the booking may have gone through.');
    // Availability conflict: say it plainly and let the coach choose to override.
    const conf = e.body && (e.body.error || e.body);
    if (conf && conf.type === 'BOOKING_CONFLICT') {
      const items = ((conf.details && conf.details.conflicting_dates) || []).flatMap(d => (d.conflicts || []).map(c => c.code));
      const why = items.includes('PROVIDER_UNAVAILABLE') ? 'isn\'t marked available for appointments then in Mariana Tek'
        : items.some(c => /OVERLAP|BOOKED|CONFLICT/i.test(c)) ? 'already has something booked then' : `has a conflict (${items.join(', ') || 'unspecified'})`;
      const err = new Error(`${coachNames.get(String(pid)) || 'That coach'} ${why}.`);
      err.conflict = true; err.codes = items;
      throw err;
    }
    if (e.status === 403) throw new Error('Mariana Tek refused: the API key doesn\'t have permission to create appointment bookings. Ask integrations@marianatek.com to add it.');
    throw new Error(e.message.replace(/ on \/appointments\/bookings/, ''));
  }
  privCache = null;
  const made = (r && (r.data || r)) || {};
  return { ok: true, booking: made.id != null ? String(made.id) : null };
}

/** Coaches on the private services, named — without rebuilding the whole
 *  Privates list (that's dozens of calls; booking must stay fast). */
async function privateCoaches(today) {
  if (privCache && privCache.value && privCache.value.coaches) return privCache.value.coaches;
  const services = await privateServices();
  await loadCoachNames(today);
  const out = [];
  for (const sv of services) for (const p of sv.providers || []) {
    const id = String(p && typeof p === 'object' ? p.id : p);
    if (!out.some(x => x.pid === id)) out.push({ pid: id, type: (p && p.type) || 'employee', name: coachNames.get(id) || await coachName(id) });
  }
  return out;
}

/** Which Mariana Tek coach (employee id) is this staff member? By name. */
function coachIdFor(staffName, coaches, same) {
  const hit = (coaches || []).find(c => c.name && same(c.name, staffName));
  return hit ? hit.pid : null;
}

/* ---------------------------------------------------------- time clock */

/**
 * Clocking in and out writes to Mariana Tek's own Time Clock, the one the
 * Biz app and the Admin "Time Clock" page use, so the Employee Payroll report
 * Kendall runs sees these shifts like any other.
 *
 * Endpoints, from the Admin API (JSON:API, like the rest):
 *   POST /time_clock_shifts/clock_in   data.attributes: employee, location (+ shift_type, note)
 *   POST /time_clock_shifts/clock_out  data.attributes: employee, location
 *   GET  /time_clock_shifts            the employee's own shifts (all, with can_manage_shifts)
 *   GET  /shift_types                  the pay categories (Admin → Time Clock → Edit Shift Types)
 * The key needs "can_clock_in_out" for its own shifts, or "can_manage_shifts"
 * to clock coaches in on their behalf, which is what this app does.
 *
 * Categories map to Mariana Tek shift types by name. Override with
 * MT_SHIFT_TYPES="coaching:12,private:13,admin:14" if the names don't match.
 */
const TC_PATH = (process.env.MT_TIMECLOCK_PATH || '/time_clock_shifts').trim();
const CATEGORIES = [
  // "Private Coaching" is a private, not coaching: the specific words win.
  { key: 'coaching', label: 'Coaching', match: n => /coach|instruct|class/i.test(n) && !/private|personal|admin/i.test(n) },
  { key: 'private', label: 'Private Lesson', match: n => /private|personal|\bpt\b/i.test(n) },
  { key: 'admin', label: 'Admin', match: n => /admin|office|desk|front/i.test(n) },
];
const TYPE_OVERRIDE = Object.fromEntries((process.env.MT_SHIFT_TYPES || '').split(',')
  .map(x => x.split(':').map(s => s.trim())).filter(([k, v]) => k && v));

let typeCache = null;
async function shiftTypes() {
  if (typeCache && Date.now() - typeCache.at < 30 * 60 * 1000) return typeCache.list;
  const { data } = await getAll('/shift_types', { page_size: 100 });
  const list = data.map(t => ({ id: String(t.id), name: String(first(t.attributes || {}, 'name', 'display_name') || '') }))
    .filter(t => t.name);
  typeCache = { at: Date.now(), list };
  return list;
}

/** category key -> { id, name } of the matching Mariana Tek shift type, or null. */
async function typeMap() {
  let types = [];
  try { types = await shiftTypes(); } catch (e) { console.error('shift types:', e.message); }
  const out = {};
  for (const c of CATEGORIES) {
    const forced = TYPE_OVERRIDE[c.key];
    const hit = forced ? types.find(t => t.id === String(forced)) || { id: String(forced), name: c.label }
      : types.find(t => c.match(t.name));
    out[c.key] = hit || null;
  }
  return { map: out, types };
}

/**
 * Staff tab name -> Mariana Tek employee id. Explicit MT_EMPLOYEE_IDS
 * ("david@x.com:123,kendall@y.com:456") wins; otherwise the coaches on the
 * private-lesson service, then the employee list, matched by name.
 */
const EMP_OVERRIDE = Object.fromEntries((process.env.MT_EMPLOYEE_IDS || '').split(',')
  .map(x => x.split(':').map(s => s.trim())).filter(([k, v]) => k && v).map(([k, v]) => [k.toLowerCase(), v]));
const empIds = new Map();      // staff name -> employee id
async function employeeIdFor(staff, same) {
  if (EMP_OVERRIDE[staff.email]) return EMP_OVERRIDE[staff.email];
  if (empIds.has(staff.name)) return empIds.get(staff.name);
  let id = null;
  try {
    const today = new Intl.DateTimeFormat('en-CA', { timeZone: TZ }).format(new Date());
    id = coachIdFor(staff.name, await privateCoaches(today), same);
  } catch {}
  if (!id) {
    try {
      const { data } = await getAll('/employees', { page_size: 100 });
      const hit = data.find(e => {
        const a = e.attributes || {};
        const n = first(a, 'full_name', 'display_name', 'name') ||
          [first(a, 'first_name'), first(a, 'last_name')].filter(Boolean).join(' ');
        return n && same(n, staff.name);
      });
      if (hit) id = String(hit.id);
    } catch (e) { console.error('employees:', e.message); }
  }
  if (id) empIds.set(staff.name, id);
  return id;
}

/** "2026-12-04T14:05:00Z" from whichever field Mariana Tek uses. */
const shiftStart = a => first(a, 'start_datetime', 'clock_in_datetime', 'clock_in_time', 'start', 'started_at', 'clock_in');
const shiftEnd = a => first(a, 'end_datetime', 'clock_out_datetime', 'clock_out_time', 'end', 'ended_at', 'clock_out');
const shiftEmp = s => String(relId(s, 'employee') || (s.attributes || {}).employee || '');
const shiftTypeId = s => {
  const a = s.attributes || {};
  const v = relId(s, 'shift_type') || a.shift_type;
  return v == null ? null : String(typeof v === 'object' ? v.id : v);
};

// Last punch the app made per employee: a fallback if the list can't be read.
const lastPunch = new Map();   // empId -> { category, since, note } | null

/** This employee's shifts that started on or after `fromIso` (gym date). */
const shiftMemo = new Map();   // empId|from -> { at, p }
const forgetShifts = () => shiftMemo.clear();
/** One clock-in used to read the same timesheet four or five times (before
 *  the punch, after it for the card, again for the day list). Reads are now
 *  shared for 20 seconds and thrown away the moment anything is written. */
function shiftsFor(empId, fromIso) {
  const k = empId + '|' + fromIso, hit = shiftMemo.get(k);
  if (hit && Date.now() - hit.at < 20 * 1000) return hit.p;
  const p = readShifts(empId, fromIso);
  shiftMemo.set(k, { at: Date.now(), p });
  p.catch(() => shiftMemo.delete(k));
  return p;
}
async function readShifts(empId, fromIso) {
  const { data } = await getAll(TC_PATH, {
    employee: empId, location: LOCATION, page_size: 100, ordering: '-start_datetime',
    min_start_date: fromIso,
  });
  return data
    .filter(s => shiftEmp(s) === String(empId) || !shiftEmp(s))
    .map(s => {
      const a = s.attributes || {};
      const start = shiftStart(a), end = shiftEnd(a);
      return { id: String(s.id), start, end: end || null, type: shiftTypeId(s),
               note: String(first(a, 'note', 'notes', 'shift_note') || ''),
               date: start ? gymClock(start).date : null };
    })
    .filter(s => s.start);
}

const catOfType = (map, typeId) => {
  for (const c of CATEGORIES) if (map[c.key] && map[c.key].id === String(typeId)) return c.key;
  return null;
};

/**
 * Where this coach stands: on the clock or not, and this week's hours by
 * category, so they can see what Kendall will see before payroll.
 */
async function clockStatus(staff, same, weekStart) {
  const empId = await employeeIdFor(staff, same);
  const { map } = await typeMap();
  const categories = CATEGORIES.map(c => ({ key: c.key, label: c.label, type: map[c.key] ? map[c.key].name : null }));
  if (!empId) return { empKnown: false, categories, on: null, week: null };

  let shifts = null, listError = null;
  try { shifts = await shiftsFor(empId, addDaysIso(weekStart, -1)); } catch (e) { listError = e.message; }

  let on = null;
  if (shifts) {
    const open = shifts.filter(s => !s.end).sort((a, b) => String(b.start).localeCompare(String(a.start)))[0];
    if (open) {
      const memo = lastPunch.get(empId);
      on = { since: open.start, category: catOfType(map, open.type) || (memo && memo.category) || null, note: open.note || (memo && memo.note) || '' };
    }
  } else {
    on = lastPunch.get(empId) || null;
  }

  let week = null;
  if (shifts) {
    const totals = Object.fromEntries(CATEGORIES.map(c => [c.key, 0]));
    let other = 0;
    const now = Date.now();
    const list = [];
    for (const s of shifts) {
      if (!s.date || s.date < weekStart) continue;
      const mins = Math.max(0, ((s.end ? Date.parse(s.end) : now) - Date.parse(s.start)) / 60000);
      const cat = catOfType(map, s.type);
      if (cat) totals[cat] += mins; else other += mins;
      list.push({ date: s.date, in: gymClock(s.start).time, out: s.end ? gymClock(s.end).time : null,
                  category: cat, hours: Math.round(mins / 6) / 10, note: s.note });
    }
    list.sort((a, b) => b.date.localeCompare(a.date) || 0);
    week = { from: weekStart, totals: Object.fromEntries(Object.entries(totals).map(([k, m]) => [k, Math.round(m / 6) / 10])),
             other: Math.round(other / 6) / 10, shifts: list.slice(0, 30) };
  }
  return { empKnown: true, categories, on, week, listError };
}

function tcError(e, verb) {
  const msg = e.body && ((Array.isArray(e.body.errors) && e.body.errors.map(x => x.detail || x.title).filter(Boolean).join('; '))
    || e.body.detail || e.body.error) || '';
  if (e.status === 403) return new Error(`Mariana Tek refused to clock you ${verb}: the API key needs the "manage shifts" (or "clock in/out") permission. Ask integrations@marianatek.com to add it.`);
  if (e.status === 404 || e.status === 405) return new Error(`Mariana Tek has no clock-${verb} endpoint where the app looked (${TC_PATH}/clock_${verb}). Use the Biz app for now.`);
  if (e.status >= 500) return new Error(`Mariana Tek's server had an error (${e.status}) and nothing was saved. It isn't anything you did. Use the Biz app for this one for now.`);
  return new Error(`Mariana Tek ${e.status || ''} on clock-${verb}${msg ? ': ' + (typeof msg === 'string' ? msg : JSON.stringify(msg)) : ''}`.replace(/\s+/g, ' '));
}

/**
 * Mariana Tek doesn't publish the body format for time clock writes, and a
 * format it doesn't expect can come back as a 500 rather than a clear 400.
 * So a write tries a few standard JSON:API shapes in turn, and remembers
 * whichever one Mariana Tek accepts. Before each retry after a 5xx it reads
 * the timesheet back (`landed`), because a server error can still have
 * saved the shift, and sending it again would put it on twice.
 */
const ID_KEYS = { employee: 'employees', location: 'locations', shift_type: 'shift_types' };
function bodyShapes(attrs) {
  const withNote = 'note' in attrs;
  const strIds = { ...attrs }, rest = { ...attrs }, rel = {};
  for (const k of Object.keys(ID_KEYS)) if (k in attrs) {
    strIds[k] = String(attrs[k]);
    rel[k] = { data: { type: ID_KEYS[k], id: String(attrs[k]) } }; delete rest[k];
  }
  const noNote = o => { const c = { ...o }; delete c.note; return c; };
  const wrap = (attributes, relationships) => ({ data: { type: 'time_clock_shifts', attributes, ...(relationships ? { relationships } : {}) } });
  return [
    { label: 'attributes', body: wrap(attrs) },
    withNote && { label: 'attributes-no-note', body: wrap(noNote(attrs)) },
    { label: 'string-ids', body: wrap(strIds) },
    { label: 'relationships', body: wrap(rest, rel) },
    withNote && { label: 'relationships-no-note', body: wrap(noNote(rest), rel) },
  ].filter(Boolean);
}
const goodShape = {};          // write kind -> label that worked
const tcLog = [];              // recent refusals, for /api/clock/probe (validation text, no member data)
async function tcWrite(kind, path, attrs, landed) {
  forgetShifts();
  try { return await tcWriteShapes(kind, path, attrs, landed); }
  finally { forgetShifts(); }
}
async function tcWriteShapes(kind, path, attrs, landed) {
  const list = bodyShapes(attrs);
  if (goodShape[kind]) list.sort((a, b) => (b.label === goodShape[kind]) - (a.label === goodShape[kind]));
  let lastErr;
  for (const sh of list) {
    try {
      const r = await appt(path, {}, { method: 'POST', body: sh.body });
      if (goodShape[kind] !== sh.label) console.log(`time clock ${kind}: Mariana Tek accepted the "${sh.label}" shape`);
      goodShape[kind] = sh.label;
      return { r, noteDropped: /no-note/.test(sh.label) };
    } catch (e) {
      lastErr = e;
      const said = e.body ? JSON.stringify(e.body).slice(0, 400) : e.message.slice(0, 200);
      console.log(`time clock ${kind} (${sh.label}) -> ${e.status || ''} ${said}`);
      tcLog.unshift({ at: new Date().toISOString(), kind, shape: sh.label, status: e.status || null, said });
      tcLog.length = Math.min(tcLog.length, 12);
      if (e.name === 'TimeoutError' || /aborted|timeout/i.test(e.message)) throw e;
      if (!(e.status >= 500 || e.status === 400 || e.status === 422)) throw e;   // permissions, not the format
      if (e.status >= 500 && landed) {
        forgetShifts();   // the check has to see the timesheet as it is now
        try { if (await landed()) { console.log(`time clock ${kind}: saved despite the ${e.status}`); return { r: null, landed: true }; } } catch {}
      }
    }
  }
  throw lastErr;
}

async function punch(verb, attributes) {
  const emp = String(attributes.employee);
  const today = new Intl.DateTimeFormat('en-CA', { timeZone: TZ }).format(new Date());
  const openNow = async () => (await shiftsFor(emp, addDaysIso(today, -1))).some(s => !s.end);
  try {
    return (await tcWrite(`clock_${verb}`, `${TC_PATH}/clock_${verb}`, attributes,
      async () => verb === 'in' ? openNow() : !(await openNow()))).r;
  } catch (e) {
    if (e.name === 'TimeoutError' || /aborted|timeout/i.test(e.message)) {
      throw new Error(`Mariana Tek didn't answer within 20 seconds. Pull down to refresh before trying again: the clock-${verb} may have gone through.`);
    }
    throw tcError(e, verb);
  }
}

/**
 * Clock a coach in under a category. If they're already on the clock (say,
 * Admin, and now a class is starting), the open shift is closed first, so
 * each stretch of time carries the one pay category it was worked under.
 */
async function clockIn(staff, same, { category, note }) {
  const cat = CATEGORIES.find(c => c.key === category);
  if (!cat) throw new Error('Pick Coaching, Private Lesson or Admin.');
  const empId = await employeeIdFor(staff, same);
  if (!empId) throw new Error(`"${staff.name}" on the Staff tab doesn't match an employee in Mariana Tek, so the app can't clock you in. Ask a scheduler to set MT_EMPLOYEE_IDS.`);
  const { map } = await typeMap();
  const type = map[cat.key];
  if (!type) throw new Error(`Mariana Tek has no "${cat.label}" shift type yet. In Mariana Tek Admin: Time Clock → Edit Shift Types → add "${cat.label}".`);

  const today = new Intl.DateTimeFormat('en-CA', { timeZone: TZ }).format(new Date());
  let open = null;
  try { open = (await shiftsFor(empId, addDaysIso(today, -1))).find(s => !s.end) || null; }
  catch { open = lastPunch.get(empId) ? { from: 'memo' } : null; }
  let switched = false;
  if (open) {
    try { await punch('out', { employee: Number(empId) || empId, location: Number(LOCATION) || LOCATION }); switched = true; }
    catch (e) { if (open.from !== 'memo') throw e; }   // memo may be stale; a real open shift must close
  }
  const attrs = { employee: Number(empId) || empId, location: Number(LOCATION) || LOCATION,
                  shift_type: Number(type.id) || type.id };
  const n = String(note || '').trim().slice(0, 200);
  if (n) attrs.note = n;
  try { await punch('in', attrs); }
  catch (e) {
    // If the note is what Mariana Tek objects to, the punch matters more.
    if (n && /note/i.test(e.message)) { delete attrs.note; await punch('in', attrs); }
    else throw e;
  }
  lastPunch.set(empId, { category: cat.key, since: new Date().toISOString(), note: n });
  return { ok: true, category: cat.key, type: type.name, switched };
}

async function clockOut(staff, same) {
  const empId = await employeeIdFor(staff, same);
  if (!empId) throw new Error(`"${staff.name}" on the Staff tab doesn't match an employee in Mariana Tek.`);
  await punch('out', { employee: Number(empId) || empId, location: Number(LOCATION) || LOCATION });
  lastPunch.set(empId, null);
  return { ok: true };
}

/** This employee's shifts that touch `date`, as gym-local minute ranges. */
async function shiftsOn(staff, same, date) {
  const all = await shiftsSince(staff, same, date);
  return all == null ? null : all.filter(s => s.date === date);
}

/** Every shift of this employee from `from` (gym date) on, one read, as
 *  gym-local minute ranges per date. For catching up on past weeks. */
async function shiftsSince(staff, same, from) {
  const empId = await employeeIdFor(staff, same);
  if (!empId) return null;
  const { map } = await typeMap();
  const list = await shiftsFor(empId, addDaysIso(from, -1));
  const nowIso = new Date().toISOString();
  return list.filter(s => s.date && s.date >= from).map(s => {
    const a = gymClock(s.start), b = gymClock(s.end || nowIso);
    return { date: s.date, start: a.mins, end: b.date === s.date ? b.mins : 1440, open: !s.end,
             in: a.time, out: s.end ? b.time : null, category: catOfType(map, s.type), note: s.note };
  }).sort((x, y) => x.date.localeCompare(y.date) || x.start - y.start);
}

/**
 * Record a shift after the fact with the coach's own in/out times: the
 * "confirm I taught it" path. POST /time_clock_shifts with start and end,
 * like Admin → Time Clock → Add Shift. Field names for the times are taken
 * from an existing shift record when there is one; the created record is read
 * back, and if Mariana Tek didn't keep the times it's patched, or removed so
 * nothing wrong is left on the timesheet.
 */
let timeKeys = null;
async function shiftTimeKeys() {
  if (timeKeys) return timeKeys;
  const forced = (process.env.MT_SHIFT_TIME_FIELDS || '').split(',').map(x => x.trim()).filter(Boolean);
  if (forced.length === 2) return (timeKeys = forced);
  try {
    const r = await get(TC_PATH, { page_size: 1 });
    const a = ((r.data || [])[0] || {}).attributes || {};
    const keys = Object.keys(a);
    const st = ['start_datetime', 'clock_in_datetime', 'clock_in_time', 'start', 'started_at', 'clock_in'].find(k => keys.includes(k));
    const en = ['end_datetime', 'clock_out_datetime', 'clock_out_time', 'end', 'ended_at', 'clock_out'].find(k => keys.includes(k));
    if (st && en) return (timeKeys = [st, en]);
  } catch {}
  return ['start_datetime', 'end_datetime'];       // not cached: try to learn again next time
}

async function logShift(staff, same, { category, date, start, end, note }) {
  const cat = CATEGORIES.find(c => c.key === category);
  if (!cat) throw new Error('Pick Coaching, Private Lesson or Admin.');
  const empId = await employeeIdFor(staff, same);
  if (!empId) throw new Error(`"${staff.name}" on the Staff tab doesn't match an employee in Mariana Tek.`);
  const { map } = await typeMap();
  const type = map[cat.key];
  if (!type) throw new Error(`Mariana Tek has no "${cat.label}" shift type yet. Add it in Admin → Time Clock → Edit Shift Types.`);
  const [sh, sm] = start.split(':').map(Number), [eh, em] = end.split(':').map(Number);
  const startZ = chicagoToUtcZ(date, sh, sm), endZ = chicagoToUtcZ(date, eh, em);
  const [kIn, kOut] = await shiftTimeKeys();
  const attrs = { employee: Number(empId) || empId, location: Number(LOCATION) || LOCATION,
                  shift_type: Number(type.id) || type.id, [kIn]: startZ, [kOut]: endZ };
  const n = String(note || '').trim().slice(0, 200);
  if (n) attrs.note = n;

  let made;
  const near0 = (a, b) => a && Math.abs(Date.parse(a) - Date.parse(b)) < 2 * 60 * 1000;
  try {
    const w = await tcWrite('create', TC_PATH, attrs,
      async () => (await shiftsFor(empId, addDaysIso(date, -1))).some(x => near0(x.start, startZ)));
    if (w.landed) return { ok: true, id: null, type: type.name };
    made = w.r;
  }
  catch (e) {
    if (e.name === 'TimeoutError' || /aborted|timeout/i.test(e.message)) throw new Error('Mariana Tek didn\'t answer within 20 seconds. Check your week\'s hours before trying again: it may have saved.');
    if (e.status === 403) throw new Error('Mariana Tek refused: the API key needs the "manage shifts" permission to add shifts with set times. Ask integrations@marianatek.com.');
    throw tcError(e, 'in');
  }
  const rec = (made && made.data) || {};
  const id = rec.id != null ? String(rec.id) : null;
  const near = (a, b) => a && Math.abs(Date.parse(a) - Date.parse(b)) < 2 * 60 * 1000;
  const kept = r => { const a = (r && r.attributes) || {}; return near(shiftStart(a), startZ) && near(shiftEnd(a), endZ); };
  if (id && !kept(rec)) {
    forgetShifts();
    // Mariana Tek took the shift but not the times: try setting them, else undo.
    try {
      const p = await appt(`${TC_PATH}/${encodeURIComponent(id)}`, {}, { method: 'PATCH',
        body: { data: { type: 'time_clock_shifts', id, attributes: { [kIn]: startZ, [kOut]: endZ } } } });
      if (kept(p && p.data)) return { ok: true, id, type: type.name, patched: true };
    } catch {}
    try { await appt(`${TC_PATH}/${encodeURIComponent(id)}`, {}, { method: 'DELETE' }); } catch {}
    timeKeys = null;
    throw new Error('Mariana Tek saved the shift without your times, so the app removed it. Nothing is on your timesheet: ask Kendall to add it in Time Clock → Add Shift.');
  }
  return { ok: true, id, type: type.name };
}

/** Field names only, never values: what the time clock records look like. */
async function probeClock(staff, same) {
  const out = { path: TC_PATH };
  try { const { map, types } = await typeMap(); out.shiftTypes = types.map(t => t.name); out.mapped = Object.fromEntries(Object.entries(map).map(([k, v]) => [k, v ? v.name : null])); }
  catch (e) { out.shiftTypes = { error: e.message }; }
  try { out.employeeFound = !!(await employeeIdFor(staff, same)); } catch (e) { out.employeeFound = { error: e.message }; }
  try {
    const r = await get(TC_PATH, { page_size: 3 });
    const s = (r.data || [])[0];
    out.shifts = { count: (r.data || []).length, meta: r.meta ? Object.keys(r.meta) : null,
      sample: s ? { attributes: Object.keys(s.attributes || {}).sort(), relationships: Object.keys(s.relationships || {}).sort() } : null };
  } catch (e) { out.shifts = { error: e.message }; }
  // What Mariana Tek says it accepts: DRF answers OPTIONS with each write's
  // fields (name, type, required). Field definitions only, no records.
  const fieldsOf = async path => {
    try {
      const res = await fetch(BASE + path, { method: 'OPTIONS', headers: { Authorization: `Bearer ${KEY}`, Accept: 'application/vnd.api+json' },
        signal: AbortSignal.timeout(15000) });
      const text = await res.text(); let j = null; try { j = JSON.parse(text); } catch {}
      const post = j && j.actions && (j.actions.POST || j.actions.PUT);
      if (!post) return { status: res.status, keys: j ? Object.keys(j) : null, text: j ? undefined : text.slice(0, 160) };
      return { status: res.status, fields: Object.fromEntries(Object.entries(post).map(([k, v]) =>
        [k, [v.type, v.required ? 'required' : '', v.read_only ? 'read-only' : ''].filter(Boolean).join(' ')])) };
    } catch (e) { return { error: e.message }; }
  };
  out.accepts = { create: await fieldsOf(TC_PATH), clockIn: await fieldsOf(`${TC_PATH}/clock_in`) };
  out.workingShapes = { ...goodShape };
  out.recentRefusals = tcLog;
  return out;
}

const uidForToken = cid => tokens.get(String(cid || '')) || null;
/* ------------------------------------------- can the app write credits? */

/**
 * Read-only. Asks Mariana Tek which methods the key may use on credit
 * transactions and appointment bookings (HTTP OPTIONS changes nothing), and
 * lists the field names and enum values those records carry, so deducting a
 * real credit can be built on what this account actually allows instead of
 * a guess. Never includes names, emails or member ids.
 */
async function probeCredits() {
  const opt = async (url, accept = 'application/vnd.api+json') => {
    try {
      const r = await fetch(url, { method: 'OPTIONS', headers: { Authorization: `Bearer ${KEY}`, Accept: accept },
                                   signal: AbortSignal.timeout(15000) });
      const text = await r.text(); let j = null; try { j = JSON.parse(text); } catch {}
      return { status: r.status, allow: r.headers.get('allow'),
               actions: j && j.actions ? Object.fromEntries(Object.entries(j.actions).map(([m, f]) => [m, Object.keys(f || {})])) : null,
               note: !j ? text.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 160) : undefined };
    } catch (e) { return { error: e.message }; }
  };
  const out = {};
  out.creditTransactions = await opt(`${BASE}/credit_transactions`);
  try {
    const { data } = await getAll(CREDITS_PATH, { page_size: 50 });
    const vals = k => [...new Set(data.map(t => (t.attributes || {})[k]).filter(v => v != null))].slice(0, 15);
    out.creditTransactions.sampleCount = data.length;
    out.creditTransactions.fields = [...new Set(data.flatMap(t => Object.keys(t.attributes || {})))];
    out.creditTransactions.relationships = [...new Set(data.flatMap(t => Object.keys(t.relationships || {})))];
    out.creditTransactions.origination_type = vals('origination_type');
    out.creditTransactions.transaction_type = vals('transaction_type');
    out.creditTransactions.credit_names = vals('credit_name');
    const one = data[0] && data[0].id;
    if (one) out.creditTransactionOne = await opt(`${BASE}/credit_transactions/${encodeURIComponent(one)}`);
  } catch (e) { out.creditTransactions.listError = e.message; }
  // Does the key accept a POST at all? An EMPTY body (no user, no credit,
  // no amount) can't create anything: a 405 means writing isn't allowed;
  // a 400/422 lists the fields a real entry needs.
  try {
    const r = await post('/credit_transactions', { data: { type: 'credit_transactions', attributes: {} } });
    const errs = r.json && Array.isArray(r.json.errors)
      ? r.json.errors.map(e => [e.source && e.source.pointer, e.detail || e.title].filter(Boolean).join(': ')) : null;
    out.creditWriteCheck = { status: r.status, ok: r.ok,
      verdict: r.status === 405 ? 'POST not allowed' : r.status === 403 ? 'key lacks permission'
        : (r.status === 400 || r.status === 422) ? 'POST allowed; see required fields' : r.ok ? 'UNEXPECTED: accepted an empty entry' : 'unclear',
      errors: errs || (r.json ? JSON.stringify(r.json).slice(0, 400) : r.text.slice(0, 200)) };
  } catch (e) { out.creditWriteCheck = { error: e.message }; }
  out.paymentOptions = await opt(`${BASE}/payment_options`);
  try { await privates({ today: new Intl.DateTimeFormat('en-CA', { timeZone: TZ }).format(new Date()) }); } catch (e) { out.privatesError = e.message; }
  try {
    const b = (lastBookings || [])[0];
    out.bookingStatuses = [...new Set((lastBookings || []).map(x => x.status).filter(Boolean))];
    out.bookingFields = b ? Object.keys(b) : [];
    if (b && b.id != null) out.bookingOne = await opt(`${BASE}/appointments/bookings/${encodeURIComponent(b.id)}`, 'application/json');
  } catch (e) { out.bookingError = e.message; }
  return out;
}

/* ------------------------------------- deduction test (dry run only) */

/**
 * Finds the Mariana Tek account for one email (exact match required) and
 * lists its Private Lesson packages in full, plus the entry a deduction
 * would send. Writes nothing: it's how the shape of a real deduction gets
 * settled on the owner's own account before any member's balance is touched.
 */
async function creditTestDry(email) {
  email = String(email || '').toLowerCase().trim();
  let users = [];
  for (const params of [{ email }, { search: email }]) {
    try { users = (await getAll('/users', { ...params, page_size: 10 })).data || []; } catch {}
    users = users.filter(u => String(((u.attributes || {}).email) || '').toLowerCase().trim() === email);
    if (users.length) break;
  }
  if (users.length !== 1) return { ok: false, step: 'find account', found: users.length,
    message: users.length ? 'More than one Mariana Tek account has this email.' : 'No Mariana Tek account with exactly this email.' };
  const uid = String(users[0].id);
  const { data } = await getAll(CREDITS_PATH, { user: uid, page_size: 100 });
  const mine = data.filter(t => !relId(t, 'user') || String(relId(t, 'user')) === uid);
  const priv = mine.filter(t => PRIVATE_MATCH.test(String((t.attributes || {}).credit_name || '')));
  const packs = priv.map(t => ({ id: String(t.id), ...t.attributes,
    creditTypeId: relId(t, 'credit') || null, parent: relId(t, 'parent_credit_transaction') || null }));
  const target = packs.find(p => p.origination_type === 'complimentary' && !p.is_expired && (p.remaining_credits_cache || 0) > 0);
  return {
    ok: true, account: { id: uid, name: [users[0].attributes.first_name, users[0].attributes.last_name].filter(Boolean).join(' ') },
    privatePacks: packs,
    // Usage entries hang off a package via parent_credit_transaction; these
    // show what Mariana Tek itself writes when a credit is used.
    usageEntries: packs.filter(p => p.parent),
    testTarget: target ? target.id : null,
    wouldSend: target ? { data: { type: 'credit_transactions',
      attributes: { transaction_amount: -1, note: 'Gauntlet Coach test: private lesson completed' },
      relationships: { user: { data: { type: 'users', id: uid } },
        credit: { data: { type: 'credits', id: target.creditTypeId } },
        parent_credit_transaction: { data: { type: 'credit_transactions', id: target.id } } } } } : null,
    next: target ? 'Dry run only. Nothing was written.'
      : 'Give yourself 1 complimentary Private Lesson credit in Mariana Tek (Credits > Give Credits), then open this again.',
  };
}

/* ------------------------------------- appointment availability check */

/**
 * Read-only, plus one empty POST that can't create anything (no provider,
 * no times): what a coach's existing availability looks like, which
 * methods the endpoints accept, and what a new availability requires.
 */
async function availabilityCheck(pid, coaches) {
  const out = {};
  const prov = (coaches || []).find(c => String(c.pid) === String(pid));
  const today = new Intl.DateTimeFormat('en-CA', { timeZone: TZ }).format(new Date());
  const opt = async path => {
    try {
      const r = await fetch(BASE + path, { method: 'OPTIONS', headers: { Authorization: `Bearer ${KEY}`, Accept: 'application/json' },
                                           signal: AbortSignal.timeout(15000) });
      return { status: r.status, allow: r.headers.get('allow') };
    } catch (e) { return { error: e.message }; }
  };
  for (const path of ['/appointments/availabilities', '/appointments/timeblocks', '/appointments/schedules', '/appointments/working_hours']) {
    const o = { options: await opt(path) };
    if (pid) {
      try {
        const j = await appt(path, { provider_id: pid, provider_type: (prov && prov.type) || 'employee',
          start_date: utcZ(today, '00:00:00'), end_date: utcZ(addDaysIso(today, 14), '23:59:59'), per_page: 25 });
        const list = listOfAppt(j);
        o.count = list.length;
        o.sample = list.slice(0, 2);
        o.fields = [...new Set(list.flatMap(x => Object.keys(x || {})))];
      } catch (e) { o.readError = e.message.slice(0, 300); }
    }
    try {
      await appt(path, {}, { method: 'POST', body: {}, contentType: 'application/json' });
      o.emptyPost = 'UNEXPECTED: accepted';
    } catch (e) { o.emptyPost = { status: e.status, said: (e.body ? JSON.stringify(e.body) : e.message).slice(0, 500) }; }
    out[path] = o;
  }
  return out;
}

/* ------------------------------------------------------ member search */

/**
 * Mariana Tek's /users filters for names aren't documented and the ones
 * tried were ignored (a first-name search for a regular came back empty),
 * so the app keeps its own index: every member's id, first and last name
 * and email, paged in at boot and refreshed every 6 hours. Searching it is
 * instant, works from the first letter, and narrows as more is typed.
 * Credit balances are looked up separately for the names on screen.
 */
const IDX_REFRESH_MS = Number(process.env.MEMBER_INDEX_HOURS || 6) * 3600 * 1000;
const IDX_MAX_PAGES = Number(process.env.MEMBER_INDEX_MAX_PAGES || 400);
const idx = { list: [], at: 0, loading: null, loaded: 0, total: null, error: null,
              base: null, added: 0, fresh: null, freshAt: 0, reloadAt: 0 };
const FRESH_MS = 15 * 1000;              // look for new sign-ups at most this often
const RELOAD_GAP_MS = 5 * 60 * 1000;     // and re-read the whole list at most this often
const idxRow = u => {
  const a = u.attributes || {};
  const first = String(a.first_name || '').trim(), last = String(a.last_name || '').trim();
  return { uid: String(u.id), first, last, email: String(a.email || '').trim(),
           key: `${first} ${last}`.toLowerCase(), em: String(a.email || '').toLowerCase() };
};

/**
 * Picks up accounts made since the list was last read, so someone who just
 * signed up can be found right away instead of at the next 6-hour refresh.
 * Mariana Tek ignores the /users filters tried so far, and the list's order
 * isn't documented, so this reads both ends of it (asking for newest first)
 * and adds anyone unknown. If the member count grew by more than that found,
 * the new people are somewhere in the middle: re-read the whole list.
 */
function freshen() {
  if (idx.fresh) return idx.fresh;
  if (!idx.at || idx.loading || Date.now() - idx.freshAt < FRESH_MS) return null;
  idx.freshAt = Date.now();
  idx.fresh = (async () => {
    try {
      let head;
      try { head = await get('/users', { page_size: 100, page: 1, ordering: '-id' }); }
      catch { head = await get('/users', { page_size: 100, page: 1 }); }
      const pg = (head.meta && head.meta.pagination) || {};
      const tail = pg.pages > 1 ? await get('/users', { page_size: 100, page: pg.pages }) : {};
      const known = new Set(idx.list.map(m => m.uid));
      for (const u of [...(head.data || []), ...(tail.data || [])]) {
        if (known.has(String(u.id))) continue;
        known.add(String(u.id)); idx.list.push(idxRow(u)); idx.added++;
      }
      if (pg.count && idx.base != null && pg.count > idx.base + idx.added && Date.now() - idx.reloadAt > RELOAD_GAP_MS) {
        idx.reloadAt = Date.now();
        loadIndex().catch(() => {});
      }
    } catch (e) { console.error('member index, new sign-ups:', e.message); }
    finally { idx.fresh = null; }
  })();
  return idx.fresh;
}

function loadIndex() {
  if (idx.loading) return idx.loading;
  idx.loading = (async () => {
    const out = [];
    let page = 1, pages = null;
    idx.loaded = 0; idx.error = null;
    try {
      for (; page <= IDX_MAX_PAGES; page++) {
        const body = await get('/users', { page_size: 100, page });
        for (const u of body.data || []) out.push(idxRow(u));
        idx.loaded = out.length;
        const pg = body.meta && body.meta.pagination;
        if (pg && pg.pages) { pages = pg.pages; idx.total = pg.count || null; }
        if (!(body.data || []).length || (pages && page >= pages)) break;
        // Not the first build: swap in as soon as the new list is complete.
      }
      idx.list = out; idx.at = Date.now(); idx.base = idx.total; idx.added = 0;
      console.log(`member index: ${out.length} members in ${page} page(s)`);
    } catch (e) { idx.error = e.message; console.error('member index:', e.message); if (!idx.list.length) idx.list = out; }
    finally { idx.loading = null; }
  })();
  return idx.loading;
}
if (KEY) {
  setTimeout(() => loadIndex().catch(() => {}), 15000);
  setInterval(() => loadIndex().catch(() => {}), IDX_REFRESH_MS);
}

/** Member id behind a phone's code. DigitalOcean can run several copies of the
 *  app and restarts them on deploy, so this copy may not have handed the code
 *  out. Codes are the same everywhere, so rebuild them from the member list. */
async function uidOf(cid) {
  const t = String(cid || '');
  if (!tokens.has(t)) {
    if (!idx.at) await loadIndex();
    for (const m of idx.list) tokenFor(m.uid);
    if (!tokens.has(t)) { await freshen(); for (const m of idx.list) tokenFor(m.uid); }
  }
  return tokens.get(t);
}

/** Names only, instant. Every typed word must start a word of the name or
 *  appear in the email; first-name starts rank first. */
function searchMembers(q, limit = 15) {
  const terms = String(q || '').toLowerCase().trim().split(/\s+/).filter(Boolean);
  freshen();
  // checking: still looking for new sign-ups, so the phone should ask again.
  const status = { ready: !!idx.at, loading: !!idx.loading, checking: !!(idx.fresh || idx.loading),
                   loaded: idx.loaded, total: idx.total, error: idx.error };
  if (!terms.length) return { results: [], status };
  if (!idx.at && !idx.loading) loadIndex().catch(() => {});
  const scored = [];
  for (const m of idx.list) {
    const words = m.key.split(/[\s'-]+/).filter(Boolean);
    let score = 0, ok = true;
    for (const t of terms) {
      if (m.first.toLowerCase().startsWith(t)) score += 3;
      else if (words.some(w => w.startsWith(t))) score += 2;
      else if (m.em.includes(t)) score += 1;
      else { ok = false; break; }
    }
    if (ok) scored.push({ m, score });
  }
  scored.sort((a, b) => b.score - a.score || a.m.key.localeCompare(b.m.key));
  const results = scored.slice(0, limit).map(({ m }) => {
    const name = [m.first, m.last].filter(Boolean).join(' ') || 'Member';
    clientNames.set(m.uid, name);
    return { cid: tokenFor(m.uid), name, email: m.email ? m.email.replace(/^(.).*?(@.*)$/, '$1•••$2') : '' };
  });
  return { results, more: scored.length > limit ? scored.length - limit : 0, status };
}

/** Private Lesson balances for members already shown (by client token). */
async function packsFor(cids) {
  const list = [...new Set((cids || []).map(String))].slice(0, 15)
    .map(cid => ({ cid, uid: tokens.get(cid) })).filter(x => x.uid);
  await pool(list, async x => { try { x.pack = await packFor(x.uid); } catch (e) { x.pack = null; x.packError = e.message; } });
  return Object.fromEntries(list.map(x => [x.cid, { pack: x.pack, packError: x.packError || null }]));
}

/* ------------------------------- push private hours as availability */

/**
 * Mariana Tek keeps a coach's appointment availability as ONE record per
 * provider: { provider_id, provider_type, location_id, timezone,
 * is_available, availability: [{ day_of_week, start_time "HH:MM",
 * duration seconds }] } (seen live: day_of_week 1-5 for Mon-Fri).
 * Saving private hours replaces that list. Every write is re-read and
 * compared, so a body Mariana Tek silently ignores is caught instead of
 * reported as done; the previous list is returned so it can be put back.
 * Sunday is left out: whether Mariana Tek counts it as 0 or 7 hasn't been
 * seen yet.
 */
const AV_DOW = { Mon: 1, Tue: 2, Wed: 3, Thu: 4, Fri: 5, Sat: 6 };
const AV_PATH = '/appointments/availabilities';
const avKey = list => JSON.stringify([...(list || [])].map(a => [Number(a.day_of_week), String(a.start_time).slice(0, 5), Number(a.duration)])
  .sort((x, y) => x[0] - y[0] || x[1].localeCompare(y[1])));

async function readAvailability(pid, ptype) {
  const today = new Intl.DateTimeFormat('en-CA', { timeZone: TZ }).format(new Date());
  const list = listOfAppt(await appt(AV_PATH, { provider_id: pid, provider_type: ptype,
    start_date: utcZ(today, '00:00:00'), end_date: utcZ(addDaysIso(today, 14), '23:59:59'), per_page: 25 }));
  return list.filter(a => String(a.provider_id) === String(pid));
}

async function pushAvailability({ pid, ptype = 'employee', hours }) {
  if (!pid) throw new Error('This coach isn\'t set up on the private-lesson service in Mariana Tek.');
  const want = [];
  const skipped = [];
  for (const [day, ranges] of Object.entries(hours || {})) {
    if (!AV_DOW[day]) { skipped.push(day); continue; }
    for (const r of ranges) {
      const [sh, sm] = r.start.split(':').map(Number), [eh, em] = r.end.split(':').map(Number);
      want.push({ day_of_week: AV_DOW[day], start_time: r.start, duration: ((eh * 60 + em) - (sh * 60 + sm)) * 60 });
    }
  }
  const before = await readAvailability(pid, ptype);
  const rec = before[0] || null;
  const previous = rec ? rec.availability || [] : null;
  if (rec && avKey(previous) === avKey(want) && rec.is_available !== false) {
    return { ok: true, unchanged: true, id: String(rec.id), slots: want.length, skipped };
  }
  // Mariana Tek wants the provider on every write, PATCH included (live:
  // "Both provider_id and provider_type are required"). Everything else on
  // the existing record is sent back as it was.
  const keep = rec ? Object.fromEntries(Object.entries(rec).filter(([k]) =>
    ['location_id', 'timezone', 'skip_non_availability_validation'].includes(k))) : {};
  const body = { provider_id: String(pid), provider_type: (rec && rec.provider_type) || ptype,
    location_id: LOCATION, timezone: TZ, ...keep, is_available: true, availability: want };
  const shapes = [
    { label: 'jsonapi+data', contentType: 'application/vnd.api+json', body: { data: body } },
    { label: 'jsonapi', contentType: 'application/vnd.api+json', body },
  ];
  const methods = rec ? ['PATCH'] : ['POST'];   // PUT: 403 for this key
  const path = rec ? `${AV_PATH}/${encodeURIComponent(rec.id)}` : AV_PATH;
  const tried = [];
  for (const method of methods) {
    for (const sh of shapes) {
      try {
        // The provider goes on the URL too: with it only in the body,
        // live Mariana Tek still answered "Both provider_id and
        // provider_type are required" (the same pair its GET takes as query).
        await appt(path, { provider_id: body.provider_id, provider_type: body.provider_type },
                   { method, body: sh.body, contentType: sh.contentType });
      } catch (e) {
        tried.push(`${method} ${sh.label}: ${e.status || ''} ${e.message.replace(/^Mariana Tek \d+ on [^:]+: ?/, '').slice(0, 160)}`);
        if (e.status === 405) break;          // method not allowed: next method
        continue;
      }
      const after = await readAvailability(pid, ptype);
      const now = after.find(a => !rec || String(a.id) === String(rec.id)) || after[0];
      if (now && avKey(now.availability) === avKey(want)) {
        console.log(`availability ${pid}: ${method} ${sh.label} ok, ${want.length} slots`);
        return { ok: true, id: String(now.id), slots: want.length, previous, skipped, via: `${method} ${sh.label}` };
      }
      tried.push(`${method} ${sh.label}: accepted but Mariana Tek still shows the old hours`);
    }
  }
  console.log(`availability ${pid}: failed`, tried);
  const err = new Error('Mariana Tek didn\'t take the new hours: ' + tried.join(' | '));
  err.tried = tried; err.previous = previous;
  throw err;
}

/* ------------------------------------------------------- member card */

/** First attribute that looks like a profile photo, and its current value. */
const PHOTO_KEY = /(^|_)(profile_?image|image|photo|avatar|picture|headshot)(_url)?$/i;
function photoOf(attrs) {
  const keys = Object.keys(attrs || {}).filter(k => PHOTO_KEY.test(k));
  keys.sort((a, b) => (/profile/i.test(b) - /profile/i.test(a)) || a.length - b.length);
  const k = keys[0] || null;
  const v = k ? attrs[k] : null;
  const url = typeof v === 'string' ? v : v && typeof v === 'object' ? (v.url || v.large || v.medium || v.original || null) : null;
  return { field: k, url, fields: keys };
}

async function userRecord(uid) {
  const j = await get(`/users/${encodeURIComponent(uid)}`);
  return (j && j.data) || null;
}

/**
 * One member, for the staff member card: contact, memberships, every credit
 * balance (not just privates), class count, next milestone, and the profile
 * photo if Mariana Tek has one. Memberships come from whichever endpoint
 * this account answers; a miss there just leaves the list empty.
 */
async function memberCard(cid) {
  const uid = await uidOf(cid);
  if (!uid) throw new Error('That member link expired. Search for them again.');
  const u = await userRecord(uid);
  const a = (u && u.attributes) || {};
  const name = [a.first_name, a.last_name].filter(Boolean).join(' ') || clientNames.get(String(uid)) || 'Member';
  const photo = photoOf(a);

  let memberships = [], membershipNote = null;
  for (const path of ['/user_memberships', '/memberships']) {
    try {
      const { data } = await getAll(path, { user: uid, page_size: 50 });
      const mine = (data || []).filter(m => !relId(m, 'user') || String(relId(m, 'user')) === String(uid));
      memberships = mine.map(m => {
        const x = m.attributes || {};
        return { name: x.membership_name || x.name || x.title || (x.membership && x.membership.name) || 'Membership',
                 status: x.status || x.membership_status || (x.is_active === false ? 'inactive' : x.is_active ? 'active' : ''),
                 start: x.start_date || x.start_datetime || null, end: x.end_date || x.end_datetime || x.cancellation_date || null,
                 renews: x.renewal_date || x.next_billing_date || x.billing_date || null };
      }).sort((p, q) => (String(q.status).toLowerCase() === 'active') - (String(p.status).toLowerCase() === 'active'));
      membershipNote = null; break;
    } catch (e) { membershipNote = e.message; }
  }

  // Every credit type: root packages only (usage rows point at a parent).
  let credits = [];
  try {
    const { data } = await getAll(CREDITS_PATH, { user: uid, page_size: 100 });
    const now = Date.now();
    const roots = data.filter(t => (!relId(t, 'user') || String(relId(t, 'user')) === String(uid)) && !relId(t, 'parent_credit_transaction'));
    const by = new Map();
    for (const t of roots) {
      const x = t.attributes || {};
      const left = Number(x.remaining_credits_cache || 0);
      const exp = x.expiration_datetime ? Date.parse(x.expiration_datetime) : null;
      if (x.is_expired || left <= 0 || (exp && exp < now)) continue;
      const k = String(x.credit_name || 'Credits');
      const e = by.get(k) || { name: k, left: 0, expires: null };
      e.left += left;
      if (exp && (!e.expires || exp < Date.parse(e.expires))) e.expires = new Date(exp).toISOString();
      by.set(k, e);
    }
    credits = [...by.values()].sort((p, q) => (PRIVATE_MATCH.test(q.name) - PRIVATE_MATCH.test(p.name)) || q.left - p.left);
  } catch (e) { credits = null; }

  let classes = null;
  try { classes = await countOne(uid); } catch {}

  return {
    cid: String(cid), name,
    email: a.email || '', phone: a.phone_number || a.phone || a.mobile_phone || '',
    since: a.date_joined || a.created_at || a.join_date || null,
    photo: await photoUrlFor(u), photoField: photo.field,
    memberships, membershipNote, credits, classes, nextMilestone: classes == null ? null : nextMilestone(classes),
  };
}

/* Mariana Tek's profile_image wants the id (a UUID) of an image it already
 * has, so saving is two steps: upload, then attach. The upload address isn't
 * documented; a member record with a photo links to type "private_images",
 * and that address answers (Dec 2026). An empty request there is a 500, so
 * the photo is sent straight away, under the likeliest field names. */
const IMAGE_PATH = '/private_images';
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const FILE_FIELD = /image|file|photo|picture|upload/i;
let imageUp = null;          // how the last upload that worked was sent

/** The profile image a member record points at: { id, type } or null. */
function photoRef(rec) {
  for (const [k, v] of Object.entries((rec && rec.relationships) || {}))
    if (PHOTO_KEY.test(k) && v && v.data && v.data.id) return { id: String(v.data.id), type: String(v.data.type || '') };
  const v = rec && rec.attributes && rec.attributes.profile_image;
  return typeof v === 'string' && UUID.test(v) ? { id: v, type: '' } : null;
}
/** First https address anywhere in an image record. */
function imageUrl(o) {
  if (typeof o === 'string') return /^https:\/\//.test(o) ? o : null;
  if (!o || typeof o !== 'object') return null;
  for (const v of Object.values(o)) { const u = imageUrl(v); if (u) return u; }
  return null;
}
/** Picture address for a member record, looking the image up if it's a link. */
async function photoUrlFor(rec) {
  const own = imageUrl(photoOf((rec && rec.attributes) || {}).url);
  if (own) return own;
  const ref = photoRef(rec);
  if (!ref) return null;
  const paths = [...new Set([ref.type && `/${ref.type}`, IMAGE_PATH].filter(Boolean))];
  for (const p of paths) {
    try { const j = await get(`${p}/${encodeURIComponent(ref.id)}`); const u = imageUrl(j && j.data && j.data.attributes); if (u) return u; } catch {}
  }
  return null;
}

/**
 * Sets the member's Mariana Tek profile photo from a JPEG data URL: uploads
 * the image, then points the member's profile_image at it. That field is
 * checked by Mariana Tek (a bad id gets a 422), so a 2xx there means it took.
 */
async function setMemberPhoto(cid, dataUrl) {
  const uid = await uidOf(cid);
  if (!uid) throw new Error('That member link expired. Search for them again.');
  const m = String(dataUrl || '').match(/^data:(image\/(?:jpeg|png|webp));base64,([A-Za-z0-9+/=]+)$/);
  if (!m) throw new Error('That photo didn\'t come through as an image.');

  const send = async (method, to, body, contentType) => {
    const res = await fetch(BASE + to, { method,
      headers: { Authorization: `Bearer ${KEY}`, Accept: 'application/vnd.api+json', ...(contentType ? { 'Content-Type': contentType } : {}) },
      body, signal: AbortSignal.timeout(30000) });
    const text = await res.text();
    let json = null; try { json = JSON.parse(text); } catch {}
    return { status: res.status, ok: res.ok, json, text: json ? JSON.stringify(json.errors || json).slice(0, 140) : '(web page)' };
  };
  const JSONAPI = 'application/vnd.api+json';
  const file = field => {
    const fd = new FormData();
    fd.append(field, new Blob([Buffer.from(m[2], 'base64')], { type: m[1] }), 'photo.' + m[1].split('/')[1].replace('jpeg', 'jpg'));
    return fd;
  };
  /** Field names an error answer complains about, in either error style. */
  const named = j => {
    const e = j && j.errors;
    if (Array.isArray(e)) return e.map(x => String((x.source && x.source.pointer) || '').split('/').pop()).filter(Boolean);
    return e && typeof e === 'object' ? Object.keys(e) : [];
  };
  const before = await userRecord(uid);
  const ref = photoRef(before);
  const path = ref && ref.type ? `/${ref.type}` : IMAGE_PATH;
  const tries = [];
  const upload = async how => {
    const r = how.json
      ? await send('POST', path, JSON.stringify({ data: { type: path.slice(1), attributes: { [how.field]: dataUrl } } }), JSONAPI)
      : await send('POST', path, file(how.field), null);
    const d = (r.json && (r.json.data || r.json)) || {};
    const id = [d.id, d.attributes && d.attributes.uuid, d.uuid].find(x => UUID.test(String(x || '')));
    if (r.ok && id) return { how, id: String(id), url: imageUrl(d.attributes || d) };
    tries.push(`${how.json ? 'json' : 'file'} ${how.field}: ${r.status} ${r.text}`);
    return { denied: r.status === 401 || r.status === 403 || r.status === 405, wants: named(r.json).filter(k => FILE_FIELD.test(k)) };
  };

  // What an image record looks like, from the photo this member already has.
  let has = [];
  if (ref) {
    try { const j = await get(`${path}/${encodeURIComponent(ref.id)}`); has = Object.keys((j && j.data && j.data.attributes) || {}); }
    catch (e) { tries.push(`read: ${e.message}`); }
  }
  const queue = [], queued = new Set();
  const add = (field, json, front) => {
    const k = `${json}:${field}`;
    if (queued.has(k)) return;
    queued.add(k); queue[front ? 'unshift' : 'push']({ field, json });
  };
  if (imageUp) add(imageUp.field, imageUp.json);
  const names = [...new Set([...has.filter(k => FILE_FIELD.test(k) && !/_(at|id|type|name|size|width|height)$/i.test(k)),
    'image', 'file', 'image_file', 'profile_image_file'])];
  for (const n of names) add(n, false);
  for (const n of names.slice(0, 2)) add(n, true);
  let up = null;
  while (queue.length && !up) {
    let r;
    try { r = await upload(queue.shift()); } catch (e) { tries.push(e.message); continue; }
    if (r.id) up = r;
    else if (r.denied) break;
    else for (const w of r.wants) add(w, false, true);   // it named the field it wants
  }
  if (!up) {
    const err = new Error(`Mariana Tek didn't take the upload at ${path}. ${tries.join(' | ')}. Image record fields: ${has.join(', ') || 'none seen'}`);
    console.error('member photo:', err.message);
    err.code = 'NO_UPLOAD'; throw err;
  }
  imageUp = up.how;

  const r = await send('PATCH', `/users/${encodeURIComponent(uid)}`,
    JSON.stringify({ data: { type: 'users', id: String(uid), attributes: { profile_image: up.id } } }), JSONAPI);
  if (!r.ok) {
    const err = new Error(`Mariana Tek stored the photo but wouldn't put it on the member: ${r.status} ${r.text}`);
    err.code = 'NOT_ATTACHED'; throw err;
  }
  console.log(`member photo ${uid}: ${path} ${up.how.field} ok`);
  return { ok: true, photo: up.url || (await photoUrlFor(await userRecord(uid))) || null, via: `${path} ${up.how.field}` };
}

module.exports = { memberCard, setMemberPhoto, pushAvailability, searchMembers, packsFor, availabilityCheck, creditTestDry, probeCredits,
  // Always on: with no key, calls fail with the reason instead of a bare "isn't connected yet".
  enabled: () => true,
  day, probe, milestones, checkIn, privates, bookPrivate, coachIdFor, privateCoaches, uidForToken, tokenFor, clientName,
  clockStatus, clockIn, clockOut, probeClock, CATEGORIES, scheduleRange, startScheduleSync, shiftsOn, shiftsSince, logShift, clockLabel };
