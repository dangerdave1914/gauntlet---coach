/**
 * Google sign-in for the parts of the app that need a real identity.
 *
 * The rest of the app still knows staff by the email they typed at intake,
 * which is fine for workouts and shifts but not for member phone numbers or
 * email sent as Gauntlet. Those routes use requireStaff(list) below: the
 * browser gets a Google ID token, the server checks it with Google, then
 * hands back a signed, HttpOnly session cookie.
 *
 * Env vars:
 *   GOOGLE_CLIENT_ID   OAuth "Web application" client ID (Google Cloud console)
 *   SESSION_SECRET     long random string; changing it signs everyone out (mark Encrypt)
 */

const crypto = require('crypto');

const CLIENT_ID = (process.env.GOOGLE_CLIENT_ID || '').trim();
const SECRET = process.env.SESSION_SECRET || '';
const COOKIE = 'gsess';
const DAYS = 30;

const b64 = s => Buffer.from(s).toString('base64url');
const sign = s => crypto.createHmac('sha256', SECRET).update(s).digest('base64url');

function seal(session) {
  const body = b64(JSON.stringify(session));
  return `${body}.${sign(body)}`;
}

function open(token) {
  if (!SECRET || !token || !token.includes('.')) return null;
  const [body, mac] = token.split('.');
  const want = sign(body);
  if (mac.length !== want.length || !crypto.timingSafeEqual(Buffer.from(mac), Buffer.from(want))) return null;
  try {
    const s = JSON.parse(Buffer.from(body, 'base64url').toString());
    return s.exp > Date.now() ? s : null;
  } catch { return null; }
}

function cookieOf(req, name) {
  const raw = req.headers.cookie || '';
  for (const part of raw.split(';')) {
    const [k, ...v] = part.trim().split('=');
    if (k === name) return decodeURIComponent(v.join('='));
  }
  return null;
}

/** Who's signed in, or null. */
const sessionOf = req => open(cookieOf(req, COOKIE));

/** Asks Google whether this ID token is real, unexpired and meant for us. */
async function verifyGoogle(credential) {
  if (!CLIENT_ID) throw new Error('GOOGLE_CLIENT_ID is not set on the server.');
  let r;
  try {
    r = await fetch('https://oauth2.googleapis.com/tokeninfo?id_token=' + encodeURIComponent(credential),
      { signal: AbortSignal.timeout(10000) });
  } catch { throw new Error('Couldn\'t reach Google to check the sign-in. Try again.'); }
  if (!r.ok) throw new Error('Google didn\'t accept that sign-in. Try again.');
  const t = await r.json();
  if (t.aud !== CLIENT_ID) throw new Error('That sign-in was for a different app.');
  if (!['accounts.google.com', 'https://accounts.google.com'].includes(t.iss)) throw new Error('Unexpected sign-in issuer.');
  if (String(t.email_verified) !== 'true') throw new Error('Google hasn\'t verified that email address.');
  if (Number(t.exp) * 1000 < Date.now()) throw new Error('That sign-in expired. Try again.');
  return { email: String(t.email).toLowerCase(), name: t.given_name || t.name || '' };
}

function mount(app) {
  app.post('/api/auth/google', async (req, res) => {
    try {
      if (!SECRET) throw new Error('SESSION_SECRET is not set on the server.');
      const who = await verifyGoogle(String(req.body.credential || ''));
      const token = seal({ ...who, exp: Date.now() + DAYS * 86400000 });
      res.setHeader('Set-Cookie', `${COOKIE}=${token}; Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age=${DAYS * 86400}`);
      res.json({ ok: true, email: who.email });
    } catch (e) { res.status(401).json({ error: e.message }); }
  });

  app.get('/api/auth/me', (req, res) => {
    const s = sessionOf(req);
    res.json({ signedIn: !!s, email: s ? s.email : null, clientId: CLIENT_ID || null });
  });

  app.post('/api/auth/logout', (req, res) => {
    res.setHeader('Set-Cookie', `${COOKIE}=; Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age=0`);
    res.json({ ok: true });
  });
}

/**
 * Express guard: a valid session whose email is on `allowed()`.
 * Sets req.staff = { email, name }.
 */
function requireStaff(allowed, nameFor) {
  return (req, res, next) => {
    const s = sessionOf(req);
    if (!s) return res.status(401).json({ error: 'signin', clientId: CLIENT_ID || null });
    if (!allowed().includes(s.email)) return res.status(403).json({ error: 'not_allowed', email: s.email });
    req.staff = { email: s.email, name: (nameFor && nameFor(s.email)) || s.name || '' };
    next();
  };
}

module.exports = { mount, requireStaff, sessionOf, clientId: () => CLIENT_ID, _seal: seal, _open: open };
