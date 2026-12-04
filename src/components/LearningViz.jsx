import { useState, useEffect, useRef, useCallback } from 'react'
import * as THREE from 'three'
import { initSimulation, simulationStep, TRACK_POINTS, TRACK_WIDTH, MAX_SENSOR_RANGE, TRACK_LENGTH_PX, getTrackState } from '../utils/sensorPhysics'
import { buildF1CarMesh, disposeObjectTree } from './race/f1Builder'

const LV_SCALE = 0.28
const LAP_COMPLETION_DIST_PX = TRACK_LENGTH_PX * 0.98

function getAgentLapProgress(car) {
  if (!car) return 0
  if (car.completed || car.status === 'COMPLETED') return 1
  const dist = car.distanceTravelled || 0
  return Math.max(0, Math.min(0.994, dist / LAP_COMPLETION_DIST_PX))
}
const LV_BOUNDS = (() => {
  let minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity
  for (let i = 0; i < TRACK_POINTS.length; i++) {
    const p = TRACK_POINTS[i]
    if (p.x < minX) minX = p.x
    if (p.x > maxX) maxX = p.x
    if (p.y < minY) minY = p.y
    if (p.y > maxY) maxY = p.y
  }
  const midX = (minX + maxX) * 0.5
  const midY = (minY + maxY) * 0.5
  const halfW = ((maxX - minX) * 0.5 + TRACK_WIDTH * 1.9) * LV_SCALE
  const halfD = ((maxY - minY) * 0.5 + TRACK_WIDTH * 1.9) * LV_SCALE
  return { midX, midY, halfW, halfD }
})()

function getLVElevation(progress) {
  const p = ((progress % 1) + 1) % 1
  return Math.sin(p * Math.PI * 4) * 1.65 + Math.cos(p * Math.PI * 6) * 0.8
}

function toLV3D(x, y, progress, yOff = 0) {
  return [
    (x - LV_BOUNDS.midX) * LV_SCALE,
    getLVElevation(progress) + yOff,
    (y - LV_BOUNDS.midY) * LV_SCALE,
  ]
}

function createLVKerbTexture() {
  const c = document.createElement('canvas')
  c.width = 32
  c.height = 64
  const ctx = c.getContext('2d')
  ctx.fillStyle = '#e10600'
  ctx.fillRect(0, 0, 32, 32)
  ctx.fillStyle = '#f1f5f9'
  ctx.fillRect(0, 32, 32, 32)
  const tex = new THREE.CanvasTexture(c)
  tex.wrapS = THREE.RepeatWrapping
  tex.wrapT = THREE.RepeatWrapping
  tex.colorSpace = THREE.SRGBColorSpace
  return tex
}

function createLVAsphaltTexture() {
  const c = document.createElement('canvas')
  c.width = 128
  c.height = 128
  const ctx = c.getContext('2d')
  ctx.fillStyle = '#1e2434'
  ctx.fillRect(0, 0, 128, 128)
  for (let i = 0; i < 800; i++) {
    const x = (i * 53) % 128
    const y = (i * 97) % 128
    const v = 24 + ((i * 19) % 20)
    ctx.fillStyle = `rgb(${v},${v + 3},${v + 8})`
    ctx.fillRect(x, y, 2, 2)
  }
  ctx.fillStyle = 'rgba(255,255,255,0.55)'
  ctx.fillRect(3, 0, 3, 128)
  ctx.fillRect(122, 0, 3, 128)
  ctx.fillStyle = 'rgba(255,255,255,0.28)'
  ctx.fillRect(63, 12, 2, 44)
  ctx.fillRect(63, 72, 2, 44)
  const tex = new THREE.CanvasTexture(c)
  tex.wrapS = THREE.RepeatWrapping
  tex.wrapT = THREE.RepeatWrapping
  tex.colorSpace = THREE.SRGBColorSpace
  return tex
}

function smoothstepLV(edge0, edge1, x) {
  const t = Math.max(0, Math.min(1, (x - edge0) / (edge1 - edge0)))
  return t * t * (3 - 2 * t)
}

function createLVDarkGrassTex() {
  const c = document.createElement('canvas')
  c.width = 256
  c.height = 256
  const ctx = c.getContext('2d')

  // Calibrated deep olive-green & forest-green turf (clearly visible under sRGB->Linear PBR)
  ctx.fillStyle = '#253f27'
  ctx.fillRect(0, 0, 256, 256)

  const patches = [
    { x: 50, y: 60, r: 62, col: 'rgba(54, 88, 48, 0.48)' },
    { x: 186, y: 50, r: 58, col: 'rgba(24, 48, 30, 0.52)' },
    { x: 132, y: 175, r: 70, col: 'rgba(46, 78, 44, 0.42)' },
    { x: 218, y: 210, r: 50, col: 'rgba(28, 54, 34, 0.46)' },
    { x: 30, y: 214, r: 46, col: 'rgba(58, 92, 50, 0.40)' },
  ]
  patches.forEach((pt) => {
    const grad = ctx.createRadialGradient(pt.x, pt.y, 4, pt.x, pt.y, pt.r)
    grad.addColorStop(0, pt.col)
    grad.addColorStop(1, 'transparent')
    ctx.fillStyle = grad
    ctx.fillRect(0, 0, 256, 256)
  })

  // Subtle deterministic turf density micro-texture
  for (let i = 0; i < 4000; i++) {
    const x = (i * 79 + (i % 7) * 13) % 256
    const y = (i * 131 + (i % 5) * 17) % 256
    const shade = i % 4
    ctx.fillStyle =
      shade === 0
        ? 'rgba(66, 102, 56, 0.42)'
        : shade === 1
          ? 'rgba(22, 42, 26, 0.48)'
          : shade === 2
            ? 'rgba(52, 84, 46, 0.35)'
            : 'rgba(30, 56, 36, 0.38)'
    ctx.fillRect(x, y, 2, i % 3 === 0 ? 3 : 2)
  }

  const tex = new THREE.CanvasTexture(c)
  tex.wrapS = THREE.RepeatWrapping
  tex.wrapT = THREE.RepeatWrapping
  tex.colorSpace = THREE.SRGBColorSpace
  tex.anisotropy = 4
  return tex
}

function createLVCyanGlowTex() {
  const c = document.createElement('canvas')
  c.width = 128
  c.height = 128
  const ctx = c.getContext('2d')
  const grad = ctx.createRadialGradient(64, 64, 2, 64, 64, 62)
  grad.addColorStop(0, 'rgba(0, 212, 255, 0.72)')
  grad.addColorStop(0.35, 'rgba(0, 174, 255, 0.30)')
  grad.addColorStop(0.75, 'rgba(0, 130, 220, 0.08)')
  grad.addColorStop(1, 'rgba(0, 0, 0, 0)')
  ctx.fillStyle = grad
  ctx.fillRect(0, 0, 128, 128)
  const tex = new THREE.CanvasTexture(c)
  tex.colorSpace = THREE.SRGBColorSpace
  return tex
}

