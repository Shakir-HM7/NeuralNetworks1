import { useState, useRef, useEffect, useCallback } from 'react'
import * as THREE from 'three'
import {
  DT,
  MAX_SPEED,
  TRACK_LENGTH_PX,
  TRACK_POINTS,
  TRACK_WIDTH,
  createNetwork,
  getTrackState,
  initSimulation,
  stepRaceCar,
} from '../utils/sensorPhysics'
import { getSharedSimSnapshot } from '../utils/xaiAdapter'
import { createHandSteeringController } from '../utils/handTracking'
import {
  createRaceTelemetryRecorder,
  exportRaceSessionSnapshot,
  publishLiveRaceSession,
  recordRaceTick,
  saveCompletedRaceSession,
} from '../utils/raceAnalyticsStore'
import {
  PACE_SCALE,
  WORLD_SCALE,
  build3DCircuit,
  buildF1CarMesh,
  disposeObjectTree,
  getTrackElevation,
  mapSimToWorld3D,
} from './race/f1Builder'
import './RaceArena.css'

const START_LINE_PROGRESS = 0.08
const STALL_THRESHOLD_SEC = 2.0

const CAR_META = [
  { id: 'human', name: 'SHAKIR', role: 'HUMAN', livery: 'human', color: '#ff9500', isPlayer: true, startProg: 0.0785, startCte: -4.2 },
  { id: 'prime', name: 'Neural-X Prime', role: 'AI', livery: 'prime', color: '#a855f7', isPlayer: false, startProg: 0.0785, startCte: 4.2 },
  { id: 'v2', name: 'Neural-X V2', role: 'AI', livery: 'v2', color: '#00e676', isPlayer: false, startProg: 0.0725, startCte: -4.2 },
  { id: 'v1', name: 'Neural-X V1', role: 'AI', livery: 'v1', color: '#00d4ff', isPlayer: false, startProg: 0.0725, startCte: 4.2 },
]

function loadOpponentGenomes() {
  const shared = getSharedSimSnapshot()
  const state = shared.state
  const history = shared.generationHistory || []

  if (state && Array.isArray(state.cars) && state.cars.length > 0) {
    const validCars = state.cars.filter((c) => c.network?.weights)
    const nonFailed = validCars.filter((c) => c.status !== 'FAILED')
    const pool = (nonFailed.length >= 3 ? nonFailed : validCars).slice()
    pool.sort((a, b) => b.fitness - a.fitness)

    if (pool.length >= 3) {
      const top3 = pool.slice(0, 3).map((c) => new Float32Array(c.network.weights))
      const gen = state.generation ?? 0
      const distinctCount = new Set(top3.map((w) => w.slice(0, 8).join(','))).size
      const modelLabel =
        gen >= 1000
          ? `GEN ${gen} · TOP-${distinctCount} FITNESS`
          : `GEN ${gen} · TOP-${distinctCount} FITNESS (NO GEN 1000 SAVED)`
      return { weightsList: top3, modelLabel, generation: gen }
    }
  }

  const latestWithGenome = [...history].reverse().find((h) => h.bestGenome)
  if (latestWithGenome?.bestGenome) {
    const w = new Float32Array(latestWithGenome.bestGenome)
    return {
      weightsList: [new Float32Array(w), new Float32Array(w), new Float32Array(w)],
      modelLabel: `GEN ${latestWithGenome.generation} · BEST GENOME REUSED`,
      generation: latestWithGenome.generation ?? 0,
    }
  }

  const fallback = initSimulation(3)
  return {
    weightsList: fallback.cars.map((c) => new Float32Array(c.network.weights)),
    modelLabel: 'GEN 0 INITIALIZED (NO GEN 1000 SAVED)',
    generation: 0,
  }
}

function createInitialCars(opponentInfo) {
  let aiIdx = 0
  return CAR_META.map((meta) => {
    const ts = getTrackState(meta.startProg)
    const carX = ts.pos.x + ts.normal.x * meta.startCte
    const carY = ts.pos.y + ts.normal.y * meta.startCte
    const heading = Math.atan2(ts.tangent.y, ts.tangent.x)
    const cumProg = meta.startProg - START_LINE_PROGRESS
    const weights = !meta.isPlayer ? opponentInfo.weightsList[aiIdx++] : null

    return {
      id: meta.id,
      name: meta.name,
      role: meta.role,
      livery: meta.livery,
      color: meta.color,
      isPlayer: meta.isPlayer,
      progress: meta.startProg,
      cumulativeProgress: cumProg,
      cte: meta.startCte,
      speed: 0,
      steerAngle: 0,
      rawSteer: 0,
      carX,
      carY,
      heading,
      status: 'ACTIVE',
      crashed: false,
      collided: false,
      collisions: 0,
      lap: 0,
      lapCount: 0,
      lapTimes: [],
      lastLapStart: 0,
      finishedRace: false,
      distanceTravelled: 0,
      topSpeed: 0,
      speedSum: 0,
      speedSamples: 0,
      centeringSum: 0,
      sensors: [0, 0, 0, 0, 0],
      lastInputs: [0, 0, 0, 0, 0, 0, 0],
      lastHidden: [0, 0, 0, 0],
      lastOutputs: [0, 0, 0, 0],
      lastRawOutputs: [0, 0, 0, 0],
      network: weights ? createNetwork(weights) : null,
      stallElapsed: 0,
      recoveries: 0,
      recoveringTimer: 0,
      safeCheckpoints: [{ progress: meta.startProg, cte: meta.startCte, cumulativeProgress: cumProg }],
    }
  })
}

