import {
  DT,
  MAX_SENSOR_RANGE,
  MAX_SPEED,
  TRACK_LENGTH_PX,
  TRACK_WIDTH,
  getCurvature,
  getTrackState,
} from './sensorPhysics.js'

export const SENSOR_SPECS = [
  { index: 0, key: 'front', label: 'Front', short: 'F', angleRad: 0, angleDeg: 0, side: 'CENTER' },
  { index: 1, key: 'frontLeft', label: 'Front-Left', short: 'FL', angleRad: -Math.PI / 4, angleDeg: -45, side: 'LEFT' },
  { index: 2, key: 'frontRight', label: 'Front-Right', short: 'FR', angleRad: Math.PI / 4, angleDeg: 45, side: 'RIGHT' },
  { index: 3, key: 'left', label: 'Left', short: 'L', angleRad: -Math.PI / 2, angleDeg: -90, side: 'LEFT' },
  { index: 4, key: 'right', label: 'Right', short: 'R', angleRad: Math.PI / 2, angleDeg: 90, side: 'RIGHT' },
]

export const FEATURE_SPECS = [
  { index: 0, name: 'Front Raycast', rawUnit: 'px', formula: 'sensors[0] / 120', desc: 'Forward distance to track boundary (0°)' },
  { index: 1, name: 'Front-Left Raycast', rawUnit: 'px', formula: 'sensors[1] / 120', desc: 'Forward-left distance to boundary (-45°)' },
  { index: 2, name: 'Front-Right Raycast', rawUnit: 'px', formula: 'sensors[2] / 120', desc: 'Forward-right distance to boundary (+45°)' },
  { index: 3, name: 'Left Raycast', rawUnit: 'px', formula: 'sensors[3] / 120', desc: 'Lateral left distance to boundary (-90°)' },
  { index: 4, name: 'Right Raycast', rawUnit: 'px', formula: 'sensors[4] / 120', desc: 'Lateral right distance to boundary (+90°)' },
  { index: 5, name: 'Vehicle Speed', rawUnit: 'km/h', formula: 'speed / 200', desc: 'Longitudinal speed normalized by MAX_SPEED' },
  { index: 6, name: 'Track Curvature', rawUnit: 'rad/u', formula: 'curvature * 0.1', desc: 'Signed spline heading rate scaled by 0.1' },
]

export const HIDDEN_NEURON_NAMES = [
  'Feature Extraction',
  'Boundary Awareness',
  'Path Planning',
  'Speed Control',
]

export const OUTPUT_NEURON_NAMES = [
  'Steer Left',
  'Steer Right',
  'Throttle',
  'Brake',
]

export const GENOME_TIER_INFO = (agentId, hasParentGenome) => {
  if (!hasParentGenome) {
    return { tier: 'Random Init', rate: '—', strength: 'Gaussian Xavier-like' }
  }
  if (agentId === 0) return { tier: 'Elite Clone', rate: '0%', strength: '0.00 (Exact)' }
  if (agentId <= 3) return { tier: 'Fine-Tune Mutation', rate: '15%', strength: 'σ = 0.15' }
  if (agentId <= 7) return { tier: 'Moderate Exploration', rate: '30%', strength: 'σ = 0.35' }
  return { tier: 'Broad Exploration', rate: '50%', strength: 'σ = 0.60' }
}

// Lightweight shared simulation adapter (populated passively by sensorPhysics)
const adapterStore = {
  latestState: null,
  lastEvaluatedGenKey: null,
  generationHistory: [],
  sourceOwner: null, // 'external' (AI Learning) | 'xai'
}

export function markXaiSourceOwner() {
  adapterStore.sourceOwner = 'xai'
}

export function publishSimState(state, origin) {
  if (!state) return
  adapterStore.latestState = state
  adapterStore.sourceOwner = 'external'

  if (origin === 'init' && !state.bestGenome) {
    adapterStore.generationHistory = []
    adapterStore.lastEvaluatedGenKey = null
    return
  }

  if (origin === 'step' && state.evaluated && state.stats) {
    const gen = state.generation
    const existingIdx = adapterStore.generationHistory.findIndex((g) => g.generation === gen)
    const entry = {
      generation: gen,
      frame: state.stats.frame,
      bestFitness: state.stats.bestFitness,
      avgFitness: state.stats.avgFitness,
      worstFitness: state.stats.worstFitness,
      completedAgents: state.stats.completedAgents,
      crashedAgents: state.stats.crashedAgents,
      failedAgents: state.stats.failedAgents,
      bestCarId: state.bestCarId,
      bestGenome: state.stats.bestGenome ? new Float32Array(state.stats.bestGenome) : null,
    }
    if (existingIdx >= 0) {
      adapterStore.generationHistory[existingIdx] = entry
    } else {
      adapterStore.generationHistory.push(entry)
      adapterStore.generationHistory.sort((a, b) => a.generation - b.generation)
    }
    adapterStore.lastEvaluatedGenKey = `${gen}:${state.stats.frame}`
  }
}

