import React, { useEffect, useRef, useState } from 'react';
import * as THREE from 'three';
import { RoomEnvironment } from 'three/examples/jsm/environments/RoomEnvironment.js';

interface BreachClockScene3DProps {
  /** Normalized scroll progress 0..1 without triggering React re-renders. */
  scrollProgressRef: React.MutableRefObject<number>;
  /** Normalized pointer coordinates [-1..1, -1..1]. */
  pointerRef: React.MutableRefObject<{ x: number; y: number }>;
  /** Respect user reduced-motion preference. */
  reducedMotion?: boolean;
}

/** Soft circular radial glow sprite for crisp, realistic stars (zero harsh square points). */
function createStarSpriteTexture(): THREE.CanvasTexture {
  const size = 64;
  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext('2d')!;
  const c = size / 2;
  const g = ctx.createRadialGradient(c, c, 0, c, c, c);
  g.addColorStop(0.0, 'rgba(255, 255, 255, 1.0)');
  g.addColorStop(0.18, 'rgba(255, 248, 238, 0.92)');
  g.addColorStop(0.45, 'rgba(186, 214, 255, 0.28)');
  g.addColorStop(1.0, 'rgba(0, 0, 0, 0.0)');
  ctx.fillStyle = g;
  ctx.fillRect(0, 0, size, size);
  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.needsUpdate = true;
  return tex;
}

/** Soft cosmic nebula cloud texture for deep photographic space atmosphere. */
function createNebulaTexture(innerRgba: string, midRgba: string): THREE.CanvasTexture {
  const size = 512;
  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext('2d')!;
  const c = size / 2;
  const g = ctx.createRadialGradient(c, c, 10, c, c, c);
  g.addColorStop(0.0, innerRgba);
  g.addColorStop(0.42, midRgba);
  g.addColorStop(1.0, 'rgba(0, 0, 0, 0.0)');
  ctx.fillStyle = g;
  ctx.fillRect(0, 0, size, size);
  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.needsUpdate = true;
  return tex;
}

/** High-resolution luxury Swiss chronometer dial texture with hollow central portal. */
function createDialTexture(maxAnisotropy: number, isBackside: boolean): THREE.CanvasTexture {
  const size = 1024;
  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext('2d')!;
  const c = size / 2;

  const bg = ctx.createRadialGradient(c, c, 40, c, c, c);
  bg.addColorStop(0.0, isBackside ? '#1d2738' : '#1b202e');
  bg.addColorStop(0.5, isBackside ? '#101827' : '#0f1420');
  bg.addColorStop(0.86, '#080b12');
  bg.addColorStop(1.0, '#04060b');
  ctx.fillStyle = bg;
  ctx.fillRect(0, 0, size, size);

  // Guilloché fine concentric engine-turned rings
  for (let r = 110; r < c - 24; r += 6) {
    ctx.beginPath();
    ctx.arc(c, c, r, 0, Math.PI * 2);
    ctx.strokeStyle =
      r % 24 === 0 ? 'rgba(232, 197, 158, 0.24)' : 'rgba(190, 210, 240, 0.055)';
    ctx.lineWidth = r % 24 === 0 ? 1.4 : 0.9;
    ctx.stroke();
  }

  // Outer brushed champagne track
  ctx.beginPath();
  ctx.arc(c, c, c - 36, 0, Math.PI * 2);
  ctx.strokeStyle = 'rgba(232, 197, 158, 0.85)';
  ctx.lineWidth = 3.2;
  ctx.stroke();

  ctx.beginPath();
  ctx.arc(c, c, c - 134, 0, Math.PI * 2);
  ctx.strokeStyle = isBackside ? 'rgba(94, 234, 212, 0.55)' : 'rgba(212, 163, 115, 0.45)';
  ctx.lineWidth = 1.8;
  ctx.stroke();

  // Inner aperture collar
  ctx.beginPath();
  ctx.arc(c, c, 216, 0, Math.PI * 2);
  ctx.strokeStyle = isBackside ? '#5eead4' : '#e8c59e';
  ctx.lineWidth = 3.6;
  ctx.stroke();

  if (isBackside) {
    // Architectural sapphire exhibition caseback rays
    for (let i = 0; i < 36; i++) {
      const a = (i / 36) * Math.PI * 2;
      const major = i % 3 === 0;
      ctx.beginPath();
      ctx.moveTo(c + Math.cos(a) * 218, c + Math.sin(a) * 218);
      ctx.lineTo(
        c + Math.cos(a) * (major ? c - 46 : c - 130),
        c + Math.sin(a) * (major ? c - 46 : c - 130)
      );
      ctx.strokeStyle = major ? 'rgba(94, 234, 212, 0.65)' : 'rgba(167, 184, 255, 0.25)';
      ctx.lineWidth = major ? 2.6 : 1.2;
      ctx.stroke();
    }
    ctx.font = '600 22px "IBM Plex Mono", ui-monospace, monospace';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillStyle = '#5eead4';
    ctx.fillText('CHRONOMETER · BC1', c, c - 290);
    ctx.fillStyle = '#e8c59e';
    ctx.fillText('ED25519 · SEALED', c, c + 290);
  } else {
    // 72 sharp minute/hour graduation ticks
    for (let i = 0; i < 72; i++) {
      const a = (i / 72) * Math.PI * 2 - Math.PI / 2;
      const isMajor = i % 6 === 0;
      const rOut = c - 46;
      const rIn = isMajor ? c - 118 : c - 76;
      ctx.beginPath();
      ctx.moveTo(c + Math.cos(a) * rIn, c + Math.sin(a) * rIn);
      ctx.lineTo(c + Math.cos(a) * rOut, c + Math.sin(a) * rOut);
      ctx.strokeStyle = isMajor ? '#f3c68a' : 'rgba(226, 232, 240, 0.45)';
      ctx.lineWidth = isMajor ? 4.4 : 1.4;
      ctx.stroke();
    }

    // Crisp Swiss numerals (72H statutory window markers)
    const labels = ['72H', '12H', '24H', '36H', '48H', '60H'];
    ctx.font = '700 32px "IBM Plex Mono", ui-monospace, monospace';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    for (let i = 0; i < labels.length; i++) {
      const a = (i / labels.length) * Math.PI * 2 - Math.PI / 2;
      const rT = c - 168;
      ctx.fillStyle = i === 0 ? '#5eead4' : '#f5ede2';
      ctx.fillText(labels[i], c + Math.cos(a) * rT, c + Math.sin(a) * rT);
    }

    ctx.font = '600 18px "IBM Plex Mono", ui-monospace, monospace';
    ctx.fillStyle = 'rgba(232, 197, 158, 0.85)';
    ctx.fillText('ZERO RAW PII', c, c - 262);
    ctx.fillStyle = 'rgba(167, 184, 255, 0.85)';
    ctx.fillText('DPDP · INDIA', c, c + 262);
  }

  // Hollow central aperture so you look right THROUGH the clock into the stars & gears
  ctx.globalCompositeOperation = 'destination-out';
  ctx.beginPath();
  ctx.arc(c, c, 208, 0, Math.PI * 2);
  ctx.fill();
  ctx.globalCompositeOperation = 'source-over';

  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.anisotropy = Math.min(8, maxAnisotropy);
  tex.needsUpdate = true;
  return tex;
}

