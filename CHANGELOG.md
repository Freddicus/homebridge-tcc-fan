# Changelog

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
