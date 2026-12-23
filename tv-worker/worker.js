// The Gauntlet — lobby TV Worker.
//   /tv          the lobby screen: posters, announcements, EMOM + quotes, and the
//                day's workout full screen during class windows.
//   /tv-data     what the TV reads every 10 seconds (JSON).
//   /canva-embed turns a short canva.link into an embeddable address.
//   /img/<name>  the poster images, built into this file (see POSTER IMAGES at the bottom).
//   Anything else redirects to /tv. (The old bingo card is gone.)
//
// Which workout shows:
//   1. The column whose dark Section header carries today's date, e.g. "Monday 10/19",
//      in any programming tab. A special tab (HALLOWEEN WEEK) beats a month tab.
//      The Worker reads the tabs itself to find it, so this never depends on the
//      bridge knowing an extra action, and a leftover "Ready" can't override it.
//   2. If nothing is dated that day: weekends read the Weekend tab; weekdays use
//      the month tab and the first week with a day still marked Ready.
//
// Testing without waiting:
//   /tv-data?date=2026-10-26          -> what the TV would get on that date
//   /tv?workout=1&date=2026-10-26     -> TV shows that date's workout right now
//   /tv-data?day=Saturday             -> what the TV gets on this week's Saturday
//   /tv?workout=1&day=Saturday        -> TV shows this week's Saturday right now
//   /tv?date=2026-11-25               -> rotation as it will look that day (posters that
//                                        and announcements that have expired by then drop out)
// A yellow "TEST MODE" tag shows on the TV while any test switch is in the URL.
//
// On demand: the Gauntlet Coach app's On demand button puts any workout on the
// screen right now. Live /tv-data includes it as "ondemand"; the screen shows it
// over everything until Back to schedule (or its timer) clears it. Set COACH_URL
// on this Worker if the coach app moves. Test URLs above ignore it.
// Put the TV back on plain /tv when you're done.

/* Bump when the screen's own code changes: open screens see a new version in
   /tv-data and reload themselves between classes (never during one). */
const TV_VERSION = "2026-12-22-ondemand-2";

