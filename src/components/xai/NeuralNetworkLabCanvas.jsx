import { useEffect, useRef } from 'react'
import {
  FEATURE_SPECS,
  HIDDEN_NEURON_NAMES,
  OUTPUT_NEURON_NAMES,
} from '../../utils/xaiAdapter'

function computeLayout(w, h) {
  const xPositions = [w * 0.19, w * 0.51, w * 0.81]
  const counts = [7, 4, 4]
  const topPad = 48
  const bottomPad = 24

  const nodes = []
  counts.forEach((count, lIdx) => {
    const usableH = h - topPad - bottomPad
    const step = usableH / (count + 1)
    for (let i = 0; i < count; i++) {
      const y = topPad + step * (i + 1)
      let name = ''
      if (lIdx === 0) name = FEATURE_SPECS[i]?.name || `In ${i}`
      else if (lIdx === 1) name = HIDDEN_NEURON_NAMES[i] || `Hid ${i}`
      else name = OUTPUT_NEURON_NAMES[i] || `Out ${i}`

      nodes.push({
        layer: lIdx,
        index: i,
        x: xPositions[lIdx],
        y,
        r: lIdx === 0 ? 12 : 16,
        name,
      })
    }
  })
  return { xPositions, nodes }
}

function drawNeuralNetwork(canvas, snap, selectedNeuron, hoveredNeuron, timeMs) {
  if (!canvas || !snap || !snap.network) return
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

  // Subtle backdrop
  ctx.fillStyle = '#060911'
  ctx.fillRect(0, 0, w, h)

  const { xPositions, nodes } = computeLayout(w, h)
  const inputs = snap.inputs || [0, 0, 0, 0, 0, 0, 0]
  const hidden = snap.hidden || [0, 0, 0, 0]
  const outputs = snap.outputs || [0, 0, 0, 0]
  const layerActs = [inputs, hidden, outputs]
  const weights = snap.network.weights

  const focusNode = hoveredNeuron || selectedNeuron
  const t = timeMs * 0.0022

  // Layer Headers
  const headers = [
    'INPUT LAYER (7 · NORM)',
    'HIDDEN LAYER (4 · TANH)',
    'OUTPUT LAYER (4 · SIGMOID)',
  ]
  headers.forEach((lbl, idx) => {
    ctx.fillStyle = '#00d4ff'
    ctx.font = 'bold 10px monospace'
    ctx.textAlign = 'center'
    ctx.fillText(lbl, xPositions[idx], 22)
  })

  // Draw Synaptic Connections (44 real weights)
  const sizes = [7, 4, 4]
  let wIdx = 0
  const biases = [[], [], []]

  for (let l = 1; l < 3; l++) {
    const prevCount = sizes[l - 1]
    const currCount = sizes[l]
    const prevNodes = nodes.filter((n) => n.layer === l - 1)
    const currNodes = nodes.filter((n) => n.layer === l)

    for (let i = 0; i < currCount; i++) {
      const bias = weights[wIdx++]
      biases[l][i] = bias
      const dst = currNodes[i]

      for (let j = 0; j < prevCount; j++) {
        const weight = weights[wIdx++]
        const src = prevNodes[j]
        const srcAct = layerActs[l - 1][j] || 0
        const signal = srcAct * weight
        const absSignal = Math.abs(signal)
        const absW = Math.abs(weight)

        const isConnectedToFocus =
          focusNode &&
          ((focusNode.layer === l && focusNode.index === i) ||
            (focusNode.layer === l - 1 && focusNode.index === j))

        let alpha = Math.min(0.88, 0.08 + absSignal * 0.55 + absW * 0.14)
        if (focusNode) {
          alpha = isConnectedToFocus ? Math.max(0.55, alpha) : 0.06
        }

        const isPos = weight >= 0
        ctx.beginPath()
        ctx.moveTo(src.x, src.y)
        ctx.lineTo(dst.x, dst.y)
        ctx.strokeStyle = isPos
          ? `rgba(0, 212, 255, ${alpha.toFixed(3)})`
          : `rgba(255, 45, 85, ${alpha.toFixed(3)})`
        ctx.lineWidth = isConnectedToFocus
          ? Math.min(4.2, 1.3 + absW * 1.4)
          : Math.min(3.0, 0.7 + absSignal * 1.6)
        ctx.stroke()

        // Forward signal pulse dot
        if (absSignal > 0.04 && (!focusNode || isConnectedToFocus)) {
          const phase = (t + j * 0.17 + i * 0.23 + l * 0.4) % 1
          const px = src.x + (dst.x - src.x) * phase
          const py = src.y + (dst.y - src.y) * phase
          ctx.beginPath()
          ctx.arc(px, py, isConnectedToFocus ? 3.2 : 2.1, 0, Math.PI * 2)
          ctx.fillStyle = isPos ? '#00ff88' : '#ff5e7e'
          ctx.fill()
        }

        // Weight label when inspecting a focused neuron
        if (isConnectedToFocus && focusNode) {
          const mx = src.x + (dst.x - src.x) * 0.52
          const my = src.y + (dst.y - src.y) * 0.52
          ctx.fillStyle = 'rgba(6, 9, 17, 0.85)'
          ctx.fillRect(mx - 20, my - 7, 40, 14)
          ctx.fillStyle = isPos ? '#64d2ff' : '#ff6b8b'
          ctx.font = '9px monospace'
          ctx.textAlign = 'center'
          ctx.fillText(weight.toFixed(2), mx, my + 3)
        }
      }
    }
  }

  // Draw Neurons
  nodes.forEach((n) => {
    const act = layerActs[n.layer][n.index] || 0
    const mag = Math.min(1, Math.abs(act))
    const isSelected =
      selectedNeuron && selectedNeuron.layer === n.layer && selectedNeuron.index === n.index
    const isHovered =
      hoveredNeuron && hoveredNeuron.layer === n.layer && hoveredNeuron.index === n.index

    let fillColor = 'rgba(20, 28, 46, 0.95)'
    let ringColor = 'rgba(255, 255, 255, 0.25)'

    if (n.layer === 2) {
      if (n.index === 2) {
        fillColor = `rgba(0, 255, 136, ${(0.18 + mag * 0.72).toFixed(2)})`
        ringColor = '#00ff88'
      } else if (n.index === 3) {
        fillColor = `rgba(255, 45, 85, ${(0.18 + mag * 0.72).toFixed(2)})`
        ringColor = '#ff2d55'
      } else {
        fillColor = `rgba(0, 212, 255, ${(0.18 + mag * 0.72).toFixed(2)})`
        ringColor = '#00d4ff'
      }
    } else if (act >= 0) {
      fillColor = `rgba(0, 212, 255, ${(0.14 + mag * 0.75).toFixed(2)})`
      ringColor = mag > 0.15 ? '#00d4ff' : 'rgba(0, 212, 255, 0.4)'
    } else {
      fillColor = `rgba(255, 149, 0, ${(0.16 + mag * 0.75).toFixed(2)})`
      ringColor = '#ff9500'
    }

    if (isSelected || isHovered) {
      ctx.beginPath()
      ctx.arc(n.x, n.y, n.r + 5, 0, Math.PI * 2)
      ctx.strokeStyle = '#ffffff'
      ctx.lineWidth = 1.6
      ctx.stroke()
    }

    ctx.beginPath()
    ctx.arc(n.x, n.y, n.r, 0, Math.PI * 2)
    ctx.fillStyle = fillColor
    ctx.fill()
    ctx.strokeStyle = isSelected ? '#ffffff' : ringColor
    ctx.lineWidth = isSelected ? 2.4 : 1.4
    ctx.stroke()

    // Activation number inside node
    ctx.fillStyle = '#ffffff'
    ctx.font = n.layer === 0 ? 'bold 9px monospace' : 'bold 10px monospace'
    ctx.textAlign = 'center'
    ctx.fillText(act.toFixed(2), n.x, n.y + 3.5)

    // Labels & Bias badge
    if (n.layer === 0) {
      ctx.textAlign = 'right'
      ctx.fillStyle = 'rgba(255,255,255,0.82)'
      ctx.font = '11px monospace'
      ctx.fillText(n.name, n.x - n.r - 10, n.y + 4)
    } else if (n.layer === 1) {
      const b = biases[1][n.index] ?? 0
      ctx.textAlign = 'center'
      ctx.fillStyle = '#e5e7eb'
      ctx.font = '10px monospace'
      ctx.fillText(n.name, n.x, n.y - n.r - 7)
      ctx.fillStyle = 'rgba(180, 205, 225, 0.7)'
      ctx.font = '9px monospace'
      ctx.fillText(`b=${b >= 0 ? '+' : ''}${b.toFixed(2)}`, n.x, n.y + n.r + 12)
    } else {
      const b = biases[2][n.index] ?? 0
      ctx.textAlign = 'left'
      ctx.fillStyle = '#ffffff'
      ctx.font = 'bold 11px monospace'
      ctx.fillText(n.name, n.x + n.r + 10, n.y - 1)
      ctx.fillStyle = ringColor
      ctx.font = '9.5px monospace'
      ctx.fillText(`${(act * 100).toFixed(0)}%  b=${b >= 0 ? '+' : ''}${b.toFixed(2)}`, n.x + n.r + 10, n.y + 12)
    }
  })

  // Footer legend inside canvas
  ctx.fillStyle = 'rgba(255,255,255,0.5)'
  ctx.font = '10px monospace'
  ctx.textAlign = 'left'
  ctx.fillText('Click any neuron to inspect weights, bias & pre-activation z', 12, h - 10)
  ctx.textAlign = 'right'
  ctx.fillStyle = 'rgba(0, 212, 255, 0.8)'
  ctx.fillText('Cyan = +Weight/+Act', w - 150, h - 10)
  ctx.fillStyle = 'rgba(255, 45, 85, 0.85)'
  ctx.fillText('Red/Amber = -Weight/-Act', w - 12, h - 10)

  ctx.restore()
}

