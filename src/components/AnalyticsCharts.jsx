import { useMemo } from 'react'

const SVG_W = 760

/**
 * Progress-aligned dual-series SVG chart for Speed, Steering, or Throttle/Brake.
 * Highlights geometric corner bands (C1..C6) and syncs hover bin across charts.
 */
export function TelemetrySeriesChart({
  title,
  unitLabel,
  cornerZones,
  humanBins,
  aiBins,
  yMin,
  yMax,
  yTicks,
  series, // [{ key, label, color, driver: 'human'|'ai', dashed?: boolean }]
  activeBinIdx,
  onHoverBin,
  valueFormatter = (v) => v.toFixed(1),
  zeroLine = false,
  height = 190,
}) {
  const padL = 46
  const padR = 16
  const padT = 18
  const padB = 26
  const plotW = SVG_W - padL - padR
  const plotH = height - padT - padB
  const n = Math.max(humanBins?.length || 0, aiBins?.length || 0, 50)

  const xOf = (idx) => padL + ((idx + 0.5) / n) * plotW
  const xPct = (pct) => padL + pct * plotW
  const yOf = (val) => {
    const clamped = Math.max(yMin, Math.min(yMax, val))
    const frac = (clamped - yMin) / (yMax - yMin || 1)
    return padT + plotH * (1 - frac)
  }

  const paths = useMemo(() => {
    const scaleY = (val) => {
      const clamped = Math.max(yMin, Math.min(yMax, val))
      const frac = (clamped - yMin) / (yMax - yMin || 1)
      return padT + plotH * (1 - frac)
    }
    return series.map((s) => {
      const bins = s.driver === 'human' ? humanBins : aiBins
      if (!bins) return { ...s, d: '' }
      let d = ''
      let penDown = false
      for (let i = 0; i < n; i++) {
        const val = bins[i]?.[s.key]
        if (val === null || val === undefined || !Number.isFinite(val)) {
          penDown = false
          continue
        }
        const x = (padL + ((i + 0.5) / n) * plotW).toFixed(1)
        const y = scaleY(val).toFixed(1)
        d += `${penDown ? 'L' : 'M'}${x},${y} `
        penDown = true
      }
      return { ...s, d }
    })
  }, [series, humanBins, aiBins, n, yMin, yMax, plotW, plotH])

  const handlePointer = (e) => {
    if (!onHoverBin) return
    const rect = e.currentTarget.getBoundingClientRect()
    const relX = ((e.clientX - rect.left) / rect.width) * SVG_W
    const frac = (relX - padL) / plotW
    if (frac < 0 || frac > 1) {
      onHoverBin(null)
      return
    }
    const idx = Math.max(0, Math.min(n - 1, Math.floor(frac * n)))
    onHoverBin(idx)
  }

  const activeHuman = activeBinIdx !== null && humanBins ? humanBins[activeBinIdx] : null
  const activeAi = activeBinIdx !== null && aiBins ? aiBins[activeBinIdx] : null

  return (
    <div className="analytics-chart-box">
      <div style={{ display: 'flex', flexWrap: 'wrap', justifyContent: 'space-between', alignItems: 'center', gap: 8, marginBottom: 6 }}>
        <div style={{ fontFamily: 'var(--font-mono)', fontSize: '0.72rem', fontWeight: 700, color: '#e2e8f0', letterSpacing: 0.8 }}>
          {title} <span style={{ color: '#64748b', fontWeight: 500 }}>({unitLabel})</span>
        </div>
        <div className="analytics-legend">
          {series.map((s) => {
            const curBins = s.driver === 'human' ? activeHuman : activeAi
            const curVal = curBins?.[s.key]
            return (
              <span key={`${s.driver}-${s.key}`}>
                <span className="analytics-dot" style={{ background: s.color }} />
                {s.label}
                {activeBinIdx !== null && (
                  <strong style={{ color: s.color, marginLeft: 4 }}>
                    {curVal !== null && curVal !== undefined && Number.isFinite(curVal) ? valueFormatter(curVal) : 'N/A'}
                  </strong>
                )}
              </span>
            )
          })}
        </div>
      </div>

      <svg
        viewBox={`0 0 ${SVG_W} ${height}`}
        style={{ width: '100%', height: 'auto', display: 'block', cursor: 'crosshair' }}
        onMouseMove={handlePointer}
        onMouseLeave={() => onHoverBin?.(null)}
      >
        {/* Shaded corner bands (C1..C6 from track curvature) */}
        {(cornerZones || []).map((z) => {
          const x1 = xPct(z.startPct)
          const x2 = xPct(z.endPct)
          return (
            <g key={z.id}>
              <rect x={x1} y={padT} width={Math.max(2, x2 - x1)} height={plotH} fill="rgba(56, 189, 248, 0.08)" />
              <text
                x={(x1 + x2) * 0.5}
                y={padT + 10}
                textAnchor="middle"
                fill="rgba(148, 163, 184, 0.72)"
                fontSize="8.5"
                fontFamily="monospace"
              >
                {z.id}
              </text>
            </g>
          )
        })}

        {/* Sector divider lines at 33.3% & 66.7% */}
        {[1 / 3, 2 / 3].map((sFrac, idx) => (
          <line
            key={idx}
            x1={xPct(sFrac)}
            y1={padT}
            x2={xPct(sFrac)}
            y2={padT + plotH}
            stroke="rgba(148, 163, 184, 0.2)"
            strokeDasharray="3 4"
          />
        ))}

        {/* Horizontal Y grid lines & labels */}
        {yTicks.map((tick) => {
          const y = yOf(tick)
          return (
            <g key={tick}>
              <line x1={padL} y1={y} x2={padL + plotW} y2={y} stroke="rgba(148, 163, 184, 0.1)" />
              <text x={padL - 6} y={y + 3} textAnchor="end" fill="#64748b" fontSize="9.5" fontFamily="monospace">
                {tick}
              </text>
            </g>
          )
        })}

        {zeroLine && (
          <line
            x1={padL}
            y1={yOf(0)}
            x2={padL + plotW}
            y2={yOf(0)}
            stroke="rgba(226, 232, 240, 0.25)"
            strokeWidth="1"
          />
        )}

        {/* Data curves */}
        {paths.map((p) => (
          <path
            key={`${p.driver}-${p.key}`}
            d={p.d}
            fill="none"
            stroke={p.color}
            strokeWidth="2"
            strokeDasharray={p.dashed ? '5 4' : undefined}
            strokeLinejoin="round"
            strokeLinecap="round"
          />
        ))}

        {/* Active hover hairline */}
        {activeBinIdx !== null && (
          <line
            x1={xOf(activeBinIdx)}
            y1={padT}
            x2={xOf(activeBinIdx)}
            y2={padT + plotH}
            stroke="rgba(248, 250, 252, 0.55)"
            strokeWidth="1"
            strokeDasharray="3 2"
          />
        )}

        {/* X axis ticks (0%..100%) */}
        {[0, 25, 50, 75, 100].map((pct) => (
          <text
            key={pct}
            x={xPct(pct / 100)}
            y={height - 7}
            textAnchor={pct === 0 ? 'start' : pct === 100 ? 'end' : 'middle'}
            fill="#64748b"
            fontSize="9.5"
            fontFamily="monospace"
          >
            {pct}%
          </text>
        ))}
      </svg>
    </div>
  )
}

