import { useState, useEffect, useRef, useMemo, useCallback } from 'react'
import {
  DT,
  MAX_SENSOR_RANGE,
  TRACK_WIDTH,
  getCurvature,
  initSimulation,
  simulationStep,
} from '../utils/sensorPhysics'
import {
  FEATURE_SPECS,
  GENOME_TIER_INFO,
  HIDDEN_NEURON_NAMES,
  SENSOR_SPECS,
  buildDecisionSnapshot,
  computeFitnessBreakdown,
  computeGenomeDiff,
  computeInputPerturbations,
  extractNetworkInspection,
  getSharedSimSnapshot,
  markXaiSourceOwner,
} from '../utils/xaiAdapter'
import { SensorRadarCanvas, PathDetectionCanvas } from './xai/SensorAndPathCanvases'
import NeuralNetworkLabCanvas from './xai/NeuralNetworkLabCanvas'
import { FitnessProgressionChart, SteeringResponseChart } from './xai/TelemetryCharts'
import './xai/explainableLab.css'

const MAX_REPLAY_FRAMES = 180

function bootstrapSimulation() {
  const shared = getSharedSimSnapshot()
  const syncedExternal = shared.sourceOwner === 'external' && Boolean(shared.state)
  let state = shared.state
  if (!state) {
    state = initSimulation(10)
    if (state.frame === 0) {
      state = simulationStep(state)
    }
    markXaiSourceOwner()
  } else if (state.frame === 0) {
    state = simulationStep(state)
    if (!syncedExternal) markXaiSourceOwner()
  }
  const targetCarId = getTargetCarId(state, null)
  return {
    state,
    syncedExternal,
    history: shared.generationHistory || [],
    initialSnap: buildDecisionSnapshot(state, targetCarId),
  }
}

function getTargetCarId(state, selectedCarId) {
  if (!state) return 0
  if (selectedCarId !== null && state.cars.some((c) => c.id === selectedCarId)) {
    return selectedCarId
  }
  return state.bestCarId ?? 0
}

function formatSigned(num, digits = 3) {
  if (!Number.isFinite(num)) return '0.000'
  return `${num >= 0 ? '+' : ''}${num.toFixed(digits)}`
}

