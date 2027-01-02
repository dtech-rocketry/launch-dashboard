// Telemetry types, parsing helpers and the synthetic demo flight (same physics
// as DemoFlight in dashboard.py).

export const STATE_NAMES = ['IDLE', 'ARMED', 'BURN', 'COAST', 'DESCENT', 'LANDED'] as const;
export const STATE_DESCRIPTIONS = [
  'On the pad, waiting to be armed.',
  'Armed and watching for launch acceleration.',
  'Motor burning — powered ascent.',
  'Burnout — coasting up to apogee.',
  'Apogee passed — descending under parachute.',
  'Touchdown — flight complete.',
] as const;

export const G0 = 9.80665;
export const STALE_MS = 3000;

export interface TelemetryRecord {
  type: 'telemetry';
  t: number;
  flight_state: number | null;
  battery_mv: number | null;
  vbus_mv: number | null;
  battery_percent: number | null;
  alt_m: number | null;
  peak_m: number | null;
  accel_g: number | null;
  uptime_s: number | null;
  baro_m: number | null;
  temp_c: number | null;
  press_hpa: number | null;
  gps_fix: number | null;
  gps_sats: number | null;
  gps_view: number | null;
  lat: number | null;
  lon: number | null;
  gps_alt_m: number | null;
  vsys_mv: number | null;
  imu_ok: boolean | null;
  bme_ok: boolean | null;
  pmu_ok: boolean | null;
  lora_ok: boolean | null;
  enc_count: number | null;
  sensor_age_ms?: number;
  received_ms?: number;
  station_build?: string;
  flight_build?: string;
  dashboard_build?: string;
  station_version?: string;
  flight_version?: string;
  sequence?: number;
  simulated?: boolean;
  motor_on: boolean | null;
  rssi_dbm: number | null;
  snr_db: number | null;
  /** IMU attitude estimate (deg): body-frame rotations relative to the boot/pad pose. */
  roll_deg: number | null;
  pitch_deg: number | null;
  yaw_deg: number | null;
}

export interface StatusEvent {
  type: 'status';
  source: string;
  state: string;
  detail: string;
  t: number;
}

export type BridgeMessage = TelemetryRecord | StatusEvent;

export function normalizeTelemetry(raw: Partial<TelemetryRecord>): TelemetryRecord {
  const num = (v: unknown): number | null => (typeof v === 'number' && Number.isFinite(v) ? v : null);
  const bool = (v: unknown): boolean | null => (typeof v === 'boolean' ? v : null);
  return {
    type: 'telemetry',
    t: num(raw.t) ?? Date.now(),
    flight_state:
      raw.flight_state != null &&
      Number.isInteger(raw.flight_state) &&
      raw.flight_state >= 0 &&
      raw.flight_state <= 5
        ? raw.flight_state
        : null,
    battery_mv: num(raw.battery_mv),
    vbus_mv: num(raw.vbus_mv),
    battery_percent: num(raw.battery_percent),
    alt_m: num(raw.alt_m),
    peak_m: num(raw.peak_m),
    accel_g: num(raw.accel_g),
    uptime_s: num(raw.uptime_s),
    baro_m: num(raw.baro_m),
    temp_c: num(raw.temp_c),
    press_hpa: num(raw.press_hpa),
    gps_fix: num(raw.gps_fix),
    gps_sats: num(raw.gps_sats),
    gps_view: num(raw.gps_view),
    lat: num(raw.lat),
    lon: num(raw.lon),
    gps_alt_m: num(raw.gps_alt_m),
    vsys_mv: num(raw.vsys_mv),
    imu_ok: bool(raw.imu_ok),
    bme_ok: bool(raw.bme_ok),
    pmu_ok: bool(raw.pmu_ok),
    lora_ok: bool(raw.lora_ok),
    enc_count: num(raw.enc_count),
    sensor_age_ms: num(raw.sensor_age_ms) ?? undefined,
    received_ms: num(raw.received_ms) ?? undefined,
    station_build: raw.station_build,
    flight_build: raw.flight_build,
    dashboard_build: raw.dashboard_build,
    station_version: raw.station_version,
    flight_version: raw.flight_version,
    sequence:
      raw.sequence != null && Number.isInteger(raw.sequence) && raw.sequence >= 0 && raw.sequence <= 65535
        ? raw.sequence
        : undefined,
    simulated: bool(raw.simulated) ?? undefined,
    motor_on: bool(raw.motor_on),
    rssi_dbm: num(raw.rssi_dbm),
    snr_db: num(raw.snr_db),
    roll_deg: num(raw.roll_deg),
    pitch_deg: num(raw.pitch_deg),
    yaw_deg: num(raw.yaw_deg),
  };
}

