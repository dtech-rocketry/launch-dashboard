# launch-dashboard

**D.ARC Mission Control** is an offline-capable React console served by the local Python bridge.
The desktop uses a responsive instrument strip and three resizable columns. Narrow screens stack
the profile, vehicle and system panels. Run `python dashboard.py` to connect to the live ground station.

```
Flight computer ──LoRa 915 MHz / SF6 / 500 kHz / CR 4/5 / +22 dBm──▶ Ground station
(T-Beam Supreme,         50 Hz compact binary + 2 Hz full ASCII       (XIAO ESP32-S3 + Wio-SX1262)
 FlightComputerSim)                                                   Wi-Fi AP "RocketGS" · TCP 192.168.71.1:5005
                                                                      USB-C serial telemetry mirror (29-col CSV + $F)
                                                                             │
                                                                             ▼
                                                                     dashboard.py  (Python stdlib bridge)
                                                                             │ Server-Sent Events (JSON)
                                                                             ▼
                                                                     dist/  (built React app)
```

The **rocket → ground-station hop is LoRa**. The XIAO ground station hands the decoded telemetry
to the laptop either over its own Wi-Fi hotspot (`RocketGS`, TCP 5005) or over its USB-C cable.

## Quick start (live telemetry)

Requirements: Python 3.9+ (standard library only — no `pip install`), and a desktop browser.
The built UI is committed in `dist/`, so Node.js is **not** needed just to run it.

```sh
# Paired LoRa via the USB ground station
python dashboard.py --serial COM9

# Optional direct USB for calibration
# Replace COM9 and COM8 with the ground station and flight computer ports.
python dashboard.py --serial COM9 --fc-port COM8

# Wi-Fi mode: laptop joined to the RocketGS AP (password launchpad1)
python dashboard.py

# No hardware: bridge-driven synthetic flight, or replay a recorded log
python dashboard.py --demo
python dashboard.py --replay launch.csv
```

The bridge serves the dashboard at **http://localhost:8080/** and opens it automatically. Leave the
terminal open; Ctrl+C stops it.

The browser starts on the bridge feed, even with an old `#demo` bookmark.
Without a connection it waits for telemetry. Select **Demo flight** for a local simulation.
Reloading returns to the bridge. The explicit `--demo` and `--replay` options change the bridge feed.

## Monochrome workspaces

The header selector saves your workspace locally. **Orbital** centers the CAD view between the
flight plots and system readings. **Instrument** emphasizes numeric readouts and places the
vehicle on the left. **Terminal** widens the plots and uses a compact type scale. Session tools
can dock Systems on either side and adjust plot width in Terminal on desktop.

The ring marker indicates roll relative to the calibrated pad orientation. The side scales follow
altitude and derived vertical speed. Drag to orbit and double-click to reset the camera.
Labels track projected points on the model. Section clips the visible mesh at the camera-facing
midplane and only reveals geometry included in the CAD file. Wire shows the mesh triangles.
The signal strip shows up to 90 RSSI samples with crosses at detected gaps. The bar under
Battery shows the reported percentage. Faults use inverted text and a warning mark.

Use left/right to step one frame or Shift + left/right to step 50. Escape leaves review.
On narrow windows, scroll from plots to vehicle to system data.

## Recovery, telemetry quality and additional displays

Choose a center view with the **Vehicle** selector. Use **Pop out** to open a synchronized
window, move it to another display and use Fullscreen. Keep the main dashboard open.
Views share the feed and review cursor. Allow dashboard pop-ups if prompted. The vehicle
supports wheel zoom and double-click reset. Grayscale markings are illustrative.

- **Landing map** plots valid fixes on a north-up local grid using a short-distance
  approximation. The square is the first retained fix for this flight. The dot is the latest
  valid fix at the selected frame. The range and bearing start at the square, not the operator.
  Coordinates may be held between full packets. No map tiles are needed. **Open street map**
  sends the displayed coordinates to OpenStreetMap when clicked.
- **Packet loss** estimates missed frames from up to 120 onboard time intervals with a median
  cadence and a stability check. Changing frame rates, duplicates and pauses can bias it.
  Overruns and invalid packets are separate browser session counts. Exact radio loss requires
  sequence numbers from upstream.
- **Reports** creates a snapshot at the first LANDED frame per observed flight, with peaks,
  phase times, altitude profile, continuity breaks and latest valid position. The most recent
  30 are kept in the current session. Reports appear when the review cursor reaches landing.
  Download a standalone HTML report before clearing or reloading. Open it locally to print
  or save as PDF. Treat exported coordinates as private.

