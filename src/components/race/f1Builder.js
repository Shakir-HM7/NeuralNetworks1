import * as THREE from 'three'
import { TRACK_POINTS, TRACK_WIDTH, getTrackState } from '../../utils/sensorPhysics.js'

export const WORLD_SCALE = 0.72
export const CIRCUIT_CENTER_X = 396
export const CIRCUIT_CENTER_Y = 288
export const PACE_SCALE = 6.0

export function getTrackElevation(progress) {
  const p = ((progress % 1) + 1) % 1
  return Math.sin(p * Math.PI * 4) * 4.2 + Math.cos(p * Math.PI * 6) * 2.0
}

export function mapSimToWorld3D(carX, carY, progress, targetVec = null) {
  const x = (carX - CIRCUIT_CENTER_X) * WORLD_SCALE
  const y = getTrackElevation(progress)
  const z = (carY - CIRCUIT_CENTER_Y) * WORLD_SCALE
  if (targetVec) {
    targetVec.set(x, y, z)
    return targetVec
  }
  return new THREE.Vector3(x, y, z)
}

function createAsphaltTexture() {
  const canvas = document.createElement('canvas')
  canvas.width = 256
  canvas.height = 256
  const ctx = canvas.getContext('2d')

  ctx.fillStyle = '#242934'
  ctx.fillRect(0, 0, 256, 256)

  // Subtle racing groove darkened along center-lanes
  const groove = ctx.createLinearGradient(0, 0, 256, 0)
  groove.addColorStop(0, 'rgba(10,12,18,0.28)')
  groove.addColorStop(0.25, 'rgba(14,16,22,0.05)')
  groove.addColorStop(0.5, 'rgba(18,22,30,0.2)')
  groove.addColorStop(0.75, 'rgba(14,16,22,0.05)')
  groove.addColorStop(1, 'rgba(10,12,18,0.28)')
  ctx.fillStyle = groove
  ctx.fillRect(0, 0, 256, 256)

  // Fine aggregate grain for strong speed perception
  for (let i = 0; i < 2400; i++) {
    const x = (i * 73) % 256
    const y = (i * 137) % 256
    const v = 28 + ((i * 29) % 24)
    ctx.fillStyle = `rgb(${v},${v + 2},${v + 6})`
    ctx.fillRect(x, y, 2, 2)
  }

  // White edge lines & dashed centerline
  ctx.fillStyle = 'rgba(240, 245, 255, 0.72)'
  ctx.fillRect(6, 0, 5, 256)
  ctx.fillRect(245, 0, 5, 256)

  ctx.fillStyle = 'rgba(255, 255, 255, 0.35)'
  ctx.fillRect(126, 16, 4, 96)
  ctx.fillRect(126, 144, 4, 96)

  const tex = new THREE.CanvasTexture(canvas)
  tex.wrapS = THREE.RepeatWrapping
  tex.wrapT = THREE.RepeatWrapping
  tex.colorSpace = THREE.SRGBColorSpace
  tex.anisotropy = 4
  return tex
}

function createKerbTexture() {
  const canvas = document.createElement('canvas')
  canvas.width = 64
  canvas.height = 128
  const ctx = canvas.getContext('2d')
  ctx.fillStyle = '#e10600'
  ctx.fillRect(0, 0, 64, 64)
  ctx.fillStyle = '#f2f4f8'
  ctx.fillRect(0, 64, 64, 64)
  const tex = new THREE.CanvasTexture(canvas)
  tex.wrapS = THREE.RepeatWrapping
  tex.wrapT = THREE.RepeatWrapping
  tex.colorSpace = THREE.SRGBColorSpace
  return tex
}

function createGrassTexture() {
  const canvas = document.createElement('canvas')
  canvas.width = 256
  canvas.height = 256
  const ctx = canvas.getContext('2d')
  ctx.fillStyle = '#0e1d14'
  ctx.fillRect(0, 0, 256, 256)
  for (let i = 0; i < 2000; i++) {
    const x = (i * 97) % 256
    const y = (i * 53) % 256
    const g = 24 + ((i * 19) % 22)
    ctx.fillStyle = `rgb(10, ${g}, 16)`
    ctx.fillRect(x, y, 3, 3)
  }
  const tex = new THREE.CanvasTexture(canvas)
  tex.wrapS = THREE.RepeatWrapping
  tex.wrapT = THREE.RepeatWrapping
  tex.colorSpace = THREE.SRGBColorSpace
  return tex
}

