import { useEffect, useMemo, useState } from 'react'
import {
  getAnalyticsStoreSnapshot,
  saveCompletedRaceSession,
  subscribeAnalyticsStore,
} from '../utils/raceAnalyticsStore'
import { getSharedSimSnapshot, HIDDEN_NEURON_NAMES, OUTPUT_NEURON_NAMES, SENSOR_SPECS } from '../utils/xaiAdapter'
import { LapHistoryChart, SectorDeltaChart, SpeedDeltaChart, TelemetrySeriesChart } from './AnalyticsCharts'
import './Analytics.css'

const AI_MODEL_IDS = ['prime', 'v2', 'v1']

function fmtLap(sec) {
  if (sec === null || sec === undefined || !Number.isFinite(sec) || sec <= 0) return 'N/A'
  const mins = Math.floor(sec / 60)
  const rem = sec % 60
  const whole = Math.floor(rem)
  const ms = Math.round((rem - whole) * 1000)
  if (mins > 0) {
    return `${mins}:${whole.toString().padStart(2, '0')}.${ms.toString().padStart(3, '0')}`
  }
  return `${sec.toFixed(3)}s`
}

function fmtSec(sec, digits = 3) {
  if (sec === null || sec === undefined || !Number.isFinite(sec)) return 'N/A'
  return `${sec.toFixed(digits)}s`
}

function fmtVal(val, digits = 1, unit = '') {
  if (val === null || val === undefined || !Number.isFinite(val)) return 'N/A'
  return `${val.toFixed(digits)}${unit}`
}

function fmtSigned(val, digits = 2, unit = '') {
  if (val === null || val === undefined || !Number.isFinite(val)) return 'N/A'
  return `${val >= 0 ? '+' : ''}${val.toFixed(digits)}${unit}`
}

/**
 * Evaluates comparison indicator strictly when both numbers are valid.
 * betterDirection: 'lower' | 'higher'
 */
function compareMetric(humanVal, aiVal, betterDirection, relTolerance = 0.015) {
  if (
    humanVal === null ||
    humanVal === undefined ||
    aiVal === null ||
    aiVal === undefined ||
    !Number.isFinite(humanVal) ||
    !Number.isFinite(aiVal)
  ) {
    return { status: 'na', label: 'N/A', cls: 'adv-na', delta: null }
  }

  const delta = aiVal - humanVal
  const scale = Math.max(Math.abs(humanVal), Math.abs(aiVal), 1)
  if (Math.abs(delta) <= scale * relTolerance && Math.abs(delta) < 0.05) {
    return { status: 'similar', label: 'Similar', cls: 'adv-similar', delta }
  }
  const aiBetter = betterDirection === 'lower' ? aiVal < humanVal : aiVal > humanVal
  if (Math.abs(delta) / scale <= relTolerance) {
    return { status: 'similar', label: 'Similar', cls: 'adv-similar', delta }
  }
  return aiBetter
    ? { status: 'ai', label: 'AI Advantage', cls: 'adv-ai', delta }
    : { status: 'human', label: 'Human Advantage', cls: 'adv-human', delta }
}

function pickDefaultAiId(cars) {
  const aiCars = (cars || []).filter((c) => !c.isPlayer)
  if (aiCars.length === 0) return 'prime'
  const sorted = [...aiCars].sort((a, b) => {
    if (b.completedLapsCount !== a.completedLapsCount) {
      return b.completedLapsCount - a.completedLapsCount
    }
    const aLap = a.bestLapSec ?? Infinity
    const bLap = b.bestLapSec ?? Infinity
    if (aLap !== bLap) return aLap - bLap
    return (b.completionPct || 0) - (a.completionPct || 0)
  })
  return sorted[0]?.id || 'prime'
}

function findStrongestAndWeakestSector(car) {
  if (!car) return { strongest: 'N/A', weakest: 'N/A' }
  const avg = car.sectors?.avg
  const pairs = [
    { name: 'Sector 1', t: avg?.s1 },
    { name: 'Sector 2', t: avg?.s2 },
    { name: 'Sector 3', t: avg?.s3 },
  ].filter((s) => s.t !== null && s.t !== undefined && Number.isFinite(s.t))
  if (pairs.length < 2) {
    return {
      strongest: pairs.length === 1 ? `${pairs[0].name} (${pairs[0].t.toFixed(2)}s)` : 'N/A',
      weakest: 'N/A',
    }
  }
  pairs.sort((a, b) => a.t - b.t)
  return {
    strongest: `${pairs[0].name} (${pairs[0].t.toFixed(3)}s)`,
    weakest: `${pairs[pairs.length - 1].name} (${pairs[pairs.length - 1].t.toFixed(3)}s)`,
  }
}