function buildLVRollingTerrain3D(samples, wallOff, grassTex) {
  const envGroup = new THREE.Group()
  const width = 440
  const depth = 360
  const segX = 112
  const segZ = 92
  const cols = segX + 1

  const geo = new THREE.PlaneGeometry(width, depth, segX, segZ)
  geo.rotateX(-Math.PI / 2)

  const posAttr = geo.attributes.position
  const uvAttr = geo.attributes.uv
  const count = posAttr.count
  const colors = new Float32Array(count * 3)
  const distGrid = new Float32Array(count)

  // Subsample track centerline for fast exact nearest-point heightfield blending
  const stride = Math.max(1, Math.floor(samples.length / 180))
  const trackRefs = []
  for (let i = 0; i < samples.length; i += stride) {
    trackRefs.push(samples[i])
  }

  for (let i = 0; i < count; i++) {
    const vx = posAttr.getX(i)
    const vz = posAttr.getZ(i)

    let minDistSq = Infinity
    let nearestY = 0
    for (let j = 0; j < trackRefs.length; j++) {
      const s = trackRefs[j]
      const dx = vx - s.cx
      const dz = vz - s.cz
      const d2 = dx * dx + dz * dz
      if (d2 < minDistSq) {
        minDistSq = d2
        nearestY = s.cy
      }
    }
    const dTrack = Math.sqrt(minDistSq)
    distGrid[i] = dTrack

    // Gentle multi-octave rolling hills outside circuit barriers
    const hillWave =
      Math.sin(vx * 0.022 + 0.5) * Math.cos(vz * 0.028 - 0.4) * 2.8 +
      Math.sin(vx * 0.048 - vz * 0.038 + 1.2) * 1.25 +
      Math.cos(vx * 0.015 + vz * 0.019 + 2.1) * 1.65

    const radialDist = Math.hypot(vx * 0.76, vz)
    const horizonLift = smoothstepLV(70, 160, radialDist) * 3.0
    const foregroundAtten = vz > 28 ? 0.45 : 1.0

    // Keep track corridor safely beneath road/kerbs/verges while rising outside barriers
    const outerBlend = smoothstepLV(wallOff + 1.6, wallOff + 18.0, dTrack)
    const rawHillY = hillWave * foregroundAtten + horizonLift * (vz > 35 ? 0.3 : 1.0)
    const y = (nearestY - 0.68) * (1 - outerBlend) + (rawHillY - 0.55) * outerBlend
    posAttr.setY(i, y)

    uvAttr.setXY(i, uvAttr.getX(i) * 26, uvAttr.getY(i) * 21)

    // Subtle elevation-based linear tint (1.0 near verge skirt so seam is seamless)
    const hNorm = Math.max(-1, Math.min(1, y / 4.8))
    const shade = 0.78 + smoothstepLV(-0.7, 0.9, hNorm) * 0.44
    const skirtFade = smoothstepLV(wallOff + 2.2, wallOff + 13.0, dTrack)
    colors[i * 3] = 1.0 + skirtFade * (shade * 0.96 - 1.0)
    colors[i * 3 + 1] = 1.0 + skirtFade * (shade * 1.06 - 1.0)
    colors[i * 3 + 2] = 1.0 + skirtFade * (shade * 0.88 - 1.0)
  }

  geo.setAttribute('color', new THREE.BufferAttribute(colors, 3))
  geo.computeVertexNormals()

  const terrainMat = new THREE.MeshStandardMaterial({
    map: grassTex,
    vertexColors: true,
    roughness: 0.94,
    metalness: 0.02,
  })
  const terrainMesh = new THREE.Mesh(geo, terrainMat)
  terrainMesh.receiveShadow = true
  envGroup.add(terrainMesh)

  // Marching-squares topographical iso-contours strictly outside barriers
  const contourLevels = [-2.8, -1.2, 0.4, 2.0, 3.6, 5.2]
  const contourPts = []
  const minContourDist = wallOff + 2.5

  const pushInterp = (iA, iB, level) => {
    const yA = posAttr.getY(iA)
    const yB = posAttr.getY(iB)
    const denom = yB - yA
    const t = Math.abs(denom) < 1e-5 ? 0.5 : Math.max(0, Math.min(1, (level - yA) / denom))
    contourPts.push(
      posAttr.getX(iA) + (posAttr.getX(iB) - posAttr.getX(iA)) * t,
      yA + denom * t + 0.06,
      posAttr.getZ(iA) + (posAttr.getZ(iB) - posAttr.getZ(iA)) * t
    )
  }

  for (let r = 0; r < segZ; r++) {
    for (let c = 0; c < segX; c++) {
      const i0 = r * cols + c
      const i1 = i0 + 1
      const i2 = i0 + cols + 1
      const i3 = i0 + cols
      if (
        distGrid[i0] < minContourDist ||
        distGrid[i1] < minContourDist ||
        distGrid[i2] < minContourDist ||
        distGrid[i3] < minContourDist
      ) {
        continue
      }
      const ys = [posAttr.getY(i0), posAttr.getY(i1), posAttr.getY(i2), posAttr.getY(i3)]
      const corners = [i0, i1, i2, i3]
      for (let lIdx = 0; lIdx < contourLevels.length; lIdx++) {
        const level = contourLevels[lIdx]
        const hits = []
        for (let e = 0; e < 4; e++) {
          const next = (e + 1) & 3
          if ((ys[e] < level && ys[next] >= level) || (ys[next] < level && ys[e] >= level)) {
            hits.push([corners[e], corners[next]])
          }
        }
        if (hits.length === 2) {
          pushInterp(hits[0][0], hits[0][1], level)
          pushInterp(hits[1][0], hits[1][1], level)
        } else if (hits.length === 4) {
          pushInterp(hits[0][0], hits[0][1], level)
          pushInterp(hits[1][0], hits[1][1], level)
          pushInterp(hits[2][0], hits[2][1], level)
          pushInterp(hits[3][0], hits[3][1], level)
        }
      }
    }
  }

  if (contourPts.length >= 6) {
    const contourGeo = new THREE.BufferGeometry()
    contourGeo.setAttribute('position', new THREE.Float32BufferAttribute(contourPts, 3))
    envGroup.add(new THREE.LineSegments(
      contourGeo,
      new THREE.LineBasicMaterial({ color: '#38bdf8', transparent: true, opacity: 0.22 })
    ))
  }

  // Faint surface-hugging engineering reference grid strictly outside barriers
  const gridPts = []
  const minGridDist = wallOff + 3.4
  for (let r = 0; r <= segZ; r += 6) {
    for (let c = 0; c < segX; c++) {
      const a = r * cols + c
      const b = a + 1
      if (distGrid[a] >= minGridDist && distGrid[b] >= minGridDist) {
        gridPts.push(
          posAttr.getX(a), posAttr.getY(a) + 0.045, posAttr.getZ(a),
          posAttr.getX(b), posAttr.getY(b) + 0.045, posAttr.getZ(b)
        )
      }
    }
  }
  for (let c = 0; c <= segX; c += 6) {
    for (let r = 0; r < segZ; r++) {
      const a = r * cols + c
      const b = a + cols
      if (distGrid[a] >= minGridDist && distGrid[b] >= minGridDist) {
        gridPts.push(
          posAttr.getX(a), posAttr.getY(a) + 0.045, posAttr.getZ(a),
          posAttr.getX(b), posAttr.getY(b) + 0.045, posAttr.getZ(b)
        )
      }
    }
  }
  if (gridPts.length >= 6) {
    const gridGeo = new THREE.BufferGeometry()
    gridGeo.setAttribute('position', new THREE.Float32BufferAttribute(gridPts, 3))
    envGroup.add(new THREE.LineSegments(
      gridGeo,
      new THREE.LineBasicMaterial({ color: '#38bdf8', transparent: true, opacity: 0.085 })
    ))
  }

  return envGroup
}

function buildLVRibbon(samples, offIn, offOut, yIn, yOut, uvScale = 0.25) {
  const pos = []
  const uvs = []
  const idx = []
  let dist = 0
  for (let i = 0; i < samples.length; i++) {
    const s = samples[i]
    if (i > 0) dist += Math.hypot(s.cx - samples[i - 1].cx, s.cz - samples[i - 1].cz)
    pos.push(s.cx + s.nx * offIn, s.cy + yIn, s.cz + s.nz * offIn)
    pos.push(s.cx + s.nx * offOut, s.cy + yOut, s.cz + s.nz * offOut)
    const v = dist * uvScale
    uvs.push(0, v, 1, v)
    if (i < samples.length - 1) {
      const b = i * 2
      idx.push(b, b + 1, b + 2, b + 1, b + 3, b + 2)
    }
  }
  const geo = new THREE.BufferGeometry()
  geo.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3))
  geo.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2))
  geo.setIndex(idx)
  geo.computeVertexNormals()
  return geo
}

function buildLVWall(samples, off, height, yBase) {
  const pos = []
  const idx = []
  for (let i = 0; i < samples.length; i++) {
    const s = samples[i]
    const x = s.cx + s.nx * off
    const z = s.cz + s.nz * off
    pos.push(x, s.cy + yBase, z, x, s.cy + yBase + height, z)
    if (i < samples.length - 1) {
      const b = i * 2
      idx.push(b, b + 1, b + 2, b + 1, b + 3, b + 2)
    }
  }
  const geo = new THREE.BufferGeometry()
  geo.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3))
  geo.setIndex(idx)
  geo.computeVertexNormals()
  return geo
}

