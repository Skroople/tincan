import { useEffect, useRef } from 'react'

interface Props {
  /** Slack without a call, ringing while it connects, taut during a call. */
  mode: 'slack' | 'ringing' | 'taut'
  levels?: { mine: number; theirs: number }
}

const YOU = '#E0B03A'
const THEM = '#7DB2E0'
const CAN = { w: 13, h: 17 }
/** Turns a level in dB into 0 to 1, where normal speech is around the middle. */
const strength = (db: number) => Math.max(0, Math.min(1, (db + 55) / 45))

/** The string between the two cans. It moves with whoever is talking. */
export function Line({ mode, levels }: Props) {
  const canvas = useRef<HTMLCanvasElement>(null)

  useEffect(() => {
    const element = canvas.current!
    const draw = element.getContext('2d')!
    const still = matchMedia('(prefers-reduced-motion: reduce)')
    let frame = 0
    let tension = mode === 'slack' ? 0 : 1
    let mine = 0
    let theirs = 0
    if (element.dataset.tension) tension = Number(element.dataset.tension)

    const paint = (time: number) => {
      const { width, height } = element.getBoundingClientRect()
      const scale = devicePixelRatio
      if (element.width !== Math.round(width * scale)) element.width = Math.round(width * scale)
      if (element.height !== Math.round(height * scale)) element.height = Math.round(height * scale)
      draw.setTransform(scale, 0, 0, scale, 0, 0)
      draw.clearRect(0, 0, width, height)

      const goal = mode === 'slack' ? 0 : 1
      tension = still.matches ? goal : tension + (goal - tension) * 0.12
      if (Math.abs(goal - tension) < 0.002) tension = goal
      element.dataset.tension = String(tension)
      const ringing = mode === 'ringing' ? 0.35 + 0.35 * Math.sin(time / 260) : 0
      mine += (Math.max(strength(levels?.mine ?? -100), ringing) - mine) * 0.25
      theirs += (Math.max(strength(levels?.theirs ?? -100), ringing) - theirs) * 0.25

      const inset = CAN.w / 2
      const span = width - inset * 2
      const top = height * (0.28 + 0.22 * tension)
      const sag = height * 0.55 * (1 - tension)
      const sway = still.matches ? 0 : height * 0.3
      const t = time / 1000
      draw.beginPath()
      for (let x = 0; x <= span; x += 3) {
        const u = x / span
        const ends = Math.sin(Math.PI * u) // the string is tied at both ends
        // Each voice is a wave that leaves its own end and fades on the way.
        const fromMe = mine * (1 - u * 0.6) * Math.sin(u * span * 0.07 - t * 26)
        const fromThem = theirs * (0.4 + u * 0.6) * Math.sin(u * span * 0.07 + t * 23)
        const y = top + sag * 4 * u * (1 - u) + sway * Math.min(1, ends * 2) * (fromMe + fromThem) * 0.75
        if (x === 0) draw.moveTo(inset, y)
        else draw.lineTo(inset + x, y)
      }
      const colour = draw.createLinearGradient(inset, 0, width - inset, 0)
      const shade = (hex: string, level: number) => hex + Math.round(90 + 165 * Math.max(level, tension * 0.35)).toString(16)
      colour.addColorStop(0, shade(YOU, mine))
      colour.addColorStop(1, shade(THEM, theirs))
      draw.strokeStyle = colour
      draw.lineWidth = 2
      draw.lineJoin = 'round'
      draw.stroke()
      for (const [x, fill] of [[inset, YOU], [width - inset, THEM]] as const) {
        draw.fillStyle = fill
        draw.beginPath()
        draw.roundRect(x - CAN.w / 2, top - CAN.h / 2, CAN.w, CAN.h, 2)
        draw.fill()
        draw.fillStyle = '#17262b70'
        for (const rib of [-0.22, 0.22]) draw.fillRect(x - CAN.w / 2, top + CAN.h * rib - 0.75, CAN.w, 1.5)
      }
      // A slack string is a still picture, so nothing runs while there is no call.
      if (mode !== 'slack' || tension !== 0) frame = requestAnimationFrame(paint)
    }
    frame = requestAnimationFrame(paint)
    const resized = new ResizeObserver(() => { cancelAnimationFrame(frame); frame = requestAnimationFrame(paint) })
    resized.observe(element)
    return () => { cancelAnimationFrame(frame); resized.disconnect() }
  }, [mode, levels])

  return <canvas ref={canvas} className="line" aria-hidden="true" />
}
