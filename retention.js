/**
 * Outreach (Members -> Outreach): the retention agent's lists and email drafts.
 *
 * The agent itself lives in Gauntlet's Google account (agent-engine,
 * engine/agents/retention). This file only proxies to it, and only for staff
 * who are signed in with Google AND on RETENTION_STAFF. Member phone numbers
 * and emails never reach anyone else.
 *
 * Env vars:
 *   RETENTION_URL      the retention project's web app /exec URL
 *   RETENTION_SECRET   its BRIDGE_SECRET (mark Encrypt)
 *   RETENTION_STAFF    who can use Outreach: Paul, the desk, coaches (comma-separated emails)
 */

const { requireStaff } = require('./auth');

const URL_ = process.env.RETENTION_URL;
const SECRET = process.env.RETENTION_SECRET;
const STAFF = (process.env.RETENTION_STAFF || '').split(',').map(s => s.trim().toLowerCase()).filter(Boolean);

async function bridge(action, staff, extra = {}) {
  if (!URL_ || !SECRET) throw new Error('Outreach isn\'t connected yet (RETENTION_URL / RETENTION_SECRET).');
  const res = await fetch(URL_, {
    method: 'POST',
    headers: { 'Content-Type': 'text/plain;charset=utf-8' },   // no CORS preflight at Apps Script
    body: JSON.stringify({ ...extra, action, secret: SECRET, staff }),
    redirect: 'follow',
    signal: AbortSignal.timeout(action === 'run' ? 330000 : 30000),
  });
  const text = await res.text();
  let data;
  try { data = JSON.parse(text); }
  catch {
    throw new Error(/accounts\.google\.com|sign in/i.test(text)
      ? 'The retention web app asked for a Google sign-in: redeploy it with access "Anyone".'
      : `Retention returned ${res.status}, not JSON.`);
  }
  if (data.error === 'unknown_action') throw new Error('The retention script is an old version: deploy a new version.');
  if (data.error === 'unauthorized') throw new Error('RETENTION_SECRET doesn\'t match the script\'s BRIDGE_SECRET.');
  if (data.error) { const e = new Error(data.error); e.userFacing = true; throw e; }
  return data;
}

const str = (v, max) => String(v == null ? '' : v).slice(0, max);

function mount(app, { nameFor }) {
  const guard = requireStaff(() => STAFF, nameFor);
  const send = (fn) => async (req, res) => {
    try { res.json(await fn(req)); }
    catch (e) { res.status(e.userFacing ? 400 : 502).json({ error: e.message }); }
  };

  app.get('/api/retention', guard, send(async req => ({ ...(await bridge('report', req.staff)), me: req.staff })));
  app.post('/api/retention/status', guard, send(req => bridge('status', req.staff, {
    uid: str(req.body.uid, 40), name: str(req.body.name, 120), status: str(req.body.status, 40), note: str(req.body.note, 500) })));
  app.post('/api/retention/run', guard, send(req => bridge('run', req.staff)));
  app.post('/api/retention/draft/new', guard, send(req => bridge('draftNew', req.staff, {
    uid: str(req.body.uid, 40), kind: str(req.body.kind, 10) })));
  app.post('/api/retention/draft/save', guard, send(req => bridge('draftSave', req.staff, {
    id: str(req.body.id, 20), subject: str(req.body.subject, 200), body: str(req.body.body, 5000) })));
  app.post('/api/retention/draft/discard', guard, send(req => bridge('draftDiscard', req.staff, { id: str(req.body.id, 20) })));
  app.post('/api/retention/draft/send', guard, send(req => bridge('draftSend', req.staff, {
    id: str(req.body.id, 20), subject: str(req.body.subject, 200), body: str(req.body.body, 5000) })));
}

module.exports = { mount, staffList: () => STAFF };
