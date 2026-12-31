import { useEffect, useRef } from 'react';
import * as THREE from 'three';
import { Badge } from '@/components/ui/badge';
import { fmtNum } from '@/lib/telemetry';

interface RocketViewProps {
  state: number | null;
  altitude: number | null;
  peak: number;
  yMax: number;
  /**
   * IMU attitude estimate in degrees, relative to the calibrated pad pose,
   * using the rocket convention: roll = spin about the rocket's long axis
   * (body Z), pitch = about body Y, yaw = sideways lean about body X.
   */
  roll: number | null;
  pitch: number | null;
  yaw: number | null;
}

/** Rocket length in world units; the model tail sits at y=0, nose at y=MODEL_HEIGHT. */
const MODEL_HEIGHT = 4.9;
const ASCENT = 5.6;

/* ------------------------------------------------------------------ *
 *  Real rocket mesh (decimated from the team's static-assembly.stl,
 *  see tools/simplify-stl.mjs -> "RKT1" binary: header + Float32 verts
 *  + Uint32 indices)
 * ------------------------------------------------------------------ */
interface RocketMeta {
  rocketLengthMm: number;
  assemblyCenterMm: number[];
  flaps: {
    label: string;
    file: string;
    hingeCenterWorldMm: number[];
    hingeRelativeToAssemblyMm: number[];
    hingeAxisWorld: number[];
    openRotationSign: number;
  }[];
}

async function loadRkt(url: string): Promise<THREE.BufferGeometry> {
  const res = await fetch(url);
  if (!res.ok) throw new Error(`HTTP ${res.status} for ${url}`);
  const buf = await res.arrayBuffer();
  const dv = new DataView(buf);
  const magic = String.fromCharCode(dv.getUint8(0), dv.getUint8(1), dv.getUint8(2), dv.getUint8(3));
  if (magic !== 'RKT1') throw new Error('bad mesh magic');
  const nVerts = dv.getUint32(4, true);
  const nTris = dv.getUint32(8, true);
  const positions = new Float32Array(buf.slice(12, 12 + nVerts * 12));
  const indices = new Uint32Array(buf.slice(12 + nVerts * 12, 12 + nVerts * 12 + nTris * 12));
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.BufferAttribute(positions, 3));
  geo.setIndex(new THREE.BufferAttribute(indices, 1));
  geo.computeVertexNormals();
  return geo;
}

/* ------------------------------------------------------------------ *
 *  Procedural fallback rocket (only used if the model assets fail to load)
 * ------------------------------------------------------------------ */
