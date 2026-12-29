/**
 * Gauntlet Coach — bridge into the Screen Controller
 *
 * Goes in the SAME Apps Script project as the Screen Controller v7 (the Master
 * Control spreadsheet → Extensions → Apps Script), as its own file. It adds no
 * logic of its own for the screens: it calls the controller's functions, so a
 * push from the app and a push from the menu do exactly the same thing.
 *
 * ── Setup (signed in as the gym's Google account, which can edit every tower) ──
 * 1. Extensions → Apps Script → + → Script → name it "AppBridge" → paste this.
 * 2. Project Settings (gear) → Script Properties → Add:
 *      APP_SECRET = a long random string
 * 3. Deploy → New deployment → Web app
 *      Execute as: Me          Who has access: Anyone
 * 4. Copy the /exec URL. In DigitalOcean set:
 *      CONTROL_SCRIPT_URL    = that URL
 *      CONTROL_SCRIPT_SECRET = the same string as APP_SECRET (Encrypt)
 *
 * After editing any file in this project: Deploy → Manage deployments → pencil
 * → Version: New version → Deploy. Otherwise the app keeps running the old code.
 */

var APP_BUILD = "app-3";

function doGet() {
  return ContentService.createTextOutput("gauntlet curriculum bridge ok — " + APP_BUILD);
}

function doPost(e) {
  var body;
  try { body = JSON.parse(e.postData.contents); }
  catch (err) { return appJson_({ error: "bad_request" }); }

  var secret = PropertiesService.getScriptProperties().getProperty("APP_SECRET");
  if (!secret || body.secret !== secret) return appJson_({ error: "unauthorized" });

  try {
    switch (body.action) {
      case "overview":      return appJson_(appOverview_());
      case "week":          return appJson_(appWeek_(body));
      case "push":          return appJson_(appPush_(body));
      case "saveCell":      return appJson_(appSaveCell_(body));
      case "pushCell":      return appJson_(appPushCell_(body));
      case "load":          return appJson_(appLocked_(function() { return appLoad_(body); }));
      case "archive":       return appJson_(appLocked_(function() { return appArchive_(body); }));
      case "active":        return appJson_({ screens: appActive_() });
      case "screens":       return appJson_({ screens: appScreens_() });
      case "activate":      return appJson_(appLocked_(function() { return appActivate_(body.screens, null, body.who); }));
      case "cancelRestore": return appJson_(appCancelRestore_());
      default:              return appJson_({ error: "unknown_action" });
    }
  } catch (err) {
    return appJson_({ error: String(err && err.message || err), userFacing: true });
  }
}

function appJson_(obj) {
  return ContentService.createTextOutput(JSON.stringify(obj)).setMimeType(ContentService.MimeType.JSON);
}

/** Same lock the controller's push uses, so nothing changes the sheet mid-push. */
function appLocked_(fn) {
  var lock = LockService.getScriptLock();
  if (!lock.tryLock(20000)) throw new Error("A push is running. Try again in a minute.");
  try { return fn(); } finally { lock.releaseLock(); }
}

function appSheet_(name) {
  var sheet = SpreadsheetApp.getActiveSpreadsheet().getSheetByName(name);
  if (!sheet) throw new Error("No '" + name + "' tab in Master Control.");
  return sheet;
}

function appDay_(day) {
  if (DAYS.indexOf(day) === -1) throw new Error("Pick a day, Monday to Saturday.");
  return day;
}


// ── Reading ────────────────────────────────────────────────────

function appOverview_() {
  var props  = PropertiesService.getScriptProperties();
  var master = appSheet_(MASTER_SHEET_NAME);
  var check  = validateStandard_(DAYS.slice());
  var today  = Utilities.formatDate(new Date(), Session.getScriptTimeZone(), "yyyy-MM-dd");
  var due    = ROTATIONS.filter(function(r) { return today >= r.start && today <= r.end; })[0];

  var live = {};
  DAYS.forEach(function(day) {
    var raw = props.getProperty("LIVE_" + day);
    live[day] = raw ? JSON.parse(raw) : null;
  });

  var ss  = SpreadsheetApp.getActiveSpreadsheet();
  var v2  = ss.getSheetByName(CURRICULUM_SHEET_NAME), adv = ss.getSheetByName(ADVANCED_TAB_NAME);
  return {
    build: APP_BUILD,
    title: String(master.getRange(1, 1).getDisplayValue()).trim(),
    schedule: readSchedule_(master),
    issues: check.list,
    rotationLabel: check.rotationLabel,
    calendar: due ? "Rotation " + due.n + " — " + due.name : "",
    savedAs: appSavedAs_(master, v2),
    live: live,
    advancedWeek: getAdvancedWeek_(),
    restore: props.getProperty("RESTORE_DAY")
      ? { day: props.getProperty("RESTORE_DAY"), at: props.getProperty("RESTORE_AT") } : null,
    standard: v2 ? appWeeks_(v2) : [],
    advanced: adv ? appWeeks_(adv) : []
  };
}

