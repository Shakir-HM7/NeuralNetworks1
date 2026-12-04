import React, { useState, useRef, useEffect } from 'react';
import * as THREE from 'three';
import { buildF1CarMesh, disposeObjectTree } from './race/f1Builder';
import './TrainingCenter.css';

// ============================================================
// CONSTANTS — PRESERVED UNCHANGED
// ============================================================
const TRACK_WIDTH = 12;
const MAX_SPEED = 200;
const DT = 1 / 60;
const TRAIL_LENGTH = 250;

// Visual 3D scale mapping exact Training Center coordinates
const TC_SCALE = 0.25;
const TC_CENTER_X = 396;
const TC_CENTER_Y = 288;
const MAX_TRAIL_VERTS = 260;

// ============================================================
// TRACK DEFINITION — F1-inspired circuit (PRESERVED IDENTICAL)
// ============================================================
const CONTROL_POINTS = [
  { x: 200, y: 520 }, { x: 350, y: 520 }, { x: 500, y: 520 },
  { x: 620, y: 520 },
  // Turn 1 — medium-speed right
  { x: 700, y: 500 }, { x: 740, y: 450 }, { x: 730, y: 380 },
  // Short straight
  { x: 700, y: 310 }, { x: 680, y: 260 },
  // Chicane
  { x: 630, y: 220 }, { x: 570, y: 200 }, { x: 530, y: 170 }, { x: 540, y: 120 },
  // Back straight (long)
  { x: 500, y: 80 }, { x: 400, y: 60 }, { x: 280, y: 55 },
  // Fast sweeping left
  { x: 180, y: 70 }, { x: 110, y: 120 }, { x: 80, y: 200 },
  // Hairpin right
  { x: 70, y: 290 }, { x: 50, y: 360 }, { x: 70, y: 410 }, { x: 120, y: 440 },
  // Return to start
  { x: 160, y: 480 }, { x: 170, y: 510 },
];

function catmullRom(points, segs) {
  const r = [];
  const n = points.length;
  for (let i = 0; i < n; i++) {
    const p0 = points[(i - 1 + n) % n];
    const p1 = points[i];
    const p2 = points[(i + 1) % n];
    const p3 = points[(i + 2) % n];
    for (let j = 0; j < segs; j++) {
      const t = j / segs;
      const t2 = t * t;
      const t3 = t2 * t;
      r.push({
        x: 0.5 * ((2 * p1.x) + (-p0.x + p2.x) * t + (2 * p0.x - 5 * p1.x + 4 * p2.x - p3.x) * t2 + (-p0.x + 3 * p1.x - 3 * p2.x + p3.x) * t3),
        y: 0.5 * ((2 * p1.y) + (-p0.y + p2.y) * t + (2 * p0.y - 5 * p1.y + 4 * p2.y - p3.y) * t2 + (-p0.y + 3 * p1.y - 3 * p2.y + p3.y) * t3),
      });
    }
  }
  return r;
}

const TRACK_POINTS = catmullRom(CONTROL_POINTS, 20);
const TRACK_LENGTH_PX = (() => {
  let len = 0;
  for (let i = 1; i < TRACK_POINTS.length; i++) {
    const dx = TRACK_POINTS[i].x - TRACK_POINTS[i - 1].x;
    const dy = TRACK_POINTS[i].y - TRACK_POINTS[i - 1].y;
    len += Math.sqrt(dx * dx + dy * dy);
  }
  return len;
})();

function getTrackState(progress) {
  const p = ((progress % 1) + 1) % 1;
  const total = TRACK_POINTS.length;
  const idx = p * total;
  const i0 = Math.floor(idx) % total;
  const i1 = (i0 + 1) % total;
  const frac = idx - Math.floor(idx);
  const pos = {
    x: TRACK_POINTS[i0].x + (TRACK_POINTS[i1].x - TRACK_POINTS[i0].x) * frac,
    y: TRACK_POINTS[i0].y + (TRACK_POINTS[i1].y - TRACK_POINTS[i0].y) * frac,
  };
  const iPrev = (i0 - 1 + total) % total;
  const iNext = (i1 + 1) % total;
  const tx = TRACK_POINTS[iNext].x - TRACK_POINTS[iPrev].x;
  const ty = TRACK_POINTS[iNext].y - TRACK_POINTS[iPrev].y;
  const tLen = Math.sqrt(tx * tx + ty * ty) || 1;
  return {
    pos,
    tangent: { x: tx / tLen, y: ty / tLen },
    normal: { x: -ty / tLen, y: tx / tLen },
  };
}

function getCurvature(progress) {
  const s1 = getTrackState(progress - 0.005);
  const s2 = getTrackState(progress + 0.005);
  let a = Math.atan2(s2.tangent.y, s2.tangent.x) - Math.atan2(s1.tangent.y, s1.tangent.x);
  while (a > Math.PI) a -= 2 * Math.PI;
  while (a < -Math.PI) a += 2 * Math.PI;
  return a / 0.01;
}

// ============================================================
// SIMULATION STEP — deterministic, epoch-aware (PRESERVED IDENTICAL)
// ============================================================
function simulationStep(state) {
  const epoch = state.epoch;
  // Quality: epoch 0 = best (1.0), epoch 1000 = worst (0.0)
  var quality = Math.max(0, Math.min(1, 1.0 - epoch / 1000));
  var pQ = 0.05 + quality * 0.95;
  var nL = 0.85 * (1 - quality);

  let { progress, speed, cte, steerAngle, reward, collisions, lapCount } = state;
  const curvature = getCurvature(progress);

  const distLeft = (TRACK_WIDTH / 2) - cte;
  const distRight = (TRACK_WIDTH / 2) + cte;

  const optimalSteer = -cte * 0.15 - curvature * 0.4 * pQ;
  const absK = Math.abs(curvature);
  const optimalSpeed = MAX_SPEED * Math.max(0.40, 1.0 - absK * 0.28) * (0.65 + 0.35 * pQ);

  // Deterministic noise (no Math.random)
  const phi = state.frame * 0.037 + progress * 137.5;
  const n1 = Math.sin(phi) * Math.cos(phi * 2.3);
  const n2 = Math.cos(phi * 1.7) * Math.sin(phi * 0.9);

  const targetSteer = optimalSteer * pQ + n1 * nL * 2.0;
  const targetSpeed = optimalSpeed + n2 * nL * MAX_SPEED * 0.3;

  // Smooth steering
  steerAngle += (targetSteer - steerAngle) * Math.min(1, 3.0 * DT);
  steerAngle = Math.max(-1, Math.min(1, steerAngle));

  let accelInput = 0;
  let brakeInput = 0;
  if (speed < targetSpeed) { accelInput = Math.min(1, (targetSpeed - speed) / 25); }
  else { brakeInput = Math.min(1, (speed - targetSpeed) / 25); }

  speed += (accelInput * 110 - brakeInput * 140) * DT;
  speed = Math.max(22, Math.min(speed, MAX_SPEED));

  progress = (progress + (speed * DT) / TRACK_LENGTH_PX) % 1.0;
  cte += steerAngle * speed * 0.003 * DT * 60;

  if (progress < 0.01 && state.progress > 0.95) { lapCount += 1; }

  let collided = false;
  if (Math.abs(cte) >= TRACK_WIDTH / 2) {
    collided = true;
    cte = Math.sign(cte) * (TRACK_WIDTH / 2 - 0.5);
    speed *= 0.4;
    if (state.frame - state.lastCollisionFrame > 30) {
      collisions += 1;
      reward -= 25;
      state.lastCollisionFrame = state.frame;
    }
  }

  reward += speed * DT * (1.0 - Math.abs(cte) / (TRACK_WIDTH / 2)) * 0.1;

  const outSL = Math.max(0, steerAngle);
  const outSR = Math.max(0, -steerAngle);
  const outTh = Math.max(0, Math.min(1, accelInput));
  const outBr = Math.max(0, Math.min(1, brakeInput));

  // Compute car world position for trail
  const ts = getTrackState(progress);
  const carX = ts.pos.x + ts.normal.x * cte;
  const carY = ts.pos.y + ts.normal.y * cte;

  // Trail buffer (mutate in place for perf)
  const trail = state.trail;
  trail.push({ x: carX, y: carY });
  if (trail.length > TRAIL_LENGTH) trail.shift();

  return {
    ...state,
    progress, speed, cte, steerAngle, reward, collisions, lapCount,
    curvature, collided, frame: state.frame + 1,
    inputs: [distLeft, distRight, speed, curvature],
    outputs: [outSL, outSR, outTh, outBr],
    carX, carY,
    trackTangent: ts.tangent, trackNormal: ts.normal,
    trail,
  };
}

// ============================================================
// 3D CIRCUIT BUILDER — Uses exact TRACK_POINTS & TRACK_WIDTH = 12
// ============================================================
function getTCElevation(progress) {
  const p = ((progress % 1) + 1) % 1;
  return Math.sin(p * Math.PI * 4) * 1.45 + Math.cos(p * Math.PI * 6) * 0.7;
}

function toTC3D(x, y, progress, yOff = 0) {
  return [
    (x - TC_CENTER_X) * TC_SCALE,
    getTCElevation(progress) + yOff,
    (y - TC_CENTER_Y) * TC_SCALE,
  ];
}

function createTCKerbTex() {
  const c = document.createElement('canvas');
  c.width = 32;
  c.height = 64;
  const ctx = c.getContext('2d');
  ctx.fillStyle = '#e10600';
  ctx.fillRect(0, 0, 32, 32);
  ctx.fillStyle = '#f1f5f9';
  ctx.fillRect(0, 32, 32, 32);
  const tex = new THREE.CanvasTexture(c);
  tex.wrapS = THREE.RepeatWrapping;
  tex.wrapT = THREE.RepeatWrapping;
  tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}