export default function Analytics({ data }) {
  const [store, setStore] = useState(getAnalyticsStoreSnapshot)
  const [sessionSource, setSessionSource] = useState('completed:0') // 'completed:idx' | 'live'
  const [selectedAiId, setSelectedAiId] = useState(null)
  const [sectorMode, setSectorMode] = useState('best') // 'best' | 'avg'
  const [hoverBinIdx, setHoverBinIdx] = useState(null)
  const [inspectBinIdx, setInspectBinIdx] = useState(19) // Default near C3 hairpin (38%)

  useEffect(() => {
    if (data?.session) {
      saveCompletedRaceSession(data.session)
    }
    return subscribeAnalyticsStore(() => setStore(getAnalyticsStoreSnapshot()))
  }, [data])

  const activeSession = useMemo(() => {
    if (sessionSource === 'live') {
      return store.liveSession || null
    }
    const idxMatch = /^completed:(\d+)$/.exec(sessionSource)
    const idx = idxMatch ? Number(idxMatch[1]) : 0
    if (store.completedSessions[idx]) {
      return store.completedSessions[idx]
    }
    if (data?.session) return data.session
    if (store.completedSessions[0]) return store.completedSessions[0]
    return store.liveSession || null
  }, [sessionSource, store, data])

  const isViewingLive =
    activeSession &&
    ((sessionSource === 'live' && store.liveSession?.sessionId === activeSession.sessionId) ||
      !activeSession.isComplete)

  const humanCar = useMemo(
    () => activeSession?.cars?.find((c) => c.isPlayer) || null,
    [activeSession]
  )

  const aiCars = useMemo(
    () => (activeSession?.cars || []).filter((c) => !c.isPlayer),
    [activeSession]
  )

  const effectiveAiId = useMemo(() => {
    if (selectedAiId && aiCars.some((c) => c.id === selectedAiId)) return selectedAiId
    return pickDefaultAiId(activeSession?.cars)
  }, [selectedAiId, aiCars, activeSession])

  const selectedAi = useMemo(
    () => aiCars.find((c) => c.id === effectiveAiId) || aiCars[0] || null,
    [aiCars, effectiveAiId]
  )

  // Read-only AI training snapshot (kept separate from race analytics)
  const trainingBaseline = useMemo(() => getSharedSimSnapshot(), [])

  // Leaderboard ranked cleanly: Completed laps DESC -> Best lap ASC -> Completion % DESC
  const rankedCars = useMemo(() => {
    if (!activeSession?.cars) return []
    return [...activeSession.cars].sort((a, b) => {
      if (b.completedLapsCount !== a.completedLapsCount) {
        return b.completedLapsCount - a.completedLapsCount
      }
      const la = a.bestLapSec ?? Infinity
      const lb = b.bestLapSec ?? Infinity
      if (la !== lb) return la - lb
      return (b.completionPct || 0) - (a.completionPct || 0)
    })
  }, [activeSession])

  // Scorecard rows (Section 2)
  const scorecardRows = useMemo(() => {
    const h = humanCar
    const a = selectedAi
    const comparableCompletedLaps =
      (h?.completedLapsCount || 0) > 0 && (a?.completedLapsCount || 0) > 0

    const bestCmp = comparableCompletedLaps
      ? compareMetric(h?.bestLapSec, a?.bestLapSec, 'lower')
      : { status: 'na', label: 'N/A', cls: 'adv-na', delta: null }
    const avgCmp = comparableCompletedLaps
      ? compareMetric(h?.avgLapSec, a?.avgLapSec, 'lower')
      : { status: 'na', label: 'N/A', cls: 'adv-na', delta: null }

    const avgSpdCmp = compareMetric(h?.behaviour?.avgSpeed, a?.behaviour?.avgSpeed, 'higher')
    const topSpdCmp = compareMetric(h?.behaviour?.topSpeed, a?.behaviour?.topSpeed, 'higher')
    const consCmp = compareMetric(h?.lapStdDevSec, a?.lapStdDevSec, 'lower')
    const cornerCmp = compareMetric(h?.behaviour?.cornerAccuracy, a?.behaviour?.cornerAccuracy, 'higher')
    const colCmp = compareMetric(h?.incidents?.collisions, a?.incidents?.collisions, 'lower', 0.01)
    const compPctCmp = compareMetric(h?.completionPct, a?.completionPct, 'higher', 0.01)
    const smoothCmp = compareMetric(
      h?.behaviour?.steeringSmoothness,
      a?.behaviour?.steeringSmoothness,
      'higher'
    )

    return [
      {
        label: 'Best Lap Time',
        human: fmtLap(h?.bestLapSec),
        ai: fmtLap(a?.bestLapSec),
        delta: bestCmp.delta !== null ? fmtSigned(bestCmp.delta, 3, 's') : 'N/A',
        cmp: bestCmp,
      },
      {
        label: 'Average Lap Time',
        human: fmtLap(h?.avgLapSec),
        ai: fmtLap(a?.avgLapSec),
        delta: avgCmp.delta !== null ? fmtSigned(avgCmp.delta, 3, 's') : 'N/A',
        cmp: avgCmp,
      },
      {
        label: 'Average Speed',
        human: fmtVal(h?.behaviour?.avgSpeed, 1, ' km/h'),
        ai: fmtVal(a?.behaviour?.avgSpeed, 1, ' km/h'),
        delta: avgSpdCmp.delta !== null ? fmtSigned(avgSpdCmp.delta, 1, ' km/h') : 'N/A',
        cmp: avgSpdCmp,
      },
      {
        label: 'Maximum Speed',
        human: fmtVal(h?.behaviour?.topSpeed, 1, ' km/h'),
        ai: fmtVal(a?.behaviour?.topSpeed, 1, ' km/h'),
        delta: topSpdCmp.delta !== null ? fmtSigned(topSpdCmp.delta, 1, ' km/h') : 'N/A',
        cmp: topSpdCmp,
      },
      {
        label: 'Lap Consistency (σ)',
        human: h ? (h.lapStdDevSec !== null ? `±${h.lapStdDevSec.toFixed(3)}s` : 'N/A (<2 laps)') : 'N/A',
        ai: a ? (a.lapStdDevSec !== null ? `±${a.lapStdDevSec.toFixed(3)}s` : 'N/A (<2 laps)') : 'N/A',
        delta: consCmp.delta !== null ? fmtSigned(consCmp.delta, 3, 's') : 'N/A',
        cmp: consCmp,
      },
      {
        label: 'Cornering Accuracy',
        human: fmtVal(h?.behaviour?.cornerAccuracy, 1, '%'),
        ai: fmtVal(a?.behaviour?.cornerAccuracy, 1, '%'),
        delta: cornerCmp.delta !== null ? fmtSigned(cornerCmp.delta, 1, '%') : 'N/A',
        cmp: cornerCmp,
      },
      {
        label: 'Collision Count',
        human: h ? String(h.incidents.collisions) : 'N/A',
        ai: a ? String(a.incidents.collisions) : 'N/A',
        delta: colCmp.delta !== null ? fmtSigned(colCmp.delta, 0) : 'N/A',
        cmp: colCmp,
      },
      {
        label: 'Track Completion',
        human: fmtVal(h?.completionPct, 1, '%'),
        ai: fmtVal(a?.completionPct, 1, '%'),
        delta: compPctCmp.delta !== null ? fmtSigned(compPctCmp.delta, 1, '%') : 'N/A',
        cmp: compPctCmp,
      },
      {
        label: 'Steering Smoothness',
        human: fmtVal(h?.behaviour?.steeringSmoothness, 1, '/100'),
        ai: fmtVal(a?.behaviour?.steeringSmoothness, 1, '/100'),
        delta: smoothCmp.delta !== null ? fmtSigned(smoothCmp.delta, 1) : 'N/A',
        cmp: smoothCmp,
      },
      {
        label: 'Braking Efficiency',
        human: h ? 'N/A (Auto Throttle)' : 'N/A',
        ai: a
          ? a.behaviour.brakeEfficiency !== null
            ? `${a.behaviour.brakeEfficiency.toFixed(1)}%`
            : 'N/A (0 brake events)'
          : 'N/A',
        delta: 'AI Only',
        cmp: { status: 'na', label: 'N/A (AI Only)', cls: 'adv-na', delta: null },
      },
    ]
  }, [humanCar, selectedAi])

  // Sector Comparison rows (Section 3)
  const sectorRows = useMemo(() => {
    const hSec = sectorMode === 'best' ? humanCar?.sectors?.best : humanCar?.sectors?.avg
    const aSec = sectorMode === 'best' ? selectedAi?.sectors?.best : selectedAi?.sectors?.avg
    return [
      { key: 's1', label: 'SECTOR 1 (0–33%)', hVal: hSec?.s1 ?? null, aVal: aSec?.s1 ?? null },
      { key: 's2', label: 'SECTOR 2 (33–67%)', hVal: hSec?.s2 ?? null, aVal: aSec?.s2 ?? null },
      { key: 's3', label: 'SECTOR 3 (67–100%)', hVal: hSec?.s3 ?? null, aVal: aSec?.s3 ?? null },
      { key: 'total', label: 'TOTAL COMPLETED LAP', hVal: hSec?.total ?? null, aVal: aSec?.total ?? null },
    ].map((r) => {
      const cmp = compareMetric(r.hVal, r.aVal, 'lower', 0.008)
      return { ...r, delta: cmp.delta, cmp }
    })
  }, [humanCar, selectedAi, sectorMode])

  // Synchronized bin inspection for Section 4 & Section 7
  const activeInspectIdx = hoverBinIdx !== null ? hoverBinIdx : inspectBinIdx
  const activeCornerZone = useMemo(() => {
    if (!activeSession?.cornerZones) return null
    const pct = (activeInspectIdx + 0.5) / 50
    return activeSession.cornerZones.find((z) => pct >= z.startPct && pct <= z.endPct) || null
  }, [activeSession, activeInspectIdx])

  const nnBinHuman = humanCar?.progressProfile?.[activeInspectIdx] || null
  const nnBinAi = selectedAi?.progressProfile?.[activeInspectIdx] || null

  // Grounded evidence summary bullets (Section 9)
  const evidenceFindings = useMemo(() => {
    if (!humanCar || !selectedAi) return []
    const items = []
    if (humanCar.bestLapSec !== null && selectedAi.bestLapSec !== null) {
      const d = selectedAi.bestLapSec - humanCar.bestLapSec
      if (Math.abs(d) < 0.15) {
        items.push(`Best completed lap pace is nearly identical (within ${Math.abs(d).toFixed(3)}s).`)
      } else if (d < 0) {
        items.push(
          `${selectedAi.name} set a faster best completed lap by ${Math.abs(d).toFixed(3)}s (${fmtLap(selectedAi.bestLapSec)} vs ${fmtLap(humanCar.bestLapSec)}).`
        )
      } else {
        items.push(
          `SHAKIR set a faster best completed lap by ${d.toFixed(3)}s (${fmtLap(humanCar.bestLapSec)} vs ${fmtLap(selectedAi.bestLapSec)}).`
        )
      }
    } else {
      items.push('Direct lap-time comparison requires at least 1 completed lap from both drivers.')
    }

    if (humanCar.lapStdDevSec !== null && selectedAi.lapStdDevSec !== null) {
      const moreConsistent =
        selectedAi.lapStdDevSec < humanCar.lapStdDevSec ? selectedAi.name : 'SHAKIR'
      items.push(
        `${moreConsistent} showed lower lap-time variance (σ: SHAKIR ±${humanCar.lapStdDevSec.toFixed(3)}s vs ${selectedAi.name} ±${selectedAi.lapStdDevSec.toFixed(3)}s).`
      )
    }

    if (
      humanCar.behaviour.steeringSmoothness !== null &&
      selectedAi.behaviour.steeringSmoothness !== null
    ) {
      const smoother =
        selectedAi.behaviour.steeringSmoothness > humanCar.behaviour.steeringSmoothness
          ? selectedAi.name
          : 'SHAKIR'
      items.push(
        `Steering smoothness scored higher for ${smoother} (${selectedAi.behaviour.steeringSmoothness.toFixed(1)} AI vs ${humanCar.behaviour.steeringSmoothness.toFixed(1)} Human; ${selectedAi.behaviour.steerCorrections} vs ${humanCar.behaviour.steerCorrections} steering corrections).`
      )
    }

    const hInc = humanCar.incidents.collisions + humanCar.incidents.recoveries
    const aInc = selectedAi.incidents.collisions + selectedAi.incidents.recoveries
    items.push(
      `Incidents recorded: SHAKIR logged ${humanCar.incidents.collisions} collision(s) and ${humanCar.incidents.recoveries} recovery(s); ${selectedAi.name} logged ${selectedAi.incidents.collisions} collision(s) and ${selectedAi.incidents.recoveries} recovery(s).`
    )
    if (hInc === 0 && aInc === 0) {
      items[items.length - 1] += ' Both completed the session with zero collisions and zero stall recoveries.'
    }
    return items
  }, [humanCar, selectedAi])

  const humanSectorSummary = useMemo(() => findStrongestAndWeakestSector(humanCar), [humanCar])
  const aiSectorSummary = useMemo(() => findStrongestAndWeakestSector(selectedAi), [selectedAi])

  const unevenLapCount =
    humanCar &&
    selectedAi &&
    (humanCar.completedLapsCount !== selectedAi.completedLapsCount ||
      humanCar.hasPartialLap ||
      selectedAi.hasPartialLap)

  return (
    <div className="analytics-page">
      {/* HEADER + SESSION & AI MODEL SELECTOR */}
      <div className="glass analytics-topbar">
        <div>
          <div className="analytics-kicker">MOTORSPORT TELEMETRY WORKSTATION</div>
          <h1 className="analytics-heading">HUMAN VS AUTONOMOUS PERFORMANCE ANALYTICS</h1>
          <div className="analytics-subline">
            {activeSession
              ? `${activeSession.circuitName} · Target: ${activeSession.totalLaps} Laps · AI Policy: ${activeSession.modelLabel} · Race Duration: ${fmtSec(activeSession.totalTimeSec, 2)}`
              : 'Waiting for Race Arena telemetry session (SHAKIR vs Neural-X V1 / V2 / Prime)'}
          </div>
        </div>

        <div className="analytics-controls">
          {store.completedSessions.length > 0 && (
            <div className="analytics-pill-group">
              <span className="analytics-pill-label">Session</span>
              {store.completedSessions.slice(0, 3).map((sess, idx) => (
                <button
                  key={sess.sessionId}
                  className={`analytics-pill-btn ${sessionSource === `completed:${idx}` ? 'active' : ''}`}
                  onClick={() => setSessionSource(`completed:${idx}`)}
                >
                  #{idx + 1} · {sess.totalLaps}L
                </button>
              ))}
              {store.liveSession && (
                <button
                  className={`analytics-pill-btn ${sessionSource === 'live' ? 'warn-active' : ''}`}
                  onClick={() => setSessionSource('live')}
                >
                  LIVE (PARTIAL)
                </button>
              )}
            </div>
          )}

          <div className="analytics-pill-group">
            <span className="analytics-pill-label">AI Model</span>
            {AI_MODEL_IDS.map((id) => {
              const car = aiCars.find((c) => c.id === id)
              const label =
                id === 'prime' ? 'Neural-X Prime' : id === 'v2' ? 'Neural-X V2' : 'Neural-X V1'
              return (
                <button
                  key={id}
                  className={`analytics-pill-btn ${effectiveAiId === id ? 'active' : ''}`}
                  disabled={aiCars.length > 0 && !car}
                  onClick={() => setSelectedAiId(id)}
                >
                  {label}
                </button>
              )
            })}
          </div>
        </div>
      </div>

      {/* INTEGRITY / SESSION BANNERS */}
      {!activeSession && (
        <div className="analytics-banner">
          <div>
            <strong>NO RACE TELEMETRY RECORDED YET:</strong> All race scorecard, lap-time, sector,
            and telemetry values below display <code>N/A</code> rather than synthetic numbers. Complete a
            race in <strong>Race Arena</strong> (1, 3, or 5 laps) to record real Human vs AI telemetry.
          </div>
          {trainingBaseline.state && (
            <div style={{ color: '#38bdf8' }}>
              Training Baseline Available (AI Learning Gen {trainingBaseline.state.generation} · Best
              Fit: {trainingBaseline.state.stats?.bestFitness?.toFixed(0) ?? 'N/A'})
            </div>
          )}
        </div>
      )}

      {isViewingLive && (
        <div className="analytics-banner">
          <div>
            <strong>PARTIAL / IN-PROGRESS SESSION:</strong> Historical completed race results remain
            separate. Only genuinely completed laps and recorded sectors are included in lap-time
            comparisons.
          </div>
        </div>
      )}

      {!isViewingLive && unevenLapCount && (
        <div className="analytics-banner info">
          <div>
            <strong>UNEQUAL LAP COUNTS DETECTED:</strong> SHAKIR completed{' '}
            {humanCar.completedLapsCount} lap(s), {selectedAi.name} completed{' '}
            {selectedAi.completedLapsCount} lap(s). Partial laps are excluded from lap &amp; sector
            time comparisons so incomplete runs are never compared against full laps.
          </div>
        </div>
      )}

      {/* SECTION 2: HUMAN VS AI PERFORMANCE SCORECARD */}
      <section className="glass analytics-section">
        <div className="analytics-sec-head">
          <div>
            <div className="analytics-sec-kicker">SECTION 01 · DIRECT BENCHMARK</div>
            <h2 className="analytics-sec-title">Human vs AI Performance Scorecard</h2>
          </div>
          <div className="analytics-sec-note">
            SHAKIR (Human) vs {selectedAi?.name || 'Selected AI'} ·{' '}
            {activeSession ? activeSession.modelLabel : 'No session'}
          </div>
        </div>

        <div className="analytics-table-wrap">
          <table className="analytics-table">
            <thead>
              <tr>
                <th>Metric</th>
                <th className="num" style={{ color: '#ff9500' }}>SHAKIR (Human)</th>
                <th className="num" style={{ color: '#00d4ff' }}>{selectedAi?.name || 'AI Model'}</th>
                <th className="num">Difference (AI vs Human)</th>
                <th className="center">Indicator</th>
              </tr>
            </thead>
            <tbody>
              {scorecardRows.map((row) => (
                <tr key={row.label}>
                  <td style={{ color: '#e2e8f0', fontWeight: 600 }}>{row.label}</td>
                  <td className="num val-human">{row.human}</td>
                  <td className="num val-ai">{row.ai}</td>
                  <td className="num">{row.delta}</td>
                  <td className="center">
                    <span className={`adv-badge ${row.cmp.cls}`}>{row.cmp.label}</span>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>

        {/* All-4 Driver Session Standings */}
        <div className="analytics-subcard">
          <div className="analytics-subcard-title">
            <span>SESSION FIELD OVERVIEW (SHAKIR + ALL AUTONOMOUS MODELS)</span>
            <span>Sorted by Completed Laps → Fastest Lap</span>
          </div>
          <div className="analytics-table-wrap">
            <table className="analytics-table">
              <thead>
                <tr>
                  <th>Pos</th>
                  <th>Driver / Model</th>
                  <th className="center">Role</th>
                  <th className="num">Completed Laps</th>
                  <th className="num">Track %</th>
                  <th className="num">Best Lap</th>
                  <th className="num">Avg Lap</th>
                  <th className="num">Avg Speed</th>
                  <th className="num">Top Speed</th>
                  <th className="num">Collisions</th>
                  <th className="num">Recoveries</th>
                </tr>
              </thead>
              <tbody>
                {rankedCars.length === 0 ? (
                  <tr>
                    <td colSpan={11} className="center val-muted">
                      No recorded race field data — N/A
                    </td>
                  </tr>
                ) : (
                  rankedCars.map((c, idx) => (
                    <tr
                      key={c.id}
                      style={{
                        background:
                          c.id === effectiveAiId ? 'rgba(0, 212, 255, 0.06)' : undefined,
                      }}
                    >
                      <td style={{ fontWeight: 700, color: idx === 0 ? '#00ff88' : '#cbd5e1' }}>
                        P{idx + 1}
                      </td>
                      <td className={c.isPlayer ? 'val-human' : 'val-ai'}>{c.name}</td>
                      <td className="center">{c.role}</td>
                      <td className="num">
                        {c.completedLapsCount} / {c.totalLapsScheduled}
                      </td>
                      <td className="num">{fmtVal(c.completionPct, 1, '%')}</td>
                      <td className="num">{fmtLap(c.bestLapSec)}</td>
                      <td className="num">{fmtLap(c.avgLapSec)}</td>
                      <td className="num">{fmtVal(c.behaviour.avgSpeed, 1, ' km/h')}</td>
                      <td className="num">{fmtVal(c.behaviour.topSpeed, 1, ' km/h')}</td>
                      <td className="num">{c.incidents.collisions}</td>
                      <td className="num">{c.incidents.recoveries}</td>
                    </tr>
                  ))
                )}
              </tbody>
            </table>
          </div>
        </div>
      </section>

      {/* SECTION 3: LAP TIME & SECTOR ANALYSIS */}
      <section className="glass analytics-section">
        <div className="analytics-sec-head">
          <div>
            <div className="analytics-sec-kicker">SECTION 02 · SECTOR BREAKDOWN</div>
            <h2 className="analytics-sec-title">Lap Time &amp; 3-Sector Timing Analysis</h2>
          </div>
          <div className="analytics-pill-group">
            <button
              className={`analytics-pill-btn ${sectorMode === 'best' ? 'active' : ''}`}
              onClick={() => setSectorMode('best')}
            >
              Best Completed Lap
            </button>
            <button
              className={`analytics-pill-btn ${sectorMode === 'avg' ? 'active' : ''}`}
              onClick={() => setSectorMode('avg')}
            >
              Avg Completed Sectors
            </button>
          </div>
        </div>

        <div className="analytics-grid-2">
          <div className="analytics-table-wrap">
            <table className="analytics-table">
              <thead>
                <tr>
                  <th>Timing Segment</th>
                  <th className="num" style={{ color: '#ff9500' }}>SHAKIR</th>
                  <th className="num" style={{ color: '#00d4ff' }}>{selectedAi?.name || 'AI'}</th>
                  <th className="num">Delta (AI−H)</th>
                  <th className="center">Faster Driver</th>
                </tr>
              </thead>
              <tbody>
                {sectorRows.map((row) => (
                  <tr key={row.key}>
                    <td style={{ color: '#e2e8f0', fontWeight: 600 }}>{row.label}</td>
                    <td className="num val-human">{fmtSec(row.hVal)}</td>
                    <td className="num val-ai">{fmtSec(row.aVal)}</td>
                    <td className="num">
                      {row.delta !== null ? fmtSigned(row.delta, 3, 's') : 'N/A'}
                    </td>
                    <td className="center">
                      <span className={`adv-badge ${row.cmp.cls}`}>
                        {row.cmp.status === 'ai'
                          ? `${selectedAi?.name || 'AI'} Faster`
                          : row.cmp.status === 'human'
                            ? 'SHAKIR Faster'
                            : row.cmp.label}
                      </span>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>

          <SectorDeltaChart sectorRows={sectorRows.slice(0, 3)} />
        </div>

        <LapHistoryChart
          humanLaps={humanCar?.lapTimes || []}
          aiLaps={selectedAi?.lapTimes || []}
          aiName={selectedAi?.name || 'AI Model'}
        />
      </section>

      {/* SECTION 4: SYNCHRONIZED DRIVING BEHAVIOUR TELEMETRY */}
      <section className="glass analytics-section">
        <div className="analytics-sec-head">
          <div>
            <div className="analytics-sec-kicker">SECTION 03 · TRACK-ALIGNED TRACES (0%–100%)</div>
            <h2 className="analytics-sec-title">Synchronized Driving Behaviour Telemetry</h2>
          </div>
          <div className="analytics-sec-note">
            {hoverBinIdx !== null
              ? `Crosshair @ ${activeInspectIdx * 2 + 1}% Progress · κ = ${nnBinHuman?.curvature?.toFixed(1) ?? nnBinAi?.curvature?.toFixed(1) ?? 'N/A'} ${activeCornerZone ? `(${activeCornerZone.id} · S${activeCornerZone.sector})` : '(Straight)'}`
              : 'Hover across any chart to inspect synchronized Speed, Steering, and Throttle/Brake by track progress'}
          </div>
        </div>

        {/* Telemetry Summary KPIs */}
        <div className="analytics-kpi-row">
          <div className="analytics-kpi">
            <div className="analytics-kpi-lbl">Corner Entry Avg (H / AI)</div>
            <div className="analytics-kpi-val">
              <span className="val-human">{fmtVal(humanCar?.behaviour?.avgCornerEntrySpeed, 0)}</span>
              {' / '}
              <span className="val-ai">{fmtVal(selectedAi?.behaviour?.avgCornerEntrySpeed, 0)}</span>
              <span style={{ fontSize: '0.68rem', color: '#64748b' }}> km/h</span>
            </div>
          </div>
          <div className="analytics-kpi">
            <div className="analytics-kpi-lbl">Corner Exit Avg (H / AI)</div>
            <div className="analytics-kpi-val">
              <span className="val-human">{fmtVal(humanCar?.behaviour?.avgCornerExitSpeed, 0)}</span>
              {' / '}
              <span className="val-ai">{fmtVal(selectedAi?.behaviour?.avgCornerExitSpeed, 0)}</span>
              <span style={{ fontSize: '0.68rem', color: '#64748b' }}> km/h</span>
            </div>
          </div>
          <div className="analytics-kpi">
            <div className="analytics-kpi-lbl">Steer Corrections (H / AI)</div>
            <div className="analytics-kpi-val">
              <span className="val-human">{humanCar ? humanCar.behaviour.steerCorrections : 'N/A'}</span>
              {' / '}
              <span className="val-ai">{selectedAi ? selectedAi.behaviour.steerCorrections : 'N/A'}</span>
            </div>
          </div>
          <div className="analytics-kpi">
            <div className="analytics-kpi-lbl">Steer Bias L% / R% (Human)</div>
            <div className="analytics-kpi-val" style={{ fontSize: '0.84rem' }}>
              {humanCar
                ? `${fmtVal(humanCar.behaviour.steerLeftPct, 0, '%')} L · ${fmtVal(humanCar.behaviour.steerRightPct, 0, '%')} R`
                : 'N/A'}
            </div>
          </div>
          <div className="analytics-kpi">
            <div className="analytics-kpi-lbl">AI Throttle / Brake Time</div>
            <div className="analytics-kpi-val" style={{ fontSize: '0.84rem' }}>
              {selectedAi
                ? `${fmtVal(selectedAi.behaviour.accelTimePct, 0, '%')} Acc · ${fmtVal(selectedAi.behaviour.brakeTimePct, 1, '%')} Brk`
                : 'N/A'}
            </div>
          </div>
          <div className="analytics-kpi">
            <div className="analytics-kpi-lbl">AI Brake Events / Peak</div>
            <div className="analytics-kpi-val" style={{ fontSize: '0.84rem' }}>
              {selectedAi
                ? `${selectedAi.behaviour.brakeEvents ?? 0} ev · ${fmtVal((selectedAi.behaviour.brakePeak ?? 0) * 100, 0, '%')}`
                : 'N/A'}
            </div>
          </div>
        </div>

        {/* A. Speed Telemetry + Signed Speed Delta */}
        <TelemetrySeriesChart
          title="A. SPEED TELEMETRY ACROSS CIRCUIT"
          unitLabel="km/h · aligned by track progress"
          cornerZones={activeSession?.cornerZones}
          humanBins={humanCar?.progressProfile}
          aiBins={selectedAi?.progressProfile}
          yMin={0}
          yMax={210}
          yTicks={[0, 50, 100, 150, 200]}
          series={[
            { key: 'speed', label: 'SHAKIR Speed', color: '#ff9500', driver: 'human' },
            { key: 'speed', label: `${selectedAi?.name || 'AI'} Speed`, color: '#00d4ff', driver: 'ai' },
          ]}
          activeBinIdx={activeInspectIdx}
          onHoverBin={setHoverBinIdx}
          valueFormatter={(v) => `${v.toFixed(1)} km/h`}
        />

        <SpeedDeltaChart
          humanBins={humanCar?.progressProfile}
          aiBins={selectedAi?.progressProfile}
          activeBinIdx={activeInspectIdx}
          onHoverBin={setHoverBinIdx}
        />

        {/* B & C Synchronized Steering + Throttle/Brake */}
        <div className="analytics-grid-2">
          <TelemetrySeriesChart
            title="B. STEERING INPUT VS AI OUTPUT"
            unitLabel="-1 Left / +1 Right"
            cornerZones={activeSession?.cornerZones}
            humanBins={humanCar?.progressProfile}
            aiBins={selectedAi?.progressProfile}
            yMin={-1}
            yMax={1}
            yTicks={[-1, -0.5, 0, 0.5, 1]}
            zeroLine
            series={[
              { key: 'steer', label: 'SHAKIR Steer', color: '#ff9500', driver: 'human' },
              { key: 'steer', label: `${selectedAi?.name || 'AI'} Steer`, color: '#00d4ff', driver: 'ai' },
            ]}
            activeBinIdx={activeInspectIdx}
            onHoverBin={setHoverBinIdx}
            valueFormatter={(v) => (v >= 0 ? `+${v.toFixed(2)} R` : `${v.toFixed(2)} L`)}
          />

          <TelemetrySeriesChart
            title="C. THROTTLE & BRAKING APPLICATION"
            unitLabel="0–1 normalized · Human = Auto Throttle (No Brake)"
            cornerZones={activeSession?.cornerZones}
            humanBins={humanCar?.progressProfile}
            aiBins={selectedAi?.progressProfile}
            yMin={0}
            yMax={1.05}
            yTicks={[0, 0.25, 0.5, 0.75, 1]}
            series={[
              { key: 'throttle', label: 'SHAKIR Auto-Throttle', color: '#ff9500', driver: 'human', dashed: true },
              { key: 'throttle', label: `${selectedAi?.name || 'AI'} Throttle`, color: '#00ff88', driver: 'ai' },
              { key: 'brake', label: `${selectedAi?.name || 'AI'} Brake`, color: '#ff3b5c', driver: 'ai' },
            ]}
            activeBinIdx={activeInspectIdx}
            onHoverBin={setHoverBinIdx}
            valueFormatter={(v) => `${(v * 100).toFixed(0)}%`}
          />
        </div>
      </section>

      {/* SECTION 5: CORNERING PERFORMANCE ANALYSIS */}
      <section className="glass analytics-section">
        <div className="analytics-sec-head">
          <div>
            <div className="analytics-sec-kicker">SECTION 04 · GEOMETRIC CORNER BREAKDOWN (C1–C6)</div>
            <h2 className="analytics-sec-title">Cornering Performance Analysis</h2>
          </div>
          <div className="analytics-sec-note">
            Corner boundaries detected directly from spline curvature |κ| ≥ 8.0 · Click a corner to inspect AI NN decisions below
          </div>
        </div>

        <div className="analytics-table-wrap">
          <table className="analytics-table">
            <thead>
              <tr>
                <th>Corner</th>
                <th className="center">Sector / Span</th>
                <th className="num">Peak κ</th>
                <th className="num" style={{ color: '#ff9500' }}>H Entry / Min / Exit</th>
                <th className="num" style={{ color: '#00d4ff' }}>AI Entry / Min / Exit</th>
                <th className="num">Corner Time (H / AI)</th>
                <th className="num">Steer Stability (H / AI)</th>
                <th className="num">Boundary Hits (H / AI)</th>
                <th className="center">Clean Completion</th>
              </tr>
            </thead>
            <tbody>
              {(humanCar?.cornerZones || selectedAi?.cornerZones || []).length === 0 ? (
                <tr>
                  <td colSpan={9} className="center val-muted">
                    No corner traversal telemetry recorded yet — N/A
                  </td>
                </tr>
              ) : (
                (humanCar?.cornerZones || selectedAi?.cornerZones || []).map((czRef, idx) => {
                  const hz = humanCar?.cornerZones?.[idx]
                  const az = selectedAi?.cornerZones?.[idx]
                  const midBin = Math.min(
                    49,
                    Math.max(0, Math.floor(((czRef.startPct + czRef.endPct) * 0.5) * 50))
                  )
                  return (
                    <tr
                      key={czRef.id}
                      style={{ cursor: 'pointer' }}
                      onClick={() => setInspectBinIdx(midBin)}
                    >
                      <td style={{ color: '#f8fafc', fontWeight: 700 }}>
                        {czRef.id} ({czRef.direction})
                      </td>
                      <td className="center">
                        S{czRef.sector} · {(czRef.startPct * 100).toFixed(0)}–{(czRef.endPct * 100).toFixed(0)}%
                      </td>
                      <td className="num">{czRef.peakK.toFixed(1)}</td>
                      <td className="num val-human">
                        {fmtVal(hz?.avgEntrySpeed, 0)} / {fmtVal(hz?.avgMinSpeed, 0)} / {fmtVal(hz?.avgExitSpeed, 0)}
                      </td>
                      <td className="num val-ai">
                        {fmtVal(az?.avgEntrySpeed, 0)} / {fmtVal(az?.avgMinSpeed, 0)} / {fmtVal(az?.avgExitSpeed, 0)}
                      </td>
                      <td className="num">
                        {fmtSec(hz?.avgDuration, 2)} / {fmtSec(az?.avgDuration, 2)}
                      </td>
                      <td className="num">
                        {fmtVal(hz?.steerStability, 0)} / {fmtVal(az?.steerStability, 0)}
                      </td>
                      <td className="num">
                        <span className={hz?.boundaryHits > 0 ? 'val-neg' : ''}>
                          {hz ? hz.boundaryHits : 'N/A'}
                        </span>
                        {' / '}
                        <span className={az?.boundaryHits > 0 ? 'val-neg' : ''}>
                          {az ? az.boundaryHits : 'N/A'}
                        </span>
                      </td>
                      <td className="center">
                        <span style={{ color: '#ff9500' }}>
                          H:{hz ? `${hz.cleanPasses}/${hz.passes}` : '0/0'}
                        </span>
                        {' · '}
                        <span style={{ color: '#00d4ff' }}>
                          AI:{az ? `${az.cleanPasses}/${az.passes}` : '0/0'}
                        </span>
                      </td>
                    </tr>
                  )
                })
              )}
            </tbody>
          </table>
        </div>
      </section>

      {/* SECTION 6: DRIVING CONSISTENCY + SECTION 8: COLLISION & RECOVERY ANALYSIS */}
      <div className="analytics-grid-2">
        <section className="glass analytics-section">
          <div className="analytics-sec-head">
            <div>
              <div className="analytics-sec-kicker">SECTION 05 · VARIANCE OVER LAPS</div>
              <h2 className="analytics-sec-title">Driving Consistency Analysis</h2>
            </div>
            <div className="analytics-sec-note">Consistency (σ) is distinct from peak speed</div>
          </div>

          <div className="analytics-table-wrap">
            <table className="analytics-table">
              <thead>
                <tr>
                  <th>Consistency Metric</th>
                  <th className="num" style={{ color: '#ff9500' }}>SHAKIR</th>
                  <th className="num" style={{ color: '#00d4ff' }}>{selectedAi?.name || 'AI'}</th>
                </tr>
              </thead>
              <tbody>
                <tr>
                  <td>Completed Laps</td>
                  <td className="num val-human">{humanCar ? humanCar.completedLapsCount : 'N/A'}</td>
                  <td className="num val-ai">{selectedAi ? selectedAi.completedLapsCount : 'N/A'}</td>
                </tr>
                <tr>
                  <td>Fastest Lap</td>
                  <td className="num val-human">{fmtLap(humanCar?.bestLapSec)}</td>
                  <td className="num val-ai">{fmtLap(selectedAi?.bestLapSec)}</td>
                </tr>
                <tr>
                  <td>Average Lap</td>
                  <td className="num val-human">{fmtLap(humanCar?.avgLapSec)}</td>
                  <td className="num val-ai">{fmtLap(selectedAi?.avgLapSec)}</td>
                </tr>
                <tr>
                  <td>Slowest Lap</td>
                  <td className="num val-human">{fmtLap(humanCar?.slowestLapSec)}</td>
                  <td className="num val-ai">{fmtLap(selectedAi?.slowestLapSec)}</td>
                </tr>
                <tr>
                  <td>Lap Time Spread (Max − Min)</td>
                  <td className="num">{fmtSec(humanCar?.lapSpreadSec)}</td>
                  <td className="num">{fmtSec(selectedAi?.lapSpreadSec)}</td>
                </tr>
                <tr>
                  <td>Std Deviation (σ)</td>
                  <td className="num val-human">
                    {humanCar?.lapStdDevSec !== null && humanCar?.lapStdDevSec !== undefined
                      ? `±${humanCar.lapStdDevSec.toFixed(3)}s`
                      : 'N/A (Need ≥2 laps)'}
                  </td>
                  <td className="num val-ai">
                    {selectedAi?.lapStdDevSec !== null && selectedAi?.lapStdDevSec !== undefined
                      ? `±${selectedAi.lapStdDevSec.toFixed(3)}s`
                      : 'N/A (Need ≥2 laps)'}
                  </td>
                </tr>
                <tr>
                  <td>Consecutive Lap Variations</td>
                  <td className="num" style={{ whiteSpace: 'normal' }}>
                    {humanCar?.consecutiveDeltas?.length
                      ? humanCar.consecutiveDeltas.map((d, i) => `L${i + 1}→${i + 2}: ${fmtSigned(d, 2, 's')}`).join(' · ')
                      : 'N/A'}
                  </td>
                  <td className="num" style={{ whiteSpace: 'normal' }}>
                    {selectedAi?.consecutiveDeltas?.length
                      ? selectedAi.consecutiveDeltas.map((d, i) => `L${i + 1}→${i + 2}: ${fmtSigned(d, 2, 's')}`).join(' · ')
                      : 'N/A'}
                  </td>
                </tr>
              </tbody>
            </table>
          </div>
        </section>

        {/* SECTION 8: COLLISION & RECOVERY ANALYSIS */}
        <section className="glass analytics-section">
          <div className="analytics-sec-head">
            <div>
              <div className="analytics-sec-kicker">SECTION 06 · SAFETY &amp; RELIABILITY</div>
              <h2 className="analytics-sec-title">Collision &amp; Recovery Analysis</h2>
            </div>
            <div className="analytics-sec-note">Stall recoveries (&gt;2s) never counted as collisions</div>
          </div>

          <div className="analytics-table-wrap">
            <table className="analytics-table">
              <thead>
                <tr>
                  <th>Incident Metric</th>
                  <th className="num" style={{ color: '#ff9500' }}>SHAKIR</th>
                  <th className="num" style={{ color: '#00d4ff' }}>{selectedAi?.name || 'AI'}</th>
                </tr>
              </thead>
              <tbody>
                <tr>
                  <td>Genuine Wall Collisions</td>
                  <td className={`num ${humanCar?.incidents?.collisions > 0 ? 'val-neg' : 'val-pos'}`}>
                    {humanCar ? humanCar.incidents.collisions : 'N/A'}
                  </td>
                  <td className={`num ${selectedAi?.incidents?.collisions > 0 ? 'val-neg' : 'val-pos'}`}>
                    {selectedAi ? selectedAi.incidents.collisions : 'N/A'}
                  </td>
                </tr>
                <tr>
                  <td>Stall Recovery Events (&gt;2.0s)</td>
                  <td className="num val-human">
                    {humanCar ? humanCar.incidents.recoveries : 'N/A'}
                  </td>
                  <td className="num val-ai">
                    {selectedAi ? selectedAi.incidents.recoveries : 'N/A'}
                  </td>
                </tr>
                <tr>
                  <td>Track Boundary Departures</td>
                  <td className="num">{humanCar ? humanCar.incidents.boundaryDepartures : 'N/A'}</td>
                  <td className="num">{selectedAi ? selectedAi.incidents.boundaryDepartures : 'N/A'}</td>
                </tr>
                <tr>
                  <td>Completed Laps / Incomplete Lap</td>
                  <td className="num">
                    {humanCar
                      ? `${humanCar.completedLapsCount} done · ${humanCar.incidents.hasIncompleteLap ? '1 partial' : '0 partial'}`
                      : 'N/A'}
                  </td>
                  <td className="num">
                    {selectedAi
                      ? `${selectedAi.completedLapsCount} done · ${selectedAi.incidents.hasIncompleteLap ? '1 partial' : '0 partial'}`
                      : 'N/A'}
                  </td>
                </tr>
                <tr>
                  <td>Incidents / Completed Lap</td>
                  <td className="num">
                    {humanCar?.incidents?.incidentsPerCompletedLap !== null &&
                    humanCar?.incidents?.incidentsPerCompletedLap !== undefined
                      ? humanCar.incidents.incidentsPerCompletedLap.toFixed(2)
                      : 'N/A'}
                  </td>
                  <td className="num">
                    {selectedAi?.incidents?.incidentsPerCompletedLap !== null &&
                    selectedAi?.incidents?.incidentsPerCompletedLap !== undefined
                      ? selectedAi.incidents.incidentsPerCompletedLap.toFixed(2)
                      : 'N/A'}
                  </td>
                </tr>
              </tbody>
            </table>
          </div>
        </section>
      </div>

      {/* SECTION 7: NEURAL NETWORK DECISION ANALYSIS */}
      <section className="glass analytics-section">
        <div className="analytics-sec-head">
          <div>
            <div className="analytics-sec-kicker">SECTION 07 · EXPLAINABLE POLICY TRACE</div>
            <h2 className="analytics-sec-title">
              Neural Network Decision Analysis vs Human Action
            </h2>
          </div>
          <div className="analytics-pill-group">
            <span className="analytics-pill-label">Inspect Corner</span>
            {(activeSession?.cornerZones || []).map((z) => {
              const binIdx = Math.min(49, Math.max(0, Math.floor(((z.startPct + z.endPct) * 0.5) * 50)))
              return (
                <button
                  key={z.id}
                  className={`analytics-pill-btn ${activeInspectIdx === binIdx ? 'active' : ''}`}
                  onClick={() => setInspectBinIdx(binIdx)}
                >
                  {z.id}
                </button>
              )
            })}
          </div>
        </div>

        <div className="analytics-sec-note">
          Track Location: <strong>{activeInspectIdx * 2 + 1}%</strong>{' '}
          {activeCornerZone
            ? `· Inside ${activeCornerZone.id} (S${activeCornerZone.sector} · ${activeCornerZone.direction} · Peak κ ${activeCornerZone.peakK.toFixed(1)})`
            : '· Straight / Transition'}{' '}
          · Architecture: 7 Inputs → 4 Hidden (tanh) → 4 Outputs ·{' '}
          {activeSession
            ? `Checkpoint: Gen ${activeSession.generation} (${activeSession.modelLabel})`
            : trainingBaseline.state
              ? `Training Snapshot: Gen ${trainingBaseline.state.generation}`
              : 'No NN checkpoint recorded'}
        </div>

        <div className="analytics-grid-3">
          {/* 7 Recorded Inputs */}
          <div className="analytics-subcard">
            <div className="analytics-subcard-title">
              <span>AI INPUT LAYER (7 REAL TELEMETRY VALUES)</span>
              <span>{selectedAi?.name || 'AI'}</span>
            </div>
            {!nnBinAi?.inputs ? (
              <div className="val-muted" style={{ fontFamily: 'var(--font-mono)', fontSize: '0.75rem' }}>
                No recorded AI neural input vector at this progress bin — N/A
              </div>
            ) : (
              <div className="analytics-kv-list">
                {SENSOR_SPECS.map((sp) => (
                  <div key={sp.key} className="analytics-kv-item">
                    <span className="analytics-kv-k">{sp.label} Sensor</span>
                    <span className="analytics-kv-v val-ai">
                      {(nnBinAi.inputs[sp.index] * 120).toFixed(0)} px ({(nnBinAi.inputs[sp.index] * 100).toFixed(0)}%)
                    </span>
                  </div>
                ))}
                <div className="analytics-kv-item">
                  <span className="analytics-kv-k">Norm Speed (input[5])</span>
                  <span className="analytics-kv-v">{(nnBinAi.inputs[5] * 200).toFixed(1)} km/h</span>
                </div>
                <div className="analytics-kv-item">
                  <span className="analytics-kv-k">Curvature (input[6])</span>
                  <span className="analytics-kv-v">{(nnBinAi.inputs[6] * 10).toFixed(1)} rad/u</span>
                </div>
              </div>
            )}
          </div>

          {/* 4 Hidden Layer Activations */}
          <div className="analytics-subcard">
            <div className="analytics-subcard-title">
              <span>HIDDEN LAYER (4 TANH ACTIVATIONS)</span>
              <span>[-1, +1]</span>
            </div>
            {!nnBinAi?.hidden ? (
              <div className="val-muted" style={{ fontFamily: 'var(--font-mono)', fontSize: '0.75rem' }}>
                No recorded hidden activation vector at this bin — N/A
              </div>
            ) : (
              <div style={{ display: 'flex', flexDirection: 'column', gap: 11 }}>
                {HIDDEN_NEURON_NAMES.map((name, idx) => {
                  const act = nnBinAi.hidden[idx] ?? 0
                  const pct = Math.min(100, Math.abs(act) * 100)
                  const color = act >= 0 ? '#00d4ff' : '#ff9500'
                  return (
                    <div key={name}>
                      <div style={{ display: 'flex', justifyContent: 'space-between', fontFamily: 'var(--font-mono)', fontSize: '0.72rem', marginBottom: 4 }}>
                        <span style={{ color: '#cbd5e1' }}>{name}</span>
                        <span style={{ color, fontWeight: 700 }}>{fmtSigned(act, 3)}</span>
                      </div>
                      <div className="analytics-bar-track">
                        <div className="analytics-bar-fill" style={{ width: `${pct}%`, background: color }} />
                      </div>
                    </div>
                  )
                })}
              </div>
            )}
          </div>

          {/* AI Outputs vs Human Action */}
          <div className="analytics-subcard">
            <div className="analytics-subcard-title">
              <span>OUTPUT DECISION VS SHAKIR ACTION</span>
              <span>@{activeInspectIdx * 2 + 1}%</span>
            </div>
            <div className="analytics-kv-list">
              {OUTPUT_NEURON_NAMES.map((name, idx) => (
                <div key={name} className="analytics-kv-item">
                  <span className="analytics-kv-k">AI {name}</span>
                  <span className="analytics-kv-v val-ai">
                    {nnBinAi?.outputs ? `${(nnBinAi.outputs[idx] * 100).toFixed(1)}%` : 'N/A'}
                  </span>
                </div>
              ))}
              <div className="analytics-kv-item">
                <span className="analytics-kv-k">AI Net Steer vs SHAKIR</span>
                <span className="analytics-kv-v">
                  <span className="val-ai">
                    {nnBinAi?.steer !== null && nnBinAi?.steer !== undefined ? fmtSigned(nnBinAi.steer, 2) : 'N/A'}
                  </span>
                  {' vs '}
                  <span className="val-human">
                    {nnBinHuman?.steer !== null && nnBinHuman?.steer !== undefined ? fmtSigned(nnBinHuman.steer, 2) : 'N/A'}
                  </span>
                </span>
              </div>
              <div className="analytics-kv-item">
                <span className="analytics-kv-k">Speed (AI vs SHAKIR)</span>
                <span className="analytics-kv-v">
                  <span className="val-ai">{fmtVal(nnBinAi?.speed, 0, ' km/h')}</span>
                  {' vs '}
                  <span className="val-human">{fmtVal(nnBinHuman?.speed, 0, ' km/h')}</span>
                </span>
              </div>
              <div className="analytics-kv-item">
                <span className="analytics-kv-k">Mean |CTE| (AI vs H)</span>
                <span className="analytics-kv-v">
                  <span className="val-ai">{fmtVal(nnBinAi?.cteAbs, 1, ' px')}</span>
                  {' vs '}
                  <span className="val-human">{fmtVal(nnBinHuman?.cteAbs, 1, ' px')}</span>
                </span>
              </div>
            </div>
          </div>
        </div>
      </section>

      {/* SECTION 9: DRIVER PERFORMANCE SUMMARY */}
      <section className="glass analytics-section">
        <div className="analytics-sec-head">
          <div>
            <div className="analytics-sec-kicker">SECTION 08 · EVIDENCE-BASED EVALUATION</div>
            <h2 className="analytics-sec-title">Driver Performance Summary</h2>
          </div>
          <div className="analytics-sec-note">Computed solely from actual recorded session telemetry</div>
        </div>

        <div className="analytics-grid-2">
          {/* HUMAN DRIVER ANALYSIS */}
          <div className="analytics-subcard" style={{ borderColor: 'rgba(255, 149, 0, 0.28)' }}>
            <div className="analytics-subcard-title" style={{ color: '#ff9500' }}>
              <span>HUMAN DRIVER ANALYSIS · SHAKIR</span>
              <span>AR VIRTUAL WHEEL</span>
            </div>
            <div className="analytics-kv-list">
              <div className="analytics-kv-item">
                <span className="analytics-kv-k">Best Recorded Lap</span>
                <span className="analytics-kv-v val-human">{fmtLap(humanCar?.bestLapSec)}</span>
              </div>
              <div className="analytics-kv-item">
                <span className="analytics-kv-k">Average Lap Time</span>
                <span className="analytics-kv-v">{fmtLap(humanCar?.avgLapSec)}</span>
              </div>
              <div className="analytics-kv-item">
                <span className="analytics-kv-k">Lap Consistency (σ)</span>
                <span className="analytics-kv-v">
                  {humanCar?.lapStdDevSec !== null && humanCar?.lapStdDevSec !== undefined
                    ? `±${humanCar.lapStdDevSec.toFixed(3)}s`
                    : 'N/A (<2 completed laps)'}
                </span>
              </div>
              <div className="analytics-kv-item">
                <span className="analytics-kv-k">Strongest Sector</span>
                <span className="analytics-kv-v val-pos">{humanSectorSummary.strongest}</span>
              </div>
              <div className="analytics-kv-item">
                <span className="analytics-kv-k">Weakest Sector</span>
                <span className="analytics-kv-v">{humanSectorSummary.weakest}</span>
              </div>
              <div className="analytics-kv-item">
                <span className="analytics-kv-k">Steering Behaviour</span>
                <span className="analytics-kv-v">
                  {humanCar
                    ? `Smooth ${fmtVal(humanCar.behaviour.steeringSmoothness, 1, '/100')} · ${humanCar.behaviour.steerCorrections} corrections`
                    : 'N/A'}
                </span>
              </div>
              <div className="analytics-kv-item">
                <span className="analytics-kv-k">Braking Behaviour</span>
                <span className="analytics-kv-v val-muted">
                  {humanCar ? 'N/A (Auto-Throttle 100%)' : 'N/A'}
                </span>
              </div>
              <div className="analytics-kv-item">
                <span className="analytics-kv-k">Collisions / Recoveries</span>
                <span className="analytics-kv-v">
                  {humanCar
                    ? `${humanCar.incidents.collisions} col · ${humanCar.incidents.recoveries} rec · ${humanCar.incidents.boundaryDepartures} boundary`
                    : 'N/A'}
                </span>
              </div>
            </div>
          </div>

          {/* AI DRIVER ANALYSIS */}
          <div className="analytics-subcard" style={{ borderColor: 'rgba(0, 212, 255, 0.28)' }}>
            <div className="analytics-subcard-title" style={{ color: '#00d4ff' }}>
              <span>AI DRIVER ANALYSIS · {selectedAi?.name || 'NEURAL-X'}</span>
              <span>{activeSession ? `GEN ${activeSession.generation}` : 'NO GEN'}</span>
            </div>
            <div className="analytics-kv-list">
              <div className="analytics-kv-item">
                <span className="analytics-kv-k">Selected AI Model / Checkpoint</span>
                <span className="analytics-kv-v val-ai">
                  {selectedAi ? `${selectedAi.name} (${activeSession.modelLabel})` : 'N/A'}
                </span>
              </div>
              <div className="analytics-kv-item">
                <span className="analytics-kv-k">Best Recorded Lap</span>
                <span className="analytics-kv-v val-ai">{fmtLap(selectedAi?.bestLapSec)}</span>
              </div>
              <div className="analytics-kv-item">
                <span className="analytics-kv-k">Average Lap Time</span>
                <span className="analytics-kv-v">{fmtLap(selectedAi?.avgLapSec)}</span>
              </div>
              <div className="analytics-kv-item">
                <span className="analytics-kv-k">Lap Consistency (σ)</span>
                <span className="analytics-kv-v">
                  {selectedAi?.lapStdDevSec !== null && selectedAi?.lapStdDevSec !== undefined
                    ? `±${selectedAi.lapStdDevSec.toFixed(3)}s`
                    : 'N/A (<2 completed laps)'}
                </span>
              </div>
              <div className="analytics-kv-item">
                <span className="analytics-kv-k">Strongest Sector</span>
                <span className="analytics-kv-v val-pos">{aiSectorSummary.strongest}</span>
              </div>
              <div className="analytics-kv-item">
                <span className="analytics-kv-k">Weakest Sector</span>
                <span className="analytics-kv-v">{aiSectorSummary.weakest}</span>
              </div>
              <div className="analytics-kv-item">
                <span className="analytics-kv-k">Steering Behaviour</span>
                <span className="analytics-kv-v">
                  {selectedAi
                    ? `Smooth ${fmtVal(selectedAi.behaviour.steeringSmoothness, 1, '/100')} · ${selectedAi.behaviour.steerCorrections} corrections`
                    : 'N/A'}
                </span>
              </div>
              <div className="analytics-kv-item">
                <span className="analytics-kv-k">Braking Behaviour</span>
                <span className="analytics-kv-v">
                  {selectedAi
                    ? `${fmtVal(selectedAi.behaviour.brakeTimePct, 1, '% active')} · ${selectedAi.behaviour.brakeEvents} ev · peak ${fmtVal((selectedAi.behaviour.brakePeak ?? 0) * 100, 0, '%')}`
                    : 'N/A'}
                </span>
              </div>
              <div className="analytics-kv-item">
                <span className="analytics-kv-k">Collisions / Recoveries</span>
                <span className="analytics-kv-v">
                  {selectedAi
                    ? `${selectedAi.incidents.collisions} col · ${selectedAi.incidents.recoveries} rec · ${selectedAi.incidents.boundaryDepartures} boundary`
                    : 'N/A'}
                </span>
              </div>
            </div>
          </div>
        </div>

        {/* Short Evidence-Based Findings */}
        <div className="analytics-subcard">
          <div className="analytics-subcard-title">
            <span>DATA-BACKED COMPARATIVE FINDINGS</span>
            <span>{activeSession ? 'DERIVED FROM RECORDED TELEMETRY' : 'AWAITING RACE DATA'}</span>
          </div>
          {evidenceFindings.length === 0 ? (
            <div style={{ fontFamily: 'var(--font-mono)', fontSize: '0.76rem', color: '#64748b' }}>
              No recorded race session yet — evidence-based findings will populate automatically after
              recording laps in Race Arena.
            </div>
          ) : (
            <ul
              style={{
                margin: 0,
                paddingLeft: 18,
                fontFamily: 'var(--font-mono)',
                fontSize: '0.76rem',
                color: '#cbd5e1',
                lineHeight: 1.75,
              }}
            >
              {evidenceFindings.map((line, i) => (
                <li key={i}>{line}</li>
              ))}
            </ul>
          )}
        </div>
      </section>
    </div>
  )
}