function createCheckeredTexture() {
  const canvas = document.createElement('canvas')
  canvas.width = 128
  canvas.height = 32
  const ctx = canvas.getContext('2d')
  for (let r = 0; r < 2; r++) {
    for (let c = 0; c < 8; c++) {
      ctx.fillStyle = (r + c) % 2 === 0 ? '#ffffff' : '#11131a'
      ctx.fillRect(c * 16, r * 16, 16, 16)
    }
  }
  const tex = new THREE.CanvasTexture(canvas)
  tex.colorSpace = THREE.SRGBColorSpace
  return tex
}

function buildStripGeometry(samples, offsetInner, offsetOuter, yInner, yOuter, uvRepeatV = 1) {
  const positions = []
  const uvs = []
  const indices = []

  let accumDist = 0
  for (let i = 0; i < samples.length; i++) {
    const s = samples[i]
    if (i > 0) {
      const prev = samples[i - 1]
      accumDist += Math.hypot(s.cx - prev.cx, s.cz - prev.cz)
    }

    const ix = s.cx + s.nx * offsetInner
    const iz = s.cz + s.nz * offsetInner
    const ox = s.cx + s.nx * offsetOuter
    const oz = s.cz + s.nz * offsetOuter

    positions.push(ix, s.cy + yInner, iz)
    positions.push(ox, s.cy + yOuter, oz)
    const v = accumDist * uvRepeatV
    uvs.push(0, v, 1, v)

    if (i < samples.length - 1) {
      const b = i * 2
      indices.push(b, b + 1, b + 2)
      indices.push(b + 1, b + 3, b + 2)
    }
  }

  const geo = new THREE.BufferGeometry()
  geo.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3))
  geo.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2))
  geo.setIndex(indices)
  geo.computeVertexNormals()
  return geo
}

function buildWallRibbon(samples, offset, height, yBase = 0) {
  const positions = []
  const indices = []

  for (let i = 0; i < samples.length; i++) {
    const s = samples[i]
    const x = s.cx + s.nx * offset
    const z = s.cz + s.nz * offset
    positions.push(x, s.cy + yBase, z)
    positions.push(x, s.cy + yBase + height, z)

    if (i < samples.length - 1) {
      const b = i * 2
      indices.push(b, b + 1, b + 2)
      indices.push(b + 1, b + 3, b + 2)
    }
  }

  const geo = new THREE.BufferGeometry()
  geo.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3))
  geo.setIndex(indices)
  geo.computeVertexNormals()
  return geo
}

