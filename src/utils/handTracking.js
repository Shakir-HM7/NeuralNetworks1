const MEDIAPIPE_HANDS_CDN = 'https://cdn.jsdelivr.net/npm/@mediapipe/hands/hands.js'

let scriptPromise = null

function loadMediaPipeHandsScript() {
  if (typeof window === 'undefined') {
    return Promise.reject(new Error('Browser window is unavailable'))
  }
  if (window.Hands) {
    return Promise.resolve(window.Hands)
  }
  if (scriptPromise) {
    return scriptPromise
  }

  scriptPromise = new Promise((resolve, reject) => {
    const existing = document.querySelector(`script[src="${MEDIAPIPE_HANDS_CDN}"]`)
    if (existing) {
      const onLoad = () => {
        if (window.Hands) resolve(window.Hands)
        else {
          scriptPromise = null
          reject(new Error('MediaPipe Hands global missing'))
        }
      }
      const onErr = () => {
        scriptPromise = null
        reject(new Error('Failed to load MediaPipe Hands'))
      }
      existing.addEventListener('load', onLoad, { once: true })
      existing.addEventListener('error', onErr, { once: true })
      return
    }

    const script = document.createElement('script')
    script.src = MEDIAPIPE_HANDS_CDN
    script.async = true
    script.crossOrigin = 'anonymous'
    script.onload = () => {
      if (window.Hands) resolve(window.Hands)
      else {
        scriptPromise = null
        reject(new Error('MediaPipe Hands loaded without window.Hands'))
      }
    }
    script.onerror = () => {
      scriptPromise = null
      reject(new Error('Unable to load MediaPipe Hands model script'))
    }
    document.head.appendChild(script)
  })

  return scriptPromise
}

function waitForVideoReady(videoEl) {
  return new Promise((resolve, reject) => {
    if (!videoEl) {
      reject(new Error('Video element not mounted'))
      return
    }
    if (videoEl.readyState >= 1 && videoEl.videoWidth > 0) {
      resolve()
      return
    }
    const timer = setTimeout(() => {
      cleanup()
      if (videoEl.readyState >= 1) resolve()
      else reject(new Error('Camera stream metadata timed out'))
    }, 5000)

    const onMeta = () => {
      cleanup()
      resolve()
    }
    const onError = () => {
      cleanup()
      reject(new Error('Video element failed to load camera stream'))
    }
    const cleanup = () => {
      clearTimeout(timer)
      videoEl.removeEventListener('loadedmetadata', onMeta)
      videoEl.removeEventListener('error', onError)
    }

    videoEl.addEventListener('loadedmetadata', onMeta, { once: true })
    videoEl.addEventListener('error', onError, { once: true })
  })
}

function wrapAngle(a) {
  while (a > Math.PI) a -= Math.PI * 2
  while (a < -Math.PI) a += Math.PI * 2
  return a
}

function extractPalmCenter(landmarks) {
  const rawX = (landmarks[0].x + landmarks[5].x + landmarks[9].x + landmarks[17].x) / 4
  const rawY = (landmarks[0].y + landmarks[5].y + landmarks[9].y + landmarks[17].y) / 4
  return { x: 1 - rawX, y: rawY } // mirrored to match CSS scaleX(-1)
}

const DEAD_ANGLE_RAD = 0.055 // ~3.2 deg neutral dead zone
const MAX_WHEEL_RAD = 0.72 // ~41 deg wheel tilt for full lock
const LANDMARK_ALPHA = 0.38
const STEER_ALPHA = 0.24
const MAX_STEER_STEP = 0.12
const CALIBRATION_SAMPLES = 10
const TRACK_LOSS_MS = 200