function buildLVCircuit3D() {
  const group = new THREE.Group()
  const total = TRACK_POINTS.length
  const samples = []
  for (let i = 0; i <= total; i++) {
    const p = (i % total) / total
    const ts = getTrackState(p)
    const [cx, cy, cz] = toLV3D(ts.pos.x, ts.pos.y, p)
    samples.push({ cx, cy, cz, nx: ts.normal.x, nz: ts.normal.y, tx: ts.tangent.x, tz: ts.tangent.y })
  }

  const halfRoad = TRACK_WIDTH * LV_SCALE // 4.48
  const kerbOut = halfRoad + 0.65
  const wallOff = halfRoad + 1.55
  const grassOut = halfRoad + 8.5

  // Road Asphalt
  const roadMat = new THREE.MeshStandardMaterial({
    map: createLVAsphaltTexture(),
    roughness: 0.78,
    metalness: 0.14,
    side: THREE.DoubleSide,
  })
  const roadMesh = new THREE.Mesh(buildLVRibbon(samples, -halfRoad, halfRoad, 0.02, 0.02, 0.08), roadMat)
  roadMesh.receiveShadow = true
  group.add(roadMesh)

  // Red & White F1 Kerbs
  const kerbMat = new THREE.MeshStandardMaterial({
    map: createLVKerbTexture(),
    roughness: 0.55,
    metalness: 0.05,
    side: THREE.DoubleSide,
  })
  group.add(new THREE.Mesh(buildLVRibbon(samples, halfRoad, kerbOut, 0.05, 0.03, 0.48), kerbMat))
  group.add(new THREE.Mesh(buildLVRibbon(samples, -kerbOut, -halfRoad, 0.03, 0.05, 0.48), kerbMat))

  // Roadside Natural Grass + 3D Rolling Terrain & Topographical Details
  const grassTex = createLVDarkGrassTex()
  const grassMat = new THREE.MeshStandardMaterial({
    map: grassTex,
    roughness: 0.94,
    metalness: 0.02,
    side: THREE.DoubleSide,
  })
  const outerGrass = new THREE.Mesh(buildLVRibbon(samples, kerbOut, grassOut, 0.0, -0.45, 0.16), grassMat)
  outerGrass.receiveShadow = true
  const innerGrass = new THREE.Mesh(buildLVRibbon(samples, -grassOut, -kerbOut, -0.5, 0.0, 0.16), grassMat)
  innerGrass.receiveShadow = true
  group.add(outerGrass)
  group.add(innerGrass)

  group.add(buildLVRollingTerrain3D(samples, wallOff, grassTex))

  // Subtle Perimeter Elevation Contours strictly outside barriers
  const ringMat = new THREE.LineBasicMaterial({ color: '#2ea8cc', transparent: true, opacity: 0.28 })
  ;[
    { off: wallOff + 2.4, yOff: -0.16 },
    { off: wallOff + 5.8, yOff: -0.36 },
  ].forEach((rSpec) => {
    const rPts = samples.map((s) => new THREE.Vector3(s.cx + s.nx * rSpec.off, s.cy + rSpec.yOff, s.cz + s.nz * rSpec.off))
    group.add(new THREE.Line(new THREE.BufferGeometry().setFromPoints(rPts), ringMat))
  })

  // Discreet Trackside Engineering Bollards (outside barriers)
  const bollardStep = 30
  const bollardCount = Math.floor(samples.length / bollardStep)
  const bollardBaseGeo = new THREE.BoxGeometry(0.3, 0.56, 0.3)
  const bollardBaseMat = new THREE.MeshStandardMaterial({ color: '#141e30', metalness: 0.55, roughness: 0.45 })
  const bollardCapGeo = new THREE.BoxGeometry(0.32, 0.09, 0.32)
  const bollardCapMat = new THREE.MeshBasicMaterial({ color: '#00c8ff', transparent: true, opacity: 0.72 })
  const bollardInst = new THREE.InstancedMesh(bollardBaseGeo, bollardBaseMat, bollardCount)
  const capInst = new THREE.InstancedMesh(bollardCapGeo, bollardCapMat, bollardCount)
  const bDummy = new THREE.Object3D()
  let bIdx = 0
  for (let i = 0; i < samples.length && bIdx < bollardCount; i += bollardStep) {
    const s = samples[i]
    const off = wallOff + 1.55
    const yaw = Math.atan2(s.tx, s.tz)
    bDummy.position.set(s.cx + s.nx * off, s.cy + 0.16, s.cz + s.nz * off)
    bDummy.rotation.set(0, yaw, 0)
    bDummy.updateMatrix()
    bollardInst.setMatrixAt(bIdx, bDummy.matrix)

    bDummy.position.set(s.cx + s.nx * off, s.cy + 0.46, s.cz + s.nz * off)
    bDummy.updateMatrix()
    capInst.setMatrixAt(bIdx, bDummy.matrix)
    bIdx++
  }
  bollardInst.count = bIdx
  capInst.count = bIdx
  group.add(bollardInst)
  group.add(capInst)

  // Discreet Cyan Telemetry Beacons & Ground Glow Pads outside barriers
  const glowTex = createLVCyanGlowTex()
  const glowPadMat = new THREE.MeshBasicMaterial({
    map: glowTex,
    transparent: true,
    opacity: 0.4,
    blending: THREE.AdditiveBlending,
    depthWrite: false,
    side: THREE.DoubleSide,
  })
  const mastGeo = new THREE.CylinderGeometry(0.09, 0.14, 1.45, 8)
  const mastMat = new THREE.MeshStandardMaterial({ color: '#182438', metalness: 0.65, roughness: 0.35 })
  const tipGeo = new THREE.CylinderGeometry(0.15, 0.15, 0.24, 10)
  const tipMat = new THREE.MeshBasicMaterial({ color: '#00e5ff' })
  ;[0.08, 0.24, 0.41, 0.58, 0.75, 0.91].forEach((prog) => {
    const ts = getTrackState(prog)
    const bOff = wallOff + 2.35
    const [bx, by, bz] = toLV3D(ts.pos.x + ts.normal.x * (bOff / LV_SCALE), ts.pos.y + ts.normal.y * (bOff / LV_SCALE), prog, -0.15)

    const mast = new THREE.Mesh(mastGeo, mastMat)
    mast.position.set(bx, by + 0.7, bz)
    group.add(mast)

    const tip = new THREE.Mesh(tipGeo, tipMat)
    tip.position.set(bx, by + 1.48, bz)
    group.add(tip)

    const glowDisc = new THREE.Mesh(new THREE.PlaneGeometry(3.4, 3.4), glowPadMat)
    glowDisc.position.set(bx, by + 0.06, bz)
    glowDisc.rotation.x = -Math.PI / 2
    glowDisc.renderOrder = 2
    group.add(glowDisc)
  })

  // Minimal Cyan Sector Reference Indicators outside perimeter barrier
  const sectorPadMat = new THREE.MeshBasicMaterial({ color: '#00c8ff', transparent: true, opacity: 0.34, side: THREE.DoubleSide })
  ;[0.08, 0.33, 0.66].forEach((prog) => {
    const ts = getTrackState(prog)
    const padOff = wallOff + 1.4
    const [px, py, pz] = toLV3D(ts.pos.x + ts.normal.x * (padOff / LV_SCALE), ts.pos.y + ts.normal.y * (padOff / LV_SCALE), prog, -0.05)
    const pad = new THREE.Mesh(new THREE.PlaneGeometry(1.2, 0.6), sectorPadMat)
    pad.position.set(px, py, pz)
    pad.rotation.order = 'YXZ'
    pad.rotation.y = Math.atan2(ts.tangent.x, ts.tangent.y)
    pad.rotation.x = -Math.PI / 2
    group.add(pad)
  })

  // Trackside Steel Barriers + Electric Blue / Racing Red Top Accents
  const wallMat = new THREE.MeshStandardMaterial({ color: '#475569', roughness: 0.45, metalness: 0.62, side: THREE.DoubleSide })
  group.add(new THREE.Mesh(buildLVWall(samples, wallOff, 0.55, 0.06), wallMat))
  group.add(new THREE.Mesh(buildLVWall(samples, -wallOff, 0.55, 0.06), wallMat))
  group.add(new THREE.Mesh(buildLVWall(samples, wallOff, 0.09, 0.61), new THREE.MeshBasicMaterial({ color: '#00a8ff', side: THREE.DoubleSide })))
  group.add(new THREE.Mesh(buildLVWall(samples, -wallOff, 0.09, 0.61), new THREE.MeshBasicMaterial({ color: '#e10600', side: THREE.DoubleSide })))

  // Start/Finish Checkered Line & Gantry at progress = 0.08
  const sf = getTrackState(0.08)
  const [sx, sy, sz] = toLV3D(sf.pos.x, sf.pos.y, 0.08, 0.06)
  const sfYaw = Math.atan2(sf.tangent.x, sf.tangent.y)
  const startStrip = new THREE.Mesh(
    new THREE.PlaneGeometry(halfRoad * 2, 1.35),
    new THREE.MeshBasicMaterial({ color: '#ffffff', transparent: true, opacity: 0.82, side: THREE.DoubleSide })
  )
  startStrip.position.set(sx, sy, sz)
  startStrip.rotation.order = 'YXZ'
  startStrip.rotation.y = sfYaw
  startStrip.rotation.x = -Math.PI / 2
  group.add(startStrip)

  const gantry = new THREE.Group()
  gantry.position.set(sx, sy - 0.06, sz)
  gantry.rotation.y = sfYaw
  const gMat = new THREE.MeshStandardMaterial({ color: '#0f172a', metalness: 0.7, roughness: 0.35 })
  const postL = new THREE.Mesh(new THREE.BoxGeometry(0.36, 3.6, 0.45), gMat)
  postL.position.set(-halfRoad - 0.55, 1.8, 0)
  const postR = new THREE.Mesh(new THREE.BoxGeometry(0.36, 3.6, 0.45), gMat)
  postR.position.set(halfRoad + 0.55, 1.8, 0)
  const bridge = new THREE.Mesh(new THREE.BoxGeometry(halfRoad * 2 + 1.5, 0.55, 0.48), gMat)
  bridge.position.set(0, 3.45, 0)
  const accent = new THREE.Mesh(
    new THREE.BoxGeometry(halfRoad * 2 + 1.1, 0.12, 0.52),
    new THREE.MeshBasicMaterial({ color: '#ffd100' })
  )
  accent.position.set(0, 3.72, 0)
  gantry.add(postL, postR, bridge, accent)
  group.add(gantry)

  return group
}