function createTCDarkGrassTex() {
  const c = document.createElement('canvas');
  c.width = 256;
  c.height = 256;
  const ctx = c.getContext('2d');

  // Calibrated dark natural olive-green grass (visibly above charcoal sky in sRGB->Linear)
  ctx.fillStyle = '#243c26';
  ctx.fillRect(0, 0, 256, 256);

  // Subtle organic ground patches (moss, drier olive, deeper turf)
  const patches = [
    { x: 52, y: 64, r: 62, col: 'rgba(54, 86, 48, 0.50)' },
    { x: 186, y: 52, r: 58, col: 'rgba(24, 46, 29, 0.54)' },
    { x: 132, y: 175, r: 70, col: 'rgba(48, 78, 45, 0.44)' },
    { x: 218, y: 210, r: 50, col: 'rgba(28, 52, 34, 0.48)' },
    { x: 30, y: 214, r: 46, col: 'rgba(58, 90, 50, 0.42)' },
  ];
  patches.forEach((pt) => {
    const grad = ctx.createRadialGradient(pt.x, pt.y, 4, pt.x, pt.y, pt.r);
    grad.addColorStop(0, pt.col);
    grad.addColorStop(1, 'transparent');
    ctx.fillStyle = grad;
    ctx.fillRect(0, 0, 256, 256);
  });

  // Deterministic grass blade / soil micro-texture
  for (let i = 0; i < 4200; i++) {
    const x = (i * 79 + (i % 7) * 13) % 256;
    const y = (i * 131 + (i % 5) * 17) % 256;
    const shade = i % 4;
    ctx.fillStyle =
      shade === 0
        ? 'rgba(66, 102, 56, 0.44)'
        : shade === 1
          ? 'rgba(22, 40, 26, 0.50)'
          : shade === 2
            ? 'rgba(52, 82, 46, 0.36)'
            : 'rgba(30, 56, 38, 0.40)';
    ctx.fillRect(x, y, 2, i % 3 === 0 ? 3 : 2);
  }

  const tex = new THREE.CanvasTexture(c);
  tex.wrapS = THREE.RepeatWrapping;
  tex.wrapT = THREE.RepeatWrapping;
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.anisotropy = 4;
  return tex;
}

function createCyanGlowDiscTex() {
  const c = document.createElement('canvas');
  c.width = 128;
  c.height = 128;
  const ctx = c.getContext('2d');
  const grad = ctx.createRadialGradient(64, 64, 2, 64, 64, 62);
  grad.addColorStop(0, 'rgba(0, 212, 255, 0.72)');
  grad.addColorStop(0.35, 'rgba(0, 174, 255, 0.32)');
  grad.addColorStop(0.75, 'rgba(0, 130, 220, 0.08)');
  grad.addColorStop(1, 'rgba(0, 0, 0, 0)');
  ctx.fillStyle = grad;
  ctx.fillRect(0, 0, 128, 128);
  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}

function smoothstep(edge0, edge1, x) {
  const t = Math.max(0, Math.min(1, (x - edge0) / (edge1 - edge0)));
  return t * t * (3 - 2 * t);
}

function buildRollingTerrain3D(samples, wallOff, grassTex) {
  const envGroup = new THREE.Group();
  const width = 360;
  const depth = 280;
  const segX = 108;
  const segZ = 84;
  const cols = segX + 1;

  const geo = new THREE.PlaneGeometry(width, depth, segX, segZ);
  geo.rotateX(-Math.PI / 2);

  const posAttr = geo.attributes.position;
  const uvAttr = geo.attributes.uv;
  const count = posAttr.count;
  const colors = new Float32Array(count * 3);
  const distGrid = new Float32Array(count);

  // Subsample track centerline for fast exact nearest-point evaluation
  const stride = Math.max(1, Math.floor(samples.length / 180));
  const trackRefs = [];
  for (let i = 0; i < samples.length; i += stride) {
    trackRefs.push(samples[i]);
  }

  for (let i = 0; i < count; i++) {
    const vx = posAttr.getX(i);
    const vz = posAttr.getZ(i);

    let minDistSq = Infinity;
    let nearestY = 0;
    for (let j = 0; j < trackRefs.length; j++) {
      const s = trackRefs[j];
      const dx = vx - s.cx;
      const dz = vz - s.cz;
      const d2 = dx * dx + dz * dz;
      if (d2 < minDistSq) {
        minDistSq = d2;
        nearestY = s.cy;
      }
    }
    const dTrack = Math.sqrt(minDistSq);
    distGrid[i] = dTrack;

    // Gentle multi-octave rolling terrain height outside track barriers
    const hillWave =
      Math.sin(vx * 0.026 + 0.4) * Math.cos(vz * 0.031 - 0.3) * 2.55 +
      Math.sin(vx * 0.055 - vz * 0.044 + 1.1) * 1.15 +
      Math.cos(vx * 0.017 + vz * 0.021 + 2.2) * 1.55;

    // Softly elevate distant horizon hills for 3D depth while keeping foreground clear for 3D ISO camera
    const radialDist = Math.hypot(vx * 0.78, vz);
    const horizonLift = smoothstep(58, 125, radialDist) * 2.2;
    const foregroundAtten = vz > 24 ? 0.46 : 1.0;

    // Smooth blend from track skirt (safely tucked beneath road/kerbs/verges) to outer hills
    const outerBlend = smoothstep(wallOff + 1.4, wallOff + 16.5, dTrack);
    const rawHillY = (hillWave * foregroundAtten + horizonLift * (vz > 32 ? 0.3 : 1.0));
    const y = (nearestY - 0.65) * (1 - outerBlend) + (rawHillY - 0.55) * outerBlend;

    posAttr.setY(i, y);

    // Tile grass texture crisply across large ground expanse
    uvAttr.setXY(i, uvAttr.getX(i) * 22, uvAttr.getY(i) * 17);

    // Subtle elevation-based linear vertex tint (1.0 near skirt to blend cleanly with trackside grass strips)
    const hNorm = Math.max(-1, Math.min(1, y / 4.2));
    const shade = 0.78 + smoothstep(-0.7, 0.9, hNorm) * 0.46;
    const skirtFade = smoothstep(wallOff + 2.0, wallOff + 12.0, dTrack);
    const rTint = 1.0 + skirtFade * (shade * 0.98 - 1.0);
    const gTint = 1.0 + skirtFade * (shade * 1.06 - 1.0);
    const bTint = 1.0 + skirtFade * (shade * 0.88 - 1.0);
    colors[i * 3] = rTint;
    colors[i * 3 + 1] = gTint;
    colors[i * 3 + 2] = bTint;
  }

  geo.setAttribute('color', new THREE.BufferAttribute(colors, 3));
  geo.computeVertexNormals();

  const terrainMat = new THREE.MeshStandardMaterial({
    map: grassTex,
    vertexColors: true,
    roughness: 0.94,
    metalness: 0.02,
  });
  const terrainMesh = new THREE.Mesh(geo, terrainMat);
  terrainMesh.receiveShadow = true;
  envGroup.add(terrainMesh);

  // Marching-squares topographical iso-contours strictly outside barriers
  const contourLevels = [-2.4, -1.0, 0.4, 1.8, 3.2, 4.6];
  const contourPts = [];
  const minContourDist = wallOff + 2.4;

  const pushInterp = (iA, iB, level) => {
    const yA = posAttr.getY(iA);
    const yB = posAttr.getY(iB);
    const denom = yB - yA;
    const t = Math.abs(denom) < 1e-5 ? 0.5 : Math.max(0, Math.min(1, (level - yA) / denom));
    contourPts.push(
      posAttr.getX(iA) + (posAttr.getX(iB) - posAttr.getX(iA)) * t,
      yA + denom * t + 0.055,
      posAttr.getZ(iA) + (posAttr.getZ(iB) - posAttr.getZ(iA)) * t
    );
  };

  for (let r = 0; r < segZ; r++) {
    for (let c = 0; c < segX; c++) {
      const i0 = r * cols + c;
      const i1 = i0 + 1;
      const i2 = i0 + cols + 1;
      const i3 = i0 + cols;
      if (
        distGrid[i0] < minContourDist ||
        distGrid[i1] < minContourDist ||
        distGrid[i2] < minContourDist ||
        distGrid[i3] < minContourDist
      ) {
        continue;
      }
      const ys = [posAttr.getY(i0), posAttr.getY(i1), posAttr.getY(i2), posAttr.getY(i3)];
      const corners = [i0, i1, i2, i3];
      for (let lIdx = 0; lIdx < contourLevels.length; lIdx++) {
        const level = contourLevels[lIdx];
        const hits = [];
        for (let e = 0; e < 4; e++) {
          const next = (e + 1) & 3;
          if ((ys[e] < level && ys[next] >= level) || (ys[next] < level && ys[e] >= level)) {
            hits.push([corners[e], corners[next]]);
          }
        }
        if (hits.length === 2) {
          pushInterp(hits[0][0], hits[0][1], level);
          pushInterp(hits[1][0], hits[1][1], level);
        } else if (hits.length === 4) {
          pushInterp(hits[0][0], hits[0][1], level);
          pushInterp(hits[1][0], hits[1][1], level);
          pushInterp(hits[2][0], hits[2][1], level);
          pushInterp(hits[3][0], hits[3][1], level);
        }
      }
    }
  }

  if (contourPts.length >= 6) {
    const contourGeo = new THREE.BufferGeometry();
    contourGeo.setAttribute('position', new THREE.Float32BufferAttribute(contourPts, 3));
    const contourMat = new THREE.LineBasicMaterial({ color: '#38bdf8', transparent: true, opacity: 0.22 });
    envGroup.add(new THREE.LineSegments(contourGeo, contourMat));
  }

  // Faint surface-hugging engineering reference grid strictly outside barriers
  const gridPts = [];
  const minGridDist = wallOff + 3.2;
  for (let r = 0; r <= segZ; r += 6) {
    for (let c = 0; c < segX; c++) {
      const a = r * cols + c;
      const b = a + 1;
      if (distGrid[a] >= minGridDist && distGrid[b] >= minGridDist) {
        gridPts.push(
          posAttr.getX(a), posAttr.getY(a) + 0.04, posAttr.getZ(a),
          posAttr.getX(b), posAttr.getY(b) + 0.04, posAttr.getZ(b)
        );
      }
    }
  }
  for (let c = 0; c <= segX; c += 6) {
    for (let r = 0; r < segZ; r++) {
      const a = r * cols + c;
      const b = a + cols;
      if (distGrid[a] >= minGridDist && distGrid[b] >= minGridDist) {
        gridPts.push(
          posAttr.getX(a), posAttr.getY(a) + 0.04, posAttr.getZ(a),
          posAttr.getX(b), posAttr.getY(b) + 0.04, posAttr.getZ(b)
        );
      }
    }
  }
  if (gridPts.length >= 6) {
    const gridGeo = new THREE.BufferGeometry();
    gridGeo.setAttribute('position', new THREE.Float32BufferAttribute(gridPts, 3));
    const gridMat = new THREE.LineBasicMaterial({ color: '#38bdf8', transparent: true, opacity: 0.085 });
    envGroup.add(new THREE.LineSegments(gridGeo, gridMat));
  }

  return envGroup;
}