/** Procedural brushed stainless-steel bump/roughness map. */
function createBrushedMetalMap(maxAnisotropy: number): THREE.CanvasTexture {
  const size = 256;
  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext('2d')!;
  ctx.fillStyle = '#929292';
  ctx.fillRect(0, 0, size, size);
  for (let y = 0; y < size; y++) {
    const lum = 112 + Math.floor(Math.sin(y * 2.1) * 22 + Math.random() * 26);
    ctx.fillStyle = `rgb(${lum},${lum},${lum})`;
    ctx.fillRect(0, y, size, 1);
  }
  const tex = new THREE.CanvasTexture(canvas);
  tex.wrapS = THREE.RepeatWrapping;
  tex.wrapT = THREE.RepeatWrapping;
  tex.repeat.set(2, 4);
  tex.anisotropy = Math.min(4, maxAnisotropy);
  tex.needsUpdate = true;
  return tex;
}

/** True beveled mechanical gear geometry for exposed Swiss tourbillon movement! */
function createGearGeometry(outerR: number, innerR: number, teeth: number, depth: number): THREE.ExtrudeGeometry {
  const shape = new THREE.Shape();
  const step = (Math.PI * 2) / teeth;
  const toothTip = outerR + outerR * 0.14;

  for (let i = 0; i < teeth; i++) {
    const a0 = i * step;
    const a1 = a0 + step * 0.22;
    const a2 = a0 + step * 0.42;
    const a3 = a0 + step * 0.65;
    if (i === 0) shape.moveTo(Math.cos(a0) * outerR, Math.sin(a0) * outerR);
    else shape.lineTo(Math.cos(a0) * outerR, Math.sin(a0) * outerR);
    shape.lineTo(Math.cos(a1) * toothTip, Math.sin(a1) * toothTip);
    shape.lineTo(Math.cos(a2) * toothTip, Math.sin(a2) * toothTip);
    shape.lineTo(Math.cos(a3) * outerR, Math.sin(a3) * outerR);
  }
  shape.closePath();

  const hole = new THREE.Path();
  hole.absarc(0, 0, innerR, 0, Math.PI * 2, true);
  shape.holes.push(hole);

  const geo = new THREE.ExtrudeGeometry(shape, {
    depth,
    bevelEnabled: true,
    bevelThickness: depth * 0.22,
    bevelSize: depth * 0.18,
    bevelSegments: 2,
    curveSegments: 1,
  });
  geo.center();
  return geo;
}

function createHexShieldGeometry(): THREE.ExtrudeGeometry {
  const shape = new THREE.Shape();
  const r = 1.24;
  for (let i = 0; i < 6; i++) {
    const a = (i / 6) * Math.PI * 2 + Math.PI / 6;
    const x = Math.cos(a) * r;
    const y = Math.sin(a) * r;
    if (i === 0) shape.moveTo(x, y);
    else shape.lineTo(x, y);
  }
  shape.closePath();
  const hole = new THREE.Path();
  const ri = 0.66;
  for (let i = 0; i < 6; i++) {
    const a = (i / 6) * Math.PI * 2 + Math.PI / 6;
    const x = Math.cos(a) * ri;
    const y = Math.sin(a) * ri;
    if (i === 0) hole.moveTo(x, y);
    else hole.lineTo(x, y);
  }
  hole.closePath();
  shape.holes.push(hole);

  const geo = new THREE.ExtrudeGeometry(shape, {
    depth: 0.14,
    bevelEnabled: true,
    bevelThickness: 0.045,
    bevelSize: 0.045,
    bevelSegments: 2,
    curveSegments: 1,
  });
  geo.center();
  return geo;
}

function createKeyframes() {
  return [
    // 0.00: Dramatic luxury 3/4 establishing shot of the Swiss tourbillon clock in deep starry cosmos
    { t: 0.0, camX: 0.55, camY: 0.28, camZ: 6.7, lookX: -0.92, lookY: -0.04, lookZ: 0.0, explode: 0.06, roll: 0.0 },
    // 0.18: Iris & hex shields burst outward, revealing gears & glowing cosmic portal
    { t: 0.18, camX: 0.0, camY: 0.1, camZ: 2.95, lookX: 0.0, lookY: 0.0, lookZ: -10.0, explode: 1.15, roll: 0.16 },
    // 0.36: Diving through the wormhole tunnel with aurora-teal & champagne ribs + comet streaks
    { t: 0.36, camX: 0.12, camY: -0.08, camZ: -10.5, lookX: 0.0, lookY: 0.0, lookZ: -30.0, explode: 1.85, roll: -0.34 },
    // 0.58: Emerging inside the Alternate Dimension: Saturn-ringed crystalline planetoid!
    { t: 0.58, camX: -2.4, camY: 1.15, camZ: -22.2, lookX: 1.05, lookY: -0.1, lookZ: -34.0, explode: 1.9, roll: 0.07 },
    // 0.78: Sweeping orbit around the ringed vault & aurora eclipse corona
    { t: 0.78, camX: 2.6, camY: -0.45, camZ: -28.8, lookX: -0.95, lookY: 0.12, lookZ: -36.5, explode: 1.9, roll: -0.05 },
    // 1.00: Inner Sanctum chamber framing the Sign-In portal in deep starlight
    { t: 1.0, camX: 1.55, camY: 0.25, camZ: -39.2, lookX: 1.35, lookY: 0.0, lookZ: -46.8, explode: 1.9, roll: 0.0 },
  ];
}

function sampleKeyframes(p: number, kf: ReturnType<typeof createKeyframes>) {
  const clamped = Math.max(0, Math.min(1, p));
  let a = kf[0];
  let b = kf[kf.length - 1];
  for (let i = 0; i < kf.length - 1; i++) {
    if (clamped >= kf[i].t && clamped <= kf[i + 1].t) {
      a = kf[i];
      b = kf[i + 1];
      break;
    }
  }
  const span = Math.max(0.0001, b.t - a.t);
  const raw = (clamped - a.t) / span;
  const s = raw * raw * (3 - 2 * raw);
  return {
    camX: a.camX + (b.camX - a.camX) * s,
    camY: a.camY + (b.camY - a.camY) * s,
    camZ: a.camZ + (b.camZ - a.camZ) * s,
    lookX: a.lookX + (b.lookX - a.lookX) * s,
    lookY: a.lookY + (b.lookY - a.lookY) * s,
    lookZ: a.lookZ + (b.lookZ - a.lookZ) * s,
    explode: a.explode + (b.explode - a.explode) * s,
    roll: a.roll + (b.roll - a.roll) * s,
  };
}