function computeIsometricFitDistance(camera, dirVec) {
  const aspect = camera.aspect || 1.5
  const tanHalfY = Math.tan(THREE.MathUtils.degToRad(camera.fov * 0.5))
  const tanHalfX = tanHalfY * aspect

  const forward = dirVec.clone().negate().normalize()
  const worldUp = new THREE.Vector3(0, 1, 0)
  const right = new THREE.Vector3().crossVectors(forward, worldUp).normalize()
  const up = new THREE.Vector3().crossVectors(right, forward).normalize()

  const { halfW, halfD } = LV_BOUNDS
  const halfH = 3.2
  let maxProjX = 0
  let maxProjY = 0
  let maxDepth = 0

  for (let sx = -1; sx <= 1; sx += 2) {
    for (let sy = -1; sy <= 1; sy += 2) {
      for (let sz = -1; sz <= 1; sz += 2) {
        const cx = sx * halfW
        const cy = sy * halfH
        const cz = sz * halfD
        maxProjX = Math.max(maxProjX, Math.abs(cx * right.x + cy * right.y + cz * right.z))
        maxProjY = Math.max(maxProjY, Math.abs(cx * up.x + cy * up.y + cz * up.z))
        maxDepth = Math.max(maxDepth, -(cx * forward.x + cy * forward.y + cz * forward.z))
      }
    }
  }

  return Math.max(maxProjY / (0.86 * tanHalfY), maxProjX / (0.86 * tanHalfX)) + maxDepth * 0.45
}

const SENSOR_ANGLES = [0, -Math.PI / 4, Math.PI / 4, -Math.PI / 2, Math.PI / 2]