export function clampInt(v: number, lo: number, hi: number): number {
  return Math.max(lo, Math.min(hi, Math.round(v)));
}

export function clamp(v: number, lo: number, hi: number): number {
  return Math.max(lo, Math.min(hi, v));
}

/* ------------------------------------------------------------------ *
 *  Formatting helpers
 * ------------------------------------------------------------------ */
export function fmtClock(sec: number | null | undefined): string {
  if (sec == null || !Number.isFinite(sec)) return 'T+--:--.-';
  const neg = sec < 0;
  sec = Math.abs(sec);
  const m = Math.floor(sec / 60);
  const s = sec - m * 60;
  return `${neg ? 'T-' : 'T+'}${String(m).padStart(2, '0')}:${s.toFixed(1).padStart(4, '0')}`;
}

export function fmtUptime(sec: number | null | undefined): string {
  if (sec == null || !Number.isFinite(sec)) return '—';
  const s = Math.max(0, Math.floor(sec));
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const r = s % 60;
  return h > 0
    ? `${h}:${String(m).padStart(2, '0')}:${String(r).padStart(2, '0')}`
    : `${String(m).padStart(2, '0')}:${String(r).padStart(2, '0')}`;
}

export function fmtEventTime(sec: number | null | undefined): string {
  if (sec == null || !Number.isFinite(sec)) return '--:--';
  const s = Math.max(0, Math.floor(sec));
  return `${String(Math.floor(s / 60)).padStart(2, '0')}:${String(s % 60).padStart(2, '0')}`;
}

export function fmtNum(v: number | null | undefined, digits: number): string {
  if (v == null || !Number.isFinite(v)) return '—';
  return Number(v).toFixed(digits);
}

export function niceStep(span: number, targetTicks: number): number {
  if (!(span > 0)) return 1;
  const raw = span / Math.max(1, targetTicks);
  const mag = Math.pow(10, Math.floor(Math.log10(raw)));
  const norm = raw / mag;
  let step: number;
  if (norm <= 1) step = 1;
  else if (norm <= 2) step = 2;
  else if (norm <= 2.5) step = 2.5;
  else if (norm <= 5) step = 5;
  else step = 10;
  return step * mag;
}

export function niceMax(v: number, targetTicks = 5): number {
  if (!(v > 0)) return 1;
  const step = niceStep(v, targetTicks);
  return Math.ceil(v / step - 1e-9) * step;
}

/* ------------------------------------------------------------------ *
 *  Demo flight (mirrors DemoFlight in dashboard.py)
 * ------------------------------------------------------------------ */
export class DemoFlight {
  static readonly PAD_S = 2.0;
  static readonly ARMED_S = 1.5;
  static readonly BURN_S = 1.4;
  static readonly CHUTE_DECEL = 25.0;
  static readonly CHUTE_SPEED = 8.0;
  static readonly LANDED_HOLD_S = 3.5;

  private apogeeTarget: number;
  t = 0;
  uptime = 3.0;
  vbat = 4.14;
  vbus = 0;
  state = 0;
  stateT = 0;
  alt = 0;
  peak = 0;
  vel = 0;
  accel = 0;
  private parachute = false;
  private vbo = 0;
  private netA = 0;

  constructor(apogeeM = 152.0) {
    this.apogeeTarget = apogeeM;
    this.reset();
  }

  reset(): void {
    this.t = 0;
    this.uptime = 3.0;
    this.vbat = 4.14;
    this.vbus = 0;
    this.state = 0;
    this.stateT = 0;
    this.alt = 0;
    this.peak = 0;
    this.vel = 0;
    this.accel = 0;
    this.parachute = false;
    const burn = DemoFlight.BURN_S;
    this.vbo = (-G0 * burn + Math.sqrt(G0 * G0 * burn * burn + 8 * G0 * this.apogeeTarget)) / 2;
    this.netA = this.vbo / burn;
  }

  private enter(state: number): void {
    this.state = state;
    this.stateT = 0;
  }

