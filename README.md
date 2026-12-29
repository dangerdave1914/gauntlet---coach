# Gauntlet Coach

Coach-facing day view for Gauntlet Fitness. Reads the curriculum and programming
sheets and renders the current day on a phone.

Two pieces:
- **Code.gs** — an Apps Script web app that fronts both sheets. It runs as you,
  so it already has access. No service-account key, no Google Cloud project.
- **server.js** — a Node app on DigitalOcean that calls the bridge, parses the
  sheets, and serves the UI.

## 1. Deploy the bridge

Setup steps are in the header comment of `Code.gs`. The curriculum sheet is
now **Master Control v2** (`1Bp7EJ…`). Short version:
script.google.com → new project → paste `Code.gs` → Script Properties →
`SHARED_SECRET` = a long random string → Deploy as Web app, **Execute as: Me**,
**Who has access: Anyone** → copy the `/exec` URL.

Sanity check: open that URL in a browser. It should say `gauntlet bridge ok`.
If it shows a Google sign-in page, access isn't set to Anyone.

**After any edit to Code.gs you must redeploy as a new version.** Deploy →
Manage deployments → pencil → Version: New version → Deploy. Editing alone does
not update the live URL. This is the most common way this setup breaks.

## 2. Deploy the app

Push this folder to GitHub, then DigitalOcean → Apps → Create App → pick the
repo. It detects Node and runs `npm start`. Basic plan. No database needed.

App-Level Environment Variables:

| Key | Value |
|---|---|
| `APPS_SCRIPT_URL` | the `/exec` URL from step 1 |
| `APPS_SCRIPT_SECRET` | must match `SHARED_SECRET` — mark **Encrypt** |
| `CONFIRMERS` | who can confirm a week's programming rollout |
| `ANNOUNCERS` | who can post announcements — defaults to `CONFIRMERS` if unset |
| `SCHEDULERS` | who can add class slots and assign coaches — defaults to `CONFIRMERS` |
| `CONTROL_SCRIPT_URL` | the Master Control script's `/exec` URL, for curriculum control (below) |
| `CONTROL_SCRIPT_SECRET` | must match that script's `APP_SECRET` — mark **Encrypt** |
| `MT_API_KEY` | Mariana Tek Admin API key, for the Members pane — mark **Encrypt** |
| `MT_SUBDOMAIN` | optional, defaults to `gauntletfitness` |
| `MT_LOCATION` | optional, defaults to `48717` |
| `MT_SHIFT_TYPES` | optional, pin time clock categories to shift type ids: `coaching:12,private:13,admin:14` |
| `MT_EMPLOYEE_IDS` | optional, pin staff to Mariana Tek employees: `email:employeeId,...` |

Script Properties on the Apps Script side also need `NOTIFY_TO` — comma-separated
emails that get alerted when a coach files a note or swap request.

## Troubleshooting

| Symptom | Cause |
|---|---|
| `Bridge returned non-JSON` | Deployment isn't "Anyone", or Code.gs was edited without redeploying |
| `Bridge: unauthorized` | `APPS_SCRIPT_SECRET` doesn't match `SHARED_SECRET` |
| `Bridge: no tab named X` | Tab was renamed in the sheet |
| Combos pane empty | Master Schedule tab name no longer matches `/master schedule/i` |
| Workout pane empty | No month tab starting with the current month name |

## Auth

There is none yet. Anyone with the URL can read, and the confirm list is
enforced server-side by typed email — honest but weak. Before this goes to the
whole staff, put Cloudflare Access with Google login in front: point the
domain's DNS at Cloudflare (proxied), origin = the App Platform URL, then swap
the typed email for the `Cf-Access-Authenticated-User-Email` header.

## Curriculum control (Combos → Edit & deploy)

App admins (`ADMINS`), signed in with Google, can run the Master Control
spreadsheet's Screen Controller from the app:

- **Schedule**: the Master Schedule, every tier. Tap a combo to edit it, then
  save, or save and sync just that combo's slides. Sync a day or the week.
  Tower 2 is two workouts instead, **2A** and **2B**: free text, edited, synced and
  activated one side at a time. They live in Tower 2's WHITE and BLUE rows. Its
  BLACK row isn't shown on a screen or in the app.
