import { flushSync } from 'react-dom'

/** Changes the layout and lets the browser move each named part from its old place to the new one. */
export function morph(update: () => void) {
  if (document.hidden || matchMedia('(prefers-reduced-motion: reduce)').matches) return update()
  let done = false
  const run = () => {
    if (done) return
    done = true
    flushSync(update)
  }
  const transition = document.startViewTransition(run)
  // A second change cuts the first one short, which rejects `ready`.
  transition.ready.catch(() => {})
  // A window covered by another one draws no frames, so the browser would never get to the change.
  setTimeout(() => {
    if (done) return
    run()
    transition.skipTransition()
  }, 150)
}
