import { describe, expect, it } from 'vitest'
import { feed } from '../src/main/connection'
import { CHECK_EVERY_MS, CHECK_TIMEOUT_MS, compareVersions, parseRelease, parseVersion, updateChecker, type UpdateReply } from '../src/main/updates'

const order = (a: string, b: string) => compareVersions(parseVersion(a)!, parseVersion(b)!)

describe('version order', () => {
  it.each([
    ['0.1.0', '0.2.0'], ['0.9.0', '0.10.0'], ['1.0.0', '1.0.1'], ['1.9.9', '2.0.0'],
    ['0.2.0-rc.1', '0.2.0'], ['0.2.0-rc.1', '0.2.0-rc.2'], ['0.2.0-rc.2', '0.2.0-rc.10'], ['0.2.0-alpha', '0.2.0-beta'],
    ['0.2.0-rc', '0.2.0-rc.1'], ['0.2.0-rc.1', '0.2.0-rc.beta'], ['0.1.9', '0.2.0-rc.1']
  ])('puts %s before %s', (older, newer) => {
    expect(order(older, newer)).toBeLessThan(0)
    expect(order(newer, older)).toBeGreaterThan(0)
  })

  it('treats a leading v and the same version as equal', () => {
    expect(order('v0.2.0', '0.2.0')).toBe(0)
    expect(order('0.2.0-rc.1', '0.2.0-rc.1')).toBe(0)
  })

  it.each(['', '1', '1.2', '1.2.3.4', 'latest', '1.2.3-', '1.2.3-1', '1.2.3+build', 'vv1.2.3', '99999999999999999999.0.0'])('reads %j as no version', text => {
    expect(parseVersion(text)).toBeNull()
  })
})

describe('the release a reply describes', () => {
  const release = { tag_name: 'v0.2.0', body: '## New\n- Faster', html_url: 'https://github.com/l0cky12/hingwing-2.0/releases/tag/v0.2.0', draft: false, prerelease: false }

  it('strips the v and keeps the notes and the page', () => {
    expect(parseRelease(release)).toEqual({ version: '0.2.0', notes: '## New\n- Faster', url: release.html_url })
  })

  it('has empty notes when the release has none', () => {
    expect(parseRelease({ ...release, body: null })).toMatchObject({ notes: '' })
  })

  it.each([
    ['a draft', { draft: true }], ['a prerelease', { prerelease: true }], ['no draft flag', { draft: undefined }],
    ['no tag', { tag_name: undefined }], ['a tag that is no version', { tag_name: 'nightly' }],
    ['no page', { html_url: undefined }], ['a page that is no web page', { html_url: 'file:///etc/passwd' }]
  ])('refuses %s', (_, change) => {
    expect(parseRelease({ ...release, ...change })).toBeNull()
  })

  it.each([null, 'text', 4, []])('refuses %j', raw => {
    expect(parseRelease(raw)).toBeNull()
  })
})

const LATEST = { tag_name: 'v0.2.0', body: 'Notes', html_url: 'https://github.com/l0cky12/hingwing-2.0/releases/tag/v0.2.0', draft: false, prerelease: false }

const reply = (status: number, body: unknown, headers: Record<string, string> = {}): UpdateReply => ({
  status,
  headers: { get: name => headers[name.toLowerCase()] ?? null },
  json: async () => {
    if (body instanceof Error) throw body
    return body
  }
})

function harness(running = '0.1.0', on = true) {
  const enabled = feed(on)
  const asked: { url: string; accept: string | undefined }[] = []
  const pending: { resolve(r: UpdateReply): void; reject(e: Error): void; signal: AbortSignal }[] = []
  const timers: { ms: number; run: () => void; live: boolean }[] = []
  const checker = updateChecker({
    running, way: 'pacman', feedUrl: 'https://feed.test/latest', enabled,
    fetch: (url, init) => new Promise<UpdateReply>((resolve, reject) => {
      asked.push({ url, accept: init.headers.Accept })
      pending.push({ resolve, reject, signal: init.signal })
      init.signal.addEventListener('abort', () => reject(new Error('aborted')))
    }),
    clock: {
      after: (ms, run) => {
        const timer = { ms, run, live: true }
        timers.push(timer)
        return () => void (timer.live = false)
      }
    }
  })
  const flush = async () => { for (let i = 0; i < 10; i++) await Promise.resolve() }
  const answer = async (r: UpdateReply) => { pending.shift()!.resolve(r); await flush() }
  const liveTimer = (ms: number) => timers.find(timer => timer.live && timer.ms === ms)
  return { checker, enabled, asked, pending, answer, flush, liveTimer }
}