export function createHandSteeringController({ videoEl, overlayCanvas, onUpdate }) {
  let destroyed = false
  let stream = null
  let hands = null
  let rafId = null
  let processingFrame = false
  let started = false

  let neutralAngle = 0
  let calSamples = []
  let isCalibrated = false
  let smoothedLeft = null
  let smoothedRight = null
  let smoothedSteer = 0
  let wheelAngleDeg = 0
  let handsDetected = 0
  let lastTwoHandTime = 0
  let status = 'idle'
  let errorMsg = ''

  const emit = () => {
    if (destroyed) return
    onUpdate?.({
      status,
      steer: smoothedSteer,
      wheelAngleDeg,
      handsDetected,
      isCalibrated,
      calProgress: Math.min(1, calSamples.length / CALIBRATION_SAMPLES),
      errorMsg,
    })
  }

  const drawOverlay = () => {
    if (!overlayCanvas) return
    const ctx = overlayCanvas.getContext('2d')
    if (!ctx) return
    const w = overlayCanvas.width
    const h = overlayCanvas.height
    ctx.clearRect(0, 0, w, h)
    if (!stream) return

    if (smoothedLeft && smoothedRight && handsDetected >= 2) {
      const lx = smoothedLeft.x * w
      const ly = smoothedLeft.y * h
      const rx = smoothedRight.x * w
      const ry = smoothedRight.y * h
      const cx = (lx + rx) * 0.5
      const cy = (ly + ry) * 0.5
      const rad = Math.max(18, Math.hypot(rx - lx, ry - ly) * 0.5)

      // Virtual wheel circle + cross-spoke between the two hands
      ctx.strokeStyle = isCalibrated ? 'rgba(0, 212, 255, 0.55)' : 'rgba(255, 149, 0, 0.7)'
      ctx.lineWidth = 2
      ctx.beginPath()
      ctx.arc(cx, cy, rad, 0, Math.PI * 2)
      ctx.stroke()

      ctx.strokeStyle = Math.abs(smoothedSteer) > 0.04 ? '#00ff88' : '#00d4ff'
      ctx.lineWidth = 2.5
      ctx.beginPath()
      ctx.moveTo(lx, ly)
      ctx.lineTo(rx, ry)
      ctx.stroke()

      ;[
        { x: lx, y: ly, label: 'L' },
        { x: rx, y: ry, label: 'R' },
      ].forEach((pt) => {
        ctx.beginPath()
        ctx.arc(pt.x, pt.y, 7, 0, Math.PI * 2)
        ctx.fillStyle = 'rgba(0, 212, 255, 0.35)'
        ctx.fill()
        ctx.strokeStyle = '#ffffff'
        ctx.lineWidth = 1.6
        ctx.stroke()
        ctx.fillStyle = '#ffffff'
        ctx.font = 'bold 8px monospace'
        ctx.textAlign = 'center'
        ctx.fillText(pt.label, pt.x, pt.y + 3)
      })
    } else if (smoothedLeft) {
      const px = smoothedLeft.x * w
      const py = smoothedLeft.y * h
      ctx.beginPath()
      ctx.arc(px, py, 7, 0, Math.PI * 2)
      ctx.strokeStyle = '#ffd600'
      ctx.lineWidth = 2
      ctx.stroke()
    }
  }

  const handleResults = (results) => {
    if (destroyed) return
    const allHands = results?.multiHandLandmarks || []
    const now = performance.now()

    if (allHands.length >= 2 && allHands[0].length >= 18 && allHands[1].length >= 18) {
      const p1 = extractPalmCenter(allHands[0])
      const p2 = extractPalmCenter(allHands[1])
      const leftRaw = p1.x <= p2.x ? p1 : p2
      const rightRaw = p1.x <= p2.x ? p2 : p1

      if (!smoothedLeft) smoothedLeft = { ...leftRaw }
      else {
        smoothedLeft.x += (leftRaw.x - smoothedLeft.x) * LANDMARK_ALPHA
        smoothedLeft.y += (leftRaw.y - smoothedLeft.y) * LANDMARK_ALPHA
      }

      if (!smoothedRight) smoothedRight = { ...rightRaw }
      else {
        smoothedRight.x += (rightRaw.x - smoothedRight.x) * LANDMARK_ALPHA
        smoothedRight.y += (rightRaw.y - smoothedRight.y) * LANDMARK_ALPHA
      }

      const dx = smoothedRight.x - smoothedLeft.x
      const dy = smoothedRight.y - smoothedLeft.y

      if (dx > 0.08) {
        handsDetected = 2
        lastTwoHandTime = now
        const rawAngle = Math.atan2(dy, dx)

        if (!isCalibrated) {
          calSamples.push(rawAngle)
          status = 'calibrating'
          if (calSamples.length >= CALIBRATION_SAMPLES) {
            // Circular mean of neutral calibration samples
            const sumSin = calSamples.reduce((s, a) => s + Math.sin(a), 0)
            const sumCos = calSamples.reduce((s, a) => s + Math.cos(a), 0)
            neutralAngle = Math.atan2(sumSin, sumCos)
            isCalibrated = true
            status = 'tracking'
          }
          smoothedSteer *= 0.8
          wheelAngleDeg *= 0.8
        } else {
          status = 'tracking'
          const deltaAngle = wrapAngle(rawAngle - neutralAngle)
          const absDelta = Math.abs(deltaAngle)
          let targetSteer = 0
          if (absDelta > DEAD_ANGLE_RAD) {
            const norm = Math.min(1, (absDelta - DEAD_ANGLE_RAD) / (MAX_WHEEL_RAD - DEAD_ANGLE_RAD))
            targetSteer = Math.sign(deltaAngle) * norm
          }
          const blended = smoothedSteer + (targetSteer - smoothedSteer) * STEER_ALPHA
          const stepDiff = Math.max(-MAX_STEER_STEP, Math.min(MAX_STEER_STEP, blended - smoothedSteer))
          smoothedSteer = Math.max(-1, Math.min(1, smoothedSteer + stepDiff))
          const visualDeg = Math.max(-75, Math.min(75, (deltaAngle * 180) / Math.PI))
          wheelAngleDeg += (visualDeg - wheelAngleDeg) * STEER_ALPHA
        }
        drawOverlay()
        emit()
        return
      }
    }

    // Fewer than 2 usable hands detected -> safe gradual decay to neutral
    handsDetected = allHands.length === 1 && allHands[0]?.length >= 18 ? 1 : 0
    if (handsDetected === 1) {
      smoothedLeft = extractPalmCenter(allHands[0])
      smoothedRight = null
    } else {
      smoothedLeft = null
      smoothedRight = null
    }

    if (now - lastTwoHandTime > TRACK_LOSS_MS) {
      if (handsDetected === 1) {
        status = 'single_hand'
      } else if (status === 'tracking' || status === 'calibrating' || status === 'single_hand') {
        status = 'lost'
      } else if (status === 'camera_connected') {
        status = 'awaiting_hand'
      }
      smoothedSteer *= 0.86
      if (Math.abs(smoothedSteer) < 0.008) smoothedSteer = 0
      wheelAngleDeg *= 0.86
      if (Math.abs(wheelAngleDeg) < 0.5) wheelAngleDeg = 0
      drawOverlay()
      emit()
    }
  }

  const processLoop = async () => {
    if (destroyed) return
    if (hands && videoEl && videoEl.readyState >= 2 && videoEl.videoWidth > 0 && !processingFrame) {
      processingFrame = true
      try {
        await hands.send({ image: videoEl })
      } catch {
        // Ignore isolated frame send failure while stream stays open
      } finally {
        processingFrame = false
      }
    }
    if (!destroyed) {
      rafId = requestAnimationFrame(processLoop)
    }
  }

  const releaseStream = () => {
    if (stream) {
      stream.getTracks().forEach((t) => t.stop())
      stream = null
    }
    if (videoEl) {
      videoEl.srcObject = null
    }
  }

  const start = async () => {
    if (started || destroyed) return
    started = true
    errorMsg = ''

    if (typeof navigator === 'undefined' || !navigator.mediaDevices?.getUserMedia) {
      status = 'api_unavailable'
      errorMsg = 'Browser media API unavailable (requires HTTPS or localhost).'
      started = false
      emit()
      return
    }

    status = 'requesting'
    emit()

    try {
      stream = await navigator.mediaDevices.getUserMedia({
        video: { width: { ideal: 640 }, height: { ideal: 480 }, facingMode: 'user' },
        audio: false,
      })
    } catch (err) {
      const name = err?.name || ''
      if (name === 'NotAllowedError' || name === 'PermissionDeniedError') {
        status = 'denied'
        errorMsg =
          'Camera permission denied. Enable camera access in browser site settings and retry.'
      } else if (name === 'NotFoundError' || name === 'DevicesNotFoundError') {
        status = 'not_found'
        errorMsg = 'No camera found. Connect a webcam and retry.'
      } else if (name === 'NotReadableError' || name === 'TrackStartError') {
        status = 'in_use'
        errorMsg = 'Camera is already in use by another app or browser tab.'
      } else {
        status = 'unavailable'
        errorMsg = err?.message || 'Unable to access camera.'
      }
      started = false
      emit()
      return
    }

    if (destroyed) {
      releaseStream()
      return
    }

    try {
      if (!videoEl) throw new Error('Video element unavailable')
      videoEl.srcObject = stream
      await waitForVideoReady(videoEl)
      await videoEl.play()
    } catch (err) {
      releaseStream()
      status = 'unavailable'
      errorMsg = err?.message || 'Camera stream playback failed.'
      started = false
      emit()
      return
    }

    if (destroyed) {
      releaseStream()
      return
    }

    status = 'camera_connected'
    emit()

    try {
      const HandsCtor = await loadMediaPipeHandsScript()
      if (destroyed) {
        releaseStream()
        return
      }
      hands = new HandsCtor({
        locateFile: (file) => `https://cdn.jsdelivr.net/npm/@mediapipe/hands/${file}`,
      })
      hands.setOptions({
        maxNumHands: 2,
        modelComplexity: 0,
        minDetectionConfidence: 0.55,
        minTrackingConfidence: 0.55,
      })
      hands.onResults(handleResults)
      if (typeof hands.initialize === 'function') {
        await hands.initialize()
      }
      if (destroyed) {
        releaseStream()
        return
      }
      status = 'awaiting_hand'
      drawOverlay()
      emit()
      rafId = requestAnimationFrame(processLoop)
    } catch (err) {
      releaseStream()
      status = 'tracker_failed'
      errorMsg = err?.message || 'Hand-tracking model initialization failed.'
      started = false
      emit()
    }
  }

  const recalibrate = () => {
    calSamples = []
    isCalibrated = false
    if (smoothedLeft && smoothedRight && handsDetected >= 2) {
      neutralAngle = Math.atan2(
        smoothedRight.y - smoothedLeft.y,
        smoothedRight.x - smoothedLeft.x
      )
      isCalibrated = true
      status = 'tracking'
    } else {
      neutralAngle = 0
    }
    smoothedSteer = 0
    wheelAngleDeg = 0
    drawOverlay()
    emit()
  }

  const stop = () => {
    destroyed = true
    started = false
    if (rafId) {
      cancelAnimationFrame(rafId)
      rafId = null
    }
    if (hands && typeof hands.close === 'function') {
      try {
        hands.close()
      } catch {
        // Ignore close errors
      }
      hands = null
    }
    releaseStream()
    if (overlayCanvas) {
      const ctx = overlayCanvas.getContext('2d')
      ctx?.clearRect(0, 0, overlayCanvas.width, overlayCanvas.height)
    }
  }

  return { start, stop, recalibrate }
}