- **Rotations**: the weeks saved on V2 Curriculum. Load one into the Master
  Schedule. The app warns first if the schedule has edits that aren't saved.
- **Advanced**: sync an Advanced Curriculum week, with the regular schedule
  coming back by itself after a few hours if you want.

`control/AppBridge.gs` is the app's way in. It lives in the spreadsheet's own
Apps Script project beside the Screen Controller and calls its functions, so
the rules, layout, mirroring and Screen Log are the same either way. Setup is
in its header. Deploy it **signed in as the gym's Google account**: pushes run
as whoever deploys it, and that account can edit every tower file.

### Activating screens

Syncing changes the Google Slides files. **Activating** is what changes a tower
screen: one from the **Screens** tab, both of a tower's after an edit, or all of
them. A running Google slideshow can't be refreshed from outside, so each tower
tablet plays its own page instead, `/screen.html?s=1A` to `?s=8B`. It shows the
day's combos in the same layout as last activated, checks every 10 seconds, and
keeps showing what it has if the wifi drops. The first tap goes
full screen. It stays on one level until someone taps White, Blue or Black, or
anywhere else for the next level. The day changes by itself at midnight; tapping
the day letter looks ahead, then it returns to today after 5 minutes. `&secs=15` turns through them by itself and
`&tier=BLUE` holds one level. The pages need no sign-in and show only combos.

If the script's account can't open a tower's Slides file, that screen is
activated straight from the schedule instead, so the file isn't needed.

An Advanced week with a restore time also activates the regular day on every
screen when it comes back. After changing `AppBridge.gs`, paste it into the
script and deploy a **new version**, or the app keeps talking to the old one.

`control/AppBridge.gs` and `Code.gs` belong to two different Apps Script
projects. Don't paste one into the other: each has its own `doPost`.

## How scheduling works

`Schedule` is the standing weekly grid — one row per class slot
(Day / Time / Class / Coach). It repeats every week.

`Shift Changes` is a log of dated exceptions. A cover or trade writes a row
here; it never edits the standing grid. So covering one Saturday doesn't
silently become permanent, and the grid stays the thing a scheduler owns.

`Events` holds dated one-offs, with a Kind column:
- **Event** — off-site or special, can have several coaches (Red Bull Slay:
  April coaching, Paul and Mason assisting)
- **Meeting** — admin meeting, staff only
- **Closed** — cancels a standing slot for that date. A time cancels that one
  class; a blank time cancels the whole day.

A slot's coach for a given date = the standing assignment, overridden by any
accepted change matching that date, time and class, and struck through if a
closure covers it.

The Class column is a label, not a requirement. Your paper schedule is mostly
just a time and a name, so leave it blank unless a slot needs distinguishing
(Fire, Kickboxing).

Coaches are matched to shifts by display name, so the Staff tab refuses two
people with the same name — there are two Kendalls, and crossing them would
put one coach's shifts on the other's phone.

Swaps are peer-to-peer — no approval step. Both the request and the acceptance
email `NOTIFY_TO`, so whoever runs the floor still finds out.

## Members pane (Mariana Tek)

`mariana.js` reads the day's class sessions and their reservations from the
Mariana Tek Admin API. Read-only: it never books, cancels or checks anyone in.
Each class shows who's booked: blue = checked in, outlined NEW = first visit,
dashed = waitlist, struck through = no-show. It follows the day picker, and
results are cached for 2 minutes (↻ forces a refresh).

Only emails on the Staff tab get rosters, and only first name + last initial
leave the server. That's still typed-email identity, so put Cloudflare Access in
front before relying on it.

### Tap a name

Tapping a name on a class list shows that member's Mariana Tek photo, with
**Profile** and, for people booked today, **Check in**.

### Assign photo

Members → **Assign photo** finds a member by name or email and opens their card
on the camera button; the picture goes on their Mariana Tek profile. The member
list is re-read every 6 hours, and any search also checks Mariana Tek for
accounts made since (at most every 15 seconds), so a new sign-up can be found
right away.

### Milestones