export function getSharedSimSnapshot() {
  return {
    state: adapterStore.latestState,
    generationHistory: adapterStore.generationHistory.map((h) => ({ ...h })),
    sourceOwner: adapterStore.sourceOwner,
  }
}

export function getMaxAllowedSpeed(generation) {
  let maxAllowedSpeed = MAX_SPEED
  if (generation === 0) maxAllowedSpeed *= 0.35
  else if (generation <= 3) maxAllowedSpeed *= 0.55
  else if (generation <= 6) maxAllowedSpeed *= 0.75
  return maxAllowedSpeed
}

/**
 * Extracts exact biases, weights, pre-activation sums, and activations
 * matching NeuralNetwork.forward() in sensorPhysics.js without altering math.
 */
export function extractNetworkInspection(network, inputs, hidden, outputs) {
  if (!network || !network.weights) return null
  const weights = network.weights
  const inSize = network.inputSize || 7
  const hidSize = network.hiddenSize || 4
  const outSize = network.outputSize || 4

  const inp = inputs || new Array(inSize).fill(0)
  const hid = hidden || new Array(hidSize).fill(0)
  const out = outputs || new Array(outSize).fill(0)

  const hiddenNodes = []
  const inputToHiddenWeights = [] // [inIdx][hidIdx]
  for (let j = 0; j < inSize; j++) inputToHiddenWeights.push(new Array(hidSize).fill(0))

  let wIdx = 0
  for (let i = 0; i < hidSize; i++) {
    const bias = weights[wIdx++]
    let sum = bias
    const incoming = []
    for (let j = 0; j < inSize; j++) {
      const w = weights[wIdx++]
      const x = inp[j] || 0
      const contrib = x * w
      sum += contrib
      inputToHiddenWeights[j][i] = w
      incoming.push({
        fromLayer: 0,
        fromIndex: j,
        fromName: FEATURE_SPECS[j]?.name || `Input ${j}`,
        inputVal: x,
        weight: w,
        contribution: contrib,
      })
    }
    hiddenNodes.push({
      layer: 1,
      index: i,
      name: HIDDEN_NEURON_NAMES[i] || `Hidden ${i}`,
      activationFn: 'tanh',
      bias,
      preActivation: sum,
      activation: hid[i] ?? Math.tanh(sum),
      incoming,
    })
  }

  const outputNodes = []
  const hiddenToOutputWeights = [] // [hidIdx][outIdx]
  for (let j = 0; j < hidSize; j++) hiddenToOutputWeights.push(new Array(outSize).fill(0))

  for (let i = 0; i < outSize; i++) {
    const bias = weights[wIdx++]
    let sum = bias
    const incoming = []
    for (let j = 0; j < hidSize; j++) {
      const w = weights[wIdx++]
      const hVal = hid[j] || 0
      const contrib = hVal * w
      sum += contrib
      hiddenToOutputWeights[j][i] = w
      incoming.push({
        fromLayer: 1,
        fromIndex: j,
        fromName: HIDDEN_NEURON_NAMES[j] || `Hidden ${j}`,
        inputVal: hVal,
        weight: w,
        contribution: contrib,
      })
    }
    outputNodes.push({
      layer: 2,
      index: i,
      name: OUTPUT_NEURON_NAMES[i] || `Output ${i}`,
      activationFn: 'sigmoid',
      bias,
      preActivation: sum,
      activation: out[i] ?? 1 / (1 + Math.exp(-sum)),
      incoming,
    })
  }

  const inputNodes = FEATURE_SPECS.map((f, j) => ({
    layer: 0,
    index: j,
    name: f.name,
    activationFn: 'normalized',
    bias: null,
    preActivation: inp[j] || 0,
    activation: inp[j] || 0,
    incoming: [],
    outgoing: hiddenNodes.map((hn, hi) => ({
      toLayer: 1,
      toIndex: hi,
      toName: hn.name,
      weight: inputToHiddenWeights[j][hi],
      signal: (inp[j] || 0) * inputToHiddenWeights[j][hi],
    })),
  }))

  hiddenNodes.forEach((hn, hi) => {
    hn.outgoing = outputNodes.map((on, oi) => ({
      toLayer: 2,
      toIndex: oi,
      toName: on.name,
      weight: hiddenToOutputWeights[hi][oi],
      signal: hn.activation * hiddenToOutputWeights[hi][oi],
    }))
  })

  outputNodes.forEach((on) => {
    on.outgoing = []
  })

  return {
    layers: [inputNodes, hiddenNodes, outputNodes],
    totalParameters: weights.length,
    totalWeights: inSize * hidSize + hidSize * outSize,
    totalBiases: hidSize + outSize,
  }
}