export default function NeuralNetworkLabCanvas({
  snapshot,
  liveSnapshotRef,
  isPlaying,
  selectedNeuron,
  onSelectNeuron,
}) {
  const canvasRef = useRef(null)
  const hoveredRef = useRef(null)
  const propsRef = useRef({ selectedNeuron, liveSnapshotRef, snapshot })
  useEffect(() => {
    propsRef.current = { selectedNeuron, liveSnapshotRef, snapshot }
  }, [selectedNeuron, liveSnapshotRef, snapshot])

  useEffect(() => {
    const canvas = canvasRef.current
    if (!canvas) return
    const drawNow = () => {
      const { selectedNeuron: sel, liveSnapshotRef: liveRef, snapshot: snap } = propsRef.current
      drawNeuralNetwork(canvas, liveRef.current || snap, sel, hoveredRef.current, performance.now())
    }
    drawNow()
    const ro = typeof ResizeObserver !== 'undefined' ? new ResizeObserver(drawNow) : null
    ro?.observe(canvas)
    return () => ro?.disconnect()
  }, [snapshot, selectedNeuron])

  useEffect(() => {
    if (!isPlaying) return
    let rafId
    const renderLoop = (now) => {
      const { selectedNeuron: sel, liveSnapshotRef: liveRef, snapshot: snap } = propsRef.current
      drawNeuralNetwork(canvasRef.current, liveRef.current || snap, sel, hoveredRef.current, now)
      rafId = requestAnimationFrame(renderLoop)
    }
    rafId = requestAnimationFrame(renderLoop)
    return () => cancelAnimationFrame(rafId)
  }, [isPlaying])

  const findHitNeuron = (e) => {
    const canvas = canvasRef.current
    if (!canvas) return null
    const rect = canvas.getBoundingClientRect()
    const x = e.clientX - rect.left
    const y = e.clientY - rect.top
    const { nodes } = computeLayout(rect.width, rect.height)
    for (let i = 0; i < nodes.length; i++) {
      const n = nodes[i]
      const dx = x - n.x
      const dy = y - n.y
      if (dx * dx + dy * dy <= (n.r + 7) ** 2) {
        return { layer: n.layer, index: n.index }
      }
    }
    return null
  }

  return (
    <canvas
      ref={canvasRef}
      className="xai-canvas"
      style={{ cursor: 'pointer' }}
      onMouseMove={(e) => {
        const nextHit = findHitNeuron(e)
        const prev = hoveredRef.current
        hoveredRef.current = nextHit
        if (!isPlaying && (prev?.layer !== nextHit?.layer || prev?.index !== nextHit?.index)) {
          drawNeuralNetwork(canvasRef.current, liveSnapshotRef.current || snapshot, selectedNeuron, nextHit, performance.now())
        }
      }}
      onMouseLeave={() => {
        hoveredRef.current = null
        if (!isPlaying) {
          drawNeuralNetwork(canvasRef.current, liveSnapshotRef.current || snapshot, selectedNeuron, null, performance.now())
        }
      }}
      onClick={(e) => {
        const hit = findHitNeuron(e)
        if (hit) onSelectNeuron(hit)
      }}
    />
  )
}
