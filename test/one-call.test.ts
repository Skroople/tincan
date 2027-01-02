import { expect, test } from 'vitest'
import { takeCall } from '../src/renderer/src/lib/one-call'

test('a new call ends the one before', () => {
  const log: string[] = []
  const tell = (on: boolean) => { log.push(on ? 'on' : 'off') }
  const firstOver = takeCall(() => { log.push('leave first'); firstOver() }, tell)
  const secondOver = takeCall(() => log.push('leave second'), tell)
  expect(log).toEqual(['on', 'leave first', 'on'])
  firstOver() // Ending the old call late does not mark the new one as over.
  expect(log).toEqual(['on', 'leave first', 'on'])
  secondOver()
  expect(log.at(-1)).toBe('off')
})