/**
 * Controlled input perturbation analysis using actual NeuralNetwork.forward().
 * Measures local output sensitivity around current inputs (not SHAP/LIME).
 */
export function computeInputPerturbations(network, baseInputs, delta = 0.1) {
  if (!network || !baseInputs || baseInputs.length !== 7) return []
  const baseOut = network.forward(baseInputs).finalOutputs
  const baseSteer = baseOut[1] - baseOut[0]
  const baseThrottle = baseOut[2]
  const baseBrake = baseOut[3]

  return FEATURE_SPECS.map((spec, idx) => {
    const plusInputs = [...baseInputs]
    const minusInputs = [...baseInputs]
    if (idx < 6) {
      plusInputs[idx] = Math.min(1, plusInputs[idx] + delta)
      minusInputs[idx] = Math.max(0, minusInputs[idx] - delta)
    } else {
      plusInputs[idx] += delta
      minusInputs[idx] -= delta
    }

    const span = plusInputs[idx] - minusInputs[idx] || delta
    const outPlus = network.forward(plusInputs).finalOutputs
    const outMinus = network.forward(minusInputs).finalOutputs

    const steerPlus = outPlus[1] - outPlus[0]
    const steerMinus = outMinus[1] - outMinus[0]

    // Finite-difference sensitivity scaled to a standard +delta step
    const steerSlope = ((steerPlus - steerMinus) / span) * delta
    const throttleSlope = ((outPlus[2] - outMinus[2]) / span) * delta
    const brakeSlope = ((outPlus[3] - outMinus[3]) / span) * delta

    const forwardPlus = network.forward(plusInputs).finalOutputs
    const directSteerShift = (forwardPlus[1] - forwardPlus[0]) - baseSteer

    return {
      index: idx,
      name: spec.name,
      currentValue: baseInputs[idx],
      steerSensitivity: steerSlope,
      throttleSensitivity: throttleSlope,
      brakeSensitivity: brakeSlope,
      directSteerShift,
      absImpact: Math.abs(steerSlope) + Math.abs(throttleSlope) + Math.abs(brakeSlope),
      baseSteer,
      baseThrottle,
      baseBrake,
    }
  })
}

/**
 * Pure read-only kinematic rollout using the exact lateral/speed update equations
 * from sensorPhysics.js to distinguish predicted trajectory from actual trail.
 */
export function predictKinematicTrajectory(car, generation, steps = 45) {
  if (!car) return []
  let progress = car.progress
  let speed = car.speed
  let cte = car.cte
  let steerAngle = car.steerAngle
  const outputs = car.lastOutputs || [0, 0, 0.5, 0]
  const [steerLeft, steerRight, throttle, brake] = outputs
  const rawSteer = steerRight - steerLeft
  const maxAllowedSpeed = getMaxAllowedSpeed(generation)

  const points = []
  for (let k = 0; k < steps; k++) {
    const curvature = getCurvature(progress)
    steerAngle += (rawSteer - steerAngle) * Math.min(1, 6.0 * DT)
    steerAngle = Math.max(-1, Math.min(1, steerAngle))

    const driveAccel = throttle * 140
    const brakeDecel = speed > 5 ? brake * 90 : 0
    const idleRoll = speed < 15 && brake < 0.2 ? 20 : 0
    speed += (driveAccel - brakeDecel + idleRoll) * DT
    speed *= 0.995
    speed = Math.max(0, Math.min(speed, maxAllowedSpeed))

    const distanceStep = speed * DT
    progress = (progress + distanceStep / TRACK_LENGTH_PX) % 1.0

    const steeringRate = steerAngle * Math.min(1.0, speed / 20) * 1.5
    const inertiaDrift =
      -Math.sign(curvature) *
      Math.min(1.2, Math.pow(speed / 80, 2) * Math.abs(curvature) * 0.02)
    cte += (steeringRate + inertiaDrift) * DT * 20

    const clamped = Math.abs(cte) >= TRACK_WIDTH - 2
    if (clamped) {
      cte = Math.sign(cte) * (TRACK_WIDTH - 2)
    }

    const ts = getTrackState(progress)
    points.push({
      x: ts.pos.x + ts.normal.x * cte,
      y: ts.pos.y + ts.normal.y * cte,
      cte,
      speed,
      clamped,
    })

    if (clamped) break
  }
  return points
}

