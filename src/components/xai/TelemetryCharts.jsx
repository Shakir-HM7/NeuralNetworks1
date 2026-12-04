import { useEffect, useRef } from 'react'

export function SteeringResponseChart({ frames, activeFrame }) {
  const canvasRef = useRef(null)

  useEffect(() => {
    const canvas = canvasRef.current
    if (!canvas) return
    const drawChart = () => {
      const rect = canvas.getBoundingClientRect()
      if (rect.width === 0 || rect.height === 0) return
      const dpr = window.devicePixelRatio || 1
      canvas.width = Math.round(rect.width * dpr)
      canvas.height = Math.round(rect.height * dpr)

      const ctx = canvas.getContext('2d')
      ctx.save()
      ctx.scale(dpr, dpr)
      const w = rect.width
      const h = rect.height
      ctx.fillStyle = '#060911'
      ctx.fillRect(0, 0, w, h)

      const padL = 36
      const padR = 12
      const padT = 20
      const padB = 18
      const plotW = Math.max(10, w - padL - padR)
      const plotH = Math.max(10, h - padT - padB)
      const midY = padT + plotH * 0.5

      ctx.strokeStyle = 'rgba(255,255,255,0.1)'
      ctx.lineWidth = 1
      ;[padT, midY, padT + plotH].forEach((y) => {
        ctx.beginPath()
        ctx.moveTo(padL, y)
        ctx.lineTo(w - padR, y)
        ctx.stroke()
      })

      ctx.fillStyle = 'rgba(255,255,255,0.4)'
      ctx.font = '9px monospace'
      ctx.textAlign = 'right'
      ctx.fillText('+1.0', padL - 4, padT + 4)
      ctx.fillText('0.0', padL - 4, midY + 3)
      ctx.fillText('-1.0', padL - 4, padT + plotH + 3)

      if (!frames || frames.length < 2) {
        ctx.fillStyle = 'rgba(255,255,255,0.4)'
        ctx.textAlign = 'center'
        ctx.fillText('Play or step frames to record steering response telemetry', w / 2, midY)
        ctx.restore()
        return
      }

      const slice = frames.slice(-80)
      const xFor = (i) => padL + (i / Math.max(1, slice.length - 1)) * plotW
      const ySteer = (v) => midY - Math.max(-1, Math.min(1, v)) * (plotH * 0.48)

      ctx.beginPath()
      slice.forEach((f, i) => {
        const x = xFor(i)
        const y = ySteer(f.rawSteer)
        if (i === 0) ctx.moveTo(x, y)
        else ctx.lineTo(x, y)
      })
      ctx.setLineDash([4, 3])
      ctx.strokeStyle = '#ff9500'
      ctx.lineWidth = 1.6
      ctx.stroke()
      ctx.setLineDash([])

      ctx.beginPath()
      slice.forEach((f, i) => {
        const x = xFor(i)
        const y = ySteer(f.steerAngle)
        if (i === 0) ctx.moveTo(x, y)
        else ctx.lineTo(x, y)
      })
      ctx.strokeStyle = '#00d4ff'
      ctx.lineWidth = 2
      ctx.stroke()

      const activeIdx = slice.findIndex((f) => f.frame === activeFrame)
      if (activeIdx >= 0) {
        const ax = xFor(activeIdx)
        ctx.beginPath()
        ctx.moveTo(ax, padT)
        ctx.lineTo(ax, padT + plotH)
        ctx.strokeStyle = 'rgba(191, 90, 242, 0.7)'
        ctx.lineWidth = 1.2
        ctx.stroke()
      }

      ctx.font = '9.5px monospace'
      ctx.textAlign = 'left'
      ctx.fillStyle = '#ff9500'
      ctx.fillText('-- Commanded (rawSteer)', padL + 4, 12)
      ctx.fillStyle = '#00d4ff'
      ctx.fillText('— Actual (steerAngle)', padL + 165, 12)

      ctx.restore()
    }
    drawChart()
    const ro = typeof ResizeObserver !== 'undefined' ? new ResizeObserver(drawChart) : null
    ro?.observe(canvas)
    return () => ro?.disconnect()
  }, [frames, activeFrame])

  return <canvas ref={canvasRef} className="xai-canvas" />
}

