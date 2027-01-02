let current: object | null = null
let leaveCurrent = () => {}

/** Ends the call that is going on, if any, and tells the main process. Returns what to run when the new call is over. */
export function takeCall(leave: () => void, tell: (active: boolean) => void = (active) => void window.tincan.inCall(active)) {
  const mine = {}, leaveBefore = current ? leaveCurrent : () => {}
  current = mine
  leaveCurrent = leave
  leaveBefore()
  tell(true)
  return () => {
    if (current !== mine) return
    current = null
    tell(false)
  }
}