The top of the Members pane lists everyone booked in the next 14 days who is
about to hit 25, 50, 100, 200, 300, 400 or 500 classes. When a member is
booked far enough ahead, it names the exact class where they cross the line,
so there's lead time to prep the celebration. Anyone within 5 classes who
isn't booked that far out still shows, marked "to go".

A class count = Mariana Tek's own `completed_class_count` for the member. Two consequences:
history from before Gauntlet moved onto Mariana Tek isn't counted, and anyone
who isn't checked in at the desk doesn't get credit. Roster chips also show
each member's count and their roadmap tier (WHITE under 15, BLUE 15–49, BLACK
50+), and turn gold within 3 of a milestone.

Tune with `MILESTONES`, `MILESTONE_WINDOW_DAYS` and `MILESTONE_LEAD`. The list
rebuilds in the background every 30 minutes.

### Check-in

On today's rosters, tap a booked name → confirm → Mariana Tek marks them
checked in (and they move one class toward their milestone). This is the
app's only write to Mariana Tek. It needs the API key to have check-in
permission; a read-only key gets a plain "doesn't have check-in permission"
message. Only reservations already shown on a loaded roster can be checked in.

### Private lessons

Privates are Mariana Tek **Appointments** (their own schedule, not classes),
under services whose name matches `MT_PRIVATE_MATCH` (default "private" —
Gauntlet's "PRIVATE LESSONS"; "Personal Training" is left out unless the
pattern includes it, e.g. `private|personal`).

Members → Privates shows what's coming up, each client's last and next lesson,
coach, and lessons left in their private pack (from `credit_transactions`),
flagged **Renew** at `PRIVATE_LOW` (2) or fewer. Coaches see their own;
schedulers see all.

**Lesson ledger:** Mariana Tek doesn't deduct a credit when a private is booked
or completed (and hybrid memberships like 8 classes + 4 privates never touch
appointments), so the app keeps its own count. **Lessons** on a client opens a
form: lessons (+4 for a new pack or renewal, -1 to correct) and a start date.
Each save is a row on the **Private Ledger** tab in Master Control (Member ID,
Client, Lessons, Since, Set By, Set At, Note) — edit it by hand if needed.
Left = all lessons given − privates completed (past, not cancelled) since the
first grant; "to book" also subtracts upcoming bookings. Clients without ledger
rows fall back to their Mariana Tek pack balance. Appointments are read
`PRIVATE_LOOKBACK_DAYS` (180) back. Schedulers can set anyone's lessons; a
coach can set their own clients'.

**+ Book a private:** pick a client, date, time and (schedulers) coach; the app
creates the appointment booking in Mariana Tek. Coaches can only book
themselves, matched by name between the Staff tab and Mariana Tek. Booking
fields are sent in the same format as the gym's existing bookings, and
Mariana Tek's own error is shown if it refuses. Clients out of lessons can't be
picked; with `MT_PACK_URL` set they get a "Send pack link" button.

### Schedule from Mariana Tek

With `MT_API_KEY` set, the **Schedule** (day and week) shows Mariana Tek's
class schedule, not the sheet grid: instructor swaps made at the desk, pop-up
classes (Spicy Sunday, events added as classes), cancellations and class end
times all come through. The server re-reads two weeks of it every
`SCHEDULE_REFRESH_MIN` (10) minutes; the app refreshes every 5 minutes while
open and whenever it's brought back up, and ↻ pulls right now.

The sheet still adds what Mariana Tek doesn't know: cover requests, trades
agreed in the app (flagged **"not in Mariana Tek yet"** until the desk makes
the swap there, since payroll and the member app follow Mariana Tek), closures
and meetings. Classes that aren't on the standing grid get a **Pop-up** tag.
The sheet grid is only a fallback now, shown (and labelled) if Mariana Tek
can't be reached; Assign/Edit/Delete and + Add class slot are hidden while
the schedule comes from Mariana Tek.

### Catching up on past days

