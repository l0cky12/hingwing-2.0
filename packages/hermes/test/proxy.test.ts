import { describe, expect, it } from 'vitest'
import { parseProxyHeaders, proxyHeadersFor, proxyHeadersOf, proxyProblemWords, type ProxyForm, type ProxyHeaders } from '../src/domain/proxy'
import type { GatewayUrl } from '../src/domain/reach'

const HTTPS = 'https://hermes.example.com' as GatewayUrl
const EMPTY: ProxyForm = { clientId: '', clientSecret: '', other: '' }
const parsed = (form: Partial<ProxyForm>, url = HTTPS) => parseProxyHeaders({ ...EMPTY, ...form }, url)
const headersOf = (form: Partial<ProxyForm>): ProxyHeaders => {
  const result = parsed(form)
  if (!result.ok || result.headers === null) throw new Error('the form did not parse')
  return result.headers
}

describe('the proxy fields of the setup form', () => {
  it('give no headers when they are empty, on any address', () => {
    expect(parsed({ other: '\n  \n' })).toEqual({ ok: true, headers: null })
    expect(parsed({}, 'http://192.168.1.20:9120' as GatewayUrl)).toEqual({ ok: true, headers: null })
  })

  it('make a Cloudflare Access service token and one header for each line, trimmed', () => {
    expect(parsed({ clientId: ' abc.access ', clientSecret: 's3cret', other: 'X-Team: blue\r\n\nX-Pangolin-Key:k:v' })).toEqual({
      ok: true,
      headers: [
        { name: 'CF-Access-Client-Id', value: 'abc.access' },
        { name: 'CF-Access-Client-Secret', value: 's3cret' },
        { name: 'X-Team', value: 'blue' },
        { name: 'X-Pangolin-Key', value: 'k:v' }
      ]
    })
  })

  it.each([
    [{ clientId: 'abc' }, { kind: 'half-token' }],
    [{ clientSecret: 'abc' }, { kind: 'half-token' }],
    [{ other: 'X-Team: blue\nno colon here' }, { kind: 'not-a-header', line: 2 }],
    [{ other: 'Bad Name: x' }, { kind: 'not-a-header', line: 1 }],
    [{ other: 'X-Empty:' }, { kind: 'not-a-header', line: 1 }],
    [{ other: '\nhost: evil.example.com' }, { kind: 'own-header', line: 2, name: 'host' }],
    [{ other: 'Cookie: a=b' }, { kind: 'own-header', line: 1, name: 'Cookie' }],
    [{ other: 'Authorization: Bearer x' }, { kind: 'own-header', line: 1, name: 'Authorization' }],
    [{ other: 'Origin: https://x' }, { kind: 'own-header', line: 1, name: 'Origin' }],
    [{ other: 'Upgrade: h2c' }, { kind: 'own-header', line: 1, name: 'Upgrade' }],
    [{ other: 'Sec-WebSocket-Protocol: x' }, { kind: 'own-header', line: 1, name: 'Sec-WebSocket-Protocol' }],
    [{ other: 'X-Hermes-Gateway-Ticket: x' }, { kind: 'own-header', line: 1, name: 'X-Hermes-Gateway-Ticket' }],
    [{ other: 'X-A: 1\nx-a: 2' }, { kind: 'repeated', line: 2, name: 'x-a' }],
    [{ clientId: 'a', clientSecret: 'b', other: 'cf-access-client-id: c' }, { kind: 'repeated', line: 1, name: 'cf-access-client-id' }],
    [{ other: 'X-A: one\rtwo' }, { kind: 'line-break', at: 1 }],
    [{ clientId: 'a\rb', clientSecret: 'c' }, { kind: 'line-break', at: 'client-id' }],
    [{ clientId: 'a', clientSecret: 'b\nc' }, { kind: 'line-break', at: 'client-secret' }],
    [{ other: `X-Big: ${'a'.repeat(9000)}` }, { kind: 'too-long' }]
  ])('refuse %j as %j', (form, problem) => {
    expect(parsed(form)).toEqual({ ok: false, problem })
  })

  it('refuse any header on a plain http address, even a loopback one', () => {
    for (const url of ['http://192.168.1.20:9120', 'http://127.0.0.1:9120']) {
      expect(parsed({ other: 'X-Team: blue' }, url as GatewayUrl)).toEqual({ ok: false, problem: { kind: 'plain-http' } })
    }
    expect(proxyProblemWords({ kind: 'plain-http' }).words).toBe('Highwing sends proxy headers only over HTTPS, and this address uses plain http.')
  })

  it('name the line or field of a problem, and never a value', () => {
    const secret = 'the-secret-value'
    const problems = [
      parsed({ other: `X-A: ${secret}\n${secret}` }),
      parsed({ clientId: secret }),
      parsed({ clientId: secret, clientSecret: `${secret}\r${secret}` }),
      parsed({ other: `Cookie: ${secret}` })
    ]
    const words = problems.map(result => (result.ok ? 'passed' : Object.values(proxyProblemWords(result.problem)).join(' ')))
    expect(words).toEqual([
      "Line 2 of Other headers isn't a header. Write each header on its own line as Name: value.",
      'A Cloudflare Access service token needs both its client ID and its client secret. Fill in both, or leave both empty.',
      'The Cloudflare Access client secret has a line break in its value. Give the value on one line.',
      'Line 1 of Other headers sets Cookie, which Highwing sets itself. Take that line out. Highwing sends Host, Cookie, Authorization, Origin, Upgrade and the other headers of the connection itself.'
    ])
  })
})