function SensorCanvas({ simState, selectedCarId, viewMode, zoom, pan }) {
  const hostRef = useRef(null)
  const canvasRef = useRef(null)

  const liveProps = useRef({ simState, selectedCarId, viewMode, zoom, pan })
  useEffect(() => {
    liveProps.current = { simState, selectedCarId, viewMode, zoom, pan }
  }, [simState, selectedCarId, viewMode, zoom, pan])

  useEffect(() => {
    const host = hostRef.current
    const canvas = canvasRef.current
    if (!host || !canvas) return

    const renderer = new THREE.WebGLRenderer({ canvas, antialias: true, powerPreference: 'high-performance' })
    renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2))
    renderer.shadowMap.enabled = true
    renderer.shadowMap.type = THREE.PCFSoftShadowMap

    const scene = new THREE.Scene()
    scene.background = new THREE.Color('#07111e')
    scene.fog = new THREE.Fog('#07111e', 240, 560)

    const camera = new THREE.PerspectiveCamera(40, 1.5, 0.5, 900)

    // Lighting
    scene.add(new THREE.HemisphereLight('#9ad1ff', '#1b2e1f', 1.08))
    const sun = new THREE.DirectionalLight('#fff7eb', 1.52)
    sun.position.set(70, 135, 60)
    sun.castShadow = true
    sun.shadow.mapSize.width = 1024
    sun.shadow.mapSize.height = 1024
    sun.shadow.camera.near = 10
    sun.shadow.camera.far = 300
    sun.shadow.camera.left = -125
    sun.shadow.camera.right = 125
    sun.shadow.camera.top = 95
    sun.shadow.camera.bottom = -95
    scene.add(sun)

    // 3D Circuit
    scene.add(buildLVCircuit3D())

    // 10 Individual 3D F1 Cars (Red Bull Racing-inspired NeuralDrive F1 liveries)
    const carEntries = []
    const liveryCycle = ['human', 'prime', 'v2', 'v1']
    const ringGeo = new THREE.RingGeometry(1.45, 1.72, 24)
    const dotGeo = new THREE.SphereGeometry(0.28, 8, 8)
    const ensureCarEntry = (idx) => {
      while (carEntries.length <= idx) {
        const i = carEntries.length
        const liveryKey = i === 0 ? 'human' : liveryCycle[i % liveryCycle.length]
        const carObj = buildF1CarMesh(liveryKey)
        carObj.root.scale.setScalar(0.75)

        const ringMat = new THREE.MeshBasicMaterial({
          color: '#00a8ff',
          transparent: true,
          opacity: 0.75,
          side: THREE.DoubleSide,
        })
        const ring = new THREE.Mesh(ringGeo, ringMat)
        ring.rotation.x = -Math.PI / 2
        ring.position.y = 0.08
        carObj.root.add(ring)

        scene.add(carObj.root)
        carEntries.push({ carObj, ringMat })
      }
      return carEntries[idx]
    }

    // Active Trail Line (for followed/best car)
    const MAX_TRAIL = 36
    const trailArr = new Float32Array(MAX_TRAIL * 3)
    const trailGeo = new THREE.BufferGeometry()
    trailGeo.setAttribute('position', new THREE.BufferAttribute(trailArr, 3))
    trailGeo.setDrawRange(0, 0)
    const trailMat = new THREE.LineBasicMaterial({ color: '#00d4ff', transparent: true, opacity: 0.85 })
    const trailLine = new THREE.Line(trailGeo, trailMat)
    trailLine.frustumCulled = false
    scene.add(trailLine)

    // 5 Vivid 3D Sensor Rays + Hit Spheres for inspected active car
    const rayObjs = SENSOR_ANGLES.map(() => {
      const arr = new Float32Array(6)
      const geo = new THREE.BufferGeometry()
      geo.setAttribute('position', new THREE.BufferAttribute(arr, 3))
      const mat = new THREE.LineBasicMaterial({ color: '#00ff88', transparent: true, opacity: 0.92 })
      const line = new THREE.Line(geo, mat)
      line.frustumCulled = false
      line.visible = false
      scene.add(line)

      const dotMat = new THREE.MeshBasicMaterial({ color: '#00ff88' })
      const dot = new THREE.Mesh(dotGeo, dotMat)
      dot.visible = false
      scene.add(dot)
      return { arr, geo, mat, line, dotMat, dot }
    })

    const isoDir = new THREE.Vector3(-0.3, 0.76, 0.57).normalize()
    const freeDir = new THREE.Vector3()
    const camPos = new THREE.Vector3()
    const camLook = new THREE.Vector3(0, 0, 0)
    const desiredPos = new THREE.Vector3()
    const desiredLook = new THREE.Vector3()
    let hasSnappedInitial = false

    const syncResize = () => {
      const rect = host.getBoundingClientRect()
      const w = Math.max(1, Math.round(rect.width))
      const h = Math.max(1, Math.round(rect.height))
      renderer.setSize(w, h, false)
      camera.aspect = w / h
      camera.updateProjectionMatrix()
    }
    syncResize()
    const ro = typeof ResizeObserver !== 'undefined' ? new ResizeObserver(syncResize) : null
    ro?.observe(host)
    window.addEventListener('resize', syncResize)

    const findLVElevation = (wx, wy) => {
      let bestIdx = 0
      let bestD2 = Infinity
      for (let i = 0; i < TRACK_POINTS.length; i += 2) {
        const dx = TRACK_POINTS[i].x - wx
        const dy = TRACK_POINTS[i].y - wy
        const d2 = dx * dx + dy * dy
        if (d2 < bestD2) {
          bestD2 = d2
          bestIdx = i
        }
      }
      return getLVElevation(bestIdx / TRACK_POINTS.length)
    }
    const trailElevCache = new WeakMap()

    const resolveCarPose = (car) => {
      if (stateRefFrameZero(car)) {
        const ts = getTrackState(car.progress)
        return {
          x: ts.pos.x + ts.normal.x * car.cte,
          y: ts.pos.y + ts.normal.y * car.cte,
          heading: Math.atan2(ts.tangent.y, ts.tangent.x) + (car.steerAngle || 0) * 0.45,
        }
      }
      return { x: car.carX, y: car.carY, heading: car.heading }
    }

    const stateRefFrameZero = (car) => car.carX === 0 && car.carY === 0

    const dsSlope = 0.004 * TRACK_LENGTH_PX * LV_SCALE
    let lastTime = performance.now()
    let animId = null

    const render = (now) => {
      const dt = Math.min((now - lastTime) / 1000, 0.05)
      lastTime = now
      const { simState: stRef, selectedCarId: selId, viewMode: mode, zoom: zRaw, pan: pVal } = liveProps.current
      const state = stRef.current
      if (!state) {
        animId = requestAnimationFrame(render)
        return
      }

      const z = Math.max(0.5, zRaw || 1)

      // Determine follow target (preserving exact LearningViz priority)
      let followCar = null
      if (mode === 'FOLLOW_SELECTED' && selId !== null) {
        followCar = state.cars.find((c) => c.id === selId)
      }
      if (!followCar) {
        followCar =
          state.cars.find((c) => c.id === state.bestCarId && c.status === 'ACTIVE') ||
          state.cars.find((c) => c.status === 'ACTIVE') ||
          state.cars.find((c) => c.id === state.bestCarId) ||
          state.cars[0]
      }

      // Sync all 3D F1 cars to exact simulation state
      state.cars.forEach((car, idx) => {
        const entry = ensureCarEntry(idx)
        const { carObj, ringMat } = entry
        const isBest = car.id === state.bestCarId
        const isSelected = car.id === selId
        const isCrashed = car.status === 'CRASHED' || car.crashed
        const isFailed = car.status === 'FAILED'
        const isCompleted = car.completed || car.status === 'COMPLETED'

        const pose = resolveCarPose(car)
        const [wx, wy, wz] = toLV3D(pose.x, pose.y, car.progress)
        carObj.root.position.set(wx, wy, wz)

        const pitch = -Math.atan2(
          getLVElevation(car.progress + 0.002) - getLVElevation(car.progress - 0.002),
          dsSlope
        )
        carObj.root.rotation.y = Math.PI / 2 - pose.heading
        carObj.root.rotation.x = pitch
        carObj.root.rotation.z = isCrashed ? 0.16 : 0

        const steerRot = -(car.steerAngle || 0) * 0.35
        carObj.frontWheelPivots.forEach((p) => { p.rotation.y = steerRot })

        if (car.status === 'ACTIVE') {
          const wheelSpin = (car.speed * LV_SCALE * dt) / (0.35 * 0.75)
          carObj.wheelMeshes.forEach((w) => { w.rotation.x += wheelSpin })
        }

        if (isCrashed) {
          ringMat.color.setHex(0xe10600)
          ringMat.opacity = 0.9
        } else if (isFailed) {
          ringMat.color.setHex(0xff9500)
          ringMat.opacity = 0.85
        } else if (isCompleted) {
          ringMat.color.setHex(0x00ff88)
          ringMat.opacity = 0.9
        } else if (isBest) {
          ringMat.color.setHex(0x00d4ff)
          ringMat.opacity = 0.95
        } else if (isSelected) {
          ringMat.color.setHex(0xffd100)
          ringMat.opacity = 0.95
        } else {
          ringMat.color.setHex(0x38bdf8)
          ringMat.opacity = 0.32
        }
      })

      // Sync Trail for followed/selected car (with per-point cached road elevation)
      const inspectedCar = selId !== null ? state.cars.find((c) => c.id === selId) : followCar
      if (inspectedCar && inspectedCar.trail && inspectedCar.trail.length > 1) {
        const count = Math.min(inspectedCar.trail.length, MAX_TRAIL)
        const start = inspectedCar.trail.length - count
        for (let j = 0; j < count; j++) {
          const pt = inspectedCar.trail[start + j]
          let elev = trailElevCache.get(pt)
          if (elev === undefined) {
            elev = findLVElevation(pt.x, pt.y) + 0.1
            trailElevCache.set(pt, elev)
          }
          trailArr[j * 3] = (pt.x - LV_BOUNDS.midX) * LV_SCALE
          trailArr[j * 3 + 1] = elev
          trailArr[j * 3 + 2] = (pt.y - LV_BOUNDS.midY) * LV_SCALE
        }
        trailGeo.attributes.position.needsUpdate = true
        trailGeo.setDrawRange(0, count)
        trailMat.color.setHex(inspectedCar.id === state.bestCarId ? 0x00d4ff : 0xffd100)
      } else {
        trailGeo.setDrawRange(0, 0)
      }

      // Sync 5 Live Sensor Rays for inspected active car
      if (inspectedCar && inspectedCar.status === 'ACTIVE' && inspectedCar.sensors && state.frame > 0) {
        const pose = resolveCarPose(inspectedCar)
        const [ox, oy, oz] = toLV3D(pose.x, pose.y, inspectedCar.progress, 0.42)
        SENSOR_ANGLES.forEach((a, i) => {
          const dist = inspectedCar.sensors[i]
          const normDist = Math.max(0, Math.min(1, dist / MAX_SENSOR_RANGE))
          const colorHex = normDist > 0.6 ? 0x00ff88 : normDist >= 0.25 ? 0xffd600 : 0xff2d55
          const worldAngle = pose.heading + a
          const ex = ox + Math.cos(worldAngle) * dist * LV_SCALE
          const ez = oz + Math.sin(worldAngle) * dist * LV_SCALE

          const roObj = rayObjs[i]
          roObj.arr[0] = ox; roObj.arr[1] = oy; roObj.arr[2] = oz
          roObj.arr[3] = ex; roObj.arr[4] = oy; roObj.arr[5] = ez
          roObj.geo.attributes.position.needsUpdate = true
          roObj.mat.color.setHex(colorHex)
          roObj.dotMat.color.setHex(colorHex)
          roObj.dot.position.set(ex, oy, ez)
          roObj.line.visible = true
          roObj.dot.visible = true
        })
      } else {
        rayObjs.forEach((roObj) => {
          roObj.line.visible = false
          roObj.dot.visible = false
        })
      }

      // Camera Framing Modes (OVERVIEW / FOLLOW_BEST / FOLLOW_SELECTED / FREE)
      if (mode === 'OVERVIEW') {
        const fitDist = computeIsometricFitDistance(camera, isoDir) / z
        desiredPos.copy(isoDir).multiplyScalar(fitDist)
        desiredLook.set(0, 0, 0)
      } else if (mode === 'FREE') {
        const az = -0.49 + (pVal?.x || 0) * 0.008
        const el = Math.max(0.22, Math.min(1.42, 0.86 - (pVal?.y || 0) * 0.006))
        freeDir.set(Math.sin(az) * Math.cos(el), Math.sin(el), Math.cos(az) * Math.cos(el)).normalize()
        const fitDist = computeIsometricFitDistance(camera, freeDir) / z
        desiredPos.copy(freeDir).multiplyScalar(fitDist)
        desiredLook.set(0, 0, 0)
      } else {
        const targetCar = followCar || state.cars[0]
        const pose = resolveCarPose(targetCar)
        const [fx, fy, fz] = toLV3D(pose.x, pose.y, targetCar.progress)
        const dirX = Math.cos(pose.heading)
        const dirZ = Math.sin(pose.heading)
        const followDist = 26 / z
        desiredPos.set(fx - dirX * followDist * 0.72, fy + followDist * 0.68, fz - dirZ * followDist * 0.72)
        desiredLook.set(fx + dirX * 3.5, fy + 0.3, fz + dirZ * 3.5)
      }

      if (!hasSnappedInitial) {
        hasSnappedInitial = true
        camPos.copy(desiredPos)
        camLook.copy(desiredLook)
      } else {
        const camAlpha = 1 - Math.exp(-9 * Math.max(dt, 0.001))
        camPos.lerp(desiredPos, camAlpha)
        camLook.lerp(desiredLook, camAlpha)
      }

      camera.position.copy(camPos)
      camera.lookAt(camLook)
      renderer.render(scene, camera)
      animId = requestAnimationFrame(render)
    }

    animId = requestAnimationFrame(render)
    return () => {
      if (animId) cancelAnimationFrame(animId)
      ro?.disconnect()
      window.removeEventListener('resize', syncResize)
      ringGeo.dispose()
      dotGeo.dispose()
      disposeObjectTree(scene)
      renderer.dispose()
    }
  }, [])

  return (
    <div ref={hostRef} style={{ width: '100%', height: '100%' }}>
      <canvas ref={canvasRef} style={{ width: '100%', height: '100%', display: 'block', borderRadius: 8 }} />
    </div>
  )
}