function buildTCStrip(samples, offIn, offOut, yIn, yOut, uvScale = 0.25) {
  const pos = [];
  const uvs = [];
  const idx = [];
  let dist = 0;
  for (let i = 0; i < samples.length; i++) {
    const s = samples[i];
    if (i > 0) dist += Math.hypot(s.cx - samples[i - 1].cx, s.cz - samples[i - 1].cz);
    pos.push(s.cx + s.nx * offIn, s.cy + yIn, s.cz + s.nz * offIn);
    pos.push(s.cx + s.nx * offOut, s.cy + yOut, s.cz + s.nz * offOut);
    const v = dist * uvScale;
    uvs.push(0, v, 1, v);
    if (i < samples.length - 1) {
      const b = i * 2;
      idx.push(b, b + 1, b + 2, b + 1, b + 3, b + 2);
    }
  }
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  geo.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2));
  geo.setIndex(idx);
  geo.computeVertexNormals();
  return geo;
}

function buildTCWall(samples, off, height, yBase) {
  const pos = [];
  const idx = [];
  for (let i = 0; i < samples.length; i++) {
    const s = samples[i];
    const x = s.cx + s.nx * off;
    const z = s.cz + s.nz * off;
    pos.push(x, s.cy + yBase, z, x, s.cy + yBase + height, z);
    if (i < samples.length - 1) {
      const b = i * 2;
      idx.push(b, b + 1, b + 2, b + 1, b + 3, b + 2);
    }
  }
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  geo.setIndex(idx);
  geo.computeVertexNormals();
  return geo;
}

function buildTrainingCircuit3D() {
  const group = new THREE.Group();
  const total = TRACK_POINTS.length;
  const samples = [];
  const centerLinePts = [];

  for (let i = 0; i <= total; i++) {
    const p = (i % total) / total;
    const ts = getTrackState(p);
    const [cx, cy, cz] = toTC3D(ts.pos.x, ts.pos.y, p);
    samples.push({ p, cx, cy, cz, nx: ts.normal.x, nz: ts.normal.y, tx: ts.tangent.x, tz: ts.tangent.y });
    centerLinePts.push(new THREE.Vector3(cx, cy + 0.05, cz));
  }

  const halfRoad = TRACK_WIDTH * TC_SCALE; // 3.0
  const kerbOut = halfRoad + 0.55;
  const wallOff = halfRoad + 1.4;
  const grassOut = halfRoad + 7.5;

  // 1. Road Asphalt
  const roadMat = new THREE.MeshStandardMaterial({
    color: '#202636',
    roughness: 0.78,
    metalness: 0.14,
    side: THREE.DoubleSide,
  });
  const roadMesh = new THREE.Mesh(buildTCStrip(samples, -halfRoad, halfRoad, 0.02, 0.02), roadMat);
  roadMesh.receiveShadow = true;
  group.add(roadMesh);

  // 2. Red & White Racing Kerbs
  const kerbTex = createTCKerbTex();
  const kerbMat = new THREE.MeshStandardMaterial({
    map: kerbTex,
    roughness: 0.55,
    metalness: 0.05,
    side: THREE.DoubleSide,
  });
  group.add(new THREE.Mesh(buildTCStrip(samples, halfRoad, kerbOut, 0.045, 0.03, 0.55), kerbMat));
  group.add(new THREE.Mesh(buildTCStrip(samples, -kerbOut, -halfRoad, 0.03, 0.045, 0.55), kerbMat));

  // 3. Natural Dark Olive-Green 3D Landscape, Iso-Contours & Trackside Sensor Beacons
  const grassTex = createTCDarkGrassTex();
  const grassMat = new THREE.MeshStandardMaterial({
    map: grassTex,
    roughness: 0.94,
    metalness: 0.02,
    side: THREE.DoubleSide,
  });
  const outerGrassMesh = new THREE.Mesh(buildTCStrip(samples, kerbOut, grassOut, 0.0, -0.46, 0.16), grassMat);
  outerGrassMesh.receiveShadow = true;
  const innerGrassMesh = new THREE.Mesh(buildTCStrip(samples, -grassOut, -kerbOut, -0.52, 0.0, 0.16), grassMat);
  innerGrassMesh.receiveShadow = true;
  group.add(outerGrassMesh);
  group.add(innerGrassMesh);

  group.add(buildRollingTerrain3D(samples, wallOff, grassTex));

  // Perimeter Iso-Elevation Lines outside barriers (never overlapping road)
  const contourMat = new THREE.LineBasicMaterial({ color: '#2ea8cc', transparent: true, opacity: 0.28 });
  [
    { off: wallOff + 2.2, yOff: -0.14 },
    { off: wallOff + 5.2, yOff: -0.34 },
  ].forEach((cSpec) => {
    const cPts = samples.map((s) => new THREE.Vector3(s.cx + s.nx * cSpec.off, s.cy + cSpec.yOff, s.cz + s.nz * cSpec.off));
    group.add(new THREE.Line(new THREE.BufferGeometry().setFromPoints(cPts), contourMat));
  });

  // Minimal Trackside Engineering Bollards & Sensor Beacons (strictly outside barriers)
  const bollardStep = 28;
  const bollardCount = Math.floor(samples.length / bollardStep);
  const bollardBaseGeo = new THREE.BoxGeometry(0.28, 0.52, 0.28);
  const bollardBaseMat = new THREE.MeshStandardMaterial({ color: '#141e30', metalness: 0.55, roughness: 0.45 });
  const bollardCapGeo = new THREE.BoxGeometry(0.3, 0.08, 0.3);
  const bollardCapMat = new THREE.MeshBasicMaterial({ color: '#00c8ff', transparent: true, opacity: 0.72 });
  const bollardInst = new THREE.InstancedMesh(bollardBaseGeo, bollardBaseMat, bollardCount);
  const capInst = new THREE.InstancedMesh(bollardCapGeo, bollardCapMat, bollardCount);
  const bDummy = new THREE.Object3D();
  let bIdx = 0;
  for (let i = 0; i < samples.length && bIdx < bollardCount; i += bollardStep) {
    const s = samples[i];
    const off = wallOff + 1.35;
    const yaw = Math.atan2(s.tx, s.tz);
    bDummy.position.set(s.cx + s.nx * off, s.cy + 0.14, s.cz + s.nz * off);
    bDummy.rotation.set(0, yaw, 0);
    bDummy.updateMatrix();
    bollardInst.setMatrixAt(bIdx, bDummy.matrix);

    bDummy.position.set(s.cx + s.nx * off, s.cy + 0.42, s.cz + s.nz * off);
    bDummy.updateMatrix();
    capInst.setMatrixAt(bIdx, bDummy.matrix);
    bIdx++;
  }
  bollardInst.count = bIdx;
  capInst.count = bIdx;
  group.add(bollardInst);
  group.add(capInst);

  // Intentional Cyan Telemetry Beacons with subtle radial ground glow pads outside barriers
  const glowTex = createCyanGlowDiscTex();
  const glowPadMat = new THREE.MeshBasicMaterial({
    map: glowTex,
    transparent: true,
    opacity: 0.42,
    blending: THREE.AdditiveBlending,
    depthWrite: false,
    side: THREE.DoubleSide,
  });
  const mastGeo = new THREE.CylinderGeometry(0.08, 0.13, 1.35, 8);
  const mastMat = new THREE.MeshStandardMaterial({ color: '#182438', metalness: 0.65, roughness: 0.35 });
  const beaconTipGeo = new THREE.CylinderGeometry(0.14, 0.14, 0.22, 10);
  const beaconTipMat = new THREE.MeshBasicMaterial({ color: '#00e5ff' });
  [0.08, 0.22, 0.413, 0.56, 0.746, 0.89].forEach((prog) => {
    const ts = getTrackState(prog);
    const bOff = wallOff + 2.05;
    const [bx, by, bz] = toTC3D(ts.pos.x + ts.normal.x * (bOff / TC_SCALE), ts.pos.y + ts.normal.y * (bOff / TC_SCALE), prog, -0.14);

    const mast = new THREE.Mesh(mastGeo, mastMat);
    mast.position.set(bx, by + 0.65, bz);
    group.add(mast);

    const tip = new THREE.Mesh(beaconTipGeo, beaconTipMat);
    tip.position.set(bx, by + 1.38, bz);
    group.add(tip);

    const glowDisc = new THREE.Mesh(new THREE.PlaneGeometry(3.4, 3.4), glowPadMat);
    glowDisc.position.set(bx, by + 0.06, bz);
    glowDisc.rotation.x = -Math.PI / 2;
    glowDisc.renderOrder = 2;
    group.add(glowDisc);
  });

  // Faint cyan engineering sector pads outside the perimeter barrier
  const padMat = new THREE.MeshBasicMaterial({ color: '#00c8ff', transparent: true, opacity: 0.34, side: THREE.DoubleSide });
  [0.08, 0.413, 0.746].forEach((prog) => {
    const ts = getTrackState(prog);
    const padOff = wallOff + 1.25;
    const [px, py, pz] = toTC3D(ts.pos.x + ts.normal.x * (padOff / TC_SCALE), ts.pos.y + ts.normal.y * (padOff / TC_SCALE), prog, -0.05);
    const pad = new THREE.Mesh(new THREE.PlaneGeometry(1.1, 0.55), padMat);
    pad.position.set(px, py, pz);
    pad.rotation.order = 'YXZ';
    pad.rotation.y = Math.atan2(ts.tangent.x, ts.tangent.y);
    pad.rotation.x = -Math.PI / 2;
    group.add(pad);
  });

  // 4. Trackside Steel Barriers with subtle electric blue / red edge accents
  const wallMat = new THREE.MeshStandardMaterial({ color: '#4b5873', roughness: 0.45, metalness: 0.6, side: THREE.DoubleSide });
  group.add(new THREE.Mesh(buildTCWall(samples, wallOff, 0.48, 0.05), wallMat));
  group.add(new THREE.Mesh(buildTCWall(samples, -wallOff, 0.48, 0.05), wallMat));

  const blueRail = new THREE.MeshBasicMaterial({ color: '#00a8ff', side: THREE.DoubleSide });
  const redRail = new THREE.MeshBasicMaterial({ color: '#e10600', side: THREE.DoubleSide });
  group.add(new THREE.Mesh(buildTCWall(samples, wallOff, 0.08, 0.53), blueRail));
  group.add(new THREE.Mesh(buildTCWall(samples, -wallOff, 0.08, 0.53), redRail));

  // 5. Blue Reference Racing Line (Centerline)
  const refLineGeo = new THREE.BufferGeometry().setFromPoints(centerLinePts);
  const refLineMat = new THREE.LineBasicMaterial({ color: '#00a8ff', transparent: true, opacity: 0.58 });
  group.add(new THREE.Line(refLineGeo, refLineMat));

  // 6. Yellow Cornering / Braking Zones derived strictly from actual getCurvature()
  const cornerVerts = [];
  for (let i = 0; i < total; i++) {
    const p = i / total;
    if (Math.abs(getCurvature(p)) > 1.35) {
      const s = samples[i];
      cornerVerts.push(
        s.cx + s.nx * (halfRoad - 0.35), s.cy + 0.06, s.cz + s.nz * (halfRoad - 0.35),
        s.cx - s.nx * (halfRoad - 0.35), s.cy + 0.06, s.cz - s.nz * (halfRoad - 0.35)
      );
    }
  }
  if (cornerVerts.length > 0) {
    const cGeo = new THREE.BufferGeometry();
    cGeo.setAttribute('position', new THREE.Float32BufferAttribute(cornerVerts, 3));
    group.add(new THREE.LineSegments(cGeo, new THREE.LineBasicMaterial({ color: '#ffd100', transparent: true, opacity: 0.4 })));
  }

  // 7. Start/Finish Line (0.08) + Sector Divisions (0.413, 0.746)
  [0.08, 0.413, 0.746].forEach((prog, idx) => {
    const ts = getTrackState(prog);
    const [sx, sy, sz] = toTC3D(ts.pos.x, ts.pos.y, prog, 0.06);
    const yaw = Math.atan2(ts.tangent.x, ts.tangent.y);
    const strip = new THREE.Mesh(
      new THREE.PlaneGeometry(halfRoad * 2, idx === 0 ? 1.1 : 0.45),
      new THREE.MeshBasicMaterial({
        color: idx === 0 ? '#ffffff' : '#ffd100',
        transparent: true,
        opacity: idx === 0 ? 0.85 : 0.5,
        side: THREE.DoubleSide,
      })
    );
    strip.position.set(sx, sy, sz);
    strip.rotation.order = 'YXZ';
    strip.rotation.y = yaw;
    strip.rotation.x = -Math.PI / 2;
    group.add(strip);
  });

  // Start/Finish Engineering Gantry
  const sf = getTrackState(0.08);
  const [gx, gy, gz] = toTC3D(sf.pos.x, sf.pos.y, 0.08, 0);
  const gantry = new THREE.Group();
  gantry.position.set(gx, gy, gz);
  gantry.rotation.y = Math.atan2(sf.tangent.x, sf.tangent.y);
  const gMat = new THREE.MeshStandardMaterial({ color: '#111a2e', metalness: 0.7, roughness: 0.35 });
  const postL = new THREE.Mesh(new THREE.BoxGeometry(0.32, 3.2, 0.4), gMat);
  postL.position.set(-halfRoad - 0.5, 1.6, 0);
  const postR = new THREE.Mesh(new THREE.BoxGeometry(0.32, 3.2, 0.4), gMat);
  postR.position.set(halfRoad + 0.5, 1.6, 0);
  const span = new THREE.Mesh(new THREE.BoxGeometry(halfRoad * 2 + 1.3, 0.5, 0.42), gMat);
  span.position.set(0, 3.05, 0);
  const stripe = new THREE.Mesh(
    new THREE.BoxGeometry(halfRoad * 2 + 1.0, 0.1, 0.46),
    new THREE.MeshBasicMaterial({ color: '#e10600' })
  );
  stripe.position.set(0, 3.3, 0);
  gantry.add(postL, postR, span, stripe);
  group.add(gantry);

  return group;
}