const shown = (h: ReturnType<typeof harness>) => h.checker.get().check

describe('the update checker', () => {
  it('asks GitHub for the latest release as JSON when it starts, and shows it is checking', () => {
    const h = harness()
    expect(h.asked).toEqual([{ url: 'https://feed.test/latest', accept: 'application/vnd.github+json' }])
    expect(shown(h)).toEqual({ state: 'checking' })
    expect(h.checker.get().running).toBe('0.1.0')
  })

  it('shows a newer release with its notes', async () => {
    const h = harness()
    await h.answer(reply(200, LATEST))
    expect(shown(h)).toEqual({ state: 'available', version: '0.2.0', notes: 'Notes', url: LATEST.html_url })
  })

  it.each([['the same', 'v0.1.0'], ['an older', 'v0.0.9'], ['a release the running prerelease passed', 'v0.1.0-rc.1']])('shows %s release as up to date', async (_, tag) => {
    const h = harness('0.1.0')
    await h.answer(reply(200, { ...LATEST, tag_name: tag }))
    expect(shown(h)).toEqual({ state: 'current' })
  })

  it('offers the release that follows a running prerelease', async () => {
    const h = harness('0.2.0-rc.1')
    await h.answer(reply(200, LATEST))
    expect(shown(h)).toMatchObject({ state: 'available', version: '0.2.0' })
  })

  it('counts no release published yet as up to date', async () => {
    const h = harness()
    await h.answer(reply(404, { message: 'Not Found' }))
    expect(shown(h)).toMatchObject({ state: 'current' })
  })

  it.each([
    ['a rate limit with none left', reply(403, {}, { 'x-ratelimit-remaining': '0' }), 'rate-limited'],
    ['any 429', reply(429, {}), 'rate-limited'],
    ['a 403 with calls left', reply(403, {}, { 'x-ratelimit-remaining': '12' }), 'unreadable'],
    ['a server error', reply(503, {}), 'unreadable'],
    ['a secondary rate limit, which waits on Retry-After', reply(403, {}, { 'x-ratelimit-remaining': '40', 'retry-after': '60' }), 'rate-limited'],
    ['a 403 whose message is no string', reply(403, { message: { toString: 1 } }, { 'x-ratelimit-remaining': '40' }), 'unreadable'],
    ['a secondary rate limit named only by its message', reply(403, { message: 'You have exceeded a secondary rate limit. Please wait a few minutes before you try again.' }, { 'x-ratelimit-remaining': '40' }), 'rate-limited'],
    ['a body that is no JSON', reply(200, new SyntaxError('Unexpected token')), 'unreadable'],
    ['a body of the wrong shape', reply(200, { tag_name: 7 }), 'unreadable'],
    ['a draft', reply(200, { ...LATEST, draft: true }), 'unreadable'],
    ['a prerelease', reply(200, { ...LATEST, prerelease: true }), 'unreadable'],
    ['a tag that is no version', reply(200, { ...LATEST, tag_name: 'nightly' }), 'unreadable']
  ] as const)('shows %s as %s', async (_, answer, problem) => {
    const h = harness()
    await h.answer(answer)
    expect(shown(h)).toEqual({ state: 'failed', problem })
  })

  it('shows no network as offline and never throws', async () => {
    const h = harness()
    h.pending.shift()!.reject(new Error('net::ERR_INTERNET_DISCONNECTED'))
    await h.flush()
    expect(shown(h)).toEqual({ state: 'failed', problem: 'offline' })
  })

  it('shows a reply that never comes as offline once the time is up', async () => {
    const h = harness()
    h.liveTimer(CHECK_TIMEOUT_MS)!.run()
    await h.flush()
    expect(shown(h)).toMatchObject({ state: 'failed', problem: 'offline' })
  })

  it('shows a running version it cannot read as unreadable', async () => {
    const h = harness('dev')
    await h.answer(reply(200, LATEST))
    expect(shown(h)).toMatchObject({ state: 'failed', problem: 'unreadable' })
  })

  it('looks again every six hours, and keeps the shown answer while it does', async () => {
    const h = harness()
    await h.answer(reply(200, LATEST))
    h.liveTimer(CHECK_EVERY_MS)!.run()
    expect(h.asked).toHaveLength(2)
    expect(shown(h)).toMatchObject({ state: 'available' })
    await h.answer(reply(200, { ...LATEST, tag_name: 'v0.3.0' }))
    expect(shown(h)).toMatchObject({ state: 'available', version: '0.3.0' })
  })

  it('tries again after a failure on the same schedule', async () => {
    const h = harness()
    await h.answer(reply(503, {}))
    h.liveTimer(CHECK_EVERY_MS)!.run()
    expect(shown(h)).toEqual({ state: 'checking' })
    expect(h.asked).toHaveLength(2)
  })

  it('joins a check made while one is under way', async () => {
    const h = harness()
    const first = h.checker.check()
    const second = h.checker.check()
    expect(h.asked).toHaveLength(1)
    await h.answer(reply(200, LATEST))
    await Promise.all([first, second])
    expect(shown(h)).toMatchObject({ state: 'available' })
  })

  it('checks now when asked, and shows it is checking', async () => {
    const h = harness()
    await h.answer(reply(200, { ...LATEST, tag_name: 'v0.1.0' }))
    void h.checker.check()
    expect(h.asked).toHaveLength(2)
    expect(shown(h)).toEqual({ state: 'checking' })
  })

  describe('with the switch', () => {
    it('starts off, asking nothing', () => {
      const h = harness('0.1.0', false)
      expect(shown(h)).toEqual({ state: 'off' })
      expect(h.asked).toEqual([])
      expect(h.liveTimer(CHECK_EVERY_MS)).toBeUndefined()
    })

    it('turned off, cancels the next look and shows off', async () => {
      const h = harness()
      await h.answer(reply(200, LATEST))
      expect(h.liveTimer(CHECK_EVERY_MS)).toBeDefined()
      h.enabled.set(false)
      expect(shown(h)).toEqual({ state: 'off' })
      expect(h.liveTimer(CHECK_EVERY_MS)).toBeUndefined()
    })

    it('turned on, checks at once', () => {
      const h = harness('0.1.0', false)
      h.enabled.set(true)
      expect(h.asked).toHaveLength(1)
      expect(shown(h)).toEqual({ state: 'checking' })
    })

    it('turned off during a check, is not overwritten by the late reply', async () => {
      const h = harness()
      const late = h.pending[0]!
      h.enabled.set(false)
      late.resolve(reply(200, LATEST))
      await h.flush()
      expect(shown(h)).toEqual({ state: 'off' })
      expect(h.liveTimer(CHECK_EVERY_MS)).toBeUndefined()
    })

    it('turned off and on during a check, takes only the new reply', async () => {
      const h = harness()
      const stale = h.pending.shift()!
      h.enabled.set(false)
      h.enabled.set(true)
      expect(h.asked).toHaveLength(2)
      stale.resolve(reply(200, { ...LATEST, tag_name: 'v9.9.9' }))
      await h.flush()
      expect(shown(h)).toEqual({ state: 'checking' })
      await h.answer(reply(200, LATEST))
      expect(shown(h)).toMatchObject({ state: 'available', version: '0.2.0' })
    })

    it('does nothing for a check now while off', async () => {
      const h = harness('0.1.0', false)
      await h.checker.check()
      expect(h.asked).toEqual([])
    })
  })

  it('stops looking once disposed', async () => {
    const h = harness()
    await h.answer(reply(200, LATEST))
    h.checker.dispose()
    expect(h.liveTimer(CHECK_EVERY_MS)).toBeUndefined()
    h.enabled.set(false)
    h.enabled.set(true)
    expect(h.asked).toHaveLength(1)
  })
})