const TV = `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>The Gauntlet — Lobby</title>
<link rel="preconnect" href="https://fonts.googleapis.com">
<link rel="preconnect" href="https://fonts.gstatic.com" crossorigin>
<link href="https://fonts.googleapis.com/css2?family=Archivo+Black&family=Cormorant+Garamond:ital,wght@0,400;0,500;0,600;1,400;1,500&family=Montserrat:wght@500;600;700;800&display=swap" rel="stylesheet">
<style>
  :root{
    --navy:#1E1A6B;
    --rule:rgba(255,255,255,.92);
    --dim:rgba(255,255,255,.55);
    --gold:#E9C46A;
    --ember:#E2622A;
    --amber:#F2A33C;
    --rust:#8E3312;
    --bark:#2A1608;
    --display:'Archivo Black','Arial Black',Impact,sans-serif;
    --serif:'Cormorant Garamond',Georgia,'Times New Roman',serif;
    --body:'Montserrat','Helvetica Neue',Arial,sans-serif;
  }
  *{box-sizing:border-box;margin:0;padding:0}
  html,body{height:100%;overflow:hidden}
  body{
    background:#000;
    color:#fff;font-family:var(--body);font-weight:800;
    display:flex;flex-direction:column;padding:0;
  }

  .stage{flex:1 1 auto;position:relative;min-height:0}
  .slide{
    position:absolute;inset:0;display:flex;flex-direction:column;justify-content:center;
    opacity:0;transform:translateY(1.6vh);
    transition:opacity .6s ease,transform .6s ease;pointer-events:none;
  }
  .slide.on{opacity:1;transform:none}

  /* ---------- poster slides ----------
     Each image fills the screen as large as it can without cropping;
     any spare space is black, which matches the posters' own backgrounds. */
  .slide.poster{background:#000;align-items:center;justify-content:center}
  .poster img{display:block;width:100%;height:100%;object-fit:contain}

  /* ---------- fall slides ---------- */
  .slide.fall{padding:4vh 6vw;overflow:hidden}
  /* four autumn backdrops, cycled through the rotation */
  .fall.ember  {background:radial-gradient(130% 100% at 50% 118%, #E2622A 0%, #A8401A 34%, #5A1E08 66%, #2A1608 100%)}
  .fall.harvest{background:radial-gradient(120% 100% at 18% 112%, #D9A441 0%, #B4652A 36%, #5C2A12 70%, #24120A 100%)}
  .fall.cider  {background:radial-gradient(120% 100% at 82% 112%, #C24A2C 0%, #7E2621 38%, #3E1117 72%, #1C0A0C 100%)}
  .fall.grove  {background:radial-gradient(120% 100% at 50% 116%, #9A7A2E 0%, #5E5122 34%, #2F3417 68%, #151A0D 100%)}
  .fall .leaves{position:absolute;inset:0;pointer-events:none;overflow:hidden}
  .fall .lf{
    position:absolute;top:-12vh;opacity:.5;
    animation:fall linear infinite;
  }
  @keyframes fall{
    0%{transform:translateY(-12vh) rotate(0deg)}
    100%{transform:translateY(118vh) rotate(420deg)}
  }
  .fall .inner{position:relative;z-index:2;text-align:center}

  .fall .season{
    display:inline-block;border:3px solid rgba(255,225,190,.8);color:#FFE7CF;
    font-family:var(--body);font-weight:800;font-size:1.5vh;letter-spacing:.34em;
    text-transform:uppercase;padding:1vh 2vw;margin-bottom:2.4vh;
  }
  .fall h2{
    font-family:var(--display);text-transform:uppercase;line-height:.9;color:#FFF4E8;
    font-size:14vh;letter-spacing:-.02em;text-shadow:0 1vh 6vh rgba(0,0,0,.45);
  }
  .fall .tag{
    margin-top:2vh;font-family:var(--serif);font-style:italic;font-weight:500;
    font-size:4.4vh;color:#FFD9B4;
  }

  /* Isodynamic: how a round runs */
  .fall .round{display:flex;justify-content:center;gap:3vw;margin-top:3vh}
  .fall .half{flex:0 1 34vw;border:4px solid rgba(255,220,185,.85);padding:2.6vh 2vw 3vh;
    background:rgba(42,22,8,.38)}
  .fall .half .when{font-family:var(--body);font-weight:800;font-size:1.6vh;letter-spacing:.3em;
    text-transform:uppercase;color:#FFC98F}
  .fall .half b{display:block;font-family:var(--display);font-size:7.4vh;line-height:1;
    text-transform:uppercase;color:#FFF4E8;margin:1vh 0 1.2vh}
  .fall .half p{font-family:var(--body);font-weight:600;font-size:2.3vh;line-height:1.35;color:#FFE3C7}
  .fall .fig{height:22vh;margin:1.4vh auto 1.4vh}
  .fall .fig svg{height:100%;width:auto;overflow:visible}
  .fall .fig .body{fill:none;stroke:#FFF4E8;stroke-width:6;stroke-linecap:round;stroke-linejoin:round}
  .fall .fig .head{fill:#FFF4E8}
  .fall .iso .fig svg{animation:holdglow 2.4s ease-in-out infinite}
  @keyframes holdglow{0%,100%{filter:drop-shadow(0 0 0 rgba(255,201,143,0))}
                      50%{filter:drop-shadow(0 0 1.6vh rgba(255,201,143,.9))}}
  .fall .lock{fill:none;stroke:#FFC98F;stroke-width:4;stroke-linecap:round}
  .fall .dyn .up,.fall .dyn .down{animation:rep 1.8s ease-in-out infinite}
  .fall .dyn .down{animation-delay:-.9s}
  @keyframes rep{0%,38%{opacity:1}50%,88%{opacity:0}100%{opacity:1}}
  .fall .bar{position:relative;width:72vw;height:5.4vh;margin:3.4vh auto 0;border:3px solid rgba(255,220,185,.85);
    display:flex;overflow:hidden}
  .fall .bar em{flex:1;display:flex;align-items:center;justify-content:center;position:relative;z-index:2;
    font-style:normal;font-family:var(--body);font-weight:800;font-size:1.8vh;letter-spacing:.3em;text-transform:uppercase;color:#FFF4E8}
  .fall .bar em + em{border-left:3px solid rgba(255,220,185,.85)}
  .fall .bar i{position:absolute;left:0;top:0;bottom:0;width:0;
    background:linear-gradient(90deg,#D9A441 0%,#D9A441 50%,#E2622A 50%,#E2622A 100%);
    background-size:72vw 100%;animation:round 9s linear infinite}
  @keyframes round{0%{width:0}92%{width:100%}100%{width:100%}}

  /* quotes */
  .fall .quote blockquote{font-family:var(--display);text-transform:uppercase;color:#FFF4E8;
    font-size:7.6vh;line-height:1.04;letter-spacing:-.01em;max-width:78vw;margin:0 auto;
    text-shadow:0 1vh 5vh rgba(0,0,0,.45)}
  .fall .quote .by{margin-top:3vh;font-family:var(--serif);font-style:italic;font-weight:500;font-size:3.6vh;color:#FFD9B4}
  .fall .halfway{
    margin-top:3vh;display:inline-block;background:#FFF4E8;color:#5A1E08;
    font-family:var(--display);font-size:2.8vh;text-transform:uppercase;
    letter-spacing:.04em;padding:1.4vh 2.6vw;
  }

  /* ---------- December announcement slides ----------
     Built in, no image needed. Text comes from ANNOUNCEMENTS in the script. */
  .slide.ann{padding:5vh 7vw;overflow:hidden;text-align:center;align-items:center}
  .ann.midnight{background:radial-gradient(120% 100% at 50% 115%, #3A3496 0%, #1E1A6B 42%, #0D0B33 78%, #050414 100%)}
  .ann.pine    {background:radial-gradient(120% 100% at 20% 115%, #2F7A52 0%, #1A4A33 40%, #0C2419 76%, #050F0A 100%)}
  .ann.berry   {background:radial-gradient(120% 100% at 80% 115%, #C0392B 0%, #7E1F1A 40%, #3B0D0C 76%, #150404 100%)}
  .ann.ember   {background:radial-gradient(130% 100% at 50% 118%, #E2622A 0%, #A8401A 34%, #5A1E08 66%, #2A1608 100%)}
  .ann.gold    {background:radial-gradient(120% 100% at 50% 115%, #B8892E 0%, #6E4E16 40%, #2E200A 76%, #100B03 100%)}
  .ann .snow{position:absolute;inset:0;pointer-events:none;overflow:hidden}
  .ann .flake{position:absolute;top:-6vh;border-radius:50%;background:#fff;opacity:.35;animation:fall linear infinite}
  .ann .inner{position:relative;z-index:2;max-width:86vw}
  .ann .kicker{
    display:inline-block;border:3px solid rgba(255,255,255,.85);color:#fff;
    font-family:var(--body);font-weight:800;font-size:2vh;letter-spacing:.32em;
    text-transform:uppercase;padding:1.1vh 2.2vw;margin-bottom:2.6vh;
  }
  .ann h2{
    font-family:var(--display);text-transform:uppercase;line-height:.92;color:#fff;
    font-size:13vh;letter-spacing:-.02em;text-shadow:0 1vh 6vh rgba(0,0,0,.5);
  }
  .ann .when{
    margin-top:2.6vh;display:inline-block;background:var(--gold);color:#140F3D;
    font-family:var(--display);font-size:4.6vh;text-transform:uppercase;
    letter-spacing:.02em;padding:1.3vh 2.6vw;
  }
  .ann .msg{
    margin:3vh auto 0;max-width:72vw;font-family:var(--body);font-weight:600;
    font-size:3.4vh;line-height:1.4;color:rgba(255,255,255,.92);
  }
  .ann .foot{
    margin-top:3.4vh;font-family:var(--serif);font-style:italic;font-weight:600;
    font-size:4.2vh;color:#FFE7B0;
  }

  /* ---------- EMOM: December training block ---------- */
  .ann .tagline{margin-top:2.4vh;font-family:var(--serif);font-style:italic;font-weight:500;
    font-size:5vh;color:#FFE7B0}
  .ann h2.big{font-size:24vh;letter-spacing:.02em}
  .ann .steps{display:flex;justify-content:center;gap:2.4vw;margin-top:3.4vh}
  .ann .step{flex:0 1 24vw;border:4px solid rgba(255,255,255,.85);padding:2.6vh 1.6vw 3vh;
    background:rgba(5,4,20,.35)}
  .ann .step .n{font-family:var(--display);font-size:8vh;line-height:1;color:var(--gold)}
  .ann .step b{display:block;font-family:var(--display);font-size:4.4vh;line-height:1.05;
    text-transform:uppercase;color:#fff;margin:1.2vh 0 1vh}
  .ann .step p{font-family:var(--body);font-weight:600;font-size:2.3vh;line-height:1.35;color:rgba(255,255,255,.88)}
  .ann .minute{position:relative;width:76vw;height:5.6vh;margin:3.6vh auto 0;border:3px solid rgba(255,255,255,.85);
    display:flex;overflow:hidden}
  .ann .minute em{display:flex;align-items:center;justify-content:center;position:relative;z-index:2;
    font-style:normal;font-family:var(--body);font-weight:800;font-size:1.9vh;letter-spacing:.3em;
    text-transform:uppercase;color:#fff}
  .ann .minute em.w{flex:0 0 60%}
  .ann .minute em.r{flex:0 0 40%;border-left:3px solid rgba(255,255,255,.85)}
  .ann .minute i{position:absolute;left:0;top:0;bottom:0;width:0;
    background:linear-gradient(90deg,#E2622A 0%,#E2622A 60%,#2F7A52 60%,#2F7A52 100%);
    background-size:76vw 100%;animation:minute 10s linear infinite}
  @keyframes minute{0%{width:0}94%{width:100%}100%{width:100%}}

  /* ---------- canva announcements ----------
     The frame is sized in JS to the design's exact shape (CANVA.ratio) and
     made as big as the screen allows, so the whole page shows edge to edge
     with nothing cropped. If the shape differs from the TV, the spare
     space is plain black. */
  .slide.canva{align-items:center;justify-content:center}
  .canva .cbox{
    position:relative;overflow:hidden;background:#000;
  }
  .canva .cbox iframe{
    position:absolute;left:0;width:100%;top:-10vh;height:calc(100% + 20vh);border:0;display:block;
    pointer-events:none;   /* same crop as the workout: Canva's controls sit off-frame */
  }

  .fshint{
    position:fixed;left:50%;bottom:2.6vh;transform:translateX(-50%);
    background:#fff;color:var(--navy);font-family:var(--body);font-weight:800;
    font-size:1.6vh;letter-spacing:.14em;text-transform:uppercase;padding:1.3vh 2.4vw;
    z-index:99;transition:opacity .4s ease;
  }
  .fshint.gone{opacity:0;pointer-events:none}

  /* shown only when a test switch is in the URL, so a test never gets left on */
  .testtag{
    position:fixed;top:1.4vh;left:50%;transform:translateX(-50%);z-index:60;
    background:#FFD23F;color:#1E1A6B;font-family:var(--body);font-weight:800;
    font-size:1.5vh;letter-spacing:.16em;text-transform:uppercase;padding:.8vh 1.6vw;
    display:none;
  }
  .testtag.on{display:block}

  /* ---------- workout overlay ----------
     Canva's viewer pins its page bar and full-screen button to the bottom of
     its frame. The frame is made taller than the screen by --crop at top and
     bottom: Canva centres the 16:9 workout in it, so the workout still fills
     the screen exactly, and the controls land below the bottom edge, out of
     sight. pointer-events:none stops a stray remote or mouse waking them up.
     If any control ever peeks back in, raise --crop a little. */
  #wk{position:fixed;inset:0;z-index:50;background:#000;display:none;overflow:hidden;--crop:10vh}
  #wk.on{display:block}
  #wk iframe{position:absolute;left:0;width:100%;top:calc(-1 * var(--crop));
    height:calc(100% + 2 * var(--crop));border:0;display:block;pointer-events:none}

  @media (prefers-reduced-motion:reduce){
    .slide{transition:none}
    .fall .lf{animation:none}
  }
</style>
</head>
<body>

<div class="stage" id="stage"></div>
<div id="wk"><iframe id="wkf" title="Workout" allow="fullscreen"></iframe></div>
<div class="testtag" id="testtag"></div>
<div class="fshint" id="fshint">Press select on the remote to go full screen</div>

<script>
/* ==================================================================
   WORKOUT OVERLAY — shows the day's Canva workout during class windows
   ================================================================== */
(function(){
  "use strict";
  var PRE  = 10;   /* minutes before class the workout comes up */
  var POST = 5;    /* minutes after class it stays up */
  var params = new URLSearchParams(location.search);
  var FORCE = params.get("workout") === "1";
  var MY_VERSION = "${TV_VERSION}";
  var TEST_DAY = params.get("day") || "";
  var TEST_DATE = params.get("date") || "";

  if (FORCE || TEST_DAY || TEST_DATE){
    var tag = document.getElementById("testtag");
    tag.textContent = "Test mode" +
      (TEST_DATE ? " \\u00b7 " + TEST_DATE : "") +
      (TEST_DAY ? " \\u00b7 " + TEST_DAY : "") +
      (FORCE ? " \\u00b7 workout forced on" : "");
    tag.classList.add("on");
  }

  var box = document.getElementById("wk");
  var frame = document.getElementById("wkf");
  var data = null, loaded = "";
  var inflight = false, fails = 0, lastOk = 0, bootAt = Date.now();

  /* Tell the Worker what the screen did, so delays show up in its log. */
  function report(evt, extra){
    if (FORCE || TEST_DAY || TEST_DATE) return;
    try{
      var b = { evt: evt, screenClock: new Date().toLocaleTimeString("en-US", { timeZone: "America/Chicago" }),
                upMin: Math.round((Date.now() - bootAt) / 60000) };
      for (var k in (extra || {})) b[k] = extra[k];
      var body = JSON.stringify(b);
      if (navigator.sendBeacon) navigator.sendBeacon("/tv-report", new Blob([body], { type: "application/json" }));
      else fetch("/tv-report", { method: "POST", body: body, headers: { "content-type": "application/json" } });
    }catch(e){}
  }
  report("boot", { ua: navigator.userAgent.slice(0, 120) });

  function chicagoMinutes(){
    try{
      var parts = new Intl.DateTimeFormat("en-US", {
        timeZone: "America/Chicago", hour: "2-digit", minute: "2-digit", hourCycle: "h23"
      }).formatToParts(new Date());
      var h = 0, m = 0;
      parts.forEach(function(p){
        if (p.type === "hour") h = +p.value;
        if (p.type === "minute") m = +p.value;
      });
      return (h % 24) * 60 + m;
    }catch(e){
      var d = new Date(); return d.getHours() * 60 + d.getMinutes();
    }
  }

  /* The class window showing right now, or null. A class that is actually
     running beats one that is only in its 10-minute lead-in or 5-minute tail,
     so a 5:15 Express hands over to the 6:00 class at 6:00 sharp. */
  function activeWindow(){
    var t = chicagoMinutes(), w = (data && data.windows) || [], best = null, bestD = 1e9;
    for (var i = 0; i < w.length; i++){
      if (t < w[i][0] - PRE || t >= w[i][1] + POST) continue;
      var d = (t >= w[i][0] && t < w[i][1]) ? 0 : (t < w[i][0] ? w[i][0] - t : t - w[i][1] + 1);
      if (d < bestD){ best = w[i]; bestD = d; }
    }
    return best;
  }

  function tick(){
    var w = activeWindow();
    var embed = data ? ((w && w[2]) || data.embed || "") : "";
    if (FORCE && !w) embed = (data && data.embed) || "";
    var want = !!embed && (FORCE || !!w);
    /* ON DEMAND: a coach put a workout up from the Gauntlet Coach app. It shows
       now, whatever the class windows say, until they tap Back to schedule or its
       time runs out. Then everything above takes over again, unchanged. */
    var od = data && data.ondemand;
    /* Check with the coach app failed: keep showing what we had. Only a clear
       "nothing on demand" (Back to schedule, or the timer) takes it down. */
    if (!od && data && data.odUnknown && tick.odLast) od = tick.odLast;
    if (od && od.embed) tick.odLast = od;
    else if (data && !data.odUnknown) tick.odLast = null;
    if (od && od.embed && !(FORCE || TEST_DAY || TEST_DATE)){
      embed = od.embed; want = true;
      if (tick.od !== od.embed){ tick.od = od.embed; report("ondemand_on", { label: od.label || "" }); }
    } else if (tick.od){ tick.od = ""; report("ondemand_off", {}); }
    if (want){
      if (loaded !== embed){
        frame.src = embed; loaded = embed;
        report("workout_on", { classStart: w ? w[0] : null, nowMin: chicagoMinutes(),
          minsBefore: w ? w[0] - chicagoMinutes() : null });
      }
      box.classList.add("on");
    } else if (loaded){
      box.classList.remove("on");
      frame.src = "about:blank"; loaded = "";   /* reloads fresh next class, so Canva edits show */
      report("workout_off", { nowMin: chicagoMinutes() });
    } else if (w && !embed){
      /* Class window is open but there is nothing to show: the delay case. */
      var key = "miss" + w[0];
      if (!tick[key]){ tick[key] = 1;
        report("window_no_workout", { classStart: w[0], nowMin: chicagoMinutes(), haveData: !!data,
          tab: data && data.tab, week: data && data.week, fails: fails }); }
    }
  }

  function load(){
    var q = TEST_DATE ? "?date=" + encodeURIComponent(TEST_DATE)
          : TEST_DAY ? "?day=" + encodeURIComponent(TEST_DAY) : "";
    if (inflight) return;            /* don't stack requests while the sheet is slow */
    inflight = true;
    var t0 = Date.now();
    fetch("/tv-data" + q, { cache: "no-store" })
      .then(function(r){ return r.json(); })
      .then(function(d){
        var ms = Date.now() - t0;
        if (d.error){
          fails++;
          if (fails === 1 || fails % 6 === 0) report("fetch_error", { fails: fails, ms: ms, error: String(d.error).slice(0, 160) });
        } else {
          /* Same day: never trade a workout we have for an answer without one. */
          var keep = data && data.embed && !d.embed && data.date === d.date;
          if (keep){ report("kept_workout", { date: d.date });
            data.ondemand = d.ondemand; data.odUnknown = d.odUnknown; data.v = d.v; }
          else data = d;
          /* New screen code deployed: reload, but only when nothing is up. */
          if (d.v && d.v !== MY_VERSION && !activeWindow() && !(d.ondemand && d.ondemand.embed)){
            var lastUp = 0;
            try { lastUp = +localStorage.getItem("tvSelfUpdateAt") || 0; } catch(e){ lastUp = Date.now(); }
            if (Date.now() - lastUp > 15 * 60 * 1000){   /* at most once per 15 min, never a reload loop */
              try { localStorage.setItem("tvSelfUpdateAt", String(Date.now())); } catch(e){}
              report("self_update", { from: MY_VERSION, to: d.v });
              setTimeout(function(){ location.reload(); }, 1500);
            }
          }
          if (fails >= 3) report("recovered", { afterFails: fails, ms: ms });
          fails = 0; lastOk = Date.now();
          if (ms > 8000) report("fetch_slow", { ms: ms });
        }
        tick();
      })
      ["catch"](function(e){
        fails++;
        if (fails === 1 || fails % 6 === 0) report("fetch_error", { fails: fails, ms: Date.now() - t0, error: String(e && e.message || e).slice(0, 160) });
        tick();
      })
      ["finally"](function(){ inflight = false; });
  }

  load();
  setInterval(load, 10 * 1000);
  setInterval(tick, 20 * 1000);
})();
</script>

<script>
/* ==================================================================
   LOBBY ROTATION
   ================================================================== */
(function(){
  "use strict";

  /* ==================================================================
     POSTERS — image slides shown first in the rotation, in this order.
       src    the image address. Built-in ones live at /img/<name>.webp
              (see POSTER IMAGES at the bottom of the Worker). Any public
              https image link works here too.
       from   first day it shows (YYYY-MM-DD, Birmingham time). "" = now.
       until  last day it shows. "" = forever. After that date it drops
              out of the rotation on its own at midnight.
       hold   seconds on screen.
     To add one: copy a line, change it, Deploy. To pull one early:
     delete its line, Deploy.
     ================================================================== */
  var POSTERS = [
    { src: "/img/better-together.webp", from: "2026-11-16", until: "2026-11-22", hold: 12 },
    { src: "/img/spicy-sunday.webp",    from: "",           until: "2026-11-22", hold: 12 }
  ];

  /* ==================================================================
     ANNOUNCEMENTS — built-in text slides, shown right after the posters,
     in this order. Same from/until rules as POSTERS (Birmingham time).
       look   background: midnight, pine, berry, ember, gold
       kicker small boxed line on top
       title  the big headline
       when   the gold date bar
       msg    one or two sentences
       foot   closing line
       swap   optional: { on: "YYYY-MM-DD", ...fields } replaces those
              fields from that day on (used for "applications are open").
     To add one: copy a block, change it, Deploy. To pull one: delete it.
     ================================================================== */
  var ANNOUNCEMENTS = [
    { look: "midnight", from: "", until: "2026-12-07", hold: 16,
      kicker: "Five spots. Six months.",
      title:  "The Gauntlet Collective",
      when:   "Applications open Tuesday, Dec 1",
      msg:    "Love The Gauntlet and live on social media? We're picking five members to rep Gauntlet for the next six months and help spread the word. Tons of perks included.",
      foot:   "Applications open for one week only.",
      swap: { on: "2026-12-01",
              when: "Applications open now \u00b7 through Mon, Dec 7",
              foot: "Apply this week. Only five spots." } },

    { look: "ember", from: "", until: "2026-12-13", hold: 13,
      kicker: "Last one of the year",
      title:  "Spicy Sunday",
      when:   "Sunday, Dec 13 \u00b7 3 PM",
      msg:    "Led by Kendal Fire, with a community hang right after class.",
      foot:   "Make sure you're there." },

    { look: "pine", from: "", until: "2026-12-18", hold: 13,
      kicker: "Everyone is invited",
      title:  "Gauntlet Social",
      when:   "Friday, Dec 18 \u00b7 4\u20137 PM",
      msg:    "We're hanging out at Back Forty. Come celebrate the holidays and close out the year with the Gauntlet family.",
      foot:   "Bring a friend." },

    { look: "berry", from: "", until: "2026-12-24", hold: 13,
      kicker: "Holiday class",
      title:  "Christmas Eve",
      when:   "Thursday, Dec 24 \u00b7 9 AM",
      msg:    "One special morning class, led by Kendal Fire.",
      foot:   "Get one more round in before Christmas." },

    { look: "gold", from: "", until: "2026-12-31", hold: 13,
      kicker: "Finish the year strong",
      title:  "New Year's Eve",
      when:   "Thursday, Dec 31 \u00b7 9 AM",
      msg:    "Our last class of 2026, led by Kendal Fire.",
      foot:   "One last class. One strong finish." }
  ];

  function liveAnnouncements(){
    var t = todayIso();
    return ANNOUNCEMENTS.filter(function(a){
      return a && a.title && (!a.from || t >= a.from) && (!a.until || t <= a.until);
    }).map(function(a){
      var o = {}, k;
      for (k in a) o[k] = a[k];
      if (a.swap && a.swap.on && t >= a.swap.on){
        for (k in a.swap) if (k !== "on") o[k] = a.swap[k];
      }
      return o;
    });
  }

  function esc(x){
    return String(x == null ? "" : x).replace(/&/g, "&amp;").replace(/</g, "&lt;")
      .replace(/>/g, "&gt;").replace(/"/g, "&quot;");
  }

  function snow(){
    var out = "";
    for (var i = 0; i < 26; i++){
      var left = (i * 37 + (i % 5) * 7) % 99;
      var size = .5 + (i % 4) * .35;
      var dur  = 12 + (i % 6) * 3;
      out += '<i class="flake" style="left:' + left + 'vw;width:' + size + 'vh;height:' + size + 'vh;' +
             'animation-duration:' + dur + 's;animation-delay:' + (-(i * 2.3)) + 's"></i>';
    }
    return '<div class="snow">' + out + '</div>';
  }

  function annSlide(a){
    return '<div class="slide ann ' + esc(a.look || "midnight") + '" data-hold="' + ((+a.hold || 13) * 1000) + '">' +
      snow() + '<div class="inner">' +
      (a.kicker ? '<div class="kicker">' + esc(a.kicker) + '</div>' : '') +
      '<h2>' + esc(a.title) + '</h2>' +
      (a.when ? '<div><div class="when">' + esc(a.when) + '</div></div>' : '') +
      (a.msg  ? '<div class="msg">'  + esc(a.msg)  + '</div>' : '') +
      (a.foot ? '<div class="foot">' + esc(a.foot) + '</div>' : '') +
      '</div></div>';
  }

  /* ==================================================================
     CANVA EVENT DECK — each page is its own slide, shown back to back
     in order (page 1, 2, 3, 4), ahead of the fall rotation. Off while link is empty.
       link   any Canva share link: the short canva.link one, or the long
              one ending in /view. In Canva: Share > Anyone with the link >
              Can view. If it is private the slide is blank.
       pages  how many pages the design has. Set this to match.
       ratio  width / height of the design:
                16 / 9   presentation (1920x1080)
                1        square post (1080x1080)
                4 / 5    portrait post (1080x1350)
                9 / 16   story (1080x1920)
              The frame takes this exact shape, so nothing gets cropped.
       hold   seconds each page stays up.
     To swap the deck later, change the link and pages, then Deploy.
     ================================================================== */
  var CANVA = {
    link:  "",     /* off for now — paste a deck link here to add event slides back */
    pages: 0,
    ratio: 16 / 9,
    hold:  15
  };

  var HOLD = 12000;        /* EMOM slides */
  var QUOTE_HOLD = 9000;   /* quote slides */

  /* ==================================================================
     QUOTES — one shows on each quote slide, in turn, never the same one
     twice in a row. Add, remove or reword freely: one per line, in quotes,
     with a comma after each.
     ================================================================== */
  var QUOTES = [
    "Beat the clock. Then beat it again.",
    "Every minute is a new chance to show up.",
    "Move fast, move clean, earn your rest.",
    "The clock doesn't care how you feel. Go anyway.",
    "Every round you finish is a promise you kept.",
    "You don't have to be extreme. Just consistent.",
    "Discipline is showing up on the days it doesn't feel good.",
    "Finish the year stronger than you started it.",
    "Cold outside. Work inside.",
    "The minute starts whether you're ready or not."
  ];
  var quoteAt = Math.floor(Math.random() * QUOTES.length);

  /* today in Birmingham as YYYY-MM-DD (or the ?date= test date) */
  var TEST_DATE = new URLSearchParams(location.search).get("date") || "";
  function todayIso(){
    if (/^\\d{4}-\\d{2}-\\d{2}$/.test(TEST_DATE)) return TEST_DATE;
    try{
      var p = {};
      new Intl.DateTimeFormat("en-US", {
        timeZone: "America/Chicago", year: "numeric", month: "2-digit", day: "2-digit"
      }).formatToParts(new Date()).forEach(function(x){ p[x.type] = x.value; });
      return p.year + "-" + p.month + "-" + p.day;
    }catch(e){
      var d = new Date();
      return d.getFullYear() + "-" + ("0" + (d.getMonth() + 1)).slice(-2) + "-" + ("0" + d.getDate()).slice(-2);
    }
  }

  function livePosters(){
    var t = todayIso();
    return POSTERS.filter(function(p){
      return p && p.src && (!p.from || t >= p.from) && (!p.until || t <= p.until);
    });
  }

  function posterSlide(p){
    return '<div class="slide poster" data-hold="' + ((+p.hold || 12) * 1000) + '">' +
           '<img src="' + p.src + '" alt="" decoding="async"></div>';
  }

  /* drifting leaves — light enough that type stays readable */
  function leaves(){
    var cols = ["#F2A33C", "#E2622A", "#C4541F", "#D98B3A", "#8E3312"];
    var out = "";
    for (var i = 0; i < 11; i++){
      var left  = (i * 9 + (i % 3) * 4) % 98;
      var dur   = 14 + (i % 5) * 4;
      var delay = -(i * 3.5);
      var size  = 2.2 + (i % 4) * .9;
      var c     = cols[i % cols.length];
      out += '<svg class="lf" style="left:' + left + 'vw;width:' + size + 'vh;' +
             'animation-duration:' + dur + 's;animation-delay:' + delay + 's" viewBox="0 0 40 46">' +
             '<path d="M20 2 C34 12, 38 30, 20 44 C2 30, 6 12, 20 2 Z" fill="' + c + '"/>' +
             '<path d="M20 6 L20 42" stroke="rgba(42,22,8,.45)" stroke-width="2"/>' +
             '</svg>';
    }
    return '<div class="leaves">' + out + '</div>';
  }

  /* ---------- EMOM: December's training block ---------- */
  function emomTitleSlide(){
    return '<div class="slide ann midnight">' + snow() +
      '<div class="inner">' +
      '<div class="kicker">December training block</div>' +
      '<h2 class="big">EMOM</h2>' +
      '<div class="tagline">Every minute on the minute.</div>' +
      '</div></div>';
  }

  function emomFlowSlide(){
    return '<div class="slide ann pine">' + snow() +
      '<div class="inner">' +
      '<div class="kicker">How every minute runs</div>' +
      '<div class="steps">' +
        '<div class="step"><div class="n">1</div><b>Go on the clock</b>' +
          '<p>The second the new minute starts, you start.</p></div>' +
        '<div class="step"><div class="n">2</div><b>Hit your reps</b>' +
          '<p>Get the work done with good form. No shortcuts.</p></div>' +
        '<div class="step"><div class="n">3</div><b>Rest what’s left</b>' +
          '<p>Whatever time is left in the minute is yours. Then go again.</p></div>' +
      '</div>' +
      '<div class="minute"><i></i><em class="w">Work</em><em class="r">Rest</em></div>' +
      '</div></div>';
  }

  var BACKDROPS = ["midnight", "berry", "pine", "gold"];
  function quoteSlide(n){
    return '<div class="slide fall quote-slide ann ' + BACKDROPS[n % BACKDROPS.length] + '">' + snow() +
      '<div class="inner quote">' +
      '<div class="season">Gauntlet Fitness</div>' +
      '<blockquote></blockquote>' +
      '<div class="by">The Gauntlet</div>' +
      '</div></div>';
  }

  /* short canva.link links are followed by the Worker (/canva-embed) */
  var CANVA_BASE = "";
  function resolveCanva(done){
    var link = String(CANVA.link || "");
    if (!link || link.indexOf("/design/") !== -1) { done(); return; }
    fetch("/canva-embed?link=" + encodeURIComponent(link), { cache: "no-store" })
      .then(function(r){ return r.json(); })
      .then(function(j){ CANVA_BASE = String((j && j.embed) || "").split("#")[0]; })
      ["catch"](function(){})
      .then(done);
  }

  /* builds the embeddable viewer address from a normal share link */
  function canvaBase(){
    if (CANVA_BASE) return CANVA_BASE;
    var after = String(CANVA.link || "").split("/design/")[1];
    if (!after) return "";
    var p = after.split("?")[0].split("#")[0].split("/");
    if (!p[0]) return "";
    var token = (p[1] && p[1] !== "view" && p[1] !== "edit" && p[1] !== "watch") ? "/" + p[1] : "";
    return "https://www.canva.com/design/" + p[0] + token + "/view?embed";
  }

  function canvaSlide(page){
    return '<div class="slide canva"><div class="cbox">' +
           '<iframe src="' + canvaBase() + '#' + page + '" title="Announcement ' + page + '" ' +
           'loading="eager" allow="fullscreen" tabindex="-1"></iframe>' +
           '</div></div>';
  }

  /* sizes every Canva frame to the design's shape, fitted inside the stage */
  function fitCanva(){
    var r = +CANVA.ratio || 16 / 9;
    var W = stage.clientWidth, H = stage.clientHeight;
    if (!W || !H) return;
    var w = Math.min(W, H * r), h = w / r;
    Array.prototype.forEach.call(stage.querySelectorAll(".cbox"), function(b){
      b.style.width = Math.floor(w) + "px";
      b.style.height = Math.floor(h) + "px";
    });
  }

  function buildSlides(){
    var out = [];
    livePosters().forEach(function(p){ out.push(posterSlide(p)); });
    liveAnnouncements().forEach(function(a){ out.push(annSlide(a)); });
    var n = canvaBase() ? Math.max(0, CANVA.pages | 0) : 0;
    for (var page = 1; page <= n; page++) out.push(canvaSlide(page));
    out.push(emomTitleSlide(), quoteSlide(0), emomFlowSlide(), quoteSlide(1), quoteSlide(2));
    return out.join("");
  }

  /* ---------- rotation ---------- */
  var stage = document.getElementById("stage");
  var slides = [], idx = 0, timer;

  function render(){
    stage.innerHTML = buildSlides();
    slides = Array.prototype.slice.call(stage.querySelectorAll(".slide"));
    fitCanva();
    idx = 0;
    show(0);
  }

  function show(i){
    var s = slides[i];
    /* a quote slide gets the next quote just before it appears */
    if (s && s.classList.contains("quote-slide")){
      s.querySelector("blockquote").textContent = "\\u201C" + QUOTES[quoteAt % QUOTES.length] + "\\u201D";
      quoteAt++;
    }
    /* restart the round bar so it always runs from empty */
    var bar = s && s.querySelector(".bar i, .minute i");
    if (bar){ bar.style.animation = "none"; void bar.offsetWidth; bar.style.animation = ""; }
    slides.forEach(function(x, n){ x.classList.toggle("on", n === i); });
    clearTimeout(timer);
    var hold = s && s.getAttribute("data-hold") ? +s.getAttribute("data-hold")
             : s && s.classList.contains("canva") ? (+CANVA.hold || 15) * 1000
             : s && s.classList.contains("quote-slide") ? QUOTE_HOLD : HOLD;
    timer = setTimeout(advance, hold);
  }

  function advance(){
    if (!slides.length) return;
    idx = (idx + 1) % slides.length;
    show(idx);
  }

  function start(){ resolveCanva(render); }

  window.addEventListener("resize", fitCanva);
  start();

  /* full rebuild at midnight so Canva frames reload, deck edits show,
     and expired posters drop out */
  (function scheduleMidnight(){
    var now = new Date();
    var next = new Date(now.getFullYear(), now.getMonth(), now.getDate() + 1, 0, 0, 20);
    setTimeout(function(){ start(); scheduleMidnight(); }, next - now);
  })();

  /* ---------- keep the screen awake ---------- */
  (function keepAwake(){
    var lock = null;
    function takeLock(){
      if (!navigator.wakeLock || !navigator.wakeLock.request) return;
      navigator.wakeLock.request("screen").then(function(l){
        lock = l;
        l.addEventListener("release", function(){ lock = null; });
      })["catch"](function(){});
    }
    takeLock();
    document.addEventListener("visibilitychange", function(){
      if (document.visibilityState === "visible" && !lock) takeLock();
    });

    try{
      var cvs = document.createElement("canvas");
      cvs.width = 2; cvs.height = 2;
      var ctx = cvs.getContext("2d");
      setInterval(function(){
        ctx.fillStyle = (Date.now() % 2000 < 1000) ? "#1E1A6B" : "#1E1A6C";
        ctx.fillRect(0, 0, 2, 2);
      }, 1000);
      if (cvs.captureStream){
        var v = document.createElement("video");
        v.srcObject = cvs.captureStream(1);
        v.muted = true; v.loop = true;
        v.setAttribute("playsinline", "");
        v.style.cssText = "position:fixed;width:2px;height:2px;opacity:.01;pointer-events:none;bottom:0;left:0";
        document.body.appendChild(v);
        var play = function(){ v.play()["catch"](function(){}); };
        play();
        document.addEventListener("click", play, { passive:true });
        document.addEventListener("keydown", play, { passive:true });
        setInterval(function(){ if (v.paused) play(); }, 30000);
      }
    }catch(e){}
  })();

  /* ---------- full screen ---------- */
  (function fullscreen(){
    var hint = document.getElementById("fshint");
    var el = document.documentElement;
    function isFull(){ return !!(document.fullscreenElement || document.webkitFullscreenElement); }
    function go(){
      if (isFull()) return;
      var req = el.requestFullscreen || el.webkitRequestFullscreen;
      if (req) { try { req.call(el); } catch (e) {} }
    }
    function hide(){ if (hint) hint.classList.add("gone"); }
    ["click","keydown","touchstart"].forEach(function(ev){
      document.addEventListener(ev, function(){ go(); hide(); }, { passive:true });
    });
    document.addEventListener("fullscreenchange", function(){
      if (isFull()) hide(); else if (hint) hint.classList.remove("gone");
      setTimeout(fitCanva, 300);
    });
    setTimeout(hide, 60000);
  })();

})();
</script>
</body>
</html>
`;