// ============================================================
// 3D CIRCUIT CANVAS — Synchronized with simState, zoom, followCar
// ============================================================
function TrackCanvas({ simState, zoom, followCar, camAngle }) {
  const hostRef = useRef(null);
  const canvasRef = useRef(null);
  const camAngleRef = useRef(camAngle);
  useEffect(() => {
    camAngleRef.current = camAngle;
  }, [camAngle]);

  useEffect(() => {
    const host = hostRef.current;
    const canvas = canvasRef.current;
    if (!host || !canvas) return;

    const renderer = new THREE.WebGLRenderer({ canvas, antialias: true, powerPreference: 'high-performance' });
    renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
    renderer.shadowMap.enabled = true;
    renderer.shadowMap.type = THREE.PCFSoftShadowMap;

    const scene = new THREE.Scene();
    scene.background = new THREE.Color('#07101b');
    scene.fog = new THREE.Fog('#07101b', 220, 480);

    const camera = new THREE.PerspectiveCamera(42, 16 / 10, 0.5, 650);

    // Lighting
    scene.add(new THREE.HemisphereLight('#8ecae6', '#182b1d', 1.05));
    const dirLight = new THREE.DirectionalLight('#fff6ea', 1.5);
    dirLight.position.set(55, 110, 45);
    dirLight.castShadow = true;
    dirLight.shadow.mapSize.width = 1024;
    dirLight.shadow.mapSize.height = 1024;
    dirLight.shadow.camera.near = 10;
    dirLight.shadow.camera.far = 260;
    dirLight.shadow.camera.left = -105;
    dirLight.shadow.camera.right = 105;
    dirLight.shadow.camera.top = 80;
    dirLight.shadow.camera.bottom = -80;
    scene.add(dirLight);

    // Circuit
    const circuit = buildTrainingCircuit3D();
    scene.add(circuit);

    // 3D Red Bull Racing-inspired F1 Car (reused from f1Builder)
    const f1Car = buildF1CarMesh('human');
    f1Car.root.scale.setScalar(0.66);
    scene.add(f1Car.root);

    // Rear brake glow accent light mesh
    const brakeGlow = new THREE.Mesh(
      new THREE.BoxGeometry(0.32, 0.16, 0.1),
      new THREE.MeshBasicMaterial({ color: '#ff1e38', transparent: true, opacity: 0 })
    );
    brakeGlow.position.set(0, 0.35, -2.52);
    f1Car.root.add(brakeGlow);

    // Pre-allocated dynamic Red Current Trail & Yellow Best Trail
    const makeDynamicLine = (colorHex) => {
      const arr = new Float32Array(MAX_TRAIL_VERTS * 3);
      const geo = new THREE.BufferGeometry();
      geo.setAttribute('position', new THREE.BufferAttribute(arr, 3));
      geo.setDrawRange(0, 0);
      const line = new THREE.Line(geo, new THREE.LineBasicMaterial({ color: colorHex, transparent: true, opacity: 0.9 }));
      line.frustumCulled = false;
      scene.add(line);
      return { arr, geo };
    };
    const currTrailLine = makeDynamicLine('#e10600'); // Red: current trajectory
    const bestTrailLine = makeDynamicLine('#ffd100'); // Yellow: best lap reference

    // Lateral distance sensor rays (matching Dist Left / Dist Right)
    const rayArr = new Float32Array(12); // 2 lines × 2 pts × 3 floats
    const rayGeo = new THREE.BufferGeometry();
    rayGeo.setAttribute('position', new THREE.BufferAttribute(rayArr, 3));
    const rayMat = new THREE.LineBasicMaterial({ color: '#00a8ff', transparent: true, opacity: 0.75 });
    const rayLines = new THREE.LineSegments(rayGeo, rayMat);
    rayLines.frustumCulled = false;
    scene.add(rayLines);

    const syncResize = () => {
      const rect = host.getBoundingClientRect();
      const w = Math.max(1, Math.round(rect.width));
      const h = Math.max(1, Math.round(rect.height));
      renderer.setSize(w, h, false);
      camera.aspect = w / h;
      camera.updateProjectionMatrix();
    };
    syncResize();
    const ro = typeof ResizeObserver !== 'undefined' ? new ResizeObserver(syncResize) : null;
    ro?.observe(host);
    window.addEventListener('resize', syncResize);

    const camPos = new THREE.Vector3(0, 120, 110);
    const camLook = new THREE.Vector3(0, 0, 2);
    const desiredPos = new THREE.Vector3();
    const desiredLook = new THREE.Vector3();
    let lastTime = performance.now();
    let animId = null;

    const findPointElevation = (wx, wy) => {
      let bestIdx = 0;
      let bestD2 = Infinity;
      for (let i = 0; i < TRACK_POINTS.length; i += 2) {
        const dx = TRACK_POINTS[i].x - wx;
        const dy = TRACK_POINTS[i].y - wy;
        const d2 = dx * dx + dy * dy;
        if (d2 < bestD2) {
          bestD2 = d2;
          bestIdx = i;
        }
      }
      return getTCElevation(bestIdx / TRACK_POINTS.length);
    };

    const currTrailElevs = [];
    let lastTrailFrame = -1;
    let lastTrailLen = 0;
    let lastBestTrailRef = null;

    const writeTrailBuffer = (pts, elevs, target) => {
      if (!pts || pts.length < 2) {
        target.geo.setDrawRange(0, 0);
        return;
      }
      const count = Math.min(pts.length, MAX_TRAIL_VERTS);
      const start = pts.length - count;
      for (let i = 0; i < count; i++) {
        const p = pts[start + i];
        const ey = elevs[start + i] ?? findPointElevation(p.x, p.y);
        target.arr[i * 3] = (p.x - TC_CENTER_X) * TC_SCALE;
        target.arr[i * 3 + 1] = ey + 0.09;
        target.arr[i * 3 + 2] = (p.y - TC_CENTER_Y) * TC_SCALE;
      }
      target.geo.attributes.position.needsUpdate = true;
      target.geo.setDrawRange(0, count);
    };

    const renderLoop = (now) => {
      const dt = Math.min((now - lastTime) / 1000, 0.05);
      lastTime = now;

      const state = simState.current;
      const z = Math.max(0.25, zoom.current || 1.0);
      const follow = Boolean(followCar.current);

      // Update 3D car position & orientation from exact simulation state
      const heading = Math.atan2(state.trackTangent.y, state.trackTangent.x);
      const [cx, cy, cz] = toTC3D(state.carX || 0, state.carY || 0, state.progress || 0);
      f1Car.root.position.set(cx, cy, cz);

      const dsSlope = 0.004 * TRACK_LENGTH_PX * TC_SCALE;
      const pitch = -Math.atan2(
        getTCElevation(state.progress + 0.002) - getTCElevation(state.progress - 0.002),
        dsSlope
      );
      f1Car.root.rotation.y = Math.PI / 2 - heading;
      f1Car.root.rotation.x = pitch;

      // Front wheel steering & tire spin
      const fwRot = -state.steerAngle * 0.4;
      f1Car.frontWheelPivots.forEach((p) => { p.rotation.y = fwRot; });
      const wheelSpin = (state.speed * TC_SCALE * dt) / (0.35 * 0.66);
      f1Car.wheelMeshes.forEach((w) => { w.rotation.x += wheelSpin; });

      // Brake light glow from actual brake output[3]
      const brOut = state.outputs ? state.outputs[3] : 0;
      brakeGlow.material.opacity = brOut > 0.1 ? Math.min(1, brOut * 1.8) : 0;

      // Keep parallel trail elevation buffer synchronized in O(1) per frame
      if (
        state.trail.length < lastTrailLen ||
        state.trail.length === 0 ||
        (state.frame - lastTrailFrame > 1 && state.trail.length >= TRAIL_LENGTH)
      ) {
        currTrailElevs.length = 0;
        for (let i = 0; i < state.trail.length; i++) {
          currTrailElevs.push(findPointElevation(state.trail[i].x, state.trail[i].y));
        }
      } else if (state.frame !== lastTrailFrame && state.trail.length > 0) {
        while (currTrailElevs.length < state.trail.length - 1) {
          const idx = currTrailElevs.length;
          currTrailElevs.push(findPointElevation(state.trail[idx].x, state.trail[idx].y));
        }
        currTrailElevs.push(cy);
        while (currTrailElevs.length > state.trail.length) currTrailElevs.shift();
      }
      lastTrailFrame = state.frame;
      lastTrailLen = state.trail.length;

      writeTrailBuffer(state.trail, currTrailElevs, currTrailLine);

      if (state.bestTrail !== lastBestTrailRef) {
        lastBestTrailRef = state.bestTrail;
        const bestElevs = (state.bestTrail || []).map((pt) => findPointElevation(pt.x, pt.y));
        writeTrailBuffer(state.bestTrail, bestElevs, bestTrailLine);
      }

      // Update left/right boundary rays matching inputs[0] / inputs[1]
      const dL = (state.inputs ? state.inputs[0] : 6) * TC_SCALE;
      const dR = (state.inputs ? state.inputs[1] : 6) * TC_SCALE;
      const nx = state.trackNormal.x;
      const nz = state.trackNormal.y;
      const ry = cy + 0.35;
      rayArr[0] = cx; rayArr[1] = ry; rayArr[2] = cz;
      rayArr[3] = cx + nx * dL; rayArr[4] = ry; rayArr[5] = cz + nz * dL;
      rayArr[6] = cx; rayArr[7] = ry; rayArr[8] = cz;
      rayArr[9] = cx - nx * dR; rayArr[10] = ry; rayArr[11] = cz - nz * dR;
      rayGeo.attributes.position.needsUpdate = true;

      // Camera positioning (Default: Elevated 3/4 Isometric 3D Engineering View)
      const alpha = 1 - Math.exp(-8 * Math.max(dt, 0.001));
      if (follow) {
        const dirX = Math.cos(heading);
        const dirZ = Math.sin(heading);
        const distScale = 1 / Math.max(0.5, z);
        desiredPos.set(
          cx - dirX * 14 * distScale + nx * 5 * distScale,
          cy + 9.5 * distScale,
          cz - dirZ * 14 * distScale + nz * 5 * distScale
        );
        desiredLook.set(cx + dirX * 4, cy + 0.3, cz + dirZ * 4);
      } else {
        const aspect = camera.aspect || 1.5;
        const tanHalf = Math.tan(THREE.MathUtils.degToRad(camera.fov * 0.5));
        const baseFit = Math.max(68 / tanHalf, 96 / (tanHalf * aspect)) * 1.12;
        const dist = baseFit / z;
        if (camAngleRef.current === 'HIGH') {
          desiredPos.set(0, dist * 0.96, dist * 0.24);
        } else {
          desiredPos.set(-dist * 0.22, dist * 0.66, dist * 0.68);
        }
        desiredLook.set(0, 0, 2);
      }

      camPos.lerp(desiredPos, alpha);
      camLook.lerp(desiredLook, alpha);
      camera.position.copy(camPos);
      camera.lookAt(camLook);

      renderer.render(scene, camera);
      animId = requestAnimationFrame(renderLoop);
    };

    animId = requestAnimationFrame(renderLoop);
    return () => {
      if (animId) cancelAnimationFrame(animId);
      ro?.disconnect();
      window.removeEventListener('resize', syncResize);
      disposeObjectTree(scene);
      renderer.dispose();
    };
  }, [simState, zoom, followCar]);

  return (
    <div ref={hostRef} style={{ width: '100%', height: '100%' }}>
      <canvas ref={canvasRef} className="tc-canvas" />
    </div>
  );
}

