import { useEffect, useRef } from 'react'
import {
  MAX_SENSOR_RANGE,
  TRACK_BOUNDARIES,
  TRACK_POINTS,
  TRACK_WIDTH,
  getTrackState,
} from '../../utils/sensorPhysics'
import { SENSOR_SPECS, predictKinematicTrajectory } from '../../utils/xaiAdapter'

function getRayColor(normDist) {
  if (normDist > 0.6) return { stroke: 'rgba(0, 255, 136, 0.9)', solid: '#00ff88' }
  if (normDist >= 0.25) return { stroke: 'rgba(255, 214, 0, 0.92)', solid: '#ffd600' }
  return { stroke: 'rgba(255, 45, 85, 0.95)', solid: '#ff2d55' }
}

function drawEgoSensorRadar(canvas, snap) {
  if (!canvas || !snap) return
  const rect = canvas.getBoundingClientRect()
  if (rect.width === 0 || rect.height === 0) return
  const dpr = window.devicePixelRatio || 1
  const targetW = Math.round(rect.width * dpr)
  const targetH = Math.round(rect.height * dpr)
  if (canvas.width !== targetW || canvas.height !== targetH) {
    canvas.width = targetW
    canvas.height = targetH
  }

  const ctx = canvas.getContext('2d')
  ctx.save()
  ctx.scale(dpr, dpr)
  const w = rect.width
  const h = rect.height
  ctx.clearRect(0, 0, w, h)

  const cx = w * 0.5
  const cy = h * 0.78
  const maxRadius = Math.min(w * 0.43, h * 0.68)
  const scale = maxRadius / MAX_SENSOR_RANGE

  // Background radar grid
  ctx.fillStyle = '#060911'
  ctx.fillRect(0, 0, w, h)

  // 180-degree forward-lateral FOV sweep (-90° to +90°)
  ctx.beginPath()
  ctx.moveTo(cx, cy)
  ctx.arc(cx, cy, maxRadius, Math.PI, 0, false)
  ctx.closePath()
  const fovGrad = ctx.createRadialGradient(cx, cy, 4, cx, cy, maxRadius)
  fovGrad.addColorStop(0, 'rgba(0, 212, 255, 0.14)')
  fovGrad.addColorStop(1, 'rgba(0, 212, 255, 0.02)')
  ctx.fillStyle = fovGrad
  ctx.fill()

  // Concentric range rings (30, 60, 90, 120 px)
  ;[30, 60, 90, 120].forEach((rPx) => {
    const r = rPx * scale
    ctx.beginPath()
    ctx.arc(cx, cy, r, Math.PI, 0, false)
    ctx.strokeStyle = rPx === 120 ? 'rgba(0, 212, 255, 0.28)' : 'rgba(255, 255, 255, 0.08)'
    ctx.lineWidth = 1
    ctx.stroke()
    ctx.fillStyle = 'rgba(255,255,255,0.35)'
    ctx.font = '10px monospace'
    ctx.textAlign = 'left'
    ctx.fillText(`${rPx}px`, cx + r + 3, cy - 3)
  })

  // Draw actual nearby TRACK_BOUNDARIES in ego coordinate frame
  const cosH = Math.cos(snap.heading)
  const sinH = Math.sin(snap.heading)
  const maxLocalSq = (MAX_SENSOR_RANGE * 1.45) ** 2

  ctx.save()
  ctx.beginPath()
  ctx.rect(0, 0, w, h)
  ctx.clip()
  ctx.strokeStyle = 'rgba(255, 90, 120, 0.42)'
  ctx.lineWidth = 1.6
  ctx.beginPath()
  for (let i = 0; i < TRACK_BOUNDARIES.length; i++) {
    const seg = TRACK_BOUNDARIES[i]
    const dx1 = seg.x1 - snap.carX
    const dy1 = seg.y1 - snap.carY
    if (dx1 * dx1 + dy1 * dy1 > maxLocalSq) continue
    const dx2 = seg.x2 - snap.carX
    const dy2 = seg.y2 - snap.carY

    const fwd1 = dx1 * cosH + dy1 * sinH
    const right1 = -dx1 * sinH + dy1 * cosH
    const fwd2 = dx2 * cosH + dy2 * sinH
    const right2 = -dx2 * sinH + dy2 * cosH

    ctx.moveTo(cx + right1 * scale, cy - fwd1 * scale)
    ctx.lineTo(cx + right2 * scale, cy - fwd2 * scale)
  }
  ctx.stroke()
  ctx.restore()

  // Draw the 5 raycast beams from sensorPhysics
  SENSOR_SPECS.forEach((spec, idx) => {
    const dist = snap.sensors[idx] ?? MAX_SENSOR_RANGE
    const norm = Math.max(0, Math.min(1, dist / MAX_SENSOR_RANGE))
    const { stroke, solid } = getRayColor(norm)
    const fwd = Math.cos(spec.angleRad) * dist
    const right = Math.sin(spec.angleRad) * dist
    const ex = cx + right * scale
    const ey = cy - fwd * scale

    // Max range faint guide
    const gx = cx + Math.sin(spec.angleRad) * maxRadius
    const gy = cy - Math.cos(spec.angleRad) * maxRadius
    ctx.beginPath()
    ctx.setLineDash([3, 4])
    ctx.moveTo(cx, cy)
    ctx.lineTo(gx, gy)
    ctx.strokeStyle = 'rgba(255,255,255,0.08)'
    ctx.lineWidth = 1
    ctx.stroke()
    ctx.setLineDash([])

    // Active ray beam
    ctx.beginPath()
    ctx.moveTo(cx, cy)
    ctx.lineTo(ex, ey)
    ctx.strokeStyle = stroke
    ctx.lineWidth = 2.4
    ctx.stroke()

    // Contact dot if wall detected inside MAX_SENSOR_RANGE
    const hitWall = dist < MAX_SENSOR_RANGE - 0.5
    ctx.beginPath()
    ctx.arc(ex, ey, hitWall ? 4.5 : 3, 0, Math.PI * 2)
    ctx.fillStyle = solid
    ctx.fill()
    if (hitWall) {
      ctx.beginPath()
      ctx.arc(ex, ey, 8, 0, Math.PI * 2)
      ctx.strokeStyle = stroke
      ctx.lineWidth = 1
      ctx.stroke()
    }

    // Angle + distance label
    const labelOff = 14
    const lx = ex + Math.sin(spec.angleRad) * labelOff
    const ly = ey - Math.cos(spec.angleRad) * labelOff
    ctx.fillStyle = solid
    ctx.font = 'bold 10px monospace'
    ctx.textAlign = spec.angleDeg < 0 ? 'right' : spec.angleDeg > 0 ? 'left' : 'center'
    ctx.fillText(`${spec.short} ${dist.toFixed(0)}px`, lx, Math.max(14, ly))
  })

  // Ego F1 silhouette at origin pointing UP
  ctx.save()
  ctx.translate(cx, cy)
  ctx.fillStyle = '#00d4ff'
  ctx.beginPath()
  ctx.moveTo(0, -14)
  ctx.lineTo(5, -3)
  ctx.lineTo(6, 9)
  ctx.lineTo(-6, 9)
  ctx.lineTo(-5, -3)
  ctx.closePath()
  ctx.fill()
  ctx.fillStyle = '#0a0d16'
  ctx.beginPath()
  ctx.ellipse(0, 1, 2.2, 3.8, 0, 0, Math.PI * 2)
  ctx.fill()
  ctx.restore()

  // Legend top-left
  ctx.fillStyle = 'rgba(255,255,255,0.65)'
  ctx.font = '10px monospace'
  ctx.textAlign = 'left'
  ctx.fillText('EGO-CENTRIC 5-RAY FOV (180°)', 12, 18)
  ctx.fillStyle = 'rgba(255, 110, 130, 0.85)'
  ctx.fillText('— Track Bounds (TRACK_BOUNDARIES)', 12, 33)

  ctx.restore()
}

