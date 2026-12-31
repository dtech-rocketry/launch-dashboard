import { useEffect, useRef } from 'react';
import * as THREE from 'three';
import { Badge } from '@/components/ui/badge';
import { fmtNum } from '@/lib/telemetry';

interface RocketViewProps {
  state: number | null;
  altitude: number | null;
  peak: number;
  yMax: number;
}

const ASCENT = 6.0;
const ROCKET_SCALE = 0.72;

export function RocketView({ state, altitude, peak, yMax }: RocketViewProps) {
  const hostRef = useRef<HTMLDivElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const markerRef = useRef<HTMLDivElement>(null);
  const targetRef = useRef({ state: 0, alt: 0, yMax: 25 });

  // Keep the animation loop fed with the latest telemetry without re-creating the scene.
  useEffect(() => {
    targetRef.current = { state: state ?? 0, alt: altitude ?? 0, yMax: Math.max(yMax, 1) };
    if (markerRef.current) {
      const pct = yMax > 0 ? Math.max(0, Math.min(1, (altitude ?? 0) / yMax)) : 0;
      markerRef.current.style.top = `${(100 - pct * 100).toFixed(2)}%`;
    }
  }, [state, altitude, yMax]);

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

    const scene = new THREE.Scene();
    const camera = new THREE.PerspectiveCamera(42, 1, 0.1, 150);
    const target = new THREE.Vector3(0, 5.6, 0);
    let camYaw = 0.42;
    let camPitch = 0.07;
    const camDist = 1.0;

    const placeCamera = () => {
      const r = 18.2 * camDist;
      const y = Math.sin(camPitch) * r;
      const h = Math.cos(camPitch) * r;
      camera.position.set(target.x + Math.sin(camYaw) * h, target.y + y, target.z + Math.cos(camYaw) * h);
      camera.lookAt(target);
    };

    // Lights (monochrome studio rig, tuned for shading contrast on the white hull)
    scene.add(new THREE.HemisphereLight(0xffffff, 0x050505, 0.75));
    const key = new THREE.DirectionalLight(0xffffff, 1.55);
    key.position.set(7, 14, 10);
    scene.add(key);
    const rim = new THREE.DirectionalLight(0xffffff, 0.55);
    rim.position.set(-9, 5, -7);
    scene.add(rim);

    // Stars
    const starPos: number[] = [];
    for (let i = 0; i < 260; i++) {
      starPos.push((Math.random() - 0.5) * 80, Math.random() * 36 - 2, -Math.random() * 45 - 12);
    }
    const starGeo = new THREE.BufferGeometry();
    starGeo.setAttribute('position', new THREE.Float32BufferAttribute(starPos, 3));
    const stars = new THREE.Points(
      starGeo,
      new THREE.PointsMaterial({ color: 0xffffff, size: 0.22, transparent: true, opacity: 0.7, depthWrite: false }),
    );
    scene.add(stars);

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

    // Rocket
    const rocket = new THREE.Group();
    rocket.scale.setScalar(ROCKET_SCALE);
    scene.add(rocket);

    const hullMat = new THREE.MeshStandardMaterial({ color: 0xf2f2f2, metalness: 0.4, roughness: 0.3 });
    const noseMat = new THREE.MeshStandardMaterial({ color: 0x121212, metalness: 0.5, roughness: 0.35 });
    const finMat = new THREE.MeshStandardMaterial({ color: 0x8c8c8c, metalness: 0.55, roughness: 0.38 });
    const darkMat = new THREE.MeshStandardMaterial({ color: 0x242424, metalness: 0.8, roughness: 0.35 });
    const bandMat = new THREE.MeshStandardMaterial({
      color: 0xffffff,
      emissive: 0xffffff,
      emissiveIntensity: 0.55,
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
    rocket.add(body, nose, band, nozzle);

    // Fins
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
      rocket.add(fin);
    }

    // Airbrake flaps on vertical hinges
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
      rocket.add(hinge);
      flaps.push(hinge);
    }

    // Engine flame + light
    const flame = new THREE.Mesh(
      new THREE.ConeGeometry(0.36, 1.8, 20, 1, true),
      new THREE.MeshBasicMaterial({ color: 0xdddddd, transparent: true, opacity: 0.8, depthWrite: false }),
    );
    flame.rotation.x = Math.PI;
    flame.position.y = -0.55;
    flame.visible = false;
    const flameInner = new THREE.Mesh(
      new THREE.ConeGeometry(0.2, 1.15, 16, 1, true),
      new THREE.MeshBasicMaterial({ color: 0xffffff, transparent: true, opacity: 0.95, depthWrite: false }),
    );
    flameInner.rotation.x = Math.PI;
    flameInner.position.y = -0.35;
    flameInner.visible = false;
    const glow = new THREE.PointLight(0xffffff, 0, 12, 2);
    glow.position.set(0, -0.8, 0);
    rocket.add(flame, flameInner, glow);

    // Parachute (DESCENT)
    const chute = new THREE.Group();
    const CHUTE_Y = 8.4;
    const CHUTE_R = 1.8;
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
      riserPts.push(new THREE.Vector3(Math.cos(a) * rr, ry, Math.sin(a) * rr), new THREE.Vector3(0, 6.82, 0));
    }
    chute.add(
      new THREE.LineSegments(
        new THREE.BufferGeometry().setFromPoints(riserPts),
        new THREE.LineBasicMaterial({ color: 0xcfcfcf, transparent: true, opacity: 0.6 }),
      ),
    );
    chute.visible = false;
    rocket.add(chute);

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
      spin += dt * 0.28;
      rocket.rotation.y = spin;
      rocket.position.y = altDisp;

      const burning = state === 2;
      const flick = 0.84 + 0.22 * Math.sin(now * 0.031) + 0.08 * Math.sin(now * 0.073);
      flame.visible = burning;
      flameInner.visible = burning;
      if (burning) {
        flame.scale.set(flick, 0.72 + 0.42 * flick, flick);
        flameInner.scale.set(flick, 0.9 + 0.25 * flick, flick);
      }
      glow.intensity = burning ? 18 * flick : 0;
      rocket.position.x = burning ? Math.sin(now * 0.05) * 0.025 : 0;
      for (const h of flaps) h.rotation.y = -(h.userData.baseAngle as number) - (1 - deploy) * (Math.PI / 2);
      flapMat.emissiveIntensity = 0.08 + deploy * 0.45;
      chute.visible = state === 4;
      rocket.rotation.z = state === 4 ? Math.sin(now * 0.002) * 0.07 : 0;
      bandMat.emissiveIntensity = 0.45 + 0.15 * Math.sin(now * 0.004);

      renderer.render(scene, camera);
    };
    raf = requestAnimationFrame(frame);

    return () => {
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
    // Scene is created once; live values come through targetRef.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const ticks = [0, 1, 2, 3, 4].map((i) => ({ frac: i / 4, label: `${Math.round((yMax * i) / 4)} m` }));
  const altPct = yMax > 0 ? Math.max(0, Math.min(1, (altitude ?? 0) / yMax)) : 0;

  return (
    <div ref={hostRef} className="relative h-full w-full overflow-hidden bg-black">
      <canvas ref={canvasRef} className="absolute inset-0 h-full w-full cursor-grab touch-none active:cursor-grabbing" />
      <div className="pointer-events-none absolute left-3 top-3 flex gap-1.5">
        <Badge variant="outline" className="border-white/15 bg-black/60 font-mono text-[11px] font-medium text-neutral-300 backdrop-blur-sm">
          ALT <span className="tnum text-white">{altitude == null ? '—' : `${fmtNum(altitude, 1)} m`}</span>
        </Badge>
        <Badge variant="outline" className="border-white/15 bg-black/60 font-mono text-[11px] font-medium text-neutral-300 backdrop-blur-sm">
          APOGEE <span className="tnum text-white">{peak > 0 ? `${fmtNum(peak, 1)} m` : '—'}</span>
        </Badge>
      </div>
      <div className="pointer-events-none absolute bottom-3 left-3 text-[10.5px] tracking-wide text-neutral-500">
        drag to orbit · engine light on burn · airbrakes in descent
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