function NetworkCanvas({ simState, selectedCarId }) {
  const canvasRef = useRef(null);

  const draw = useCallback(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext('2d');
    const w = canvas.width;
    const h = canvas.height;
    
    ctx.clearRect(0, 0, w, h);
    
    const state = simState.current;
    if (!state) return;
    const targetId = selectedCarId !== null ? selectedCarId : state.bestCarId;
    const car = state.cars.find(c => c.id === targetId);
    if (!car) return;

    const { lastInputs, lastHidden, lastOutputs, network } = car;
    const weights = network.weights;
    
    const layerNames = {
      0: ['Front Sensor', 'Front Left', 'Front Right', 'Left Sensor', 'Right Sensor', 'Speed', 'Curvature'],
      1: ['Feature Extraction', 'Boundary Awareness', 'Path Planning', 'Speed Control'],
      2: ['Steer Left', 'Steer Right', 'Throttle', 'Brake']
    };

    const layers = [
      { size: 7, acts: lastInputs || [0,0,0,0,0,0,0], x: w * 0.18, label: 'INPUTS' },
      { size: 4, acts: lastHidden || [0,0,0,0], x: w * 0.52, label: 'HIDDEN' },
      { size: 4, acts: lastOutputs || [0,0,0,0], x: w * 0.85, label: 'OUTPUTS' }
    ];

    const t = Date.now() * 0.005;
    let wIdx = 0;
    
    // Draw real connection lines using weights
    for (let l = 1; l < layers.length; l++) {
      const prev = layers[l-1];
      const curr = layers[l];
      
      for (let i = 0; i < curr.size; i++) {
        wIdx++; // skip bias
        const currY = (h / (curr.size + 1)) * (i + 1);
        
        for (let j = 0; j < prev.size; j++) {
          const weight = weights[wIdx++];
          const prevY = (h / (prev.size + 1)) * (j + 1);
          
          const signal = prev.acts[j] * weight;
          const absSignal = Math.abs(signal);
          
          if (absSignal > 0.03) {
            const alpha = Math.min(1, absSignal * 0.9);
            ctx.beginPath();
            ctx.moveTo(prev.x, prevY);
            ctx.lineTo(curr.x, currY);
            
            const pulse = Math.sin(t - (j * 0.3) - (i * 0.2)) * 0.5 + 0.5;
            
            ctx.strokeStyle = weight > 0 
              ? `rgba(0, 212, 255, ${alpha * (0.2 + pulse * 0.8)})` 
              : `rgba(255, 45, 85, ${alpha * (0.2 + pulse * 0.8)})`;
            ctx.lineWidth = 1 + alpha * 1.6;
            ctx.stroke();
          }
        }
      }
    }
    
    // Draw Nodes with real activations and exact labels
    layers.forEach((layer, lIdx) => {
      ctx.fillStyle = '#888';
      ctx.font = '10px monospace';
      ctx.textAlign = 'center';
      ctx.fillText(layer.label, layer.x, 15);
      
      for (let i = 0; i < layer.size; i++) {
        const y = (h / (layer.size + 1)) * (i + 1);
        const act = layer.acts[i] || 0;
        const mag = Math.min(1, Math.abs(act));
        
        ctx.beginPath();
        ctx.arc(layer.x, y, 6.5, 0, Math.PI * 2);
        
        if (mag > 0.05) {
          // Output 2 is Throttle (green), Output 3 is Brake (red), steering is cyan/orange
          let activeColor = '#00d4ff';
          if (lIdx === 2) {
            if (i === 2) activeColor = '#00ff88'; // Throttle green
            else if (i === 3) activeColor = '#ff2d55'; // Brake red
            else activeColor = '#00d4ff'; // Steering cyan
          } else {
            activeColor = act >= 0 ? '#00d4ff' : '#ff9500';
          }
          
          ctx.fillStyle = activeColor;
          ctx.fill();
          ctx.shadowColor = activeColor;
          ctx.shadowBlur = 8 * mag;
          ctx.strokeStyle = '#ffffff';
          ctx.lineWidth = 1.2;
          ctx.stroke();
          ctx.shadowBlur = 0; // reset
        } else {
          ctx.fillStyle = 'rgba(255, 255, 255, 0.05)';
          ctx.fill();
          ctx.strokeStyle = 'rgba(255, 255, 255, 0.2)';
          ctx.lineWidth = 1;
          ctx.stroke();
        }
        
        // Node labels
        ctx.font = '8px monospace';
        const name = layerNames[lIdx]?.[i];
        if (name) {
          if (lIdx === 0) {
            ctx.textAlign = 'right';
            ctx.fillStyle = 'rgba(255, 255, 255, 0.65)';
            ctx.fillText(name, layer.x - 12, y + 3);
          } else if (lIdx === 1) {
            ctx.textAlign = 'center';
            ctx.fillStyle = 'rgba(255, 255, 255, 0.8)';
            ctx.fillText(name, layer.x, y - 9);
            // Numeric activation
            ctx.fillStyle = act >= 0 ? '#00d4ff' : '#ff9500';
            ctx.fillText(act.toFixed(2), layer.x, y + 15);
          } else {
            ctx.textAlign = 'left';
            ctx.fillStyle = 'rgba(255, 255, 255, 0.7)';
            ctx.fillText(name, layer.x + 12, y + 3);
          }
        }
      }
    });
  }, [simState, selectedCarId]);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const rect = canvas.getBoundingClientRect();
    const dpr = window.devicePixelRatio || 1;
    canvas.width = rect.width * dpr;
    canvas.height = rect.height * dpr;
    const ctx = canvas.getContext('2d');
    ctx.scale(dpr, dpr);
    
    let animId;
    const loop = () => {
      draw();
      animId = requestAnimationFrame(loop);
    }
    loop();
    return () => cancelAnimationFrame(animId);
  }, [draw]);

  return <canvas ref={canvasRef} style={{ width: '100%', height: '300px', background: 'transparent' }} />
}