let cachedPathTrack = null
function drawStaticCircuit(ctx) {
  if (!cachedPathTrack) {
    cachedPathTrack = document.createElement('canvas')
    cachedPathTrack.width = 1020
    cachedPathTrack.height = 800
    const off = cachedPathTrack.getContext('2d')
    off.translate(100, 100)
    off.clearRect(-100, -100, 1020, 800)

    // Outer asphalt
    off.lineCap = 'round'
    off.lineJoin = 'round'
    off.beginPath()
    TRACK_POINTS.forEach((p, i) => {
      if (i === 0) off.moveTo(p.x, p.y)
      else off.lineTo(p.x, p.y)
    })
    off.closePath()
    off.strokeStyle = 'rgba(255, 255, 255, 0.08)'
    off.lineWidth = TRACK_WIDTH * 2 + 6
    off.stroke()

    off.strokeStyle = '#141722'
    off.lineWidth = TRACK_WIDTH * 2
    off.stroke()

    // Left and right exact TRACK_BOUNDARIES
    off.strokeStyle = 'rgba(255, 65, 105, 0.45)'
    off.lineWidth = 1.1
    off.beginPath()
    TRACK_BOUNDARIES.forEach((seg) => {
      off.moveTo(seg.x1, seg.y1)
      off.lineTo(seg.x2, seg.y2)
    })
    off.stroke()

    // Centerline
    off.beginPath()
    TRACK_POINTS.forEach((p, i) => {
      if (i === 0) off.moveTo(p.x, p.y)
      else off.lineTo(p.x, p.y)
    })
    off.closePath()
    off.strokeStyle = 'rgba(255, 255, 255, 0.14)'
    off.lineWidth = 1
    off.setLineDash([8, 8])
    off.stroke()
    off.setLineDash([])
  }
  ctx.drawImage(cachedPathTrack, -100, -100)
}

