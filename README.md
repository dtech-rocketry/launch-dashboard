# launch-dashboard

Browser launch console for the dtech-rocketry rocket: live flight state, animated 3D vehicle
view, altitude profile, live sensor panels (IMU, barometer, GPS, PMU, LoRa link, encoder),
event log and CSV export — fed by the ground station's TCP telemetry stream.

```
Flight computer ──LoRa 915 MHz / SF7 / 500 kHz──▶ Ground station
(T-Beam Supreme,                                   (XIAO ESP32-S3 + Wio-SX1262)
 FlightComputerSim)                                Wi-Fi AP "RocketGS" · TCP 192.168.71.1:5005
                                                          │ CSV lines (26 columns, incl. RSSI/SNR)
                                                          ▼
                                                  dashboard.py  (this repo, Python stdlib bridge)
                                                          │ Server-Sent Events (JSON)
                                                          ▼
                                                  index.html    http://localhost:8080
```

## Quick start (live telemetry)

Requirements: Python 3.9+ (standard library only, no `pip install`), and a desktop browser.

1. Join the laptop to the ground station's Wi-Fi: SSID **`RocketGS`**, password `launchpad1`.
2. From this folder run:

   ```sh
   python dashboard.py
   ```

   The bridge connects to `192.168.71.1:5005`, serves the dashboard on `http://localhost:8080/`
   and opens it in your browser. Leave the terminal open; Ctrl+C stops it.
3. Fly. Telemetry appears as soon as the ground station forwards a packet from the rocket.
   While the laptop is not on `RocketGS`, a standby banner explains what the bridge is waiting
   for and the bridge keeps retrying every 2 s — no restart needed after switching networks.

### USB serial mode (no Wi-Fi switch needed)

The rocket → ground-station hop is **LoRa** (915 MHz SF7 / 500 kHz). The ground station (XIAO
ESP32-S3) also mirrors every decoded CSV line over its USB-C port, so the laptop can read it
directly while staying on its normal Wi-Fi/internet:

```sh
python dashboard.py --serial COM9      # COM port of the XIAO ground station
```

`dashboard.py` opens the port with raw stdlib Win32 calls (no `pyserial`), keeps DTR/RTS
disabled so the ESP32 is not reset, and auto-reconnects if the cable is unplugged. Use the
TCP/Wi-Fi mode above for a wireless laptop, or `--serial` for bench testing / when you want
to keep internet while watching telemetry.

No hardware around? Two ways to see it working:

```sh
python dashboard.py --demo                       # bridge-driven synthetic flight (full SSE round-trip)
python dashboard.py --replay launch.csv          # replay a log recorded with --record
```

or just **double-click `index.html`** (or append `#demo`) — the page then runs the demo
flight entirely in the browser with no server at all.

## What the dashboard shows

| Area | Contents |
|---|---|
| State hero | Large colour-coded flight state (IDLE → ARMED → BURN → COAST → DESCENT → LANDED), 6-phase stepper, time in state |
| Mission clock | `T+mm:ss.s` counting from liftoff (BURN entry), plus a chip with the flight computer's own uptime |
| KPI tiles | Altitude, apogee, derived vertical speed, vertical acceleration (1 g removed, ±4 g bar), battery voltage + SOC bar / USB status, link health (NOMINAL / STALE / OFFLINE) |
| Vehicle · 3D | Animated WebGL rocket (three.js): rises with altitude against an altitude ruler, engine flame + light during BURN, airbrake flaps deploy in COAST/DESCENT, parachute canopy appears in DESCENT, accent band follows the state colour. Drag to orbit. |
| Altitude profile | Canvas chart (DPR-aware, responsive): altitude vs mission time, area fill, dashed apogee marker, current-point label, nice-number axes |
| Live sensors | Six cards with a status flag each: **IMU** (accel g, OK / FAULTY), **Barometer** (altitude above pad, pressure, temperature, OK / FAULTY), **GPS** (fix type, satellites used & in view, lat/lon, altitude), **Power** (battery or USB voltage, VBUS, VSYS, SOC), **LoRa link** (RSSI dBm, SNR dB, signal bar), **Encoder/motor** (counts, motor idle/running) |
| Flight summary | Max altitude, max speed, max acceleration, minimum battery voltage |
| Event log | State transitions, liftoff, burnout, apogee, touchdown, link loss/restore, source changes |
| Controls | Demo flight (in-browser), Download CSV (full trace incl. derived values), Clear |