/* ======================================================================
   SERVER SIDE
   ====================================================================== */

const HEADERS = {
  "content-type": "text/html;charset=UTF-8",
  "cache-control": "no-store"
};
const JSON_HEADERS = {
  "content-type": "application/json;charset=UTF-8",
  "cache-control": "no-store"
};

/* Weekday class windows the workout shows during. Edit here if the schedule changes.
   Saturday and Sunday are empty on purpose: weekends read their times from
   column C of the Weekend tab in the programming sheet. */
const CLASS_TIMES = {
  Monday:    ["5:15a-6:00a", "6:00a-6:45a", "7:00a-7:35a", "9:00a-9:45a", "4:30p-5:15p", "5:30p-6:15p"],
  Tuesday:   ["5:15a-6:00a", "6:00a-6:45a", "12:00p-12:35p", "4:30p-5:15p", "5:30p-6:15p"],
  Wednesday: ["5:15a-6:00a", "6:00a-6:45a", "7:00a-7:30a", "9:00a-9:45a", "4:30p-5:15p", "5:30p-6:15p"],
  Thursday:  ["6:00a-6:45a", "12:00p-12:35p", "4:30p-5:15p", "5:30p-6:15p"],
  Friday:    ["6:00a-6:45a", "7:00a-7:35a", "9:00a-9:45a", "12:00p-12:35p"],
  Saturday:  [],
  Sunday:    []
};