function drawPathDetection(canvas, snap, viewMode) {
  if (!canvas || !snap) return
  const rect = canvas.getBoundingClientRect()
  if (rect.width === 0 || rect.height === 0) return
  const dpr = window.devicePixelRatio || 1
  const targetW = Math.round(rect.width * dpr)
  const targetH = Math.round(rect.height * dpr)
  if (canvas.width !== targetW || canvas.height !== targetH) {
    canvas.width = targetW
    canvas.height = targetH
  }

  const ctx = canvas.getContext('2d')
  ctx.save()
  ctx.scale(dpr, dpr)
  const w = rect.width
  const h = rect.height
  ctx.fillStyle = '#060911'
  ctx.fillRect(0, 0, w, h)

  ctx.save()
  if (viewMode === 'CIRCUIT') {
    const scale = Math.min(w / 820, h / 600)
    ctx.translate(w / 2, h / 2)
    ctx.scale(scale, scale)
    ctx.translate(-410, -295)
  } else {
    const scale = Math.min(w, h) / 170
    ctx.translate(w / 2, h / 2)
    ctx.scale(scale, scale)
    ctx.translate(-snap.carX, -snap.carY)
  }

  drawStaticCircuit(ctx)

  // Navigable corridor ahead (progress -> progress + 0.085) within curb safe limits (TRACK_WIDTH - 2)
  const safeHalf = TRACK_WIDTH - 2
  const stepsAhead = 28
  const leftPoly = []
  const rightPoly = []
  for (let i = 0; i <= stepsAhead; i++) {
    const ts = getTrackState(snap.progress + (i / stepsAhead) * 0.085)
    leftPoly.push({ x: ts.pos.x + ts.normal.x * safeHalf, y: ts.pos.y + ts.normal.y * safeHalf })
    rightPoly.push({ x: ts.pos.x - ts.normal.x * safeHalf, y: ts.pos.y - ts.normal.y * safeHalf })
  }
  ctx.beginPath()
  leftPoly.forEach((p, i) => (i === 0 ? ctx.moveTo(p.x, p.y) : ctx.lineTo(p.x, p.y)))
  for (let i = rightPoly.length - 1; i >= 0; i--) {
    ctx.lineTo(rightPoly[i].x, rightPoly[i].y)
  }
  ctx.closePath()
  ctx.fillStyle = 'rgba(0, 212, 255, 0.14)'
  ctx.fill()
  ctx.strokeStyle = 'rgba(0, 212, 255, 0.35)'
  ctx.lineWidth = 0.7
  ctx.stroke()

  // Actual Vehicle Trajectory (trail)
  if (snap.trail && snap.trail.length > 1) {
    ctx.beginPath()
    snap.trail.forEach((p, i) => (i === 0 ? ctx.moveTo(p.x, p.y) : ctx.lineTo(p.x, p.y)))
    ctx.lineTo(snap.carX, snap.carY)
    ctx.strokeStyle = '#00d4ff'
    ctx.lineWidth = viewMode === 'CIRCUIT' ? 2.2 : 1.4
    ctx.stroke()
  }

  // Calculated Predicted Trajectory (read-only kinematic rollout)
  const predicted = predictKinematicTrajectory(
    {
      progress: snap.progress,
      speed: snap.speed,
      cte: snap.cte,
      steerAngle: snap.steerAngle,
      lastOutputs: snap.outputs,
    },
    snap.generation,
    45
  )
  if (predicted.length > 0) {
    ctx.beginPath()
    ctx.moveTo(snap.carX, snap.carY)
    predicted.forEach((p) => ctx.lineTo(p.x, p.y))
    ctx.setLineDash([4, 3])
    ctx.strokeStyle = '#00ff88'
    ctx.lineWidth = viewMode === 'CIRCUIT' ? 2.4 : 1.5
    ctx.stroke()
    ctx.setLineDash([])

    const tip = predicted[predicted.length - 1]
    ctx.beginPath()
    ctx.arc(tip.x, tip.y, viewMode === 'CIRCUIT' ? 4.5 : 2.5, 0, Math.PI * 2)
    ctx.fillStyle = tip.clamped ? '#ff2d55' : '#00ff88'
    ctx.fill()
  }

  // Raycasts in world space
  if (viewMode !== 'CIRCUIT') {
    SENSOR_SPECS.forEach((spec, idx) => {
      const dist = snap.sensors[idx] ?? MAX_SENSOR_RANGE
      const norm = Math.max(0, Math.min(1, dist / MAX_SENSOR_RANGE))
      const { stroke, solid } = getRayColor(norm)
      const angle = snap.heading + spec.angleRad
      const ex = snap.carX + Math.cos(angle) * dist
      const ey = snap.carY + Math.sin(angle) * dist
      ctx.beginPath()
      ctx.moveTo(snap.carX, snap.carY)
      ctx.lineTo(ex, ey)
      ctx.strokeStyle = stroke
      ctx.lineWidth = 1.0
      ctx.stroke()
      ctx.beginPath()
      ctx.arc(ex, ey, 2.1, 0, Math.PI * 2)
      ctx.fillStyle = solid
      ctx.fill()
    })
  }

  // Vehicle Marker
  ctx.save()
  ctx.translate(snap.carX, snap.carY)
  ctx.rotate(snap.heading)
  ctx.fillStyle = snap.crashed ? '#ff2d55' : '#00d4ff'
  ctx.beginPath()
  ctx.moveTo(10, 0)
  ctx.lineTo(-7, -4.5)
  ctx.lineTo(-7, 4.5)
  ctx.closePath()
  ctx.fill()
  ctx.strokeStyle = '#ffffff'
  ctx.lineWidth = 0.8
  ctx.stroke()
  ctx.restore()

  ctx.restore()

  // Overlay legend
  ctx.fillStyle = 'rgba(8, 11, 20, 0.78)'
  ctx.fillRect(8, 8, 250, 56)
  ctx.strokeStyle = 'rgba(255,255,255,0.1)'
  ctx.strokeRect(8, 8, 250, 56)
  ctx.font = '10px monospace'
  ctx.textAlign = 'left'
  ctx.fillStyle = '#00d4ff'
  ctx.fillText('— Actual Driven Trajectory', 16, 23)
  ctx.fillStyle = '#00ff88'
  ctx.fillText('-- Predicted Path (Kinematic Rollout)', 16, 38)
  ctx.fillStyle = 'rgba(130, 220, 255, 0.9)'
  ctx.fillText('■ Navigable Corridor (±14px Curb Safe)', 16, 53)

  ctx.restore()
}