export default function ExplainableAI() {
  const [bootData] = useState(bootstrapSimulation)

  const simStateRef = useRef(bootData.state)
  const [selectedCarId, setSelectedCarId] = useState(null) // null = Auto Best
  const selectedCarRef = useRef(null)
  useEffect(() => {
    selectedCarRef.current = selectedCarId
  }, [selectedCarId])

  const liveSnapshotRef = useRef(bootData.initialSnap)
  const replayBufferRef = useRef(bootData.initialSnap ? [bootData.initialSnap] : [])

  const [uiSnapshot, setUiSnapshot] = useState(bootData.initialSnap)
  const [fleetSummary, setFleetSummary] = useState(() =>
    bootData.state.cars.map((c) => ({
      id: c.id,
      status: c.status,
      progress: c.progress,
      fitness: c.fitness,
      isBest: c.id === bootData.state.bestCarId,
    }))
  )
  const [genHistory, setGenHistory] = useState(bootData.history)
  const [replayList, setReplayList] = useState(() =>
    bootData.initialSnap ? [bootData.initialSnap] : []
  )
  const [replayIndex, setReplayIndex] = useState(null) // null = live/latest
  const [isPlaying, setIsPlaying] = useState(!bootData.state.evaluated)
  const [isAutoEvolve, setIsAutoEvolve] = useState(false)
  const [simSpeed, setSimSpeed] = useState(1)
  const [isEvaluated, setIsEvaluated] = useState(Boolean(bootData.state.evaluated))
  const [pathViewMode, setPathViewMode] = useState('LOCAL') // 'LOCAL' | 'CIRCUIT'
  const [selectedNeuron, setSelectedNeuron] = useState({ layer: 1, index: 1 }) // Default: Boundary Awareness
  const syncSource = bootData.syncedExternal
    ? 'SYNCED FROM AI LEARNING'
    : 'LIVE SENSORPHYSICS ENGINE'

  const controlsRef = useRef({
    isPlaying,
    isAutoEvolve,
    simSpeed,
    replayIndex,
  })
  useEffect(() => {
    controlsRef.current = { isPlaying, isAutoEvolve, simSpeed, replayIndex }
  }, [isPlaying, isAutoEvolve, simSpeed, replayIndex])

  const pushReplayFrame = useCallback((snap) => {
    if (!snap) return
    const buf = replayBufferRef.current
    const last = buf[buf.length - 1]
    if (last && last.frame === snap.frame && last.carId === snap.carId) return
    buf.push(snap)
    if (buf.length > MAX_REPLAY_FRAMES) buf.shift()
  }, [])

  const syncUiFromState = useCallback(
    (state, forceRecord = false) => {
      const targetId = getTargetCarId(state, selectedCarRef.current)
      const snap = buildDecisionSnapshot(state, targetId)
      if (!snap) return
      if (forceRecord || state.frame % 3 === 0 || snap.eventTag) {
        pushReplayFrame(snap)
      }
      if (controlsRef.current.replayIndex === null) {
        liveSnapshotRef.current = snap
        setUiSnapshot(snap)
      }
      setFleetSummary(
        state.cars.map((c) => ({
          id: c.id,
          status: c.status,
          progress: c.progress,
          fitness: c.fitness,
          isBest: c.id === state.bestCarId,
        }))
      )
      setIsEvaluated(Boolean(state.evaluated))
      const shared = getSharedSimSnapshot()
      if (shared.generationHistory.length > 0 || state.generation === 0) {
        setGenHistory(shared.generationHistory)
      }
      setReplayList([...replayBufferRef.current])
    },
    [pushReplayFrame]
  )

  // Main Simulation Loop (single RAF updating physics & throttled React UI at ~15fps)
  useEffect(() => {
    let rafId
    let pendingNextGenTimer = null
    let lastUiUpdate = 0

    const loop = (now) => {
      const { isPlaying: playing, isAutoEvolve: autoGen, simSpeed: speedMul, replayIndex: repIdx } =
        controlsRef.current
      let state = simStateRef.current

      if (playing && repIdx === null && !state.evaluated) {
        for (let i = 0; i < speedMul; i++) {
          state = simulationStep(state)
          markXaiSourceOwner()
          if (state.frame % 3 === 0 || state.evaluated) {
            const targetId = getTargetCarId(state, selectedCarRef.current)
            const snap = buildDecisionSnapshot(state, targetId)
            if (snap) {
              liveSnapshotRef.current = snap
              if (state.frame % 3 === 0 || snap.eventTag) {
                pushReplayFrame(snap)
              }
            }
          }
          if (state.evaluated) break
        }
        simStateRef.current = state

        // Update liveSnapshotRef even on frames not divisible by 3 for 60fps canvases
        const targetId = getTargetCarId(state, selectedCarRef.current)
        const latestSnap = buildDecisionSnapshot(state, targetId)
        if (latestSnap) {
          liveSnapshotRef.current = latestSnap
        }

        if (now - lastUiUpdate > 66 || state.evaluated) {
          lastUiUpdate = now
          syncUiFromState(state, state.evaluated)
          if (state.evaluated && !autoGen) {
            setIsPlaying(false)
          }
        }
      }

      if (state.evaluated && autoGen && state.generation < 10 && !pendingNextGenTimer) {
        pendingNextGenTimer = setTimeout(() => {
          pendingNextGenTimer = null
          if (!controlsRef.current.isAutoEvolve) return
          const curr = simStateRef.current
          if (!curr.evaluated || curr.generation >= 10) return
          const genome = curr.stats?.bestGenome || null
          const nextGen = curr.generation + 1
          let nextState = initSimulation(10, genome)
          nextState.generation = nextGen
          nextState = simulationStep(nextState)
          markXaiSourceOwner()
          simStateRef.current = nextState
          replayBufferRef.current = []
          setReplayIndex(null)
          syncUiFromState(nextState, true)
          setIsPlaying(true)
        }, 1400)
      }

      rafId = requestAnimationFrame(loop)
    }

    rafId = requestAnimationFrame(loop)
    return () => {
      cancelAnimationFrame(rafId)
      if (pendingNextGenTimer) clearTimeout(pendingNextGenTimer)
    }
  }, [pushReplayFrame, syncUiFromState])

  // Sync displayed snapshot when scrubbing replay buffer
  const activeSnapshot = useMemo(() => {
    if (replayIndex !== null && replayList[replayIndex]) {
      return replayList[replayIndex]
    }
    return uiSnapshot
  }, [replayIndex, replayList, uiSnapshot])

  useEffect(() => {
    if (replayIndex !== null && replayList[replayIndex]) {
      liveSnapshotRef.current = replayList[replayIndex]
    } else if (!isPlaying && uiSnapshot) {
      liveSnapshotRef.current = uiSnapshot
    }
  }, [replayIndex, replayList, uiSnapshot, isPlaying])

  const handlePlayPause = () => {
    if (replayIndex !== null) {
      setReplayIndex(null)
    }
    if (simStateRef.current.evaluated) return
    setIsPlaying((p) => !p)
  }

  const handleStepFrame = () => {
    setIsPlaying(false)
    setReplayIndex(null)
    if (simStateRef.current.evaluated) return
    const next = simulationStep(simStateRef.current)
    markXaiSourceOwner()
    simStateRef.current = next
    syncUiFromState(next, true)
  }

  const handleNextGeneration = () => {
    const curr = simStateRef.current
    if (!curr.evaluated || curr.generation >= 10) return
    const genome = curr.stats?.bestGenome || null
    const nextGen = curr.generation + 1
    let next = initSimulation(10, genome)
    next.generation = nextGen
    next = simulationStep(next)
    simStateRef.current = next
    replayBufferRef.current = []
    setReplayIndex(null)
    syncUiFromState(next, true)
    setIsPlaying(true)
  }

  const handleReset = () => {
    setIsPlaying(false)
    setIsAutoEvolve(false)
    let next = initSimulation(10, null)
    next = simulationStep(next)
    markXaiSourceOwner()
    simStateRef.current = next
    replayBufferRef.current = []
    setReplayIndex(null)
    syncUiFromState(next, true)
  }

  const handleSelectAgent = (val) => {
    const nextId = val === 'BEST' ? null : Number(val)
    setSelectedCarId(nextId)
    selectedCarRef.current = nextId
    replayBufferRef.current = []
    setReplayIndex(null)
    syncUiFromState(simStateRef.current, true)
  }

  // Analytical computations derived cleanly from activeSnapshot (never duplicated simulation)
  const nnInspection = useMemo(
    () =>
      activeSnapshot
        ? extractNetworkInspection(
            activeSnapshot.network,
            activeSnapshot.inputs,
            activeSnapshot.hidden,
            activeSnapshot.outputs
          )
        : null,
    [activeSnapshot]
  )

  const perturbations = useMemo(
    () =>
      activeSnapshot?.network
        ? computeInputPerturbations(activeSnapshot.network, activeSnapshot.inputs, 0.1)
        : [],
    [activeSnapshot]
  )

  const fitnessBreakdown = useMemo(
    () => (activeSnapshot ? computeFitnessBreakdown(activeSnapshot, activeSnapshot.frame) : null),
    [activeSnapshot]
  )

  const genomeDiff = useMemo(
    () =>
      activeSnapshot?.network
        ? computeGenomeDiff(activeSnapshot.network.weights, activeSnapshot.parentEliteGenome)
        : null,
    [activeSnapshot]
  )

  const lookaheadCurvatures = useMemo(() => {
    if (!activeSnapshot) return []
    return [0, 0.015, 0.035, 0.06].map((offset) => ({
      offsetLabel: offset === 0 ? 'NOW' : `+${(offset * 100).toFixed(1)}%`,
      k: getCurvature(activeSnapshot.progress + offset),
    }))
  }, [activeSnapshot])

  const eventEntries = useMemo(
    () =>
      replayList
        .map((snap, idx) => ({ snap, idx }))
        .filter((item) => item.snap.eventTag !== null)
        .slice(-24)
        .reverse(),
    [replayList]
  )

  if (!activeSnapshot) {
    return <div className="xai-lab">Initializing simulation telemetry...</div>
  }

  const sensors = activeSnapshot.sensors
  const leftProximity = Math.min(sensors[1], sensors[3])
  const centerProximity = sensors[0]
  const rightProximity = Math.min(sensors[2], sensors[4])
  const steerLeft = activeSnapshot.outputs[0]
  const steerRight = activeSnapshot.outputs[1]
  const throttle = activeSnapshot.outputs[2]
  const brake = activeSnapshot.outputs[3]
  const rawSteer = activeSnapshot.rawSteer
  const steerLag = rawSteer - activeSnapshot.steerAngle
  const steerRate = activeSnapshot.steerAngle * Math.min(1.0, activeSnapshot.speed / 20) * 1.5
  const inertiaDrift =
    -Math.sign(activeSnapshot.curvature) *
    Math.min(1.2, Math.pow(activeSnapshot.speed / 80, 2) * Math.abs(activeSnapshot.curvature) * 0.02)
  const curbSafeHalf = TRACK_WIDTH - 2
  const leftCurbMargin = curbSafeHalf - activeSnapshot.cte
  const rightCurbMargin = curbSafeHalf + activeSnapshot.cte

  const tierInfo = GENOME_TIER_INFO(
    activeSnapshot.carId,
    Boolean(activeSnapshot.parentEliteGenome)
  )

  // Selected neuron detail object
  const inspectedNeuron =
    nnInspection?.layers?.[selectedNeuron.layer]?.[selectedNeuron.index] ||
    nnInspection?.layers?.[1]?.[0]

  // Causal explanation grounded in live numbers
  const minRayIdx = sensors.reduce(
    (best, val, idx, arr) => (val < arr[best] ? idx : best),
    0
  )
  const peakHiddenIdx = activeSnapshot.hidden.reduce(
    (best, val, idx, arr) => (Math.abs(val) > Math.abs(arr[best]) ? idx : best),
    0
  )
  const steerDirLabel =
    Math.abs(rawSteer) < 0.04 ? 'STRAIGHT' : rawSteer < 0 ? 'LEFT' : 'RIGHT'
  const prevGenEntry = genHistory.find((g) => g.generation === activeSnapshot.generation - 1)
  const liveBestFit = activeSnapshot.stats?.bestFitness
  const genDeltaFitness =
    prevGenEntry && Number.isFinite(liveBestFit)
      ? liveBestFit - prevGenEntry.bestFitness
      : null

  const sortedPerturbations = [...perturbations].sort((a, b) => b.absImpact - a.absImpact)

  return (
    <div className="xai-lab">
      {/* 1. SYSTEM STATUS, CONTROLS & DECISION REPLAY INSPECTOR */}
      <section className="glass xai-topbar">
        <div className="xai-topbar-main">
          <div className="xai-brand-block">
            <div className="xai-eyebrow">
              <span>AUTONOMOUS DRIVING INTELLIGENCE & EXPLAINABILITY LAB</span>
              <span className="xai-badge xai-badge--cyan">{syncSource}</span>
              {replayIndex !== null ? (
                <span className="xai-badge xai-badge--replay">
                  REPLAY · FRAME #{activeSnapshot.frame}
                </span>
              ) : isPlaying ? (
                <span className="xai-badge xai-badge--live">LIVE INFERENCE</span>
              ) : (
                <span className="xai-badge xai-badge--paused">
                  {isEvaluated ? 'GENERATION EVALUATED' : 'PAUSED INSPECTOR'}
                </span>
              )}
            </div>
            <h1 className="xai-title">
              NEURALDRIVE F1 · REAL-TIME COGNITIVE & PHYSICS TELEMETRY
            </h1>
          </div>

          <div className="xai-controls-row">
            <button
              className={`xai-btn ${isPlaying && replayIndex === null ? 'xai-btn--red' : 'xai-btn--green'}`}
              onClick={handlePlayPause}
              disabled={isEvaluated && replayIndex === null}
            >
              {isPlaying && replayIndex === null ? 'PAUSE' : 'PLAY'}
            </button>
            <button
              className="xai-btn"
              onClick={handleStepFrame}
              disabled={isEvaluated}
              title="Advance simulation by 1 physics frame (1/60s)"
            >
              STEP +1 FRAME
            </button>
            <button
              className={`xai-btn ${isEvaluated && activeSnapshot.generation < 10 ? 'xai-btn--active' : ''}`}
              onClick={handleNextGeneration}
              disabled={!isEvaluated || activeSnapshot.generation >= 10}
            >
              NEXT GEN
            </button>
            <button
              className={`xai-btn ${isAutoEvolve ? 'xai-btn--active' : ''}`}
              onClick={() => setIsAutoEvolve((v) => !v)}
            >
              AUTO EVOLVE {isAutoEvolve ? 'ON' : 'OFF'}
            </button>
            <button className="xai-btn" onClick={handleReset}>
              RESET GEN 0
            </button>

            <div style={{ display: 'flex', gap: 4 }}>
              {[1, 2, 4].map((spd) => (
                <button
                  key={spd}
                  className={`xai-btn ${simSpeed === spd ? 'xai-btn--active' : ''}`}
                  onClick={() => setSimSpeed(spd)}
                  style={{ padding: '7px 9px' }}
                >
                  {spd}x
                </button>
              ))}
            </div>

            <select
              className="xai-select"
              value={selectedCarId === null ? 'BEST' : String(selectedCarId)}
              onChange={(e) => handleSelectAgent(e.target.value)}
              aria-label="Inspect Agent"
            >
              <option value="BEST">
                AUTO BEST (Agent #{fleetSummary.find((c) => c.isBest)?.id ?? 0} ★)
              </option>
              {fleetSummary.map((c) => (
                <option key={c.id} value={String(c.id)}>
                  Agent #{c.id} {c.isBest ? '★ ' : ''}· {c.status} ({(c.progress * 100).toFixed(0)}%)
                </option>
              ))}
            </select>
          </div>
        </div>

        <div className="xai-status-strip">
          <div className="xai-stat-cell">
            <div className="xai-stat-label">Generation / Cap</div>
            <div className="xai-stat-value" style={{ color: 'var(--neon-blue)' }}>
              G{activeSnapshot.generation} / 10 · {activeSnapshot.maxAllowedSpeed} km/h
            </div>
          </div>
          <div className="xai-stat-cell">
            <div className="xai-stat-label">Frame / Sim Time</div>
            <div className="xai-stat-value">
              #{activeSnapshot.frame} · {(activeSnapshot.frame * DT).toFixed(2)}s
            </div>
          </div>
          <div className="xai-stat-cell">
            <div className="xai-stat-label">Inspected Agent</div>
            <div className="xai-stat-value" style={{ color: 'var(--neon-green)' }}>
              #{activeSnapshot.carId} · {activeSnapshot.status}
            </div>
          </div>
          <div className="xai-stat-cell">
            <div className="xai-stat-label">Mutation Tier</div>
            <div className="xai-stat-value" style={{ fontSize: '0.82rem' }}>
              {tierInfo.tier}
            </div>
          </div>
          <div className="xai-stat-cell">
            <div className="xai-stat-label">Lap Progress</div>
            <div className="xai-stat-value">
              {(activeSnapshot.progress * 100).toFixed(1)}% ({activeSnapshot.distanceTravelled.toFixed(0)} px)
            </div>
          </div>
          <div className="xai-stat-cell">
            <div className="xai-stat-label">Agent Fitness</div>
            <div className="xai-stat-value" style={{ color: 'var(--neon-orange)' }}>
              {activeSnapshot.fitness.toFixed(0)}
            </div>
          </div>
        </div>

        {/* Lightweight Decision Replay Scrubber */}
        <div className="xai-replay-bar">
          <span className="xai-stat-label" style={{ minWidth: 145 }}>
            DECISION REPLAY ({replayList.length} SNAPSHOTS):
          </span>
          <input
            type="range"
            className="xai-replay-slider"
            min={0}
            max={Math.max(0, replayList.length - 1)}
            value={replayIndex !== null ? replayIndex : Math.max(0, replayList.length - 1)}
            onChange={(e) => {
              setIsPlaying(false)
              setReplayIndex(Number(e.target.value))
            }}
          />
          <span style={{ fontFamily: 'var(--font-mono)', fontSize: '0.72rem', color: '#ccc' }}>
            {replayIndex !== null
              ? `Inspecting #${activeSnapshot.frame}`
              : `Live (#${activeSnapshot.frame})`}
          </span>
          {replayIndex !== null && (
            <button
              className="xai-btn xai-btn--active"
              onClick={() => setReplayIndex(null)}
            >
              RETURN TO LIVE
            </button>
          )}
        </div>
      </section>

      {/* ROW 1: MODULE 01 (SENSORS) + MODULE 02 (PATH & TRACK DETECTION) */}
      <div className="xai-grid-2">
        {/* MODULE 01 */}
        <section className="glass xai-module">
          <div className="xai-module-head">
            <div>
              <div className="xai-module-kicker">MODULE 01 · PERCEPTION</div>
              <h2 className="xai-module-title">Environmental Sensor Intelligence</h2>
              <p className="xai-module-sub">
                Live 5-ray 180° geometric raycasts against static track boundaries
              </p>
            </div>
            <span className="xai-badge xai-badge--cyan">RANGE: {MAX_SENSOR_RANGE} PX</span>
          </div>

          <div className="xai-canvas-box" style={{ height: 260 }}>
            <SensorRadarCanvas
              snapshot={activeSnapshot}
              liveSnapshotRef={liveSnapshotRef}
              isPlaying={isPlaying && replayIndex === null}
            />
          </div>

          <div className="xai-proximity-row">
            {[
              { label: 'Left Proximity (min L, FL)', val: leftProximity },
              { label: 'Center Front (0°)', val: centerProximity },
              { label: 'Right Proximity (min R, FR)', val: rightProximity },
            ].map((p) => {
              const pct = Math.max(0, Math.min(100, (p.val / MAX_SENSOR_RANGE) * 100))
              const color =
                pct > 60 ? 'var(--neon-green)' : pct >= 25 ? '#ffd600' : 'var(--neon-red)'
              return (
                <div key={p.label} className="xai-mini-card">
                  <div className="xai-stat-label">{p.label}</div>
                  <div style={{ display: 'flex', justifyContent: 'space-between', margin: '4px 0' }}>
                    <span style={{ fontFamily: 'var(--font-display)', fontSize: '0.92rem', color }}>
                      {p.val.toFixed(1)} px
                    </span>
                    <span style={{ fontFamily: 'var(--font-mono)', fontSize: '0.68rem', color: '#888' }}>
                      {pct.toFixed(0)}%
                    </span>
                  </div>
                  <div className="xai-bar-track">
                    <div className="xai-bar-fill" style={{ width: `${pct}%`, background: color }} />
                  </div>
                </div>
              )
            })}
          </div>

          <table className="xai-table">
            <thead>
              <tr>
                <th>Ray</th>
                <th>Angle</th>
                <th>Distance</th>
                <th>Norm</th>
                <th>Track-Edge Detection</th>
              </tr>
            </thead>
            <tbody>
              {SENSOR_SPECS.map((spec) => {
                const d = sensors[spec.index] ?? MAX_SENSOR_RANGE
                const hit = d < MAX_SENSOR_RANGE - 0.5
                return (
                  <tr key={spec.key}>
                    <td style={{ color: '#fff', fontWeight: 600 }}>{spec.label}</td>
                    <td>{spec.angleDeg}° ({spec.angleRad.toFixed(2)} rad)</td>
                    <td style={{ color: hit ? '#00d4ff' : '#888' }}>{d.toFixed(2)} px</td>
                    <td>{(d / MAX_SENSOR_RANGE).toFixed(3)}</td>
                    <td style={{ color: hit ? 'var(--neon-green)' : 'var(--text-muted)' }}>
                      {hit ? 'BOUNDARY HIT' : 'MAX RANGE CLEAR'}
                    </td>
                  </tr>
                )
              })}
            </tbody>
          </table>

          <div className="xai-note">
            Sensing Mechanism: <code>castSensor()</code> casts 5 2D geometric rays against{' '}
            <code>TRACK_BOUNDARIES</code>. No camera, LiDAR, or moving obstacles exist in{' '}
            <code>sensorPhysics.js</code>.
          </div>
        </section>

        {/* MODULE 02 */}
        <section className="glass xai-module">
          <div className="xai-module-head">
            <div>
              <div className="xai-module-kicker">MODULE 02 · SPATIAL GEOMETRY</div>
              <h2 className="xai-module-title">Path & Track Detection</h2>
              <p className="xai-module-sub">
                Spline boundaries, navigable corridor, actual trail vs predicted kinematic path
              </p>
            </div>
            <div style={{ display: 'flex', gap: 6 }}>
              {['LOCAL', 'CIRCUIT'].map((mode) => (
                <button
                  key={mode}
                  className={`xai-btn ${pathViewMode === mode ? 'xai-btn--active' : ''}`}
                  onClick={() => setPathViewMode(mode)}
                  style={{ padding: '5px 10px', fontSize: '0.66rem' }}
                >
                  {mode === 'LOCAL' ? 'LOOKAHEAD ZOOM' : 'FULL CIRCUIT'}
                </button>
              ))}
            </div>
          </div>

          <div className="xai-canvas-box" style={{ height: 260 }}>
            <PathDetectionCanvas
              snapshot={activeSnapshot}
              liveSnapshotRef={liveSnapshotRef}
              isPlaying={isPlaying && replayIndex === null}
              viewMode={pathViewMode}
            />
          </div>

          <div className="xai-proximity-row">
            <div className="xai-mini-card">
              <div className="xai-stat-label">Track Curvature</div>
              <div className="xai-stat-value" style={{ fontSize: '0.9rem', color: 'var(--neon-blue)' }}>
                {formatSigned(activeSnapshot.curvature, 2)} rad/u
              </div>
              <div style={{ fontFamily: 'var(--font-mono)', fontSize: '0.65rem', color: '#888' }}>
                {Math.abs(activeSnapshot.curvature) < 0.25
                  ? 'STRAIGHT SEGMENT'
                  : activeSnapshot.curvature > 0
                    ? 'RIGHT BEND (+κ)'
                    : 'LEFT BEND (-κ)'}
              </div>
            </div>
            <div className="xai-mini-card">
              <div className="xai-stat-label">Cross-Track Error</div>
              <div
                className="xai-stat-value"
                style={{
                  fontSize: '0.9rem',
                  color: Math.abs(activeSnapshot.cte) > 10 ? 'var(--neon-red)' : '#fff',
                }}
              >
                {formatSigned(activeSnapshot.cte, 2)} px
              </div>
              <div style={{ fontFamily: 'var(--font-mono)', fontSize: '0.65rem', color: '#888' }}>
                Curb Margin L:{leftCurbMargin.toFixed(1)} / R:{rightCurbMargin.toFixed(1)} px
              </div>
            </div>
            <div className="xai-mini-card">
              <div className="xai-stat-label">Navigable Width & Obstacles</div>
              <div className="xai-stat-value" style={{ fontSize: '0.9rem', color: 'var(--neon-green)' }}>
                ±{curbSafeHalf} px Safe
              </div>
              <div style={{ fontFamily: 'var(--font-mono)', fontSize: '0.65rem', color: '#888' }}>
                Obstacles: Static Track Walls Only
              </div>
            </div>
          </div>

          <div className="xai-mini-card">
            <div className="xai-stat-label" style={{ marginBottom: 6 }}>
              UPCOMING TRACK GEOMETRY (SPLINE CURVATURE LOOKAHEAD)
            </div>
            <div style={{ display: 'grid', gridTemplateColumns: 'repeat(4, 1fr)', gap: 8 }}>
              {lookaheadCurvatures.map((lk) => (
                <div
                  key={lk.offsetLabel}
                  style={{
                    background: 'rgba(255,255,255,0.03)',
                    borderRadius: 6,
                    padding: '6px 8px',
                    fontFamily: 'var(--font-mono)',
                    fontSize: '0.7rem',
                  }}
                >
                  <div style={{ color: 'var(--text-muted)', fontSize: '0.62rem' }}>
                    {lk.offsetLabel}
                  </div>
                  <div style={{ color: Math.abs(lk.k) > 1 ? '#ff9500' : '#00d4ff', fontWeight: 700 }}>
                    {formatSigned(lk.k, 2)}
                  </div>
                </div>
              ))}
            </div>
          </div>

          <div className="xai-note">
            Distinction: Cyan solid path shows recorded vehicle positions (<code>car.trail</code>).
            Green dashed path is a real-time 45-frame forward kinematic rollout using{' '}
            <code>sensorPhysics.js</code> steering, drag, and curvature inertia equations.
          </div>
        </section>
      </div>

      {/* MODULE 03: FEATURE EXTRACTION */}
      <section className="glass xai-module">
        <div className="xai-module-head">
          <div>
            <div className="xai-module-kicker">MODULE 03 · FEATURE ENGINEERING</div>
            <h2 className="xai-module-title">
              Feature Extraction: Physical Observations → 7D Neural Input Vector
            </h2>
            <p className="xai-module-sub">
              Exact normalization pipeline executed prior to <code>network.forward(inputs)</code>
            </p>
          </div>
          <span className="xai-badge xai-badge--cyan">
            INPUT DIMENSIONS: {activeSnapshot.inputs.length} · FLOAT32
          </span>
        </div>

        <div className="xai-feature-grid">
          {FEATURE_SPECS.map((f) => {
            const normVal = activeSnapshot.inputs[f.index] ?? 0
            let rawDisplay = ''
            if (f.index < 5) rawDisplay = `${(sensors[f.index] ?? 0).toFixed(1)} ${f.rawUnit}`
            else if (f.index === 5) rawDisplay = `${activeSnapshot.speed.toFixed(1)} ${f.rawUnit}`
            else rawDisplay = `${activeSnapshot.curvature.toFixed(2)} ${f.rawUnit}`

            const isSigned = f.index === 6
            const signedPct = Math.min(50, Math.abs(normVal) * 50)

            return (
              <div key={f.index} className="xai-feature-card">
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                  <span style={{ fontFamily: 'var(--font-mono)', fontSize: '0.68rem', color: 'var(--neon-blue)' }}>
                    x[{f.index}] · {f.name}
                  </span>
                </div>
                <div style={{ fontFamily: 'var(--font-mono)', fontSize: '0.72rem', color: '#bbb' }}>
                  {rawDisplay} <span style={{ color: '#666' }}>→</span>{' '}
                  <strong style={{ color: '#fff' }}>{normVal.toFixed(3)}</strong>
                </div>
                {isSigned ? (
                  <div className="xai-signed-track">
                    <div className="xai-signed-center" />
                    <div
                      className="xai-signed-fill"
                      style={{
                        left: normVal >= 0 ? '50%' : `${50 - signedPct}%`,
                        width: `${signedPct}%`,
                        background: normVal >= 0 ? 'var(--neon-blue)' : 'var(--neon-orange)',
                      }}
                    />
                  </div>
                ) : (
                  <div className="xai-bar-track">
                    <div
                      className="xai-bar-fill"
                      style={{
                        width: `${Math.max(0, Math.min(100, normVal * 100))}%`,
                        background: 'linear-gradient(90deg, var(--neon-blue), var(--neon-green))',
                      }}
                    />
                  </div>
                )}
                <div style={{ fontFamily: 'var(--font-mono)', fontSize: '0.62rem', color: 'var(--text-muted)' }}>
                  <code>{f.formula}</code> · {f.desc}
                </div>
              </div>
            )
          })}
        </div>

        <div className="xai-chain-box">
          <strong>Live Neural Input Vector:</strong>{' '}
          <code>
            [{activeSnapshot.inputs.map((v) => v.toFixed(3)).join(', ')}]
          </code>
        </div>
      </section>

      {/* MODULE 04: NEURAL NETWORK VISUALIZER (CENTERPIECE) */}
      <section className="glass xai-module xai-module--centerpiece">
        <div className="xai-module-head">
          <div>
            <div className="xai-module-kicker">MODULE 04 · COGNITIVE ARCHITECTURE (CENTERPIECE)</div>
            <h2 className="xai-module-title">
              Interactive Neural Network Visualizer (7 → 4 → 4 Real Genome)
            </h2>
            <p className="xai-module-sub">
              Live activations, biases, synaptic weights, and signal propagation of Agent #{activeSnapshot.carId}
            </p>
          </div>
          <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
            <span className="xai-badge xai-badge--cyan">
              {nnInspection?.totalWeights ?? 44} WEIGHTS · {nnInspection?.totalBiases ?? 8} BIASES ·{' '}
              {nnInspection?.totalParameters ?? 52} PARAMS
            </span>
            <span className="xai-badge xai-badge--live">HIDDEN: TANH · OUTPUT: SIGMOID</span>
          </div>
        </div>

        <div className="xai-grid-nn">
          <div className="xai-canvas-box" style={{ height: 420 }}>
            <NeuralNetworkLabCanvas
              snapshot={activeSnapshot}
              liveSnapshotRef={liveSnapshotRef}
              isPlaying={isPlaying && replayIndex === null}
              selectedNeuron={selectedNeuron}
              onSelectNeuron={setSelectedNeuron}
            />
          </div>

          {/* Interactive Neuron Inspector Side Panel */}
          <div className="xai-inspector-panel">
            <div>
              <div className="xai-stat-label">SELECT NEURON TO INSPECT</div>
              <div className="xai-neuron-pills" style={{ marginTop: 6 }}>
                {[0, 1, 2].map((lIdx) =>
                  (nnInspection?.layers?.[lIdx] || []).map((n) => {
                    const active =
                      selectedNeuron.layer === lIdx && selectedNeuron.index === n.index
                    const shortLabel =
                      lIdx === 0 ? `I${n.index}` : lIdx === 1 ? `H${n.index}` : `O${n.index}`
                    return (
                      <button
                        key={`${lIdx}-${n.index}`}
                        className={`xai-neuron-pill ${active ? 'active' : ''}`}
                        onClick={() => setSelectedNeuron({ layer: lIdx, index: n.index })}
                        title={n.name}
                      >
                        {shortLabel}
                      </button>
                    )
                  })
                )}
              </div>
            </div>

            {inspectedNeuron && (
              <>
                <div className="xai-mini-card">
                  <div className="xai-stat-label">
                    {inspectedNeuron.layer === 0
                      ? 'INPUT NODE'
                      : inspectedNeuron.layer === 1
                        ? 'HIDDEN NEURON (TANH)'
                        : 'OUTPUT NEURON (SIGMOID)'}
                  </div>
                  <div
                    style={{
                      fontFamily: 'var(--font-display)',
                      fontSize: '0.98rem',
                      color: '#fff',
                      marginTop: 3,
                    }}
                  >
                    {inspectedNeuron.name}
                  </div>
                  <div
                    style={{
                      display: 'grid',
                      gridTemplateColumns: 'repeat(3, 1fr)',
                      gap: 8,
                      marginTop: 8,
                      fontFamily: 'var(--font-mono)',
                      fontSize: '0.72rem',
                    }}
                  >
                    <div>
                      <div style={{ color: 'var(--text-muted)', fontSize: '0.6rem' }}>BIAS b</div>
                      <div style={{ color: '#fff' }}>
                        {inspectedNeuron.bias === null
                          ? 'N/A'
                          : formatSigned(inspectedNeuron.bias, 4)}
                      </div>
                    </div>
                    <div>
                      <div style={{ color: 'var(--text-muted)', fontSize: '0.6rem' }}>PRE-ACT z</div>
                      <div style={{ color: 'var(--neon-blue)' }}>
                        {formatSigned(inspectedNeuron.preActivation, 4)}
                      </div>
                    </div>
                    <div>
                      <div style={{ color: 'var(--text-muted)', fontSize: '0.6rem' }}>OUTPUT a</div>
                      <div
                        style={{
                          color:
                            inspectedNeuron.activation >= 0
                              ? 'var(--neon-green)'
                              : 'var(--neon-orange)',
                          fontWeight: 700,
                        }}
                      >
                        {formatSigned(inspectedNeuron.activation, 4)}
                      </div>
                    </div>
                  </div>
                </div>

                {inspectedNeuron.incoming.length > 0 && (
                  <div>
                    <div className="xai-stat-label" style={{ marginBottom: 6 }}>
                      INCOMING WEIGHTED SIGNALS (x · w)
                    </div>
                    <div className="xai-synapse-list">
                      {[...inspectedNeuron.incoming]
                        .sort((a, b) => Math.abs(b.contribution) - Math.abs(a.contribution))
                        .map((syn) => (
                          <div key={syn.fromIndex} className="xai-synapse-row">
                            <span style={{ color: '#ddd' }}>{syn.fromName}</span>
                            <span style={{ color: '#888' }}>x={syn.inputVal.toFixed(2)}</span>
                            <span
                              style={{
                                color: syn.weight >= 0 ? 'var(--neon-blue)' : 'var(--neon-red)',
                              }}
                            >
                              w={formatSigned(syn.weight, 2)}
                            </span>
                            <span
                              style={{
                                textAlign: 'right',
                                fontWeight: 700,
                                color:
                                  syn.contribution >= 0 ? 'var(--neon-green)' : 'var(--neon-orange)',
                              }}
                            >
                              {formatSigned(syn.contribution, 3)}
                            </span>
                          </div>
                        ))}
                    </div>
                  </div>
                )}

                {inspectedNeuron.outgoing && inspectedNeuron.outgoing.length > 0 && (
                  <div>
                    <div className="xai-stat-label" style={{ marginBottom: 6 }}>
                      OUTGOING SYNAPSES (a · w)
                    </div>
                    <div className="xai-synapse-list">
                      {inspectedNeuron.outgoing.map((out) => (
                        <div key={out.toIndex} className="xai-synapse-row">
                          <span style={{ color: '#ddd' }}>→ {out.toName}</span>
                          <span style={{ color: '#888' }}>a={inspectedNeuron.activation.toFixed(2)}</span>
                          <span
                            style={{
                              color: out.weight >= 0 ? 'var(--neon-blue)' : 'var(--neon-red)',
                            }}
                          >
                            w={formatSigned(out.weight, 2)}
                          </span>
                          <span
                            style={{
                              textAlign: 'right',
                              fontWeight: 700,
                              color: out.signal >= 0 ? 'var(--neon-green)' : 'var(--neon-orange)',
                            }}
                          >
                            {formatSigned(out.signal, 3)}
                          </span>
                        </div>
                      ))}
                    </div>
                  </div>
                )}
              </>
            )}
          </div>
        </div>
      </section>

      {/* ROW 4: MODULE 05 (DECISION & CONTROL) + MODULE 06 (VEHICLE PHYSICS RESPONSE) */}
      <div className="xai-grid-2">
        {/* MODULE 05 */}
        <section className="glass xai-module">
          <div className="xai-module-head">
            <div>
              <div className="xai-module-kicker">MODULE 05 · CONTROL MAPPING</div>
              <h2 className="xai-module-title">Decision & Control Intelligence</h2>
              <p className="xai-module-sub">
                How sigmoid outputs translate to steering, throttle, brake, and input sensitivity
              </p>
            </div>
            <span className="xai-badge xai-badge--live">
              CMD: {steerDirLabel} ({Math.abs(rawSteer * 100).toFixed(0)}%)
            </span>
          </div>

          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(2, 1fr)', gap: 10 }}>
            {[
              { name: 'Steer Left (Out 0)', val: steerLeft, color: 'var(--neon-blue)' },
              { name: 'Steer Right (Out 1)', val: steerRight, color: 'var(--neon-blue)' },
              { name: `Throttle (Out 2 · +${(throttle * 140).toFixed(0)} px/s²)`, val: throttle, color: 'var(--neon-green)' },
              {
                name: `Brake (Out 3 · -${(activeSnapshot.speed > 5 ? brake * 90 : 0).toFixed(0)} px/s²)`,
                val: brake,
                color: 'var(--neon-red)',
              },
            ].map((ctl) => (
              <div key={ctl.name} className="xai-mini-card">
                <div className="xai-stat-label">{ctl.name}</div>
                <div style={{ display: 'flex', justifyContent: 'space-between', margin: '4px 0' }}>
                  <strong style={{ fontFamily: 'var(--font-display)', fontSize: '0.95rem' }}>
                    {(ctl.val * 100).toFixed(1)}%
                  </strong>
                  <span style={{ fontFamily: 'var(--font-mono)', fontSize: '0.7rem', color: '#888' }}>
                    σ={ctl.val.toFixed(3)}
                  </span>
                </div>
                <div className="xai-bar-track">
                  <div
                    className="xai-bar-fill"
                    style={{ width: `${ctl.val * 100}%`, background: ctl.color }}
                  />
                </div>
              </div>
            ))}
          </div>

          <div className="xai-chain-box">
            <strong>Causal Decision Trace:</strong> Closest ray{' '}
            <code>{SENSOR_SPECS[minRayIdx]?.label}</code> ({sensors[minRayIdx].toFixed(1)}px) +
            curvature ({formatSigned(activeSnapshot.curvature, 2)}) drive peak hidden unit{' '}
            <code>{HIDDEN_NEURON_NAMES[peakHiddenIdx]}</code> (
            {formatSigned(activeSnapshot.hidden[peakHiddenIdx], 2)}) → Output yields{' '}
            <code>rawSteer = {formatSigned(rawSteer, 3)}</code> ({steerDirLabel}), Throttle{' '}
            <code>{(throttle * 100).toFixed(0)}%</code>, Brake{' '}
            <code>{(brake * 100).toFixed(0)}%</code>
            {activeSnapshot.speed < 15 && brake < 0.2 ? ' (+20 idle creep active)' : ''}.
          </div>

          <div>
            <div
              style={{
                display: 'flex',
                justifyContent: 'space-between',
                alignItems: 'center',
                marginBottom: 8,
              }}
            >
              <span className="xai-stat-label">
                CONTROLLED INPUT PERTURBATION (+0.10 Δ ON ACTUAL NETWORK.FORWARD)
              </span>
              <span style={{ fontFamily: 'var(--font-mono)', fontSize: '0.62rem', color: '#888' }}>
                Local sensitivity (not SHAP/LIME)
              </span>
            </div>

            <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
              {sortedPerturbations.map((p) => {
                const steerBarPct = Math.min(50, Math.abs(p.steerSensitivity) * 280)
                return (
                  <div
                    key={p.index}
                    style={{
                      display: 'grid',
                      gridTemplateColumns: '130px 1fr 78px 78px',
                      gap: 8,
                      alignItems: 'center',
                      fontFamily: 'var(--font-mono)',
                      fontSize: '0.7rem',
                    }}
                  >
                    <span style={{ color: '#ddd' }}>{p.name}</span>
                    <div className="xai-signed-track">
                      <div className="xai-signed-center" />
                      <div
                        className="xai-signed-fill"
                        style={{
                          left: p.steerSensitivity >= 0 ? '50%' : `${50 - steerBarPct}%`,
                          width: `${steerBarPct}%`,
                          background:
                            p.steerSensitivity >= 0 ? 'var(--neon-blue)' : 'var(--neon-orange)',
                        }}
                      />
                    </div>
                    <span style={{ textAlign: 'right', color: '#00d4ff' }}>
                      ΔSt {formatSigned(p.steerSensitivity, 3)}
                    </span>
                    <span style={{ textAlign: 'right', color: 'var(--neon-green)' }}>
                      ΔTh {formatSigned(p.throttleSensitivity, 3)}
                    </span>
                  </div>
                )
              })}
            </div>
          </div>
        </section>

        {/* MODULE 06 */}
        <section className="glass xai-module">
          <div className="xai-module-head">
            <div>
              <div className="xai-module-kicker">MODULE 06 · DYNAMICS & ACTUATION</div>
              <h2 className="xai-module-title">Vehicle Physics & Path Response</h2>
              <p className="xai-module-sub">
                Real kinematics, actuator lag, cornering inertia drift, and boundary safety
              </p>
            </div>
            <span
              className={`xai-badge ${
                activeSnapshot.crashed
                  ? 'xai-badge--danger'
                  : activeSnapshot.status === 'COMPLETED'
                    ? 'xai-badge--live'
                    : 'xai-badge--cyan'
              }`}
            >
              COLLISIONS: {activeSnapshot.collisions} · STALL: {activeSnapshot.stallFrames}/300
            </span>
          </div>

          <div
            style={{
              display: 'grid',
              gridTemplateColumns: 'repeat(3, minmax(0, 1fr))',
              gap: 10,
            }}
          >
            <div className="xai-mini-card">
              <div className="xai-stat-label">Speed / Gen Cap</div>
              <div className="xai-stat-value">
                {activeSnapshot.speed.toFixed(1)}{' '}
                <span style={{ fontSize: '0.68rem', color: '#888' }}>
                  / {activeSnapshot.maxAllowedSpeed}
                </span>
              </div>
              <div style={{ fontFamily: 'var(--font-mono)', fontSize: '0.64rem', color: '#888' }}>
                Aero Drag: ×0.995/frame
              </div>
            </div>

            <div className="xai-mini-card">
              <div className="xai-stat-label">Cmd vs Actual Steer</div>
              <div className="xai-stat-value" style={{ fontSize: '0.88rem' }}>
                {formatSigned(rawSteer, 2)} → {formatSigned(activeSnapshot.steerAngle, 2)}
              </div>
              <div
                style={{
                  fontFamily: 'var(--font-mono)',
                  fontSize: '0.64rem',
                  color: Math.abs(steerLag) > 0.15 ? '#ff9500' : '#00d4ff',
                }}
              >
                Actuator Lag Δ: {formatSigned(steerLag, 3)}
              </div>
            </div>

            <div className="xai-mini-card">
              <div className="xai-stat-label">World Pos & Heading</div>
              <div className="xai-stat-value" style={{ fontSize: '0.86rem' }}>
                ({activeSnapshot.carX.toFixed(0)}, {activeSnapshot.carY.toFixed(0)})
              </div>
              <div style={{ fontFamily: 'var(--font-mono)', fontSize: '0.64rem', color: '#888' }}>
                ψ = {((activeSnapshot.heading * 180) / Math.PI).toFixed(1)}°
              </div>
            </div>

            <div className="xai-mini-card">
              <div className="xai-stat-label">Lateral Steering Rate</div>
              <div className="xai-stat-value" style={{ fontSize: '0.9rem', color: 'var(--neon-blue)' }}>
                {formatSigned(steerRate, 3)}
              </div>
            </div>

            <div className="xai-mini-card">
              <div className="xai-stat-label">Inertia Drift (v²·κ)</div>
              <div className="xai-stat-value" style={{ fontSize: '0.9rem', color: 'var(--neon-orange)' }}>
                {formatSigned(inertiaDrift, 3)}
              </div>
            </div>

            <div className="xai-mini-card">
              <div className="xai-stat-label">Track Departure</div>
              <div
                className="xai-stat-value"
                style={{
                  fontSize: '0.9rem',
                  color:
                    Math.abs(activeSnapshot.cte) >= curbSafeHalf
                      ? 'var(--neon-red)'
                      : 'var(--neon-green)',
                }}
              >
                {Math.abs(activeSnapshot.cte) >= curbSafeHalf ? 'CURB BREACH' : 'ON TRACK'}
              </div>
            </div>
          </div>

          <div className="xai-canvas-box" style={{ height: 170 }}>
            <SteeringResponseChart frames={replayList} activeFrame={activeSnapshot.frame} />
          </div>

          <div className="xai-note">
            Physics Integration: Steering actuator tracks neural command via{' '}
            <code>steerAngle += (rawSteer - steerAngle) · 6·DT</code>, while cornering speed creates
            lateral drift opposing curve direction. Curb collision triggers at{' '}
            <code>|cte| ≥ {curbSafeHalf} px</code>.
          </div>
        </section>
      </div>

      {/* ROW 5: MODULE 07 (TRAINING & GENETIC EVOLUTION) + EVENT HISTORY */}
      <div className="xai-grid-2">
        <section className="glass xai-module">
          <div className="xai-module-head">
            <div>
              <div className="xai-module-kicker">MODULE 07 · EVOLUTIONARY OPTIMIZATION</div>
              <h2 className="xai-module-title">Training & Genetic Evolution</h2>
              <p className="xai-module-sub">
                Training-time elitist Gaussian mutation across 10 agents (distinct from real-time inference)
              </p>
            </div>
            <span className="xai-badge xai-badge--cyan">POPULATION: 10 AGENTS</span>
          </div>

          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(4, minmax(0, 1fr))', gap: 10 }}>
            <div className="xai-mini-card">
              <div className="xai-stat-label">Best Fitness (Gen)</div>
              <div className="xai-stat-value" style={{ color: 'var(--neon-blue)' }}>
                {Number.isFinite(liveBestFit) ? liveBestFit.toFixed(0) : '--'}
              </div>
            </div>
            <div className="xai-mini-card">
              <div className="xai-stat-label">Avg Fitness (Gen)</div>
              <div className="xai-stat-value" style={{ color: 'var(--neon-orange)' }}>
                {Number.isFinite(activeSnapshot.stats?.avgFitness)
                  ? activeSnapshot.stats.avgFitness.toFixed(0)
                  : '--'}
              </div>
            </div>
            <div className="xai-mini-card">
              <div className="xai-stat-label">Gen Improvement Δ</div>
              <div
                className="xai-stat-value"
                style={{
                  color:
                    genDeltaFitness === null
                      ? '#888'
                      : genDeltaFitness >= 0
                        ? 'var(--neon-green)'
                        : 'var(--neon-red)',
                }}
              >
                {genDeltaFitness === null ? 'GEN 0 BASE' : formatSigned(genDeltaFitness, 0)}
              </div>
            </div>
            <div className="xai-mini-card">
              <div className="xai-stat-label">Fleet Breakdown</div>
              <div style={{ fontFamily: 'var(--font-mono)', fontSize: '0.76rem', marginTop: 4 }}>
                <span style={{ color: 'var(--neon-green)' }}>
                  {activeSnapshot.stats?.activeAgents ?? 0}A
                </span>{' '}
                /{' '}
                <span style={{ color: 'var(--neon-blue)' }}>
                  {activeSnapshot.stats?.completedAgents ?? 0}F
                </span>{' '}
                /{' '}
                <span style={{ color: 'var(--neon-red)' }}>
                  {activeSnapshot.stats?.crashedAgents ?? 0}C
                </span>{' '}
                /{' '}
                <span style={{ color: 'var(--neon-orange)' }}>
                  {activeSnapshot.stats?.failedAgents ?? 0}S
                </span>
              </div>
            </div>
          </div>

          <div className="xai-canvas-box" style={{ height: 175 }}>
            <FitnessProgressionChart
              history={genHistory}
              currentGen={activeSnapshot.generation}
              currentStats={activeSnapshot.stats}
            />
          </div>

          {/* 52-Parameter Genome Mutation Map */}
          <div className="xai-mini-card">
            <div
              style={{
                display: 'flex',
                justifyContent: 'space-between',
                flexWrap: 'wrap',
                gap: 8,
                marginBottom: 8,
              }}
            >
              <span className="xai-stat-label">
                GENOME WEIGHT MAP (52 PARAMS) · AGENT #{activeSnapshot.carId} ({tierInfo.tier})
              </span>
              <span style={{ fontFamily: 'var(--font-mono)', fontSize: '0.68rem', color: '#bbb' }}>
                {activeSnapshot.parentEliteGenome
                  ? `Mutated vs Parent Elite: ${genomeDiff?.mutatedCount ?? 0}/52 · L2 Δ=${genomeDiff?.l2Distance.toFixed(2) ?? '0.00'}`
                  : 'Gen 0 Initial Weights (No Parent Elite Yet)'}
              </span>
            </div>

            <div className="xai-genome-grid">
              {Array.from(activeSnapshot.network?.weights || []).map((w, idx) => {
                const delta = genomeDiff?.deltas?.[idx] ?? 0
                const mutated = Math.abs(delta) > 1e-6
                const intensity = Math.min(0.85, 0.15 + Math.abs(w) * 0.45)
                const bg =
                  w >= 0
                    ? `rgba(0, 212, 255, ${intensity.toFixed(2)})`
                    : `rgba(255, 45, 85, ${intensity.toFixed(2)})`
                return (
                  <div
                    key={idx}
                    className="xai-genome-cell"
                    style={{
                      background: bg,
                      borderColor: mutated ? '#ffd600' : 'rgba(255,255,255,0.06)',
                    }}
                    title={`Param[${idx}] = ${w.toFixed(4)} (Δ from parent elite: ${formatSigned(delta, 4)})`}
                  >
                    {w.toFixed(1)}
                  </div>
                )
              })}
            </div>

            <div
              style={{
                fontFamily: 'var(--font-mono)',
                fontSize: '0.65rem',
                color: 'var(--text-muted)',
                marginTop: 7,
              }}
            >
              Operators in <code>initSimulation()</code>: Agent 0 = Elite Clone (0% mut), 1–3 =
              15%/σ0.15, 4–7 = 30%/σ0.35, 8–9 = 50%/σ0.60. <strong>Crossover: Not Implemented</strong>{' '}
              (asexual elitist Gaussian mutation). Gold border = mutated vs parent elite.
            </div>
          </div>

          {fitnessBreakdown && (
            <div className="xai-chain-box">
              <strong>Agent #{activeSnapshot.carId} Fitness Terms:</strong> Lap{' '}
              <code>+{fitnessBreakdown.lapScore.toFixed(0)}</code> · Dist{' '}
              <code>+{fitnessBreakdown.distanceScore.toFixed(0)}</code> · Pace{' '}
              <code>+{fitnessBreakdown.paceScore.toFixed(0)}</code> · Centering{' '}
              <code>+{fitnessBreakdown.centeringScore.toFixed(0)}</code>
              {fitnessBreakdown.completedBonus > 0 && (
                <>
                  {' '}
                  · Complete <code>+{fitnessBreakdown.completedBonus.toFixed(0)}</code>
                </>
              )}
              {fitnessBreakdown.penalty !== 0 && (
                <>
                  {' '}
                  · Penalty{' '}
                  <code style={{ color: 'var(--neon-red)' }}>{fitnessBreakdown.penalty}</code>
                </>
              )}{' '}
              = <strong>{fitnessBreakdown.total.toFixed(0)}</strong>
            </div>
          )}
        </section>

        {/* DECISION EVENT HISTORY & MODULE CONNECTIONS */}
        <section className="glass xai-module">
          <div className="xai-module-head">
            <div>
              <div className="xai-module-kicker">INTERACTIVE DECISION INSPECTOR</div>
              <h2 className="xai-module-title">Captured Event History & State Jump</h2>
              <p className="xai-module-sub">
                Click any captured event snapshot to freeze all 7 modules at that exact decision frame
              </p>
            </div>
            <span className="xai-badge xai-badge--replay">{eventEntries.length} EVENTS</span>
          </div>

          <div className="xai-events-list">
            {eventEntries.length === 0 ? (
              <div className="xai-note">
                No notable events captured yet in the buffer (events trigger on boundary proximity
                &lt; 30px, sharp corners, high steering, collisions, stalls, or lap completion).
              </div>
            ) : (
              eventEntries.map(({ snap, idx }) => {
                const isSelected = replayIndex === idx
                const tagColor =
                  snap.eventTag === 'COLLISION' || snap.eventTag === 'STALL_FAIL'
                    ? 'var(--neon-red)'
                    : snap.eventTag === 'LAP_COMPLETE'
                      ? 'var(--neon-green)'
                      : snap.eventTag === 'BOUNDARY_PROXIMITY'
                        ? '#ffd600'
                        : 'var(--neon-blue)'
                return (
                  <button
                    key={`${snap.frame}-${snap.carId}`}
                    className="xai-event-row"
                    style={
                      isSelected
                        ? { borderColor: 'var(--neon-purple)', background: 'rgba(191, 90, 242, 0.14)' }
                        : undefined
                    }
                    onClick={() => {
                      setIsPlaying(false)
                      setReplayIndex(idx)
                    }}
                  >
                    <span>
                      <strong style={{ color: tagColor }}>{snap.eventTag}</strong> · Frame #
                      {snap.frame} (G{snap.generation})
                    </span>
                    <span>
                      v={snap.speed.toFixed(0)} · steer={formatSigned(snap.rawSteer, 2)} · minRay=
                      {Math.min(...snap.sensors).toFixed(0)}px
                    </span>
                  </button>
                )
              })
            )}
          </div>

          <div className="xai-mini-card">
            <div className="xai-stat-label" style={{ marginBottom: 6 }}>
              FLEET SNAPSHOT (GEN {activeSnapshot.generation})
            </div>
            <div style={{ display: 'flex', flexDirection: 'column', gap: 4, maxHeight: 165, overflowY: 'auto' }}>
              {fleetSummary.map((c) => {
                const isInspected = activeSnapshot.carId === c.id
                return (
                  <div
                    key={c.id}
                    onClick={() => handleSelectAgent(String(c.id))}
                    style={{
                      display: 'grid',
                      gridTemplateColumns: '1fr 90px 60px 70px',
                      fontFamily: 'var(--font-mono)',
                      fontSize: '0.72rem',
                      padding: '5px 8px',
                      borderRadius: 6,
                      cursor: 'pointer',
                      background: isInspected ? 'rgba(0,212,255,0.12)' : 'rgba(255,255,255,0.02)',
                      border: isInspected
                        ? '1px solid rgba(0,212,255,0.4)'
                        : '1px solid transparent',
                      color:
                        c.status === 'CRASHED'
                          ? 'var(--neon-red)'
                          : c.status === 'COMPLETED'
                            ? 'var(--neon-green)'
                            : c.status === 'FAILED'
                              ? 'var(--neon-orange)'
                              : '#d1d5db',
                    }}
                  >
                    <span>
                      Agent #{c.id} {c.isBest ? '★' : ''}
                    </span>
                    <span>{c.status}</span>
                    <span>{(c.progress * 100).toFixed(0)}%</span>
                    <span style={{ textAlign: 'right' }}>{c.fitness.toFixed(0)}</span>
                  </div>
                )
              })}
            </div>
          </div>

          <div className="xai-note">
            <strong>Cross-Module Connection:</strong> Runs directly on{' '}
            <code>src/utils/sensorPhysics.js</code> (shared with <em>AI Learning</em>). Note:{' '}
            <em>Training Center</em> uses an independent deterministic epoch heuristic (no NN
            weights) and remains untouched.
          </div>
        </section>
      </div>
    </div>
  )
}
