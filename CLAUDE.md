# homebridge-tcc-fan-plus

Homebridge platform plugin for controlling Honeywell Total Connect Comfort (TCC) thermostat fan modes. Exposes all four fan modes as stateful HomeKit switches.

## Project structure

```
index.js            Dynamic platform (TccFanPlatform) + per-device logic (TccFanDevice)
lib/tcc.js          TCC HTTP client: login() → Session { getDeviceData, setFanMode }
config.schema.json  Homebridge UI config form schema
test/*.test.mjs     node:test suites (npm test); real Homebridge API/HAP, faked TCC
```

## Design (3.x, dynamic platform)

- **UUIDs must stay `api.hap.uuid.generate('tcc-fan:' + device.name)`.** That is exactly what Homebridge generated for 2.x when this was a static platform (`createHAPAccessory`: `${platformType}:${uuid_base || displayName}`), so existing HomeKit accessories, rooms and automations carry over. Changing the formula orphans every user's accessory.
- `configureAccessory` collects cached accessories; `didFinishLaunching` → `syncAccessories()` restores/adds/removes, then polls every `refresh` s (default 300, minimum 60: TCC rate-limits accounts that poll often, and homebridge-tcc shares the account).
- Unconfigured (no username/password/devices) → log a warning and do nothing (Homebridge verification requirement).
- Switch `onSet` is optimistic: update HomeKit now, queue the TCC POST per device (never drop taps), revert to `confirmedMode` on failure. Poll results are ignored while a command is pending and for 20 s after one if they disagree (TCC lags).
- `onGet` throws `HapStatusError(SERVICE_COMMUNICATION_FAILURE)` until the first successful read.
- `withSession()` retries once after re-login on `SessionExpiredError` / 401 / 403. Login failures back off 30 s → 15 min.
- Never throw out of timers or event handlers; everything is caught and logged (verification requirement).
- Homebridge certification criteria: https://github.com/homebridge/plugins/wiki/Certified-by-Homebridge. The automated checker (homebridge/plugins `src/plugin-checks/workspace/index.ts`) also fails a run if any log line contains `Error:`, so log `err.message`, never the error object or stack. It validates `config.schema.json` with Ajv: use `required` arrays, never `"required": true` on fields.

## Fan modes

| TCC value | Mode            | HomeKit switch |
|-----------|-----------------|----------------|
| 0         | Auto            | Auto           |
| 1         | On              | On             |
| 2         | Circulate       | Circulate      |
| 3         | Follow Schedule | Follow Schedule |

Four stateful switches are shown in HomeKit — exactly one is on at a time. Tapping a switch activates that mode and the others flip off automatically. Turning the active switch off falls back to Auto; turning off a switch that is already off (scenes write every switch they include) or the active Auto switch changes nothing.

## TCC API — important quirks

**Login (`lib/tcc.js` `login()`):**
- Must extract `__RequestVerificationToken` (ASP.NET CSRF) from the login page HTML and include it in the POST body
- Several cookies must be pre-seeded in the jar before the first request — they are normally set by JavaScript and the server uses them for bot detection:
  - `checkCookie=checkValue`
  - `cmapi_cookie_privacy`, `notice_gdpr_prefs`, `notice_preferences`, `notice_behavior`
- After a successful POST the server redirects to the dashboard — check that the response did NOT land back on the login page (which would mean bad credentials)

**`CheckDataSession`:** an expired session answers with the login page (HTML), not JSON. `getDeviceData` throws `SessionExpiredError` when `latestData` is missing.

**`SubmitControlScreenChanges` (fan mode POST):**
- Returns a 302 redirect to `/portal/Device/Control/{deviceId}` after accepting the command — do NOT follow the redirect (`maxRedirects: 0`). The POST itself is the command; following the redirect causes a 30s hang.
- Reuse the existing `session` object for commands. Only re-login as a fallback if the request fails.
- All timeouts are 30s — the site is slow.
- **A timeout does NOT mean the command failed:** TCC often applies the mode after the 30 s timeout (observed live 2026-12-06). On timeout the plugin keeps the requested state and schedules a refresh after the settle window; only a real error reverts the switches.

## Deployment (Raspberry Pi via hb-service)

Node and npm are at `/opt/homebridge/bin/` — NOT on the system PATH.

```sh
# Install from GitHub branch
cd /var/lib/homebridge
sudo PATH=/opt/homebridge/bin:$PATH /opt/homebridge/bin/npm install github:Freddicus/homebridge-tcc-fan#<branch>

# Install from npm (after publishing)
sudo PATH=/opt/homebridge/bin:$PATH /opt/homebridge/bin/npm install homebridge-tcc-fan-plus

# Restart
sudo systemctl restart homebridge.service

# Logs
sudo journalctl -u homebridge.service -f
```

Plugins install to `/var/lib/homebridge/node_modules/` — installing with `-g` puts them in the wrong place.

## Config reference

```json
{
  "platform": "tcc-fan",
  "name": "TCC Fan",
  "username": "your@email.com",
  "password": "yourpassword",
  "refresh": 300,
  "debug": false,
  "showFanControl": false,
  "showAuto": true,
  "showOn": true,
  "showCirculate": true,
  "showFollowSchedule": true,
  "devices": [
    { "deviceID": "1811704", "name": "House Fan" }
  ]
}
```

`showFanControl` is a legacy on/off toggle (off by default). The four `show*` switches default to `true`.

## Publishing

Auto-publishes to npm when a GitHub Release is **published** (`.github/workflows/npm-publish.yml`), using npm **Trusted Publishing (OIDC)**: no npm token or repo secret exists or is needed. The `NODE_AUTH_TOKEN: XXXXX-…` in the run log is setup-node's placeholder, and npm's "tokens that bypass 2FA are being restricted" notice is a generic banner — neither means a token is in use. Provenance is attached automatically.

`master` is protected by a ruleset (PR + signed commits + squash only). The repo-admin role may bypass the review requirement for PRs only: `gh pr merge N --squash --admin`.

## Tests and CI

`npm test` (Node's built-in runner, `test/*.test.mjs`). CI runs Node 22/24/26 (`.github/workflows/node.js.yml`). On the Pi, use `PATH=/opt/homebridge/bin:$PATH npm test`.