function appWeeks_(sheet) {
  return getArchivedWeeks(sheet).map(function(w) {
    var date = w.date instanceof Date
      ? Utilities.formatDate(w.date, Session.getScriptTimeZone(), "MMM d, yyyy") : String(w.date);
    return { num: w.num, row: w.row, theme: String(w.theme), date: date };
  });
}

/** Finds a week by its row AND name, so a sheet edited meanwhile can't hand
 *  back a different week than the one that was tapped. */
function appFindWeek_(sheet, body) {
  var hit = appWeeks_(sheet).filter(function(w) {
    return w.row === Number(body.row) && w.theme === String(body.theme);
  })[0];
  if (!hit) throw new Error("That week moved or was renamed in the sheet. Refresh and pick it again.");
  return hit;
}

function appWeek_(body) {
  var name  = body.source === "ADVANCED" ? ADVANCED_TAB_NAME : CURRICULUM_SHEET_NAME;
  var sheet = appSheet_(name);
  var week  = appFindWeek_(sheet, body);
  return { week: week, schedule: parseBlock_(sheet.getDataRange().getDisplayValues(), week.row, name + " / Week " + week.num) };
}

function appBlock_(values) {
  return JSON.stringify(values.map(function(row) {
    return row.map(function(v) { return String(v).replace(/\r/g, "").trim(); });
  }));
}

/** Name of the archived week holding exactly what's on the Master Schedule, or
 *  "" when the schedule has edits that loading another week would wipe out. */
function appSavedAs_(master, v2) {
  if (!v2) return "";
  var now = appBlock_(master.getRange(SHEET_DATA_START_ROW, SHEET_DAY_COLS["Monday"], CURRICULUM_DATA_ROWS, DAYS.length).getDisplayValues());
  var all = v2.getDataRange().getDisplayValues();
  var hit = appWeeks_(v2).filter(function(w) {
    return appBlock_(all.slice(w.row + 1, w.row + 1 + CURRICULUM_DATA_ROWS)
      .map(function(r) { return r.slice(3, 3 + DAYS.length); })) === now;
  }).pop();
  return hit ? hit.theme : "";
}


// ── Pushing to the screens ─────────────────────────────────────

/** One source, one day. The app pushes a whole week as six of these, so each
 *  finishes well inside the time limits and the app can show progress. */
function appPush_(body) {
  var source = body.source === "ADVANCED" ? "ADVANCED" : "STANDARD";
  var day    = appDay_(body.day);

  if (source === "ADVANCED") {
    var sheet = appSheet_(ADVANCED_TAB_NAME), week = appFindWeek_(sheet, body);
    // The controller looks the week up by number and takes the first match.
    if (appWeeks_(sheet).filter(function(w) { return w.num === week.num; })[0].row !== week.row)
      throw new Error("Two weeks on '" + ADVANCED_TAB_NAME + "' are numbered " + week.num + ". Renumber one in the sheet first.");
    PropertiesService.getScriptProperties().setProperty("ADVANCED_WEEK", JSON.stringify({ num: week.num, theme: week.theme }));
  } else if (!body.force) {
    var check = validateStandard_([day]);
    if (check.list.length) return { needsForce: true, issues: check.list };
  }

  var stats = pushDays(source, [day]);
  appTagLog_(body.who);
  var hours = Number(body.restoreHours);
  if (source === "ADVANCED" && hours > 0 && hours <= 12) appScheduleRestore_(day, hours);
  return { updated: stats.updated, skipped: stats.skipped, errors: stats.errors };
}