export default function LearningViz() {
  const simState = useRef(initSimulation(10));
  
  const [bestCarState, setBestCarState] = useState({
    sensors: [0,0,0,0,0],
    status: 'ACTIVE',
    progress: 0,
    speed: 0,
    fitness: 0,
    distance: 0,
    collisions: 0,
    crashFrame: null,
    inputs: [0,0,0,0,0,0,0],
    outputs: [0,0,0]
  });

  const [selectedCarId, setSelectedCarId] = useState(null);
  const selectedCarRef = useRef(null);

  const [isPlaying, setIsPlaying] = useState(false);
  const [isAuto, setIsAuto] = useState(false);
  
  const [viewMode, setViewMode] = useState('OVERVIEW');
  const [simSpeed, setSimSpeed] = useState(1);
  const [zoom, setZoom] = useState(1);
  const [pan, setPan] = useState({ x: 0, y: 0 });
  
  const isDragging = useRef(false);
  const lastMouse = useRef({ x: 0, y: 0 });

  const controlsRef = useRef({ isPlaying: false, isAuto: false, simSpeed: 1 });
  
  useEffect(() => {
    controlsRef.current.isPlaying = isPlaying;
    controlsRef.current.isAuto = isAuto;
    controlsRef.current.simSpeed = simSpeed;
    selectedCarRef.current = selectedCarId;
  }, [isPlaying, isAuto, simSpeed, selectedCarId]);

  const [genStats, setGenStats] = useState({
    evaluated: false,
    stats: null,
    generation: 0
  });
  
  useEffect(() => {
    let animId;
    let pendingNextGen = false;
    let uiFrameCount = 0;

    const update = () => {
      if (controlsRef.current.isPlaying && !pendingNextGen) {
        for (let i = 0; i < controlsRef.current.simSpeed; i++) {
          simState.current = simulationStep(simState.current);
          if (simState.current.evaluated) break;
        }
      }
      
      uiFrameCount++;
      const state = simState.current;

      // Throttle React UI updates to ~15 FPS to prevent massive overhead
      // Always force update if evaluated or not playing (paused state needs fresh data)
      if (uiFrameCount % 4 === 0 || state.evaluated || !controlsRef.current.isPlaying) {
        const activeCarId = selectedCarRef.current !== null ? selectedCarRef.current : state.bestCarId;
        const activeCar = state.cars.find(c => c.id === activeCarId);
      
      if (activeCar) {
        setBestCarState({
          id: activeCarId,
          isBest: activeCarId === state.bestCarId,
          sensors: [...activeCar.sensors],
          status: activeCar.status,
          progress: getAgentLapProgress(activeCar),
          speed: activeCar.speed,
          fitness: activeCar.fitness,
          distance: activeCar.distanceTravelled,
          collisions: activeCar.collisions,
          crashFrame: activeCar.crashFrame,
          inputs: activeCar.lastInputs || [0,0,0,0,0,0,0],
          outputs: activeCar.lastOutputs || [0,0,0,0]
        });
      }

        setGenStats({
          evaluated: state.evaluated,
          stats: state.stats,
          generation: state.generation
        });
      }

      // Handle Auto Run
      if (state.evaluated && !pendingNextGen && controlsRef.current.isAuto && state.generation < 10) {
        pendingNextGen = true;
        const genome = state.stats.bestGenome;
        const nextGenNumber = state.generation + 1;
        setTimeout(() => {
          if (controlsRef.current.isAuto) {
            simState.current = initSimulation(10, genome);
            simState.current.generation = nextGenNumber;
          }
          pendingNextGen = false;
        }, 2000);
      }

      animId = requestAnimationFrame(update);
    };
    update();
    return () => cancelAnimationFrame(animId);
  }, []);

  const handleNextGen = () => {
    const state = simState.current;
    if (state.evaluated && state.generation < 10) {
      const genome = state.stats?.bestGenome;
      simState.current = initSimulation(10, genome);
      simState.current.generation = state.generation + 1;
      setIsPlaying(true);
    }
  };

  const handleReset = () => {
    simState.current = initSimulation(10, null);
    setIsPlaying(false);
    setIsAuto(false);
  };

  const s = genStats.stats || {};
  const isEval = genStats.evaluated;

  const getDisplayValue = (val, formatFn = (v) => v) => {
    if (!isEval) return '--';
    return formatFn(val);
  };

  return (
    <div className="learning-viz">
      {/* Controls */}
      <div className="epoch-switcher" style={{ display: 'flex', gap: 15, alignItems: 'center', justifyContent: 'center', marginBottom: 20, flexWrap: 'wrap' }}>
        <button className="epoch-btn" style={{ background: isPlaying ? 'rgba(255,45,85,0.2)' : 'rgba(0,255,136,0.2)', color: isPlaying ? '#ff2d55' : '#00ff88', borderColor: isPlaying ? '#ff2d55' : '#00ff88' }} onClick={() => setIsPlaying(!isPlaying)}>
          {isPlaying ? 'PAUSE' : 'START'}
        </button>
        <button className="epoch-btn" onClick={handleReset}>RESET</button>
        <button 
          className={`epoch-btn ${isEval && genStats.generation < 10 ? 'active' : ''}`} 
          style={{ opacity: (!isEval || genStats.generation >= 10) ? 0.5 : 1, cursor: (!isEval || genStats.generation >= 10) ? 'not-allowed' : 'pointer' }}
          disabled={!isEval || genStats.generation >= 10}
          onClick={handleNextGen}
        >
          NEXT GENERATION
        </button>
        <button 
          className={`epoch-btn ${isAuto ? 'active' : ''}`}
          onClick={() => setIsAuto(!isAuto)}
        >
          AUTO RUN {isAuto ? 'ON' : 'OFF'}
        </button>

        {/* Simulation Speed Control */}
        <div style={{ display: 'flex', alignItems: 'center', gap: 5, background: 'rgba(255,255,255,0.03)', padding: '4px 10px', borderRadius: 8, border: '1px solid rgba(255,255,255,0.1)' }}>
          <span style={{ fontSize: '0.65rem', color: '#888', fontWeight: 600 }}>SIM SPEED:</span>
          {[1, 2, 4, 8].map(s => (
            <button key={s} onClick={() => setSimSpeed(s)} style={{
              background: simSpeed === s ? 'rgba(0, 255, 136, 0.25)' : 'transparent',
              border: simSpeed === s ? '1px solid #00ff88' : '1px solid transparent',
              color: simSpeed === s ? '#00ff88' : '#888',
              padding: '2px 8px', borderRadius: 4, fontSize: '0.75rem', cursor: 'pointer', fontWeight: 'bold'
            }}>
              {s}x
            </button>
          ))}
        </div>
        
        <div style={{ padding: '8px 16px', marginLeft: 'auto', background: 'rgba(0, 212, 255, 0.1)', color: '#00d4ff', borderRadius: 8, fontSize: '1.1rem', fontWeight: 'bold', border: '1px solid rgba(0, 212, 255, 0.2)' }}>
          Gen {genStats.generation || 0} / 10
        </div>
      </div>

      <div style={{ display: 'grid', gridTemplateColumns: '2.5fr 1fr', gap: 20 }}>
        {/* LEFT MAIN: Canvas & Metrics */}
        <div style={{ display: 'flex', flexDirection: 'column', gap: 20 }}>
          <div 
            className="glass" 
            style={{ position: 'relative', height: 500, padding: 0, overflow: 'hidden', touchAction: 'none' }}
            onWheel={(e) => {
              e.preventDefault();
              setZoom(z => Math.min(8, Math.max(0.5, z - e.deltaY * 0.002)));
            }}
            onPointerDown={(e) => {
              if (viewMode === 'FREE') {
                isDragging.current = true;
                lastMouse.current = { x: e.clientX, y: e.clientY };
              }
            }}
            onPointerMove={(e) => {
              if (isDragging.current && viewMode === 'FREE') {
                const dx = e.clientX - lastMouse.current.x;
                const dy = e.clientY - lastMouse.current.y;
                setPan(p => ({ x: p.x + dx / zoom, y: p.y + dy / zoom }));
                lastMouse.current = { x: e.clientX, y: e.clientY };
              }
            }}
            onPointerUp={() => isDragging.current = false}
            onPointerLeave={() => isDragging.current = false}
          >
            {/* Camera View Mode Controls: OVERVIEW, FOLLOW BEST, FOLLOW SELECTED, FREE */}
            <div style={{ position: 'absolute', top: 10, left: 10, zIndex: 10, display: 'flex', gap: 6, background: 'rgba(10,10,15,0.6)', padding: '3px 6px', borderRadius: 6, backdropFilter: 'blur(6px)', border: '1px solid rgba(255,255,255,0.08)' }}>
              {[
                { id: 'OVERVIEW', label: 'OVERVIEW' },
                { id: 'FOLLOW_BEST', label: 'FOLLOW BEST' },
                { id: 'FOLLOW_SELECTED', label: 'FOLLOW SELECTED' },
                { id: 'FREE', label: 'FREE' }
              ].map(m => (
                <button 
                  key={m.id} 
                  onClick={() => {
                    setViewMode(m.id);
                    if (m.id === 'FOLLOW_SELECTED' && selectedCarId === null) {
                      const state = simState.current;
                      if (state) setSelectedCarId(state.bestCarId);
                    }
                  }} 
                  style={{
                    background: viewMode === m.id ? 'rgba(0, 212, 255, 0.25)' : 'rgba(255, 255, 255, 0.03)',
                    border: viewMode === m.id ? '1px solid #00d4ff' : '1px solid rgba(255,255,255,0.1)',
                    color: viewMode === m.id ? '#00d4ff' : '#bbb',
                    padding: '4px 10px', borderRadius: 4, fontSize: '0.72rem', cursor: 'pointer', fontWeight: viewMode === m.id ? 600 : 400
                  }}
                >
                  {m.label}
                </button>
              ))}
            </div>
            
            {/* Camera Zoom Controls: 1x, 2x, 4x, 8x */}
            <div style={{ position: 'absolute', top: 10, right: 10, zIndex: 10, display: 'flex', alignItems: 'center', gap: 5, background: 'rgba(10,10,15,0.6)', padding: '3px 8px', borderRadius: 6, backdropFilter: 'blur(6px)', border: '1px solid rgba(255,255,255,0.08)' }}>
              <span style={{ fontSize: '0.65rem', color: '#888', fontWeight: 600, letterSpacing: '0.5px' }}>ZOOM:</span>
              {[1, 2, 4, 8].map(z => (
                <button 
                  key={z} 
                  onClick={() => setZoom(z)} 
                  style={{
                    background: zoom === z ? 'rgba(0, 212, 255, 0.25)' : 'rgba(255, 255, 255, 0.03)',
                    border: zoom === z ? '1px solid #00d4ff' : '1px solid rgba(255,255,255,0.1)',
                    color: zoom === z ? '#00d4ff' : '#bbb',
                    padding: '4px 8px', borderRadius: 4, fontSize: '0.72rem', cursor: 'pointer', fontWeight: zoom === z ? 'bold' : 'normal'
                  }}
                >
                  {z}x
                </button>
              ))}
            </div>

            <SensorCanvas simState={simState} selectedCarId={selectedCarId} viewMode={viewMode} zoom={zoom} pan={pan} />
          </div>
          
          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(5, 1fr)', gap: 10 }}>
            <div className="glass" style={{ padding: 15, textAlign: 'center' }}>
              <div style={{ fontSize: '0.8rem', color: '#888', textTransform: 'uppercase' }}>Generation</div>
              <div style={{ fontSize: '1.4rem', color: '#fff', fontWeight: 'bold' }}>{genStats.generation}</div>
            </div>
            <div className="glass" style={{ padding: 15, textAlign: 'center' }}>
              <div style={{ fontSize: '0.8rem', color: '#888', textTransform: 'uppercase' }}>Status</div>
              <div style={{ fontSize: '1.4rem', color: isEval ? '#ff9500' : '#00ff88', fontWeight: 'bold' }}>{isEval ? 'EVAL' : 'SIM'}</div>
            </div>
            <div className="glass" style={{ padding: 15, textAlign: 'center' }}>
              <div style={{ fontSize: '0.8rem', color: '#888', textTransform: 'uppercase' }}>Population</div>
              <div style={{ fontSize: '0.9rem', color: '#fff', marginTop: 5 }}>
                <span style={{ color: '#00ff88' }}>{s.activeAgents || 0} A</span> / 
                <span style={{ color: '#ff2d55' }}> {s.crashedAgents || 0} C</span> / 
                <span style={{ color: '#00d4ff' }}> {s.completedAgents || 0} F</span>
              </div>
            </div>
            <div className="glass" style={{ padding: 15, textAlign: 'center' }}>
              <div style={{ fontSize: '0.8rem', color: '#888', textTransform: 'uppercase' }}>Best Fit</div>
              <div style={{ fontSize: '1.4rem', color: '#00d4ff', fontWeight: 'bold' }}>{getDisplayValue(s.bestFitness, v => v.toFixed(0))}</div>
            </div>
            <div className="glass" style={{ padding: 15, textAlign: 'center' }}>
              <div style={{ fontSize: '0.8rem', color: '#888', textTransform: 'uppercase' }}>Avg Fit</div>
              <div style={{ fontSize: '1.4rem', color: '#ff9500', fontWeight: 'bold' }}>{getDisplayValue(s.avgFitness, v => v.toFixed(0))}</div>
            </div>
          </div>
          
          <div className="glass" style={{ padding: 20 }}>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 15 }}>
              <h3 style={{ margin: 0, color: 'var(--neon-green)', fontSize: '1.1rem', textTransform: 'uppercase' }}>
                Agent {bestCarState.id} Detailed Metrics {bestCarState.isBest ? '(BEST)' : ''}
              </h3>
              <span style={{
                padding: '2px 10px', borderRadius: 20, fontSize: '0.75rem', fontWeight: 'bold',
                background: bestCarState.status === 'CRASHED' ? 'rgba(255,45,85,0.2)' : bestCarState.status === 'COMPLETED' ? 'rgba(0,255,136,0.2)' : 'rgba(0,212,255,0.2)',
                color: bestCarState.status === 'CRASHED' ? '#ff2d55' : bestCarState.status === 'COMPLETED' ? '#00ff88' : '#00d4ff',
              }}>
                {bestCarState.status}
              </span>
            </div>
            
            <div style={{ display: 'grid', gridTemplateColumns: 'repeat(5, 1fr)', gap: 5, marginBottom: 15 }}>
              {['Front', 'Front L', 'Front R', 'Left', 'Right'].map((lbl, i) => {
                const dist = bestCarState.sensors[i];
                const normDist = Math.max(0, Math.min(1, dist / 100));
                const color = normDist > 0.6 ? '#00ff88' : normDist > 0.3 ? '#ffcc00' : '#ff2d55';
                return (
                  <div key={lbl} style={{ background: 'rgba(255,255,255,0.03)', padding: 5, borderRadius: 4, textAlign: 'center' }}>
                    <div style={{ color: '#888', fontSize: '0.6rem', marginBottom: 2 }}>{lbl}</div>
                    <div style={{ color, fontSize: '0.8rem', fontWeight: 'bold' }}>{dist.toFixed(0)}px</div>
                  </div>
                );
              })}
            </div>

            <div style={{ display: 'grid', gridTemplateColumns: 'repeat(6, 1fr)', gap: 15 }}>
              <div style={{ background: 'rgba(255,255,255,0.03)', padding: 10, borderRadius: 8, textAlign: 'center' }}>
                <div style={{ color: '#888', fontSize: '0.7rem', marginBottom: 5 }}>FITNESS</div>
                <div style={{ fontSize: '1.2rem', color: '#00ff88', fontWeight: 'bold' }}>{bestCarState.fitness.toFixed(0)}</div>
              </div>
              <div style={{ background: 'rgba(255,255,255,0.03)', padding: 10, borderRadius: 8, textAlign: 'center' }}>
                <div style={{ color: '#888', fontSize: '0.7rem', marginBottom: 5 }}>PROGRESS</div>
                <div style={{ fontSize: '1.2rem', color: '#fff' }}>{(bestCarState.progress * 100).toFixed(1)}%</div>
              </div>
              <div style={{ background: 'rgba(255,255,255,0.03)', padding: 10, borderRadius: 8, textAlign: 'center' }}>
                <div style={{ color: '#888', fontSize: '0.7rem', marginBottom: 5 }}>DISTANCE</div>
                <div style={{ fontSize: '1.2rem', color: '#fff' }}>{bestCarState.distance.toFixed(0)}m</div>
              </div>
              <div style={{ background: 'rgba(255,255,255,0.03)', padding: 10, borderRadius: 8, textAlign: 'center' }}>
                <div style={{ color: '#888', fontSize: '0.7rem', marginBottom: 5 }}>COLLISIONS</div>
                <div style={{ fontSize: '1.2rem', color: '#ff2d55' }}>{bestCarState.collisions}</div>
              </div>
              <div style={{ background: 'rgba(255,255,255,0.03)', padding: 10, borderRadius: 8, textAlign: 'center' }}>
                <div style={{ color: '#888', fontSize: '0.7rem', marginBottom: 5 }}>AVG SPEED</div>
                <div style={{ fontSize: '1.2rem', color: '#00d4ff' }}>
                  {(bestCarState.distance / Math.max(1, (bestCarState.crashFrame || s.frame || 1) * (1/60))).toFixed(1)}
                </div>
              </div>
              <div style={{ background: 'rgba(255,255,255,0.03)', padding: 10, borderRadius: 8, textAlign: 'center' }}>
                <div style={{ color: '#888', fontSize: '0.7rem', marginBottom: 5 }}>TIME</div>
                <div style={{ fontSize: '1.2rem', color: '#fff' }}>
                  {((bestCarState.crashFrame || s.frame || 0) * (1/60)).toFixed(1)}s
                </div>
              </div>
            </div>
          </div>
        </div>

        {/* RIGHT: Neural Network Panel */}
        <div style={{ display: 'flex', flexDirection: 'column', gap: 20 }}>
          
          <div className="glass" style={{ padding: 20 }}>
            <h3 style={{ margin: '0 0 15px 0', color: '#00d4ff', fontSize: '1.1rem', display: 'flex', justifyContent: 'space-between' }}>
              <span>Agent {bestCarState.id} Network</span>
              {bestCarState.isBest && <span style={{ color: '#ff9500', fontSize: '0.8rem', padding: '2px 8px', background: 'rgba(255,149,0,0.1)', borderRadius: 12 }}>BEST AGENT</span>}
              {!bestCarState.isBest && selectedCarId !== null && <span style={{ color: '#00d4ff', fontSize: '0.8rem', padding: '2px 8px', background: 'rgba(0,212,255,0.1)', borderRadius: 12, cursor: 'pointer' }} onClick={() => setSelectedCarId(null)}>RESET SELECTION</span>}
            </h3>
            
            <div style={{ padding: '10px 0' }}>
              <NetworkCanvas simState={simState} selectedCarId={selectedCarId} />
            </div>

            <div style={{ borderTop: '1px solid rgba(255,255,255,0.1)', paddingTop: 15 }}>
              <div style={{ fontSize: '0.8rem', color: '#888', marginBottom: 10 }}>FLEET STATUS (CLICK TO INSPECT)</div>
              <div style={{ display: 'flex', flexDirection: 'column', gap: 5, maxHeight: 120, overflowY: 'auto', paddingRight: 5 }}>
                {simState.current && simState.current.cars.map(c => {
                  const isActive = (selectedCarId !== null ? selectedCarId : simState.current.bestCarId) === c.id;
                  return (
                    <div key={c.id} 
                      onClick={() => setSelectedCarId(c.id === selectedCarId ? null : c.id)}
                      style={{ 
                        display: 'flex', justifyContent: 'space-between', fontSize: '0.75rem', 
                        padding: '4px 8px', borderRadius: 4, cursor: 'pointer',
                        background: isActive ? 'rgba(0,212,255,0.1)' : 'transparent',
                        color: c.crashed ? '#ff2d55' : c.completed ? '#00ff88' : '#ccc' 
                      }}>
                      <span>Agent {c.id} {c.id === simState.current.bestCarId && '★'}</span>
                      <span>{c.status}</span>
                      <span>{(getAgentLapProgress(c) * 100).toFixed(0)}%</span>
                      <span>{c.fitness.toFixed(0)}</span>
                    </div>
                  )
                })}
              </div>
            </div>
          </div>

          <div className="glass" style={{ padding: 20 }}>
            <h3 style={{ margin: '0 0 15px 0', color: '#fff', fontSize: '1rem' }}>How the AI Learns</h3>
            <div style={{ display: 'flex', flexDirection: 'column', gap: 8, fontSize: '0.8rem', color: '#aaa', fontFamily: 'var(--font-mono)' }}>
              <div>1. <span style={{color: '#00d4ff'}}>Sensors</span> map environment</div>
              <div>2. <span style={{color: '#ff9500'}}>Neural Network</span> activates</div>
              <div>3. <span style={{color: '#00ff88'}}>Driving Decision</span> made</div>
              <div>4. <span style={{color: '#fff'}}>Physics Engine</span> applies force</div>
              <div>5. <span style={{color: '#ff2d55'}}>Fitness Score</span> calculated</div>
              <div>6. <span style={{color: '#00d4ff'}}>Elite Genome</span> preserved</div>
              <div>7. <span style={{color: '#ff9500'}}>Gaussian Mutation</span> applied</div>
              <div>8. <span style={{color: '#fff'}}>Next Generation</span> clones deploy</div>
            </div>
          </div>

        </div>
      </div>
    </div>
  )
}
