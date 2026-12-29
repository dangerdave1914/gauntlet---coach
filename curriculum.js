/**
 * Curriculum control (Combos -> Edit & deploy): view, load, edit and push the
 * tower combos without opening the spreadsheet.
 *
 * The work happens in the Master Control spreadsheet's own script, the Screen
 * Controller, through control/AppBridge.gs. This file only checks who's asking
 * and passes the request on. A push changes what's on the gym floor, so it
 * needs a real Google sign-in and a spot on ADMINS, not a typed email.
 *
 * Syncing and showing are separate steps. A push updates the Google Slides
 * files; a tower screen playing /screen.html?s=1A shows what was last activated
 * and picks up the next activation by itself.
 *
 * Env vars:
 *   CONTROL_SCRIPT_URL      the web app /exec URL from the Master Control script
 *   CONTROL_SCRIPT_SECRET   its APP_SECRET (mark Encrypt)
 */

const { requireStaff } = require('./auth');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const URL_ = process.env.CONTROL_SCRIPT_URL;
const SECRET = process.env.CONTROL_SCRIPT_SECRET;

const DAYS = ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
const TIERS = ['WHITE', 'BLUE', 'BLACK'];

const oops = (message, status) => Object.assign(new Error(message), { status });

async function bridge(action, body = {}) {
  if (!URL_ || !SECRET) throw oops('Curriculum control isn\'t connected yet (CONTROL_SCRIPT_URL / CONTROL_SCRIPT_SECRET).', 503);
  let res, text;
  try {
    res = await fetch(URL_, {
      method: 'POST',
      headers: { 'Content-Type': 'text/plain;charset=utf-8' },   // no CORS preflight at Apps Script
      body: JSON.stringify({ ...body, action, secret: SECRET }),
      redirect: 'follow',
      signal: AbortSignal.timeout(90000),
    });
    text = await res.text();
  } catch (e) {
    // The script keeps going after we stop listening, so don't say it failed.
    if (/abort|timeout/i.test(e.name + e.message)) throw oops('The spreadsheet took too long to answer. It may still have finished: refresh to see what\'s live.', 504);
    throw oops('Couldn\'t reach the spreadsheet. Try again.', 502);
  }
  let data;
  try { data = JSON.parse(text); }
  catch {
    throw oops(/accounts\.google\.com|sign in/i.test(text)
      ? 'The curriculum script asked for a Google sign-in: redeploy it with access "Anyone".'
      : `The curriculum script returned ${res.status}, not JSON.`, 502);
  }
  if (data.error === 'unknown_action') throw oops('The curriculum script is an old version: deploy a new version.', 502);
  if (data.error === 'unauthorized') throw oops('CONTROL_SCRIPT_SECRET doesn\'t match the script\'s APP_SECRET.', 502);
  if (data.error) throw oops(data.error, data.userFacing ? 400 : 502);
  return data;
}

const str = (v, max) => String(v == null ? '' : v).slice(0, max);

const day = b => { if (!DAYS.includes(b.day)) throw oops('Pick a day, Monday to Saturday.', 400); return b.day; };
function cell(b) {
  const tower = Number(b.tower);
  if (!(Number.isInteger(tower) && tower >= 1 && tower <= 8) || !TIERS.includes(b.tier)) throw oops('Which combo?', 400);
  return { tower, tier: b.tier, day: day(b) };
}
const week = b => ({ source: b.source === 'ADVANCED' ? 'ADVANCED' : 'STANDARD', row: Number(b.row) || 0, theme: str(b.theme, 300) });

/* What each screen should show. The script keeps it, since DigitalOcean can run
 * more than one copy of this app. However many screens ask, each copy reads it
 * at most every 15 seconds; the copy that did the activating knows right away. */
const ACTIVE_MS = 15000;
const active = { at: 0, screens: null, loading: null, gen: 0 };
function loadActive() {
  if (Date.now() - active.at < ACTIVE_MS) return Promise.resolve();
  if (!active.loading) {
    const gen = active.gen;
    active.loading = bridge('active')
      .then(d => { if (gen === active.gen) active.screens = d.screens || {}; })
      .catch(e => console.error('screens:', e.message))   // keep the last answer
      .finally(() => { if (gen === active.gen) { active.loading = null; active.at = Date.now(); } });
  }
  return active.loading;
}
/** Changes when the screen page does, so screens left on for weeks reload it. */
const PAGE = crypto.createHash('sha1').update(fs.readFileSync(path.join(__dirname, 'public', 'screen.html'))).digest('hex').slice(0, 10);
const SCREEN = /^[1-8][AB]$/;

/** `changed` runs after the Master Schedule is edited, so Combos catches up. */
function mount(app, { allowed, nameFor, changed }) {
  const guard = requireStaff(allowed, nameFor);
  const send = fn => async (req, res) => {
    try { res.json(await fn(req.body || {}, req)); }
    catch (e) {
      if (!e.status || e.status >= 500) console.error('curriculum:', e.message);
      res.status(e.status || 500).json({ error: e.message });
    }
  };
  const who = req => req.staff.name || req.staff.email;
  const edited = r => { if (!r.needsForce) changed(); return r; };

  app.get('/api/curriculum', guard, send(() => bridge('overview')));
  app.get('/api/curriculum/week', guard, send((_, req) => bridge('week', week(req.query))));
  app.post('/api/curriculum/push', guard, send((b, req) => bridge('push', {
    ...week(b), day: day(b), force: b.force === true, restoreHours: Number(b.restoreHours) || 0, who: who(req) })));
  app.post('/api/curriculum/cell', guard, send(async b => edited(await bridge('saveCell', {
    ...cell(b), text: str(b.text, 500), was: str(b.was, 2000) }))));
  app.post('/api/curriculum/cell/push', guard, send((b, req) => bridge('pushCell', { ...cell(b), who: who(req) })));
  app.post('/api/curriculum/load', guard, send(async b => edited(await bridge('load', { ...week(b), force: b.force === true }))));
  app.post('/api/curriculum/archive', guard, send(b => bridge('archive', { theme: str(b.theme, 120), force: b.force === true })));
  app.get('/api/curriculum/screens', guard, send(() => bridge('screens')));
  app.post('/api/curriculum/activate', guard, send(async (b, req) => {
    const screens = Array.isArray(b.screens) ? b.screens : [];
    if (b.all !== true && !screens.length) throw oops('Which screen?', 400);
    if (!screens.every(s => SCREEN.test(s))) throw oops('No such screen.', 400);
    const r = await bridge('activate', { screens: b.all === true ? [] : screens, who: who(req) });
    active.at = 0; active.gen++; active.loading = null;
    return r;
  }));
  /** Public: the tower screens read it. Only combos, which /api/day also shows. */
  app.get('/api/screen/:id', async (req, res) => {
    res.set('Cache-Control', 'no-store');
    if (!SCREEN.test(req.params.id)) return res.status(404).json({ error: 'No such screen.' });
    await loadActive();
    // Unknown isn't "nothing active": the screen keeps what it has.
    if (!active.screens) return res.status(503).json({ error: 'Not known yet.', page: PAGE });
    const a = active.screens[req.params.id];
    res.json({ page: PAGE, at: a ? a.at : null, combos: a ? a.combos : null });
  });
  app.post('/api/curriculum/restore/cancel', guard, send(() => bridge('cancelRestore')));
}

module.exports = { mount };
