/**
 * Gauntlet Coach — member texting (Quo) with an approval queue.
 *
 * Flow:
 *   1. A member texts the gym's Quo number. Quo POSTs message.received to
 *      /api/quo/webhook. The signature is checked, the text is saved as a row
 *      on the "Texts" tab in Master Control, and NOTIFY_TO gets an email.
 *   2. The agent (Claude) reads that member's recent thread plus the
 *      directives Paul/Kendall set, and writes a DRAFT onto the row.
 *   3. Someone on TEXTERS opens the Texts tab in the app, edits if needed,
 *      and taps Approve & send. Only then does anything go out, from the gym
 *      number, through Quo's API. "Redraft" asks the agent again with a
 *      one-off instruction ("tell her the 6pm is cancelled").
 *
 * Nothing is ever sent without a person approving it.
 *
 * Env vars:
 *   QUO_API_KEY          Quo API key (Settings → API). Mark Encrypt.
 *   QUO_FROM             the sending number: its PN… id, or +1XXXXXXXXXX
 *   QUO_WEBHOOK_SECRET   signing secret shown when you create the webhook. Mark Encrypt.
 *   ANTHROPIC_API_KEY    for the drafting agent. Mark Encrypt. Without it,
 *                        texts still land in the queue, just with no draft.
 *   AGENT_MODEL          optional, default claude-sonnet-5-5
 *   TEXTERS              who can see and answer texts. Defaults to ANNOUNCERS.
 */

const crypto = require('crypto');
const fs = require('fs');
const path = require('path');

/** The playbook (agent/faq.md): only entries with an answer are used.
 *  Re-read when the file changes, which on App Platform means each deploy. */
const FAQ_FILE = path.join(__dirname, 'agent', 'faq.md');
let faqCache = { at: 0, text: '' };
function faqText() {
  try {
    const st = fs.statSync(FAQ_FILE);
    if (st.mtimeMs === faqCache.at) return faqCache.text;
    const pairs = [];
    let q = null;
    for (const line of fs.readFileSync(FAQ_FILE, 'utf8').split(/\r?\n/)) {
      const m = line.match(/^\s*(Q|A):\s*(.*)$/);
      if (!m) continue;
      if (m[1] === 'Q') q = m[2].trim();
      else if (q && m[2].trim()) { pairs.push(`Q: ${q}\nA: ${m[2].trim()}`); q = null; }
      else q = null;
    }
    faqCache = { at: st.mtimeMs, text: pairs.join('\n\n') };
    return faqCache.text;
  } catch { return ''; }
}

/** The full studio knowledge base (agent/knowledge.md), read whole on every
 *  draft. Re-read when the file changes, which on App Platform means each deploy. */
const KNOWLEDGE_FILE = path.join(__dirname, 'agent', 'knowledge.md');
let kbCache = { at: 0, text: '' };
function knowledgeText() {
  try {
    const st = fs.statSync(KNOWLEDGE_FILE);
    if (st.mtimeMs !== kbCache.at) kbCache = { at: st.mtimeMs, text: fs.readFileSync(KNOWLEDGE_FILE, 'utf8').trim() };
    return kbCache.text;
  } catch { return ''; }
}

const TAB = 'Texts';
const HEADERS = ['ID', 'Received', 'From', 'Message', 'Status', 'Draft', 'Reply', 'Handled By', 'Sent At', 'Agent Note', 'Summary'];
const C = Object.fromEntries(HEADERS.map((h, i) => [h, i]));
const COL = i => String.fromCharCode(65 + i);