## Flight archives and sequence gaps

The live bridge writes one CSV per observed active flight to ~/.darc/flights
from ARMED or the first observed active state through LANDED. A return to IDLE,
clock reset or shutdown can leave a partial flight. Use --archive-dir PATH or
--no-archive. Inspect /healthz for archive errors. Keep location data private.
Use Open CSV or the offline flight-data-analysis app to review. The legacy
--record file keeps its original columns. Automatic archives preserve sequence
and simulation fields where available. Demo, replay and explicitly flagged
simulation frames are excluded. Older unmarked sources can include simulation.

Fast v2 uses $F2 lines with a final sequence number. Gaps count missing frames
end to end, including receiver, bridge or browser drops. Legacy inputs retain
the timing estimate. Compare CSV aligns traces by burn when both have observed
it, and otherwise by recording start.

## Pad zero and attitude verification

For LoRa, install the updated ground station and FlightComputerSim. Before
building the latter run `python pad_radio.py ../flight-computer-2026-27/FlightComputerSim`
once from this directory. Keep the ignored PadKey.h, paired firmware and
~/.darc-pad.key private. Use a different key per vehicle with --key during
pairing and --pad-key when serving. Run `python dashboard.py` over Wi-Fi or
`python dashboard.py --serial COM9` over ground-station USB. The paired
flight computer needs no direct USB connection. Only use an inert bench
assembly with the motor disconnected while validating.

For the alternative direct USB route, connect a separate cable to the
flight computer. The bridge uses Windows COM ports. Set the actual ports for your
equipment. For example, `python dashboard.py --serial COM9 --fc-port COM8` reads the
ground station on COM9 and communicates with the flight computer on COM8.

1. Confirm the device and port assignments. Keep the vehicle upright and stationary
   in its reference pose. Open **Pad zero** on a live IDLE feed.
2. Review the four readings. Confirm **Calibrate IMU & zero pad** once. The paired firmware checks live IDLE, disabled motor automation, sensor health and stillness before applying both references. For the USB route the bridge checks
   direct USB telemetry for live IDLE, motor off and IMU/barometer flags. It then sends
   the firmware's existing `calibrate` command. This changes the device reference.
3. Wait for the IMU and barometer replies and independent telemetry readback. The UI
   reports whether it observed all axes within 2 degrees and altitude within 1 m over
   recent samples. These display tolerances do not certify sensor accuracy or readiness.
   A timeout means the outcome is unknown. Inspect the device before retrying.
4. Check one axis at a time on an inert bench assembly. With the longitudinal axis
   aligned to board Z, spin should change rocket roll, board Y changes pitch and board X
   changes rocket yaw. Verify actual mounting and signs physically. Zero does not fix
   a different mounting or measure absolute heading. Integrated Z rotation drifts.

The legacy compact protocol casts rounded angles to signed 8-bit fields. The bridge uses a
recent full-angle frame to choose between plausible values 256 degrees apart. It
withholds ambiguous angles without a suitable reference. Fast rotation can still alias.
Fast v2 carries signed tenths of degrees across the full range. IDLE samples
are excluded from velocity estimates and peak accumulation across pad re-zero.

## CAD source and rendering