/**
 * Signed speed delta subplot (AI - Human) aligned by track progress.
 */
export function SpeedDeltaChart({ humanBins, aiBins, activeBinIdx, onHoverBin }) {
  const height = 115
  const padL = 46
  const padR = 16
  const padT = 14
  const padB = 22
  const plotW = SVG_W - padL - padR
  const plotH = height - padT - padB
  const n = Math.min(humanBins?.length || 0, aiBins?.length || 0)

  const deltas = useMemo(() => {
    const out = []
    for (let i = 0; i < n; i++) {
      const hs = humanBins[i]?.speed
      const as = aiBins[i]?.speed
      out.push(hs !== null && as !== null && Number.isFinite(hs) && Number.isFinite(as) ? as - hs : null)
    }
    return out
  }, [humanBins, aiBins, n])

  const maxAbs = useMemo(() => {
    let m = 25
    deltas.forEach((d) => {
      if (d !== null) m = Math.max(m, Math.abs(d))
    })
    return Math.ceil(m / 10) * 10
  }, [deltas])

  const zeroY = padT + plotH * 0.5
  const barW = n > 0 ? (plotW / n) * 0.72 : 6
  const xOf = (idx) => padL + ((idx + 0.5) / Math.max(1, n)) * plotW

  const handlePointer = (e) => {
    if (!onHoverBin || n === 0) return
    const rect = e.currentTarget.getBoundingClientRect()
    const relX = ((e.clientX - rect.left) / rect.width) * SVG_W
    const frac = (relX - padL) / plotW
    if (frac < 0 || frac > 1) {
      onHoverBin(null)
      return
    }
    onHoverBin(Math.max(0, Math.min(n - 1, Math.floor(frac * n))))
  }

  const activeDelta =
    activeBinIdx !== null && activeBinIdx !== undefined && activeBinIdx >= 0 && activeBinIdx < deltas.length
      ? (deltas[activeBinIdx] ?? null)
      : null

  return (
    <div className="analytics-chart-box">
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 4 }}>
        <span style={{ fontFamily: 'var(--font-mono)', fontSize: '0.7rem', color: '#94a3b8' }}>
          SPEED DIFFERENCE (AI MINUS SHAKIR · KM/H)
        </span>
        <span
          style={{
            fontFamily: 'var(--font-mono)',
            fontSize: '0.7rem',
            color: !Number.isFinite(activeDelta) ? '#64748b' : activeDelta >= 0 ? '#00d4ff' : '#ff9500',
          }}
        >
          {activeBinIdx !== null && activeBinIdx !== undefined && n > 0
            ? Number.isFinite(activeDelta)
              ? `${activeDelta >= 0 ? '+' : ''}${activeDelta.toFixed(1)} km/h (${activeDelta >= 0 ? 'AI faster' : 'Human faster'})`
              : 'N/A'
            : 'Cyan above 0 = AI faster · Amber below 0 = Human faster'}
        </span>
      </div>
      <svg
        viewBox={`0 0 ${SVG_W} ${height}`}
        style={{ width: '100%', height: 'auto', display: 'block', cursor: 'crosshair' }}
        onMouseMove={handlePointer}
        onMouseLeave={() => onHoverBin?.(null)}
      >
        <line x1={padL} y1={zeroY} x2={padL + plotW} y2={zeroY} stroke="rgba(226, 232, 240, 0.3)" />
        <text x={padL - 6} y={padT + 8} textAnchor="end" fill="#64748b" fontSize="9" fontFamily="monospace">+{maxAbs}</text>
        <text x={padL - 6} y={zeroY + 3} textAnchor="end" fill="#64748b" fontSize="9" fontFamily="monospace">0</text>
        <text x={padL - 6} y={padT + plotH} textAnchor="end" fill="#64748b" fontSize="9" fontFamily="monospace">-{maxAbs}</text>

        {deltas.map((d, i) => {
          if (d === null) return null
          const barH = (Math.abs(d) / maxAbs) * (plotH * 0.48)
          const x = xOf(i) - barW * 0.5
          const y = d >= 0 ? zeroY - barH : zeroY
          return (
            <rect
              key={i}
              x={x}
              y={y}
              width={barW}
              height={Math.max(1, barH)}
              rx="1"
              fill={d >= 0 ? '#00d4ff' : '#ff9500'}
              fillOpacity={activeBinIdx === i ? 1 : 0.72}
            />
          )
        })}

        {activeBinIdx !== null && activeBinIdx !== undefined && n > 0 && (
          <line
            x1={xOf(activeBinIdx)}
            y1={padT}
            x2={xOf(activeBinIdx)}
            y2={padT + plotH}
            stroke="rgba(248, 250, 252, 0.55)"
            strokeDasharray="3 2"
          />
        )}
      </svg>
    </div>
  )
}