export function BreachClockScene3D({
  scrollProgressRef,
  pointerRef,
  reducedMotion = false,
}: BreachClockScene3DProps) {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const [webglUnavailable, setWebglUnavailable] = useState(false);

  useEffect(() => {
    const container = containerRef.current;
    if (!container) return;

    let renderer: THREE.WebGLRenderer | null = null;
    try {
      const testCanvas = document.createElement('canvas');
      const probeGl = testCanvas.getContext('webgl2') || testCanvas.getContext('webgl');
      if (!probeGl) {
        setWebglUnavailable(true);
        return;
      }
      const debugInfo = probeGl.getExtension('WEBGL_debug_renderer_info');
      const gpuRenderer = debugInfo
        ? String(probeGl.getParameter(debugInfo.UNMASKED_RENDERER_WEBGL))
        : '';
      const isSoftwareGl = /swiftshader|llvmpipe|software|mesa/i.test(gpuRenderer);

      renderer = new THREE.WebGLRenderer({
        antialias: !isSoftwareGl,
        alpha: false,
        powerPreference: isSoftwareGl ? 'low-power' : 'high-performance',
      });
      renderer.setPixelRatio(isSoftwareGl ? 1 : Math.min(window.devicePixelRatio || 1, 2));
      renderer.setSize(container.clientWidth || window.innerWidth, container.clientHeight || window.innerHeight);
      renderer.toneMapping = THREE.ACESFilmicToneMapping;
      renderer.toneMappingExposure = 1.52;
      renderer.outputColorSpace = THREE.SRGBColorSpace;
      renderer.setClearColor(0x03050c, 1);
      container.appendChild(renderer.domElement);

      const scene = new THREE.Scene();
      const outerVoid = new THREE.Color(0x03050c);
      const tunnelIndigo = new THREE.Color(0x060b1d);
      const dimTealVoid = new THREE.Color(0x030714);
      const currentBg = outerVoid.clone();
      scene.background = currentBg;

      const fog = new THREE.FogExp2(0x03050c, 0.015);
      scene.fog = fog;

      const pmremGenerator = new THREE.PMREMGenerator(renderer);
      pmremGenerator.compileEquirectangularShader();
      const envTex = pmremGenerator.fromScene(new RoomEnvironment(), 0.04).texture;
      scene.environment = envTex;

      const camera = new THREE.PerspectiveCamera(
        46,
        (container.clientWidth || window.innerWidth) / Math.max(1, container.clientHeight || window.innerHeight),
        0.1,
        220
      );
      camera.position.set(0.55, 0.28, 6.7);

      // Rich four-point horology studio lighting + aurora-teal cosmic bounce
      const hemi = new THREE.HemisphereLight(0xe6eeff, 0x162032, 1.35);
      scene.add(hemi);

      const keyLight = new THREE.DirectionalLight(0xfff1dc, 3.6);
      keyLight.position.set(6, 6, 8);
      scene.add(keyLight);

      const coolRimLight = new THREE.DirectionalLight(0xa7b8ff, 3.1);
      coolRimLight.position.set(-7, 4, -5);
      scene.add(coolRimLight);

      const tealBounceLight = new THREE.PointLight(0x5eead4, 7.5, 36, 1.35);
      tealBounceLight.position.set(-2, -1, -18);
      scene.add(tealBounceLight);

      const portalWarmLight = new THREE.PointLight(0xf3c68a, 7.2, 24, 1.4);
      portalWarmLight.position.set(0, 0, -2.5);
      scene.add(portalWarmLight);

      const sanctumTealLight = new THREE.PointLight(0x5eead4, 9.0, 40, 1.3);
      sanctumTealLight.position.set(2, 1, -42);
      scene.add(sanctumTealLight);

      const sanctumBronzeLight = new THREE.PointLight(0xe8c59e, 8.5, 36, 1.35);
      sanctumBronzeLight.position.set(-2, 2, -46);
      scene.add(sanctumBronzeLight);

      const maxAnisotropy = renderer.capabilities.getMaxAnisotropy();
      const starSprite = createStarSpriteTexture();
      const nebulaTealTex = createNebulaTexture('rgba(94, 234, 212, 0.16)', 'rgba(30, 64, 110, 0.08)');
      const nebulaVioletTex = createNebulaTexture('rgba(167, 184, 255, 0.18)', 'rgba(56, 48, 120, 0.07)');
      const nebulaBronzeTex = createNebulaTexture('rgba(232, 197, 158, 0.16)', 'rgba(110, 62, 34, 0.06)');
      const frontDialTex = createDialTexture(maxAnisotropy, false);
      const backDialTex = createDialTexture(maxAnisotropy, true);
      const brushedTex = createBrushedMetalMap(maxAnisotropy);

      // Luxury Horology Materials (Rose-Bronze / Champagne / Gunmetal Titanium / Aurora Teal)
      const roseBronzeMat = new THREE.MeshStandardMaterial({
        color: 0xdcb48c,
        metalness: 0.92,
        roughness: 0.22,
        bumpMap: brushedTex,
        bumpScale: 0.012,
      });

      const champagneGlowMat = new THREE.MeshStandardMaterial({
        color: 0xf6dfc2,
        emissive: 0xd99b52,
        emissiveIntensity: 1.85,
        metalness: 0.35,
        roughness: 0.16,
      });

      const titaniumMat = new THREE.MeshStandardMaterial({
        color: 0xc4cddb,
        metalness: 0.94,
        roughness: 0.2,
        bumpMap: brushedTex,
        bumpScale: 0.015,
        roughnessMap: brushedTex,
      });

      const gunmetalMat = new THREE.MeshStandardMaterial({
        color: 0x222a3a,
        metalness: 0.86,
        roughness: 0.24,
      });

      const auroraTealMat = new THREE.MeshStandardMaterial({
        color: 0x99f6e4,
        emissive: 0x2dd4bf,
        emissiveIntensity: 1.65,
        metalness: 0.28,
        roughness: 0.16,
      });

      const sapphireGlassMat = new THREE.MeshPhysicalMaterial({
        color: 0xb6ccff,
        metalness: 0.12,
        roughness: 0.05,
        transparent: true,
        opacity: isSoftwareGl ? 0.32 : 0.22,
        clearcoat: 1.0,
        clearcoatRoughness: 0.04,
        side: THREE.DoubleSide,
      });

      const frontDialMat = new THREE.MeshStandardMaterial({
        map: frontDialTex,
        metalness: 0.45,
        roughness: 0.26,
        transparent: true,
        side: THREE.DoubleSide,
      });

      const backDialMat = new THREE.MeshStandardMaterial({
        map: backDialTex,
        metalness: 0.5,
        roughness: 0.24,
        transparent: true,
        side: THREE.DoubleSide,
      });

      const geometries: THREE.BufferGeometry[] = [];
      const materials: THREE.Material[] = [
        roseBronzeMat,
        champagneGlowMat,
        titaniumMat,
        gunmetalMat,
        auroraTealMat,
        sapphireGlassMat,
        frontDialMat,
        backDialMat,
      ];

      // ================================================================
      // BACKGROUND: REALISTIC MULTI-COLOR STARFIELD & COSMIC NEBULA CLOUDS
      // ================================================================
      const nebulaPlanes: THREE.Mesh[] = [];
      const nebGeo = new THREE.PlaneGeometry(42, 42);
      geometries.push(nebGeo);

      const nebulaSpecs = [
        { tex: nebulaVioletTex, x: -10, y: 5, z: -26, s: 1.0, rot: 0.3 },
        { tex: nebulaTealTex, x: 11, y: -3, z: -32, s: 1.1, rot: -0.4 },
        { tex: nebulaBronzeTex, x: -6, y: -6, z: -42, s: 1.25, rot: 0.6 },
        { tex: nebulaTealTex, x: 4, y: 6, z: -56, s: 1.4, rot: 0.15 },
        { tex: nebulaVioletTex, x: -8, y: 0, z: -62, s: 1.6, rot: -0.2 },
      ];
      for (const spec of nebulaSpecs) {
        const m = new THREE.MeshBasicMaterial({
          map: spec.tex,
          transparent: true,
          opacity: 0.9,
          blending: THREE.AdditiveBlending,
          depthWrite: false,
        });
        materials.push(m);
        const mesh = new THREE.Mesh(nebGeo, m);
        mesh.position.set(spec.x, spec.y, spec.z);
        mesh.rotation.z = spec.rot;
        mesh.scale.setScalar(spec.s);
        scene.add(mesh);
        nebulaPlanes.push(mesh);
      }

      // Layered realistic astronomical starfield with per-vertex spectral colors
      const starCount = isSoftwareGl ? 900 : 2200;
      const starPos = new Float32Array(starCount * 3);
      const starCol = new Float32Array(starCount * 3);
      const palette = [
        new THREE.Color(0xffffff), // pure white
        new THREE.Color(0xdbeafe), // blue-white
        new THREE.Color(0x93c5fd), // sapphire giant
        new THREE.Color(0xffe8cc), // warm champagne
        new THREE.Color(0xf6d5b0), // faint rose-gold
        new THREE.Color(0x99f6e4), // rare aurora mint
      ];
      for (let i = 0; i < starCount; i++) {
        // Spherical shell distribution so stars surround you at every depth
        const r = 10 + Math.random() * 58;
        const theta = Math.random() * Math.PI * 2;
        const phi = Math.acos(2 * Math.random() - 1);
        starPos[i * 3] = Math.sin(phi) * Math.cos(theta) * r;
        starPos[i * 3 + 1] = Math.sin(phi) * Math.sin(theta) * r * 0.72;
        starPos[i * 3 + 2] = -24 + Math.cos(phi) * r * 1.05;

        const c = palette[Math.floor(Math.random() * palette.length)];
        const brightness = 0.55 + Math.random() * 0.45;
        starCol[i * 3] = c.r * brightness;
        starCol[i * 3 + 1] = c.g * brightness;
        starCol[i * 3 + 2] = c.b * brightness;
      }
      const starGeo = new THREE.BufferGeometry();
      starGeo.setAttribute('position', new THREE.BufferAttribute(starPos, 3));
      starGeo.setAttribute('color', new THREE.BufferAttribute(starCol, 3));
      geometries.push(starGeo);
      const starMat = new THREE.PointsMaterial({
        map: starSprite,
        size: isSoftwareGl ? 0.42 : 0.34,
        vertexColors: true,
        transparent: true,
        opacity: 0.96,
        blending: THREE.AdditiveBlending,
        depthWrite: false,
      });
      materials.push(starMat);
      const starField = new THREE.Points(starGeo, starMat);
      scene.add(starField);

      // Foreground fine diamond sparkle dust
      const dustCount = isSoftwareGl ? 180 : 480;
      const dustPos = new Float32Array(dustCount * 3);
      for (let i = 0; i < dustCount; i++) {
        dustPos[i * 3] = (Math.random() - 0.5) * 26;
        dustPos[i * 3 + 1] = (Math.random() - 0.5) * 18;
        dustPos[i * 3 + 2] = 8 - Math.random() * 62;
      }
      const dustGeo = new THREE.BufferGeometry();
      dustGeo.setAttribute('position', new THREE.BufferAttribute(dustPos, 3));
      geometries.push(dustGeo);
      const dustMat = new THREE.PointsMaterial({
        map: starSprite,
        color: 0xffe9d0,
        size: 0.16,
        transparent: true,
        opacity: 0.72,
        blending: THREE.AdditiveBlending,
        depthWrite: false,
      });
      materials.push(dustMat);
      const dustField = new THREE.Points(dustGeo, dustMat);
      scene.add(dustField);

      // ================================================================
      // ACT I: HYPER-DEFINED SWISS TOURBILLON CHRONOMETER (z = 0)
      // ================================================================
      const clockGroup = new THREE.Group();
      scene.add(clockGroup);

      const faceGeo = new THREE.CircleGeometry(1.96, 80);
      const outerBezelGeo = new THREE.TorusGeometry(2.02, 0.11, 24, 96);
      const stepBezelGeo = new THREE.TorusGeometry(1.88, 0.045, 16, 96);
      const portalRimGeo = new THREE.TorusGeometry(0.82, 0.036, 18, 80);
      const drumSideGeo = new THREE.CylinderGeometry(1.96, 1.96, 0.42, 72, 1, true);
      geometries.push(faceGeo, outerBezelGeo, stepBezelGeo, portalRimGeo, drumSideGeo);

      const drumSide = new THREE.Mesh(drumSideGeo, titaniumMat);
      drumSide.rotation.x = Math.PI / 2;
      clockGroup.add(drumSide);

      const frontDial = new THREE.Mesh(faceGeo, frontDialMat);
      frontDial.position.z = 0.215;
      clockGroup.add(frontDial);

      const backDial = new THREE.Mesh(faceGeo, backDialMat);
      backDial.position.z = -0.215;
      backDial.rotation.y = Math.PI;
      clockGroup.add(backDial);

      // Layered bezel & step ring in rose-bronze & brushed titanium
      const frontBezel = new THREE.Mesh(outerBezelGeo, titaniumMat);
      frontBezel.position.z = 0.2;
      clockGroup.add(frontBezel);

      const backBezel = new THREE.Mesh(outerBezelGeo, titaniumMat);
      backBezel.position.z = -0.2;
      clockGroup.add(backBezel);

      const frontStep = new THREE.Mesh(stepBezelGeo, roseBronzeMat);
      frontStep.position.z = 0.255;
      clockGroup.add(frontStep);

      const backStep = new THREE.Mesh(stepBezelGeo, auroraTealMat);
      backStep.position.z = -0.255;
      clockGroup.add(backStep);

      // 48 machined fluted knurls carved around the outer titanium bezel!
      const fluteGeo = new THREE.BoxGeometry(0.055, 0.06, 0.46);
      geometries.push(fluteGeo);
      const flutes = new THREE.InstancedMesh(fluteGeo, roseBronzeMat, 48);
      const dummy = new THREE.Object3D();
      for (let i = 0; i < 48; i++) {
        const a = (i / 48) * Math.PI * 2;
        dummy.position.set(Math.cos(a) * 2.09, Math.sin(a) * 2.09, 0);
        dummy.rotation.set(0, 0, a);
        dummy.updateMatrix();
        flutes.setMatrixAt(i, dummy.matrix);
      }
      flutes.instanceMatrix.needsUpdate = true;
      clockGroup.add(flutes);

      // 12 actual 3D applied rose-bronze hour batons raised off the front dial
      const batonGeo = new THREE.BoxGeometry(0.052, 0.24, 0.05);
      geometries.push(batonGeo);
      for (let i = 0; i < 12; i++) {
        const a = (i / 12) * Math.PI * 2;
        const b = new THREE.Mesh(batonGeo, i % 3 === 0 ? champagneGlowMat : roseBronzeMat);
        b.position.set(Math.sin(a) * 1.56, Math.cos(a) * 1.56, 0.25);
        b.rotation.z = -a;
        clockGroup.add(b);
      }

      // Exposed 3D counter-rotating mechanical tourbillon gears inside the aperture rim!
      const gearLargeGeo = createGearGeometry(0.95, 0.72, 24, 0.055);
      const gearMidGeo = createGearGeometry(0.68, 0.48, 16, 0.048);
      const gearPinionGeo = createGearGeometry(0.36, 0.22, 12, 0.065);
      geometries.push(gearLargeGeo, gearMidGeo, gearPinionGeo);

      const gearOuter = new THREE.Mesh(gearLargeGeo, roseBronzeMat);
      gearOuter.position.z = 0.06;
      clockGroup.add(gearOuter);

      const gearRear = new THREE.Mesh(gearLargeGeo, titaniumMat);
      gearRear.position.z = -0.06;
      clockGroup.add(gearRear);

      const gearSatA = new THREE.Mesh(gearPinionGeo, auroraTealMat);
      gearSatA.position.set(1.18, 0.35, 0.02);
      clockGroup.add(gearSatA);

      const gearSatB = new THREE.Mesh(gearPinionGeo, roseBronzeMat);
      gearSatB.position.set(-1.18, -0.35, -0.02);
      clockGroup.add(gearSatB);

      const gearRingBack = new THREE.Mesh(gearMidGeo, champagneGlowMat);
      gearRingBack.position.z = -0.14;
      clockGroup.add(gearRingBack);

      // Luminous inner portal ring
      const apertureRing = new THREE.Mesh(portalRimGeo, auroraTealMat);
      apertureRing.position.z = 0.24;
      clockGroup.add(apertureRing);

      // 12 overlapping mechanical camera-shutter iris blades that twist OPEN as you scroll!
      const irisBladeGeo = new THREE.BoxGeometry(0.16, 0.72, 0.025);
      irisBladeGeo.translate(0.16, 0.22, 0);
      geometries.push(irisBladeGeo);
      const irisBlades: THREE.Group[] = [];
      for (let i = 0; i < 12; i++) {
        const pivot = new THREE.Group();
        pivot.position.z = 0.14;
        const a = (i / 12) * Math.PI * 2;
        pivot.position.x = Math.cos(a) * 0.78;
        pivot.position.y = Math.sin(a) * 0.78;
        pivot.rotation.z = a;
        const blade = new THREE.Mesh(irisBladeGeo, i % 2 === 0 ? gunmetalMat : roseBronzeMat);
        pivot.add(blade);
        clockGroup.add(pivot);
        irisBlades.push(pivot);
      }

      // Subtle volumetric light shaft radiating forward out of the clock portal
      const beamGeo = new THREE.CylinderGeometry(0.75, 2.35, 6.2, 32, 1, true);
      const beamMat = new THREE.MeshBasicMaterial({
        color: 0x5eead4,
        transparent: true,
        opacity: 0.075,
        blending: THREE.AdditiveBlending,
        side: THREE.DoubleSide,
        depthWrite: false,
      });
      geometries.push(beamGeo);
      materials.push(beamMat);
      const portalBeam = new THREE.Mesh(beamGeo, beamMat);
      portalBeam.rotation.x = Math.PI / 2;
      portalBeam.position.z = 3.1;
      clockGroup.add(portalBeam);

      // Two luminous satellite beacons orbiting the Swiss tourbillon clock
      const beaconGeo = new THREE.SphereGeometry(0.065, 16, 16);
      geometries.push(beaconGeo);
      const beaconA = new THREE.Mesh(beaconGeo, champagneGlowMat);
      const beaconB = new THREE.Mesh(beaconGeo, auroraTealMat);
      const beaconTrackGeo = new THREE.TorusGeometry(2.72, 0.008, 8, 96);
      geometries.push(beaconTrackGeo);
      const beaconTrack = new THREE.Mesh(beaconTrackGeo, champagneGlowMat);
      beaconTrack.rotation.set(1.18, 0.25, 0);
      clockGroup.add(beaconTrack, beaconA, beaconB);

      // Shooting stars / meteors streaking gracefully through deep space
      interface MeteorState {
        line: THREE.Line;
        pos: THREE.Vector3;
        vel: THREE.Vector3;
        life: number;
        maxLife: number;
      }
      const meteors: MeteorState[] = [];
      const meteorMat = new THREE.LineBasicMaterial({
        color: 0xf6dfc2,
        transparent: true,
        opacity: 0.85,
        blending: THREE.AdditiveBlending,
      });
      materials.push(meteorMat);
      const METEOR_COUNT = isSoftwareGl ? 3 : 6;
      for (let i = 0; i < METEOR_COUNT; i++) {
        const mg = new THREE.BufferGeometry().setFromPoints([
          new THREE.Vector3(0, 0, 0),
          new THREE.Vector3(-2.6, -1.1, 0),
        ]);
        geometries.push(mg);
        const ml = new THREE.Line(mg, meteorMat);
        ml.visible = false;
        scene.add(ml);
        meteors.push({
          line: ml,
          pos: new THREE.Vector3(),
          vel: new THREE.Vector3(),
          life: Math.random() * 6,
          maxLife: 4.5 + Math.random() * 5,
        });
      }

      // Sculpted dual skeleton hands mounted on the bezel rim (leaving portal wide open)
      const handPivotA = new THREE.Group();
      handPivotA.position.z = 0.28;
      clockGroup.add(handPivotA);
      const handAGeo = new THREE.BoxGeometry(0.052, 0.92, 0.036);
      handAGeo.translate(0, 1.32, 0);
      geometries.push(handAGeo);
      handPivotA.add(new THREE.Mesh(handAGeo, champagneGlowMat));

      const handPivotB = new THREE.Group();
      handPivotB.position.z = 0.295;
      clockGroup.add(handPivotB);
      const handBGeo = new THREE.BoxGeometry(0.03, 1.15, 0.03);
      handBGeo.translate(0, 1.4, 0);
      geometries.push(handBGeo);
      handPivotB.add(new THREE.Mesh(handBGeo, auroraTealMat));

      // Six armored gunmetal & sapphire hexagonal shields that burst open to unlock the portal
      const hexPlateGeo = createHexShieldGeometry();
      const hexEdgesGeo = new THREE.EdgesGeometry(hexPlateGeo, 20);
      geometries.push(hexPlateGeo, hexEdgesGeo);
      const hexEdgeMat = new THREE.LineBasicMaterial({
        color: 0xe8c59e,
        transparent: true,
        opacity: 0.78,
      });
      materials.push(hexEdgeMat);

      const shields: Array<{ group: THREE.Group; dir: THREE.Vector3; baseZ: number; phase: number }> = [];
      for (let i = 0; i < 6; i++) {
        const a = (i / 6) * Math.PI * 2;
        const g = new THREE.Group();
        g.add(new THREE.Mesh(hexPlateGeo, i % 2 === 0 ? gunmetalMat : sapphireGlassMat));
        g.add(new THREE.LineSegments(hexEdgesGeo, hexEdgeMat));
        const dir = new THREE.Vector3(Math.cos(a), Math.sin(a), i % 2 === 0 ? 0.24 : -0.24).normalize();
        const baseZ = i % 2 === 0 ? 0.52 : -0.52;
        g.position.set(Math.cos(a) * 1.24, Math.sin(a) * 1.24, baseZ);
        g.rotation.z = a;
        clockGroup.add(g);
        shields.push({ group: g, dir, baseZ, phase: a });
      }

      // ================================================================
      // ACT II: LUXURY WORMHOLE TUNNEL (z = -2 .. -23)
      // ================================================================
      const tunnelGroup = new THREE.Group();
      scene.add(tunnelGroup);
      const tunnelRings: THREE.Mesh[] = [];
      const tunnelHexGeo = new THREE.TorusGeometry(2.25, 0.036, 12, 6);
      const tunnelCircGeo = new THREE.TorusGeometry(2.85, 0.018, 12, 64);
      geometries.push(tunnelHexGeo, tunnelCircGeo);

      const TUNNEL_COUNT = isSoftwareGl ? 14 : 22;
      for (let i = 0; i < TUNNEL_COUNT; i++) {
        const ring = new THREE.Mesh(
          i % 2 === 0 ? tunnelHexGeo : tunnelCircGeo,
          i % 3 === 0 ? roseBronzeMat : i % 3 === 1 ? auroraTealMat : champagneGlowMat
        );
        ring.position.z = -2.0 - i * 1.05;
        ring.rotation.z = i * 0.28;
        ring.scale.setScalar(1.0 + Math.sin(i * 0.55) * 0.1 + i * 0.045);
        tunnelGroup.add(ring);
        tunnelRings.push(ring);
      }

      // Hyperspace light streaks
      const streakCount = isSoftwareGl ? 140 : 320;
      const streakPos = new Float32Array(streakCount * 6);
      for (let i = 0; i < streakCount; i++) {
        const a = Math.random() * Math.PI * 2;
        const r = 1.6 + Math.random() * 5.8;
        const z = -1.2 - Math.random() * 44.0;
        const len = 0.8 + Math.random() * 1.6;
        streakPos[i * 6] = Math.cos(a) * r;
        streakPos[i * 6 + 1] = Math.sin(a) * r;
        streakPos[i * 6 + 2] = z;
        streakPos[i * 6 + 3] = Math.cos(a) * r;
        streakPos[i * 6 + 4] = Math.sin(a) * r;
        streakPos[i * 6 + 5] = z - len;
      }
      const streakGeo = new THREE.BufferGeometry();
      streakGeo.setAttribute('position', new THREE.BufferAttribute(streakPos, 3));
      geometries.push(streakGeo);
      const streakMat = new THREE.LineBasicMaterial({
        color: 0xe8d5be,
        transparent: true,
        opacity: 0.55,
      });
      materials.push(streakMat);
      const warpStreaks = new THREE.LineSegments(streakGeo, streakMat);
      scene.add(warpStreaks);

      // ================================================================
      // ACT III: ALTERNATE DIMENSION — RINGED PLANETOID & ECLIPSE CORONA
      // ================================================================
      const dimensionGroup = new THREE.Group();
      dimensionGroup.position.set(0, 0, -34.5);
      scene.add(dimensionGroup);

      // Luminous dark-obsidian planet core with aurora-violet wireframe lattice
      const coreSphereGeo = new THREE.SphereGeometry(2.35, 48, 36);
      const coreSphereMat = new THREE.MeshStandardMaterial({
        color: 0x0b1020,
        metalness: 0.85,
        roughness: 0.25,
        emissive: 0x0e2a38,
        emissiveIntensity: 0.55,
      });
      geometries.push(coreSphereGeo);
      materials.push(coreSphereMat);
      dimensionGroup.add(new THREE.Mesh(coreSphereGeo, coreSphereMat));

      // Eclipse corona halo sprite behind planetoid
      const coronaMat = new THREE.SpriteMaterial({
        map: createNebulaTexture('rgba(246, 223, 194, 0.72)', 'rgba(94, 234, 212, 0.28)'),
        transparent: true,
        blending: THREE.AdditiveBlending,
        depthWrite: false,
      });
      materials.push(coronaMat);
      const corona = new THREE.Sprite(coronaMat);
      corona.scale.set(11.5, 11.5, 1);
      corona.position.set(0, 0, -1.6);
      dimensionGroup.add(corona);

      // Dense Saturn-like crystalline particle ring belt (thousands of shimmering ice/gold shards!)
      const beltCount = isSoftwareGl ? 650 : 1800;
      const beltPos = new Float32Array(beltCount * 3);
      const beltCol = new Float32Array(beltCount * 3);
      const beltGold = new THREE.Color(0xf6dfc2);
      const beltTeal = new THREE.Color(0x99f6e4);
      const beltSilver = new THREE.Color(0xdbeafe);
      for (let i = 0; i < beltCount; i++) {
        const a = Math.random() * Math.PI * 2;
        const r = 3.25 + Math.random() * 4.4;
        const y = (Math.random() - 0.5) * 0.16;
        beltPos[i * 3] = Math.cos(a) * r;
        beltPos[i * 3 + 1] = y;
        beltPos[i * 3 + 2] = Math.sin(a) * r;
        const pick = i % 3 === 0 ? beltGold : i % 3 === 1 ? beltTeal : beltSilver;
        beltCol[i * 3] = pick.r;
        beltCol[i * 3 + 1] = pick.g;
        beltCol[i * 3 + 2] = pick.b;
      }
      const beltGeo = new THREE.BufferGeometry();
      beltGeo.setAttribute('position', new THREE.BufferAttribute(beltPos, 3));
      beltGeo.setAttribute('color', new THREE.BufferAttribute(beltCol, 3));
      geometries.push(beltGeo);
      const beltMat = new THREE.PointsMaterial({
        map: starSprite,
        size: isSoftwareGl ? 0.19 : 0.14,
        vertexColors: true,
        transparent: true,
        opacity: 0.9,
        blending: THREE.AdditiveBlending,
        depthWrite: false,
      });
      materials.push(beltMat);
      const ringBelt = new THREE.Points(beltGeo, beltMat);
      ringBelt.rotation.set(0.28, 0, -0.22);
      dimensionGroup.add(ringBelt);

      // Geodesic outer vault cage
      const cageGeo = new THREE.IcosahedronGeometry(5.9, 2);
      const cageEdges = new THREE.EdgesGeometry(cageGeo);
      geometries.push(cageGeo, cageEdges);
      const cageWireMat = new THREE.LineBasicMaterial({
        color: 0xa7b8ff,
        transparent: true,
        opacity: 0.28,
      });
      materials.push(cageWireMat);
      const planetCage = new THREE.LineSegments(cageEdges, cageWireMat);
      dimensionGroup.add(planetCage);

      // Precision gimbal rings orbiting the core
      const dimRingAGeo = new THREE.TorusGeometry(4.15, 0.04, 16, 128);
      const dimRingBGeo = new THREE.TorusGeometry(5.1, 0.025, 14, 128);
      geometries.push(dimRingAGeo, dimRingBGeo);
      const dimRingA = new THREE.Mesh(dimRingAGeo, roseBronzeMat);
      dimRingA.rotation.set(1.22, 0.3, 0);
      dimensionGroup.add(dimRingA);

      const dimRingB = new THREE.Mesh(dimRingBGeo, auroraTealMat);
      dimRingB.rotation.set(-0.76, 0.55, 0);
      dimensionGroup.add(dimRingB);

      // ================================================================
      // ACT IV: INNER SANCTUM SIGN-IN CHAMBER (z = -46.8)
      // ================================================================
      const sanctumGroup = new THREE.Group();
      sanctumGroup.position.set(1.35, 0, -46.8);
      scene.add(sanctumGroup);

      const sancGeoA = new THREE.TorusGeometry(3.45, 0.058, 18, 96);
      const sancGeoB = new THREE.TorusGeometry(4.35, 0.026, 14, 96);
      const sancGearGeo = createGearGeometry(2.7, 2.38, 36, 0.08);
      geometries.push(sancGeoA, sancGeoB, sancGearGeo);

      const sancRingA = new THREE.Mesh(sancGeoA, roseBronzeMat);
      const sancRingB = new THREE.Mesh(sancGeoB, auroraTealMat);
      const sancGear = new THREE.Mesh(sancGearGeo, titaniumMat);
      sanctumGroup.add(sancRingA, sancRingB, sancGear);

      const handleResize = () => {
        if (!renderer || !container) return;
        const w = Math.max(1, container.clientWidth || window.innerWidth);
        const h = Math.max(1, container.clientHeight || window.innerHeight);
        camera.aspect = w / h;
        camera.updateProjectionMatrix();
        renderer.setSize(w, h);
      };
      const resizeObserver = new ResizeObserver(handleResize);
      resizeObserver.observe(container);

      const keyframes = createKeyframes();
      const targetLook = new THREE.Vector3(-0.92, -0.04, 0);
      const smoothLook = new THREE.Vector3(-0.92, -0.04, 0);
      let currentScroll = scrollProgressRef.current;
      let currentPointerX = 0;
      let currentPointerY = 0;
      let lastTime = performance.now();
      let elapsed = 0;
      let disposed = false;
      let rafId = 0;
      let timeoutId = 0;

      const tick = (now: number) => {
        if (disposed || !renderer) return;
        const dt = Math.min(0.05, Math.max(0.001, (now - lastTime) / 1000));
        lastTime = now;
        elapsed += reducedMotion ? dt * 0.15 : dt;

        currentScroll = THREE.MathUtils.damp(currentScroll, scrollProgressRef.current, 5.0, dt);
        currentPointerX = THREE.MathUtils.damp(currentPointerX, pointerRef.current.x, 3.8, dt);
        currentPointerY = THREE.MathUtils.damp(currentPointerY, pointerRef.current.y, 3.8, dt);

        const pose = sampleKeyframes(currentScroll, keyframes);
        const isNarrow = camera.aspect < 0.9;
        const lookScaleX = isNarrow ? 0.0 : 1.0;

        camera.position.x = THREE.MathUtils.damp(
          camera.position.x,
          pose.camX * (isNarrow ? 0.35 : 1.0) + currentPointerX * 0.42,
          4.4,
          dt
        );
        camera.position.y = THREE.MathUtils.damp(
          camera.position.y,
          pose.camY + currentPointerY * 0.28,
          4.4,
          dt
        );
        camera.position.z = THREE.MathUtils.damp(camera.position.z, pose.camZ, 4.4, dt);

        const divePeak = Math.max(0, 1 - Math.abs(currentScroll - 0.32) / 0.19);
        const wantFov = (isNarrow ? 54 : 45) + divePeak * 22;
        if (Math.abs(camera.fov - wantFov) > 0.05) {
          camera.fov = THREE.MathUtils.damp(camera.fov, wantFov, 4.0, dt);
          camera.updateProjectionMatrix();
        }

        targetLook.set(pose.lookX * lookScaleX, pose.lookY, pose.lookZ);
        smoothLook.x = THREE.MathUtils.damp(smoothLook.x, targetLook.x, 4.5, dt);
        smoothLook.y = THREE.MathUtils.damp(smoothLook.y, targetLook.y, 4.5, dt);
        smoothLook.z = THREE.MathUtils.damp(smoothLook.z, targetLook.z, 4.5, dt);
        camera.lookAt(smoothLook);
        camera.rotation.z += pose.roll * 0.42;

        if (currentScroll < 0.42) {
          currentBg.copy(outerVoid).lerp(tunnelIndigo, Math.min(1, currentScroll / 0.32));
        } else {
          currentBg.copy(tunnelIndigo).lerp(dimTealVoid, Math.min(1, (currentScroll - 0.42) / 0.25));
        }
        fog.color.copy(currentBg);
        fog.density = 0.015 + divePeak * 0.01;

        // Subtle realistic starfield twinkle & drift
        starField.rotation.z = elapsed * 0.008;
        starField.rotation.y = elapsed * 0.005 + currentPointerX * 0.025;
        dustField.rotation.z = -elapsed * 0.014;
        starMat.opacity = 0.88 + Math.sin(elapsed * 1.4) * 0.08;

        for (let i = 0; i < nebulaPlanes.length; i++) {
          nebulaPlanes[i].rotation.z += dt * (i % 2 === 0 ? 0.012 : -0.01);
        }

        // Act I: Swiss mechanical tourbillon motion
        clockGroup.rotation.y = currentPointerX * 0.09 + Math.sin(elapsed * 0.3) * 0.04;
        clockGroup.rotation.x = currentPointerY * 0.07;
        handPivotA.rotation.z = -(elapsed * 0.34 + currentScroll * Math.PI * 4);
        handPivotB.rotation.z = -(elapsed * 0.95 + currentScroll * Math.PI * 9);
        gearOuter.rotation.z = elapsed * 0.22;
        gearRear.rotation.z = -elapsed * 0.28;
        gearSatA.rotation.z = -elapsed * 0.55;
        gearSatB.rotation.z = elapsed * 0.55;
        gearRingBack.rotation.z = elapsed * 0.38;
        apertureRing.scale.setScalar(1.0 + Math.min(0.65, pose.explode * 0.42) + Math.sin(elapsed * 2.2) * 0.02);

        // Mechanical camera-shutter iris blades physically twist OPEN on scroll
        const irisOpen = Math.min(1, pose.explode * 0.85);
        for (let i = 0; i < irisBlades.length; i++) {
          const baseA = (i / irisBlades.length) * Math.PI * 2;
          irisBlades[i].rotation.z = baseA - irisOpen * 1.15;
          const rIris = 0.78 + irisOpen * 0.65;
          irisBlades[i].position.x = Math.cos(baseA) * rIris;
          irisBlades[i].position.y = Math.sin(baseA) * rIris;
        }
        beamMat.opacity = Math.max(0.015, 0.08 * (1 - divePeak * 0.6));

        // Luminous orbital beacons around outer chronometer
        const ba = elapsed * 0.85;
        beaconA.position.set(Math.cos(ba) * 2.72, Math.sin(ba) * 2.72 * 0.38, Math.sin(ba) * 2.5);
        beaconB.position.set(Math.cos(ba + Math.PI) * 2.72, Math.sin(ba + Math.PI) * 2.72 * 0.38, Math.sin(ba + Math.PI) * 2.5);

        // Gentle shooting stars streaking across the deep-space background
        for (let i = 0; i < meteors.length; i++) {
          const m = meteors[i];
          m.life += dt;
          if (m.life >= m.maxLife) {
            m.life = 0;
            m.maxLife = 4.5 + Math.random() * 5.5;
            m.pos.set(14 + Math.random() * 14, 7 + Math.random() * 9, -12 - Math.random() * 34);
            m.vel.set(-18 - Math.random() * 10, -7 - Math.random() * 4, 0.4);
            m.line.visible = !reducedMotion;
          }
          if (m.life < 1.35) {
            m.pos.addScaledVector(m.vel, dt);
            m.line.position.copy(m.pos);
            m.line.visible = !reducedMotion;
          } else {
            m.line.visible = false;
          }
        }

        // Subtle weightless cinematic breathing float on camera
        if (!reducedMotion) {
          camera.position.x += Math.sin(elapsed * 0.37) * 0.008;
          camera.position.y += Math.cos(elapsed * 0.43) * 0.006;
        }

        for (let i = 0; i < shields.length; i++) {
          const s = shields[i];
          const radial = 1.24 + pose.explode * 2.45;
          s.group.position.x = Math.cos(s.phase) * radial;
          s.group.position.y = Math.sin(s.phase) * radial;
          s.group.position.z = s.baseZ + s.dir.z * pose.explode * 1.45;
          s.group.rotation.x = pose.explode * 0.68 * (i % 2 === 0 ? 1 : -1);
          s.group.rotation.y = pose.explode * 0.54;
        }

        // Act II: Spinning wormhole gates
        for (let i = 0; i < tunnelRings.length; i++) {
          const ring = tunnelRings[i];
          ring.rotation.z += dt * (i % 2 === 0 ? 0.36 : -0.3) * (1 + divePeak * 2.0);
        }
        warpStreaks.rotation.z = elapsed * 0.14 + divePeak * 0.85;

        // Act III: Saturn-ringed crystal planetoid
        ringBelt.rotation.y = elapsed * 0.085;
        planetCage.rotation.y = elapsed * 0.06;
        planetCage.rotation.x = elapsed * 0.03;
        dimRingA.rotation.z = elapsed * 0.2;
        dimRingB.rotation.z = -elapsed * 0.16;

        // Act IV: Sanctum chamber precision gear & rings
        sancRingA.rotation.z = elapsed * 0.24;
        sancRingB.rotation.z = -elapsed * 0.19;
        sancGear.rotation.z = elapsed * 0.14;
        sanctumGroup.rotation.y = currentPointerX * 0.14;
        sanctumGroup.rotation.x = currentPointerY * 0.1;

        renderer.render(scene, camera);

        if (isSoftwareGl) {
          timeoutId = window.setTimeout(() => {
            if (!disposed) rafId = requestAnimationFrame(tick);
          }, 85);
        } else {
          rafId = requestAnimationFrame(tick);
        }
      };

      rafId = requestAnimationFrame(tick);

      return () => {
        disposed = true;
        cancelAnimationFrame(rafId);
        clearTimeout(timeoutId);
        resizeObserver.disconnect();
        geometries.forEach((g) => g.dispose());
        materials.forEach((m) => m.dispose());
        starSprite.dispose();
        nebulaTealTex.dispose();
        nebulaVioletTex.dispose();
        nebulaBronzeTex.dispose();
        frontDialTex.dispose();
        backDialTex.dispose();
        brushedTex.dispose();
        envTex.dispose();
        pmremGenerator.dispose();
        renderer?.dispose();
        if (renderer && renderer.domElement.parentNode === container) {
          container.removeChild(renderer.domElement);
        }
      };
    } catch {
      setWebglUnavailable(true);
      renderer?.dispose();
      return undefined;
    }
  }, [scrollProgressRef, pointerRef, reducedMotion]);

  if (webglUnavailable) {
    return (
      <div
        aria-hidden="true"
        className="fixed inset-0 z-0 bg-[#03050c]"
        style={{
          backgroundImage:
            'radial-gradient(circle at 50% 45%, rgba(232, 197, 158, 0.25), transparent 44%), radial-gradient(circle at 25% 65%, rgba(94, 234, 212, 0.22), transparent 52%)',
        }}
      />
    );
  }

  return (
    <div
      ref={containerRef}
      aria-hidden="true"
      className="pointer-events-none fixed inset-0 z-0 bg-[#03050c]"
    />
  );
}