// ============================================================
// F1 AUTONOMOUS DECISION NETWORK — Preserves exact 4->3->3->4 math
// ============================================================
function NeuralNetworkSVG({ inputs, outputs }) {
  var layers = [
    { name: 'INPUT', labels: ['Dist Left', 'Dist Right', 'Speed', 'Curvature'], count: 4 },
    { name: 'HIDDEN 1', labels: ['Feature 1', 'Feature 2', 'Feature 3'], count: 3 },
    { name: 'HIDDEN 2', labels: ['Decision 1', 'Decision 2', 'Decision 3'], count: 3 },
    { name: 'OUTPUT', labels: ['Steer L', 'Steer R', 'Throttle', 'Brake'], count: 4 },
  ];

  var W = 680;
  var H = 310;
  var padX = 122;
  var padY = 44;

  var nodes = [];
  var maxOut = outputs ? Math.max.apply(null, outputs.concat([0.01])) : 1;

  layers.forEach(function(layer, lIdx) {
    var x = padX + (lIdx / (layers.length - 1)) * (W - padX * 2);
    var count = layer.count;
    var spacing = (H - padY * 2) / Math.max(1, count - 1);
    var startY = count === 1 ? H / 2 : padY;

    for (var i = 0; i < count; i++) {
      var y = startY + i * spacing;
      var activation = 0;
      var value = 0;
      var dominant = false;

      if (lIdx === 0 && inputs) {
        value = inputs[i] || 0;
        if (i === 0) activation = Math.min(1, Math.max(0, value / TRACK_WIDTH));
        else if (i === 1) activation = Math.min(1, Math.max(0, value / TRACK_WIDTH));
        else if (i === 2) activation = Math.min(1, value / MAX_SPEED);
        else activation = Math.min(1, Math.abs(value) * 2);
      } else if (lIdx === layers.length - 1 && outputs) {
        value = outputs[i] || 0;
        activation = Math.min(1, Math.abs(value));
        if (value > 0.05 && Math.abs(value - maxOut) < 0.01) dominant = true;
      } else if (inputs && outputs) {
        var iAvg = (Math.abs(inputs[0]) + Math.abs(inputs[1])) / TRACK_WIDTH;
        var sAvg = inputs[2] / MAX_SPEED;
        var oAvg = (Math.abs(outputs[0]) + Math.abs(outputs[1]) + outputs[2] + outputs[3]) / 2;
        activation = Math.min(1, Math.max(0.05, (iAvg + sAvg + oAvg) / 3 + i * 0.08));
      }

      nodes.push({ x: x, y: y, layer: lIdx, idx: i, activation: activation, value: value, dominant: dominant, label: layer.labels[i] });
    }
  });

  var links = [];
  for (var l = 0; l < layers.length - 1; l++) {
    var src = nodes.filter(function(n) { return n.layer === l; });
    var dst = nodes.filter(function(n) { return n.layer === l + 1; });
    src.forEach(function(s) {
      dst.forEach(function(d) {
        var w = s.activation * d.activation;
        links.push({ x1: s.x, y1: s.y, x2: d.x, y2: d.y, weight: w, dstIdx: d.idx, dstLayer: d.layer });
      });
    });
  }

  function nodeColor(n) {
    if (n.layer === 3) {
      if (n.idx === 3) return n.activation > 0.1 ? '#e10600' : '#475569'; // Brake: racing red
      if (n.idx === 2) return n.dominant ? '#ffd100' : (n.activation > 0.1 ? '#00d97e' : '#475569'); // Throttle
      return n.dominant ? '#ffd100' : (n.activation > 0.08 ? '#00a8ff' : '#334155'); // Steer L/R
    }
    var intensity = Math.min(1, n.activation);
    return intensity > 0.35 ? '#00a8ff' : 'rgba(0, 168, 255, ' + (0.28 + intensity).toFixed(2) + ')';
  }

  function formatVal(node) {
    if (node.layer === 0) {
      if (node.idx === 2) return node.value.toFixed(1) + ' km/h';
      if (node.idx === 3) return node.value.toFixed(2) + ' rad';
      return node.value.toFixed(2) + ' m';
    }
    if (node.layer === 3) {
      return (Math.abs(node.value) * 100).toFixed(0) + '%';
    }
    return (node.activation * 100).toFixed(0) + '%';
  }

  return (
    <svg width="100%" height="100%" viewBox={'0 0 ' + W + ' ' + H} style={{ display: 'block' }}>
      <style>{'@keyframes tcFlow{from{stroke-dashoffset:20}to{stroke-dashoffset:0}}.tc-fl{animation:tcFlow .7s linear infinite}'}</style>

      {/* Layer background columns */}
      {layers.map(function(layer, i) {
        var x = padX + (i / (layers.length - 1)) * (W - padX * 2);
        return (
          <g key={'col' + i}>
            <rect x={x - 34} y={24} width={68} height={H - 36} rx={6} fill="rgba(5,10,22,0.5)" stroke="rgba(0,168,255,0.1)" />
            <text x={x} y={16} fill="#00a8ff" fontSize="9.5" textAnchor="middle" fontFamily="monospace" letterSpacing="1.4" fontWeight="700">
              {layer.name}
            </text>
          </g>
        );
      })}

      {/* Passive synaptic scaffold */}
      {links.map(function(lk, i) {
        return React.createElement('line', {
          key: 'b' + i, x1: lk.x1, y1: lk.y1, x2: lk.x2, y2: lk.y2,
          stroke: 'rgba(148,163,184,0.12)', strokeWidth: 1
        });
      })}

      {/* Active signal propagation */}
      {links.filter(function(lk) { return lk.weight > 0.1; }).map(function(lk, i) {
        var strokeCol = lk.dstLayer === 3 && lk.dstIdx === 3
          ? 'rgba(225,6,0,0.65)'
          : lk.dstLayer === 3 && lk.weight > 0.45
            ? 'rgba(255,209,0,0.75)'
            : 'rgba(0,168,255,0.65)';
        return React.createElement('line', {
          key: 'f' + i, x1: lk.x1, y1: lk.y1, x2: lk.x2, y2: lk.y2,
          stroke: strokeCol, strokeWidth: Math.min(2.6, 0.9 + lk.weight * 2.2),
          strokeDasharray: '4 6', className: 'tc-fl',
          opacity: Math.min(0.95, 0.25 + lk.weight * 1.1)
        });
      })}

      {/* Nodes */}
      {nodes.map(function(n, i) {
        var r = 6 + n.activation * 4.5;
        var fill = nodeColor(n);
        var elements = [];

        elements.push(React.createElement('circle', {
          key: 'ring' + i, cx: n.x, cy: n.y, r: r + 3.5,
          fill: 'none', stroke: fill, strokeWidth: n.dominant ? 1.5 : 0.7,
          opacity: n.dominant ? 0.85 : 0.3
        }));

        elements.push(React.createElement('circle', {
          key: 'c' + i, cx: n.x, cy: n.y, r: r,
          fill: fill, stroke: '#060b18', strokeWidth: 1.5
        }));

        if (n.layer === 0) {
          elements.push(React.createElement('text', {
            key: 'tl' + i, x: n.x - 16, y: n.y - 2,
            fill: '#e2e8f0', fontSize: '9.5', textAnchor: 'end', fontFamily: 'monospace', fontWeight: '700'
          }, n.label));
          elements.push(React.createElement('text', {
            key: 'tv' + i, x: n.x - 16, y: n.y + 10,
            fill: '#38bdf8', fontSize: '8.5', textAnchor: 'end', fontFamily: 'monospace'
          }, formatVal(n)));
        } else if (n.layer === 3) {
          elements.push(React.createElement('text', {
            key: 'tl' + i, x: n.x + 16, y: n.y - 2,
            fill: n.dominant ? '#ffd100' : (n.idx === 3 && n.activation > 0.1 ? '#ff4d4f' : '#cbd5e1'),
            fontSize: '9.5', textAnchor: 'start', fontFamily: 'monospace',
            fontWeight: n.dominant ? '800' : '600'
          }, n.label));
          elements.push(React.createElement('text', {
            key: 'tv' + i, x: n.x + 16, y: n.y + 10,
            fill: n.dominant ? '#ffd100' : '#38bdf8',
            fontSize: '8.5', textAnchor: 'start', fontFamily: 'monospace', fontWeight: '700'
          }, formatVal(n)));
        } else {
          elements.push(React.createElement('text', {
            key: 'tl' + i, x: n.x, y: n.y + r + 13,
            fill: '#94a3b8', fontSize: '7.5', textAnchor: 'middle', fontFamily: 'monospace'
          }, n.label));
          elements.push(React.createElement('text', {
            key: 'tv' + i, x: n.x, y: n.y - r - 6,
            fill: '#38bdf8', fontSize: '7.5', textAnchor: 'middle', fontFamily: 'monospace'
          }, formatVal(n)));
        }

        return React.createElement('g', { key: 'g' + i }, elements);
      })}
    </svg>
  );
}