const QUO_API = 'https://api.openphone.com/v1';
const STOP_RE = /^\s*(stop|stopall|unsubscribe|cancel|end|quit|revoke|optout|opt out)\s*[.!]*\s*$/i;
const START_RE = /^\s*(start|unstop|yes)\s*[.!]*\s*$/i;
const DIRECTIVES_KEY = 'TextDirectives';
const PROMO_TAB = 'Promos';
const PROMO_HEADERS = ['Name', 'Details', 'Active', 'Starts', 'Ends', 'Updated By', 'Updated At'];
// How many past approved replies the agent reads as precedent on each draft.
const PRECEDENT_EDITED = Number(process.env.AGENT_PRECEDENT_EDITED) || 10;
const PRECEDENT_ASIS = Number(process.env.AGENT_PRECEDENT_ASIS) || 5;

/**
 * The next `n` days of classes for the texting agent, read fresh for every
 * text from Mariana Tek's PUBLIC class list: exactly what a member sees and
 * books in the Mariana Tek app. The admin feed the rest of the app uses still
 * returned classes the desk had removed for New Year's (6 AM, noon), so it
 * can't be what answers members. No fallback to the standing schedule sheet
 * either. If the public list can't be read this returns '', and the prompt
 * tells the agent to give no times and flag a person.
 */
const GYM_TZ = 'America/Chicago';
const MT_SUB = (process.env.MT_SUBDOMAIN || 'gauntletfitness').trim();
const MT_LOC = (process.env.MT_LOCATION || '48717').trim();
const clock12 = hm => { const [h, m] = hm.split(':').map(Number); return `${(h + 11) % 12 + 1}:${String(m).padStart(2, '0')} ${h < 12 ? 'AM' : 'PM'}`; };

/** date -> [{ time, endTime, name, instructors, cancelled }] from the public list. */
async function publicClasses(min, max) {
  const days = {};
  let url = `https://${MT_SUB}.marianatek.com/api/customer/v1/classes?min_start_date=${min}&max_start_date=${max}&location=${MT_LOC}&page_size=100`;
  for (let guard = 0; url && guard < 10; guard++) {
    const r = await fetch(url, { headers: { Accept: 'application/json' }, signal: AbortSignal.timeout(10000) });
    if (!r.ok) throw new Error(`Mariana Tek public schedule answered ${r.status}`);
    const d = await r.json();
    for (const c of d.results || []) {
      const date = c.start_date, start = String(c.start_time || '').slice(0, 5);
      if (!date || !start || date < min || date > max) continue;
      const len = Number((c.class_type || {}).duration) || 45;
      const [h, m] = start.split(':').map(Number), endM = h * 60 + m + len;
      (days[date] = days[date] || []).push({
        mins: h * 60 + m, time: clock12(start),
        endTime: clock12(`${Math.floor(endM / 60) % 24}:${endM % 60}`),
        name: c.name || (c.class_type || {}).name || 'Class',
        instructors: (c.instructors || []).map(i => i.name).filter(Boolean),
        cancelled: c.is_cancelled === true || /cancel/i.test(String(c.status || '')),
      });
    }
    url = d.next || null;
  }
  for (const list of Object.values(days)) list.sort((a, b) => a.mins - b.mins);
  return days;
}

async function liveScheduleText(n = 8) {
  const day = (iso, k) => { const d = new Date(iso + 'T12:00:00Z'); d.setUTCDate(d.getUTCDate() + k); return d.toISOString().slice(0, 10); };
  const start = new Intl.DateTimeFormat('en-CA', { timeZone: GYM_TZ }).format(new Date()), end = day(start, n - 1);
  const days = await publicClasses(start, end);
  const all = Object.values(days || {});
  if (!all.some(l => l && l.length)) return '';   // empty week = failed read, not a closed gym
  const lines = [];
  for (let d = start; d <= end; d = day(d, 1)) {
    const label = new Date(d + 'T12:00:00Z').toLocaleDateString('en-US', { weekday: 'short', month: 'short', day: 'numeric', timeZone: 'UTC' });
    const list = days[d] || [];
    const running = list.filter(x => !x.cancelled);
    const slot = x => `${x.time}${x.endTime ? '-' + x.endTime : ''} ${x.name || 'Class'}${x.instructors && x.instructors.length ? ' (' + x.instructors.join(', ') + ')' : ''}`;
    if (!list.length) { lines.push(`${label}: NO CLASSES (closed or none on the schedule)`); continue; }
    if (!running.length) { lines.push(`${label}: ALL CLASSES CANCELLED`); continue; }
    lines.push(`${label}: ${list.map(x => slot(x) + (x.cancelled ? ' [CANCELLED]' : '')).join('; ')}`);
  }
  const today = new Date(start + 'T12:00:00Z').toLocaleDateString('en-US', { weekday: 'long', month: 'long', day: 'numeric', year: 'numeric', timeZone: 'UTC' });
  return `Today is ${today}. Class schedule for the next ${n} days, read just now from Mariana Tek's member schedule (only these classes exist; anything not listed is not happening):\n${lines.join('\n')}`;
}

