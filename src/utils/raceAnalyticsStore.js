import { TRACK_WIDTH, getCurvature } from './sensorPhysics.js'

export const RACE_START_LINE_PROGRESS = 0.08
export const TELEMETRY_BINS = 50
export const STEER_CORRECTION_DELTA = 0.08

// Precompute curvature profile and contiguous geometric corner zones strictly from TRACK_POINTS spline
export const CIRCUIT_CORNER_ZONES = (() => {
  const N = 200
  const raw = []
  let cur = null

  for (let i = 0; i < N; i++) {
    const pct = i / N
    const trackP = (RACE_START_LINE_PROGRESS + pct) % 1
    const k = getCurvature(trackP)
    const absK = Math.abs(k)

    if (absK >= 8.0) {
      if (!cur) {
        cur = { startPct: pct, endPct: pct, peakK: k, maxAbsK: absK }
      } else {
        cur.endPct = pct
        if (absK > cur.maxAbsK) {
          cur.maxAbsK = absK
          cur.peakK = k
        }
      }
    } else if (cur) {
      if (cur.endPct - cur.startPct >= 0.02) raw.push(cur)
      cur = null
    }
  }
  if (cur && cur.endPct - cur.startPct >= 0.02) raw.push(cur)

  // Merge adjacent chicanes separated by <= 2.5% of lap
  const merged = []
  for (const z of raw) {
    const prev = merged[merged.length - 1]
    if (prev && z.startPct - prev.endPct <= 0.025) {
      prev.endPct = z.endPct
      if (z.maxAbsK > prev.maxAbsK) {
        prev.maxAbsK = z.maxAbsK
        prev.peakK = z.peakK
      }
    } else {
      merged.push({ ...z })
    }
  }

  return merged.map((z, idx) => {
    const midPct = (z.startPct + z.endPct) * 0.5
    const sector = Math.min(3, Math.floor(midPct * 3) + 1)
    return {
      id: `C${idx + 1}`,
      sector,
      startPct: z.startPct,
      endPct: Math.min(0.999, z.endPct + 0.005),
      peakK: z.peakK,
      maxAbsK: z.maxAbsK,
      direction: z.peakK >= 0 ? 'RIGHT' : 'LEFT',
    }
  })
})()

export const TELEMETRY_BIN_CURVATURES = Array.from({ length: TELEMETRY_BINS }, (_, idx) => {
  const pct = (idx + 0.5) / TELEMETRY_BINS
  return getCurvature((RACE_START_LINE_PROGRESS + pct) % 1)
})

function lapFractionFromProgress(trackProgress) {
  return (((trackProgress - RACE_START_LINE_PROGRESS) % 1) + 1) % 1
}

function createEmptyBin() {
  return {
    count: 0,
    speedSum: 0,
    steerSum: 0,
    absSteerSum: 0,
    throttleSum: 0,
    brakeSum: 0,
    cteAbsSum: 0,
    boundaryHits: 0,
    nnCount: 0,
    inputsSum: [0, 0, 0, 0, 0, 0, 0],
    hiddenSum: [0, 0, 0, 0],
    outputsSum: [0, 0, 0, 0],
  }
}

function createCarTracker(car) {
  return {
    id: car.id,
    name: car.name,
    role: car.role,
    color: car.color,
    isPlayer: Boolean(car.isPlayer),
    frames: 0,
    topSpeed: 0,
    speedSum: 0,
    centeringSum: 0,
    throttleSum: 0,
    throttleFrames: 0,
    brakeSum: 0,
    brakeFrames: 0,
    brakePeak: 0,
    brakeEvents: 0,
    prevBraking: false,
    steerLeftSum: 0,
    steerLeftFrames: 0,
    steerRightSum: 0,
    steerRightFrames: 0,
    prevSteer: 0,
    steerDeltaSqSum: 0,
    steerCorrections: 0,
    boundaryDepartures: 0,
    prevCollided: false,
    // Sector & completed lap recording
    currentSector: 0, // 0 -> S1, 1 -> S2, 2 -> S3
    sectorStartTime: 0,
    pendingSectors: [null, null],
    completedLaps: [],
    // Per-corner telemetry accumulator
    corners: CIRCUIT_CORNER_ZONES.map(() => ({
      entrySpeeds: [],
      exitSpeeds: [],
      minSpeeds: [],
      durations: [],
      steerDeltaSqSum: 0,
      steerSamples: 0,
      centeringSum: 0,
      sampleFrames: 0,
      boundaryHits: 0,
      cleanPasses: 0,
      totalPasses: 0,
      active: null,
    })),
    // Aggregate corner vs straight counters
    cornerFrames: 0,
    cornerCenteringSum: 0,
    cornerBoundaryHits: 0,
    // 50 progress-aligned track bins (2% each)
    bins: Array.from({ length: TELEMETRY_BINS }, createEmptyBin),
  }
}