Tap the date on the Schedule to jump to any day. On your own class and private
cards, **Clock in** opens the panel: date, class and your name set; **type of
work** (Coaching / Private Lesson / Admin, defaulting to the class's); in/out
times starting 30 before / 15 after; an optional note. Today, before a class
ends, the panel also offers a live clock-in.

Each past day has a **Your time** card up top: what's already on your
timesheet that day, and **+ Log other time** for work that wasn't a class
(admin, an extra private). Other time needs a note saying what it was and runs
at most `LOG_MAX_FREE_MINUTES` (720).

A banner counts your classes and privates from the last 2 weeks with nothing
logged; **Review** lists them by day to work through. Logging reaches back
`LOG_MAX_DAYS_BACK` (31) days; older time goes through Kendall.

**If Mariana Tek answers with an error (500):** its API doesn't publish the
format for time clock writes, so the app tries the standard JSON:API shapes
in turn, checks the timesheet before every retry so nothing is saved twice,
and remembers the shape that works. `/api/clock/probe?email=<you>` shows the
fields Mariana Tek says it accepts, which shape worked, and its recent refusals.

### Confirming a class or private (log hours)

On your own classes and privates (any day up to today), **Log hours** opens a
form with the date and class already set, In at 30 minutes before and Out at
15 after (`CLASS_PRE_MINUTES` / `CLASS_POST_MINUTES`, `PRIVATE_PRE_MINUTES` /
`PRIVATE_POST_MINUTES`). Nudge the times and confirm: the shift goes into
Mariana Tek's Time Clock with those times, the right shift type, and a note
"… · logged in app" so admins can tell it apart from a live punch.

Guard rails, all enforced on the server:
- only your own classes/privates, as Mariana Tek has them that day
- not before the class has started; Out can't be later than now
- at most `LOG_MAX_EARLY_MINUTES` (90) before and `LOG_MAX_LATE_MINUTES` (90) after
- refused if it overlaps time already on your sheet (including a live clock-in), so nothing is paid twice
- if Mariana Tek saves the shift but drops the times, the app removes it and says so

Adding a shift with set times needs the key's **manage shifts** permission.
`MT_SHIFT_TIME_FIELDS=start_field,end_field` overrides the time field names if
Mariana Tek's differ from what the app reads off an existing shift.

### Time clock

Today's **Schedule** opens with a Time Clock card. Coaches clock in and out of
Mariana Tek's own Time Clock (the same one as the Biz app and Admin → Time
Clock), so the **Employee Payroll** report sees these shifts like any others.

Every punch is tagged with one of three Mariana Tek **shift types**, which is
how payroll tells the pay rates apart:

| App category | Matches a shift type named… |
|---|---|
| Coaching | coach / instructor / class (but not "private") |
| Private Lesson | private / personal |
| Admin | admin / office / front desk |

If any are missing, the card says so. Add them in Mariana Tek Admin → Time
Clock → Edit Shift Types, or pin them with `MT_SHIFT_TYPES=coaching:12,private:13,admin:14`.

- **Your classes today** (standing grid + covers, from the Schedule) and **your
  privates today** (from Appointments) are listed with a one-tap **Clock in**.
  Your own class cards also get a Clock in button. The note on the shift is
  the class or client, e.g. "5:30 PM The Gauntlet 45", so Kendall can see what
  each stretch was for.
- **Clock in · Admin** for admin time, **Other…** for anything off the list.
- Clocking in while already on the clock closes the open shift first, so each
  stretch carries exactly one pay category.
- The card shows this week's hours by category, so a coach can check them
  before payroll runs.
- Mariana Tek stamps the time when the request lands. A missed or wrong punch
  is fixed by an admin in Time Clock → Add Shift / edit.

A coach only ever clocks **themselves**: the Mariana Tek employee is looked up
on the server from their Staff tab name (via the private-lesson coaches, then
`/employees`). If a name doesn't match, set `MT_EMPLOYEE_IDS=email:employeeId,...`.
Identity is still the typed email, so the same Cloudflare Access caveat applies.

The API key needs the **manage shifts** permission (to punch on a coach's
behalf). Without it, the card shows Mariana Tek's refusal and the Biz app is the
fallback. `/api/clock/probe?email=<your email>` lists the shift type names, whether
you were matched to an employee, and the shift record's field **names**.

