import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it, vi } from 'vitest'

const topics = vi.hoisted(() => ({ values: {} as Record<string, unknown> }))

vi.mock('../src/renderer/store', () => ({
  Epoch: {},
  run: async () => ({ ok: true, value: undefined }),
  useTopic: (topic: string) => topics.values[topic]
}))

const { FollowScreen } = await import('../src/renderer/setup/FollowScreen')

const switchOf = (html: string) => /<input[^>]*role="switch"[^>]*>/.exec(html)![0]

describe('the follow-the-screen row', () => {
  it('is off until the user turns it on', () => {
    topics.values = {}
    const html = renderToStaticMarkup(<FollowScreen />)
    expect(html).toContain('Open the screen when the bot starts using it')
    expect(switchOf(html)).not.toContain('checked')
  })

  it('reads the setting main keeps', () => {
    topics.values = { followScreen: true }
    expect(switchOf(renderToStaticMarkup(<FollowScreen />))).toContain('checked')
  })
})