export function createRaceTelemetryRecorder(cars, totalLaps, opponentInfo = {}) {
  const byId = {}
  ;(cars || []).forEach((car) => {
    byId[car.id] = createCarTracker(car)
  })
  return {
    sessionId: `race_${Date.now()}`,
    startedAt: new Date().toISOString(),
    totalLaps,
    generation: opponentInfo.generation ?? 0,
    modelLabel: opponentInfo.modelLabel || 'GEN 0',
    byId,
  }
}

function finalizeCornerPass(cAcc, forceIncomplete = false) {
  const a = cAcc.active
  if (!a) return
  cAcc.active = null
  if (a.frames < 2) return
  cAcc.entrySpeeds.push(a.entrySpeed)
  cAcc.exitSpeeds.push(a.lastSpeed)
  cAcc.minSpeeds.push(a.minSpeed)
  cAcc.durations.push(a.duration)
  cAcc.totalPasses += 1
  if (!forceIncomplete && !a.hadIncident) {
    cAcc.cleanPasses += 1
  }
}

export function recordRaceTick(recorder, prevCars, nextCars, raceTime, dt) {
  if (!recorder || !Array.isArray(nextCars)) return

  for (let i = 0; i < nextCars.length; i++) {
    const car = nextCars[i]
    const prev = prevCars?.[i]
    const tr = recorder.byId[car.id]
    if (!tr || prev?.finishedRace) continue

    const isRecoveringReset = prev && car.recoveries > prev.recoveries
    const prevLap = prev?.lap ?? car.lap
    const lapCum = car.cumulativeProgress - car.lap
    const lapFrac = lapFractionFromProgress(car.progress)
    const speed = Number.isFinite(car.speed) ? car.speed : 0
    const steer = Number.isFinite(car.steerAngle) ? car.steerAngle : 0
    const rawOut = car.lastOutputs || [0, 0, car.isPlayer ? 1 : 0, 0]
    const throttle = car.isPlayer ? 1.0 : Math.max(0, Math.min(1, rawOut[2] ?? 0))
    const brake = car.isPlayer ? 0.0 : Math.max(0, Math.min(1, rawOut[3] ?? 0))

    tr.frames += 1
    tr.speedSum += speed
    if (speed > tr.topSpeed) tr.topSpeed = speed

    const centering = Math.max(0, 1 - Math.abs(car.cte || 0) / TRACK_WIDTH)
    tr.centeringSum += centering

    tr.throttleSum += throttle
    if (throttle > 0.1) tr.throttleFrames += 1

    if (!car.isPlayer) {
      tr.brakeSum += brake
      if (brake > 0.08) {
        tr.brakeFrames += 1
        if (!tr.prevBraking) tr.brakeEvents += 1
        tr.prevBraking = true
      } else {
        tr.prevBraking = false
      }
      if (brake > tr.brakePeak) tr.brakePeak = brake
    }

    if (steer < -0.04) {
      tr.steerLeftSum += Math.abs(steer)
      tr.steerLeftFrames += 1
    } else if (steer > 0.04) {
      tr.steerRightSum += Math.abs(steer)
      tr.steerRightFrames += 1
    }

    if (tr.frames > 1) {
      const steerStep = steer - tr.prevSteer
      tr.steerDeltaSqSum += steerStep * steerStep
      if (Math.abs(steerStep) >= STEER_CORRECTION_DELTA) {
        tr.steerCorrections += 1
      }
    }

    // Track boundary violations (separate from hard collisions in stepRaceCar and stall recoveries)
    const boundaryHitNow = Boolean(car.collided)
    if (boundaryHitNow && !tr.prevCollided && !isRecoveringReset) {
      tr.boundaryDepartures += 1
    }
    tr.prevCollided = boundaryHitNow

    // Sector timestamps and completed lap splits (strictly monotonic forward progression)
    if (car.lap > prevLap && car.lap <= recorder.totalLaps) {
      const lapSplit = car.lapTimes?.[car.lapTimes.length - 1]
      const s1 = tr.pendingSectors[0]
      const s2 = tr.pendingSectors[1]
      const s3 =
        s1 !== null && s2 !== null && typeof lapSplit === 'number'
          ? Math.max(0, lapSplit - s1 - s2)
          : Math.max(0, raceTime - tr.sectorStartTime)
      if (typeof lapSplit === 'number' && lapSplit > 0) {
        tr.completedLaps.push({
          lap: car.lap,
          time: lapSplit,
          s1: s1 !== null ? s1 : null,
          s2: s2 !== null ? s2 : null,
          s3: s1 !== null && s2 !== null ? s3 : null,
        })
      }
      tr.currentSector = 0
      tr.sectorStartTime = raceTime
      tr.pendingSectors = [null, null]
    } else if (!isRecoveringReset && car.lap < recorder.totalLaps && lapCum >= 0) {
      if (tr.currentSector === 0 && lapCum >= 1 / 3) {
        tr.pendingSectors[0] = Math.max(0, raceTime - tr.sectorStartTime)
        tr.sectorStartTime = raceTime
        tr.currentSector = 1
      } else if (tr.currentSector === 1 && lapCum >= 2 / 3) {
        tr.pendingSectors[1] = Math.max(0, raceTime - tr.sectorStartTime)
        tr.sectorStartTime = raceTime
        tr.currentSector = 2
      }
    }

    // Progress-aligned 50-bin profile
    const binIdx = Math.min(TELEMETRY_BINS - 1, Math.max(0, Math.floor(lapFrac * TELEMETRY_BINS)))
    const bin = tr.bins[binIdx]
    bin.count += 1
    bin.speedSum += speed
    bin.steerSum += steer
    bin.absSteerSum += Math.abs(steer)
    bin.throttleSum += throttle
    bin.brakeSum += brake
    bin.cteAbsSum += Math.abs(car.cte || 0)
    if (boundaryHitNow && !isRecoveringReset) bin.boundaryHits += 1

    if (!car.isPlayer && Array.isArray(car.lastInputs) && Array.isArray(car.lastHidden) && Array.isArray(car.lastOutputs)) {
      bin.nnCount += 1
      for (let k = 0; k < 7; k++) bin.inputsSum[k] += car.lastInputs[k] || 0
      for (let k = 0; k < 4; k++) bin.hiddenSum[k] += car.lastHidden[k] || 0
      for (let k = 0; k < 4; k++) bin.outputsSum[k] += car.lastOutputs[k] || 0
    }

    // Geometric Corner Zone telemetry
    let inAnyCorner = false
    for (let zIdx = 0; zIdx < CIRCUIT_CORNER_ZONES.length; zIdx++) {
      const z = CIRCUIT_CORNER_ZONES[zIdx]
      const cAcc = tr.corners[zIdx]
      const inside = !isRecoveringReset && lapFrac >= z.startPct && lapFrac <= z.endPct
      if (inside) {
        inAnyCorner = true
        cAcc.sampleFrames += 1
        cAcc.centeringSum += centering
        if (boundaryHitNow && !isRecoveringReset && !prev?.collided) {
          cAcc.boundaryHits += 1
        }
        if (cAcc.steerSamples > 0) {
          const sd = steer - tr.prevSteer
          cAcc.steerDeltaSqSum += sd * sd
        }
        cAcc.steerSamples += 1

        if (!cAcc.active) {
          cAcc.active = {
            entrySpeed: speed,
            minSpeed: speed,
            lastSpeed: speed,
            duration: dt,
            frames: 1,
            hadIncident: boundaryHitNow || Boolean(isRecoveringReset),
          }
        } else {
          cAcc.active.minSpeed = Math.min(cAcc.active.minSpeed, speed)
          cAcc.active.lastSpeed = speed
          cAcc.active.duration += dt
          cAcc.active.frames += 1
          if (boundaryHitNow || isRecoveringReset) {
            cAcc.active.hadIncident = true
          }
        }
      } else if (cAcc.active) {
        finalizeCornerPass(cAcc, isRecoveringReset)
      }
    }

    if (inAnyCorner) {
      tr.cornerFrames += 1
      tr.cornerCenteringSum += centering
      if (boundaryHitNow && !prev?.collided) tr.cornerBoundaryHits += 1
    }

    tr.prevSteer = steer
  }
}