/** Pushes one Master Schedule cell to the slides it feeds (A and B screens). */
function appPushCell_(body) {
  var day = appDay_(body.day), t = Number(body.tower), tier = String(body.tier);
  var raw = JSON.parse(PropertiesService.getScriptProperties().getProperty("LIVE_" + day) || "null");
  if (raw && raw.source === "ADVANCED")
    throw new Error(day + " is showing an Advanced week. Sync all of " + day + " to go back to the schedule first.");

  return appLocked_(function() {
    var src   = SOURCES.STANDARD;
    var text  = cell_(getSchedule_("STANDARD")[t] || {}, tier, day);
    if (!text) throw new Error("That combo is blank on the Master Schedule.");
    var ids   = getTowerSlideIDs();
    var stats = { updated: 0, skipped: 0, errors: [] };

    [{ side: "A", foot: "RIGHT FOOT" }, { side: "B", foot: "LEFT FOOT" }].forEach(function(v) {
      var key    = "Tower " + t + v.side;
      var isCond = CONDITIONING_TOWERS.indexOf(key) !== -1;
      var slots  = [0, 1, 2].filter(function(i) {
        return (isCond && src.tower2Sides ? TOWER2_SIDE_ROWS[v.side] : TIER_ORDER[i]) === tier;
      });
      if (!slots.length) return;
      try {
        var pres = SlidesApp.openById(ids[key]), slides = pres.getSlides();
        slots.forEach(function(i) {
          var slide = slides[DAY_SLIDE_START[day] + i];
          if (!slide) throw new Error("slide " + (DAY_SLIDE_START[day] + i + 1) + " out of range");
          buildSlide(slide, prepareText_(text, key, isCond, src), isCond ? "BLUE" : tier, v.foot, day,
                     { conditioning: isCond && src.conditioningLayout });
          stats.updated++;
        });
        pres.saveAndClose();
      } catch (e) { stats.errors.push(key + ": " + e.message); }
    });

    logPush_("STANDARD", [day + " (Tower " + t + " " + tier + " only)"], stats);
    appTagLog_(body.who);
    return stats;
  });
}

/** Web app pushes run as the gym account, so put the person's name on the row. */
function appTagLog_(who) {
  try {
    var log = appSheet_(LOG_SHEET_NAME);
    log.getRange(log.getLastRow(), 7).setValue(String(who || "someone").slice(0, 80) + " (coach app)");
  } catch (e) { Logger.log("Log tag failed: " + e.message); }
}

/** The controller's auto-restore updates the slides. The gym's screens show what
 *  was last activated, so a restore started from the app activates that day too. */
function appScheduleRestore_(day, hours) {
  scheduleAutoRestore_(day, hours);
  deleteTriggersFor_("autoRestoreStandard");
  deleteTriggersFor_("appAutoRestore");
  ScriptApp.newTrigger("appAutoRestore").timeBased().after(Math.round(hours * 3600 * 1000)).create();
}

function appAutoRestore() {
  var day = PropertiesService.getScriptProperties().getProperty("RESTORE_DAY");
  deleteTriggersFor_("appAutoRestore");
  if (!day) return;
  autoRestoreStandard();
  appLocked_(function() { return appActivate_(null, [day], "auto-restore"); });
}

function appCancelRestore_() {
  deleteTriggersFor_("autoRestoreStandard");
  deleteTriggersFor_("appAutoRestore");
  var props = PropertiesService.getScriptProperties();
  props.deleteProperty("RESTORE_DAY");
  props.deleteProperty("RESTORE_AT");
  return { ok: true };
}


// ── Activating: what the tower screens show ────────────────────
//
// A sync changes the Slides files. A screen playing the app's /screen page keeps
// showing what was last ACTIVATED, a copy of the file's 18 slides taken at that
// moment and kept in Script Properties as ACTIVE_1A … ACTIVE_8B.
//
// A screen whose file this account can't open (deleted, or not shared with it)
// gets its combos straight from the schedule instead, worded the same way.

function appActive_() {
  var all = PropertiesService.getScriptProperties().getProperties(), out = {};
  Object.keys(all).forEach(function(k) {
    if (k.indexOf("ACTIVE_") === 0) out[k.slice(7)] = JSON.parse(all[k]);
  });
  return out;
}

