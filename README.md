# homebridge-tcc-fan-plus

[![certified-by-homebridge](https://img.shields.io/endpoint?url=https://raw.githubusercontent.com/homebridge/plugins/latest/assets/badges/homebridge-tcc-fan-plus.json&style=flat)](https://github.com/homebridge/plugins/wiki/Certified-by-Homebridge)

Homebridge platform plugin for controlling the fan on Honeywell Total Connect Comfort (TCC) thermostats: all four TCC fan modes (Auto, On, Circulate and Follow Schedule) as HomeKit switches. Supports Homebridge v1.8+ and v2.

Forked from [hacctarr/homebridge-tcc-fan](https://github.com/hacctarr/homebridge-tcc-fan) with additional fan mode switches.

This plugin only handles the **fan mode**. For temperature, heat/cool mode and setpoints, run it alongside [homebridge-tcc](https://github.com/NorthernMan54/homebridge-tcc), which uses the same TCC account.

## Installation

Install via the Homebridge UI, or manually on the machine running Homebridge:

```sh
npm install -g homebridge-tcc-fan-plus
```

> **Note for hb-service installs (Raspberry Pi, Linux):** Homebridge bundles its own Node.js and npm that are not on the system PATH. Use the bundled npm and install into the Homebridge storage directory instead:
> ```sh
> cd /var/lib/homebridge
> sudo PATH=/opt/homebridge/bin:$PATH /opt/homebridge/bin/npm install homebridge-tcc-fan-plus
> sudo systemctl restart homebridge.service
> ```

### Installing a local or pre-release version for testing

If you are testing from a Git branch before publishing to npm:

```sh
cd /var/lib/homebridge
sudo PATH=/opt/homebridge/bin:$PATH /opt/homebridge/bin/npm install github:Freddicus/homebridge-tcc-fan#<branch>
sudo systemctl restart homebridge.service
```

Watch the logs to confirm the plugin loaded:

```sh
sudo journalctl -u homebridge.service -f
```

## Configuration

Add a platform entry to your Homebridge `config.json`:

```json
{
  "platform": "tcc-fan",
  "name": "TCC Fan",
  "username": "your@email.com",
  "password": "yourpassword",
  "refresh": 300,
  "showAuto": true,
  "showOn": true,
  "showCirculate": true,
  "showFollowSchedule": true,
  "devices": [
    { "deviceID": "123456789", "name": "Main Floor" },
    { "deviceID": "987654321", "name": "Upper Floor" }
  ]
}
```

### Options

| Option | Type | Default | Description |
|---|---|---|---|
| `username` | string | required | TCC account email |
| `password` | string | required | TCC account password |
| `devices` | array | required | List of `{ deviceID, name }` objects. The device ID is the number at the end of the thermostat's page URL on mytotalconnectcomfort.com (`…/portal/Device/Control/<number>`). The name becomes the HomeKit accessory name; changing it later creates a new accessory |
| `refresh` | integer | `300` | Seconds between checks for changes made outside HomeKit (minimum 60). HomeKit changes are confirmed right away regardless. TCC rate-limits accounts that poll too often, especially when homebridge-tcc shares the account, so going below 300 is not recommended |
| `debug` | boolean | `false` | Enable verbose logging |
| `showAuto` | boolean | `true` | Show Auto mode switch |
| `showOn` | boolean | `true` | Show On mode switch |
| `showCirculate` | boolean | `true` | Show Circulate mode switch |
| `showFollowSchedule` | boolean | `true` | Show Follow Schedule mode switch |
| `showFanControl` | boolean | `false` | Show legacy On/Off fan toggle (On = mode 1, Off = Auto) |

### Fan Modes

All four TCC fan modes are exposed as stateful HomeKit switches. Exactly one switch is on at a time, reflecting the current mode. Tapping a switch activates that mode; the others turn off automatically.

| TCC Mode | Value | Switch |
|---|---|---|
| Auto | 0 | Auto |
| On | 1 | On |
| Circulate | 2 | Circulate |
| Follow Schedule | 3 | Follow Schedule |

Tapping a switch on activates that mode; the other switches turn off. Turning the active switch off returns the fan to Auto (turning off Auto itself keeps Auto, since one mode is always active). Turning off a switch that is already off does nothing, so scenes that include several switches behave predictably. Changes made at the thermostat or in the TCC app show up at the next refresh.

## How it behaves

- **Dynamic platform:** Homebridge caches the accessories, so they keep their place in the Home app across restarts. Devices added to `devices` appear on the next start; devices removed from it are removed from HomeKit. Turning a `show*` option off removes just that switch.
- **Responsive switches:** a tap updates HomeKit right away and is sent to TCC in the background, in order. If TCC rejects it, the switches go back to the real mode and the error is logged. TCC is slow and sometimes applies a change after the request has timed out, so a timeout is not treated as a failure: the switch keeps the requested mode until the next refresh shows what the thermostat actually did.
- **Sessions:** the plugin logs in once, reuses the session, and logs in again automatically when TCC expires it. If the login fails (wrong password, TCC down), it retries with a growing delay, from 30 seconds up to 15 minutes, instead of hammering the site.
- **No Response** in the Home app means TCC hasn't answered yet since Homebridge started, or the thermostat reports no controllable fan.
- **Not configured, no activity:** without a username, password and at least one device, the plugin stays idle.

## Upgrading from 2.x

3.0 converts the plugin from a static to a dynamic platform. No config changes are needed. The accessory keeps the same HomeKit identity (it is derived from the device name, as before), so rooms, scenes and automations carry over. Renaming a device in the config creates a new accessory, as it did in 2.x.

## Requirements

- Node.js 22, 24 or 26 (the LTS releases Homebridge supports)
- Homebridge 1.8.0 or later (including v2)

## Development

```sh
npm install
npm test
```

Tests use Node's built-in test runner against Homebridge's real API and HAP library, with the TCC network calls faked.
