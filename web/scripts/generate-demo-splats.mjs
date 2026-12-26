#!/usr/bin/env node
/**
 * Generate 3 lightweight, rich binary little-endian 3D Gaussian Splat (.ply) demo
 * scenes for AlphaArena's geolocated Gaussian Splats data layer.
 *
 * Uses standard 3DGS PLY properties:
 *   x, y, z, f_dc_0, f_dc_1, f_dc_2, opacity, scale_0, scale_1, scale_2,
 *   rot_0, rot_1, rot_2, rot_3
 * Authored in right-handed +Y up coordinates (matching Three.js / SparkJS).
 */
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const SH_C0 = 0.28209479177387814;

function mulberry32(seed) {
  let a = seed >>> 0;
  return () => {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function clamp(v, lo, hi) {
  return Math.max(lo, Math.min(hi, v));
}

function logit(alpha) {
  const a = clamp(alpha, 0.01, 0.995);
  return Math.log(a / (1 - a));
}

function writePly(filePath, splats) {
  const header = [
    'ply',
    'format binary_little_endian 1.0',
    `element vertex ${splats.length}`,
    'property float x',
    'property float y',
    'property float z',
    'property float f_dc_0',
    'property float f_dc_1',
    'property float f_dc_2',
    'property float opacity',
    'property float scale_0',
    'property float scale_1',
    'property float scale_2',
    'property float rot_0',
    'property float rot_1',
    'property float rot_2',
    'property float rot_3',
    'end_header\n',
  ].join('\n');

  const headerBuf = Buffer.from(header, 'ascii');
  const stride = 14 * 4;
  const body = Buffer.allocUnsafe(splats.length * stride);

  for (let i = 0; i < splats.length; i++) {
    const s = splats[i];
    const off = i * stride;
    body.writeFloatLE(s.x, off + 0);
    body.writeFloatLE(s.y, off + 4);
    body.writeFloatLE(s.z, off + 8);
    body.writeFloatLE((clamp(s.r, 0, 1) - 0.5) / SH_C0, off + 12);
    body.writeFloatLE((clamp(s.g, 0, 1) - 0.5) / SH_C0, off + 16);
    body.writeFloatLE((clamp(s.b, 0, 1) - 0.5) / SH_C0, off + 20);
    body.writeFloatLE(logit(s.a), off + 24);
    body.writeFloatLE(Math.log(Math.max(1e-4, s.sx)), off + 28);
    body.writeFloatLE(Math.log(Math.max(1e-4, s.sy)), off + 32);
    body.writeFloatLE(Math.log(Math.max(1e-4, s.sz)), off + 36);
    body.writeFloatLE(s.rw ?? 1, off + 40);
    body.writeFloatLE(s.rx ?? 0, off + 44);
    body.writeFloatLE(s.ry ?? 0, off + 48);
    body.writeFloatLE(s.rz ?? 0, off + 52);
  }

  mkdirSync(dirname(filePath), { recursive: true });
  writeFileSync(filePath, Buffer.concat([headerBuf, body]));
}

function addLine(out, p0, p1, steps, color, radius, alpha = 0.92, jitter = 0, rand = Math.random) {
  for (let i = 0; i <= steps; i++) {
    const t = steps === 0 ? 0 : i / steps;
    const j = () => (rand() - 0.5) * jitter;
    out.push({
      x: p0[0] + (p1[0] - p0[0]) * t + j(),
      y: p0[1] + (p1[1] - p0[1]) * t + j(),
      z: p0[2] + (p1[2] - p0[2]) * t + j(),
      r: color[0],
      g: color[1],
      b: color[2],
      a: alpha,
      sx: radius,
      sy: radius,
      sz: radius,
    });
  }
}

/** 1. Tokyo Tower & Night Skyline (35.6586, 139.7454) */
function buildTokyoTower() {
  const rand = mulberry32(202601);
  const out = [];
  const RED = [0.95, 0.24, 0.16];
  const WHITE = [0.96, 0.97, 0.99];
  const GOLD = [1.0, 0.78, 0.32];
  const CYAN = [0.19, 0.83, 0.88];

  // Dark urban plaza ground grid with glowing cyan/amber avenues
  for (let gx = -3.8; gx <= 3.8; gx += 0.28) {
    for (let gz = -3.8; gz <= 3.8; gz += 0.28) {
      const dist = Math.hypot(gx, gz);
      if (dist > 4.2) continue;
      const onRoad = Math.abs(gx) < 0.22 || Math.abs(gz) < 0.22;
      const c = onRoad
        ? [0.18 + rand() * 0.1, 0.65 + rand() * 0.25, 0.78 + rand() * 0.15]
        : [0.06 + rand() * 0.05, 0.09 + rand() * 0.06, 0.14 + rand() * 0.08];
      out.push({
        x: gx + (rand() - 0.5) * 0.06,
        y: -0.04,
        z: gz + (rand() - 0.5) * 0.06,
        r: c[0],
        g: c[1],
        b: c[2],
        a: onRoad ? 0.86 : 0.72,
        sx: 0.13,
        sy: 0.025,
        sz: 0.13,
      });
    }
  }

  // Four curving Eiffel/Tokyo-style legs + horizontal cross-bracing
  const hMax = 5.4;
  const levels = 36;
  const radiusAt = (y) => {
    const u = y / hMax;
    if (u < 0.72) return 1.15 * Math.pow(1 - u * 0.92, 1.55) + 0.09;
    return Math.max(0.025, 0.11 * (1 - (u - 0.72) / 0.28));
  };
  const stripeColor = (y) => {
    const band = Math.floor(y / 0.72);
    return band % 2 === 0 ? RED : WHITE;
  };

  for (let i = 0; i < levels; i++) {
    const y0 = (i / levels) * hMax;
    const y1 = ((i + 1) / levels) * hMax;
    const r0 = radiusAt(y0);
    const r1 = radiusAt(y1);
    const c = stripeColor(y0);
    const rad = y0 > 3.9 ? 0.032 : 0.052;

    const corners0 = [
      [-r0, y0, -r0],
      [r0, y0, -r0],
      [r0, y0, r0],
      [-r0, y0, r0],
    ];
    const corners1 = [
      [-r1, y1, -r1],
      [r1, y1, -r1],
      [r1, y1, r1],
      [-r1, y1, r1],
    ];

    for (let k = 0; k < 4; k++) {
      addLine(out, corners0[k], corners1[k], 3, c, rad, 0.95, 0.012, rand);
      // Cross braces every 2 levels
      if (i % 2 === 0 && i < levels - 4) {
        const nextK = (k + 1) % 4;
        addLine(out, corners0[k], corners0[nextK], 5, c, rad * 0.75, 0.88, 0.01, rand);
        addLine(out, corners0[k], corners1[nextK], 4, c, rad * 0.62, 0.8, 0.01, rand);
      }
    }
  }

  // Main deck (y = 2.0) and Top deck (y = 3.55) glowing warm gold observation decks
  for (const [deckY, half, thick] of [
    [2.05, 0.56, 0.16],
    [3.55, 0.28, 0.12],
  ]) {
    for (let k = 0; k < 220; k++) {
      const side = k % 4;
      const u = (rand() * 2 - 1) * half;
      const dy = (rand() - 0.5) * thick;
      const x = side === 0 ? -half : side === 1 ? half : u;
      const z = side === 2 ? -half : side === 3 ? half : u;
      const glow = rand() > 0.35 ? GOLD : WHITE;
      out.push({
        x,
        y: deckY + dy,
        z,
        r: glow[0],
        g: glow[1],
        b: glow[2],
        a: 0.96,
        sx: 0.055,
        sy: 0.045,
        sz: 0.055,
      });
    }
  }

  // Beacon at spire tip
  for (let i = 0; i < 40; i++) {
    out.push({
      x: (rand() - 0.5) * 0.09,
      y: hMax + 0.08 + rand() * 0.25,
      z: (rand() - 0.5) * 0.09,
      r: 1.0,
      g: 0.9,
      b: 0.55,
      a: 0.9,
      sx: 0.06,
      sy: 0.06,
      sz: 0.06,
    });
  }

  // Surrounding low-rise neon Tokyo blocks
  const buildings = [
    [-2.4, -2.1, 0.55, 1.3, 0.55, CYAN],
    [2.3, -1.9, 0.65, 1.65, 0.5, [0.45, 0.72, 1.0]],
    [-2.2, 2.2, 0.6, 1.15, 0.6, [0.95, 0.45, 0.65]],
    [2.5, 2.1, 0.55, 1.4, 0.55, GOLD],
    [0.0, -2.7, 0.85, 0.95, 0.45, CYAN],
    [-2.8, 0.2, 0.5, 1.5, 0.7, [0.55, 0.92, 0.82]],
  ];
  for (const [bx, bz, bw, bh, bd, accent] of buildings) {
    for (let k = 0; k < 140; k++) {
      const face = k % 5;
      let x = bx + (rand() - 0.5) * bw;
      let y = rand() * bh;
      let z = bz + (rand() - 0.5) * bd;
      if (face === 0) x = bx - bw / 2;
      else if (face === 1) x = bx + bw / 2;
      else if (face === 2) z = bz - bd / 2;
      else if (face === 3) z = bz + bd / 2;
      else y = bh;
      const lit = rand() > 0.74;
      out.push({
        x,
        y,
        z,
        r: lit ? accent[0] : 0.14,
        g: lit ? accent[1] : 0.2,
        b: lit ? accent[2] : 0.28,
        a: lit ? 0.92 : 0.78,
        sx: 0.065,
        sy: 0.065,
        sz: 0.065,
      });
    }
  }

  return out;
}

/** 2. Golden Gate Bridge Span (37.8199, -122.4783) */
function buildGoldenGate() {
  const rand = mulberry32(202602);
  const out = [];
  const ORANGE = [0.89, 0.31, 0.17];
  const ORANGE_HI = [0.98, 0.44, 0.25];
  const ROAD = [0.22, 0.26, 0.31];
  const WATER = [0.06, 0.24, 0.39];
  const FOAM = [0.65, 0.85, 0.94];

  // Bay water plane
  for (let x = -5.2; x <= 5.2; x += 0.34) {
    for (let z = -2.4; z <= 2.4; z += 0.34) {
      const ripple = Math.sin(x * 1.4 + z * 2.1) * 0.03;
      const bright = rand() > 0.85;
      out.push({
        x: x + (rand() - 0.5) * 0.1,
        y: -0.05 + ripple,
        z: z + (rand() - 0.5) * 0.1,
        r: bright ? FOAM[0] : WATER[0] + rand() * 0.06,
        g: bright ? FOAM[1] : WATER[1] + rand() * 0.1,
        b: bright ? FOAM[2] : WATER[2] + rand() * 0.12,
        a: 0.78,
        sx: 0.2,
        sy: 0.028,
        sz: 0.2,
      });
    }
  }

  const deckY = 1.05;
  const towerXs = [-1.95, 1.95];
  const towerH = 3.6;
  const halfW = 0.36;

  // Bridge road deck + guardrails
  for (let x = -4.8; x <= 4.8; x += 0.14) {
    for (const z of [-halfW, -0.12, 0.12, halfW]) {
      const isRail = Math.abs(z) >= halfW - 0.01;
      const c = isRail ? ORANGE : ROAD;
      out.push({
        x,
        y: deckY + (isRail ? 0.08 : 0),
        z,
        r: c[0],
        g: c[1],
        b: c[2],
        a: 0.94,
        sx: 0.08,
        sy: 0.035,
        sz: isRail ? 0.045 : 0.11,
      });
    }
    // Warm traffic headlights/taillights
    if (rand() > 0.82) {
      const dir = rand() > 0.5;
      out.push({
        x,
        y: deckY + 0.09,
        z: dir ? 0.14 : -0.14,
        r: dir ? 1.0 : 1.0,
        g: dir ? 0.92 : 0.22,
        b: dir ? 0.65 : 0.18,
        a: 0.95,
        sx: 0.045,
        sy: 0.03,
        sz: 0.045,
      });
    }
  }

  // Twin Art-Deco suspension towers
  for (const tx of towerXs) {
    for (const tz of [-halfW, halfW]) {
      addLine(out, [tx, 0, tz], [tx, towerH, tz], 44, ORANGE, 0.075, 0.96, 0.015, rand);
      // Concrete pier base
      for (let k = 0; k < 25; k++) {
        out.push({
          x: tx + (rand() - 0.5) * 0.28,
          y: rand() * 0.3,
          z: tz + (rand() - 0.5) * 0.28,
          r: 0.55,
          g: 0.58,
          b: 0.6,
          a: 0.92,
          sx: 0.08,
          sy: 0.07,
          sz: 0.08,
        });
      }
    }
    // 4 cross struts on each tower
    for (const sy of [1.55, 2.2, 2.85, 3.45]) {
      addLine(out, [tx, sy, -halfW], [tx, sy, halfW], 10, ORANGE_HI, 0.06, 0.95, 0.01, rand);
    }
  }

  // Main suspension catenary cables + vertical suspender ropes
  const cableY = (x) => {
    if (Math.abs(x) <= 1.95) {
      const u = x / 1.95;
      return deckY + 0.25 + (towerH - deckY - 0.25) * u * u;
    }
    const sign = Math.sign(x);
    const u = Math.min(1, (Math.abs(x) - 1.95) / (4.8 - 1.95));
    return towerH - (towerH - deckY) * Math.pow(u, 0.85) * (sign ? 1 : 1);
  };

  for (const tz of [-halfW, halfW]) {
    let idx = 0;
    for (let x = -4.8; x <= 4.8; x += 0.09) {
      const y = cableY(x);
      out.push({
        x,
        y,
        z: tz,
        r: ORANGE_HI[0],
        g: ORANGE_HI[1],
        b: ORANGE_HI[2],
        a: 0.96,
        sx: 0.048,
        sy: 0.048,
        sz: 0.048,
      });
      if (idx % 4 === 0 && y > deckY + 0.2 && Math.abs(Math.abs(x) - 1.95) > 0.15) {
        addLine(out, [x, deckY + 0.06, tz], [x, y, tz], Math.max(3, Math.round((y - deckY) * 6)), [0.95, 0.62, 0.45], 0.018, 0.72, 0.004, rand);
      }
      idx++;
    }
  }

  // Rolling Marin Headlands fog wisps
  for (let i = 0; i < 240; i++) {
    out.push({
      x: (rand() - 0.5) * 9.5,
      y: 0.35 + rand() * 1.4,
      z: (rand() > 0.5 ? 1 : -1) * (1.1 + rand() * 1.5),
      r: 0.82,
      g: 0.88,
      b: 0.95,
      a: 0.22 + rand() * 0.14,
      sx: 0.42,
      sy: 0.16,
      sz: 0.38,
    });
  }

  return out;
}

/** 3. Great Pyramid of Giza & Desert Dunes (29.9792, 31.1342) */
function buildGizaPyramid() {
  const rand = mulberry32(202603);
  const out = [];
  const SAND = [0.84, 0.69, 0.45];
  const STONE = [0.86, 0.75, 0.54];
  const CAP = [0.99, 0.88, 0.52];

  // Desert dunes terrain
  for (let x = -4.2; x <= 4.2; x += 0.26) {
    for (let z = -4.2; z <= 4.2; z += 0.26) {
      if (Math.hypot(x, z) > 4.6) continue;
      const dune = 0.12 * Math.sin(x * 0.9 + z * 0.5) + 0.07 * Math.cos(z * 1.3);
      const shade = 0.88 + dune * 0.6 + (rand() - 0.5) * 0.08;
      out.push({
        x: x + (rand() - 0.5) * 0.06,
        y: dune - 0.06,
        z: z + (rand() - 0.5) * 0.06,
        r: clamp(SAND[0] * shade, 0, 1),
        g: clamp(SAND[1] * shade, 0, 1),
        b: clamp(SAND[2] * shade, 0, 1),
        a: 0.84,
        sx: 0.17,
        sy: 0.04,
        sz: 0.17,
      });
    }
  }

  function addPyramid(cx, cz, baseHalf, height, layers) {
    for (let l = 0; l < layers; l++) {
      const t = l / layers;
      const y = t * height;
      const half = baseHalf * (1 - t);
      const perSide = Math.max(2, Math.round(half * 14));
      const isCapstone = t > 0.88;

      for (let side = 0; side < 4; side++) {
        // Directional sunset lighting per face
        const faceShade = [1.05, 0.82, 0.66, 0.92][side];
        for (let i = 0; i < perSide; i++) {
          const u = -half + (2 * half * i) / perSide;
          const x = cx + (side === 0 ? -half : side === 1 ? half : u);
          const z = cz + (side === 2 ? -half : side === 3 ? half : u);
          const baseC = isCapstone ? CAP : STONE;
          const n = 0.94 + rand() * 0.12;
          out.push({
            x: x + (rand() - 0.5) * 0.025,
            y: y + (rand() - 0.5) * 0.015,
            z: z + (rand() - 0.5) * 0.025,
            r: clamp(baseC[0] * faceShade * n, 0, 1),
            g: clamp(baseC[1] * faceShade * n, 0, 1),
            b: clamp(baseC[2] * faceShade * n, 0, 1),
            a: 0.95,
            sx: 0.075,
            sy: 0.055,
            sz: 0.075,
          });
        }
      }
    }
  }

  // Great Pyramid + Khafre companion + Menkaure
  addPyramid(0, 0, 2.05, 2.65, 34);
  addPyramid(-2.45, -1.85, 1.15, 1.5, 22);
  addPyramid(2.35, 1.85, 0.68, 0.92, 14);

  // Subtle twilight starfield / solar halo above plateau
  for (let i = 0; i < 160; i++) {
    const theta = rand() * Math.PI * 2;
    const phi = rand() * Math.PI * 0.36;
    const rad = 3.8 + rand() * 1.4;
    out.push({
      x: Math.cos(theta) * Math.sin(phi) * rad,
      y: 2.0 + Math.cos(phi) * rad * 0.55,
      z: Math.sin(theta) * Math.sin(phi) * rad,
      r: 0.72 + rand() * 0.28,
      g: 0.85 + rand() * 0.15,
      b: 1.0,
      a: 0.75,
      sx: 0.032,
      sy: 0.032,
      sz: 0.032,
    });
  }

  return out;
}

const outDir = resolve(dirname(fileURLToPath(import.meta.url)), '../public/splats');
const scenes = [
  ['tokyo-tower-shibuya.ply', buildTokyoTower()],
  ['golden-gate-san-francisco.ply', buildGoldenGate()],
  ['giza-pyramid-cairo.ply', buildGizaPyramid()],
];

for (const [name, splats] of scenes) {
  const target = resolve(outDir, name);
  writePly(target, splats);
  console.log(`${name}: ${splats.length} splats`);
}