// ============================================================
// LIVE TELEMETRY SPARKLINE — Plots real simulation Speed & Reward
// ============================================================
function TelemetrySparkline({ history }) {
  const canvasRef = useRef(null);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const rect = canvas.getBoundingClientRect();
    if (rect.width === 0 || rect.height === 0) return;
    const dpr = window.devicePixelRatio || 1;
    canvas.width = Math.round(rect.width * dpr);
    canvas.height = Math.round(rect.height * dpr);
    const ctx = canvas.getContext('2d');
    ctx.save();
    ctx.scale(dpr, dpr);
    const w = rect.width;
    const h = rect.height;
    ctx.clearRect(0, 0, w, h);

    if (!history || history.length < 2) {
      ctx.restore();
      return;
    }

    const drawSeries = (vals, minV, maxV, color) => {
      const span = Math.max(1, maxV - minV);
      ctx.beginPath();
      vals.forEach((v, i) => {
        const x = (i / (vals.length - 1)) * w;
        const y = h - 4 - ((v - minV) / span) * (h - 10);
        if (i === 0) ctx.moveTo(x, y);
        else ctx.lineTo(x, y);
      });
      ctx.strokeStyle = color;
      ctx.lineWidth = 1.6;
      ctx.stroke();
    };

    const speeds = history.map((d) => d.speed);
    const rewards = history.map((d) => d.reward);
    const minR = Math.min(...rewards);
    const maxR = Math.max(...rewards);

    drawSeries(speeds, 0, MAX_SPEED, '#00a8ff');
    drawSeries(rewards, minR, maxR, '#ffd100');
    ctx.restore();
  }, [history]);

  return <canvas ref={canvasRef} style={{ width: '100%', height: '56px', display: 'block' }} />;
}