function formatTime(t) {
  if (!t || t <= 0) return '0:00.000'
  const mins = Math.floor(t / 60)
  const secs = Math.floor(t % 60)
  const ms = Math.floor((t % 1) * 1000)
  return `${mins}:${secs.toString().padStart(2, '0')}.${ms.toString().padStart(3, '0')}`
}

function computeGear(speed) {
  if (speed < 12) return 1
  return Math.min(8, 1 + Math.floor((speed / MAX_SPEED) * 7))
}

function getCameraStatusInfo(handState) {
  switch (handState.status) {
    case 'idle':
      return { title: 'NOT CONNECTED', color: '#a0aec0', connected: false }
    case 'requesting':
      return { title: 'REQUESTING CAMERA...', color: '#00d4ff', connected: false }
    case 'camera_connected':
      return { title: 'CAMERA CONNECTED · LOADING TRACKER', color: '#00d4ff', connected: true }
    case 'awaiting_hand':
      return { title: 'HOLD BOTH HANDS LEVEL (0/2)', color: '#ffd600', connected: true }
    case 'calibrating':
      return { title: 'CALIBRATING NEUTRAL WHEEL...', color: '#ff9500', connected: true }
    case 'tracking':
      return { title: 'VIRTUAL WHEEL ACTIVE (2/2)', color: '#00ff88', connected: true }
    case 'single_hand':
      return { title: '1/2 HANDS · SHOW BOTH HANDS', color: '#ffd600', connected: true }
    case 'lost':
      return { title: 'HANDS LOST · SAFE NEUTRAL', color: '#ffd600', connected: true }
    default:
      return { title: 'CAMERA ERROR', color: '#ff2d55', connected: false }
  }
}

function drawMinimap(canvas, cars) {
  if (!canvas || !cars) return
  const ctx = canvas.getContext('2d')
  if (!ctx) return
  const w = canvas.width
  const h = canvas.height
  ctx.clearRect(0, 0, w, h)

  ctx.fillStyle = 'rgba(6, 10, 18, 0.86)'
  ctx.fillRect(0, 0, w, h)

  const scale = Math.min((w - 18) / 720, (h - 18) / 500)
  const offX = (w - 790 * scale) * 0.5
  const offY = (h - 575 * scale) * 0.5

  ctx.beginPath()
  TRACK_POINTS.forEach((p, idx) => {
    const x = p.x * scale + offX
    const y = p.y * scale + offY
    if (idx === 0) ctx.moveTo(x, y)
    else ctx.lineTo(x, y)
  })
  ctx.closePath()
  ctx.strokeStyle = 'rgba(255, 255, 255, 0.25)'
  ctx.lineWidth = 4
  ctx.stroke()
  ctx.strokeStyle = 'rgba(0, 212, 255, 0.45)'
  ctx.lineWidth = 1.2
  ctx.stroke()

  for (let i = cars.length - 1; i >= 0; i--) {
    const c = cars[i]
    const cx = c.carX * scale + offX
    const cy = c.carY * scale + offY
    ctx.beginPath()
    ctx.arc(cx, cy, c.isPlayer ? 4.2 : 3.2, 0, Math.PI * 2)
    ctx.fillStyle = c.color
    ctx.fill()
    if (c.isPlayer) {
      ctx.strokeStyle = '#ffffff'
      ctx.lineWidth = 1.2
      ctx.stroke()
    }
  }
}

function VirtualWheelSVG({ angleDeg, active }) {
  return (
    <svg
      viewBox="0 0 100 100"
      className="ra-wheel-graphic"
      style={{ transform: `rotate(${angleDeg.toFixed(1)}deg)` }}
      aria-label="AR Virtual Steering Wheel"
    >
      <circle cx="50" cy="50" r="42" fill="none" stroke="#1e293b" strokeWidth="10" />
      <circle
        cx="50"
        cy="50"
        r="42"
        fill="none"
        stroke={active ? '#00a8ff' : '#475569'}
        strokeWidth="3"
      />
      {/* Top center racing marker */}
      <rect x="46" y="4" width="8" height="10" rx="2" fill="#e10600" />
      {/* Wheel spokes */}
      <path d="M 14 50 L 86 50" stroke="#334155" strokeWidth="9" strokeLinecap="round" />
      <path d="M 50 50 L 50 86" stroke="#334155" strokeWidth="9" strokeLinecap="round" />
      {/* Grip pads & rotary dials */}
      <circle cx="28" cy="50" r="4" fill="#ffd100" />
      <circle cx="72" cy="50" r="4" fill="#ffd100" />
      {/* Center hub */}
      <circle cx="50" cy="50" r="14" fill="#0c1938" stroke="#00d4ff" strokeWidth="2.5" />
      <text
        x="50"
        y="53"
        textAnchor="middle"
        fill="#ffffff"
        fontSize="8.5"
        fontFamily="monospace"
        fontWeight="700"
      >
        F1
      </text>
    </svg>
  )
}