const MONTHS = ["January","February","March","April","May","June","July",
                "August","September","October","November","December"];
const DAYS = ["Monday","Tuesday","Wednesday","Thursday","Friday","Saturday","Sunday"];
const EMBED_CACHE = new Map();
const cell = (row, i) => String(((row || [])[i]) ?? "").trim();

/* Tabs in the programming sheet that never hold a workout week. */
const NOT_PROGRAMMING = /^(start here|tv display|weekend|express|blank workout card|settings)$|library/i;
const isMonthTab = name => MONTHS.some(m => name.trim().toLowerCase().startsWith(m.toLowerCase()));

function chicagoToday() {
  const p = {};
  new Intl.DateTimeFormat("en-US", {
    timeZone: "America/Chicago", year: "numeric", month: "numeric", day: "numeric", weekday: "long"
  }).formatToParts(new Date()).forEach(x => { p[x.type] = x.value; });
  return { year: +p.year, month: +p.month - 1, date: +p.day, weekday: p.weekday };
}

/* "2026-10-19" -> the same shape chicagoToday() gives */
function fromIso(iso) {
  const [y, m, d] = iso.split("-").map(Number);
  const wd = new Date(Date.UTC(y, m - 1, d)).getUTCDay();          // 0 = Sunday
  return { year: y, month: m - 1, date: d, weekday: DAYS[(wd + 6) % 7] };
}

