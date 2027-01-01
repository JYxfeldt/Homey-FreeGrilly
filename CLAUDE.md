# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

## Project Overview

A Homey SDK3 app that reads temperature and battery data from a [FreeGrilly](https://github.com/epiecs/free-grilly) grill thermometer over HTTP. The device exposes a local REST API; no cloud or MQTT broker is required.

Licensed under the Mozilla Public License 2.0.

## Development Commands

Install the Homey CLI globally if not already present:
```bash
npm install -g homey
```

Run on a local Homey Pro (must be on the same network):
```bash
homey app run
```

Validate the app manifest and code before deploying:
```bash
homey app validate
```

Publish to the Homey App Store:
```bash
homey app publish
```

## Architecture

```
app.js                              # Homey.App entry point (minimal)
app.json                            # SDK3 manifest: driver, capabilities, settings, pair views
lib/grill.js                        # Shared HTTP client (fetchGrill) and IPv4 validation
drivers/thermometer/
  driver.js                         # Homey.Driver — handles pairing session
  device.js                         # Homey.Device — HTTP polling loop, capability updates
  pair/confirm.html                 # Pairing step 2: confirm device and call createDevice
  assets/icon.svg                   # Driver icon
assets/icon.svg                     # App icon
locales/en.json                     # English strings
```

### Pair flow

`app.json` defines two steps:

1. `login_credentials` (built-in template) — user enters the IP address. Homey calls the `login` session handler in `driver.js`, which validates the IP format, fetches `/api/grill`, and stores the device in a closure-scoped `pendingDevice` variable.
2. `confirm` (custom view `pair/confirm.html`) — calls `get_device` to retrieve `pendingDevice`, shows the device name and IP, and calls `Homey.createDevice()` when the user taps **Add device**. The documented API is Promise-only; the callback is kept as a fallback, and a `settled` guard ensures only the first result is acted on. The button stays disabled until a device is loaded and while adding.

### Data flow

1. **Pairing** — see pair flow above.
2. **Polling** (`device.js`): on `onInit`, a recursive `setTimeout` loop fires every `poll_interval` seconds (default 5 s). Each iteration awaits the previous poll before scheduling the next, preventing overlapping requests. Each tick calls `GET /api/grill` using the built-in `http` module.
3. **Sync**: the response is mapped to Homey capabilities — eight `measure_temperature.probeN` values, `measure_battery`, and `alarm_battery` (fires below 20 %). If the device returns Fahrenheit (`temperature_unit === 'fahrenheit'`), temperatures are converted to Celsius before being written.
4. **Availability**: `setAvailable()` / `setUnavailable(message)` are called only when connectivity state changes (tracked in `_available`), and failures are logged once per outage rather than on every poll.

### Capabilities (defined in `app.json`)

| Capability | Source field | Notes |
|---|---|---|
| `measure_temperature.probe1`–`probe8` | `probes[].temperature` | `null` when probe not connected |
| `measure_battery` | `battery_percentage` | Integer 0–100 |
| `alarm_battery` | `battery_percentage` | `true` when < 20 % |

### Flow cards (defined in `app.json` under `flow`)

Homey generates no Flow cards for sub-capabilities, so the probe cards are custom: triggers `probe_temperature_changed`, `probe_temperature_above`, `probe_temperature_below` and condition `probe_temperature_is_above`, each with a `probe` dropdown (ids `"1"`–`"8"`). Card and argument ids are saved in users' Flows, so never rename them.

- Run listeners are registered once in `driver.js`; `device.js` fires the triggers from `_triggerProbeCards` after each capability write.
- The threshold triggers fire on a crossing between two readings. The last reading per probe is kept in memory (`_readings`), survives outages of up to 10 minutes, and is dropped when the probe is unplugged or the IP changes.
- The condition throws when there is no current reading, which stops the Flow for both the normal and the inverted card.

### FreeGrilly REST API (relevant endpoints)

| Endpoint | Method | Description |
|---|---|---|
| `/api/grill` | GET | All probe temperatures, battery, WiFi info |
| `/api/probes` | GET/POST | Probe names and target temperatures |
| `/api/settings` | GET/POST | Device settings including MQTT, WiFi |

The default device IP in AP mode is `192.168.200.10`. After connecting to home WiFi the IP is DHCP-assigned.

## Key Conventions

- Polling uses a recursive `this.homey.setTimeout` loop (not `setInterval`) so each poll fully completes before the next is scheduled, preventing overlapping HTTP requests. Use `this.homey.clearTimeout` to stop it.
- HTTP calls use the Node.js built-in `http` module with a 5-second `timeout` option — no npm dependencies. Always check `res.statusCode === 200` before reading the body.
- All device HTTP access goes through `fetchGrill(ip)` in `lib/grill.js` (used by both driver and device). It settles its Promise exactly once, rejects anything that is not a JSON object, caps bodies at 64 KB, and enforces both a 5 s idle timeout and a 10 s total deadline so a slowly dripping response cannot hang a poll.
- Polling is guarded by `_pollGeneration`: `_startPolling()` bumps it, and any loop or in-flight poll from an older generation stops writing capabilities and schedules no more work (`_sync` re-checks between probes, since each capability write is awaited). Never reintroduce a boolean stop flag — resetting it while a poll is in flight lets two loops run at once.
- `onSettings` must read `newSettings` (Homey applies them only after the handler resolves; `getSetting` still returns old values there). It rejects an invalid IP by throwing, which makes Homey refuse to save.
- IPs are validated with `net.isIPv4` (via `isValidIPv4`) in both the `login` pair handler and `onSettings`. User-facing error strings live in `locales/en.json` and are read with `this.homey.__()`.
- The FreeGrilly API has no authentication and is HTTP-only (per the firmware's `docs/openapi.yaml`), so traffic is plaintext on the LAN; this is a device limitation, not something the app can change.
- `.homeyignore` keeps `.claude/` and `CLAUDE.md` out of the published app bundle.

## Publishing Checklist

`npx homey app validate --level publish` is the source of truth; it currently fails only on missing images. Before submitting to the Homey App Store, add:
- App images in `assets/images/`: `small.png` (250 × 175), `large.png` (500 × 350), optional `xlarge.png` (1000 × 700), plus an `"images"` object in `app.json`. Lifestyle/brand pictures; a flat icon on a plain background is rejected.
- Driver images in `drivers/thermometer/assets/images/`: `small.png` (75 × 75), `large.png` (500 × 500), optional `xlarge.png` (1000 × 1000), plus an `"images"` object on the driver. White background with a recognizable picture of the device; must not reuse the app image or icon. The validator requires these as well.
- Sizes are from Homey's App Store guidelines, section 1.4 (`.png` or `.jpg`). Do not use the Homey logo, name or device in any image.
- Distinct app and driver icons (guidelines 1.5–1.7): `assets/icon.svg` and the driver's `icon.svg` are currently identical, which is not allowed, and their filled circle is a background in the same colour as `brandColor`. The validator does not catch this.
- `README.txt` must stay at one to two plain paragraphs without headings or feature lists, and the manifest `description` must not contain the app name (guidelines 1.2–1.3).
- Update `"author"` in `app.json` with real name and email
- Update `"id"` in `app.json` to match your registered Homey developer namespace