  step(dt: number): TelemetryRecord {
    this.t += dt;
    this.uptime += dt;
    this.stateT += dt;
    if (this.state === 0) {
      this.accel = 0;
      if (this.stateT >= DemoFlight.PAD_S) this.enter(1);
    } else if (this.state === 1) {
      this.accel = 0;
      if (this.stateT >= DemoFlight.ARMED_S) this.enter(2);
    } else if (this.state === 2) {
      this.accel = this.netA / G0;
      this.vel += this.netA * dt;
      this.alt += this.vel * dt;
      this.peak = Math.max(this.peak, this.alt);
      if (this.stateT >= DemoFlight.BURN_S) this.enter(3);
    } else if (this.state === 3) {
      this.accel = -1;
      this.vel -= G0 * dt;
      this.alt += this.vel * dt;
      this.peak = Math.max(this.peak, this.alt);
      if (this.vel <= 0) {
        this.vel = 0;
        this.accel = 0;
      }
      if (this.alt < this.peak - 1 || this.vel <= 0) {
        this.parachute = false;
        this.enter(4);
      }
    } else if (this.state === 4) {
      if (!this.parachute) {
        this.vel -= DemoFlight.CHUTE_DECEL * dt;
        this.accel = -DemoFlight.CHUTE_DECEL / G0;
        if (this.vel <= -DemoFlight.CHUTE_SPEED) {
          this.vel = -DemoFlight.CHUTE_SPEED;
          this.parachute = true;
          this.accel = 0;
        }
      } else {
        this.accel = 0;
      }
      this.alt += this.vel * dt;
      if (this.alt <= 0) {
        this.alt = 0;
        this.vel = 0;
        this.accel = 0;
        this.enter(5);
      }
    } else {
      this.accel = 0;
      if (this.stateT >= DemoFlight.LANDED_HOLD_S) this.reset();
    }

    this.vbat = Math.max(3.3, this.vbat - 0.0012 * dt);
    const pct = Math.round(clamp((this.vbat - 3.3) / (4.2 - 3.3), 0, 1) * 100);
    const t = this.t;
    const baro = this.alt + 0.12 * Math.sin(t * 2.1);
    const press = 1013.25 * Math.pow(Math.max(0, 1 - baro / 44330), 5.25588) + 0.03 * Math.sin(t * 1.3);
    const temp = 21.6 - 0.0065 * this.alt + 0.05 * Math.sin(t * 0.7);
    // Simulated IMU attitude: gentle sway on the pad, shake on burn, wider sway
    // under the parachute — so the 3D model visibly follows the IMU in demo mode.
    const sway =
      this.state === 0
        ? 0.35
        : this.state === 1
          ? 0.5
          : this.state === 2
            ? 0.55
            : this.state === 3
              ? 1.3
              : this.state === 4
                ? 1.6
                : 0.15;
    const rollDeg = sway * (3.4 * Math.sin(t * 0.9) + 1.1 * Math.sin(t * 2.3 + 0.5));
    const pitchDeg = sway * (2.6 * Math.sin(t * 0.7 + 1.1) + 0.8 * Math.sin(t * 1.9));
    const yawDeg = (((t * (this.state === 4 ? 28 : 9)) % 360) + 360) % 360;
    return {
      type: 'telemetry',
      t: Date.now(),
      flight_state: this.state,
      battery_mv: Math.round(this.vbat * 1000),
      vbus_mv: Math.round(this.vbus * 1000),
      battery_percent: pct,
      alt_m: Math.round(this.alt * 100) / 100,
      peak_m: Math.round(this.peak * 100) / 100,
      accel_g: Math.round(this.accel * 1000) / 1000,
      uptime_s: Math.round(this.uptime * 100) / 100,
      baro_m: Math.round(baro * 100) / 100,
      temp_c: Math.round(temp * 100) / 100,
      press_hpa: Math.round(press * 100) / 100,
      gps_fix: 1,
      gps_sats: 11,
      gps_view: 15,
      lat: 37.4852 + 0.00001 * Math.sin(t * 0.2),
      lon: -122.227 + 0.00001 * Math.cos(t * 0.2),
      gps_alt_m: Math.round((this.alt + 5.2 + 0.3 * Math.sin(t * 1.3)) * 100) / 100,
      vsys_mv: 5020,
      imu_ok: true,
      bme_ok: true,
      pmu_ok: true,
      lora_ok: true,
      enc_count: 0,
      motor_on: false,
      rssi_dbm: Math.round((-61.5 + 3.5 * Math.sin(t * 0.8)) * 10) / 10,
      snr_db: Math.round((8.7 + 1.2 * Math.sin(t * 1.1)) * 100) / 100,
      roll_deg: Math.round(rollDeg * 10) / 10,
      pitch_deg: Math.round(pitchDeg * 10) / 10,
      yaw_deg: Math.round(yawDeg * 10) / 10,
    };
  }
}