function isoDate(t) {
  return t.year + "-" + String(t.month + 1).padStart(2, "0") + "-" + String(t.date).padStart(2, "0");
}

/* This week's date for a weekday name (weeks run Monday to Sunday). */
function dateThisWeek(dayName) {
  const t = chicagoToday();
  const base = new Date(Date.UTC(t.year, t.month, t.date));
  const offset = DAYS.indexOf(dayName) - DAYS.indexOf(t.weekday);
  base.setUTCDate(base.getUTCDate() + offset);
  return base.toISOString().slice(0, 10);
}

function toMinutes(s) {
  const m = String(s).trim().toLowerCase().match(/^(\d{1,2}):(\d{2})\s*(a|p)?/);
  if (!m) return null;
  let h = +m[1];
  if (m[3] === "p" && h < 12) h += 12;
  if (m[3] === "a" && h === 12) h = 0;
  return h * 60 + +m[2];
}

function windowsFor(day) {
  return (CLASS_TIMES[day] || []).map(w => {
    const [a, b] = w.split("-");
    const s = toMinutes(a), e = toMinutes(b);
    return (s == null || e == null) ? null : [s, e];
  }).filter(Boolean);
}

function parseWindows(text) {
  return String(text || "").split(/[,;\n]+/).map(w => {
    const [a, b] = w.split("-");
    const s = toMinutes(a || ""), e = toMinutes(b || "");
    return (s == null || e == null) ? null : [s, e];
  }).filter(Boolean);
}