export function build3DCircuit(startLineProgress = 0.08) {
  const group = new THREE.Group()
  const samples = []
  const total = TRACK_POINTS.length

  for (let i = 0; i <= total; i++) {
    const p = (i % total) / total
    const ts = getTrackState(p)
    const cx = (ts.pos.x - CIRCUIT_CENTER_X) * WORLD_SCALE
    const cy = getTrackElevation(p)
    const cz = (ts.pos.y - CIRCUIT_CENTER_Y) * WORLD_SCALE
    samples.push({
      p,
      cx,
      cy,
      cz,
      tx: ts.tangent.x,
      tz: ts.tangent.y,
      nx: ts.normal.x,
      nz: ts.normal.y,
    })
  }

  const halfRoad = TRACK_WIDTH * WORLD_SCALE // 8.8m
  const kerbOuter = halfRoad + 1.15 // 9.95m
  const barrierOffset = halfRoad + 3.4 // 12.2m
  const grassOuter = halfRoad + 16.0 // 24.8m

  // Road Asphalt
  const asphaltTex = createAsphaltTexture()
  const roadGeo = buildStripGeometry(samples, -halfRoad, halfRoad, 0.02, 0.02, 0.055)
  const roadMat = new THREE.MeshStandardMaterial({
    map: asphaltTex,
    roughness: 0.78,
    metalness: 0.12,
    side: THREE.DoubleSide,
  })
  const roadMesh = new THREE.Mesh(roadGeo, roadMat)
  roadMesh.receiveShadow = true
  group.add(roadMesh)

  // Red & White Racing Kerbs (Left & Right)
  const kerbTex = createKerbTexture()
  const kerbMat = new THREE.MeshStandardMaterial({
    map: kerbTex,
    roughness: 0.55,
    metalness: 0.05,
    side: THREE.DoubleSide,
  })
  const leftKerbGeo = buildStripGeometry(samples, halfRoad, kerbOuter, 0.05, 0.03, 0.28)
  const rightKerbGeo = buildStripGeometry(samples, -kerbOuter, -halfRoad, 0.03, 0.05, 0.28)
  group.add(new THREE.Mesh(leftKerbGeo, kerbMat))
  group.add(new THREE.Mesh(rightKerbGeo, kerbMat))

  // Roadside Grass Verge Strips (Left & Right)
  const grassTex = createGrassTexture()
  const grassMat = new THREE.MeshStandardMaterial({
    map: grassTex,
    roughness: 0.95,
    metalness: 0.02,
    side: THREE.DoubleSide,
  })
  const leftGrassGeo = buildStripGeometry(samples, kerbOuter, grassOuter, 0.0, -0.3, 0.09)
  const rightGrassGeo = buildStripGeometry(samples, -grassOuter, -kerbOuter, -0.3, 0.0, 0.09)
  group.add(new THREE.Mesh(leftGrassGeo, grassMat))
  group.add(new THREE.Mesh(rightGrassGeo, grassMat))

  // Distant valley terrain base below circuit undulations
  const valleyGeo = new THREE.PlaneGeometry(1000, 1000)
  const valleyMat = new THREE.MeshStandardMaterial({
    color: '#08120c',
    roughness: 0.98,
    metalness: 0.0,
  })
  const valley = new THREE.Mesh(valleyGeo, valleyMat)
  valley.rotation.x = -Math.PI / 2
  valley.position.y = -6.0
  group.add(valley)

  // Continuous Steel Guardrails
  const railMat = new THREE.MeshStandardMaterial({
    color: '#8f9bb0',
    roughness: 0.4,
    metalness: 0.65,
    side: THREE.DoubleSide,
  })
  const leftRailGeo = buildWallRibbon(samples, barrierOffset, 0.85, 0.15)
  const rightRailGeo = buildWallRibbon(samples, -barrierOffset, 0.85, 0.15)
  group.add(new THREE.Mesh(leftRailGeo, railMat))
  group.add(new THREE.Mesh(rightRailGeo, railMat))

  // Neon cyan/red safety strip atop guardrails for crisp night/dusk F1 corner visibility
  const cyanStripMat = new THREE.MeshBasicMaterial({ color: '#00d4ff', side: THREE.DoubleSide })
  const redStripMat = new THREE.MeshBasicMaterial({ color: '#ff2d55', side: THREE.DoubleSide })
  group.add(new THREE.Mesh(buildWallRibbon(samples, barrierOffset, 0.12, 0.98), cyanStripMat))
  group.add(new THREE.Mesh(buildWallRibbon(samples, -barrierOffset, 0.12, 0.98), redStripMat))

  // Instanced Guardrail Posts + Trackside Light Poles (2 lightweight draw calls)
  const postStep = 4
  const postCount = Math.floor(samples.length / postStep) * 2
  const postGeo = new THREE.BoxGeometry(0.22, 1.15, 0.22)
  const postMat = new THREE.MeshStandardMaterial({ color: '#475569', metalness: 0.7, roughness: 0.4 })
  const postsInst = new THREE.InstancedMesh(postGeo, postMat, postCount)
  const dummy = new THREE.Object3D()
  let pIdx = 0
  for (let i = 0; i < samples.length && pIdx + 1 < postCount; i += postStep) {
    const s = samples[i]
    ;[barrierOffset + 0.18, -(barrierOffset + 0.18)].forEach((off) => {
      dummy.position.set(s.cx + s.nx * off, s.cy + 0.55, s.cz + s.nz * off)
      dummy.rotation.set(0, Math.atan2(s.tx, s.tz), 0)
      dummy.updateMatrix()
      postsInst.setMatrixAt(pIdx++, dummy.matrix)
    })
  }
  postsInst.count = pIdx
  group.add(postsInst)

  // Trackside FIA-style floodlight / gantry pylons around circuit perimeter
  const pylonStep = 25
  const pylonCount = Math.floor(samples.length / pylonStep)
  const pylonGeo = new THREE.BoxGeometry(0.45, 7.5, 0.45)
  const pylonMat = new THREE.MeshStandardMaterial({ color: '#1e293b', metalness: 0.6, roughness: 0.4 })
  const pylonInst = new THREE.InstancedMesh(pylonGeo, pylonMat, pylonCount)
  const lightHeadGeo = new THREE.BoxGeometry(1.4, 0.35, 0.6)
  const lightHeadMat = new THREE.MeshBasicMaterial({ color: '#bfefff' })
  const headInst = new THREE.InstancedMesh(lightHeadGeo, lightHeadMat, pylonCount)

  let lIdx = 0
  for (let i = 0; i < samples.length && lIdx < pylonCount; i += pylonStep) {
    const s = samples[i]
    const side = lIdx % 2 === 0 ? 1 : -1
    const off = side * (barrierOffset + 1.5)
    const yaw = Math.atan2(s.nx * -side, s.nz * -side)
    dummy.position.set(s.cx + s.nx * off, s.cy + 3.7, s.cz + s.nz * off)
    dummy.rotation.set(0, yaw, 0)
    dummy.updateMatrix()
    pylonInst.setMatrixAt(lIdx, dummy.matrix)

    dummy.position.set(s.cx + s.nx * (off - side * 0.6), s.cy + 7.4, s.cz + s.nz * (off - side * 0.6))
    dummy.updateMatrix()
    headInst.setMatrixAt(lIdx, dummy.matrix)
    lIdx++
  }
  pylonInst.count = lIdx
  headInst.count = lIdx
  group.add(pylonInst)
  group.add(headInst)

  // Checkered Start/Finish Line + Overhead Gantry Arch
  const sf = getTrackState(startLineProgress)
  const sfPos = mapSimToWorld3D(sf.pos.x, sf.pos.y, startLineProgress)
  const sfYaw = Math.atan2(sf.tangent.x, sf.tangent.y)

  const checkTex = createCheckeredTexture()
  const sfLineGeo = new THREE.PlaneGeometry(halfRoad * 2, 2.6)
  const sfLineMat = new THREE.MeshBasicMaterial({ map: checkTex, side: THREE.DoubleSide })
  const sfLine = new THREE.Mesh(sfLineGeo, sfLineMat)
  sfLine.position.set(sfPos.x, sfPos.y + 0.06, sfPos.z)
  sfLine.rotation.order = 'YXZ'
  sfLine.rotation.y = sfYaw
  sfLine.rotation.x = -Math.PI / 2
  group.add(sfLine)

  // Overhead Start/Finish Gantry Arch
  const gantryGroup = new THREE.Group()
  gantryGroup.position.set(sfPos.x, sfPos.y, sfPos.z)
  gantryGroup.rotation.y = sfYaw
  const gantryMat = new THREE.MeshStandardMaterial({ color: '#141c2c', metalness: 0.7, roughness: 0.35 })
  const bannerMat = new THREE.MeshBasicMaterial({ color: '#00d4ff' })
  const leftTower = new THREE.Mesh(new THREE.BoxGeometry(0.7, 6.8, 0.9), gantryMat)
  leftTower.position.set(-halfRoad - 1.2, 3.4, 0)
  const rightTower = new THREE.Mesh(new THREE.BoxGeometry(0.7, 6.8, 0.9), gantryMat)
  rightTower.position.set(halfRoad + 1.2, 3.4, 0)
  const bridge = new THREE.Mesh(new THREE.BoxGeometry(halfRoad * 2 + 3.2, 1.15, 0.95), gantryMat)
  bridge.position.set(0, 6.4, 0)
  const accentBar = new THREE.Mesh(new THREE.BoxGeometry(halfRoad * 2 + 2.4, 0.18, 1.02), bannerMat)
  accentBar.position.set(0, 6.85, 0)
  const startLight = new THREE.Mesh(
    new THREE.BoxGeometry(3.4, 0.42, 1.05),
    new THREE.MeshBasicMaterial({ color: '#ff2d55' })
  )
  startLight.position.set(0, 5.75, 0)
  gantryGroup.add(leftTower, rightTower, bridge, accentBar, startLight)
  group.add(gantryGroup)
  group.userData.startLightMat = startLight.material

  return group
}