function meanOrNull(arr) {
  if (!arr || arr.length === 0) return null
  return arr.reduce((a, b) => a + b, 0) / arr.length
}

function minOrNull(arr) {
  if (!arr || arr.length === 0) return null
  return Math.min(...arr)
}

function maxOrNull(arr) {
  if (!arr || arr.length === 0) return null
  return Math.max(...arr)
}

function stdDevOrNull(arr) {
  if (!arr || arr.length < 2) return null
  const mean = arr.reduce((a, b) => a + b, 0) / arr.length
  const variance = arr.reduce((sum, x) => sum + (x - mean) * (x - mean), 0) / arr.length
  return Math.sqrt(variance)
}

function summarizeCar(recorder, car) {
  const tr = recorder.byId[car.id]
  const frames = tr?.frames || 0
  const lapTimes = (tr?.completedLaps || []).map((l) => l.time)
  const completedCount = lapTimes.length
  const hasPartialLap = !car.finishedRace && car.cumulativeProgress > completedCount + 0.02

  const bestLapSec = minOrNull(lapTimes)
  const avgLapSec = meanOrNull(lapTimes)
  const slowestLapSec = maxOrNull(lapTimes)
  const lapStdDevSec = stdDevOrNull(lapTimes)
  const lapSpreadSec =
    bestLapSec !== null && slowestLapSec !== null ? slowestLapSec - bestLapSec : null

  const s1List = tr.completedLaps.map((l) => l.s1).filter((v) => typeof v === 'number')
  const s2List = tr.completedLaps.map((l) => l.s2).filter((v) => typeof v === 'number')
  const s3List = tr.completedLaps.map((l) => l.s3).filter((v) => typeof v === 'number')

  const bestLapRecord =
    bestLapSec !== null
      ? tr.completedLaps.reduce((best, cur) => (cur.time < best.time ? cur : best), tr.completedLaps[0])
      : null

  const avgSpeed = frames > 0 ? tr.speedSum / frames : null
  const topSpeed = frames > 0 ? tr.topSpeed : null

  // Steering smoothness in [0, 100] computed from frame-to-frame RMS steering rate (deg-normalized)
  const rmsSteerDelta = frames > 1 ? Math.sqrt(tr.steerDeltaSqSum / (frames - 1)) : null
  const steeringSmoothness =
    rmsSteerDelta !== null ? Math.max(0, Math.min(100, (1 - Math.min(1, rmsSteerDelta / 0.18)) * 100)) : null

  const cornerAccuracy =
    tr.cornerFrames > 0
      ? (tr.cornerCenteringSum / tr.cornerFrames) * 100
      : frames > 0
        ? (tr.centeringSum / frames) * 100
        : null

  const completionPct = Math.max(
    0,
    Math.min(100, ((car.cumulativeProgress || 0) / Math.max(1, recorder.totalLaps)) * 100)
  )

  // Consecutive lap variation deltas
  const consecutiveDeltas = []
  for (let i = 1; i < lapTimes.length; i++) {
    consecutiveDeltas.push(lapTimes[i] - lapTimes[i - 1])
  }

  // Per-corner breakdown
  const cornerZones = CIRCUIT_CORNER_ZONES.map((z, idx) => {
    const cAcc = tr.corners[idx]
    // Include active pass values if a driver didn't complete exiting before snapshot
    const entryVals = cAcc.entrySpeeds.length > 0 ? cAcc.entrySpeeds : cAcc.active ? [cAcc.active.entrySpeed] : []
    const exitVals = cAcc.exitSpeeds.length > 0 ? cAcc.exitSpeeds : []
    const minVals = cAcc.minSpeeds.length > 0 ? cAcc.minSpeeds : cAcc.active ? [cAcc.active.minSpeed] : []
    const durVals = cAcc.durations.length > 0 ? cAcc.durations : []
    const cornerRmsSteer =
      cAcc.steerSamples > 1 ? Math.sqrt(cAcc.steerDeltaSqSum / (cAcc.steerSamples - 1)) : null
    const steerStability =
      cornerRmsSteer !== null ? Math.max(0, Math.min(100, (1 - Math.min(1, cornerRmsSteer / 0.2)) * 100)) : null

    return {
      id: z.id,
      sector: z.sector,
      startPct: z.startPct,
      endPct: z.endPct,
      peakK: z.peakK,
      direction: z.direction,
      passes: cAcc.totalPasses,
      cleanPasses: cAcc.cleanPasses,
      boundaryHits: cAcc.boundaryHits,
      avgEntrySpeed: meanOrNull(entryVals),
      avgMinSpeed: meanOrNull(minVals),
      avgExitSpeed: meanOrNull(exitVals),
      avgDuration: meanOrNull(durVals),
      steerStability,
      centeringPct: cAcc.sampleFrames > 0 ? (cAcc.centeringSum / cAcc.sampleFrames) * 100 : null,
    }
  })

  const visitedEntries = cornerZones.map((c) => c.avgEntrySpeed).filter((v) => v !== null)
  const visitedExits = cornerZones.map((c) => c.avgExitSpeed).filter((v) => v !== null)

  // Braking efficiency metric (measurable for AI via active brake output vs speed drop; N/A for Human Auto-Throttle)
  const avgBrake = !car.isPlayer && frames > 0 ? tr.brakeSum / frames : null
  const brakeTimePct = !car.isPlayer && frames > 0 ? (tr.brakeFrames / frames) * 100 : null
  const brakeEfficiency =
    !car.isPlayer && frames > 0
      ? tr.brakeFrames > 0
        ? Math.max(0, Math.min(100, 100 - tr.cornerBoundaryHits * 8 - (car.collisions || 0) * 12)) *
          Math.min(1, Math.max(0.45, 1 - Math.max(0, (avgBrake || 0) - 0.35)))
        : null
      : null

  const progressProfile = tr.bins.map((b, binIdx) => {
    const n = b.count
    const nn = b.nnCount
    return {
      pct: Math.round(((binIdx + 0.5) / TELEMETRY_BINS) * 100),
      samples: n,
      curvature: TELEMETRY_BIN_CURVATURES[binIdx],
      speed: n > 0 ? b.speedSum / n : null,
      steer: n > 0 ? b.steerSum / n : null,
      absSteer: n > 0 ? b.absSteerSum / n : null,
      throttle: n > 0 ? b.throttleSum / n : null,
      brake: !car.isPlayer && n > 0 ? b.brakeSum / n : null,
      cteAbs: n > 0 ? b.cteAbsSum / n : null,
      boundaryHits: b.boundaryHits,
      inputs: !car.isPlayer && nn > 0 ? b.inputsSum.map((v) => v / nn) : null,
      hidden: !car.isPlayer && nn > 0 ? b.hiddenSum.map((v) => v / nn) : null,
      outputs: !car.isPlayer && nn > 0 ? b.outputsSum.map((v) => v / nn) : null,
    }
  })

  return {
    id: car.id,
    name: car.name,
    role: car.role,
    color: car.color,
    isPlayer: Boolean(car.isPlayer),
    hasNeuralNet: !car.isPlayer,
    finishedRace: Boolean(car.finishedRace),
    completedLapsCount: completedCount,
    hasPartialLap,
    completionPct,
    totalLapsScheduled: recorder.totalLaps,
    lapTimes,
    completedLaps: tr.completedLaps.map((l) => ({ ...l })),
    bestLapSec,
    avgLapSec,
    slowestLapSec,
    lapStdDevSec,
    lapSpreadSec,
    consecutiveDeltas,
    bestLapRecord,
    sectors: {
      best: bestLapRecord
        ? { s1: bestLapRecord.s1, s2: bestLapRecord.s2, s3: bestLapRecord.s3, total: bestLapRecord.time }
        : { s1: minOrNull(s1List), s2: minOrNull(s2List), s3: minOrNull(s3List), total: bestLapSec },
      avg: {
        s1: meanOrNull(s1List),
        s2: meanOrNull(s2List),
        s3: meanOrNull(s3List),
        total: avgLapSec,
      },
    },
    behaviour: {
      frames,
      avgSpeed,
      topSpeed,
      avgCornerEntrySpeed: meanOrNull(visitedEntries),
      avgCornerExitSpeed: meanOrNull(visitedExits),
      cornerAccuracy,
      steeringSmoothness,
      rmsSteerDelta,
      steerCorrections: tr.steerCorrections,
      steerLeftMean: tr.steerLeftFrames > 0 ? tr.steerLeftSum / tr.steerLeftFrames : frames > 0 ? 0 : null,
      steerRightMean: tr.steerRightFrames > 0 ? tr.steerRightSum / tr.steerRightFrames : frames > 0 ? 0 : null,
      steerLeftPct: frames > 0 ? (tr.steerLeftFrames / frames) * 100 : null,
      steerRightPct: frames > 0 ? (tr.steerRightFrames / frames) * 100 : null,
      avgThrottle: frames > 0 ? tr.throttleSum / frames : null,
      accelTimePct: frames > 0 ? (tr.throttleFrames / frames) * 100 : null,
      autoThrottle: Boolean(car.isPlayer),
      manualBrakeAvailable: !car.isPlayer,
      avgBrake,
      brakeTimePct,
      brakeEvents: !car.isPlayer ? tr.brakeEvents : null,
      brakePeak: !car.isPlayer && frames > 0 ? tr.brakePeak : null,
      brakeEfficiency,
    },
    incidents: {
      collisions: car.collisions || 0,
      recoveries: car.recoveries || 0,
      boundaryDepartures: tr.boundaryDepartures,
      completedLaps: completedCount,
      hasIncompleteLap: hasPartialLap,
      incidentsPerCompletedLap:
        completedCount > 0 ? ((car.collisions || 0) + (car.recoveries || 0)) / completedCount : null,
    },
    cornerZones,
    progressProfile,
  }
}

