# Lobby TV Worker (Cloudflare: `gauntlet-bingo`)

`worker.js` is the code running on Cloudflare at
https://gauntlet-bingo.dangerdave1914.workers.dev — the lobby screen the gym TVs cast
(`/lobby.html` and `/tv` both serve it). It was only on Cloudflare until Dec 22, 2026;
this copy is here so changes are tracked.

- Bindings (set in Cloudflare, not in this file): `BRIDGE_URL`, `BRIDGE_SECRET`.
  Optional: `COACH_URL` if the coach app moves (defaults to the DigitalOcean app).
- **On demand:** live `/tv-data` asks the coach app's `/api/tv/now` (cached 5 s, 2.5 s
  timeout). If a coach put a workout up, the screen shows it over everything until
  Back to schedule or its timer clears it. Only a clear answer from the coach app
  changes it: a slow or failed check keeps the screen as it is (`odUnknown`), so it
  never flickers. If the coach app is down before anything was put up, the schedule runs.
- **Self-update:** `/tv-data` carries `v` (`TV_VERSION`). Open screens reload themselves
  when it changes — only when no class window or on-demand workout is up, and at most
  once per 15 minutes. Bump `TV_VERSION` whenever you change the screen's own code.

To deploy a change: Cloudflare dashboard → Workers → gauntlet-bingo → Edit code → paste → Deploy.
