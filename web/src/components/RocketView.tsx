import { useEffect, useRef } from 'react';
import * as THREE from 'three';
interface RocketViewProps {
  annotate: boolean;
  wire: boolean;
  section: boolean;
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
function buildFallbackRocket(): {
  group: THREE.Group;
  flaps: THREE.Group[];
  flapMat: THREE.MeshStandardMaterial;
} {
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

export function RocketView({ annotate, wire, section, roll, pitch, yaw }: RocketViewProps) {
  const hostRef = useRef<HTMLDivElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const targetRef = useRef({ annotate, wire, section, roll, pitch, yaw });
  useEffect(() => {
    targetRef.current = { annotate, wire, section, roll, pitch, yaw };
  }, [annotate, wire, section, roll, pitch, yaw]);
  useEffect(() => {
    const host = hostRef.current;
    const canvas = canvasRef.current;
    if (!host || !canvas) return;

    let renderer: THREE.WebGLRenderer;
    try {
      renderer = new THREE.WebGLRenderer({
        canvas,
        antialias: true,
        alpha: true,
        powerPreference: 'high-performance',
      });
    } catch {
      host.dataset.error = 'WebGL unavailable';
      return;
    }
    renderer.localClippingEnabled = true;
    renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
    renderer.outputColorSpace = THREE.SRGBColorSpace;

    let disposed = false;
    const labelLines = host.querySelectorAll<SVGPathElement>('path');
    const labelText = host.querySelectorAll<SVGTextElement>('text');
    const projected = new THREE.Vector3();
    const marks = [new THREE.Vector3(0, MODEL_HEIGHT, 0), new THREE.Vector3(), new THREE.Vector3()];
    let hasModel = false;
    const scene = new THREE.Scene();
    const camera = new THREE.OrthographicCamera(-3, 3, 3, -3, 0.1, 150);
    const target = new THREE.Vector3(0, 5.9, 0);
    let camYaw = 0.42;
    let camPitch = 0.07;
    const plane = new THREE.Plane();
    const normal = new THREE.Vector3();
    const clips = [plane];
    const emptyPlanes: THREE.Plane[] = [];
    const placeCamera = () => {
      const r = 20.5;
      const y = Math.sin(camPitch) * r;
      const h = Math.cos(camPitch) * r;
      camera.position.set(target.x + Math.sin(camYaw) * h, target.y + y, target.z + Math.cos(camYaw) * h);
      camera.lookAt(target);
    };

    // Monochrome studio lights
    scene.add(new THREE.HemisphereLight(0xffffff, 0x050505, 1.1));
    const key = new THREE.DirectionalLight(0xffffff, 2.5);
    key.position.set(7, 14, 10);
    scene.add(key);
    const rim = new THREE.DirectionalLight(0xffffff, 1.6);
    rim.position.set(-9, 5, -7);
    scene.add(rim);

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
      metalness: 0.14,
      roughness: 0.34,
      side: THREE.DoubleSide,
    });
    // Paint in model coordinates so the markings follow the airframe during orbit and roll.
    hullMat.onBeforeCompile = (shader) => {
      shader.vertexShader =
        'varying vec3 hullPoint;\n' +
        shader.vertexShader.replace(
          '#include <begin_vertex>',
          '#include <begin_vertex>\nhullPoint=position;',
        );
      shader.fragmentShader =
        'varying vec3 hullPoint;\n' +
        shader.fragmentShader.replace(
          '#include <color_fragment>',
          `
        #include <color_fragment>
        float h=hullPoint.z / 4.9 + 0.5;
        float radius=length(hullPoint.xy);
        float paint=1.;
        if(h>.852)paint=.19;
        if(h<.18 && radius>.167)paint=.32;
        if(h<.048)paint=.22;
        if(abs(h-.83)<.005||abs(h-.785)<.018||abs(h-.24)<.009||abs(h-.214)<.004)paint=.065;
        if(h>.29&&h<.68&&abs(hullPoint.x)<.02&&hullPoint.y>0.)paint=.08;
        diffuseColor.rgb*=paint;
      `,
        );
    };
    const flapMat = new THREE.MeshStandardMaterial({
      color: 0x555555,
      metalness: 0.45,
      roughness: 0.4,
      emissive: 0xffffff,
      emissiveIntensity: 0.015,
      side: THREE.DoubleSide,
    });

    // Procedural fallback rocket (Y-up, tail at origin) wrapped so it lives in
    // the same "model" space as the real STL (Z-up, centred): undo the visual
    // rotation locally with +90° about X.
    const fb = buildFallbackRocket();
    fb.group.rotation.x = Math.PI / 2;
    visual.add(fb.group);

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
        // Restore radial shading on the cylindrical skin without moving vertices.
        const xyz = assemblyGeo.getAttribute('position');
        const normals = assemblyGeo.getAttribute('normal');
        for (let i = 0; i < xyz.count; i++) {
          const x = xyz.getX(i),
            y = xyz.getY(i),
            radius = Math.hypot(x, y);
          const fraction = xyz.getZ(i) / MODEL_HEIGHT + 0.5;
          if (
            fraction > 0.185 &&
            fraction < 0.85 &&
            radius / scale > 31 &&
            radius / scale < 34.5 &&
            Math.abs(normals.getZ(i)) < 0.8
          ) {
            normals.setXYZ(i, x / radius, y / radius, 0);
          }
        }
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
            axis: new THREE.Vector3(
              f.hingeAxisWorld[0],
              f.hingeAxisWorld[1],
              f.hingeAxisWorld[2],
            ).normalize(),
            sign: Number(f.openRotationSign || 1),
          });
        }
        if (disposed) return;

        // swap fallback -> real model
        visual.remove(fb.group);
        visual.position.y = MODEL_HEIGHT / 2; // model is centred on z=0 -> centre at y = L/2
        visual.add(assembly);
        marks[1].set(0, MODEL_HEIGHT / 2 + (flaps[0]?.pivot.position.z ?? 0), 0);
        hasModel = true;
        for (const f of flaps) visual.add(f.pivot);
      } catch {
        if (!disposed) host.dataset.error = 'Fallback geometry';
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
      camera.right = (3 * W) / H;
      camera.left = -camera.right;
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
    const zoom = (event: WheelEvent) => {
      if (event.ctrlKey) return;
      event.preventDefault();
      camera.zoom = THREE.MathUtils.clamp(camera.zoom * Math.exp(-event.deltaY * 0.001), 0.75, 4);
      camera.updateProjectionMatrix();
    };
    canvas.addEventListener('wheel', zoom, { passive: false });
    canvas.ondblclick = () => {
      camera.zoom = 1;
      camera.updateProjectionMatrix();
      camYaw = 0.42;
      camPitch = 0.07;
      placeCamera();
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
    let lastT = performance.now();
    let raf = 0;
    const frame = (now: number) => {
      raf = host.ownerDocument.defaultView?.requestAnimationFrame(frame) ?? 0;
      const dt = Math.min(0.05, Math.max(0, (now - lastT) / 1000));
      lastT = now;
      if (canvas.ownerDocument.hidden || W < 10) return;

      const tgt = targetRef.current;
      hullMat.wireframe = flapMat.wireframe = tgt.wire;
      if (tgt.pitch != null && tgt.yaw != null && tgt.roll != null) {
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
        qTarget.identity();
      }
      attitude.quaternion.slerp(qTarget, 1 - Math.exp(-dt * 16));
      target.set(0, MODEL_HEIGHT / 2, 0).applyQuaternion(attitude.quaternion);
      placeCamera();
      plane.setFromNormalAndCoplanarPoint(normal.subVectors(target, camera.position).normalize(), target);
      renderer.clippingPlanes = tgt.section ? clips : emptyPlanes;
      renderer.render(scene, camera);
      if (tgt.annotate && hasModel) {
        marks.forEach((mark, i) => {
          projected.copy(mark).applyQuaternion(attitude.quaternion).project(camera);
          const x = ((projected.x + 1) * W) / 2,
            y = ((1 - projected.y) * H) / 2;
          const dir = i === 1 ? -1 : 1;
          const tx = W * (i === 1 ? 0.215 : 0.785),
            ty = H * [0.16, 0.32, 0.85][i];
          labelLines[i].setAttribute('d', 'M' + x + ' ' + y + ' L' + (tx - dir * 36) + ' ' + ty + ' H' + tx);
          labelText[i].setAttribute('x', String(tx));
          labelText[i].setAttribute('y', String(ty - 5));
        });
      }
    };
    raf = host.ownerDocument.defaultView?.requestAnimationFrame(frame) ?? 0;

    return () => {
      disposed = true;
      host.ownerDocument.defaultView?.cancelAnimationFrame(raf);
      ro.disconnect();
      canvas.removeEventListener('wheel', zoom);
      canvas.ondblclick = null;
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

  return (
    <div ref={hostRef} className="craft">
      <canvas
        title="Drag to orbit, wheel to zoom, double-click to reset"
        aria-label="Vehicle geometry, drag to orbit"
        ref={canvasRef}
      />
      <svg className="leaders" style={{ visibility: annotate ? 'visible' : 'hidden' }}>
        {['Nose', 'Brakes', 'Tail'].map((name, i) => (
          <g key={name}>
            <path />
            <text textAnchor={i === 1 ? 'start' : 'end'}>{name}</text>
          </g>
        ))}
      </svg>
    </div>
  );
}
