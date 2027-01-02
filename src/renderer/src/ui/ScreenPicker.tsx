import { useEffect, useState } from 'react'
import { SCREEN_HEIGHTS, type ScreenChoice, type ScreenSource } from '../../../../shared/app'
import { Dialog } from './Dialog'

export function ScreenPicker({ choice, hasSound, cost, onShare, onClose }: {
  choice: ScreenChoice; hasSound: boolean;
  /** What this choice means for the host of a group. */
  cost?(choice: ScreenChoice): string | null; onShare(id: string, choice: ScreenChoice): void; onClose(): void
}) {
  const [sources, setSources] = useState<ScreenSource[] | null>(null)
  const [picked, setPicked] = useState('')
  const [want, setWant] = useState({ ...choice, sound: choice.sound && hasSound })

  useEffect(() => {
    void window.tincan.screenSources().then((list) => { setSources(list); setPicked(list[0]?.id ?? '') }, () => setSources([]))
  }, [])

  return (
    <Dialog title="Share your screen" className="wide" onClose={onClose}>
      <form onSubmit={(e) => { e.preventDefault(); onShare(picked, want) }}>
        <fieldset className="sources">
          <legend className="hidden">Screen or window</legend>
          {sources?.map((s) => (
            <label key={s.id}>
              <input type="radio" name="source" checked={picked === s.id} onChange={() => setPicked(s.id)} />
              <img src={s.thumbnail} alt="" />
              <span>{s.icon && <img src={s.icon} alt="" />}{s.name}</span>
            </label>
          ))}
          {sources?.length === 0 && <p>No screen was found. On a Mac, allow Tincan under Privacy & Security, Screen Recording.</p>}
        </fieldset>
        <div className="options">
          <Choice label="Quality" value={want.height} options={SCREEN_HEIGHTS.map((h) => [h, `${h}p`])} onChange={(height) => setWant({ ...want, height })} />
          <Choice label="Frame rate" value={want.fps} options={[[30, '30 fps'], [60, '60 fps']]} onChange={(fps) => setWant({ ...want, fps })} />
          <label className="check">
            <input type="checkbox" checked={want.sound} disabled={!hasSound} onChange={(e) => setWant({ ...want, sound: e.target.checked })} />
            {hasSound ? 'Share computer sound' : 'Sound sharing is not available on Linux'}
          </label>
          <button className="main" disabled={!picked}>Share</button>
        </div>
        {cost?.(want) && <p className="note">{cost(want)}</p>}
        {want.height === 2160 && <p className="note">2160p needs a fast upload, about 25 to 40 Mbps. Quality drops by itself if yours is slower.</p>}
      </form>
    </Dialog>
  )
}

export function Choice<T extends string | number>({ label, value, options, onChange }: {
  label: string; value: T; options: [T, string][]; onChange(value: T): void
}) {
  return (
    <fieldset className="choice">
      <legend>{label}</legend>
      {options.map(([option, text]) => (
        <label key={option}><input type="radio" name={label} checked={value === option} onChange={() => onChange(option)} /><span>{text}</span></label>
      ))}
    </fieldset>
  )
}
