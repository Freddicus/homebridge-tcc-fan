# Changelog

## [3.0.3] - 2026-12-29

### Added
- `package.json`: `funding` link to GitHub Sponsors, which the Homebridge UI shows as a Donate heart

## [3.0.2] - 2026-12-06

### Changed
- Default `refresh` raised from 60 to 300 seconds, and the minimum from 10 to 60. TCC rate-limits accounts that poll too often (homebridge-tcc warns below 10 minutes, and both plugins usually share one account), and login failures and timeouts were common at 60 s. Changes made in HomeKit are still confirmed right away; only changes made at the thermostat or in the TCC app take up to `refresh` seconds to appear. Existing configs keep their value; a value below 60 is raised to 60 with a warning
- The Homebridge UI explains the trade-off next to the setting

## [3.0.1] - 2026-12-06

### Fixed
- Turning **off** a switch that was already off (HomeKit scenes do this for every switch they include) no longer changes the fan to Auto. Off only acts on the active mode; turning off the active Auto switch keeps Auto. The legacy on/off toggle only switches to Auto when the fan is actually running
- Duplicated wording in the login failure message

### Security
- Updated axios to 1.22 (fixes the published advisories affecting axios ≤ 1.19)
- The password field is masked in the Homebridge UI

### Changed
- `config.schema.json`: required fields declared the JSON Schema way (`required` arrays), device IDs must be numeric, and help text explains where to find the device ID
- Non-numeric device IDs are ignored with a clear warning instead of being sent to TCC
- `package.json`: added `homepage` and the `supports-hap` keyword; added a LICENSE file (ISC, crediting the original project)

## [3.0.0] - 2026-12-06

### Breaking Changes
- Requires Node.js 22, 24 or 26 (was `>=18.15.0`)
- Converted from a static to a **dynamic platform**. Accessories are cached by Homebridge and keep the same HomeKit identity (UUID derived from `tcc-fan:<device name>`, matching what Homebridge generated for 2.x), so rooms, scenes and automations carry over.

### Added
- Devices removed from the config are removed from HomeKit; `show*` options set to false remove just that switch
- Automatic re-login when TCC expires the session (it answers with the login page instead of device data)
- Login retry with exponential backoff (30 s up to 15 min)
- Tests (`npm test`) using Homebridge's real API and HAP library

### Changed
- Switch taps update HomeKit immediately and are sent to TCC in order in the background; a rejected command reverts the switches and is logged. A timed-out command is treated as "unknown" (TCC often applies it anyway): the switch keeps the requested mode and a refresh confirms the real state
- Successful mode changes are logged ("fan mode set to …")
- The plugin stays idle when username, password or devices are missing
- Each login gets its own cookie jar; logging goes through Homebridge's logger instead of `console.log`
- Home app shows No Response until TCC has answered, instead of reporting a guessed state

### Fixed
- Taps made while another command was in flight were silently dropped
- A failed login passed an error where Homebridge expects an accessory list
- An expired session was never noticed, so refreshes stopped updating
- CI now tests Node.js 22/24/26

## [2.0.0] - 2026-04-21

### Breaking Changes
- Requires Node.js 18.15.0 or later (was `>=0.12.0`)
- Requires Homebridge 1.8.0 or later (was `>=0.4.16`)

### Changed
- Added Homebridge v2.0 compatibility (`^1.8.0 || ^2.0.0-beta.0`)
- Replaced deprecated `request` library with `axios` + `tough-cookie`
- Replaced `q` promise library with native Promises
- Removed unused `lodash` dependency
- Fixed `Characteristic.getValue()` (removed in HB v2) — now uses `updateValue()`
- Fixed double-callback bug in `setState`
- Fixed `getName` callback signature
- Fixed `updateStatus` to use correct `latestData` path
- Updated GitHub Actions workflows to Node.js 18/20/22 and actions/checkout@v4
- Added `config.schema.json` for Homebridge UI configuration support

## [1.0.1]

- Fork of [hacctarr/homebridge-tcc-fan](https://github.com/hacctarr/homebridge-tcc-fan)
- Added `showFanControl`, `showAuto`, `showOn`, `showCirculate`, `showFollowSchedule` config options