/** Every screen, when it was activated, and whether its file changed since. */
function appScreens_() {
  var ids = getTowerSlideIDs(), active = appActive_(), cache = {};
  return Object.keys(ids).sort().map(function(key) {
    var name = key.replace("Tower ", ""), a = active[name], out = { screen: name, at: a ? a.at : null, by: a ? a.by : "" };
    try {
      var file = DriveApp.getFileById(ids[key]).getLastUpdated().getTime();
      out.waiting = !a || file > a.file;
    }
    catch (e) {
      if (!appNoFile_(e)) out.error = e.message;
      else out.waiting = !a || JSON.stringify(appFromSchedule_(name, cache)) !== JSON.stringify(a.combos);
    }
    return out;
  });
}

/** Activates the named screens (all of them if none are named). With `days`,
 *  only those days change and the rest stay as they were activated. */
function appActivate_(screens, days, who) {
  var ids = getTowerSlideIDs(), props = PropertiesService.getScriptProperties(), active = appActive_();
  var names = screens && screens.length ? screens : Object.keys(ids).sort().map(function(k) { return k.replace("Tower ", ""); });
  var done = [], errors = [], cache = {};
  names.forEach(function(name) {
    var id = ids["Tower " + name];
    if (!id) { errors.push(name + ": no such screen"); return; }
    try {
      var old = active[name], combos = [], file = 0, now;
      try {
        // Before reading, so an edit made while we read still counts as waiting.
        file = DriveApp.getFileById(id).getLastUpdated().getTime();
        now = SlidesApp.openById(id).getSlides();
      } catch (e) {
        if (!appNoFile_(e)) throw e;
        file = 0;
        now = appFromSchedule_(name, cache);
      }
      for (var i = 0; i < 18; i++) {
        var keep = days && old && !days.some(function(d) { return i >= DAY_SLIDE_START[d] && i < DAY_SLIDE_START[d] + 3; });
        combos.push(keep ? old.combos[i] : !now[i] ? "" : typeof now[i] === "string" ? now[i] : appSlideText_(now[i]));
      }
      props.setProperty("ACTIVE_" + name, JSON.stringify({
        at: new Date().toISOString(), by: String(who || "").slice(0, 80), file: days && old ? old.file : file, combos: combos }));
      done.push(name);
    } catch (e) { errors.push(name + ": " + e.message); }
  });
  return { activated: done, errors: errors };
}

/** Missing or not shared, as opposed to Google having a bad moment. */
function appNoFile_(e) {
  return /no item with the given id|not found|not allowed|permission/i.test(e.message);
}

/** A screen's 18 combos from what each day was last synced from. */
function appFromSchedule_(name, cache) {
  var key = "Tower " + name, isCond = CONDITIONING_TOWERS.indexOf(key) !== -1, out = [];
  DAYS.forEach(function(day) {
    var live = JSON.parse(PropertiesService.getScriptProperties().getProperty("LIVE_" + day) || "null");
    var source = live && live.source === "ADVANCED" ? "ADVANCED" : "STANDARD", src = SOURCES[source];
    var sched = cache[source] = cache[source] || getSchedule_(source);
    TIER_ORDER.forEach(function(tier, i) {
      var raw = cell_(sched[name.charAt(0)] || {}, isCond && src.tower2Sides ? TOWER2_SIDE_ROWS[name.slice(-1)] : tier, day);
      out[DAY_SLIDE_START[day] + i] = raw ? prepareText_(raw, key, isCond, src)
        .split("\n").filter(function(l) { return l.trim() !== ""; }).join("\n").trim() : "";
    });
  });
  return out;
}

/** The combo on a slide: its text without the day and foot badges. */
function appSlideText_(slide) {
  var badges = ["RIGHT FOOT", "LEFT FOOT", "SS"].concat(DAYS.map(function(d) { return DAY_BADGES[d]; }));
  return slide.getPageElements().filter(function(el) {
    return el.getPageElementType() === SlidesApp.PageElementType.SHAPE;
  }).map(function(el) { return el.asShape().getText().asString().trim(); })
    .filter(function(t) { return t && badges.indexOf(t) === -1; }).join("\n");
}


// ── Changing the Master Schedule ───────────────────────────────

/** Row and column of one combo, found by its labels like the controller does. */
function appFindCell_(master, t, tier, day) {
  var values = master.getDataRange().getDisplayValues(), col = -1, tower = 0;
  for (var r = 0; r < values.length; r++) {
    if (col < 0) { if (values[r].indexOf("Monday") !== -1) col = values[r].indexOf(day); continue; }
    var m = String(values[r][0]).trim().match(/^Tower\s*(\d+)/i);
    if (m) tower = Number(m[1]);
    if (tower === t && String(values[r][1]).trim().toUpperCase() === tier && col >= 0)
      return { range: master.getRange(r + 1, col + 1), text: String(values[r][col]).trim() };
  }
  throw new Error("Couldn't find Tower " + t + " " + tier + " " + day + " on the Master Schedule.");
}