describe('kept proxy headers', () => {
  it('read back as they were written', () => {
    const headers = headersOf({ clientId: 'id', clientSecret: 'secret', other: 'X-Team: blue' })
    expect(proxyHeadersOf(JSON.parse(JSON.stringify(headers)))).toEqual(headers)
  })

  it.each([
    [null], [{}], [[]], [[{ name: 'Host', value: 'x' }]], [[{ name: 'X-A', value: 'a\nb' }]], [[{ name: 'X-A', value: ' padded ' }]],
    [[{ name: 'X-A', value: '1' }, { name: 'x-a', value: '2' }]], [[{ name: 'X-A' }]]
  ])('are none when what was kept is %j', raw => {
    expect(proxyHeadersOf(raw)).toBeNull()
  })
})

describe('where proxy headers go', () => {
  const headers = headersOf({ clientId: 'id', clientSecret: 'secret' })
  const sent = { 'CF-Access-Client-Id': 'id', 'CF-Access-Client-Secret': 'secret' }

  it('to the address and its socket, over https and wss', () => {
    expect(proxyHeadersFor(headers, HTTPS, 'https://hermes.example.com/api/status')).toEqual(sent)
    expect(proxyHeadersFor(headers, HTTPS, 'wss://hermes.example.com/api/ws')).toEqual(sent)
    expect(proxyHeadersFor(headers, 'https://hermes.example.com/hermes' as GatewayUrl, 'https://hermes.example.com:443/hermes/api/status')).toEqual(sent)
  })

  it('nowhere else: another host, port or scheme, or a plain http address', () => {
    for (const address of ['https://other.example.com/', 'https://hermes.example.com:8443/', 'http://hermes.example.com/', 'ws://hermes.example.com/api/ws', 'https://hermes.example.com.evil.test/', 'not a url']) {
      expect(proxyHeadersFor(headers, HTTPS, address), address).toEqual({})
    }
    expect(proxyHeadersFor(headers, 'http://hermes.example.com' as GatewayUrl, 'http://hermes.example.com/api/status')).toEqual({})
    expect(proxyHeadersFor(null, HTTPS, 'https://hermes.example.com/api/status')).toEqual({})
  })
})