function buildFallbackRocket(): { group: THREE.Group; flaps: THREE.Group[]; flapMat: THREE.MeshStandardMaterial } {
  const group = new THREE.Group();
  const hullMat = new THREE.MeshStandardMaterial({ color: 0xf2f2f2, metalness: 0.4, roughness: 0.3 });
  const noseMat = new THREE.MeshStandardMaterial({ color: 0x121212, metalness: 0.5, roughness: 0.35 });
  const finMat = new THREE.MeshStandardMaterial({ color: 0x8c8c8c, metalness: 0.55, roughness: 0.38 });
  const darkMat = new THREE.MeshStandardMaterial({ color: 0x242424, metalness: 0.8, roughness: 0.35 });
  const bandMat = new THREE.MeshStandardMaterial({
    color: 0xffffff,
    emissive: 0xffffff,
    emissiveIntensity: 0.5,
    metalness: 0.3,
    roughness: 0.4,
  });
  const body = new THREE.Mesh(new THREE.CylinderGeometry(0.55, 0.55, 4.8, 40), hullMat);
  body.position.y = 2.9;
  const nose = new THREE.Mesh(new THREE.ConeGeometry(0.55, 1.7, 40), noseMat);
  nose.position.y = 6.05;
  const band = new THREE.Mesh(new THREE.CylinderGeometry(0.565, 0.565, 0.2, 40, 1, true), bandMat);
  band.position.y = 4.95;
  const nozzle = new THREE.Mesh(new THREE.CylinderGeometry(0.34, 0.44, 0.5, 24), darkMat);
  nozzle.position.y = 0.27;
  group.add(body, nose, band, nozzle);

  const finShape = new THREE.Shape();
  finShape.moveTo(0.5, 0.35);
  finShape.lineTo(1.32, 0.02);
  finShape.lineTo(1.32, 0.42);
  finShape.lineTo(0.5, 1.65);
  finShape.lineTo(0.5, 0.35);
  const finGeo = new THREE.ExtrudeGeometry(finShape, { depth: 0.07, bevelEnabled: false });
  finGeo.translate(0, 0, -0.035);
  for (let i = 0; i < 4; i++) {
    const fin = new THREE.Mesh(finGeo, finMat);
    fin.rotation.y = (i * Math.PI) / 2 + Math.PI / 4;
    group.add(fin);
  }

  const flapGeo = new THREE.BoxGeometry(0.62, 0.78, 0.06);
  const flapMat = new THREE.MeshStandardMaterial({
    color: 0xd4d4d4,
    metalness: 0.4,
    roughness: 0.45,
    emissive: 0xffffff,
    emissiveIntensity: 0.08,
  });
  const flaps: THREE.Group[] = [];
  for (let i = 0; i < 4; i++) {
    const a = (i * Math.PI) / 2;
    const hinge = new THREE.Group();
    hinge.position.set(Math.cos(a) * 0.56, 3.75, Math.sin(a) * 0.56);
    hinge.userData.baseAngle = a;
    const panel = new THREE.Mesh(flapGeo, flapMat);
    panel.position.set(0.31, 0, 0);
    hinge.add(panel);
    group.add(hinge);
    flaps.push(hinge);
  }
  group.scale.setScalar(0.71); // 6.9 * 0.71 ≈ MODEL_HEIGHT
  return { group, flaps, flapMat };
}