function appSaveCell_(body) {
  var day  = appDay_(body.day), t = Number(body.tower), tier = String(body.tier);
  var text = String(body.text || "").replace(/\r/g, "").trim();
  // The controller skips blank cells, so a blank would leave the old combo up.
  if (!text) throw new Error("A combo can't be blank: the screen would keep showing the old one.");
  if (/^[=+]/.test(text)) throw new Error("A combo can't start with " + text.charAt(0) + ".");

  appLocked_(function() {
    var cell = appFindCell_(appSheet_(MASTER_SHEET_NAME), t, tier, day);
    if (cell.text !== String(body.was || "").trim() && cell.text !== text)
      throw new Error("Someone changed this combo since you opened it. It now says: " + cell.text);
    cell.range.setValue(text);
    SpreadsheetApp.flush();
  });

  var where = "T" + t + " " + tier + " " + day.slice(0, 3) + ": ";
  return { text: text, issues: validateStandard_([day]).list.filter(function(x) { return x.indexOf(where) === 0; }) };
}

function appLoad_(body) {
  var master = appSheet_(MASTER_SHEET_NAME), v2 = appSheet_(CURRICULUM_SHEET_NAME);
  var week   = appFindWeek_(v2, body);
  if (!body.force && !appSavedAs_(master, v2)) return { needsForce: true };
  loadWeekRow_(master, v2, week.row);
  // Older archives didn't keep the title. Without one the last rotation's title
  // would stay up and the rule check would check for the wrong focus.
  if (!String(v2.getRange(week.row, 4).getDisplayValue()).trim()) {
    master.getRange(1, 1).setValue(week.theme);
    master.getRange(2, 1).setValue("");
  }
  SpreadsheetApp.flush();
  return { ok: true };
}

/** Saves the Master Schedule as a new week on V2 Curriculum. Same layout as the
 *  menu's Archive, which can't be called from here because it asks questions in
 *  the spreadsheet. The look is copied from the last archived week. */
function appArchive_(body) {
  var master = appSheet_(MASTER_SHEET_NAME), v2 = appSheet_(CURRICULUM_SHEET_NAME);
  var title  = String(master.getRange(1, 1).getDisplayValue()).trim();
  var theme  = String(body.theme || "").trim().slice(0, 120) || title || "Untitled Week";
  if (/^[=+]/.test(theme)) throw new Error("The name can't start with " + theme.charAt(0) + ".");
  var weeks  = appWeeks_(v2);
  var used   = weeks.some(function(w) { return w.theme.toLowerCase() === theme.toLowerCase(); });
  if (used && !body.force) return { needsForce: true, theme: theme };

  var num  = weeks.reduce(function(n, w) { return Math.max(n, w.num); }, 0) + 1;
  var row  = getCurriculumInsertRow(v2);
  var date = Utilities.formatDate(new Date(), Session.getScriptTimeZone(), "MMM dd, yyyy");
  var data = master.getRange(SHEET_DATA_START_ROW, SHEET_DAY_COLS["Monday"], CURRICULUM_DATA_ROWS, DAYS.length).getValues();
  var out  = [["WEEK " + num, theme, date, title, "", "", master.getRange(2, 1).getDisplayValue(), "", ""],
              ["Tower", "Tier", "Archived"].concat(DAYS)];
  data.forEach(function(combos, i) {
    var first = i % TIERS_PER_TOWER === 0;
    out.push([first ? "Tower " + (i / TIERS_PER_TOWER + 1) : "", TIER_ORDER[i % TIERS_PER_TOWER], first ? date : ""].concat(combos));
  });

  var need = row + out.length - 1 - v2.getMaxRows();
  if (need > 0) v2.insertRowsAfter(v2.getMaxRows(), need);
  var target = v2.getRange(row, 1, out.length, 9);
  if (weeks.length) v2.getRange(weeks[weeks.length - 1].row, 1, out.length, 9)
    .copyTo(target, SpreadsheetApp.CopyPasteType.PASTE_FORMAT, false);
  target.setValues(out);
  SpreadsheetApp.flush();
  return { ok: true, num: num, theme: theme };
}