export const LIVERIES = {
  human: {
    // Red Bull Racing-inspired custom NeuralDrive F1 livery (no official logos)
    primary: '#0c1938', // Deep navy blue
    secondary: '#00b4ff', // Electric blue highlight
    accent: '#e10600', // Crimson aerodynamic accents
    detail: '#ffd100', // Racing yellow nose/hub/fin trim
    helmet: '#ffd100',
  },
  prime: {
    primary: '#191426',
    secondary: '#a855f7',
    accent: '#00d4ff',
    detail: '#e2e8f0',
    helmet: '#c084fc',
  },
  v2: {
    primary: '#162421',
    secondary: '#00e676',
    accent: '#ffffff',
    detail: '#64ffda',
    helmet: '#00ff88',
  },
  v1: {
    primary: '#13202e',
    secondary: '#00d4ff',
    accent: '#ff6b35',
    detail: '#e2e8f0',
    helmet: '#38bdf8',
  },
}

export function buildF1CarMesh(liveryKey = 'human') {
  const pal = LIVERIES[liveryKey] || LIVERIES.human
  const car = new THREE.Group()
  car.rotation.order = 'YXZ'

  const primaryMat = new THREE.MeshStandardMaterial({
    color: pal.primary,
    roughness: 0.36,
    metalness: 0.42,
  })
  const secondaryMat = new THREE.MeshStandardMaterial({
    color: pal.secondary,
    emissive: pal.secondary,
    emissiveIntensity: 0.18,
    roughness: 0.35,
    metalness: 0.45,
  })
  const accentMat = new THREE.MeshStandardMaterial({
    color: pal.accent,
    emissive: pal.accent,
    emissiveIntensity: 0.2,
    roughness: 0.35,
    metalness: 0.3,
  })
  const detailMat = new THREE.MeshStandardMaterial({
    color: pal.detail,
    emissive: pal.detail,
    emissiveIntensity: 0.22,
    roughness: 0.3,
    metalness: 0.35,
  })
  const carbonMat = new THREE.MeshStandardMaterial({
    color: '#11141c',
    roughness: 0.65,
    metalness: 0.3,
  })
  const tireMat = new THREE.MeshStandardMaterial({
    color: '#15171c',
    roughness: 0.85,
    metalness: 0.08,
  })

  // 1. Floor Plank & Rear Diffuser
  const floor = new THREE.Mesh(new THREE.BoxGeometry(1.48, 0.06, 3.85), carbonMat)
  floor.position.set(0, 0.14, -0.22)
  car.add(floor)

  const diffuser = new THREE.Mesh(new THREE.BoxGeometry(1.18, 0.22, 0.48), carbonMat)
  diffuser.position.set(0, 0.22, -2.22)
  diffuser.rotation.x = -0.22
  car.add(diffuser)

  // 2. Main Monocoque Chassis + Tapered Nose Cone
  const chassis = new THREE.Mesh(new THREE.BoxGeometry(0.66, 0.34, 2.55), primaryMat)
  chassis.position.set(0, 0.38, -0.15)
  chassis.castShadow = true
  car.add(chassis)

  const nose = new THREE.Mesh(new THREE.BoxGeometry(0.42, 0.22, 1.55), primaryMat)
  nose.position.set(0, 0.31, 1.72)
  nose.rotation.x = 0.08
  nose.castShadow = true
  car.add(nose)

  const noseTip = new THREE.Mesh(new THREE.BoxGeometry(0.32, 0.14, 0.42), detailMat)
  noseTip.position.set(0, 0.24, 2.46)
  car.add(noseTip)

  const noseStripe = new THREE.Mesh(new THREE.BoxGeometry(0.16, 0.04, 1.25), accentMat)
  noseStripe.position.set(0, 0.42, 1.55)
  noseStripe.rotation.x = 0.08
  car.add(noseStripe)

  // 3. Sculpted Sidepods & Cooling Intakes
  ;[-1, 1].forEach((side) => {
    const pod = new THREE.Mesh(new THREE.BoxGeometry(0.46, 0.3, 1.85), primaryMat)
    pod.position.set(side * 0.54, 0.34, -0.35)
    pod.castShadow = true
    car.add(pod)

    const podTopStripe = new THREE.Mesh(new THREE.BoxGeometry(0.18, 0.04, 1.65), secondaryMat)
    podTopStripe.position.set(side * 0.54, 0.5, -0.35)
    car.add(podTopStripe)

    const podSideAccent = new THREE.Mesh(new THREE.BoxGeometry(0.04, 0.14, 1.35), accentMat)
    podSideAccent.position.set(side * 0.78, 0.34, -0.35)
    car.add(podSideAccent)

    const intake = new THREE.Mesh(new THREE.BoxGeometry(0.36, 0.2, 0.12), carbonMat)
    intake.position.set(side * 0.52, 0.37, 0.58)
    car.add(intake)
  })

  // 4. Engine Cover, Airbox & Shark Fin
  const engineCover = new THREE.Mesh(new THREE.BoxGeometry(0.42, 0.34, 1.48), primaryMat)
  engineCover.position.set(0, 0.56, -0.98)
  car.add(engineCover)

  const airbox = new THREE.Mesh(new THREE.BoxGeometry(0.28, 0.22, 0.45), accentMat)
  airbox.position.set(0, 0.78, -0.45)
  car.add(airbox)

  const sharkFin = new THREE.Mesh(new THREE.BoxGeometry(0.05, 0.34, 1.15), detailMat)
  sharkFin.position.set(0, 0.78, -1.25)
  car.add(sharkFin)

  // 5. Cockpit, Driver Helmet & Halo Safety Structure
  const cockpit = new THREE.Mesh(new THREE.BoxGeometry(0.44, 0.12, 0.75), carbonMat)
  cockpit.position.set(0, 0.54, 0.25)
  car.add(cockpit)

  const helmet = new THREE.Mesh(
    new THREE.SphereGeometry(0.16, 12, 10),
    new THREE.MeshStandardMaterial({ color: pal.helmet, roughness: 0.22, metalness: 0.5 })
  )
  helmet.position.set(0, 0.64, 0.12)
  car.add(helmet)

  // Halo hoop + center pillar
  const haloRing = new THREE.Mesh(
    new THREE.TorusGeometry(0.26, 0.036, 8, 16, Math.PI * 1.15),
    carbonMat
  )
  haloRing.position.set(0, 0.68, 0.22)
  haloRing.rotation.x = Math.PI / 2
  haloRing.rotation.z = -Math.PI * 0.075
  car.add(haloRing)

  const haloPillar = new THREE.Mesh(new THREE.BoxGeometry(0.05, 0.2, 0.07), carbonMat)
  haloPillar.position.set(0, 0.6, 0.52)
  haloPillar.rotation.x = -0.38
  car.add(haloPillar)

  // 6. Front Wing & Endplates
  const frontWingMain = new THREE.Mesh(new THREE.BoxGeometry(2.14, 0.05, 0.48), primaryMat)
  frontWingMain.position.set(0, 0.16, 2.38)
  car.add(frontWingMain)

  const frontWingFlap = new THREE.Mesh(new THREE.BoxGeometry(2.04, 0.04, 0.2), accentMat)
  frontWingFlap.position.set(0, 0.21, 2.25)
  frontWingFlap.rotation.x = -0.22
  car.add(frontWingFlap)

  ;[-1, 1].forEach((side) => {
    const endplate = new THREE.Mesh(new THREE.BoxGeometry(0.05, 0.24, 0.54), detailMat)
    endplate.position.set(side * 1.07, 0.23, 2.35)
    car.add(endplate)
  })

  // 7. Rear Wing, Pylon & F1 Rain Light
  const rwPylon = new THREE.Mesh(new THREE.BoxGeometry(0.06, 0.48, 0.35), carbonMat)
  rwPylon.position.set(0, 0.72, -2.02)
  car.add(rwPylon)

  const rwMain = new THREE.Mesh(new THREE.BoxGeometry(1.56, 0.06, 0.42), primaryMat)
  rwMain.position.set(0, 0.94, -2.14)
  car.add(rwMain)

  const rwDRS = new THREE.Mesh(new THREE.BoxGeometry(1.52, 0.05, 0.24), accentMat)
  rwDRS.position.set(0, 1.04, -2.24)
  rwDRS.rotation.x = -0.25
  car.add(rwDRS)

  ;[-1, 1].forEach((side) => {
    const rwEnd = new THREE.Mesh(new THREE.BoxGeometry(0.05, 0.44, 0.56), secondaryMat)
    rwEnd.position.set(side * 0.79, 0.88, -2.14)
    car.add(rwEnd)
  })

  const rainLight = new THREE.Mesh(
    new THREE.BoxGeometry(0.12, 0.1, 0.06),
    new THREE.MeshBasicMaterial({ color: '#ff1e38' })
  )
  rainLight.position.set(0, 0.32, -2.44)
  car.add(rainLight)

  // 8. Suspension Wishbones & 4 Exposed F1 Wheels (Steerable Fronts + Spinning Hubs)
  const frontWheelPivots = []
  const wheelMeshes = []

  const buildWheel = (isFront, side) => {
    const radius = isFront ? 0.34 : 0.37
    const width = isFront ? 0.32 : 0.42
    const wheelGroup = new THREE.Group()

    const tire = new THREE.Mesh(new THREE.CylinderGeometry(radius, radius, width, 18), tireMat)
    tire.rotation.z = Math.PI / 2
    tire.castShadow = true
    wheelGroup.add(tire)

    const hub = new THREE.Mesh(
      new THREE.CylinderGeometry(radius * 0.56, radius * 0.56, width + 0.02, 12),
      detailMat
    )
    hub.rotation.z = Math.PI / 2
    wheelGroup.add(hub)

    const spoke = new THREE.Mesh(new THREE.BoxGeometry(width + 0.04, radius * 0.95, 0.07), carbonMat)
    wheelGroup.add(spoke)

    // Wishbone arm connecting chassis to wheel
    const arm = new THREE.Mesh(new THREE.BoxGeometry(0.55, 0.04, 0.14), carbonMat)
    arm.position.set(side * 0.58, radius, isFront ? 1.52 : -1.52)
    car.add(arm)

    if (isFront) {
      const pivot = new THREE.Group()
      pivot.position.set(side * 0.92, radius, 1.52)
      pivot.add(wheelGroup)
      car.add(pivot)
      frontWheelPivots.push(pivot)
    } else {
      wheelGroup.position.set(side * 0.96, radius, -1.52)
      car.add(wheelGroup)
    }
    wheelMeshes.push(wheelGroup)
  }

  buildWheel(true, -1)
  buildWheel(true, 1)
  buildWheel(false, -1)
  buildWheel(false, 1)

  return {
    root: car,
    frontWheelPivots,
    wheelMeshes,
  }
}

export function disposeObjectTree(root) {
  if (!root) return
  const disposedGeos = new Set()
  const disposedMats = new Set()
  const disposedTexs = new Set()

  root.traverse((obj) => {
    if (obj.geometry && !disposedGeos.has(obj.geometry)) {
      disposedGeos.add(obj.geometry)
      obj.geometry.dispose()
    }
    if (obj.material) {
      const mats = Array.isArray(obj.material) ? obj.material : [obj.material]
      mats.forEach((m) => {
        if (!m || disposedMats.has(m)) return
        disposedMats.add(m)
        if (m.map && !disposedTexs.has(m.map)) {
          disposedTexs.add(m.map)
          m.map.dispose()
        }
        m.dispose()
      })
    }
  })
}