/**
 * Completed lap-by-lap time comparison chart for Human vs AI.
 */
export function LapHistoryChart({ humanLaps, aiLaps, aiName }) {
  const height = 200
  const padL = 52
  const padR = 20
  const padT = 20
  const padB = 30
  const plotW = SVG_W - padL - padR
  const plotH = height - padT - padB

  const maxLapCount = Math.max(humanLaps?.length || 0, aiLaps?.length || 0)
  const allTimes = [...(humanLaps || []), ...(aiLaps || [])].filter((v) => typeof v === 'number' && v > 0)

  if (maxLapCount === 0 || allTimes.length === 0) {
    return (
      <div className="analytics-chart-box" style={{ padding: 24, textAlign: 'center', fontFamily: 'var(--font-mono)', fontSize: '0.78rem', color: '#64748b' }}>
        No completed laps recorded yet — partial laps are excluded from lap-time progression.
      </div>
    )
  }

  const rawMin = Math.min(...allTimes)
  const rawMax = Math.max(...allTimes)
  const margin = Math.max(1.5, (rawMax - rawMin) * 0.25)
  const yMin = Math.max(0, Math.floor((rawMin - margin) * 2) / 2)
  const yMax = Math.ceil((rawMax + margin) * 2) / 2

  const xOf = (idx) =>
    maxLapCount === 1 ? padL + plotW * 0.5 : padL + (idx / (maxLapCount - 1)) * plotW
  const yOf = (t) => padT + plotH * (1 - (t - yMin) / (yMax - yMin || 1))

  const buildLine = (arr) =>
    (arr || [])
      .map((t, idx) => `${idx === 0 ? 'M' : 'L'}${xOf(idx).toFixed(1)},${yOf(t).toFixed(1)}`)
      .join(' ')

  const ticks = [yMin, (yMin + yMax) * 0.5, yMax]

  return (
    <div className="analytics-chart-box">
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 6 }}>
        <span style={{ fontFamily: 'var(--font-mono)', fontSize: '0.72rem', fontWeight: 700, color: '#e2e8f0' }}>
          COMPLETED LAP TIME PROGRESSION (SECONDS)
        </span>
        <div className="analytics-legend">
          <span><span className="analytics-dot" style={{ background: '#ff9500' }} />SHAKIR ({humanLaps.length} laps)</span>
          <span><span className="analytics-dot" style={{ background: '#00d4ff' }} />{aiName} ({aiLaps.length} laps)</span>
        </div>
      </div>
      <svg viewBox={`0 0 ${SVG_W} ${height}`} style={{ width: '100%', height: 'auto', display: 'block' }}>
        {ticks.map((tk, idx) => {
          const y = yOf(tk)
          return (
            <g key={idx}>
              <line x1={padL} y1={y} x2={padL + plotW} y2={y} stroke="rgba(148, 163, 184, 0.12)" />
              <text x={padL - 8} y={y + 3} textAnchor="end" fill="#64748b" fontSize="9.5" fontFamily="monospace">
                {tk.toFixed(1)}s
              </text>
            </g>
          )
        })}

        {humanLaps.length > 1 && <path d={buildLine(humanLaps)} fill="none" stroke="#ff9500" strokeWidth="2.4" />}
        {aiLaps.length > 1 && <path d={buildLine(aiLaps)} fill="none" stroke="#00d4ff" strokeWidth="2.4" />}

        {humanLaps.map((t, idx) => (
          <g key={`h-${idx}`}>
            <circle cx={xOf(idx)} cy={yOf(t)} r="4.5" fill="#ff9500" stroke="#080d18" strokeWidth="1.5" />
            <text x={xOf(idx)} y={yOf(t) - 9} textAnchor="middle" fill="#ff9500" fontSize="9.5" fontFamily="monospace">
              {t.toFixed(2)}s
            </text>
          </g>
        ))}

        {aiLaps.map((t, idx) => (
          <g key={`a-${idx}`}>
            <circle cx={xOf(idx)} cy={yOf(t)} r="4.5" fill="#00d4ff" stroke="#080d18" strokeWidth="1.5" />
            <text x={xOf(idx)} y={yOf(t) + 15} textAnchor="middle" fill="#00d4ff" fontSize="9.5" fontFamily="monospace">
              {t.toFixed(2)}s
            </text>
          </g>
        ))}

        {Array.from({ length: maxLapCount }, (_, idx) => (
          <text
            key={idx}
            x={xOf(idx)}
            y={height - 8}
            textAnchor="middle"
            fill="#94a3b8"
            fontSize="10"
            fontFamily="monospace"
          >
            LAP {idx + 1}
          </text>
        ))}
      </svg>
    </div>
  )
}