export function computeFitnessBreakdown(car, frame) {
  if (!car) return null
  const evalFrame = Math.max(0, frame - 1)
  const lapFraction = car.distanceTravelled / TRACK_LENGTH_PX
  const lapScore = lapFraction * 20000
  const distanceScore = car.distanceTravelled * 4.0
  const completedBonus =
    car.status === 'COMPLETED' || car.completed
      ? 30000 + Math.max(0, (4000 - evalFrame) * 5)
      : 0
  const liveTime = Math.max(0.2, (car.crashFrame || evalFrame) * DT)
  const avgSpeed = car.distanceTravelled / liveTime
  const paceScore = avgSpeed * 6.0
  const centeringScore = Math.max(0, 1 - Math.abs(car.cte) / TRACK_WIDTH) * 300
  const penalty =
    car.status === 'FAILED' ? -10000 : car.status === 'CRASHED' ? -400 : 0

  return {
    lapScore,
    distanceScore,
    completedBonus,
    paceScore,
    centeringScore,
    penalty,
    isFailedOverride: car.status === 'FAILED',
    total: car.fitness,
  }
}

export function computeGenomeDiff(activeWeights, parentEliteWeights) {
  if (!activeWeights) return null
  const len = activeWeights.length
  let l2 = 0
  let maxAbs = 0
  let mutatedCount = 0
  const deltas = new Array(len).fill(0)

  for (let i = 0; i < len; i++) {
    const d = parentEliteWeights ? activeWeights[i] - parentEliteWeights[i] : 0
    deltas[i] = d
    const absD = Math.abs(d)
    if (absD > 1e-6) mutatedCount++
    if (absD > maxAbs) maxAbs = absD
    l2 += d * d
  }

  return {
    l2Distance: Math.sqrt(l2),
    maxAbsDelta: maxAbs,
    mutatedCount,
    totalParams: len,
    deltas,
  }
}

export function buildDecisionSnapshot(state, carId) {
  if (!state || !state.cars || state.cars.length === 0) return null
  const car = state.cars.find((c) => c.id === carId) || state.cars[0]
  const curvature = getCurvature(car.progress)
  const ts = getTrackState(car.progress)
  const trackHeading = Math.atan2(ts.tangent.y, ts.tangent.x)
  const outputs = car.lastOutputs || [0, 0, 0, 0]
  const rawSteer = outputs[1] - outputs[0]

  const minSensor = Math.min(...(car.sensors || [MAX_SENSOR_RANGE]))
  let eventTag = null
  if (car.status === 'CRASHED') eventTag = 'COLLISION'
  else if (car.status === 'FAILED') eventTag = 'STALL_FAIL'
  else if (car.status === 'COMPLETED') eventTag = 'LAP_COMPLETE'
  else if (minSensor < 30) eventTag = 'BOUNDARY_PROXIMITY'
  else if (Math.abs(curvature) > 1.2) eventTag = 'SHARP_CORNER'
  else if (Math.abs(rawSteer) > 0.45) eventTag = 'HIGH_STEER'

  return {
    frame: state.frame,
    generation: state.generation,
    carId: car.id,
    isBest: car.id === state.bestCarId,
    status: car.status,
    carX: car.carX,
    carY: car.carY,
    heading: car.heading,
    trackHeading,
    progress: car.progress,
    cte: car.cte,
    speed: car.speed,
    steerAngle: car.steerAngle,
    rawSteer,
    curvature,
    distanceTravelled: car.distanceTravelled,
    collisions: car.collisions,
    lapCount: car.lapCount,
    stallFrames: car.stallFrames,
    crashFrame: car.crashFrame,
    crashed: car.crashed,
    completed: car.completed,
    fitness: car.fitness,
    sensors: [...(car.sensors || [0, 0, 0, 0, 0])],
    inputs: [...(car.lastInputs || [0, 0, 0, 0, 0, 0, 0])],
    hidden: [...(car.lastHidden || [0, 0, 0, 0])],
    outputs: [...outputs],
    trail: (car.trail || []).map((p) => ({ ...p })),
    network: car.network,
    parentEliteGenome: state.bestGenome || null,
    currentBestGenome: state.stats?.bestGenome || null,
    eventTag,
    maxAllowedSpeed: getMaxAllowedSpeed(state.generation),
    stats: state.stats
      ? {
          bestFitness: state.stats.bestFitness,
          avgFitness: state.stats.avgFitness,
          worstFitness: state.stats.worstFitness,
          activeAgents: state.stats.activeAgents,
          crashedAgents: state.stats.crashedAgents,
          completedAgents: state.stats.completedAgents,
          failedAgents: state.stats.failedAgents,
        }
      : null,
  }
}