export default function RaceArena({ onRaceEnd }) {
  const [opponentInfo] = useState(loadOpponentGenomes)
  const [totalLaps, setTotalLaps] = useState(3)
  const totalLapsRef = useRef(3)
  useEffect(() => {
    totalLapsRef.current = totalLaps
  }, [totalLaps])

  const [initialCars] = useState(() => createInitialCars(opponentInfo))
  const carsRef = useRef(initialCars)
  const raceTimeRef = useRef(0)
  const frameCountRef = useRef(0)
  const telemetryRef = useRef(createRaceTelemetryRecorder(initialCars, 3, opponentInfo))

  const [raceState, setRaceState] = useState('pre') // 'pre' | 'countdown' | 'racing' | 'finished'
  const raceStateRef = useRef('pre')
  useEffect(() => {
    raceStateRef.current = raceState
  }, [raceState])

  const [countdown, setCountdown] = useState(3)
  const countdownRef = useRef(3)
  useEffect(() => {
    countdownRef.current = countdown
  }, [countdown])

  const [cameraView, setCameraView] = useState('CHASE') // 'CHASE' (default) | 'CINEMATIC'
  const cameraViewRef = useRef('CHASE')
  useEffect(() => {
    cameraViewRef.current = cameraView
  }, [cameraView])

  const [hudData, setHudData] = useState(() => ({
    raceTime: 0,
    playerSpeed: 0,
    playerGear: 1,
    playerLap: 1,
    playerLapPct: 0,
    recoveringCars: [],
    raceEvent: null,
    standings: initialCars.map((c) => ({
      id: c.id,
      name: c.name,
      role: c.role,
      color: c.color,
      isPlayer: c.isPlayer,
      lap: 0,
      speed: 0,
      recovering: false,
    })),
  }))

  const hostRef = useRef(null)
  const glCanvasRef = useRef(null)
  const minimapCanvasRef = useRef(null)
  const gantryLightFlashRef = useRef(0)

  // AR Dual-Hand Virtual Steering Wheel refs & state
  const videoRef = useRef(null)
  const overlayCanvasRef = useRef(null)
  const handControllerRef = useRef(null)
  const handSteerRef = useRef(0)
  const [handState, setHandState] = useState({
    status: 'idle',
    steer: 0,
    wheelAngleDeg: 0,
    handsDetected: 0,
    isCalibrated: false,
    errorMsg: '',
  })

  const handleEnableCamera = useCallback(() => {
    if (
      handState.status === 'requesting' ||
      handState.status === 'camera_connected' ||
      handState.status === 'awaiting_hand' ||
      handState.status === 'calibrating' ||
      handState.status === 'tracking' ||
      handState.status === 'single_hand' ||
      handState.status === 'lost'
    ) {
      return
    }

    if (handControllerRef.current) {
      handControllerRef.current.stop()
      handControllerRef.current = null
    }

    handSteerRef.current = 0
    const controller = createHandSteeringController({
      videoEl: videoRef.current,
      overlayCanvas: overlayCanvasRef.current,
      onUpdate: (info) => {
        handSteerRef.current = info.steer
        setHandState({
          status: info.status,
          steer: info.steer,
          wheelAngleDeg: info.wheelAngleDeg || 0,
          handsDetected: info.handsDetected || 0,
          isCalibrated: Boolean(info.isCalibrated),
          errorMsg: info.errorMsg || '',
        })
      },
    })
    handControllerRef.current = controller
    controller.start()
  }, [handState.status])

  useEffect(() => {
    return () => {
      if (handControllerRef.current) {
        handControllerRef.current.stop()
        handControllerRef.current = null
      }
    }
  }, [])

  const countdownTimersRef = useRef({ interval: null, timeout: null })
  const clearCountdownTimers = () => {
    if (countdownTimersRef.current.interval) {
      clearInterval(countdownTimersRef.current.interval)
      countdownTimersRef.current.interval = null
    }
    if (countdownTimersRef.current.timeout) {
      clearTimeout(countdownTimersRef.current.timeout)
      countdownTimersRef.current.timeout = null
    }
  }
  useEffect(() => clearCountdownTimers, [])

  const startRace = useCallback(() => {
    clearCountdownTimers()
    carsRef.current = createInitialCars(opponentInfo)
    raceTimeRef.current = 0
    frameCountRef.current = 0
    telemetryRef.current = createRaceTelemetryRecorder(carsRef.current, totalLapsRef.current, opponentInfo)
    setRaceState('countdown')
    setCountdown(3)
    let c = 3
    countdownTimersRef.current.interval = setInterval(() => {
      c--
      setCountdown(c)
      if (c <= 0) {
        clearInterval(countdownTimersRef.current.interval)
        countdownTimersRef.current.interval = null
        countdownTimersRef.current.timeout = setTimeout(() => {
          gantryLightFlashRef.current = 1.2
          setRaceState('racing')
        }, 450)
      }
    }, 1000)
  }, [opponentInfo])

  // Unified Three.js Renderer + Forward-Aligned Physics + Third-Person Chase Camera
  useEffect(() => {
    const host = hostRef.current
    const canvas = glCanvasRef.current
    if (!host || !canvas) return

    const renderer = new THREE.WebGLRenderer({
      canvas,
      antialias: true,
      powerPreference: 'high-performance',
    })
    renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2))
    renderer.shadowMap.enabled = true
    renderer.shadowMap.type = THREE.PCFSoftShadowMap

    const scene = new THREE.Scene()
    scene.background = new THREE.Color('#070d18')
    scene.fog = new THREE.Fog('#070d18', 150, 460)

    const camera = new THREE.PerspectiveCamera(56, 16 / 9, 0.3, 600)

    scene.add(new THREE.HemisphereLight('#9ad1ff', '#111c14', 0.95))

    const sun = new THREE.DirectionalLight('#fff6e5', 1.5)
    sun.position.set(80, 140, 60)
    sun.castShadow = true
    sun.shadow.mapSize.width = 1024
    sun.shadow.mapSize.height = 1024
    sun.shadow.camera.near = 10
    sun.shadow.camera.far = 300
    sun.shadow.camera.left = -45
    sun.shadow.camera.right = 45
    sun.shadow.camera.top = 45
    sun.shadow.camera.bottom = -45
    scene.add(sun)
    scene.add(sun.target)

    const circuitGroup = build3DCircuit(START_LINE_PROGRESS)
    scene.add(circuitGroup)
    const startLightMat = circuitGroup.userData.startLightMat || null

    const carMeshes = CAR_META.map((meta) => {
      const built = buildF1CarMesh(meta.livery)
      scene.add(built.root)
      return built
    })

    const camPosDesired = new THREE.Vector3()
    const camLookDesired = new THREE.Vector3()
    const camLookCurrent = new THREE.Vector3()
    const carWorldVec = new THREE.Vector3()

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

    const placeCameraImmediate = (player) => {
      if (!player) return
      mapSimToWorld3D(player.carX, player.carY, player.progress, carWorldVec)
      const dirX = Math.cos(player.heading)
      const dirZ = Math.sin(player.heading)
      const roadY = getTrackElevation(player.progress)
      camera.position.set(carWorldVec.x - dirX * 7.6, roadY + 2.65, carWorldVec.z - dirZ * 7.6)
      camLookCurrent.set(carWorldVec.x + dirX * 15, roadY + 0.9, carWorldVec.z + dirZ * 15)
      camera.lookAt(camLookCurrent)
    }
    placeCameraImmediate(carsRef.current[0])

    let rafId = null
    let lastTime = performance.now()
    let accumulator = 0
    let lastHudSync = 0
    let lastAnalyticsSync = 0
    let finishedTriggered = false
    let prevPlayerRank = 1
    let activeEvent = null
    let eventExpireTime = 0

    const pushEvent = (label, color) => {
      activeEvent = { label, color }
      eventExpireTime = raceTimeRef.current + 2.4
    }

    const stepSimulationTick = () => {
      const frame = frameCountRef.current++
      raceTimeRef.current += DT
      const currentRaceTime = raceTimeRef.current
      const lapTarget = totalLapsRef.current
      const prevCars = carsRef.current

      // Step all 4 cars with overtaking lookahead for trailing AI cars
      const stepped = prevCars.map((car, idx) => {
        let updated = { ...car }
        if (updated.recoveringTimer > 0) {
          updated.recoveringTimer = Math.max(0, updated.recoveringTimer - DT)
        }

        // Compute overtaking lateral bias if another car is directly ahead
        let overtakeOffset = 0
        if (!updated.isPlayer) {
          const fx = Math.cos(updated.heading)
          const fz = Math.sin(updated.heading)
          const rx = -fz
          const rz = fx
          for (let j = 0; j < prevCars.length; j++) {
            if (j === idx) continue
            const other = prevCars[j]
            const dx = other.carX - updated.carX
            const dy = other.carY - updated.carY
            const fwd = dx * fx + dy * fz
            const lat = dx * rx + dy * rz
            if (fwd > 0 && fwd < 13 && Math.abs(lat) < 3.2 && updated.speed >= other.speed * 0.85) {
              overtakeOffset = other.cte >= 0 ? -5.0 : 5.0
              break
            }
          }
        }

        const override = updated.isPlayer
          ? { rawSteer: handSteerRef.current, throttle: 1.0, brake: 0.0 }
          : null
        const next = stepRaceCar(updated, frame, MAX_SPEED, override, PACE_SCALE, overtakeOffset)

        const disp = Math.hypot(next.carX - updated.carX, next.carY - updated.carY)
        const nextCumProg = updated.cumulativeProgress + (next.progressStep ?? 0)
        const nextLap = Math.max(0, Math.floor(nextCumProg))

        const lapTimes = [...updated.lapTimes]
        let lastLapStart = updated.lastLapStart
        if (nextLap > updated.lap && nextLap <= lapTarget) {
          const split = currentRaceTime - lastLapStart
          lapTimes.push(split)
          lastLapStart = currentRaceTime
          if (updated.isPlayer) {
            gantryLightFlashRef.current = 1.6
            if (nextLap === lapTarget - 1) {
              pushEvent(`FINAL LAP! (${formatTime(split)})`, '#ffd100')
            } else if (nextLap < lapTarget) {
              pushEvent(`LAP ${nextLap + 1}/${lapTarget} · LAST ${formatTime(split)}`, '#00d4ff')
            }
          }
        }

        const isStationary = next.speed < 4.0 || disp < 2.2 * DT
        const nextStallElapsed = isStationary ? updated.stallElapsed + DT : 0

        const safeCheckpoints = updated.safeCheckpoints.slice()
        if (!isStationary && Math.abs(next.cte) <= TRACK_WIDTH - 4.5 && next.speed >= 15) {
          safeCheckpoints.push({
            progress: next.progress,
            cte: Math.max(-7, Math.min(7, next.cte)),
            cumulativeProgress: nextCumProg,
          })
          if (safeCheckpoints.length > 26) safeCheckpoints.shift()
        }

        updated = {
          ...next,
          cumulativeProgress: nextCumProg,
          lap: Math.min(lapTarget, nextLap),
          lapTimes,
          lastLapStart,
          finishedRace: updated.finishedRace || nextLap >= lapTarget,
          topSpeed: Math.max(updated.topSpeed, next.speed),
          speedSum: updated.speedSum + next.speed,
          speedSamples: updated.speedSamples + 1,
          centeringSum: updated.centeringSum + Math.max(0, 1 - Math.abs(next.cte) / TRACK_WIDTH),
          stallElapsed: nextStallElapsed,
          safeCheckpoints,
        }

        // Independent >2.0s Stall Recovery
        if (updated.stallElapsed > STALL_THRESHOLD_SEC && !updated.finishedRace) {
          const cp = updated.safeCheckpoints[0] || {
            progress: updated.progress,
            cte: 0,
            cumulativeProgress: updated.cumulativeProgress,
          }
          const ts = getTrackState(cp.progress)
          const safeCte = cp.cte * 0.5
          updated = {
            ...updated,
            progress: cp.progress,
            cte: safeCte,
            cumulativeProgress: cp.cumulativeProgress,
            steerAngle: 0,
            rawSteer: 0,
            speed: 32,
            status: 'ACTIVE',
            crashed: false,
            collided: false,
            carX: ts.pos.x + ts.normal.x * safeCte,
            carY: ts.pos.y + ts.normal.y * safeCte,
            heading: Math.atan2(ts.tangent.y, ts.tangent.x),
            stallElapsed: 0,
            recoveries: updated.recoveries + 1,
            recoveringTimer: 1.6,
            safeCheckpoints: [{ ...cp, cte: safeCte }],
          }
        }

        if (updated.isPlayer && updated.lap >= lapTarget && !finishedTriggered) {
          finishedTriggered = true
        }
        return updated
      })

      // Gentle pairwise car-to-car separation so vehicles do not ghost through each other
      const maxSafeCte = TRACK_WIDTH - 2.4
      for (let i = 0; i < stepped.length; i++) {
        for (let j = i + 1; j < stepped.length; j++) {
          const a = stepped[i]
          const b = stepped[j]
          const dx = b.carX - a.carX
          const dy = b.carY - a.carY
          const dist = Math.hypot(dx, dy)
          if (dist < 4.5 && dist > 0.001) {
            const tsA = getTrackState(a.progress)
            const latSep = dx * tsA.normal.x + dy * tsA.normal.y
            const fwdSep = dx * tsA.tangent.x + dy * tsA.tangent.y
            if (Math.abs(fwdSep) < 5.6 && Math.abs(latSep) < 2.6) {
              const pushSign = latSep >= 0 ? 1 : -1
              const pushAmt = 0.25
              a.cte = Math.max(-maxSafeCte, Math.min(maxSafeCte, a.cte - pushSign * pushAmt))
              b.cte = Math.max(-maxSafeCte, Math.min(maxSafeCte, b.cte + pushSign * pushAmt))
              a.carX = tsA.pos.x + tsA.normal.x * a.cte
              a.carY = tsA.pos.y + tsA.normal.y * a.cte
              const tsB = getTrackState(b.progress)
              b.carX = tsB.pos.x + tsB.normal.x * b.cte
              b.carY = tsB.pos.y + tsB.normal.y * b.cte

              if (fwdSep > 1.2) a.speed *= 0.97
              else if (fwdSep < -1.2) b.speed *= 0.97
            }
          }
        }
      }

      carsRef.current = stepped
      recordRaceTick(telemetryRef.current, prevCars, stepped, currentRaceTime, DT)

      // Detect overtake / position change for player
      const sortedIds = [...stepped]
        .sort((a, b) => b.cumulativeProgress - a.cumulativeProgress)
        .map((c) => c.id)
      const currRank = sortedIds.indexOf('human') + 1
      if (currRank !== prevPlayerRank && frame > 120) {
        if (currRank < prevPlayerRank) {
          pushEvent(`OVERTAKE! MOVED TO P${currRank} ↑`, '#00ff88')
        } else {
          pushEvent(`POSITION CHANGE · P${currRank} ↓`, '#ff9500')
        }
      }
      prevPlayerRank = currRank
    }

    const syncHud = () => {
      const cars = carsRef.current
      const player = cars[0]
      const lapTarget = totalLapsRef.current
      const sorted = [...cars]
        .sort((a, b) => b.cumulativeProgress - a.cumulativeProgress)
        .map((c) => ({
          id: c.id,
          name: c.name,
          role: c.role,
          color: c.color,
          isPlayer: c.isPlayer,
          lap: c.lap,
          speed: Math.round(c.speed),
          recovering: c.recoveringTimer > 0,
        }))

      if (activeEvent && raceTimeRef.current > eventExpireTime) {
        activeEvent = null
      }

      setHudData({
        raceTime: raceTimeRef.current,
        playerSpeed: Math.round(player?.speed || 0),
        playerGear: computeGear(player?.speed || 0),
        playerLap: Math.min(lapTarget, (player?.lap || 0) + 1),
        playerLapPct: Math.max(0, Math.min(99, (((player?.cumulativeProgress || 0) % 1 + 1) % 1) * 100)),
        recoveringCars: cars.filter((c) => c.recoveringTimer > 0).map((c) => c.name),
        raceEvent: activeEvent,
        standings: sorted,
      })

      drawMinimap(minimapCanvasRef.current, cars)
    }

    const animate = (now) => {
      const frameDt = Math.min((now - lastTime) / 1000, 0.05)
      lastTime = now

      if (gantryLightFlashRef.current > 0) {
        gantryLightFlashRef.current = Math.max(0, gantryLightFlashRef.current - frameDt)
      }
      if (startLightMat) {
        if (raceStateRef.current === 'countdown') {
          startLightMat.color.setHex(countdownRef.current <= 0 ? 0x00ff88 : 0xff2d55)
        } else if (gantryLightFlashRef.current > 0) {
          startLightMat.color.setHex(0xffd100)
        } else {
          startLightMat.color.setHex(0x00d4ff)
        }
      }

      if (raceStateRef.current === 'racing') {
        accumulator += frameDt
        let steps = 0
        while (accumulator >= DT && steps < 4) {
          stepSimulationTick()
          accumulator -= DT
          steps++
        }

        if (finishedTriggered) {
          finishedTriggered = false
          syncHud()
          saveCompletedRaceSession(
            exportRaceSessionSnapshot(telemetryRef.current, carsRef.current, raceTimeRef.current, true)
          )
          setRaceState('finished')
        } else if (now - lastHudSync >= 55) {
          lastHudSync = now
          syncHud()
          if (now - lastAnalyticsSync >= 1000) {
            lastAnalyticsSync = now
            publishLiveRaceSession(
              exportRaceSessionSnapshot(telemetryRef.current, carsRef.current, raceTimeRef.current, false)
            )
          }
        }
      } else {
        accumulator = 0
      }

      // Sync 3D Car Transforms, Corner Banking, Wheel Spin & Steering
      const cars = carsRef.current
      const dsSlope = 0.004 * TRACK_LENGTH_PX * WORLD_SCALE
      cars.forEach((car, idx) => {
        const mesh = carMeshes[idx]
        if (!mesh) return
        mapSimToWorld3D(car.carX, car.carY, car.progress, carWorldVec)
        mesh.root.position.copy(carWorldVec)

        const e1 = getTrackElevation(car.progress - 0.002)
        const e2 = getTrackElevation(car.progress + 0.002)
        const pitch = -Math.atan2(e2 - e1, dsSlope)
        mesh.root.rotation.y = Math.PI / 2 - car.heading
        mesh.root.rotation.x = pitch
        mesh.root.rotation.z = -car.steerAngle * Math.min(1, car.speed / 120) * 0.055

        const frontSteerRot = -car.steerAngle * 0.45
        mesh.frontWheelPivots.forEach((p) => {
          p.rotation.y = frontSteerRot
        })

        const wheelDelta = (car.speed * WORLD_SCALE * frameDt) / (PACE_SCALE * 0.35)
        mesh.wheelMeshes.forEach((w) => {
          w.rotation.x += wheelDelta
        })
      })

      // Third-Person Chase Camera with smooth corner look-ahead & speed response
      const player = cars[0]
      if (player) {
        mapSimToWorld3D(player.carX, player.carY, player.progress, carWorldVec)
        const dirX = Math.cos(player.heading)
        const dirZ = Math.sin(player.heading)
        const rightX = -dirZ
        const rightZ = dirX
        const roadY = getTrackElevation(player.progress)
        const speedNorm = Math.min(1, player.speed / MAX_SPEED)

        const isCinematic = cameraViewRef.current === 'CINEMATIC'
        const backDist = (isCinematic ? 11.4 : 7.4) + speedNorm * 0.75
        const camHeight = isCinematic ? 4.5 : 2.6
        const lookDist = isCinematic ? 18.0 : 14.5
        const turnLat = player.steerAngle * speedNorm

        const targetX = carWorldVec.x - dirX * backDist - rightX * turnLat * 0.65
        const targetZ = carWorldVec.z - dirZ * backDist - rightZ * turnLat * 0.65
        const targetY = Math.max(roadY + 1.45, carWorldVec.y + camHeight)
        camPosDesired.set(targetX, targetY, targetZ)

        const posAlpha = 1 - Math.exp(-10 * Math.max(frameDt, 0.001))
        camera.position.lerp(camPosDesired, posAlpha)
        if (camera.position.y < roadY + 1.35) {
          camera.position.y = roadY + 1.35
        }

        camLookDesired.set(
          carWorldVec.x + dirX * lookDist + rightX * turnLat * 2.1,
          carWorldVec.y + 0.85,
          carWorldVec.z + dirZ * lookDist + rightZ * turnLat * 2.1
        )
        const lookAlpha = 1 - Math.exp(-14 * Math.max(frameDt, 0.001))
        camLookCurrent.lerp(camLookDesired, lookAlpha)
        camera.lookAt(camLookCurrent)

        const targetFov = 55 + speedNorm * 12
        if (Math.abs(camera.fov - targetFov) > 0.03) {
          camera.fov += (targetFov - camera.fov) * 0.1
          camera.updateProjectionMatrix()
        }

        sun.position.set(carWorldVec.x + 30, carWorldVec.y + 70, carWorldVec.z + 25)
        sun.target.position.copy(carWorldVec)
      }

      renderer.render(scene, camera)
      rafId = requestAnimationFrame(animate)
    }

    drawMinimap(minimapCanvasRef.current, carsRef.current)
    rafId = requestAnimationFrame(animate)

    return () => {
      if (rafId) cancelAnimationFrame(rafId)
      if (raceTimeRef.current > 0 && raceStateRef.current === 'racing') {
        publishLiveRaceSession(
          exportRaceSessionSnapshot(telemetryRef.current, carsRef.current, raceTimeRef.current, false)
        )
      }
      ro?.disconnect()
      window.removeEventListener('resize', syncResize)
      disposeObjectTree(scene)
      renderer.dispose()
    }
  }, [])

  const handleFinish = () => {
    const cars = carsRef.current
    const player = cars[0]
    const totalTime = raceTimeRef.current
    const bestLap =
      player?.lapTimes.length > 0 ? Math.min(...player.lapTimes) : totalTime / totalLaps
    const avgSpeed =
      player?.speedSamples > 0 ? Math.round(player.speedSum / player.speedSamples) : 0
    const cornerAccuracy =
      player?.speedSamples > 0
        ? Math.round((player.centeringSum / player.speedSamples) * 100)
        : 0
    const session = exportRaceSessionSnapshot(telemetryRef.current, cars, totalTime, true)
    saveCompletedRaceSession(session)

    onRaceEnd?.({
      bestLap: formatTime(bestLap),
      avgSpeed,
      topSpeed: Math.round(player?.topSpeed || 0),
      collisions: player?.collisions || 0,
      cornerAccuracy,
      totalTime: formatTime(totalTime),
      session,
      cars: cars.map((c) => ({
        name: c.name,
        laps: c.lap,
        bestLap: c.lapTimes.length > 0 ? formatTime(Math.min(...c.lapTimes)) : '--',
        topSpeed: Math.round(c.topSpeed),
        isPlayer: c.isPlayer,
      })),
    })
  }

  const camStatus = getCameraStatusInfo(handState)
  const isRecoverableError =
    handState.status === 'denied' ||
    handState.status === 'not_found' ||
    handState.status === 'in_use' ||
    handState.status === 'tracker_failed' ||
    handState.status === 'unavailable'

  const steerPct = Math.round(Math.abs(handState.steer) * 100)
  const steerDirection =
    steerPct < 4 ? 'STRAIGHT' : handState.steer < 0 ? `LEFT ${steerPct}%` : `RIGHT ${steerPct}%`

  return (
    <div className="race-arena">
      <div ref={hostRef} className="ra-canvas-host">
        <canvas ref={glCanvasRef} className="ra-webgl-canvas" />
      </div>

      {/* 3D Game HUD */}
      {raceState !== 'finished' && (
        <div className="ra-hud-layer">
          {/* TOP LEFT: Lap, Total Laps, Time & AI Model */}
          {raceState === 'racing' && (
            <div className="ra-top-left">
              <div className="ra-top-metrics">
                <div className="glass ra-hud-card">
                  <div className="ra-label">Lap</div>
                  <div className="ra-val">
                    {hudData.playerLap}/{totalLaps}{' '}
                    <span className="ra-mono">({hudData.playerLapPct.toFixed(0)}%)</span>
                  </div>
                </div>
                <div className="glass ra-hud-card">
                  <div className="ra-label">Time</div>
                  <div className="ra-val">{formatTime(hudData.raceTime)}</div>
                </div>
              </div>
              <div className="glass ra-hud-card">
                <div className="ra-label">AI Opponents Model</div>
                <div className="ra-mono" style={{ color: 'var(--neon-blue)', marginTop: 2 }}>
                  {opponentInfo.modelLabel}
                </div>
              </div>
            </div>
          )}

          {/* TOP CENTER: Speed, Gear & Throttle Status */}
          {raceState === 'racing' && (
            <div className="ra-top-center">
              <div className="glass ra-hud-card ra-speed-card">
                <div className="ra-speed-row">
                  <span className="ra-speed-value">{hudData.playerSpeed}</span>
                  <span className="ra-gear-pill">G{hudData.playerGear}</span>
                </div>
                <div className="ra-speed-unit">KM/H · THROTTLE 100% AUTO</div>
              </div>
              <button
                className="glass ra-btn"
                style={{ padding: '4px 10px', fontSize: '0.62rem' }}
                onClick={() => setCameraView((v) => (v === 'CHASE' ? 'CINEMATIC' : 'CHASE'))}
              >
                CAM: {cameraView === 'CHASE' ? 'CHASE (3RD PERSON)' : 'CINEMATIC CHASE'}
              </button>
            </div>
          )}

          {/* TOP RIGHT: Compact 4-Car Leaderboard */}
          {raceState === 'racing' && (
            <div className="glass ra-hud-card ra-top-right">
              <div className="ra-label" style={{ marginBottom: 6 }}>
                Standings (4 Cars)
              </div>
              {hudData.standings.map((car, i) => (
                <div key={car.id} className="ra-lb-row">
                  <span style={{ width: 14, fontWeight: 700, color: i === 0 ? '#00d4ff' : '#888' }}>
                    {i + 1}
                  </span>
                  <span style={{ flex: 1, color: car.color, fontWeight: car.isPlayer ? 700 : 500 }}>
                    {car.name}{' '}
                    <span style={{ color: 'var(--text-muted)', fontSize: '0.58rem' }}>
                      [{car.role}]
                    </span>
                    {car.recovering && <span className="ra-badge-recovering">RECOVERING</span>}
                  </span>
                  <span style={{ color: 'var(--text-muted)', fontSize: '0.64rem' }}>
                    L{Math.min(totalLaps, car.lap + 1)} · {car.speed}
                  </span>
                </div>
              ))}
            </div>
          )}

          {/* BOTTOM LEFT: AR Dual-Hand Virtual Steering Wheel & Compact Camera Preview */}
          <div className="glass ra-hud-card ra-bottom-left">
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
              <span className="ra-label">AR VIRTUAL STEERING WHEEL</span>
              {camStatus.connected && (
                <button
                  className="ra-btn"
                  style={{ padding: '2px 7px', fontSize: '0.58rem' }}
                  onClick={() => handControllerRef.current?.recalibrate()}
                >
                  RECALIBRATE
                </button>
              )}
            </div>

            <div className="ra-mono" style={{ color: camStatus.color, fontWeight: 700, marginTop: 4 }}>
              {camStatus.title}
            </div>

            <div className="ra-cam-box" style={{ display: camStatus.connected ? 'block' : 'none' }}>
              <video ref={videoRef} className="ra-cam-video" autoPlay muted playsInline />
              <canvas ref={overlayCanvasRef} width={220} height={114} className="ra-cam-overlay" />
            </div>

            {!camStatus.connected && (
              <div style={{ marginTop: 6, display: 'flex', flexDirection: 'column', gap: 7 }}>
                <div className="ra-mono" style={{ lineHeight: 1.38, color: 'var(--text-secondary)' }}>
                  {handState.errorMsg
                    ? handState.errorMsg
                    : 'Enable camera and hold an imaginary wheel with both hands. Throttle stays ON automatically.'}
                </div>
                <button
                  className={`ra-btn ${isRecoverableError ? 'ra-btn--warn' : ''}`}
                  onClick={handleEnableCamera}
                  disabled={handState.status === 'requesting' || handState.status === 'api_unavailable'}
                >
                  {handState.status === 'requesting'
                    ? 'REQUESTING...'
                    : isRecoverableError
                      ? 'RETRY CAMERA'
                      : 'ENABLE CAMERA'}
                </button>
              </div>
            )}

            {camStatus.connected && (
              <div className="ra-wheel-row">
                <VirtualWheelSVG
                  angleDeg={handState.wheelAngleDeg}
                  active={handState.status === 'tracking'}
                />
                <div style={{ display: 'flex', flexDirection: 'column', gap: 3 }}>
                  <div className="ra-mono" style={{ color: '#f8fafc', fontWeight: 700 }}>
                    {steerDirection}
                  </div>
                  <div className="ra-mono" style={{ fontSize: '0.62rem', color: 'var(--text-muted)' }}>
                    {handState.isCalibrated ? 'CALIBRATED' : 'HOLD LEVEL'} · {handState.handsDetected}/2 HANDS
                  </div>
                  <div className="ra-mono" style={{ fontSize: '0.62rem', color: camStatus.color }}>
                    TILT {handState.wheelAngleDeg >= 0 ? '+' : ''}
                    {handState.wheelAngleDeg.toFixed(0)}°
                  </div>
                </div>
              </div>
            )}
          </div>

          {/* BOTTOM CENTER: Recovery & Overtake / Lap Event Feedback */}
          <div className="ra-bottom-center">
            {raceState === 'racing' && hudData.raceEvent && (
              <div
                className="glass ra-hud-card ra-toast"
                style={{ borderColor: `${hudData.raceEvent.color}88`, color: hudData.raceEvent.color }}
              >
                {hudData.raceEvent.label}
              </div>
            )}
            {raceState === 'racing' && hudData.recoveringCars.length > 0 && (
              <div
                className="glass ra-hud-card"
                style={{
                  borderColor: 'rgba(255,149,0,0.55)',
                  color: '#ff9500',
                  fontFamily: 'var(--font-mono)',
                  fontSize: '0.7rem',
                }}
              >
                STALL RECOVERY (&gt;2s): {hudData.recoveringCars.join(', ')}
              </div>
            )}
          </div>

          {/* BOTTOM RIGHT: Compact Secondary Circuit Minimap */}
          <div className="ra-bottom-right">
            <div className="glass ra-hud-card ra-minimap-card">
              <div className="ra-label" style={{ marginBottom: 4 }}>
                Circuit Map
              </div>
              <canvas ref={minimapCanvasRef} width={156} height={112} className="ra-minimap-canvas" />
            </div>
          </div>
        </div>
      )}

      {/* Pre-Race Launch Overlay */}
      {raceState === 'pre' && (
        <div className="ra-pre-overlay">
          <div className="glass ra-pre-card">
            <div className="ra-label" style={{ color: 'var(--neon-blue)', fontSize: '0.7rem' }}>
              3D FORMULA 1 GRAND PRIX
            </div>
            <div className="ra-mono" style={{ fontSize: '0.78rem', color: '#e2e8f0' }}>
              Dual-Hand AR Virtual Wheel (Auto Throttle) · {opponentInfo.modelLabel}
            </div>
            <div className="ra-lap-picker">
              <span className="ra-mono" style={{ color: 'var(--text-muted)' }}>
                RACE DISTANCE:
              </span>
              {[1, 3, 5].map((laps) => (
                <button
                  key={laps}
                  className="ra-btn"
                  style={
                    totalLaps === laps
                      ? { borderColor: '#00ff88', color: '#00ff88', background: 'rgba(0,255,136,0.14)' }
                      : { opacity: 0.7 }
                  }
                  onClick={() => setTotalLaps(laps)}
                >
                  {laps} {laps === 1 ? 'LAP' : 'LAPS'}
                </button>
              ))}
            </div>
            <button
              className="race-start-btn"
              style={{ padding: '14px 44px', fontSize: '0.92rem' }}
              onClick={startRace}
            >
              START RACE
            </button>
          </div>
        </div>
      )}

      {raceState === 'countdown' && (
        <div className={`race-countdown ${countdown <= 0 ? 'go' : ''}`}>
          {countdown > 0 ? countdown : 'GO!'}
        </div>
      )}

      {raceState === 'finished' && (
        <div className="race-complete-overlay">
          <div className="race-complete-title">RACE COMPLETE</div>
          <div style={{ color: 'var(--text-muted)', fontFamily: 'var(--font-mono)' }}>
            {totalLaps} Laps · Total Time: {formatTime(hudData.raceTime)}
          </div>
          <button className="race-complete-btn" onClick={handleFinish}>
            VIEW ANALYTICS
          </button>
        </div>
      )}
    </div>
  )
}