// ============================================================
// MAIN COMPONENT
// ============================================================
export default function TrainingCenter() {
  var epochRef = useRef(1000);
  var zoomRef = useRef(1.0);
  var followRef = useRef(false);

  var initialState = {
    epoch: 1000, progress: 0.08, speed: 20, cte: 0, steerAngle: 0,
    reward: 0, collisions: 0, lapCount: 0, curvature: 0,
    collided: false, frame: 0, lastCollisionFrame: -100,
    inputs: [6, 6, 20, 0], outputs: [0, 0, 0.5, 0],
    carX: 500, carY: 520,
    trackTangent: { x: 1, y: 0 }, trackNormal: { x: 0, y: -1 },
    lastMetricUpdate: 0,
    trail: [],
    bestTrail: [],
    bestReward: -Infinity,
    lapReward: 0,
    lapTrail: [],
  };

  var simState = useRef(initialState);
  var telemetryHistoryRef = useRef([]);

  const [epoch, setEpoch] = useState(1000);
  const [zoomDisplay, setZoomDisplay] = useState(100);
  const [followDisplay, setFollowDisplay] = useState(false);
  const [camAngle, setCamAngle] = useState('ISO');

  const [metrics, setMetrics] = useState({
    speed: 20, cte: 0, progress: 0.08, reward: 0, collisions: 0,
    steerAngle: 0, curvature: 0, lapCount: 0, frame: 0,
    inputs: [6, 6, 20, 0], outputs: [0, 0, 0.5, 0],
    history: [],
  });

  // Simulation loop — PRESERVED UNCHANGED
  useEffect(function() {
    var running = true;
    var lastTime = performance.now();

    function loop(now) {
      if (!running) return;
      if (now - lastTime >= 16) {
        lastTime = now;
        var s = simState.current;

        s = simulationStep(s);

        if (s.lapCount > (simState.current.lapCount || 0)) {
          if (s.reward > s.bestReward) {
            s.bestReward = s.reward;
            s.bestTrail = s.trail.slice();
          }
        }

        simState.current = s;

        if (now - s.lastMetricUpdate > 66) {
          s.lastMetricUpdate = now;
          const hist = telemetryHistoryRef.current;
          hist.push({ speed: s.speed, reward: s.reward });
          if (hist.length > 90) hist.shift();

          setMetrics({
            speed: s.speed, cte: s.cte, progress: s.progress,
            reward: s.reward, collisions: s.collisions,
            steerAngle: s.steerAngle, curvature: s.curvature,
            lapCount: s.lapCount, frame: s.frame,
            inputs: s.inputs.slice(), outputs: s.outputs.slice(),
            history: hist.slice(),
          });
        }
      }
      requestAnimationFrame(loop);
    }
    requestAnimationFrame(loop);
    return function() { running = false; };
  }, []);

  // Epoch sync — PRESERVED UNCHANGED
  useEffect(function() {
    epochRef.current = epoch;
    simState.current.epoch = epoch;
    simState.current.collisions = 0;
    simState.current.reward = 0;
    simState.current.lapCount = 0;
    simState.current.frame = 0;
    simState.current.lastCollisionFrame = -100;
    simState.current.trail = [];
    telemetryHistoryRef.current = [];
  }, [epoch]);

  // Zoom mouse wheel handler — PRESERVED UNCHANGED
  var canvasContainerRef = useRef(null);
  useEffect(function() {
    var el = canvasContainerRef.current;
    if (!el) return;
    function onWheel(e) {
      e.preventDefault();
      var delta = e.deltaY > 0 ? -0.15 : 0.15;
      var nz = Math.max(0.25, Math.min(3.0, zoomRef.current + delta));
      zoomRef.current = nz;
      setZoomDisplay(Math.round(nz * 100));
    }
    el.addEventListener('wheel', onWheel, { passive: false });
    return function() { el.removeEventListener('wheel', onWheel); };
  }, []);

  function handleZoom(level) {
    zoomRef.current = level;
    setZoomDisplay(Math.round(level * 100));
  }

  function toggleFollow() {
    followRef.current = !followRef.current;
    setFollowDisplay(followRef.current);
  }

  var epochOptions = [
    { value: 1000, label: 'EPOCH 1000', desc: 'Optimal — racing line, minimal collisions, max reward' },
    { value: 500, label: 'EPOCH 500', desc: 'Converging — smoother lines, corner braking' },
    { value: 200, label: 'EPOCH 200', desc: 'Early learning — basic lane following, oscillation' },
    { value: 0, label: 'EPOCH 0', desc: 'Untrained — random exploration, frequent crashes' },
  ];

  var zoomPresets = [
    { level: 0.25, label: '25%' },
    { level: 0.5, label: '50%' },
    { level: 1.0, label: '100%' },
    { level: 2.0, label: '200%' },
    { level: 3.0, label: '300%' },
  ];

  const sectorNum = metrics.progress < 0.413 && metrics.progress >= 0.08
    ? 'S1'
    : metrics.progress < 0.746 && metrics.progress >= 0.413
      ? 'S2'
      : 'S3';

  const outSL = metrics.outputs[0] || 0;
  const outSR = metrics.outputs[1] || 0;
  const outTh = metrics.outputs[2] || 0;
  const outBr = metrics.outputs[3] || 0;
  const activeAction =
    outBr > 0.25
      ? 'BRAKING'
      : outSL > 0.15
        ? 'STEER LEFT'
        : outSR > 0.15
          ? 'STEER RIGHT'
          : 'FULL THROTTLE';

  const speedPct = Math.min(100, Math.max(0, (metrics.speed / MAX_SPEED) * 100));
  const steerBarPct = Math.min(50, Math.abs(metrics.steerAngle) * 50);

  return (
    <div className="tc-workstation">
      {/* TOP ENGINEERING STATUS BAR */}
      <div className="tc-panel tc-topbar">
        <div className="tc-brand">
          <div className="tc-kicker">NEURALDRIVE F1 · AUTONOMOUS TELEMETRY WORKSTATION</div>
          <div className="tc-title">RACE ENGINEERING &amp; TRAINING CENTER</div>
        </div>
        <div className="tc-status-pills">
          <span className="tc-pill tc-pill--green">
            <span style={{ width: 6, height: 6, borderRadius: '50%', background: '#00d97e', display: 'inline-block' }} />
            SIM LIVE · FRAME #{metrics.frame}
          </span>
          <span className="tc-pill tc-pill--yellow">CHECKPOINT: EPOCH {epoch}</span>
          <span className="tc-pill tc-pill--blue">
            LAP {metrics.lapCount + 1} · {sectorNum} ({(metrics.progress * 100).toFixed(1)}%)
          </span>
          <span className="tc-pill" style={{ borderColor: activeAction === 'BRAKING' ? 'rgba(225,6,0,0.5)' : 'rgba(0,168,255,0.3)', color: activeAction === 'BRAKING' ? '#ff4d4f' : '#e2e8f0' }}>
            DECISION: {activeAction}
          </span>
        </div>
      </div>

      {/* MAIN ROW: 3D CIRCUIT ANALYSIS + DECISION NETWORK */}
      <div className="tc-main-grid">
        {/* 3D CIRCUIT ANALYSIS */}
        <div className="tc-panel" style={{ display: 'flex', flexDirection: 'column' }}>
          <div className="tc-panel-head">
            <div className="tc-panel-title">
              <span className="tc-accent-dot" />
              3D Circuit Engineering Analysis
            </div>
            <div style={{ fontFamily: 'var(--font-mono)', fontSize: '0.66rem', color: '#94a3b8' }}>
              TRACK WIDTH {TRACK_WIDTH}m · ZOOM {zoomDisplay}% · {followDisplay ? 'FOLLOWING CAR' : camAngle === 'ISO' ? '3D ISOMETRIC' : 'HIGH ANGLE'}
            </div>
          </div>

          <div className="tc-circuit-stage" ref={canvasContainerRef}>
            <TrackCanvas simState={simState} zoom={zoomRef} followCar={followRef} camAngle={camAngle} />

            {/* Camera Angle Presets */}
            <div className="tc-cam-toolbar">
              <button
                className={`tc-ctrl-btn ${!followDisplay && camAngle === 'ISO' ? 'active' : ''}`}
                onClick={() => {
                  if (followRef.current) toggleFollow();
                  setCamAngle('ISO');
                }}
              >
                3D ISO
              </button>
              <button
                className={`tc-ctrl-btn ${!followDisplay && camAngle === 'HIGH' ? 'active' : ''}`}
                onClick={() => {
                  if (followRef.current) toggleFollow();
                  setCamAngle('HIGH');
                }}
              >
                HIGH VIEW
              </button>
            </div>

            {/* Preserved Zoom & Follow Controls */}
            <div className="tc-zoom-toolbar">
              {zoomPresets.map(function(zp) {
                var active = zoomDisplay === Math.round(zp.level * 100);
                return (
                  <button
                    key={zp.label}
                    className={`tc-ctrl-btn ${active ? 'active' : ''}`}
                    onClick={function() { handleZoom(zp.level); }}
                  >
                    {zp.label}
                  </button>
                );
              })}
              <button
                className={`tc-ctrl-btn ${followDisplay ? 'follow-active' : ''}`}
                style={{ marginTop: 4 }}
                onClick={toggleFollow}
              >
                FOLLOW
              </button>
            </div>

            {/* Engineering Legend */}
            <div className="tc-circuit-footer">
              <div className="tc-legend">
                <span><span style={{ color: '#00a8ff' }}>—</span> Reference Line</span>
                <span><span style={{ color: '#e10600' }}>—</span> Current Trajectory</span>
                <span><span style={{ color: '#ffd100' }}>—</span> Best Lap / Corners</span>
              </div>
              <div className="tc-legend">
                <span>S1 · S2 · S3 SECTORS</span>
              </div>
            </div>
          </div>
        </div>

        {/* DECISION NETWORK */}
        <div className="tc-panel" style={{ display: 'flex', flexDirection: 'column' }}>
          <div className="tc-panel-head">
            <div className="tc-panel-title">
              <span className="tc-accent-dot" style={{ background: '#00a8ff' }} />
              Autonomous Decision Network (4→3→3→4)
            </div>
            <span style={{ fontFamily: 'var(--font-mono)', fontSize: '0.64rem', color: '#38bdf8' }}>
              LIVE INFERENCE
            </span>
          </div>

          <div className="tc-nn-body">
            <div style={{ flex: 1, minHeight: 280 }}>
              <NeuralNetworkSVG inputs={metrics.inputs} outputs={metrics.outputs} />
            </div>

            <div className="tc-nn-summary">
              <div className="tc-nn-cell">
                <div className="tc-metric-lbl">Dist L / R</div>
                <div style={{ fontSize: '0.78rem', color: '#38bdf8', fontWeight: 700 }}>
                  {metrics.inputs[0].toFixed(1)} / {metrics.inputs[1].toFixed(1)}m
                </div>
              </div>
              <div className="tc-nn-cell">
                <div className="tc-metric-lbl">Curvature</div>
                <div style={{ fontSize: '0.78rem', color: '#ffd100', fontWeight: 700 }}>
                  {metrics.curvature.toFixed(2)} rad
                </div>
              </div>
              <div className="tc-nn-cell">
                <div className="tc-metric-lbl">Throttle / Brake</div>
                <div style={{ fontSize: '0.78rem', color: '#e2e8f0', fontWeight: 700 }}>
                  {(outTh * 100).toFixed(0)}% / {(outBr * 100).toFixed(0)}%
                </div>
              </div>
              <div className="tc-nn-cell">
                <div className="tc-metric-lbl">Steer L / R</div>
                <div style={{ fontSize: '0.78rem', color: '#00a8ff', fontWeight: 700 }}>
                  {(outSL * 100).toFixed(0)}% / {(outSR * 100).toFixed(0)}%
                </div>
              </div>
            </div>
          </div>
        </div>
      </div>

      {/* LOWER ROW: F1 ENGINEERING TELEMETRY + MODEL CHECKPOINT */}
      <div className="tc-lower-grid">
        {/* Engineering Telemetry */}
        <div className="tc-panel">
          <div className="tc-panel-head">
            <div className="tc-panel-title">
              <span className="tc-accent-dot" style={{ background: '#ffd100' }} />
              Vehicle Telemetry &amp; Performance Trace
            </div>
            <span style={{ fontFamily: 'var(--font-mono)', fontSize: '0.64rem', color: '#94a3b8' }}>
              LIVE SENSOR &amp; ACTUATOR CHANNELS
            </span>
          </div>

          <div className="tc-telemetry-body">
            <div className="tc-telemetry-top">
              {/* Speed Gauge */}
              <div className="tc-speed-gauge">
                <svg width="160" height="84" viewBox="0 0 160 84">
                  <path d="M 18 74 A 62 62 0 0 1 142 74" fill="none" stroke="rgba(255,255,255,0.1)" strokeWidth="8" strokeLinecap="round" />
                  <path
                    d="M 18 74 A 62 62 0 0 1 142 74"
                    fill="none"
                    stroke={metrics.speed > 150 ? '#ffd100' : '#00a8ff'}
                    strokeWidth="8"
                    strokeLinecap="round"
                    strokeDasharray="195"
                    strokeDashoffset={195 - (195 * speedPct) / 100}
                  />
                  <text x="80" y="58" textAnchor="middle" fill="#f8fafc" fontFamily="Orbitron, monospace" fontSize="22" fontWeight="800">
                    {metrics.speed.toFixed(0)}
                  </text>
                  <text x="80" y="74" textAnchor="middle" fill="#94a3b8" fontFamily="monospace" fontSize="9">
                    KM/H · MAX {MAX_SPEED}
                  </text>
                </svg>
              </div>

              {/* Throttle, Brake, Steering, Sensor Bars */}
              <div className="tc-bars-panel">
                <div className="tc-bar-row">
                  <span style={{ color: '#00d97e' }}>THROTTLE</span>
                  <div className="tc-bar-track">
                    <div className="tc-bar-fill" style={{ width: `${(outTh * 100).toFixed(1)}%`, background: '#00d97e' }} />
                  </div>
                  <span style={{ textAlign: 'right', color: '#f8fafc' }}>{(outTh * 100).toFixed(0)}%</span>
                </div>
                <div className="tc-bar-row">
                  <span style={{ color: '#e10600' }}>BRAKE</span>
                  <div className="tc-bar-track">
                    <div className="tc-bar-fill" style={{ width: `${(outBr * 100).toFixed(1)}%`, background: '#e10600' }} />
                  </div>
                  <span style={{ textAlign: 'right', color: '#f8fafc' }}>{(outBr * 100).toFixed(0)}%</span>
                </div>
                <div className="tc-bar-row">
                  <span style={{ color: '#00a8ff' }}>STEER ANGLE</span>
                  <div className="tc-bar-track">
                    <div className="tc-steer-center" />
                    <div
                      className="tc-steer-fill"
                      style={{
                        left: metrics.steerAngle >= 0 ? '50%' : `${50 - steerBarPct}%`,
                        width: `${steerBarPct}%`,
                        background: '#ffd100',
                      }}
                    />
                  </div>
                  <span style={{ textAlign: 'right', color: '#ffd100' }}>{metrics.steerAngle.toFixed(3)}</span>
                </div>
                <div className="tc-bar-row">
                  <span style={{ color: '#94a3b8' }}>TRACK LAT (CTE)</span>
                  <div className="tc-bar-track">
                    <div className="tc-steer-center" />
                    <div
                      className="tc-steer-fill"
                      style={{
                        left: metrics.cte >= 0 ? '50%' : `${50 - Math.min(50, (Math.abs(metrics.cte) / (TRACK_WIDTH / 2)) * 50)}%`,
                        width: `${Math.min(50, (Math.abs(metrics.cte) / (TRACK_WIDTH / 2)) * 50)}%`,
                        background: Math.abs(metrics.cte) > 4.5 ? '#e10600' : '#00a8ff',
                      }}
                    />
                  </div>
                  <span style={{ textAlign: 'right', color: '#cbd5e1' }}>{metrics.cte.toFixed(2)}m</span>
                </div>
              </div>
            </div>

            {/* 6 Core Telemetry Tiles */}
            <div className="tc-metrics-strip">
              <div className="tc-metric-tile" style={{ borderLeftColor: '#00a8ff' }}>
                <div className="tc-metric-lbl">Speed</div>
                <div className="tc-metric-val">{metrics.speed.toFixed(1)} <span style={{ fontSize: '0.62rem', color: '#94a3b8' }}>km/h</span></div>
              </div>
              <div className="tc-metric-tile" style={{ borderLeftColor: '#ffd100' }}>
                <div className="tc-metric-lbl">Cross Track Err</div>
                <div className="tc-metric-val">{Math.abs(metrics.cte).toFixed(2)} <span style={{ fontSize: '0.62rem', color: '#94a3b8' }}>m</span></div>
              </div>
              <div className="tc-metric-tile" style={{ borderLeftColor: '#e10600' }}>
                <div className="tc-metric-lbl">Collisions</div>
                <div className="tc-metric-val">{metrics.collisions}</div>
              </div>
              <div className="tc-metric-tile" style={{ borderLeftColor: '#00d97e' }}>
                <div className="tc-metric-lbl">Reward</div>
                <div className="tc-metric-val">{metrics.reward.toFixed(0)}</div>
              </div>
              <div className="tc-metric-tile" style={{ borderLeftColor: '#00a8ff' }}>
                <div className="tc-metric-lbl">Lap Progress</div>
                <div className="tc-metric-val">{(metrics.progress * 100).toFixed(1)}%</div>
              </div>
              <div className="tc-metric-tile" style={{ borderLeftColor: '#ffd100' }}>
                <div className="tc-metric-lbl">Laps</div>
                <div className="tc-metric-val">{metrics.lapCount}</div>
              </div>
            </div>

            {/* Real-time Speed (Blue) & Reward (Yellow) Progression Sparkline */}
            <div className="tc-sparkline-box">
              <div style={{ display: 'flex', justifyContent: 'space-between', fontFamily: 'var(--font-mono)', fontSize: '0.62rem', color: '#94a3b8' }}>
                <span>LIVE SIMULATION TRACE (RECENT SAMPLES)</span>
                <span>
                  <span style={{ color: '#00a8ff' }}>— SPEED</span> &nbsp;
                  <span style={{ color: '#ffd100' }}>— REWARD</span>
                </span>
              </div>
              <TelemetrySparkline history={metrics.history} />
            </div>
          </div>
        </div>

        {/* Model Checkpoint Selector — PRESERVED INTERACTION */}
        <div className="tc-panel" style={{ display: 'flex', flexDirection: 'column' }}>
          <div className="tc-panel-head">
            <div className="tc-panel-title">
              <span className="tc-accent-dot" style={{ background: '#00a8ff' }} />
              Model Checkpoint
            </div>
            <span style={{ fontFamily: 'var(--font-mono)', fontSize: '0.62rem', color: '#ffd100' }}>
              EPOCH {epoch}
            </span>
          </div>

          <div className="tc-epoch-list">
            {epochOptions.map(function(opt) {
              var active = epoch === opt.value;
              return (
                <button
                  key={opt.value}
                  className={`tc-epoch-btn ${active ? 'active' : ''}`}
                  onClick={function() { setEpoch(opt.value); }}
                >
                  <span style={{
                    fontFamily: 'var(--font-display)', fontSize: '0.82rem', fontWeight: 700,
                    color: active ? '#00a8ff' : '#e2e8f0',
                  }}>
                    {opt.label}
                  </span>
                  <span style={{ fontFamily: 'var(--font-mono)', fontSize: '0.66rem', color: '#94a3b8', lineHeight: 1.35 }}>
                    {opt.desc}
                  </span>
                </button>
              );
            })}
          </div>
        </div>
      </div>
    </div>
  );
}