First run: after setting `MT_API_KEY`, open
`/api/members/probe?email=<a scheduler's email>`. It returns field **names**
only (no member data), which shows whether the date and class_session filters
took and what Mariana Tek actually calls each field.

## Outreach (Members → Outreach)

The retention agent's weekly lists show up here: members who are **new** (first class in the last 7 days) and members who **dropped off** (no class in 15+ days). Staff can call or text each person, log how it went, and review email drafts. Every draft needs a staff member to edit it if they want, then tap **Approve & send**. The email goes out from Gauntlet's account, signed with that person's name. The agent itself runs in Gauntlet's Google account (agent-engine → `engine/agents/retention`), and this app only talks to it.

This is the first part of the app that uses a **real sign-in**. It shows phone numbers and sends email as Gauntlet, so typing an email isn't enough. Staff tap "Sign in with Google," the server checks the token with Google, and then it sets a signed cookie that lasts 30 days. Only emails on `RETENTION_STAFF` get in.

Setup:

1. **Google sign-in client.** In console.cloud.google.com, create a project (or use an existing one), then go to APIs & Services → Credentials → Create credentials → OAuth client ID → **Web application**. Under Authorized JavaScript origins, add `https://gauntletstaff-app-5lwt7.ondigitalocean.app` and any custom domain. Copy the client ID. This needs no service-account key, so the org policy that blocks keys doesn't apply.
2. Add these App-Level Environment Variables:

| Key | Value |
|---|---|
| `GOOGLE_CLIENT_ID` | the client ID from step 1 |
| `SESSION_SECRET` | a long random string. Mark it **Encrypt**. Changing it signs everyone out |
| `RETENTION_URL` | the retention script's web app `/exec` URL |
| `RETENTION_SECRET` | that script's `BRIDGE_SECRET`. Mark it **Encrypt** |
| `RETENTION_STAFF` | the Google emails allowed in: Paul, the desk, coaches |

To add or remove someone, edit `RETENTION_STAFF` and redeploy.

(It is mounted from `texts.js`.)

## Texts (Quo)

Member texts to the gym's Quo number land on the **Texts** tab with a draft
reply from the agent. **Nothing is sent until someone taps Approve & send.**
Redraft takes a one-off instruction ("tell her the 6pm is cancelled").
Agent directives are standing rules used on every draft (holiday hours,
promos not to mention yet). Every text is a row on the **Texts** tab in
Master Control, and each new one emails `NOTIFY_TO`.

STOP (and unsubscribe, cancel, quit…) marks the member opted out; the server
refuses to text them until they reply START.

Setup:
1. Quo → Settings → API → create a key → `QUO_API_KEY` (Encrypt).
2. `QUO_FROM` = the number to send from, as `+1XXXXXXXXXX` (the temporary
   number while the port runs; switch it to the gym number once ported).
3. Quo → Settings → Webhooks → new webhook, event **message.received**,
   URL `https://<app>/api/quo/webhook`. Copy its signing secret →
   `QUO_WEBHOOK_SECRET` (Encrypt). Without it every webhook is refused.
4. `ANTHROPIC_API_KEY` (Encrypt) for drafts. Without it texts still queue,
   just with no draft. `AGENT_MODEL` overrides the model.
5. `TEXTERS` = who sees and answers texts (defaults to `ANNOUNCERS`).

The top of the Texts tab shows ✓/✗ for Quo, webhook and agent, so a missing
variable is visible at a glance. Texting real members needs Quo's US carrier
registration done first.

## Known gaps

- Coaches identify themselves by typed email at intake. Nothing stops someone
  typing another coach's address, which matters more now that swap
  notifications name people. Cloudflare Access fixes this properly.
- Swap notifications go to `NOTIFY_TO`, not to the individual coach being
  asked — per-person email needs the Staff tab wired into the notify step.
- No notification when a week goes unconfirmed; confirm in person for now.
- Anyone with the URL can read and file a note. Posting and confirming are
  gated by typed email, which is honest but weak until Cloudflare Access is on.
- Confirming overwrites the Status row, replacing Draft/Coached with
  "Confirmed by …". Say the word and I'll move it to its own row.