module.exports = function mountTexts(app, deps) {
  const { appendRow, updateRange, readTab, tabNames, writeSetting, getSettings, sheet, emails } = deps;
  const TEXTERS = emails(process.env.TEXTERS).length ? emails(process.env.TEXTERS) : deps.ANNOUNCERS;
  const canText = email => TEXTERS.includes(String(email || '').toLowerCase().trim());

  // Outreach (Members -> Outreach) is plugged in here because this module
  // already gets the app: Google sign-in, then the retention lists and drafts.
  require('./auth').mount(app);
  require('./retention').mount(app, {});

  /* ------------------------------------------------------------ storage */

  async function ensureTab() {
    const tabs = await tabNames(sheet);
    // The bridge's append creates a missing tab; the header goes in first so
    // this works even before Code.gs is redeployed with the Texts headers.
    if (!tabs.includes(TAB)) await appendRow(sheet, TAB, HEADERS);
  }

  /* ------------------------------------------------------------ promos */

  async function promos() {
    return (await readTab(sheet, PROMO_TAB)).map((r, i) => ({
      row: i + 2, name: String(r[0] || '').trim(), details: String(r[1] || '').trim(),
      active: /^(yes|true|active|on|1)$/i.test(String(r[2] || '').trim()),
      starts: String(r[3] || '').trim(), ends: String(r[4] || '').trim(),
      by: String(r[5] || ''), at: String(r[6] || ''),
    })).filter(p => p.name || p.details);
  }

  const gymDay = () => new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Chicago' }).format(new Date());
  const isoOf = v => { if (!v) return ''; if (/^\d{4}-\d{2}-\d{2}$/.test(v)) return v;
    const d = new Date(v); return isNaN(d) ? '' : d.toISOString().slice(0, 10); };
  /** Live = switched on AND inside its dates (blank dates don't limit it). */
  function promoLive(p, today = gymDay()) {
    const s = isoOf(p.starts), e = isoOf(p.ends);
    return p.active && (!s || s <= today) && (!e || e >= today);
  }

  async function promoText() {
    const list = await promos();
    const live = list.filter(p => promoLive(p));
    const off = list.filter(p => !promoLive(p)).slice(-10);
    const fmt = p => `- ${p.name}${p.ends ? ` (through ${p.ends})` : ''}: ${p.details}`;
    let out = '';
    if (live.length) out += `\nACTIVE PROMOTIONS. Mention one only when it fits the question or the person sounds new or interested; at most one per reply. State its terms exactly as written, and never invent a discount, price or deadline:\n${live.map(fmt).join('\n')}`;
    if (off.length) out += `\nINACTIVE PROMOTIONS. Do NOT offer these. If someone asks about one (e.g. they saw an old ad), say it isn't running right now, mention a current promotion if one fits, and flag for a human:\n${off.map(p => `- ${p.name}`).join('\n')}`;
    return out;
  }

  async function rows() {
    return (await readTab(sheet, TAB)).map((r, i) => {
      const o = { row: i + 2 };
      HEADERS.forEach((h, j) => { o[h] = String(r[j] ?? ''); });
      return o;
    }).filter(o => o.ID || o.Message);
  }

  async function setCells(row, values) {   // values: { Header: value }
    for (const [h, v] of Object.entries(values)) {
      await updateRange(sheet, TAB, `${COL(C[h])}${row}`, [[v]]);
    }
  }

  const now = () => new Date().toLocaleString('en-US', { timeZone: 'America/Chicago' });
  const digits = p => String(p || '').replace(/\D/g, '').replace(/^1(?=\d{10}$)/, '');
  const pretty = p => { const d = digits(p); return d.length === 10 ? `(${d.slice(0, 3)}) ${d.slice(3, 6)}-${d.slice(6)}` : p; };

  function optedOut(all, phone) {
    const mine = all.filter(r => digits(r.From) === digits(phone));
    const lastStop = Math.max(-1, ...mine.map((r, i) => (STOP_RE.test(r.Message) ? i : -1)));
    const lastStart = Math.max(-1, ...mine.map((r, i) => (START_RE.test(r.Message) ? i : -1)));
    return lastStop > lastStart;
  }

  /* ---------------------------------------------------------- the agent */

  async function draftFor(all, row, hint = '') {
    const key = process.env.ANTHROPIC_API_KEY;
    if (!key) return { reply: '', note: 'No ANTHROPIC_API_KEY set, so no draft. Write the reply yourself.' };

    const thread = all.filter(r => digits(r.From) === digits(row.From) && r.row <= row.row).slice(-8);
    const history = thread.map(r =>
      `Member (${r.Received}): ${r.Message}` + (r.Reply ? `\nGauntlet (${r['Sent At']}): ${r.Reply}` : '')).join('\n');
    const directives = (getSettings()[DIRECTIVES_KEY] || '').trim();
    // Precedents: replies staff actually sent, from other members' threads.
    // Edited drafts come first, because the difference between what the agent
    // wrote and what a person sent is the lesson. Unedited approvals show the
    // agent what "right" already looks like. Phone numbers never go in.
    const sent = all.filter(r => r.Status === 'Sent' && r.Reply && r.Draft !== undefined &&
      digits(r.From) !== digits(row.From));
    const edited = sent.filter(r => r.Draft.trim() && r.Draft.trim() !== r.Reply.trim()).slice(-PRECEDENT_EDITED);
    const asIs = sent.filter(r => r.Draft.trim() === r.Reply.trim()).slice(-PRECEDENT_ASIS);
    const precedents = [...edited.map(r =>
        `Member: ${r.Message}\nAgent drafted: ${r.Draft}\nStaff changed it and sent: ${r.Reply}`),
      ...asIs.map(r => `Member: ${r.Message}\nApproved and sent as drafted: ${r.Reply}`),
      ...sent.filter(r => !r.Draft.trim()).slice(-3).map(r => `Member: ${r.Message}\nStaff wrote and sent: ${r.Reply}`),
    ];
    let promoBlock = '';
    try { promoBlock = await promoText(); } catch (e) { console.error('agent promos:', e.message); }
    let schedule = '';
    try { schedule = await liveScheduleText(8); }
    catch (e) { console.error('agent schedule:', e.message); }

    const system = [
      'You draft text-message replies for the front desk of Gauntlet Fitness, a coach-led kickboxing and strength fitness studio in Homewood (Birmingham), Alabama.',
      'A staff member reviews every draft before it is sent, so write the reply you would want them to approve.',
      'Rules:',
      '- Plain SMS: one to three short sentences, friendly and direct, no emojis unless the member used them, no markdown.',
      '- Sign off as "– Gauntlet" only on the first reply in a thread.',
      '- Never invent facts: class times, prices, billing amounts, policies or promises you were not given. If the reply needs one, write the reply with a [bracketed placeholder] and say so in the note.',
      '- Billing, refunds, cancellations, injuries, complaints or anything sensitive: draft a short, warm holding reply and flag it for a human.',
      '- Do not ask for card numbers or passwords, ever.',
      'Respond with JSON only: {"reply": "...", "needs_human": true|false, "note": "one line for staff on why, or what to check", "summary": "what the member wants, in 3 to 7 plain words for the inbox, e.g. Asking class times and price"}',
      schedule ? `\n${schedule}\nThis is the ONLY source for class times, what's on a given day, or who's teaching, holidays included: never take times for a specific date from the knowledge base, playbook or past replies. Classes marked [CANCELLED] are not happening: leave them out of the times you give, and when most of a day is cancelled, say which classes ARE running. For dates past this window, say the full schedule is in the Mariana Tek app.` : '\nThe live class schedule could not be read from Mariana Tek right now. For any question about class times or a specific day, give no times from anywhere else: point them to the Mariana Tek app, set needs_human to true and say in the note that the schedule could not be checked.',
      promoBlock,
      knowledgeText() ? `\nGauntlet knowledge base (the studio's facts, prices, policies, stock answers and judgment rules; use it). It was written for an agent that sends on its own, but here staff approve every draft: where it says to "check with the team" on a fact you don't have, write the full reply with a [bracketed placeholder] for that fact and name it in the note, instead of a vague holding reply. Its intent labels, lead stages, source notes and owner checklist are internal; never put them in a reply. Live promotions come from the promotions list above, not from this document.\n\n${knowledgeText()}` : '',
      faqText() ? `\nGauntlet playbook (approved facts and stock answers; use these):\n${faqText()}` : '',
      precedents.length ? `\nPast replies the Gauntlet team approved. Match their tone, length and judgment, and where staff changed a draft, learn from what they changed. Do NOT reuse dates, times or facts from these; they may be out of date. Use the schedule and directives for facts.\n\n${precedents.join('\n\n')}` : '',
      directives ? `\nStanding directives from the owners (follow these; they override the schedule above if they conflict):\n${directives}` : '',
    ].join('\n');

    const user = `Conversation so far:\n${history}\n\nDraft a reply to the member's latest message.` +
      (hint ? `\n\nInstruction from staff for this reply: ${hint}` : '');

    const r = await fetch('https://api.anthropic.com/v1/messages', {
      method: 'POST',
      headers: { 'x-api-key': key, 'anthropic-version': '2023-06-01', 'content-type': 'application/json' },
      body: JSON.stringify({
        model: process.env.AGENT_MODEL || 'claude-sonnet-5-5',
        max_tokens: Number(process.env.AGENT_MAX_TOKENS) || 1500, system, messages: [{ role: 'user', content: user }],
      }),
    });
    const d = await r.json().catch(() => ({}));
    if (!r.ok) return { reply: '', note: 'Agent error: ' + (d.error && d.error.message || r.status) };
    const text = (d.content || []).filter(c => c.type === 'text').map(c => c.text || '').join('').trim();
    if (!text) {
      console.error('agent empty reply:', d.stop_reason, JSON.stringify(d.content || []).slice(0, 300));
      return { reply: '', note: `Agent returned no text (stop: ${d.stop_reason || 'unknown'}, model: ${d.model || '?'}). Write this one yourself and tell David.` };
    }
    // Pull the JSON object out even if the model wrapped it in prose or a code fence.
    const start = text.indexOf('{'), end = text.lastIndexOf('}');
    try {
      const j = JSON.parse(start >= 0 && end > start ? text.slice(start, end + 1) : text);
      return { reply: String(j.reply || ''), note: (j.needs_human ? 'NEEDS HUMAN · ' : '') + String(j.note || ''), summary: String(j.summary || '').slice(0, 80) };
    } catch {
      return { reply: text, note: `Agent answered without the expected format (stop: ${d.stop_reason || 'unknown'}); check the draft.` };
    }
  }

  async function draftRow(row, hint) {
    const all = await rows();
    const r = all.find(x => x.row === row);
    if (!r) throw new Error('That text is gone from the sheet.');
    const d = await draftFor(all, r, hint);
    await setCells(row, { Draft: d.reply, 'Agent Note': d.note, Status: d.reply ? 'Draft ready' : 'Needs reply', ...(d.summary ? { Summary: d.summary } : {}) });
    return d;
  }

  /* ------------------------------------------------------------- Quo API */

  async function quoSend(to, content) {
    const key = process.env.QUO_API_KEY, from = process.env.QUO_FROM;
    if (!key || !from) throw new Error('QUO_API_KEY and QUO_FROM must be set to send.');
    const r = await fetch(`${QUO_API}/messages`, {
      method: 'POST',
      headers: { Authorization: key, 'Content-Type': 'application/json' },
      body: JSON.stringify({ content, from, to: [to] }),
    });
    const d = await r.json().catch(() => ({}));
    if (!r.ok) throw new Error('Quo refused the send: ' + (d.message || d.error || JSON.stringify(d).slice(0, 200)));
    return d;
  }

  const keyBytes = secret => Buffer.from(secret.replace(/^whsec_/, ''), 'base64');
  const same = (x, y) => { const a = Buffer.from(x), b = Buffer.from(y); return a.length === b.length && crypto.timingSafeEqual(a, b); };
  const fresh = ts => Math.abs(Date.now() / 1000 - Number(ts) / (Number(ts) > 1e12 ? 1000 : 1)) <= 300;

  /** Two generations of Quo webhook, both HMAC-SHA256 with base64 digests:
   *   - Current (made in the Quo app or API version 2026-03-30): headers
   *     webhook-id, webhook-timestamp, webhook-signature ("v1,<sig>" entries,
   *     space-separated); signed content "{id}.{timestamp}.{raw body}"; secret
   *     starts with whsec_ and the rest is base64.
   *   - Legacy: openphone-signature "hmac;1;<ts>;<sig>" over "{ts}.{compact JSON}",
   *     secret is plain base64.
   *  QUO_WEBHOOK_SECRET may hold several secrets, comma-separated.
   *  Returns '' when it checks out, or why it didn't. */
  function whyRejected(req) {
    const secrets = String(process.env.QUO_WEBHOOK_SECRET || '').split(',').map(x => x.trim()).filter(Boolean);
    if (!secrets.length) return 'QUO_WEBHOOK_SECRET is not set';
    const raw = Buffer.isBuffer(req.body) ? req.body.toString('utf8') : '';

    const wid = req.get('webhook-id'), wts = req.get('webhook-timestamp'), wsig = req.get('webhook-signature');
    if (wid && wts && wsig) {
      const sigs = wsig.trim().split(/\s+/).map(e => e.split(',')).filter(e => e[0] === 'v1' && e[1]).map(e => e[1]);
      if (!sigs.length) return 'webhook-signature has no v1 entries';
      for (const secret of secrets) {
        const want = crypto.createHmac('sha256', keyBytes(secret)).update(`${wid}.${wts}.${raw}`).digest('base64');
        if (sigs.some(sig => same(want, sig))) return fresh(wts) ? '' : 'signature ok but timestamp is stale';
      }
      return 'signature mismatch: the whsec_ secret in DigitalOcean is not this webhook\'s, or was copied incompletely';
    }

    const header = String(req.get('openphone-signature') || '').trim();
    if (!header) return `no signature headers (got: ${Object.keys(req.headers).join(', ')})`;
    let compact = raw;
    try { compact = JSON.stringify(JSON.parse(raw)); } catch { return 'body is not JSON'; }
    const sigs = header.split(',').map(h => h.trim().split(';')).filter(p => p[0] === 'hmac' && p[2] && p[3]);
    if (!sigs.length) return 'unexpected openphone-signature format';
    for (const [, , ts, sig] of sigs) for (const secret of secrets) for (const body of new Set([raw, compact])) {
      const want = crypto.createHmac('sha256', keyBytes(secret)).update(`${ts}.${body}`).digest('base64');
      if (same(want, sig)) return fresh(ts) ? '' : 'signature ok but timestamp is stale';
    }
    return 'legacy signature mismatch: the secret in DigitalOcean is not this webhook\'s';
  }

  /** Pulls { id, from, text, media } out of either payload generation. */
  function parseMessage(evt) {
    const d = evt.data || {};
    if (d.resource) {
      const r = d.resource, c = d.context || {};
      return { id: String(r.id || evt.id || ''), from: String(c.senderIdentifier || r.from || ''),
        text: String(r.text ?? r.body ?? ''), media: r.media || [] };
    }
    const m = d.object || {};
    return { id: String(m.id || evt.id || ''), from: String(m.from || ''),
      text: String(m.text ?? m.body ?? m.content ?? ''), media: m.media || [] };
  }

  /* -------------------------------------------------------------- routes */

  // Quo retries on anything but a fast 2xx, so answer first, then draft.
  const seen = new Set();
  app.post('/api/quo/webhook', async (req, res) => {
    const why = whyRejected(req);
    if (why) {
      console.error('quo webhook rejected:', why);
      return res.status(401).send('bad signature');
    }
    res.status(200).send('ok');

    try {
      const evt = JSON.parse(req.body.toString('utf8'));
      if (evt.type !== 'message.received') return;
      const m = parseMessage(evt);
      const id = m.id, from = m.from, body = m.text.trim();
      if (!from || (!body && !m.media.length)) return;
      if (id && seen.has(id)) return;
      if (id) seen.add(id);

      await ensureTab();
      const before = await rows();
      if (id && before.some(r => r.ID === id)) return;   // retried after a restart

      const msg = body || '[photo]';
      const stop = STOP_RE.test(msg);
      await appendRow(sheet, TAB,
        [id, now(), from, msg, stop ? 'Opted out' : 'New', '', '', '', '', stop ? 'Member opted out. Do not text them.' : ''],
        { subject: `New text from ${pretty(from)}`,
          body: `${msg}\n\nOpen the Gauntlet app → Texts to see the agent's draft and approve a reply.` });

      if (stop) return;
      const after = await rows();
      const mine = after.filter(r => r.ID === id || (!id && r.From === from && r.Message === msg)).pop();
      if (mine) await draftRow(mine.row);
    } catch (e) {
      console.error('quo webhook handling failed:', e.message);
    }
  });

  app.get('/api/texts', async (req, res) => {
    if (!canText(req.query.email)) return res.status(403).json({ error: 'Texts are for the front desk team.' });
    try {
      const all = await rows();
      res.json({
        texts: all.reverse().slice(0, 100).map(r => ({
          row: r.row, received: r.Received, from: r.From, fromPretty: pretty(r.From),
          message: r.Message, status: r.Status, draft: r.Draft, reply: r.Reply,
          by: r['Handled By'], sentAt: r['Sent At'], note: r['Agent Note'], summary: r.Summary,
          optedOut: optedOut(all, r.From),
        })),
        directives: getSettings()[DIRECTIVES_KEY] || '',
        promos: (await promos()).map(p => ({ ...p, live: promoLive(p) })).reverse(),
        ready: {
          quo: !!(process.env.QUO_API_KEY && process.env.QUO_FROM),
          webhook: !!process.env.QUO_WEBHOOK_SECRET,
          agent: !!process.env.ANTHROPIC_API_KEY,
        },
      });
    } catch (e) { res.status(500).json({ error: e.message }); }
  });

  app.post('/api/texts/redraft', async (req, res) => {
    if (!canText(req.body.email)) return res.status(403).json({ error: 'Texts are for the front desk team.' });
    try {
      const d = await draftRow(Number(req.body.row), String(req.body.hint || '').slice(0, 500));
      res.json({ ok: true, draft: d.reply, note: d.note });
    } catch (e) { res.status(500).json({ error: e.message }); }
  });

  app.post('/api/texts/send', async (req, res) => {
    const email = String(req.body.email || '').toLowerCase().trim();
    if (!canText(email)) return res.status(403).json({ error: 'Texts are for the front desk team.' });
    try {
      const text = String(req.body.text || '').trim();
      if (!text) return res.status(400).json({ error: 'The reply is empty.' });
      if (text.length > 1600) return res.status(400).json({ error: 'Too long for one text (1,600 characters max).' });
      const all = await rows();
      const r = all.find(x => x.row === Number(req.body.row));
      if (!r) return res.status(404).json({ error: 'That text is gone from the sheet.' });
      if (r.Status === 'Sent') return res.status(409).json({ error: 'Already answered.' });
      if (optedOut(all, r.From)) return res.status(409).json({ error: 'This member texted STOP. They can\'t be texted until they reply START.' });

      await quoSend(r.From, text);
      await setCells(r.row, { Status: 'Sent', Reply: text, 'Handled By': email.split('@')[0], 'Sent At': now() });
      res.json({ ok: true });
    } catch (e) { res.status(500).json({ error: e.message }); }
  });

  app.post('/api/texts/dismiss', async (req, res) => {
    const email = String(req.body.email || '').toLowerCase().trim();
    if (!canText(email)) return res.status(403).json({ error: 'Texts are for the front desk team.' });
    try {
      await setCells(Number(req.body.row), { Status: 'No reply needed', 'Handled By': email.split('@')[0] });
      res.json({ ok: true });
    } catch (e) { res.status(500).json({ error: e.message }); }
  });

  app.post('/api/promos', async (req, res) => {
    const email = String(req.body.email || '').toLowerCase().trim();
    if (!canText(email)) return res.status(403).json({ error: 'Promos are for the front desk team.' });
    try {
      const name = String(req.body.name || '').trim().slice(0, 120);
      const details = String(req.body.details || '').trim().slice(0, 1500);
      if (!name) return res.status(400).json({ error: 'Give the promo a name.' });
      if (!details) return res.status(400).json({ error: 'Write out the offer and its terms. That\'s what the agent will tell people.' });
      const starts = isoOf(String(req.body.starts || '')), ends = isoOf(String(req.body.ends || ''));
      if (starts && ends && ends < starts) return res.status(400).json({ error: 'The end date is before the start date.' });
      const rowVals = [name, details, req.body.active ? 'Yes' : 'No', starts, ends, email.split('@')[0], now()];
      const tabs = await tabNames(sheet);
      if (!tabs.includes(PROMO_TAB)) await appendRow(sheet, PROMO_TAB, PROMO_HEADERS);
      const row = Number(req.body.row);
      if (row > 1) await updateRange(sheet, PROMO_TAB, `A${row}:G${row}`, [rowVals]);
      else await appendRow(sheet, PROMO_TAB, rowVals);
      res.json({ ok: true });
    } catch (e) { res.status(500).json({ error: e.message }); }
  });

  app.post('/api/promos/toggle', async (req, res) => {
    const email = String(req.body.email || '').toLowerCase().trim();
    if (!canText(email)) return res.status(403).json({ error: 'Promos are for the front desk team.' });
    try {
      const row = Number(req.body.row);
      if (!(row > 1)) return res.status(400).json({ error: 'Which promo?' });
      await updateRange(sheet, PROMO_TAB, `C${row}`, [[req.body.active ? 'Yes' : 'No']]);
      await updateRange(sheet, PROMO_TAB, `F${row}:G${row}`, [[email.split('@')[0], now()]]);
      res.json({ ok: true });
    } catch (e) { res.status(500).json({ error: e.message }); }
  });

  app.post('/api/texts/directives', async (req, res) => {
    if (!canText(req.body.email)) return res.status(403).json({ error: 'Texts are for the front desk team.' });
    try {
      await writeSetting(DIRECTIVES_KEY, String(req.body.text || '').slice(0, 2000));
      await deps.refreshSettings();
      res.json({ ok: true });
    } catch (e) { res.status(500).json({ error: e.message }); }
  });

  return { canText };
};
