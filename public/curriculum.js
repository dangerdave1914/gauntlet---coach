/* Curriculum control: opened from Combos by app admins. Views the live
 * schedule and every saved rotation, loads one, edits single combos and pushes
 * them to the tower screens. Uses $, esc, loader and me from index.html. */
(() => {
  const DAYS = ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
  const TIERS = ['WHITE', 'BLUE', 'BLACK'];
  /* On the regular schedule Tower 2 is two stations with a workout each, kept in
   * its WHITE and BLUE rows. (Advanced weeks use its rows as levels.) */
  const SIDES = { WHITE: '2A', BLUE: '2B' };
  const workout = s => s.replace(/\\n/g, '\n').split(' • ').join('\n').split(' -> ').join('\n→ ');   // the lines the screen breaks it into
  const cu = { data: null, gate: null, err: null, view: 'live', day: 'Monday', week: null, edit: null, busy: '', msg: null, seq: 0, screens: null, focus: null };
  const today = () => new Intl.DateTimeFormat('en-US', { timeZone: 'America/Chicago', weekday: 'long' }).format(new Date());
  const box = document.createElement('div');
  box.id = 'cur'; box.hidden = true;
  box.setAttribute('role', 'dialog'); box.setAttribute('aria-modal', 'true'); box.setAttribute('aria-label', 'Curriculum control');
  document.body.appendChild(box);

  async function api(path, body) {
    // A phone can drop a request without ever failing it (iPhones and iPads do,
    // coming back from the Google sign-in), so nothing waits forever.
    const stop = new AbortController(), t = setTimeout(() => stop.abort(), body ? 100000 : 30000);
    let r, d;
    try {
      r = await fetch('/api/curriculum' + path, { credentials: 'same-origin', signal: stop.signal, ...(body && {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) }) });
      d = await r.json().catch(e => { if (stop.signal.aborted) throw e; return { error: `Server returned ${r.status}` }; });
    } catch (e) {
      throw new Error(!stop.signal.aborted ? 'No connection. Check the wifi and try again.'
        : body ? 'No answer yet. It may still have finished: close this and open it again to check.' : 'The spreadsheet took too long to answer.');
    } finally { clearTimeout(t); }
    if (r.status === 401) { cu.gate = { need: 'signin', clientId: d.clientId }; throw new Error('Sign in again.'); }
    if (r.status === 403) { cu.gate = { need: 'allow', email: d.email }; throw new Error('Not on the admin list.'); }
    if (!r.ok || d.error) throw new Error(d.error || `Server returned ${r.status}`);
    return d;
  }

  let turn = 0;
  async function refresh() {
    const mine = ++turn;   // a newer refresh takes over from a stuck one
    cu.err = null; cu.slow = false;
    const slow = setTimeout(() => { if (mine === turn && !cu.data) { cu.slow = true; render(); } }, 8000);
    try { const d = await api(''); if (mine !== turn) return; cu.data = d; cu.gate = null; }
    catch (e) { if (mine !== turn) return; if (!cu.gate) { if (cu.data) cu.msg = { bad: true, text: e.message }; else cu.err = e.message; } }
    finally { clearTimeout(slow); }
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
    cu.view = 'live'; cu.week = null; cu.screens = null; cu.edit = null; cu.focus = null; cu.msg = null; cu.gate = null; cu.data = null; cu.err = null;
    box.hidden = false; render(); refresh();
  }
  function close() {
    if (cu.busy && !confirm('Still working. If you close now, anything not finished yet won\'t be.')) return;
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
      step(`Syncing ${d}${days.length > 1 ? ` (${done.length + 1} of ${days.length})` : ''}…`);
      try {
        let r = await api('/push', { ...opts, day: d });
        if (r.needsForce) {   // edited in the sheet since this page loaded
          if (!confirm(`${d} has ${r.issues.length} rule issue(s). Sync anyway?\n\n${list(r.issues)}`)) throw new Error('Stopped.');
          r = await api('/push', { ...opts, day: d, force: true });
        }
        updated += r.updated; r.errors.forEach(e => errors.add(e)); done.push(d);
      } catch (e) {
        throw new Error(`${done.length ? done.join(', ') + ' synced. ' : ''}${d}: ${e.message}`);
      }
    }
    cu.msg = { bad: errors.size > 0, text: `${done.join(', ')} synced: ${updated} slides updated.` +
      (errors.size ? ` Not updated: ${[...errors].join(' · ')}.` : '') + ' Activate the screens when you want it showing.', activate: [] };
  }

  function pushStandard(days) {
    const abbr = days.map(d => ` ${d.slice(0, 3)}: `);
    const issues = cu.data.issues.filter(x => abbr.some(a => x.includes(a)));
    if (!confirm(`Sync "${cu.data.title}" to the tower slides?\n\n${days.join(', ')}. The screens change when you activate them.` +
      (issues.length ? `\n\n${issues.length} rule issue(s):\n${list(issues)}` : ''))) return;
    run('Syncing…', () => push(days, { source: 'STANDARD', force: issues.length > 0 }));
  }

  function pushAdvanced(days) {
    const w = cu.week, hours = days.length === 1 && days[0] === today() ? Number($('#cu-restore').value) : 0;
    if (!confirm(`Sync Advanced "${w.theme}" to the tower slides?\n\n${days.join(', ')}. ` +
      'The screens change when you activate them. ' +
      (hours ? `The regular schedule comes back on its own in ${hours} hour(s).` : 'It stays until you sync the regular schedule again.'))) return;
    run('Syncing…', () => push(days, { source: 'ADVANCED', row: w.row, theme: w.theme, restoreHours: hours }));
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
    if (!confirm(`Load "${w.theme}" into the Master Schedule?\n\nThe tower screens don't change until you sync and activate.`)) return;
    run('Loading…', async () => {
      const r = await api('/load', { row: w.row, theme: w.theme });
      if (r.needsForce) {
        if (!confirm(`"${cu.data.title}" has edits that aren't saved in V2 Curriculum. Loading this week erases them.\n\nTap Cancel to go back and save first.`)) return;
        await api('/load', { row: w.row, theme: w.theme, force: true });
      }
      cu.week = null; cu.view = 'live';
      cu.msg = { text: `Loaded "${w.theme}". Sync it when you're ready.` };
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
    if (!text) { c.err = c.tower === 2 ? 'A workout can\'t be blank: the screen would keep showing the old one.' : 'A combo can\'t be blank: the screen would keep showing the old one.'; return render(); }
    run('Saving…', async () => {
      const name = c.tower === 2 ? `Tower ${SIDES[c.tier]} workout, ${c.day}` : `Tower ${c.tower} ${c.tier}, ${c.day}`;
      const r = await api('/cell', { tower: c.tower, tier: c.tier, day: c.day, text, was: c.was });
      cu.edit = null;
      if (!andPush || (r.issues.length && !confirm(`Saved, but it breaks a rule. Sync anyway?\n\n${list(r.issues)}`))) {
        cu.msg = { text: `${name} saved in the schedule. The slides haven't changed.` }; return;
      }
      step('Updating the slides…');
      try {
        const p = await api('/cell/push', { tower: c.tower, tier: c.tier, day: c.day });
        // Tower screens still get these from the schedule, so it isn't a failure.
        const noFile = p.errors.length > 0 && p.errors.every(e => /no item with the given id|not found|not allowed|permission/i.test(e));
        cu.msg = noFile ? { text: `${name} saved. Its Google Slides file can't be opened, so only the tower screen's own link will show it. Activate it when you want it showing.` }
          : p.errors.length ? { bad: true, text: `${name} saved. ${p.updated} slides updated. Not updated: ${p.errors.join(' · ')}` }
          : { text: `${name} saved and synced. Activate it when you want it showing.` };
        cu.msg.activate = c.tower === 2 ? [SIDES[c.tier]] : [`${c.tower}A`, `${c.tower}B`];
      } catch (e) { throw new Error(`${name} is saved, but the slides weren't updated: ${e.message}`); }
    });
  }

  async function loadScreens() {
    const seq = ++cu.seq; cu.screens = null; render();
    try { const d = await api('/screens'); if (seq === cu.seq) cu.screens = d.screens; }
    catch (e) { if (seq === cu.seq) { cu.screens = []; cu.msg = { bad: true, text: e.message }; } }
    render();
  }

  const names = l => l.length === 1 ? `Screen ${l[0]}` : `Screens ${l.join(' and ')}`;
  /** No screens named means all of them. */
  function activate(screens) {
    if (!screens.length && !confirm('Activate every tower screen?\n\nThey all switch to what\'s on their slides now.')) return;
    run(screens.length ? `Activating ${names(screens).toLowerCase()}…` : 'Activating all screens…', async () => {
      const r = await api('/activate', screens.length ? { screens } : { all: true });
      cu.msg = { bad: r.errors.length > 0, text: (r.activated.length ? `${screens.length ? names(r.activated) : r.activated.length + ' screens'} activated. The change shows within about 30 seconds.` : 'Nothing was activated.') +
        (r.errors.length ? ` Not activated: ${r.errors.join(' · ')}` : '') };
    }).then(() => { if (cu.view === 'screens' && !box.hidden) loadScreens(); });
  }

  /* ---------- drawing ---------- */

  function screensHtml() {
    if (!cu.screens) return loader('Checking the screens…');
    const when = at => new Date(at).toLocaleString('en-US', { timeZone: 'America/Chicago', month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' });
    return `<div class="cu-card"><p>Syncing updates the slides. Activating puts them on the screen. A screen has to be playing its own link below for this to reach it.</p>
      <button class="cu-btn go" data-cu="actall">Activate all screens</button></div>${cu.screens.map(x => `<div class="cu-scr">
      <div><b>Tower ${esc(x.screen)}</b><span class="${x.error || x.waiting ? 'warn' : ''}">${x.error ? 'Slides file: ' + esc(x.error)
        : !x.at ? 'Not activated yet' : x.waiting ? 'Changes waiting' : 'Showing the latest'}${x.at ? ' · activated ' + esc(when(x.at)) : ''}</span>
        <a href="/screen.html?s=${esc(x.screen)}" target="_blank" rel="noopener">${esc(location.host)}/screen.html?s=${esc(x.screen)}</a></div>
      <button class="cu-btn" data-cu="act" data-s="${esc(x.screen)}" ${x.error ? 'disabled' : ''} aria-label="Activate Tower ${esc(x.screen)}">Activate</button></div>`).join('')}`;
  }

  const liveOn = d => { const l = cu.data.live[d]; return !l ? 'Not known' : l.source === 'ADVANCED' ? 'Advanced' : 'Schedule'; };

  function gridHtml(schedule, editable, levels) {
    const at = (t, tier) => ((schedule[t] || {})[tier] || {})[cu.day] || '';
    const sides = () => Object.entries(SIDES).map(([tier, s]) => {
      const inner = `<span class="cu-combo">${esc(workout(at(2, tier))) || '<i>Blank</i>'}</span>`;
      return `<div class="cu-tower"><h3>Tower ${s} · Workout</h3>${editable
        ? `<button class="cu-cell BLUE" data-cu="edit" data-t="2" data-tier="${tier}" aria-label="Edit Tower ${s} workout">${inner}</button>`
        : `<div class="cu-cell BLUE">${inner}</div>`}</div>`;
    }).join('');
    return Array.from({ length: 8 }, (_, i) => i + 1).map(t => t === 2 && !levels ? sides() : `<div class="cu-tower"><h3>Tower ${t}</h3>${TIERS.map(tier => {
      const text = at(t, tier);
      const inner = `<span class="cu-tier">${tier}</span>
        <span class="cu-combo">${esc(text.replace(/\\n/g, '\n')) || '<i>Blank</i>'}</span>`;
      return editable ? `<button class="cu-cell ${tier}" data-cu="edit" data-t="${t}" data-tier="${tier}" aria-label="Edit Tower ${t} ${tier}">${inner}</button>`
        : `<div class="cu-cell ${tier}">${inner}</div>`;
    }).join('')}</div>`).join('');
  }
  const dayChips = () => `<div class="cu-days">${DAYS.map(d =>
    `<button data-cu="day" data-d="${d}" aria-pressed="${d === cu.day}">${d.slice(0, 3)}</button>`).join('')}</div>`;

  /* ---------- tower ring editor (Schedule view) ----------
   * The 8 towers sit in a circle. Tap one: it moves to the middle and its
   * combos open around it, BLUE above, WHITE to the left, BLACK to the right,
   * each typed into directly. Save keeps it in the schedule, Deploy saves and
   * updates that tower's slides, Exit goes back to the ring. Tower 2 on the
   * regular schedule is two workouts (2A left, 2B right). */
  const tiersOf = t => t === 2 ? ['WHITE', 'BLUE'] : TIERS;
  const cellAt = (t, tier) => (((cu.data.schedule[t] || {})[tier] || {})[cu.day] || '');
  const asText = (t, raw) => t === 2 ? workout(raw) : raw.replace(/\\n/g, '\n');
  function focusDrafts() {
    const f = cu.focus; if (!f) return;
    if (!f.drafts) f.drafts = Object.fromEntries(tiersOf(f.tower).map(tier => [tier, asText(f.tower, cellAt(f.tower, tier))]));
    // Only boxes drawn for this tower and day: a re-render can still show the previous one.
    box.querySelectorAll(`.cr-ta[data-k="${f.tower}|${cu.day}"]`).forEach(ta => { f.drafts[ta.dataset.tier] = ta.value; });
  }
  const dirtyTiers = f => tiersOf(f.tower).filter(tier => (f.drafts[tier] || '').trim() !== asText(f.tower, cellAt(f.tower, tier)).trim());
  function ringHtml() {
    const f = cu.focus;
    if (f && !f.drafts) focusDrafts();
    const nodes = Array.from({ length: 8 }, (_, i) => i + 1).map(t => {
      const a = Math.PI / 2 - (t - 1) / 8 * 2 * Math.PI;   // Tower 1 bottom center, then counterclockwise (2 to its right), like the floor and the Combos ring
      const on = f && f.tower === t, x = on ? 50 : 50 + 44 * Math.cos(a), y = on ? 50 : 50 + 44 * Math.sin(a);
      const filled = tiersOf(t).filter(tier => cellAt(t, tier)).length;
      return `<button class="cr-node${on ? ' on' : ''}${f && !on ? ' dim' : ''}" style="left:${x.toFixed(2)}%;top:${y.toFixed(2)}%"
        data-cu="tower" data-t="${t}" aria-label="Tower ${t}${on ? ', open' : ''}" ${f && !on ? 'tabindex="-1"' : ''}>${t}${filled < tiersOf(t).length ? '<i class="cr-gap" title="Has a blank combo"></i>' : ''}</button>`;
    }).join('');
    let cards = '';
    if (f) {
      const pos = f.tower === 2 ? { WHITE: 'l', BLUE: 'r' } : { BLUE: 't', WHITE: 'l', BLACK: 'r' };
      cards = tiersOf(f.tower).map(tier => {
        const label = f.tower === 2 ? `Tower ${SIDES[tier]} · Workout` : tier;
        const changed = (f.drafts[tier] || '').trim() !== asText(f.tower, cellAt(f.tower, tier)).trim();
        return `<label class="cr-card ${tier} p-${pos[tier]}${changed ? ' changed' : ''}"><span class="cr-lab">${esc(label)}${changed ? '<em>edited</em>' : ''}</span>
          <textarea class="cr-ta" data-tier="${tier}" data-k="${f.tower}|${cu.day}" maxlength="500" rows="${f.tower === 2 ? 6 : 4}"
            ${f.tower === 2 ? 'autocapitalize="sentences" spellcheck="true"' : 'autocapitalize="characters" spellcheck="false"'}
            aria-label="Tower ${f.tower} ${esc(label)}" placeholder="Blank">${esc(f.drafts[tier] || '')}</textarea></label>`;
      }).join('');
    }
    const n = f ? dirtyTiers(f).length : 0;
    const bar = f ? `<div class="cr-bar">
        <button class="cu-btn" data-cu="texit">Exit</button>
        <button class="cu-btn" data-cu="tsave" ${n ? '' : 'disabled'}>Save${n ? ` (${n})` : ''}</button>
        <button class="cu-btn go" data-cu="tdeploy">Deploy</button>
</div>
      <div class="err">${esc(f.err || '')}</div>
      <p class="cu-note">${f.tower === 2 ? 'Each side has its own workout and screen.' : 'Write each combo for the A screen (right foot); the B screen is mirrored for you.'} Each line is a line on the screen.
        Save keeps it in the schedule. Deploy saves and updates Tower ${f.tower}'s slides.</p>`
      : '<p class="cu-note">Tap a tower to open its combos.</p>';
    // ‹ › sit right beside the open tower's number, level with it.
    const arrows = f ? `<button class="cr-arrow prev" data-cu="tstep" data-d="-1" aria-label="Tower ${((f.tower + 6) % 8) + 1}">‹</button>
      <button class="cr-arrow next" data-cu="tstep" data-d="1" aria-label="Tower ${(f.tower % 8) + 1}">›</button>` : '';
    return `<div class="cr-stage${f ? ' open' : ''}${f && f.tower === 2 ? ' two' : ''}"><div class="cr-ring">${nodes}${arrows}${cards}</div></div>${bar}`;
  }
  function openTower(t) {
    if (cu.focus) { focusDrafts(); if (dirtyTiers(cu.focus).length && !confirm(`Tower ${cu.focus.tower} has edits that aren't saved. Leave them?`)) return; }
    cu.focus = { tower: t, drafts: null, err: '' }; cu.msg = null; render();
    // Bring the ring and its Save / Deploy bar into view together.
    const body = box.querySelector('.cu-body'), st = box.querySelector('.cr-stage');
    if (body && st) body.scrollTo({ top: body.scrollTop + st.getBoundingClientRect().top - body.getBoundingClientRect().top - 8, behavior: 'smooth' });
    setTimeout(() => { const ta = box.querySelector('.cr-card.BLUE .cr-ta, .cr-ta'); if (ta && matchMedia('(pointer: fine)').matches) ta.focus(); }, 380);
  }
  function exitTower() {
    if (!cu.focus) return;
    focusDrafts();
    if (dirtyTiers(cu.focus).length && !confirm(`Leave Tower ${cu.focus.tower} without saving?`)) return;
    cu.focus = null; render();
  }
  function saveTower(deploy) {
    const f = cu.focus; focusDrafts(); f.err = '';
    const changed = dirtyTiers(f);
    if (changed.some(tier => !(f.drafts[tier] || '').trim())) { f.err = 'A combo can\'t be blank: the screen would keep showing the old one.'; return render(); }
    if (!changed.length && !deploy) return;
    const t = f.tower, day = cu.day;
    run(deploy ? 'Deploying…' : 'Saving…', async () => {
      const issues = [];
      for (const tier of changed) {
        step(`Saving Tower ${t} ${t === 2 ? SIDES[tier] : tier}…`);
        const r = await api('/cell', { tower: t, tier, day, text: f.drafts[tier].trim(), was: cellAt(t, tier) });
        issues.push(...(r.issues || []));
      }
      f.drafts = null;   // show what the sheet has now
      if (!deploy) { cu.msg = { text: `Tower ${t} saved for ${day} (${changed.length} change${changed.length === 1 ? '' : 's'}). The slides haven't changed.` }; return; }
      if (issues.length && !confirm(`Saved, but it breaks a rule. Deploy anyway?\n\n${list(issues)}`)) { cu.msg = { text: `Tower ${t} saved. Not deployed.` }; return; }
      let updated = 0; const errs = [];
      for (const tier of tiersOf(t)) {
        step(`Updating Tower ${t} ${t === 2 ? SIDES[tier] : tier} slides…`);
        const p = await api('/cell/push', { tower: t, tier, day });
        updated += p.updated || 0; errs.push(...(p.errors || []));
      }
      const noFile = errs.length > 0 && errs.every(e => /no item with the given id|not found|not allowed|permission/i.test(e));
      cu.msg = noFile ? { text: `Tower ${t} deployed for ${day}. Its Google Slides file can't be opened, so only the tower screen's own link will show it.` }
        : errs.length ? { bad: true, text: `Tower ${t}: ${updated} slides updated. Not updated: ${[...new Set(errs)].join(' · ')}` }
        : { text: `Tower ${t} deployed for ${day}: ${updated} slides updated. Activate it when you want it showing.` };
      cu.msg.activate = t === 2 ? ['2A', '2B'] : [`${t}A`, `${t}B`];
    });
  }

  function liveHtml() {
    const d = cu.data, issues = d.issues.filter(x => x.includes(` ${cu.day.slice(0, 3)}: `)), l = d.live[cu.day];
    return `<div class="cu-card"><h2>${esc(d.title || 'Master Schedule')}</h2>
        ${d.calendar && d.calendar !== d.rotationLabel ? `<p>The focus calendar has ${esc(d.calendar)} this week.</p>` : ''}
        ${d.savedAs ? '<p>Saved in V2 Curriculum.</p>' : `<p class="warn">Has edits that aren't saved in V2 Curriculum.</p><button class="cu-btn" data-cu="save">Save this version</button>`}
        ${d.restore ? `<p class="warn">The regular schedule comes back for ${esc(d.restore.day)} at ${esc(d.restore.at)}.</p><button class="cu-btn" data-cu="norestore">Cancel that</button>` : ''}</div>
      ${dayChips()}
      <p class="cu-note">${cu.day} on the slides: <b>${liveOn(cu.day)}</b>${l ? ` ${l.week ? '(' + esc(l.week) + ') ' : ''}· last full sync ${esc(l.at)}` : ''}</p>
      ${issues.length ? `<details class="cu-issues"><summary>${issues.length} rule issue${issues.length > 1 ? 's' : ''} on ${cu.day}</summary>${issues.map(x => `<div>${esc(x)}</div>`).join('')}</details>` : ''}
      ${ringHtml()}
      <div class="cu-foot"><button class="cu-btn go" data-cu="push1">Sync ${cu.day}</button><button class="cu-btn" data-cu="pushall">Sync whole week</button></div>`;
  }

  function weeksHtml() {
    const adv = cu.view === 'advanced', source = adv ? 'ADVANCED' : 'STANDARD', w = cu.week;
    if (!w) {
      const l = adv ? cu.data.advanced : cu.data.standard;
      return l.length ? l.map((x, i) => `<button class="cu-week" data-cu="week" data-i="${i}" data-src="${source}"><b>${esc(x.theme)}</b><span>Week ${x.num}${x.date ? ' · ' + esc(x.date) : ''}</span></button>`).join('')
        : '<p class="empty">Nothing saved here yet.</p>';
    }
    const restore = adv && cu.day === today() ? `<label class="cu-note">Bring the regular schedule back <select id="cu-restore">
      <option value="0">when I sync it</option><option value="1">in 1 hour</option><option value="2" selected>in 2 hours</option><option value="3">in 3 hours</option></select></label>` : '';
    return `<button class="cu-btn" data-cu="weeks">‹ All weeks</button><div class="cu-card"><h2>${esc(w.theme)}</h2><p>Week ${w.num}</p></div>
      ${w.schedule ? dayChips() + gridHtml(w.schedule, false, adv) + `<div class="cu-foot">${restore}${adv
        ? `<button class="cu-btn go" data-cu="adv1">Sync ${cu.day}</button><button class="cu-btn" data-cu="advall">Sync whole week</button>`
        : '<button class="cu-btn go" data-cu="load">Load into Master Schedule</button>'}</div>` : loader('Loading week…')}`;
  }

  function editHtml() {
    const c = cu.edit, side = c.tower === 2 && SIDES[c.tier];
    return `<button class="cu-btn" data-cu="back">‹ Back</button>
      <div class="cu-card"><h2>Tower ${side ? side + ' workout' : `${c.tower} · ${c.tier}`} · ${c.day}</h2>
      <p>${side ? `Write this side's workout however you like. It only changes the ${side} screen.`
        : 'Write it for the A screen (right foot). The B screen is mirrored for you.'} Each line here is a line on the screen.</p>
      <textarea id="cu-text" maxlength="500" ${side ? 'rows="9" autocapitalize="sentences" spellcheck="true" aria-label="Workout"' : 'rows="5" autocapitalize="characters" spellcheck="false" aria-label="Combo"'}>${esc(c.draft)}</textarea>
      <div class="err">${esc(c.err || '')}</div>
      <div class="cu-foot"><button class="cu-btn go" data-cu="savepush">Save and sync</button><button class="cu-btn" data-cu="savecell">Save only</button></div></div>`;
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
    if (cu.focus && cu.data) focusDrafts();
    const old = box.querySelector('.cu-body'), key = [cu.view, !!cu.edit, cu.week && cu.week.row].join(), keep = old && old.dataset.key === key ? old.scrollTop : 0;
    const body = cu.gate ? gateHtml() : cu.err ? `<p class="empty">${esc(cu.err)}</p><button class="cu-btn" data-cu="refresh">Try again</button>`
      : !cu.data ? loader('Loading curriculum…') + (cu.slow ? '<p class="empty">This is taking longer than usual.</p><button class="cu-btn" data-cu="retry">Try again</button>' : '') : cu.edit ? editHtml()
      : `<div class="tier" role="group" aria-label="View">${[['live', 'Schedule'], ['weeks', 'Rotations'], ['advanced', 'Advanced'], ['screens', 'Screens']].map(([k, n]) =>
          `<button data-cu="view" data-v="${k}" aria-pressed="${cu.view === k}">${n}</button>`).join('')}</div>${cu.view === 'live' ? liveHtml() : cu.view === 'screens' ? screensHtml() : weeksHtml()}`;
    box.innerHTML = `<div class="cu-top"><h1>Curriculum control</h1><button class="cu-x" data-cu="close" aria-label="Close">✕</button></div>
      <div role="status" aria-live="polite">${cu.busy ? `<div class="cu-msg">${esc(cu.busy)}</div>` : cu.msg ? `<div class="cu-msg ${cu.msg.bad ? 'bad' : 'ok'}">${esc(cu.msg.text)}${cu.msg.activate ? `<div class="cu-foot">${cu.msg.activate.length
        ? `<button class="cu-btn go" data-cu="act" data-s="${cu.msg.activate.join()}">Activate ${cu.msg.activate.join(' + ')}</button>` : ''}<button class="cu-btn" data-cu="actall">Activate all screens</button></div>` : ''}</div>` : ''}</div>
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
    const failed = () => { const el = $('#cu-gerr'); if (el && !(window.google && google.accounts)) { sc.remove(); el.textContent = 'Google\'s sign-in button didn\'t load. Check the connection, turn off any ad or content blocker, then close this and open it again.'; } };
    sc.addEventListener('error', failed); setTimeout(failed, 10000);
  }

  box.addEventListener('click', e => {
    const b = e.target.closest('[data-cu]'); if (!b) return;
    const act = {
      close, refresh: () => { cu.err = null; render(); refresh(); }, retry: () => { cu.slow = false; render(); refresh(); }, save: saveWeek, load: loadWeek,
      view: () => { if (cu.focus) { focusDrafts(); if (dirtyTiers(cu.focus).length && !confirm('Leave this tower\'s unsaved edits?')) return; cu.focus = null; } cu.view = b.dataset.v; cu.week = null; cu.seq++; cu.msg = null; if (cu.view === 'screens') loadScreens(); else render(); },
      day: () => {
        if (cu.focus) { focusDrafts(); if (dirtyTiers(cu.focus).length && !confirm('Leave this tower\'s unsaved edits?')) return; cu.focus.drafts = null; }
        cu.day = b.dataset.d; render();
      },
      tower: () => { const t = Number(b.dataset.t); if (cu.focus && cu.focus.tower === t) return; openTower(t); },
      tstep: () => openTower(((cu.focus.tower - 1 + Number(b.dataset.d) + 8) % 8) + 1),
      texit: exitTower, tsave: () => saveTower(false), tdeploy: () => saveTower(true),
      week: () => openWeek(b.dataset.src, (b.dataset.src === 'ADVANCED' ? cu.data.advanced : cu.data.standard)[Number(b.dataset.i)]),
      weeks: () => { cu.week = null; cu.seq++; render(); },
      act: () => activate(b.dataset.s.split(',')), actall: () => activate([]),
      push1: () => pushStandard([cu.day]), pushall: () => pushStandard(DAYS),
      adv1: () => pushAdvanced([cu.day]), advall: () => pushAdvanced(DAYS),
      edit: () => {
        const tower = Number(b.dataset.t), tier = b.dataset.tier, was = ((cu.data.schedule[tower] || {})[tier] || {})[cu.day] || '';
        cu.edit = { tower, tier, day: cu.day, was, draft: tower === 2 ? workout(was) : was.replace(/\\n/g, '\n') }; cu.msg = null; render();
      },
      back: () => { cu.edit = null; render(); },
      savecell: () => saveCell(false), savepush: () => saveCell(true),
      norestore: () => run('Cancelling…', async () => { await api('/restore/cancel', {}); cu.msg = { text: 'Cancelled. Sync the regular schedule when you want it back.' }; }),
      signout: () => fetch('/api/auth/logout', { method: 'POST' }).then(() => { cu.gate = null; render(); refresh(); }),
    }[b.dataset.cu];
    if (act) act();
  });
  box.addEventListener('input', e => {
    if (!e.target.classList.contains('cr-ta') || !cu.focus) return;
    focusDrafts();
    const n = dirtyTiers(cu.focus).length, sv = box.querySelector('[data-cu="tsave"]');
    if (sv) { sv.disabled = !n; sv.textContent = n ? `Save (${n})` : 'Save'; }
    const card = e.target.closest('.cr-card'), tier = e.target.dataset.tier;
    const ch = cu.focus.drafts[tier].trim() !== asText(cu.focus.tower, cellAt(cu.focus.tower, tier)).trim();
    card.classList.toggle('changed', ch);
    const lab = card.querySelector('.cr-lab em'); if (ch && !lab) card.querySelector('.cr-lab').insertAdjacentHTML('beforeend', '<em>edited</em>'); if (!ch && lab) lab.remove();
  });
  // Back from the sign-in or another app while still waiting: ask again.
  document.addEventListener('visibilitychange', () => { if (!document.hidden && !box.hidden && !cu.gate && !cu.data && !cu.err) refresh(); });
  document.addEventListener('keydown', e => { if (e.key === 'Escape' && !box.hidden) { if (cu.focus) exitTower(); else close(); } });

  window.openCurriculum = open;
})();