export function FitnessProgressionChart({ history, currentGen, currentStats }) {
  const canvasRef = useRef(null)

  useEffect(() => {
    const canvas = canvasRef.current
    if (!canvas) return
    const drawChart = () => {
      const rect = canvas.getBoundingClientRect()
      if (rect.width === 0 || rect.height === 0) return
      const dpr = window.devicePixelRatio || 1
      canvas.width = Math.round(rect.width * dpr)
      canvas.height = Math.round(rect.height * dpr)

      const ctx = canvas.getContext('2d')
      ctx.save()
      ctx.scale(dpr, dpr)
      const w = rect.width
      const h = rect.height
      ctx.fillStyle = '#060911'
      ctx.fillRect(0, 0, w, h)

      const padL = 52
      const padR = 16
      const padT = 22
      const padB = 24
      const plotW = Math.max(10, w - padL - padR)
      const plotH = Math.max(10, h - padT - padB)

      const pointsMap = new Map()
      ;(history || []).forEach((item) => {
        pointsMap.set(item.generation, {
          generation: item.generation,
          bestFitness: item.bestFitness,
          avgFitness: item.avgFitness,
          live: false,
        })
      })
      if (currentStats) {
        pointsMap.set(currentGen, {
          generation: currentGen,
          bestFitness: currentStats.bestFitness,
          avgFitness: currentStats.avgFitness,
          live: true,
        })
      }
      const pts = Array.from(pointsMap.values()).sort((a, b) => a.generation - b.generation)

      if (pts.length === 0) {
        ctx.fillStyle = 'rgba(255,255,255,0.4)'
        ctx.font = '10px monospace'
        ctx.textAlign = 'center'
        ctx.fillText('Run simulation to record generation fitness progression', w / 2, h / 2)
        ctx.restore()
        return
      }

      const allVals = pts.flatMap((p) => [p.bestFitness, p.avgFitness]).filter(Number.isFinite)
      let minVal = Math.min(0, ...allVals)
      let maxVal = Math.max(100, ...allVals)
      if (maxVal - minVal < 50) maxVal = minVal + 50

      const xFor = (i) =>
        pts.length === 1 ? padL + plotW * 0.5 : padL + (i / (pts.length - 1)) * plotW
      const yFor = (v) => padT + plotH - ((v - minVal) / (maxVal - minVal)) * plotH

      ctx.strokeStyle = 'rgba(255,255,255,0.08)'
      ctx.lineWidth = 1
      ;[0, 0.5, 1].forEach((frac) => {
        const y = padT + plotH * frac
        ctx.beginPath()
        ctx.moveTo(padL, y)
        ctx.lineTo(w - padR, y)
        ctx.stroke()
        const val = maxVal - frac * (maxVal - minVal)
        ctx.fillStyle = 'rgba(255,255,255,0.4)'
        ctx.font = '9px monospace'
        ctx.textAlign = 'right'
        ctx.fillText(val.toFixed(0), padL - 6, y + 3)
      })

      if (pts.length > 1) {
        ctx.beginPath()
        pts.forEach((p, i) => {
          const x = xFor(i)
          const y = yFor(p.avgFitness)
          if (i === 0) ctx.moveTo(x, y)
          else ctx.lineTo(x, y)
        })
        ctx.strokeStyle = '#ff9500'
        ctx.lineWidth = 1.8
        ctx.stroke()

        ctx.beginPath()
        pts.forEach((p, i) => {
          const x = xFor(i)
          const y = yFor(p.bestFitness)
          if (i === 0) ctx.moveTo(x, y)
          else ctx.lineTo(x, y)
        })
        ctx.strokeStyle = '#00d4ff'
        ctx.lineWidth = 2.2
        ctx.stroke()
      }

      pts.forEach((p, i) => {
        const x = xFor(i)
        const yBest = yFor(p.bestFitness)
        const yAvg = yFor(p.avgFitness)

        ctx.beginPath()
        ctx.arc(x, yAvg, 3.2, 0, Math.PI * 2)
        ctx.fillStyle = '#ff9500'
        ctx.fill()

        ctx.beginPath()
        ctx.arc(x, yBest, p.live ? 5 : 3.8, 0, Math.PI * 2)
        ctx.fillStyle = p.live ? '#00ff88' : '#00d4ff'
        ctx.fill()

        ctx.fillStyle = 'rgba(255,255,255,0.55)'
        ctx.font = '9px monospace'
        ctx.textAlign = 'center'
        ctx.fillText(`G${p.generation}`, x, h - 6)
      })

      ctx.font = '9.5px monospace'
      ctx.textAlign = 'left'
      ctx.fillStyle = '#00d4ff'
      ctx.fillText('● Best Fitness', padL + 4, 13)
      ctx.fillStyle = '#ff9500'
      ctx.fillText('● Avg Fitness', padL + 110, 13)
      ctx.fillStyle = '#00ff88'
      ctx.fillText('● Active Gen', padL + 210, 13)

      ctx.restore()
    }
    drawChart()
    const ro = typeof ResizeObserver !== 'undefined' ? new ResizeObserver(drawChart) : null
    ro?.observe(canvas)
    return () => ro?.disconnect()
  }, [history, currentGen, currentStats])

  return <canvas ref={canvasRef} className="xai-canvas" />
}