/* ---------------------------------------------------------------- logging
   Every line is one JSON object, so Cloudflare Workers Logs can filter on
   "evt". The last 300 events also stay in memory for /tv-log (per Worker
   instance, so it resets on deploys and can miss events from another one;
   Workers Logs is the full record). */
const LOG = [];
function log(evt, fields) {
  const at = new Date().toISOString();
  const line = Object.assign({ evt, at }, fields || {});
  try { console.log(JSON.stringify(line)); } catch (_) {}
  LOG.push(line);
  if (LOG.length > 300) LOG.shift();
}
function chicagoClock() {
  try {
    return new Intl.DateTimeFormat("en-US", { timeZone: "America/Chicago",
      hour: "numeric", minute: "2-digit", second: "2-digit" }).format(new Date());
  } catch (_) { return ""; }
}

async function bridge(env, body) {
  const t0 = Date.now();
  const what = body.action + (body.tab ? ":" + body.tab : "");
  try {
    const j = await bridgeRaw(env, body);
    const ms = Date.now() - t0;
    if (ms > 5000) log("bridge_slow", { what, ms });
    return j;
  } catch (e) {
    log("bridge_fail", { what, ms: Date.now() - t0, error: String(e.message || e).slice(0, 300) });
    throw e;
  }
}

async function bridgeRaw(env, body) {
  const r = await fetch(env.BRIDGE_URL, {
    method: "POST",
    headers: { "content-type": "text/plain;charset=utf-8" },
    body: JSON.stringify({ secret: env.BRIDGE_SECRET, ...body })
  });
  const text = await r.text();
  let j;
  try { j = JSON.parse(text); }
  catch (_) {
    const title = (text.match(/<title>([^<]*)/i) || [])[1] || "";
    const snippet = text.replace(/<style[\s\S]*?<\/style>|<script[\s\S]*?<\/script>/gi, " ")
                        .replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").trim().slice(0, 200);
    throw new Error("Bridge returned a web page (HTTP " + r.status + ") | " + title + " | " + snippet);
  }
  if (j.error) throw new Error("Bridge: " + j.error);
  return j;
}

/* Same block parser as the staff app: keyed on column A labels, never row offsets.
   A day header may carry a date — "Monday 10/19" — which is kept as dates[day] = "10/19". */
function parseBlocks(rows) {
  const weeks = [];
  let block = null;
  rows.forEach(row => {
    const first = cell(row, 0);
    const wk = first.match(/^week\s*(\d+)/i);
    if (wk) { block = { label: first, number: +wk[1], days: {}, dates: {}, sections: {} }; weeks.push(block); return; }
    if (!block) return;
    if (/^section$/i.test(first)) {
      row.forEach((v, i) => {
        const label = String(v || "").trim();
        const day = DAYS.find(d => new RegExp("^" + d + "\\b", "i").test(label));
        if (!day) return;
        block.days[day] = i;
        const dm = label.match(new RegExp("^" + day + "\\s+(\\d{1,2})\\/(\\d{1,2})", "i"));
        if (dm) block.dates[day] = (+dm[1]) + "/" + (+dm[2]);
      });
      return;
    }
    if (first) block.sections[first.toLowerCase()] = row;
  });
  return weeks;
}

/* Every programming tab, read together and kept for a minute: a sheet edit
   shows on the TV within a minute, and TVs polling every 10 seconds don't
   turn into a bridge call each. Special tabs come before month tabs, so a
   HALLOWEEN WEEK column beats the same date in October. */
const TABS_TTL = 60 * 1000;
let TABS = { at: 0, list: null, loading: null };

async function programmingTabs(env) {
  if (TABS.list && Date.now() - TABS.at < TABS_TTL) return TABS.list;
  if (TABS.loading) return TABS.loading;
  TABS.loading = (async () => {
    const { tabs } = await bridge(env, { sheet: "programming", action: "tabs" });
    const names = (tabs || []).filter(n => !NOT_PROGRAMMING.test(n.trim()));
    const t0 = Date.now();
    const prev = TABS.list || [];
    const failed = [], stale = [];
    const readTab = name => bridge(env, { sheet: "programming", action: "grid", tab: name });
    const list = await Promise.all(names.map(async name => {
      let values;
      try { ({ values } = await readTab(name)); }
      catch (_) {
        try { ({ values } = await readTab(name)); }          // one retry
        catch (e) {
          failed.push(name);
          // A failed read is NOT an empty tab. Keep the last good copy if there is one,
          // so one Apps Script hiccup can't wipe the workout off the screen.
          const old = prev.find(x => x.name === name);
          if (old) { stale.push(name); return old; }
          return { name, month: isMonthTab(name), weeks: [], failed: true };
        }
      }
      return { name, month: isMonthTab(name), weeks: parseBlocks(values || []) };
    }));
    list.sort((a, b) => a.month - b.month);      // special tabs first
    const ms = Date.now() - t0;
    if (failed.length) log("tabs_partial", { ms, failed, stale, tabs: names.length });
    else if (ms > 8000) log("tabs_slow", { ms, tabs: names.length });
    // A read with a tab missing and nothing to fall back on is only kept 10 seconds,
    // so it is retried on the next poll instead of standing for a full minute.
    const lost = failed.length > stale.length;
    TABS = { at: lost ? Date.now() - TABS_TTL + 10 * 1000 : Date.now(), list, loading: null };
    return list;
  })();
  try { return await TABS.loading; } finally { TABS.loading = null; }
}

/* Fallback only (used when no column is dated that day):
   the first week with any day still marked Ready, else the calendar guess. */
