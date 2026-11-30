import { strict as assert } from 'node:assert'

export const proved = (value, message) => {
  assert.ok(value, message)
  console.log(`ok: ${message}`)
}

export const provedEqual = (actual, expected, message) => {
  assert.equal(actual, expected, message)
  console.log(`ok: ${message} (${actual})`)
}

export const within = (promise, ms, message) =>
  Promise.race([promise, new Promise((_, reject) => setTimeout(() => reject(new Error(`timed out: ${message}`)), ms))])

export async function until(check, message, timeoutMs = 180_000) {
  const end = Date.now() + timeoutMs
  for (;;) {
    const value = await check()
    if (value) return value
    assert.ok(Date.now() < end, `timed out: ${message}`)
    await new Promise(resolve => setTimeout(resolve, 1000))
  }
}