export function RocketView({ state, altitude, peak, yMax, roll, pitch, yaw }: RocketViewProps) {
  const hostRef = useRef<HTMLDivElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const markerRef = useRef<HTMLDivElement>(null);
  const targetRef = useRef({
    state: 0,
    alt: 0,
    yMax: 25,
    hasAtt: false,
    roll: 0,
    pitch: 0,
    yaw: 0,
  });

  const hasAtt = roll != null && pitch != null && yaw != null;

  // Keep the animation loop fed with the latest telemetry without re-creating the scene.
  useEffect(() => {
    targetRef.current = {
      state: state ?? 0,
      alt: altitude ?? 0,
      yMax: Math.max(yMax, 1),
      hasAtt: roll != null && pitch != null && yaw != null,
      roll: roll ?? 0,
      pitch: pitch ?? 0,
      yaw: yaw ?? 0,
    };
    if (markerRef.current) {
      const pct = yMax > 0 ? Math.max(0, Math.min(1, (altitude ?? 0) / yMax)) : 0;
      markerRef.current.style.top = `${(100 - pct * 100).toFixed(2)}%`;
    }
  }, [state, altitude, yMax, roll, pitch, yaw]);

  useEffect(() => {
    const host = hostRef.current;
    const canvas = canvasRef.current;
    if (!host || !canvas) return;

    let renderer: THREE.WebGLRenderer;
    try {
      renderer = new THREE.WebGLRenderer({ canvas, antialias: true, alpha: true, powerPreference: 'high-performance' });
    } catch {
      return;
    }
    renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
    renderer.outputColorSpace = THREE.SRGBColorSpace;

    let disposed = false;
    const scene = new THREE.Scene();
    const camera = new THREE.PerspectiveCamera(42, 1, 0.1, 150);
    const target = new THREE.Vector3(0, 5.9, 0);
    let camYaw = 0.42;
    let camPitch = 0.07;
    const placeCamera = () => {
      const r = 20.5;
      const y = Math.sin(camPitch) * r;
      const h = Math.cos(camPitch) * r;
      camera.position.set(target.x + Math.sin(camYaw) * h, target.y + y, target.z + Math.cos(camYaw) * h);
      camera.lookAt(target);
    };

    // Monochrome studio lights
    scene.add(new THREE.HemisphereLight(0xffffff, 0x050505, 0.8));
    const key = new THREE.DirectionalLight(0xffffff, 1.7);
    key.position.set(7, 14, 10);
    scene.add(key);
    const rim = new THREE.DirectionalLight(0xffffff, 0.6);
    rim.position.set(-9, 5, -7);
    scene.add(rim);

    // Stars
    const starPos: number[] = [];
    for (let i = 0; i < 260; i++) {
      starPos.push((Math.random() - 0.5) * 80, Math.random() * 36 - 2, -Math.random() * 45 - 12);
    }
    const starGeo = new THREE.BufferGeometry();
    starGeo.setAttribute('position', new THREE.Float32BufferAttribute(starPos, 3));
    scene.add(
      new THREE.Points(
        starGeo,
        new THREE.PointsMaterial({ color: 0xffffff, size: 0.22, transparent: true, opacity: 0.7, depthWrite: false }),
      ),
    );

    // Pad + accent ring
    const pad = new THREE.Mesh(
      new THREE.CylinderGeometry(2.3, 2.5, 0.22, 44),
      new THREE.MeshStandardMaterial({ color: 0x161616, metalness: 0.4, roughness: 0.6 }),
    );
    pad.position.y = -0.11;
    scene.add(pad);
    const ring = new THREE.Mesh(
      new THREE.TorusGeometry(1.95, 0.04, 10, 64),
      new THREE.MeshBasicMaterial({ color: 0xffffff, transparent: true, opacity: 0.35 }),
    );
    ring.rotation.x = Math.PI / 2;
    ring.position.y = 0.02;
    scene.add(ring);

    // attitude group: carries altitude position + IMU orientation (body→scene)
    const attitude = new THREE.Group();
    scene.add(attitude);

    // visual group: maps model coordinates (Z = rocket axis, centred) to scene
    // Y-up with the tail at y = 0: rotate -90° about X then lift by half length.
    const visual = new THREE.Group();
    visual.rotation.x = -Math.PI / 2;
    visual.position.y = 0;
    attitude.add(visual);

    const hullMat = new THREE.MeshStandardMaterial({
      color: 0xe9e9e9,
      metalness: 0.35,
      roughness: 0.42,
      side: THREE.DoubleSide,
    });
    const flapMat = new THREE.MeshStandardMaterial({
      color: 0xc4c4c4,
      metalness: 0.45,
      roughness: 0.4,
      emissive: 0xffffff,
      emissiveIntensity: 0.08,
      side: THREE.DoubleSide,
    });

    // Procedural fallback rocket (Y-up, tail at origin) wrapped so it lives in
    // the same "model" space as the real STL (Z-up, centred): undo the visual
    // rotation locally with +90° about X.
    const fb = buildFallbackRocket();
    fb.group.rotation.x = Math.PI / 2;
    visual.add(fb.group);
    let fallbackActive = true;
    let realFlaps: { pivot: THREE.Group; axis: THREE.Vector3; sign: number }[] = [];

    // Engine flame + light (tail at y = 0 in attitude space)
    const flame = new THREE.Mesh(
      new THREE.ConeGeometry(0.36, 1.8, 20, 1, true),
      new THREE.MeshBasicMaterial({ color: 0xdddddd, transparent: true, opacity: 0.8, depthWrite: false }),
    );
    flame.rotation.x = Math.PI;
    flame.position.y = -0.65;
    flame.visible = false;
    const flameInner = new THREE.Mesh(
      new THREE.ConeGeometry(0.2, 1.15, 16, 1, true),
      new THREE.MeshBasicMaterial({ color: 0xffffff, transparent: true, opacity: 0.95, depthWrite: false }),
    );
    flameInner.rotation.x = Math.PI;
    flameInner.position.y = -0.45;
    flameInner.visible = false;
    const glow = new THREE.PointLight(0xffffff, 0, 12, 2);
    glow.position.set(0, -0.9, 0);
    attitude.add(flame, flameInner, glow);

    // Parachute (shown in DESCENT): canopy above the nose + 8 risers
    const chute = new THREE.Group();
    const CHUTE_Y = MODEL_HEIGHT + 1.9;
    const CHUTE_R = 1.7;
    const canopy = new THREE.Mesh(
      new THREE.SphereGeometry(CHUTE_R, 28, 14, 0, Math.PI * 2, 0, Math.PI * 0.42),
      new THREE.MeshStandardMaterial({
        color: 0xf0f0f0,
        roughness: 0.8,
        metalness: 0.05,
        side: THREE.DoubleSide,
        emissive: 0x1a1a1a,
        emissiveIntensity: 0.4,
      }),
    );
    canopy.position.y = CHUTE_Y;
    chute.add(canopy);
    const riserPts: THREE.Vector3[] = [];
    const rr = CHUTE_R * Math.sin(Math.PI * 0.42);
    const ry = CHUTE_Y + CHUTE_R * Math.cos(Math.PI * 0.42);
    for (let i = 0; i < 8; i++) {
      const a = (i / 8) * Math.PI * 2;
      riserPts.push(
        new THREE.Vector3(Math.cos(a) * rr, ry, Math.sin(a) * rr),
        new THREE.Vector3(0, MODEL_HEIGHT + 0.05, 0),
      );
    }
    chute.add(
      new THREE.LineSegments(
        new THREE.BufferGeometry().setFromPoints(riserPts),
        new THREE.LineBasicMaterial({ color: 0xcfcfcf, transparent: true, opacity: 0.6 }),
      ),
    );
    chute.visible = false;
    attitude.add(chute);

    // Load the team's real rocket assembly + airbrake flaps (decimated STL -> RKT1)
    (async () => {
      try {
        const base = import.meta.env.BASE_URL || './';
        const metaRes = await fetch(`${base}models/rocket.json`);
        if (!metaRes.ok) throw new Error(`HTTP ${metaRes.status} for rocket.json`);
        const meta = (await metaRes.json()) as RocketMeta;
        if (disposed) return;
        const scale = MODEL_HEIGHT / Math.max(Number(meta.rocketLengthMm) || 1000, 1);
        const c = meta.assemblyCenterMm || [0, 0, 0];

        const assemblyGeo = await loadRkt(`${base}models/rocket.bin`);
        assemblyGeo.translate(-c[0], -c[1], -c[2]);
        assemblyGeo.scale(scale, scale, scale);
        const assembly = new THREE.Mesh(assemblyGeo, hullMat);

        const flaps: { pivot: THREE.Group; axis: THREE.Vector3; sign: number }[] = [];
        for (const f of meta.flaps || []) {
          const geo = await loadRkt(`${base}models/${f.file}`);
          geo.translate(-f.hingeCenterWorldMm[0], -f.hingeCenterWorldMm[1], -f.hingeCenterWorldMm[2]);
          geo.scale(scale, scale, scale);
          const pivot = new THREE.Group();
          pivot.position.set(
            f.hingeRelativeToAssemblyMm[0] * scale,
            f.hingeRelativeToAssemblyMm[1] * scale,
            f.hingeRelativeToAssemblyMm[2] * scale,
          );
          pivot.add(new THREE.Mesh(geo, flapMat));
          flaps.push({
            pivot,
            axis: new THREE.Vector3(f.hingeAxisWorld[0], f.hingeAxisWorld[1], f.hingeAxisWorld[2]).normalize(),
            sign: Number(f.openRotationSign || 1),
          });
        }
        if (disposed) return;

        // swap fallback -> real model
        visual.remove(fb.group);
        visual.position.y = MODEL_HEIGHT / 2; // model is centred on z=0 -> centre at y = L/2
        visual.add(assembly);
        for (const f of flaps) visual.add(f.pivot);
        realFlaps = flaps;
        fallbackActive = false;
      } catch {
        // keep the procedural fallback (e.g. opened without the models folder)
      }
    })();

    // Sizing
    let W = 1;
    let H = 1;
    const resize = () => {
      const rect = host.getBoundingClientRect();
      if (rect.width < 10 || rect.height < 10) return;
      W = rect.width;
      H = rect.height;
      renderer.setSize(W, H, false);
      camera.aspect = W / H;
      camera.updateProjectionMatrix();
      placeCamera();
    };
    resize();
    const ro = new ResizeObserver(resize);
    ro.observe(host);
    placeCamera();

    // Drag to orbit
    let dragging = false;
    let lastX = 0;
    let lastY = 0;
    const onDown = (e: PointerEvent) => {
      dragging = true;
      lastX = e.clientX;
      lastY = e.clientY;
      try {
        canvas.setPointerCapture(e.pointerId);
      } catch {
        /* ignore */
      }
    };
    const onMove = (e: PointerEvent) => {
      if (!dragging) return;
      camYaw -= (e.clientX - lastX) * 0.008;
      camPitch = Math.max(-0.12, Math.min(0.7, camPitch + (e.clientY - lastY) * 0.006));
      lastX = e.clientX;
      lastY = e.clientY;
      placeCamera();
    };
    const onUp = () => {
      dragging = false;
    };
    canvas.addEventListener('pointerdown', onDown);
    canvas.addEventListener('pointermove', onMove);
    canvas.addEventListener('pointerup', onUp);
    canvas.addEventListener('pointercancel', onUp);

    // Quaternion helpers (reused every frame)
    const X_AXIS = new THREE.Vector3(1, 0, 0);
    const Y_AXIS = new THREE.Vector3(0, 1, 0);
    const qM = new THREE.Quaternion().setFromAxisAngle(X_AXIS, -Math.PI / 2); // model(Z-up) -> scene(Y-up)
    const qMInv = qM.clone().invert();
    const qBody = new THREE.Quaternion();
    const qTmp = new THREE.Quaternion();
    const qScene = new THREE.Quaternion();
    const qYaw = new THREE.Quaternion();
    const qTarget = new THREE.Quaternion();

    // Animation loop
    let altDisp = 0;
    let deploy = 0;
    let spin = 0;
    let lastT = performance.now();
    let raf = 0;
    const frame = (now: number) => {
      raf = requestAnimationFrame(frame);
      const dt = Math.min(0.05, Math.max(0, (now - lastT) / 1000));
      lastT = now;
      if (document.hidden || W < 10) return;

      const tgt = targetRef.current;
      const state = tgt.state;
      const alt = tgt.alt;
      const targetAlt = Math.max(0, Math.min(1, alt / tgt.yMax)) * ASCENT;
      altDisp += (targetAlt - altDisp) * Math.min(1, dt * 3.5);

      const depTarget = state === 4 ? 1 : state === 3 ? 0.12 : 0;
      deploy += (depTarget - deploy) * Math.min(1, dt * 4);

      // ---- orientation: IMU attitude when available, slow free spin otherwise
      if (tgt.hasAtt) {
        // Rocket convention: roll spins the rocket about its long axis (body Z,
        // scene Y after the model Z-up -> scene Y-up mapping); pitch is about
        // body Y (= scene -Z); yaw is the sideways lean about body X.
        const a = THREE.MathUtils.degToRad(tgt.yaw);
        const g = THREE.MathUtils.degToRad(tgt.pitch);
        const r = THREE.MathUtils.degToRad(tgt.roll);
        // body-frame tilt: R_y(pitch) * R_x(yaw), conjugated into scene axes
        qBody.setFromAxisAngle(Y_AXIS, g).multiply(qTmp.setFromAxisAngle(X_AXIS, a));
        qScene.copy(qM).multiply(qBody).multiply(qMInv);
        qYaw.setFromAxisAngle(Y_AXIS, r); // long-axis spin = roll
        qTarget.copy(qYaw).multiply(qScene);
      } else {
        spin += dt * 0.28;
        qTarget.setFromAxisAngle(Y_AXIS, spin);
      }
      const k = 1 - Math.exp(-dt * 8);
      attitude.quaternion.slerp(qTarget, k);
      attitude.position.y = altDisp;

      // ---- engine
      const burning = state === 2;
      const flick = 0.84 + 0.22 * Math.sin(now * 0.031) + 0.08 * Math.sin(now * 0.073);
      flame.visible = burning;
      flameInner.visible = burning;
      if (burning) {
        flame.scale.set(flick, 0.72 + 0.42 * flick, flick);
        flameInner.scale.set(flick, 0.9 + 0.25 * flick, flick);
      }
      glow.intensity = burning ? 18 * flick : 0;
      attitude.position.x = burning ? Math.sin(now * 0.05) * 0.025 : 0;

      // ---- airbrakes: real flaps hinge about their CAD axes; fallback hinges rotate.y
      if (realFlaps.length) {
        const brake = THREE.MathUtils.degToRad(deploy * 42);
        for (const f of realFlaps) f.pivot.setRotationFromAxisAngle(f.axis, f.sign * brake);
      } else if (fallbackActive) {
        for (const h of fb.flaps) h.rotation.y = -(h.userData.baseAngle as number) - (1 - deploy) * (Math.PI / 2);
      }
      flapMat.emissiveIntensity = 0.08 + deploy * 0.45;

      chute.visible = state === 4;
      renderer.render(scene, camera);
    };
    raf = requestAnimationFrame(frame);

    return () => {
      disposed = true;
      cancelAnimationFrame(raf);
      ro.disconnect();
      canvas.removeEventListener('pointerdown', onDown);
      canvas.removeEventListener('pointermove', onMove);
      canvas.removeEventListener('pointerup', onUp);
      canvas.removeEventListener('pointercancel', onUp);
      renderer.dispose();
      scene.traverse((obj) => {
        const mesh = obj as THREE.Mesh;
        if (mesh.geometry) mesh.geometry.dispose();
        const mat = (mesh as unknown as { material?: THREE.Material | THREE.Material[] }).material;
        if (Array.isArray(mat)) mat.forEach((m) => m.dispose());
        else if (mat) mat.dispose();
      });
    };
  }, []);

  const ticks = [0, 1, 2, 3, 4].map((i) => ({ frac: i / 4, label: `${Math.round((yMax * i) / 4)} m` }));
  const altPct = yMax > 0 ? Math.max(0, Math.min(1, (altitude ?? 0) / yMax)) : 0;

  return (
    <div ref={hostRef} className="relative h-full w-full overflow-hidden bg-black">
      <canvas ref={canvasRef} className="absolute inset-0 h-full w-full cursor-grab touch-none active:cursor-grabbing" />
      <div className="pointer-events-none absolute left-3 top-3 flex flex-wrap gap-1.5 pr-28">
        <Badge variant="outline" className="border-white/15 bg-black/60 font-mono text-[11px] font-medium text-neutral-300 backdrop-blur-sm">
          ALT <span className="tnum text-white">{altitude == null ? '—' : `${fmtNum(altitude, 1)} m`}</span>
        </Badge>
        <Badge variant="outline" className="border-white/15 bg-black/60 font-mono text-[11px] font-medium text-neutral-300 backdrop-blur-sm">
          APOGEE <span className="tnum text-white">{peak > 0 ? `${fmtNum(peak, 1)} m` : '—'}</span>
        </Badge>
        {hasAtt ? (
          <Badge variant="outline" className="border-white/15 bg-black/60 font-mono text-[11px] font-medium text-neutral-300 backdrop-blur-sm">
            IMU <span className="tnum text-white">R {fmtNum(roll, 1)}° P {fmtNum(pitch, 1)}° Y {fmtNum(yaw, 0)}°</span>
          </Badge>
        ) : null}
      </div>
      <div className="pointer-events-none absolute bottom-3 left-3 text-[10.5px] tracking-wide text-neutral-500">
        drag to orbit · orientation follows IMU · airbrakes in descent
      </div>
      <div className="pointer-events-none absolute bottom-5 right-3 top-5 w-24">
        <div className="absolute bottom-0 right-1.5 top-0 w-px bg-white/15" />
        {ticks.map((t) => (
          <div
            key={t.frac}
            className="absolute right-4 -translate-y-1/2 whitespace-nowrap pr-1 font-mono text-[10px] text-neutral-500"
            style={{ top: `${(1 - t.frac) * 100}%` }}
          >
            {t.label}
            <span className="absolute -right-3 top-1/2 h-px w-2 bg-white/25" />
          </div>
        ))}
        <div
          ref={markerRef}
          className="absolute right-0 h-3 w-3 -translate-y-1/2 rounded-full bg-white shadow-[0_0_12px_2px_rgba(255,255,255,0.55)] transition-all duration-150 ease-linear"
          style={{ top: `${(100 - altPct * 100).toFixed(2)}%` }}
        />
      </div>
    </div>
  );
}