function pickWeek(weeks, t) {
  if (!weeks.length) return null;
  const ready = weeks.find(w => (w.sections["status"] || []).slice(1)
    .some(v => /^ready/i.test(String(v || "").trim())));
  if (ready) return ready;
  const firstDay = new Date(Date.UTC(t.year, t.month, 1)).getUTCDay();
  const firstMonday = 1 + ((8 - firstDay) % 7 || 7) % 7;
  const n = Math.max(1, Math.floor((t.date - firstMonday) / 7) + 1);
  return weeks.find(w => w.number === n) || weeks[Math.min(n - 1, weeks.length - 1)];
}

/* Accepts a Canva link, optionally followed by a page number:
     https://www.canva.com/design/XXX/YYY/view        -> whole design
     https://www.canva.com/design/XXX/YYY/view 3      -> page 3
     https://www.canva.com/design/XXX/YYY/view#3      -> page 3          */
async function canvaEmbed(link) {
  const m0 = String(link || "").trim().match(/^(\S+)(?:\s+#?(\d{1,3}))?$/);
  if (!m0) return "";
  const src = m0[1];
  const key = src.split("#")[0];
  let page = m0[2] || "";
  let url = src;
  let base = EMBED_CACHE.get(key);

  if (!base) {
    for (let i = 0; i < 4 && !/canva\.com\/design\//.test(url); i++) {
      const r = await fetch(url, { redirect: "manual" });
      const loc = r.headers.get("location");
      if (!loc) break;
      url = new URL(loc, url).toString();
    }
    const d = url.match(/canva\.com\/design\/([^\/?#]+)(?:\/([^\/?#]+))?\/(?:view|edit|watch)/);
    if (!d) return "";
    base = "https://www.canva.com/design/" + d[1] + (d[2] ? "/" + d[2] : "") + "/view?embed";
    EMBED_CACHE.set(key, base);
  }

  if (!page) {
    const h = (src.split("#")[1] || url.split("#")[1] || "").match(/^\d+$/);
    if (h) page = h[0];
  }
  return page ? base + "#" + page : base;
}

function tvLinkOf(week, day) {
  const key = Object.keys(week.sections).find(k => /^tv\s*link/.test(k));
  const col = week.days[day];
  return key && col != null ? cell(week.sections[key], col) : "";
}

/* Weekends with nothing dated: the Weekend tab (Day | Canva Link | Class Times). */
async function weekendData(env, t) {
  const out = { day: t.weekday, date: isoDate(t), tab: "Weekend", week: null, link: "", embed: "", windows: [] };
  const { values } = await bridge(env, { sheet: "programming", action: "grid", tab: "Weekend" });
  const row = (values || []).find(r => cell(r, 0).toLowerCase() === t.weekday.toLowerCase());
  if (!row) return out;
  out.link = cell(row, 1);
  out.windows = parseWindows(cell(row, 2));
  if (out.link) out.embed = await canvaEmbed(out.link);
  return out;
}

/* ----------------------------------------------------------------------
   EXPRESS CLASSES — their own Canva link, from a block in the Weekend tab:

     EXPRESS     | Monday   | Tuesday | Wednesday | Thursday | Friday
     Canva Link  | <link>   |         | <link>    |          | <link>
     Class Times | 5:15a-6:00a, 7:00a-7:35a |  | 5:15a-6:00a, 7:00a-7:35a |  | 7:00a-7:35a

   During an Express time the TV shows that day's Express link. Any regular
   class time that overlaps it is dropped. If a day's Express link is empty,
   the regular workout shows instead, so the screen never goes blank.
   ---------------------------------------------------------------------- */
let WEEKEND_GRID = { at: 0, values: null };
async function weekendGrid(env) {
  if (WEEKEND_GRID.values && Date.now() - WEEKEND_GRID.at < 60 * 1000) return WEEKEND_GRID.values;
  const { values } = await bridge(env, { sheet: "programming", action: "grid", tab: "Weekend" });
  WEEKEND_GRID = { at: Date.now(), values: values || [] };
  return WEEKEND_GRID.values;
}

/* EXPRESS TAB — one row per date, so Express slides follow the calendar on their own:
     Date       | Day     | Series         | Express TV Link
     02/01/2027 | Monday  | Build the Fire | https://www.canva.com/design/.../view 4
   A date listed here wins over the weekly link in the Weekend tab. A listed date with
   an empty link shows the regular workout during Express times. Times still come from
   the Weekend tab's EXPRESS block. */
let EXPRESS_GRID = { at: 0, values: null };
async function expressGrid(env) {
  if (EXPRESS_GRID.values && Date.now() - EXPRESS_GRID.at < 60 * 1000) return EXPRESS_GRID.values;
  const { values } = await bridge(env, { sheet: "programming", action: "grid", tab: "Express" });
  EXPRESS_GRID = { at: Date.now(), values: values || [] };
  return EXPRESS_GRID.values;
}

/* "02/01/2027", "2/1/2027", "2027-02-01" -> "2027-02-01" (or "" if it isn't a date). */
function isoFromCell(v) {
  const s = String(v || "").trim();
  let m = s.match(/^(\d{4})-(\d{1,2})-(\d{1,2})/);
  if (m) return m[1] + "-" + m[2].padStart(2, "0") + "-" + m[3].padStart(2, "0");
  m = s.match(/^(\d{1,2})\/(\d{1,2})\/(\d{2,4})/);
  if (m) { const y = m[3].length === 2 ? "20" + m[3] : m[3];
           return y + "-" + m[1].padStart(2, "0") + "-" + m[2].padStart(2, "0"); }
  const d = new Date(s);                       // a real date cell sent as text
  return isNaN(d) ? "" : d.toISOString().slice(0, 10);
}

/* { found, link } for one date from the Express tab. */
async function expressLinkFor(env, iso) {
  let rows;
  try { rows = await expressGrid(env); } catch (_) { return { found: false, link: "" }; }
  const head = rows[0] || [];
  let col = head.findIndex(h => /link|canva/i.test(String(h || "")));
  if (col < 0) col = 3;
  for (let i = 1; i < rows.length; i++) {
    if (isoFromCell(cell(rows[i], 0)) === iso) return { found: true, link: cell(rows[i], col) };
  }
  return { found: false, link: "" };
}

async function expressFor(env, day, iso) {
  const rows = await weekendGrid(env);
  const top = rows.findIndex(r => /^express/i.test(cell(r, 0)));
  if (top < 0) return null;
  const col = (rows[top] || []).findIndex((v, i) => i > 0 && String(v || "").trim().toLowerCase().startsWith(day.toLowerCase()));
  if (col < 0) return null;
  let link = "", times = "";
  for (let i = top + 1; i < rows.length && i <= top + 4; i++) {
    const label = cell(rows[i], 0).toLowerCase();
    if (!label || /^express/.test(label)) break;
    if (/link|canva/.test(label)) link = cell(rows[i], col);
    else if (/time/.test(label)) times = cell(rows[i], col);
  }
  const windows = parseWindows(times);
  if (!windows.length) return null;
  let source = "weekend tab";
  if (iso) {
    const byDate = await expressLinkFor(env, iso);
    if (byDate.found) { link = byDate.link; source = "express tab"; }
  }
  return { link, embed: link ? await canvaEmbed(link) : "", windows, source };
}

/* Everything the TV needs for one date. Same rules for today and for tests.
   Each window is [start, end, embed]; the TV shows that window's embed. */
async function buildTvData(env, iso) {
  const out = await buildBaseTvData(env, iso);
  const regular = (out.windows || []).map(w => [w[0], w[1], out.embed || ""]);
  let ex = null;
  try { ex = await expressFor(env, out.day, out.date); } catch (_) {}
  if (!ex) { out.windows = regular; return out; }
  const overlaps = (a, b) => a[0] < b[1] && b[0] < a[1];
  const kept = regular.filter(w => !ex.windows.some(x => overlaps(w, x)));
  const exWin = ex.windows.map(x => [x[0], x[1], ex.embed || out.embed || ""]);
  out.windows = kept.concat(exWin).sort((a, b) => a[0] - b[0]);
  out.express = { link: ex.link, embed: ex.embed, windows: ex.windows, source: ex.source };
  return out;
}

async function buildBaseTvData(env, iso) {
  const t = iso ? fromIso(iso) : chicagoToday();
  const md = (t.month + 1) + "/" + t.date;
  const weekend = t.weekday === "Saturday" || t.weekday === "Sunday";
  const tabs = await programmingTabs(env);

  // 1. a column whose header carries this date, in any tab
  for (const tab of tabs) {
    for (const w of tab.weeks) {
      if (w.dates[t.weekday] !== md) continue;
      const link = tvLinkOf(w, t.weekday);
      const out = { day: t.weekday, date: isoDate(t), tab: tab.name, week: w.label, matched: "date",
                    link, embed: link ? await canvaEmbed(link) : "", windows: windowsFor(t.weekday) };
      if (weekend && !out.windows.length) {
        try { out.windows = (await weekendData(env, t)).windows; } catch (_) {}
      }
      return out;
    }
  }

  // 2. weekends: the Weekend tab
  if (weekend) return { ...(await weekendData(env, t)), matched: "weekend tab" };

  // 3. weekdays: the month tab's Ready week
  const out = { day: t.weekday, date: isoDate(t), tab: null, week: null, matched: "ready week",
                link: "", embed: "", windows: windowsFor(t.weekday) };
  const tab = tabs.find(x => x.month && x.name.trim().toLowerCase().startsWith(MONTHS[t.month].toLowerCase()));
  if (!tab) return out;
  out.tab = tab.name;
  const week = pickWeek(tab.weeks, t);
  if (!week) return out;
  out.week = week.label;
  out.link = tvLinkOf(week, t.weekday);
  if (out.link) out.embed = await canvaEmbed(out.link);
  return out;
}

/* Short cache so several TVs polling every 10 seconds don't hammer the bridge.
   Test requests skip the cache so they never leak into the real screens. */
let TV_CACHE = { at: 0, data: null };

let LAST_SIG = "";

async function tvData(env, iso) {
  if (!iso && TV_CACHE.data && Date.now() - TV_CACHE.at < 8000) return TV_CACHE.data;
  const t0 = Date.now();
  let data;
  try { data = await buildTvData(env, iso); }
  catch (e) {
    log("tvdata_error", { iso: iso || "live", ms: Date.now() - t0, error: String(e.message || e).slice(0, 300) });
    // Live screen: serve the last good answer for today rather than an error.
    if (!iso && TV_CACHE.data && TV_CACHE.data.date === chicagoIso()) {
      log("tvdata_served_stale", { ageSec: Math.round((Date.now() - TV_CACHE.at) / 1000) });
      return TV_CACHE.data;
    }
    throw e;
  }
  if (!iso) {
    const sig = [data.date, data.tab, data.week, data.matched, data.embed ? "embed" : "NO-EMBED",
                 (data.windows || []).length].join("|");
    if (sig !== LAST_SIG) {
      log("tvdata_changed", { clock: chicagoClock(), date: data.date, tab: data.tab, week: data.week,
        matched: data.matched, hasLink: !!data.link, hasEmbed: !!data.embed,
        windows: (data.windows || []).length, ms: Date.now() - t0, was: LAST_SIG || null });
      LAST_SIG = sig;
    }
    // Same day, but this answer lost the workout the last one had: keep the good one.
    if (!data.embed && TV_CACHE.data && TV_CACHE.data.embed && TV_CACHE.data.date === data.date) {
      log("tvdata_kept_previous_embed", { date: data.date });
      return TV_CACHE.data;
    }
    TV_CACHE = { at: Date.now(), data };
  }
  return data;
}

function chicagoIso() { return isoDate(chicagoToday()); }

/* ON DEMAND — what the Gauntlet Coach app says to put on the screen right now
   (its On demand button). Asked at most every 5 seconds. If the app is slow or
   down, the answer is "nothing", so the regular schedule always runs. */
const COACH_URL_DEFAULT = "https://gauntletstaff-app-5lwt7.ondigitalocean.app";
/* Only a real answer from the coach app changes the on-demand state. A slow or
   failed check keeps the last known answer ("unknown"), so a network hiccup
   never knocks an on-demand workout off the screen. */
let OD_CACHE = { at: 0, val: null, okAt: 0 };
async function onDemand(env) {
  if (Date.now() - OD_CACHE.at < 5000) return OD_CACHE;
  try {
    const base = (env && env.COACH_URL) || COACH_URL_DEFAULT;
    const r = await fetch(base + "/api/tv/now", { signal: AbortSignal.timeout(6000), cf: { cacheTtl: 0 } });
    if (!r.ok) throw new Error("coach app HTTP " + r.status);
    const d = await r.json();
    let val = null;
    if (d && d.mode === "ondemand" && /^https:\/\/www\.canva\.com\/design\//.test(d.embed || "")) {
      val = { embed: d.embed, label: String(d.label || "").slice(0, 120), until: d.until || null, by: d.by || "" };
    } else if (!d || d.mode !== "schedule") throw new Error("coach app answer unclear: " + (d && d.mode));
    if ((val && val.embed) !== (OD_CACHE.val && OD_CACHE.val.embed)) {
      log(val ? "ondemand_set" : "ondemand_cleared", { clock: chicagoClock(), label: val ? val.label : "" });
    }
    OD_CACHE = { at: Date.now(), val, okAt: Date.now() };
  } catch (e) {
    log("ondemand_check_failed", { clock: chicagoClock(), error: String(e.message || e).slice(0, 120) });
    OD_CACHE = { at: Date.now(), val: OD_CACHE.val, okAt: OD_CACHE.okAt };
  }
  return OD_CACHE;
}

function json(obj, status) {
  return new Response(JSON.stringify(obj), { status: status || 200, headers: JSON_HEADERS });
}

/* ======================================================================
   POSTER IMAGES — built into the Worker as base64 WebP, served at
   /img/<name>.webp. To add a poster: add an entry here, then a line in
   POSTERS near the top. (If posters pile up past a few MB, move them to
   R2 or any public image link instead — POSTERS accepts full https URLs.)
   ====================================================================== */
const IMAGES = {
  "better-together.webp": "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",
  "spicy-sunday.webp":    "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",
};
const IMAGE_BYTES = new Map();

function imageResponse(name) {
  const b64 = IMAGES[name];
  if (!b64) return new Response("Not found", { status: 404 });
  let bytes = IMAGE_BYTES.get(name);
  if (!bytes) {
    const bin = atob(b64);
    bytes = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
    IMAGE_BYTES.set(name, bytes);
  }
  return new Response(bytes, {
    headers: { "content-type": "image/webp", "cache-control": "public, max-age=3600" }
  });
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    const path = url.pathname.replace(/\/+$/, "").toLowerCase();

    if (path === "/tv" || path === "/lobby") {
      return new Response(TV, { headers: HEADERS });
    }

    if (path.startsWith("/img/")) {
      return imageResponse(path.slice(5));
    }

    if (path === "/tv-data") {
      try {
        const ds = url.searchParams.get("date") || "";
        if (/^\d{4}-\d{2}-\d{2}$/.test(ds)) return json(await tvData(env, ds));
        const q = (url.searchParams.get("day") || "").toLowerCase();
        const force = DAYS.find(d => d.toLowerCase() === q);
        if (force) return json(await tvData(env, dateThisWeek(force)));
        const o = await onDemand(env);
        const od = o.val;
        // "Unknown" when the last check failed: the screen keeps whatever it shows.
        const odx = { v: TV_VERSION, odUnknown: o.okAt < o.at };
        let live;
        try { live = await tvData(env, ""); }
        catch (e) { if (od) return json(Object.assign({ date: chicagoIso(), windows: [], embed: "", ondemand: od }, odx)); throw e; }
        return json(Object.assign({}, live, od ? { ondemand: od } : {}, odx));
      } catch (err) {
        return json({ error: String(err.message || err) }, 500);
      }
    }

    /* The screen reports what it did (workout up/down, failed fetches). */
    if (path === "/tv-report" && request.method === "POST") {
      try {
        const b = await request.json();
        const ev = String(b.evt || "screen").replace(/[^a-z_]/gi, "").slice(0, 40);
        const f = {};
        for (const k of Object.keys(b).slice(0, 15)) {
          if (k === "evt") continue;
          const v = b[k];
          f[k] = typeof v === "string" ? v.slice(0, 200) : v;
        }
        f.ip = (request.headers.get("cf-connecting-ip") || "").replace(/\.\d+$/, ".x");
        log("screen_" + ev, f);
      } catch (_) {}
      return new Response(null, { status: 204 });
    }

    /* Recent events from this Worker instance, newest first. */
    if (path === "/tv-log") {
      const n = Math.min(300, +url.searchParams.get("n") || 100);
      return json({ now: chicagoClock(), count: LOG.length, events: LOG.slice(-n).reverse() });
    }

    if (path === "/canva-embed") {
      try {
        return json({ embed: await canvaEmbed(url.searchParams.get("link") || "") });
      } catch (err) {
        return json({ embed: "", error: String(err.message || err) }, 500);
      }
    }

    /* Everything else, including the old bingo address, goes to the lobby screen. */
    return Response.redirect(url.origin + "/tv", 302);
  }
};