It is fully responsive (3-column desktop → single column / stacked tiles on phones) and
runs offline — no CDNs, fonts or network assets. `three.min.js` (Three.js r124, MIT licence,
taken from the team's `d.arc-25-26` dashboard) is vendored next to `index.html`.

## Telemetry formats (wire → bridge)

The ground station sends newline-terminated CSV lines over TCP. The bridge accepts all of
these layouts (older/simpler streams degrade gracefully — missing fields just show `—`):

| Columns | Meaning |
|---:|---|
| 4 | `flight_state,battery_mv,vbus_mv,battery_percent` (base, e.g. re-sent by a script) |
| 6 | base 4 + `rssi_dbm,snr_db` (6-byte binary packet + GS link metrics) |
| 8 | base 4 + `alt_m,peak_m,accel_g,uptime_s` (older short ASCII telemetry) |
| 10 | 8 + `rssi_dbm,snr_db` (short ASCII + link metrics) |
| 26 | 4 + `alt_m,peak_m,accel_g,uptime_s` + 16 live-sensor columns + `rssi_dbm,snr_db` (current) |

The 16 live-sensor columns (26-column layout):

```
baro_m,temp_c,press_hpa,gps_fix,gps_sats,gps_view,lat,lon,gps_alt_m,vsys_mv,imu_ok,bme_ok,pmu_ok,lora_ok,enc_count,motor_on
```

* `flight_state`: `0 IDLE, 1 ARMED, 2 BURN, 3 COAST, 4 DESCENT, 5 LANDED`
* `battery_percent`: `-1` when unknown (no battery / USB only)
* `gps_fix`: NMEA GGA quality — `0` none, `1` 3D fix, `2` DGPS; `gps_sats` = satellites used,
  `gps_view` = satellites in view (GSV); `lat`/`lon` are decimal degrees, `gps_alt_m` MSL
* `baro_m`: barometric altitude above pad (calibrate the FC with the `altitude 0` serial
  command on the pad); `temp_c` / `press_hpa`: BME280 temperature and pressure
* `rssi_dbm` / `snr_db`: SX1262 packet status measured by the ground station for the packet
  just received (always last two columns)

The bridge tolerates malformed lines, reconnects to the ground station every 2 s when the
socket drops, and tags every record with an arrival timestamp.

## Bridge options

```
python dashboard.py [--gs-host 192.168.71.1] [--gs-port 5005]
                    [--serial COM9] [--bind 127.0.0.1] [--http-port 8080]
                    [--demo | --replay CSV] [--record CSV] [--no-browser]
```

| Flag | Effect |
|---|---|
| `--gs-host`, `--gs-port` | Ground station TCP endpoint (defaults `192.168.71.1:5005`) |
| `--serial PORT` | Read the ground station's USB serial telemetry mirror (e.g. `COM9`) instead of Wi-Fi TCP |
| `--bind`, `--http-port` | Where the dashboard is served (default `127.0.0.1:8080`) |
| `--demo` | Synthetic 152 m flight (with simulated sensor values) generated by the bridge |
| `--replay CSV` | Replays a `--record` log at its original timing |
| `--record CSV` | Appends every telemetry record to a 26-column CSV log (header included) |
| `--no-browser` | Do not auto-open the browser |

Endpoints: `/` (dashboard), `/three.min.js`, `/events` (SSE stream of `status` + `telemetry`
JSON events), `/healthz` (JSON status + connected browser count).

## Files

| File | Purpose |
|---|---|
| `index.html` | Self-contained dashboard (markup, CSS, JS, 3D rocket, demo flight, chart) |
| `three.min.js` | Three.js r124 (MIT) for the 3D vehicle view — vendored for offline use |
| `dashboard.py` | Stdlib bridge: GS TCP client → SSE hub + HTTP server; demo/replay/record modes |
| `test_dashboard.py` | 21 unit/integration tests (CSV layouts, log round-trips, demo physics, hub, GS source, replay, HTTP+SSE) |

Run the tests with:

```sh
python test_dashboard.py -v
```

## Troubleshooting

* **Standby banner "Waiting for the ground station"** — the laptop is not associated with
  `RocketGS` (or the ground station is unpowered). The bridge retries 192.168.71.1:5005 every
  2 s; the banner clears and LIVE appears as soon as both sides are up. Check with
  `ping 192.168.71.1` and `Test-NetConnection 192.168.71.1 -Port 5005` (PowerShell).
* **Bridge says connected but no telemetry appears** — the ground station is listening but the
  rocket's LoRa link is not being decoded (SF / bandwidth mismatch or no packets on air). Check
  the ground station firmware (SF7, 500 kHz BW, CR 4/8, 915 MHz) and that the flight computer
  is transmitting.
* **Sensor cards show `—`** — the stream is a 4/6-column binary telemetry packet (Rust
  firmware) that does not carry live sensors; use the Arduino `FlightComputerSim` firmware for
  the full 26-column stream. `IMU FAULTY` is expected on this T-Beam (QMI8658 returns
  `WHO_AM_I 0x3E`); acceleration is only meaningful in `sim`/bypass mode.
* **Windows firewall prompt** — allow Python on private networks if you bind beyond `127.0.0.1`;
  the default `127.0.0.1` binding needs no inbound rules.
