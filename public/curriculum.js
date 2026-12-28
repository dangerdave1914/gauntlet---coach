/* Curriculum control: opened from Combos by app admins. Views the live
 * schedule and every saved rotation, loads one, edits single combos and pushes
 * them to the tower screens. Uses $, esc, loader and me from index.html. */
(() => {
  const DAYS = ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
  const TIERS = ['WHITE', 'BLUE', 'BLACK'];
  const cu = { data: null, gate: null, err: null, view: 'live', day: 'Monday', week: null, edit: null, busy: '', msg: null, seq: 0 };
  const today = () => new Intl.DateTimeFormat('en-US', { timeZone: 'America/Chicago', weekday: 'long' }).format(new Date());
  const box = document.createElement('div');
  box.id = 'cur'; box.hidden = true;
  box.setAttribute('role', 'dialog'); box.setAttribute('aria-modal', 'true'); box.setAttribute('aria-label', 'Curriculum control');
  document.body.appendChild(box);

  async function api(path, body) {
    const r = await fetch('/api/curriculum' + path, { credentials: 'same-origin', ...(body && {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) }) });
    const d = await r.json().catch(() => ({ error: `Server returned ${r.status}` }));
    if (r.status === 401) { cu.gate = { need: 'signin', clientId: d.clientId }; throw new Error('Sign in again.'); }
    if (r.status === 403) { cu.gate = { need: 'allow', email: d.email }; throw new Error('Not on the admin list.'); }
    if (!r.ok || d.error) throw new Error(d.error || `Server returned ${r.status}`);
    return d;
  }

  async function refresh() {
    cu.err = null;
    try { cu.data = await api(''); cu.gate = null; }
    catch (e) { if (!cu.gate) { if (cu.data) cu.msg = { bad: true, text: e.message }; else cu.err = e.message; } }
    render();
  }

  /* One thing at a time: a second tap while the screens are updating does nothing. */
  async function run(label, fn) {
    if (cu.busy) return;
    cu.busy = label; cu.msg = null; render();
    try { await fn(); }
    catch (e) { cu.msg = { bad: true, text: e.message }; }
    cu.busy = '';
    await refresh();
  }
  const step = label => { cu.busy = label; render(); };

  function open() {
    cu.day = DAYS.includes(today()) ? today() : 'Monday';
    cu.view = 'live'; cu.week = null; cu.edit = null; cu.msg = null; cu.gate = null; cu.data = null; cu.err = null;
    box.hidden = false; render(); refresh();
  }
  function close() {
    if (cu.busy && !confirm('Still working. If you close now, days that haven\'t been pushed yet won\'t be.')) return;
    cu.seq++; box.hidden = true;
    if (typeof load === 'function') load();
  }

  /* ---------- actions ---------- */

  const list = (l, n = 12) => l.slice(0, n).join('\n') + (l.length > n ? `\n…and ${l.length - n} more` : '');

  /** Pushes day by day, so progress shows and one slow day can't lose the rest. */
  async function push(days, opts) {
    const seq = cu.seq, done = [], errors = new Set();
    let updated = 0;
    for (const d of days) {
      if (seq !== cu.seq) return;
      step(`Pushing ${d}${days.length > 1 ? ` (${done.length + 1} of ${days.length})` : ''}…`);
      try {
        let r = await api('/push', { ...opts, day: d });
        if (r.needsForce) {   // edited in the sheet since this page loaded
          if (!confirm(`${d} has ${r.issues.length} rule issue(s). Push anyway?\n\n${list(r.issues)}`)) throw new Error('Stopped.');
          r = await api('/push', { ...opts, day: d, force: true });
        }
        updated += r.updated; r.errors.forEach(e => errors.add(e)); done.push(d);
      } catch (e) {
        throw new Error(`${done.length ? done.join(', ') + ' pushed. ' : ''}${d}: ${e.message}`);
      }
    }
    cu.msg = { bad: errors.size > 0, text: `${done.join(', ')}: ${updated} slides updated.` +
      (errors.size ? ` Not updated: ${[...errors].join(' · ')}` : '') };
  }

  function pushStandard(days) {
    const abbr = days.map(d => ` ${d.slice(0, 3)}: `);
    const issues = cu.data.issues.filter(x => abbr.some(a => x.includes(a)));
    if (!confirm(`Push "${cu.data.title}" to the tower screens?\n\n${days.join(', ')}. This replaces what's on them now.` +
      (issues.length ? `\n\n${issues.length} rule issue(s):\n${list(issues)}` : ''))) return;
    run('Pushing…', () => push(days, { source: 'STANDARD', force: issues.length > 0 }));
  }

  function pushAdvanced(days) {
    const w = cu.week, hours = days.length === 1 && days[0] === today() ? Number($('#cu-restore').value) : 0;
    if (!confirm(`Push Advanced "${w.theme}" to the tower screens?\n\n${days.join(', ')}. ` +
      (hours ? `The regular schedule comes back in ${hours} hour(s).` : 'It stays up until you push the regular schedule again.'))) return;
    run('Pushing…', () => push(days, { source: 'ADVANCED', row: w.row, theme: w.theme, restoreHours: hours }));
  }

  async function openWeek(source, w) {
    const seq = ++cu.seq;
    cu.week = { ...w, source, schedule: null }; cu.msg = null; render();
    try {
      const d = await api(`/week?source=${source}&row=${w.row}&theme=${encodeURIComponent(w.theme)}`);
      if (seq === cu.seq) cu.week.schedule = d.schedule;
    } catch (e) { if (seq === cu.seq) { cu.week = null; cu.msg = { bad: true, text: e.message }; } }
    render();
  }

  function loadWeek() {
    const w = cu.week;
    if (!confirm(`Load "${w.theme}" into the Master Schedule?\n\nThe tower screens don't change until you push.`)) return;
    run('Loading…', async () => {
      const r = await api('/load', { row: w.row, theme: w.theme });
      if (r.needsForce) {
        if (!confirm(`"${cu.data.title}" has edits that aren't saved in V2 Curriculum. Loading this week erases them.\n\nTap Cancel to go back and save first.`)) return;
        await api('/load', { row: w.row, theme: w.theme, force: true });
      }
      cu.week = null; cu.view = 'live';
      cu.msg = { text: `Loaded "${w.theme}". Push it when you're ready.` };
    });
  }

  function saveWeek() {
    const theme = prompt('Save the current schedule to V2 Curriculum as:', cu.data.title);
    if (theme === null) return;
    run('Saving…', async () => {
      let r = await api('/archive', { theme });
      if (r.needsForce) {
        if (!confirm(`"${r.theme}" is already saved. Save this as a newer version?`)) return;
        r = await api('/archive', { theme, force: true });
      }
      cu.msg = { text: `Saved "${r.theme}" as Week ${r.num}.` };
    });
  }

  function saveCell(andPush) {
    const c = cu.edit, text = $('#cu-text').value.trim();
    c.draft = text;
    if (!text) { c.err = 'A combo can\'t be blank: the screen would keep showing the old one.'; return render(); }
    run('Saving…', async () => {
      const name = `Tower ${c.tower} ${c.tier}, ${c.day}`;
      const r = await api('/cell', { tower: c.tower, tier: c.tier, day: c.day, text, was: c.was });
      cu.edit = null;
      if (!andPush || (r.issues.length && !confirm(`Saved, but it breaks a rule. Push anyway?\n\n${list(r.issues)}`))) {
        cu.msg = { text: `${name} saved. It isn't on the screens yet.` }; return;
      }
      step('Updating the screens…');
      try {
        const p = await api('/cell/push', { tower: c.tower, tier: c.tier, day: c.day });
        cu.msg = p.errors.length ? { bad: true, text: `${name} saved. ${p.updated} slides updated. Not updated: ${p.errors.join(' · ')}` }
          : { text: `${name} saved and on the screens.` };
      } catch (e) { throw new Error(`${name} is saved, but the screens weren't updated: ${e.message}`); }
    });
  }

  /* ---------- drawing ---------- */

  const onScreen = (tower, tier) => !(tower === 2 && tier === 'BLACK');
  const liveOn = d => { const l = cu.data.live[d]; return !l ? 'Not known' : l.source === 'ADVANCED' ? 'Advanced' : 'Schedule'; };

  function gridHtml(schedule, editable) {
    return Array.from({ length: 8 }, (_, i) => i + 1).map(t => `<div class="cu-tower"><h3>Tower ${t}</h3>${TIERS.map(tier => {
      const text = ((schedule[t] || {})[tier] || {})[cu.day] || '';
      const inner = `<span class="cu-tier">${tier}${t === 2 ? (tier === 'WHITE' ? ' · 2A' : tier === 'BLUE' ? ' · 2B' : ' · not on screen') : ''}</span>
        <span class="cu-combo">${esc(text.replace(/\\n/g, '\n')) || '<i>Blank</i>'}</span>`;
      return editable ? `<button class="cu-cell ${tier}" data-cu="edit" data-t="${t}" data-tier="${tier}" aria-label="Edit Tower ${t} ${tier}">${inner}</button>`
        : `<div class="cu-cell ${tier}">${inner}</div>`;
    }).join('')}</div>`).join('');
  }
  const dayChips = () => `<div class="cu-days">${DAYS.map(d =>
    `<button data-cu="day" data-d="${d}" aria-pressed="${d === cu.day}">${d.slice(0, 3)}</button>`).join('')}</div>`;

  function liveHtml() {
    const d = cu.data, issues = d.issues.filter(x => x.includes(` ${cu.day.slice(0, 3)}: `)), l = d.live[cu.day];
    return `<div class="cu-card"><h2>${esc(d.title || 'Master Schedule')}</h2>
        ${d.calendar && d.calendar !== d.rotationLabel ? `<p>The focus calendar has ${esc(d.calendar)} this week.</p>` : ''}
        ${d.savedAs ? '<p>Saved in V2 Curriculum.</p>' : `<p class="warn">Has edits that aren't saved in V2 Curriculum.</p><button class="cu-btn" data-cu="save">Save this version</button>`}
        ${d.restore ? `<p class="warn">The regular schedule comes back for ${esc(d.restore.day)} at ${esc(d.restore.at)}.</p><button class="cu-btn" data-cu="norestore">Cancel that</button>` : ''}</div>
      ${dayChips()}
      <p class="cu-note">${cu.day} on the screens: <b>${liveOn(cu.day)}</b>${l ? ` ${l.week ? '(' + esc(l.week) + ') ' : ''}· last full push ${esc(l.at)}` : ''}</p>
      ${issues.length ? `<details class="cu-issues"><summary>${issues.length} rule issue${issues.length > 1 ? 's' : ''} on ${cu.day}</summary>${issues.map(x => `<div>${esc(x)}</div>`).join('')}</details>` : ''}
      <p class="cu-note">Tap a combo to edit it.</p>${gridHtml(d.schedule, true)}
      <div class="cu-foot"><button class="cu-btn go" data-cu="push1">Push ${cu.day}</button><button class="cu-btn" data-cu="pushall">Push whole week</button></div>`;
  }

  function weeksHtml() {
    const adv = cu.view === 'advanced', source = adv ? 'ADVANCED' : 'STANDARD', w = cu.week;
    if (!w) {
      const l = adv ? cu.data.advanced : cu.data.standard;
      return l.length ? l.map((x, i) => `<button class="cu-week" data-cu="week" data-i="${i}" data-src="${source}"><b>${esc(x.theme)}</b><span>Week ${x.num}${x.date ? ' · ' + esc(x.date) : ''}</span></button>`).join('')
        : '<p class="empty">Nothing saved here yet.</p>';
    }
    const restore = adv && cu.day === today() ? `<label class="cu-note">Bring the regular schedule back <select id="cu-restore">
      <option value="0">when I push it</option><option value="1">in 1 hour</option><option value="2" selected>in 2 hours</option><option value="3">in 3 hours</option></select></label>` : '';
    return `<button class="cu-btn" data-cu="weeks">‹ All weeks</button><div class="cu-card"><h2>${esc(w.theme)}</h2><p>Week ${w.num}</p></div>
      ${w.schedule ? dayChips() + gridHtml(w.schedule, false) + `<div class="cu-foot">${restore}${adv
        ? `<button class="cu-btn go" data-cu="adv1">Push ${cu.day}</button><button class="cu-btn" data-cu="advall">Push whole week</button>`
        : '<button class="cu-btn go" data-cu="load">Load into Master Schedule</button>'}</div>` : loader('Loading week…')}`;
  }

  function editHtml() {
    const c = cu.edit, screen = onScreen(c.tower, c.tier);
    return `<button class="cu-btn" data-cu="back">‹ Back</button>
      <div class="cu-card"><h2>Tower ${c.tower} · ${c.tier} · ${c.day}</h2>
      <p>${!screen ? 'This line is the coach\'s reference. It isn\'t shown on a tower screen.'
        : c.tower === 2 ? `Shows on the ${c.tier === 'WHITE' ? '2A' : '2B'} screen.`
        : 'Write it for the A screen (right foot). The B screen is mirrored for you.'} Each line here is a line on the screen.</p>
      <textarea id="cu-text" rows="5" maxlength="500" autocapitalize="characters" spellcheck="false" aria-label="Combo">${esc(c.draft)}</textarea>
      <div class="err">${esc(c.err || '')}</div>
      <div class="cu-foot">${screen ? '<button class="cu-btn go" data-cu="savepush">Save and push</button>' : ''}<button class="cu-btn" data-cu="savecell">Save only</button></div></div>`;
  }

  function gateHtml() {
    if (cu.gate.need === 'allow') return `<div class="cu-card"><h2>Not on the admin list</h2><p>You're signed in as <b>${esc(cu.gate.email)}</b>.</p>
      <button class="cu-btn" data-cu="signout">Use a different account</button></div>`;
    return `<div class="cu-card"><h2>Sign in to run the curriculum</h2><p>This changes what's on the tower screens, so it needs your Google account.</p>
      ${cu.gate.clientId ? '<div id="cu-gbtn"></div>' : '<p class="err">Google sign-in isn\'t set up on the server yet (GOOGLE_CLIENT_ID).</p>'}<div class="err" id="cu-gerr"></div></div>`;
  }

  function render() {
    if (box.hidden) return;
    const ta = $('#cu-text'); if (ta && cu.edit) cu.edit.draft = ta.value;
    const old = box.querySelector('.cu-body'), key = [cu.view, !!cu.edit, cu.week && cu.week.row].join(), keep = old && old.dataset.key === key ? old.scrollTop : 0;
    const body = cu.gate ? gateHtml() : cu.err ? `<p class="empty">${esc(cu.err)}</p><button class="cu-btn" data-cu="refresh">Try again</button>`
      : !cu.data ? loader('Loading curriculum…') : cu.edit ? editHtml()
      : `<div class="tier" role="group" aria-label="View">${[['live', 'Schedule'], ['weeks', 'Rotations'], ['advanced', 'Advanced']].map(([k, n]) =>
          `<button data-cu="view" data-v="${k}" aria-pressed="${cu.view === k}">${n}</button>`).join('')}</div>${cu.view === 'live' ? liveHtml() : weeksHtml()}`;
    box.innerHTML = `<div class="cu-top"><h1>Curriculum control</h1><button class="cu-x" data-cu="close" aria-label="Close">✕</button></div>
      <div role="status" aria-live="polite">${cu.busy ? `<div class="cu-msg">${esc(cu.busy)}</div>` : cu.msg ? `<div class="cu-msg ${cu.msg.bad ? 'bad' : 'ok'}">${esc(cu.msg.text)}</div>` : ''}</div>
      <div class="cu-body" data-key="${esc(key)}">${body}</div>`;
    box.querySelector('.cu-body').scrollTop = keep;
    if (cu.busy) box.querySelectorAll('.cu-body button,.cu-body textarea,.cu-body select').forEach(b => { b.disabled = true; });
    if (cu.gate) googleButton();
  }

  function googleButton() {
    if (!cu.gate.clientId || !$('#cu-gbtn')) return;
    const go = () => {
      if (!$('#cu-gbtn')) return;
      google.accounts.id.initialize({ client_id: cu.gate.clientId, callback: async ({ credential }) => {
        try {
          const r = await fetch('/api/auth/google', { method: 'POST', credentials: 'same-origin',
            headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ credential }) });
          const d = await r.json();
          if (!r.ok) throw new Error(d.error);
          cu.gate = null; render(); refresh();
        } catch (e) { const el = $('#cu-gerr'); if (el) el.textContent = e.message; }
      } });
      google.accounts.id.renderButton($('#cu-gbtn'), { theme: 'filled_blue', size: 'large', shape: 'pill', text: 'signin_with' });
    };
    if (window.google && google.accounts && google.accounts.id) return go();
    let sc = document.getElementById('gsi');
    if (!sc) {
      sc = document.createElement('script');
      sc.id = 'gsi'; sc.src = 'https://accounts.google.com/gsi/client'; sc.async = true;
      document.head.appendChild(sc);
    }
    sc.addEventListener('load', go);
  }

  box.addEventListener('click', e => {
    const b = e.target.closest('[data-cu]'); if (!b) return;
    const act = {
      close, refresh, save: saveWeek, load: loadWeek,
      view: () => { cu.view = b.dataset.v; cu.week = null; cu.seq++; cu.msg = null; render(); },
      day: () => { cu.day = b.dataset.d; render(); },
      week: () => openWeek(b.dataset.src, (b.dataset.src === 'ADVANCED' ? cu.data.advanced : cu.data.standard)[Number(b.dataset.i)]),
      weeks: () => { cu.week = null; cu.seq++; render(); },
      push1: () => pushStandard([cu.day]), pushall: () => pushStandard(DAYS),
      adv1: () => pushAdvanced([cu.day]), advall: () => pushAdvanced(DAYS),
      edit: () => {
        const tower = Number(b.dataset.t), tier = b.dataset.tier, was = ((cu.data.schedule[tower] || {})[tier] || {})[cu.day] || '';
        cu.edit = { tower, tier, day: cu.day, was, draft: was.replace(/\\n/g, '\n') }; cu.msg = null; render();
      },
      back: () => { cu.edit = null; render(); },
      savecell: () => saveCell(false), savepush: () => saveCell(true),
      norestore: () => run('Cancelling…', async () => { await api('/restore/cancel', {}); cu.msg = { text: 'Cancelled. Push the regular schedule when you want it back.' }; }),
      signout: () => fetch('/api/auth/logout', { method: 'POST' }).then(() => { cu.gate = null; render(); refresh(); }),
    }[b.dataset.cu];
    if (act) act();
  });
  document.addEventListener('keydown', e => { if (e.key === 'Escape' && !box.hidden) close(); });

  window.openCurriculum = open;
})();
