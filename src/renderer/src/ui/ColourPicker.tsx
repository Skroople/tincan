import { useState } from 'react'

/** Every colour on the bar has the same lightness, so a name is always readable. */
export function ColourPicker({ hue, onPreview, onPick }: { hue: number; onPreview?(hue: number): void; onPick(hue: number): void }) {
  const [now, setNow] = useState(hue)
  const pick = () => { if (now !== hue) onPick(now) }
  return (
    <label>Your colour
      <input className="hue" type="range" name="hue" min={0} max={359} value={now} style={{ '--hue': now } as React.CSSProperties}
        onChange={(e) => { setNow(Number(e.target.value)); onPreview?.(Number(e.target.value)) }} onPointerUp={pick} onKeyUp={pick} onBlur={pick} />
    </label>
  )
}