export function exportRaceSessionSnapshot(recorder, cars, raceTime, isComplete) {
  if (!recorder || !Array.isArray(cars)) return null
  return {
    sessionId: recorder.sessionId,
    startedAt: recorder.startedAt,
    updatedAt: new Date().toISOString(),
    isComplete: Boolean(isComplete),
    totalLaps: recorder.totalLaps,
    totalTimeSec: raceTime || 0,
    generation: recorder.generation ?? 0,
    modelLabel: recorder.modelLabel || 'GEN 0',
    circuitName: 'NeuralDrive F1 Circuit',
    cornerZones: CIRCUIT_CORNER_ZONES.map((z) => ({ ...z })),
    cars: cars.map((car) => summarizeCar(recorder, car)),
  }
}

// Isolated session store (strictly separate from training/XAI simulation state)
const raceStore = {
  completedSessions: [],
  liveSession: null,
  listeners: new Set(),
}

function notifyStore() {
  raceStore.listeners.forEach((fn) => {
    try {
      fn()
    } catch {
      // ignore subscriber failure
    }
  })
}

export function publishLiveRaceSession(session) {
  if (!session) return
  raceStore.liveSession = session
  notifyStore()
}

export function saveCompletedRaceSession(session) {
  if (!session) return
  const existsIdx = raceStore.completedSessions.findIndex((s) => s.sessionId === session.sessionId)
  if (existsIdx >= 0) {
    raceStore.completedSessions[existsIdx] = session
  } else {
    raceStore.completedSessions.unshift(session)
    if (raceStore.completedSessions.length > 8) raceStore.completedSessions.pop()
  }
  if (raceStore.liveSession?.sessionId === session.sessionId) {
    raceStore.liveSession = null
  }
  notifyStore()
}

export function getAnalyticsStoreSnapshot() {
  return {
    completedSessions: raceStore.completedSessions,
    liveSession: raceStore.liveSession,
  }
}

export function subscribeAnalyticsStore(listener) {
  raceStore.listeners.add(listener)
  return () => raceStore.listeners.delete(listener)
}