/**
 * Horizontal diverging delta chart for Sector 1, 2, 3 (AI - Human seconds).
 */
export function SectorDeltaChart({ sectorRows }) {
  const height = 148
  const padL = 96
  const padR = 96
  const validDeltas = sectorRows.map((r) => (r.delta !== null ? Math.abs(r.delta) : 0))
  const maxAbs = Math.max(0.5, ...validDeltas)
  const center = SVG_W * 0.5
  const maxBar = center - Math.max(padL, padR) - 16

  return (
    <div className="analytics-chart-box">
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 6 }}>
        <span style={{ fontFamily: 'var(--font-mono)', fontSize: '0.7rem', color: '#94a3b8' }}>
          SECTOR TIME DELTA GRAPH (LEFT = AI FASTER · RIGHT = SHAKIR FASTER)
        </span>
      </div>
      <svg viewBox={`0 0 ${SVG_W} ${height}`} style={{ width: '100%', height: 'auto', display: 'block' }}>
        <line x1={center} y1={12} x2={center} y2={height - 12} stroke="rgba(226, 232, 240, 0.35)" />
        {sectorRows.map((row, idx) => {
          const y = 20 + idx * 32
          const d = row.delta
          const barW = d !== null ? (Math.abs(d) / maxAbs) * maxBar : 0
          const aiFaster = d !== null && d < -0.02
          const humanFaster = d !== null && d > 0.02
          const barX = d !== null && d < 0 ? center - barW : center
          const color = aiFaster ? '#00d4ff' : humanFaster ? '#ff9500' : '#94a3b8'
          return (
            <g key={row.label}>
              <text x={12} y={y + 13} fill="#e2e8f0" fontSize="10.5" fontFamily="monospace" fontWeight="700">
                {row.label}
              </text>
              <rect x={center - maxBar} y={y + 2} width={maxBar * 2} height={15} rx="3" fill="rgba(30, 41, 59, 0.45)" />
              {d !== null && barW > 0 && (
                <rect x={barX} y={y + 2} width={Math.max(3, barW)} height={15} rx="3" fill={color} fillOpacity="0.82" />
              )}
              <text x={SVG_W - 12} y={y + 13} textAnchor="end" fill={color} fontSize="10.5" fontFamily="monospace" fontWeight="700">
                {d === null ? 'N/A' : `${d >= 0 ? '+' : ''}${d.toFixed(3)}s`}
              </text>
            </g>
          )
        })}
      </svg>
    </div>
  )
}