export function SensorRadarCanvas({ snapshot, liveSnapshotRef, isPlaying }) {
  const canvasRef = useRef(null)

  useEffect(() => {
    const canvas = canvasRef.current
    if (!canvas) return
    const drawNow = () => drawEgoSensorRadar(canvas, liveSnapshotRef.current || snapshot)
    drawNow()
    const ro = typeof ResizeObserver !== 'undefined' ? new ResizeObserver(drawNow) : null
    ro?.observe(canvas)
    return () => ro?.disconnect()
  }, [snapshot, liveSnapshotRef])

  useEffect(() => {
    if (!isPlaying) return
    let rafId
    const tick = () => {
      drawEgoSensorRadar(canvasRef.current, liveSnapshotRef.current)
      rafId = requestAnimationFrame(tick)
    }
    rafId = requestAnimationFrame(tick)
    return () => cancelAnimationFrame(rafId)
  }, [isPlaying, liveSnapshotRef])

  return <canvas ref={canvasRef} className="xai-canvas" />
}

export function PathDetectionCanvas({ snapshot, liveSnapshotRef, isPlaying, viewMode }) {
  const canvasRef = useRef(null)

  useEffect(() => {
    const canvas = canvasRef.current
    if (!canvas) return
    const drawNow = () => drawPathDetection(canvas, liveSnapshotRef.current || snapshot, viewMode)
    drawNow()
    const ro = typeof ResizeObserver !== 'undefined' ? new ResizeObserver(drawNow) : null
    ro?.observe(canvas)
    return () => ro?.disconnect()
  }, [snapshot, liveSnapshotRef, viewMode])

  useEffect(() => {
    if (!isPlaying) return
    let rafId
    const tick = () => {
      drawPathDetection(canvasRef.current, liveSnapshotRef.current, viewMode)
      rafId = requestAnimationFrame(tick)
    }
    rafId = requestAnimationFrame(tick)
    return () => cancelAnimationFrame(rafId)
  }, [isPlaying, liveSnapshotRef, viewMode])

  return <canvas ref={canvasRef} className="xai-canvas" />
}