The assembly is rebuilt from the 797,249-triangle static assembly in
[d.arc-25-26](https://github.com/dtech-rocketry/d.arc-25-26/tree/main/Dashboard/models).
Run `python web/tools/build_cad.py static-assembly.stl web/public/models/rocket.bin`
with NumPy, SciPy and fast-simplification installed, then rebuild the frontend.
The converter simplifies each connected component separately, checks bounds, and preserves
the supplied model coordinate system. The viewer smooths normals across shallow angles
and preserves hard creases. Existing airbrake meshes remain separate.

### Airbrake inspection

Choose **Vehicle > Brakes** to inspect all four CAD hinges. **Preview** rotates the
flaps on screen only. End the preview to return to the incoming encoder readings.
For a linear estimate, enter measured closed and open counts and the measured open
angle in **Session tools > Airbrake encoder mapping**. Counts can increase or decrease.
Mapping lasts for the session. Check it again after any encoder reset or source change.
Missing or out-of-range readings leave the model in a reference pose. Neither the
preview nor the mapping sends commands.

## Using the console

- Check the source and link before interpreting measurements. A connected transport waits for a
  new packet. After three seconds of silence readings are marked last known. The bridge expires
  slower sensor fields after three seconds even when compact frames continue.
- The mission clock starts at the first observed burn frame. Without a burn observation it shows
  computer uptime. Chart time is seconds from the first received frame. Vertical speed is derived
  from altitude. A gap over 500 ms breaks the trace and resets the velocity filter.
- The vehicle uses the supplied CAD mesh. Drag to orbit, or toggle wireframe. With no valid attitude,
  a reference pose is displayed. Flaps use the optional display mapping described above.
- Choose a time window, drag the plot or scrub the slider with arrow keys. Event buttons jump to
  phase transitions and gaps. During review, live collection continues in the background.
  **Return to feed** exits review. **Frame** shows normalized telemetry and derived fields.
- **Open CSV** loads a bridge recording locally. **Session tools ? Compare CSV** overlays a
  dashed reference aligned to each recording's first sample. Click its label to remove it.
  Use recordings from one flight per file. The browser importer requires numeric uptime and state.
- **CSV** downloads retained rows. **Export window** restricts export to the visible time range.
  The browser drops 10,000 oldest frames when the buffer exceeds 200,000, with a visible warning.
  Larger imports are rejected. Use `--record` from startup for a persistent archive. Recording
  status indicates an open bridge log and does not certify radio delivery or disk integrity.
- **Session tools** contains guarded history clearing. Calibration is in **Pad zero**.

## Integration and verification

[Recording v1](contracts/recording-v1.csv) is the reference fixture shared by Python and frontend
tests. It specifies the dashboard exchange format, separate from radio packets. Blank sensor
fields mean unknown, boolean flags use 0/1 and time is in seconds. Simulators and analysis tools
can use these headers for exchange. The simulator, firmware and radio protocol are versioned
independently. Verify compatibility against real captures before field use.

Run `python -m unittest` at the repository root. In `web`, run `npm ci`, `npm test`,
`npm run lint` and `npm run build`. Commit the regenerated dist files with source changes.

## Telemetry formats (wire → bridge)

The bridge accepts all of these CSV layouts over TCP or USB serial (missing fields show `—`):

| Columns | Meaning |
|---:|---|
| 4 | `flight_state,battery_mv,vbus_mv,battery_percent` (base) |
| 6 | base 4 + `rssi_dbm,snr_db` (6-byte binary packet + GS link metrics) |
| 8 | base 4 + `alt_m,peak_m,accel_g,uptime_s` (legacy short ASCII) |
| 10 | 8 + `rssi_dbm,snr_db` |
| 26 | 4 + `alt_m,peak_m,accel_g,uptime_s` + 16 live-sensor columns + `rssi_dbm,snr_db` |
| 29 | 26-column layout + `roll_deg,pitch_deg,yaw_deg` before the two link columns (current full frame, 2 Hz) |

Live-sensor columns (16 columns, present in the 26- and 29-column layouts):

```
baro_m,temp_c,press_hpa,gps_fix,gps_sats,gps_view,lat,lon,gps_alt_m,vsys_mv,imu_ok,bme_ok,pmu_ok,lora_ok,enc_count,motor_on
```

**High-rate frames (50 Hz).** Alongside the 2 Hz full ASCII frame, the flight computer sends a
17-byte compact binary frame (`0xFA 0x57 state uptime_ms alt_dm peak_dm accel_mg roll pitch yaw flags`).
The ground station forwards it over USB/TCP as one line:

```
$F,<uptime_ms>,<state>,<alt_m>,<peak_m>,<accel_g>,<roll>,<pitch>,<yaw>,<rssi_dbm>,<snr_db>,<flags>
```

The bridge overlays those live fields (distance from pad, peak, accel, attitude, RSSI/SNR, sensor
flags) on the last full record, so browser clients receive ~50 updates/s; the UI re-renders at most
~16 Hz and the UI retains a bounded history. `alt_m` is **distance from the pad zero point**
(barometric, 0 right after `calibrate` / `zero` / `altitude 0`). `flags` bit0 = IMU ok, bits1-2 = GPS
fix, bit4 = LoRa ok, bit5 = idle.

* `flight_state`: `0 IDLE, 1 ARMED, 2 BURN, 3 COAST, 4 DESCENT, 5 LANDED`
* `gps_fix`: NMEA GGA quality (`0` none, `1` 3D fix, `2` DGPS); `gps_sats` used, `gps_view` in view
* `roll_deg` / `pitch_deg` / `yaw_deg` (raw telemetry): IMU attitude relative to the calibrated pad
  pose in degrees about the board axes — `roll_deg` about body X (lateral lean), `pitch_deg` about
  body Y, `yaw_deg` about body Z (the rocket's longitudinal axis). The dashboard displays them in
  rocket convention: **roll** = spin about the long axis (FC `yaw_deg`), **pitch** = FC `pitch_deg`,
  **yaw** = sideways lean (FC `roll_deg`), and the 3D model rotates about the matching axes.
* `rssi_dbm` / `snr_db`: SX1262 packet status measured by the ground station (always last two columns)

## Bridge options

```
python dashboard.py [--gs-host 192.168.71.1] [--gs-port 5005]
                    [--serial COM9] [--fc-port COM8] [--bind 127.0.0.1] [--http-port 8080]
                    [--demo | --replay CSV] [--record CSV] [--no-browser]
```

| Flag | Effect |
|---|---|
| `--serial PORT` | Read the ground station's USB serial telemetry mirror (e.g. `COM9`) instead of Wi-Fi TCP. Raw Win32 calls via `ctypes`; DTR/RTS left disabled so the ESP32-S3 is not reset; auto-reconnects. |
| `--fc-port PORT` | Flight computer USB serial port (e.g. `COM8`) used by the dashboard's Pad zero button (`POST /command {"action":"zero"}` sends `calibrate` to the FC and reads back its calibration messages). |
| `--gs-host`, `--gs-port` | Ground station TCP endpoint (defaults `192.168.71.1:5005`) |
| `--bind`, `--http-port` | Where the dashboard is served (default `127.0.0.1:8080`) |
| `--demo` | Synthetic 152 m flight generated by the bridge |
| `--replay CSV` | Replays a `--record` log at its original timing |
| `--record CSV` | Appends every telemetry record to a 29-column CSV log |
| `--no-browser` | Do not auto-open the browser |

Endpoints: `/` (built dashboard), `/assets/*` (bundled JS/CSS/fonts), `/events` (SSE stream of
`status` + `telemetry` JSON events), `/healthz` (JSON status + connected browser count),
`POST /command` (`{"action":"zero"}` → flight computer calibration).

## Development (rebuilding the UI)

The UI source lives in `web/` (React 19 + TypeScript + Vite 8 + Tailwind CSS v4 + shadcn/ui).

```sh
cd web
npm install            # once
npm run build          # tsc -b && vite build  -> ../dist  (committed, served by dashboard.py)
npm run dev            # vite dev server on :5173, proxies /events + /healthz to dashboard.py on :8080
```

`npm run build` re-creates `dist/`; commit both the `web/` source and the rebuilt `dist/`.

## Files

| File | Purpose |
|---|---|
| `dashboard.py` | Stdlib bridge: TCP / USB-serial source → SSE hub + HTTP server for `dist/` |
| `test_dashboard.py` | Python unit/integration tests (CSV layouts, fast `$F` frames, log round-trips, demo physics, hub, GS source, replay, HTTP+SSE+assets) |
| `dist/` | Built React dashboard (index.html + hashed assets), committed for zero-install use |
| `web/` | React source (`src/App.tsx`, `src/components/RocketView.tsx`, `src/components/AltitudeChart.tsx`, `src/hooks/use-dashboard.ts`, `src/lib/telemetry.ts`, `src/components/ui/*`) |
| `web/public/models/` | Real rocket mesh assets (`rocket.bin`, `flap-0..3.bin`, `rocket.json` hinges/axes/centers) loaded by the 3D view |
| `web/tools/simplify-stl.mjs` | STL → compact `RKT1` binary decimator (vertex clustering) used to build `web/public/models/` from `static-assembly.stl` |

Run the Python tests with `python test_dashboard.py -v`.

## Troubleshooting

* **Connecting or disconnected** — the bridge cannot reach the ground station.
  In USB mode check the COM port (`--serial COM9`; Device Manager → Ports); in Wi-Fi mode the laptop
  must be joined to `RocketGS`. The bridge retries every 2 s; no restart needed.
* **IMU shows FAULT** — known QMI8658A errata: old firmware wrote `CTRL1 = 0x40`, which locks
  the chip's register interface (`WHO_AM_I` reads `0x3E`) until it is power-cycled. Current
  `FlightComputerSim` firmware uses the safe read-modify-write (`CTRL1 |= 0x40` → `0x60`), sets ±8 g,
  and decodes the samples little-endian (empirically the QMI8658 output is LE even with bit 5 set).
  **Unplug/replug the board once** to clear the old state.
* **Rocket 3D model doesn't match the board** — open **Pad zero** (or send `calibrate` on the FC's
  serial console) with the rocket sitting still in its pad pose. It measures the gyro bias, the
  resting up-vector, trims roll/pitch/yaw to 0 and re-zeros the barometer, so the model and the
  "Distance from pad" tile start from the current pose and 0 m.
* **Rate shows ~17 Hz instead of 50 Hz** — update both firmwares: the ground station polls the radio
  every 1 ms (`CONFIG_FREERTOS_HZ=1000`) and the flight computer never blocks on USB-CDC debug prints
  (`Serial.setTxTimeoutMs(0)`, NMEA echo off unless `gpslog on`).
* **Windows firewall prompt** — only relevant if you bind beyond `127.0.0.1`.

## Operations and local history

Use the center selector for **Preflight**, **Inspector** and **Spectator**.
Preflight shows current observations and pauses during replay, simulation
and loss of fresh data. Versions identify the telemetry generation only.
The inspector follows the same review cursor as the CAD model and plot.
Use Pop out and Fullscreen for a spectator display.

Under Session tools, **Flight history** offers replay and comparison for
closed local archives. Only the loopback dashboard with archiving enabled
can fetch them. Selecting a recording keeps live collection running.
Use the encoder mapping form to add intermediate count and angle pairs
in travel order. Piecewise linear interpolation accepts reversed encoders
and rejects nonmonotonic or out-of-range data. It sends no commands.

With a GPS fix, choose **Offline imagery** in Landing map. Supply a locally
licensed, north-up PNG or JPEG with decimal-degree bounds ordered west,
south, east, north. The image stays in the view and is discarded on exit.
Use a small georeferenced area with no rotation or dateline crossing.
Check alignment against surveyed landmarks. This approximate overlay
is for review only.

## Software link rehearsal

Export a simulator CSV first. Start the following in separate terminals.

```sh
python link_lab.py flight.csv --drop 17 --pause 60 --disconnect 180
python dashboard.py --gs-host 127.0.0.1 --gs-port 5505 --no-archive
```

The fixture listens only on loopback. It synthesizes link and power
fields, marks simulation, omits samples, pauses for four seconds and
forces a reconnect. No command is sent to physical equipment. Confirm
the sequence gaps, stale indicator, recovery and simulated source.
Run `python -m unittest discover` for an automated rehearsal.

Use the generated wire.py from telemetry-protocol. The CI package includes
the Python bridge and built web assets, with no pairing key.

## Mission journal and replay

Each live archive writes a CSV and a SQLite journal alongside it. The
journal includes up to 30 seconds of recent IDLE context (3000-row cap),
source telemetry lines received by the bridge, decoded samples, receive
time, sequence, events, build tags and completion status. It excludes
paired control frames. Source lines are host telemetry, not raw RF bytes.
A bounded worker queue protects the receiver against disk stalls. See
/healthz for recording_drops and archive status. A crash can leave a
partial final batch. The first committed batch is marked interrupted until
the writer records a clean ending.

Use `python dashboard.py --replay PATH.sqlite3` for receipt-time replay,
or open a CSV from History. SQLite and CSV files may include coordinates.
The optional legacy --record file retains its old columns. File replay now
keeps the full recording in RAM. Live history remains bounded.

Press Ctrl K for workspace search. Use Events for phase changes, packet
anomalies and bookmarks. B marks the selected frame. Export JSON before
leaving to preserve browser annotations. Home, End, Space and the arrow
keys navigate playback. Session tools offers header units and a plot PNG.
Pop-out windows can save a position for the next launch, subject to browser
restrictions. The Inspector shows field quality. Preflight pauses when the
slow snapshot exceeds one second. The landing map uses the snapshot age,
not the latest fast-frame time. Unavailable sensor timestamps cannot be
inferred from a legacy feed.

Vehicle includes orthographic presets, separate hull and flap views,
axes, adjustable clipping, a fixed ghost of a selected hull pose and an
illustrative exploded hinge view. Use Compare CSV followed by Compare poses
for two synchronized recordings. Offsets in explode mode are illustrative.
The model uses quaternion interpolation and does not infer missing angles.
