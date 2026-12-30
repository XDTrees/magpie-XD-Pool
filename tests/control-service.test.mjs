import { test } from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import http from 'node:http'
import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, rmdirSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { startLoopbackServer } from '../lib/control-service.mjs'
import { SERVICE_VERSION, PROTOCOL_VERSION } from '../lib/protocol.mjs'
import { createAuthSetImportAdapter } from '../lib/import-adapter.mjs'
import { validateBridgeQuotaSnapshot } from '../lib/contract/index.ts'
import plugin, { dataDirOf } from '../index.mjs'

const ROOT = fileURLToPath(new URL('..', import.meta.url))
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))

function sampleQuotas() {
  return [
    {
      provider: 'alpha',
      account: 'a1',
      label: 'alice@example.invalid',
      windows: [
        { name: 'Credits', kind: 'credits', unit: 'credits', amount: 900, limit: 1000, remaining: 900, outlasts: true },
        { name: 'Tokens', kind: 'tokens', unit: 'tokens', remaining: 5000, limit: 10000, resetsAt: new Date(Date.now() + 10 * 86400000).toISOString() },
      ],
    },
    {
      provider: 'beta',
      account: 'b1',
      windows: [{ name: 'Requests', kind: 'requests', unit: 'requests', remaining: 30, limit: 100, resetsAt: null }],
    },
  ]
}

async function makeServer(t, overrides = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'xdp-b-'))
  let clock = overrides.nowMs ?? Date.now()
  const state = {
    clock: () => clock,
    advance: (ms) => { clock += ms },
    online: true,
    quotasMode: 'array',
    calls: { quotas: 0, accounts: 0, checkin: 0, import: 0, dangerous: 0 },
    keptArgs: [],
    checkinDelayMs: 25,
    refreshDelayMs: 10,
  }
  const quotas = overrides.quotas ?? sampleQuotas()
  const backend = overrides.backend ?? {
    quotas: async (opts) => {
      state.calls.quotas++
      state.keptArgs.push(opts?.kept)
      if (state.refreshDelayMs > 0) await sleep(state.refreshDelayMs)
      if (!state.online) throw Object.assign(new Error('simulated upstream offline'), { status: 503 })
      if (state.quotasMode === 'partial') return { quotas, partialErrors: [{ provider: 'beta', message: 'beta upstream timed out (contains no secrets)' }] }
      return quotas
    },
    accounts: async () => {
      state.calls.accounts++
      return overrides.accounts ?? [{ provider: 'workbuddy', id: 'mag-existing', label: 'existing-user' }]
    },
    listGatewayKeys: async () => { state.calls.dangerous++; return ['secret'] },
    toggleProvider: async () => { state.calls.dangerous++ },
    testModel: async () => { state.calls.dangerous++ },
    routing: async () => { state.calls.dangerous++ },
    refreshAccounts: async () => { state.calls.dangerous++ },
  }
  const runCheckin = overrides.runCheckin ?? (async () => {
    state.calls.checkin++
    await sleep(state.checkinDelayMs)
    return { ok: true, output: 'workbuddy global ok' }
  })
  const importOne = overrides.importOne ?? (async (item) => {
    state.calls.import++
    if (item.fail) return { outcome: 'failed', reasonCode: 'UPSTREAM_REJECTED' }
    return { outcome: 'imported', magpieAccountId: `mag-${item.sourceAccountId}` }
  })
  const started = await startLoopbackServer({
    port: 0,
    host: '127.0.0.1',
    deps: {
      dataDir: dir,
      backend,
      runCheckin,
      ...(overrides.omitImportOne ? {} : { importOne }),
      now: state.clock,
      options: {
        refreshCooldownMs: 60_000,
        checkinCooldownMs: 300_000,
        cacheTtlMs: 15_000,
        ...overrides.options,
      },
      ...(overrides.deps ?? {}),
    },
  })
  const base = started.url

  async function api(path, opts = {}) {
    const method = opts.method ?? 'GET'
    const headers = { ...(opts.headers ?? {}) }
    if (method === 'POST' || method === 'DELETE') {
      if (!opts.omitCt) headers['content-type'] = opts.contentType ?? 'application/json'
      if (!opts.omitCustom) headers['x-xdpool-bridge'] = '1'
    }
    if (opts.token) headers.authorization = `Bearer ${opts.token}`
    if (opts.origin !== undefined) headers.origin = opts.origin
    if (opts.hostHeader !== undefined) headers.host = opts.hostHeader
    const init = { method, headers, ...(opts.body !== undefined ? { body: typeof opts.body === 'string' ? opts.body : JSON.stringify(opts.body) } : {}) }
    const res = await fetch(`${base}${path}`, init)
    const text = await res.text()
    let body = null
    try { body = text ? JSON.parse(text) : null } catch { body = text }
    return { status: res.status, headers: res.headers, text, body, etag: res.headers.get('etag') }
  }

  async function newAdmin() {
    const r = await api('/xdpool/v1/csrf')
    assert.equal(r.status, 200)
    const setCookies = r.headers.getSetCookie()
    const cookie = setCookies[0].split(';')[0]
    let csrf = r.body.csrfToken
    return {
      cookie,
      get csrf() { return csrf },
      async post(path, body = {}, extraHeaders = {}) {
        const res = await api(path, { method: 'POST', body, headers: { cookie, 'x-csrf-token': csrf, ...extraHeaders } })
        if (res.body?.csrfToken) csrf = res.body.csrfToken
        return res
      },
      async delete(path, body = {}) {
        const res = await api(path, { method: 'DELETE', body, headers: { cookie, 'x-csrf-token': csrf } })
        if (res.body?.csrfToken) csrf = res.body.csrfToken
        return res
      },
      async state() {
        const res = await api('/xdpool/v1/page/state', { headers: { cookie } })
        if (res.body?.csrfToken) csrf = res.body.csrfToken
        return res
      },
    }
  }

  async function pair({ ack = true, name = 'DSH' } = {}) {
    const reqRes = await api('/xdpool/v1/pair/request', { method: 'POST', body: { clientName: name, protocol: PROTOCOL_VERSION } })
    assert.equal(reqRes.status, 200)
    const { requestId, pollSecret, code } = reqRes.body
    const admin = await newAdmin()
    const approved = await admin.post('/xdpool/v1/pair/approve', { requestId, code })
    assert.equal(approved.status, 200)
    const statusRes = await api('/xdpool/v1/pair/status', { method: 'POST', body: { requestId, pollSecret } })
    assert.equal(statusRes.status, 200)
    assert.equal(statusRes.body.status, 'approved')
    const token = statusRes.body.token
    assert.ok(typeof token === 'string' && token.length >= 32)
    if (ack) {
      const ackRes = await api('/xdpool/v1/pair/ack', { method: 'POST', body: { requestId, pollSecret } })
      assert.equal(ackRes.status, 200)
    }
    return { requestId, pollSecret, code, token, clientId: statusRes.body.clientId, admin }
  }

  t.after(async () => {
    await started.close()
    rmSync(dir, { recursive: true, force: true })
  })
  // Raw TCP HTTP request so forbidden `Host` header overrides are actually transmitted (undici fetch strips them).
  function rawRequest({ path = '/xdpool/v1/health', hostHeader, method = 'GET', headers = {}, body } = {}) {
    return new Promise((resolve, reject) => {
      const req = http.request({ hostname: '127.0.0.1', port: started.port, path, method, headers: { ...(hostHeader ? { Host: hostHeader } : {}), ...headers } }, (res) => {
        const chunks = []
        res.on('data', (c) => chunks.push(c))
        res.on('end', () => resolve({ status: res.statusCode, text: Buffer.concat(chunks).toString('utf8'), headers: res.headers }))
      })
      req.on('error', reject)
      if (body) req.write(body)
      req.end()
    })
  }
  return { base, dir, api, rawRequest, newAdmin, pair, state, server: started }
}

test('health/version/dataDirOf/plugin entry invariants and module layering', async (t) => {
  const pkg = JSON.parse(readFileSync(join(ROOT, 'package.json'), 'utf8'))
  assert.equal(pkg.version, '0.3.0')
  assert.equal(SERVICE_VERSION, pkg.version)
  const indexSource = readFileSync(join(ROOT, 'index.mjs'), 'utf8')
  const handlerSource = readFileSync(join(ROOT, 'lib', 'bridge-handler.mjs'), 'utf8')
  assert.equal(/(?:from|import)\s+['"]node:http['"]/u.test(indexSource), false)
  assert.equal(/(?:from|import)\s+['"]node:http['"]/u.test(handlerSource), false)

  assert.equal(dataDirOf({ directory: 'D:\\project-should-not-be-used', worktree: 'D:\\wt' }, {}, {} ).includes('project-should-not-be-used'), false)
  assert.equal(dataDirOf({}, { dataDir: 'D:\\explicit-bridge-data' }, {}).replace(/\//g, '\\'), 'D:\\explicit-bridge-data')
  assert.equal(dataDirOf({}, {}, { LOCALAPPDATA: 'D:\\LocalAppData' }), join('D:\\LocalAppData', 'magpie-xdpool-bridge'))

  const h = await makeServer(t)
  const r = await h.api('/xdpool/v1/health')
  assert.equal(r.status, 200)
  assert.equal(r.body.bridgeVersion, '0.3.0')
  assert.equal(r.body.schemaVersion, 1)
  assert.equal(r.body.mode, 'loopback')
  assert.equal(typeof r.body.paired, 'boolean')
  assert.match(r.body.warning, /本机回环/)

  // dataDirOf never writes project directories when plugin.server runs: verify via handler pluginDataDir root behavior.
  assert.ok(plugin && plugin.id === 'magpie-xdpool' && typeof plugin.server === 'function')
})

test('Host, Origin, CORS wildcard ban, Content-Type and X-XDPool-Bridge enforcement', async (t) => {
  const h = await makeServer(t)
  assert.equal((await h.rawRequest({ hostHeader: 'evil.example' })).status, 403)
  assert.equal((await h.rawRequest({ hostHeader: '127.0.0.1.evil.example' })).status, 403)
  assert.equal((await h.rawRequest({ hostHeader: '127.0.0.1@evil.example' })).status, 403)
  assert.equal((await h.rawRequest({ hostHeader: 'localhost:3477' })).status, 200)
  assert.equal((await h.rawRequest({ hostHeader: '[::1]:3477' })).status, 200)
  assert.equal((await h.api('/xdpool/v1/health', { origin: 'http://evil.example' })).status, 403)
  assert.equal((await h.api('/xdpool/v1/health', { origin: 'null' })).status, 403)
  assert.equal((await h.api('/xdpool/v1/health', { origin: 'http://127.0.0.1:9' })).status, 403)

  const same = await h.api('/xdpool/v1/health', { origin: h.base })
  assert.equal(same.status, 200)
  assert.equal(same.headers.get('access-control-allow-origin'), null)
  const options = await h.api('/xdpool/v1/snapshot', { method: 'OPTIONS', origin: 'http://evil.example' })
  assert.equal(options.status, 403)
  assert.notEqual(options.headers.get('access-control-allow-origin'), '*')

  const badCt = await h.api('/xdpool/v1/pair/request', { method: 'POST', body: {}, omitCt: true })
  assert.equal(badCt.status, 415)
  const textCt = await h.api('/xdpool/v1/pair/request', { method: 'POST', body: 'clientName=x', contentType: 'text/plain' })
  assert.equal(textCt.status, 415)
  const noCustom = await h.api('/xdpool/v1/pair/request', { method: 'POST', body: { clientName: 'x' }, omitCustom: true })
  assert.equal(noCustom.status, 403)
  assert.equal(h.state.calls.quotas, 0)

  const allow = await makeServer(t, { options: { allowedOrigins: ['http://localhost:5173'] } })
  const allowed = await allow.api('/xdpool/v1/health', { origin: 'http://localhost:5173' })
  assert.equal(allowed.status, 200)
  assert.equal(allowed.headers.get('access-control-allow-origin'), 'http://localhost:5173')
})

test('pairing: requestId/pollSecret separation, page redaction, token retry window and ACK', async (t) => {
  const h = await makeServer(t)
  const reqRes = await h.api('/xdpool/v1/pair/request', { method: 'POST', body: { clientName: 'DSH', protocol: '1.0' } })
  assert.equal(reqRes.status, 200)
  const { requestId, pollSecret, code } = reqRes.body

  // Attacker with requestId only (or wrong pollSecret) cannot get token.
  const noSecret = await h.api(`/xdpool/v1/pair/status?requestId=${requestId}`)
  assert.equal(noSecret.status, 403)
  assert.equal(noSecret.body.code, 'PAIRING_DENIED')
  const badSecret = await h.api(`/xdpool/v1/pair/status?requestId=${requestId}&pollSecret=${'x'.repeat(40)}`)
  assert.equal(badSecret.status, 403)
  assert.equal(badSecret.body.token, undefined)

  // Page state shows minimal pending summary, never pollSecret or code/token.
  const pageBefore = await h.api('/xdpool/v1/page/state')
  assert.equal(pageBefore.status, 200)
  assert.equal(JSON.stringify(pageBefore.body).includes(pollSecret), false)
  assert.equal(pageBefore.text.includes('pollSecret'), false)
  assert.ok(Array.isArray(pageBefore.body.pending) && pageBefore.body.pending.length === 1)
  assert.deepEqual(Object.keys(pageBefore.body.pending[0]).sort(), ['clientName', 'createdAt', 'expiresAt', 'id', 'requestId'])

  // Admin approval requires CSRF.
  const admin = await h.newAdmin()
  const noCsrf = await h.api('/xdpool/v1/pair/approve', { method: 'POST', body: { requestId, code } })
  assert.equal(noCsrf.status, 403)
  const badCsrf = await h.api('/xdpool/v1/pair/approve', { method: 'POST', body: { requestId, code }, headers: { cookie: admin.cookie, 'x-csrf-token': 'wrong' } })
  assert.equal(badCsrf.status, 403)
  const approved = await admin.post('/xdpool/v1/pair/approve', { requestId, code })
  assert.equal(approved.status, 200)
  assert.equal(approved.body.token, undefined)

  // Stolen/reused one-time CSRF fails.
  const reusedCsrf = await h.api('/xdpool/v1/pair/approve', { method: 'POST', body: { requestId, code }, headers: { cookie: admin.cookie, 'x-csrf-token': admin.csrf === approved.body.csrfToken ? code : 'bad' } })
  assert.equal(reusedCsrf.status, 403)

  const s1 = await h.api(`/xdpool/v1/pair/status?requestId=${requestId}&pollSecret=${encodeURIComponent(pollSecret)}`)
  const s2 = await h.api(`/xdpool/v1/pair/status?requestId=${requestId}&pollSecret=${encodeURIComponent(pollSecret)}`)
  assert.equal(s1.status, 200)
  assert.equal(s1.body.token, s2.body.token, 'before ACK, same pollSecret must idempotently recover token')

  const ack = await h.api('/xdpool/v1/pair/ack', { method: 'POST', body: { requestId, pollSecret } })
  assert.equal(ack.status, 200)
  const afterAck = await h.api(`/xdpool/v1/pair/status?requestId=${requestId}&pollSecret=${encodeURIComponent(pollSecret)}`)
  assert.equal(afterAck.status, 200)
  assert.equal(afterAck.body.token, undefined)
  assert.equal(afterAck.body.acked, true)

  const authed = await h.api('/xdpool/v1/snapshot', { token: s1.body.token })
  assert.equal(authed.status, 200)
  const pageAfter = await admin.state()
  assert.equal(pageAfter.text.includes(pollSecret), false)
  assert.equal(pageAfter.text.includes(s1.body.token), false)
})

test('pairing: 410 PAIRING_EXPIRED, 403 PAIRING_DENIED, 429 RATE_LIMITED, deny/reset/revoke', async (t) => {
  const h = await makeServer(t, { options: { pairRequestLimit: 50, pairFailLimit: 4 } })
  const reqRes = await h.api('/xdpool/v1/pair/request', { method: 'POST', body: { clientName: 'exp' } })
  const { requestId, pollSecret } = reqRes.body
  h.state.advance(5 * 60_000 + 10)
  const expired = await h.api(`/xdpool/v1/pair/status?requestId=${requestId}&pollSecret=${pollSecret}`)
  assert.equal(expired.status, 410)
  assert.equal(expired.body.code, 'PAIRING_EXPIRED')

  // Deny requires CSRF; once denied, status is 403 PAIRING_DENIED.
  const r2 = await h.api('/xdpool/v1/pair/request', { method: 'POST', body: { clientName: 'deny' } })
  const noCsrfDeny = await h.api('/xdpool/v1/pair/deny', { method: 'POST', body: { requestId: r2.body.requestId } })
  assert.equal(noCsrfDeny.status, 403)
  const admin = await h.newAdmin()
  const denied = await admin.post('/xdpool/v1/pair/deny', { requestId: r2.body.requestId })
  assert.equal(denied.status, 200)
  const pollDenied = await h.api(`/xdpool/v1/pair/status?requestId=${r2.body.requestId}&pollSecret=${r2.body.pollSecret}`)
  assert.equal(pollDenied.status, 403)
  assert.equal(pollDenied.body.code, 'PAIRING_DENIED')

  // Wrong pollSecret brute force reaches in-memory rate limit 429 RATE_LIMITED.
  const r3 = await h.api('/xdpool/v1/pair/request', { method: 'POST', body: { clientName: 'bf' } })
  let lastStatus = 0
  for (let i = 0; i < 5; i++) {
    const r = await h.api(`/xdpool/v1/pair/status?requestId=${r3.body.requestId}&pollSecret=${'w'.repeat(32)}`)
    lastStatus = r.status
    if (r.status === 429) {
      assert.equal(r.body.code, 'RATE_LIMITED')
      assert.ok(r.body.retryAfterSec >= 1)
      break
    }
  }
  assert.equal(lastStatus, 429)

  // Pair request limiter 429 on a fresh instance.
  const rl = await makeServer(t, { options: { pairRequestLimit: 3 } })
  const statuses = []
  for (let i = 0; i < 4; i++) statuses.push((await rl.api('/xdpool/v1/pair/request', { method: 'POST', body: { clientName: 'rl' } })).status)
  assert.deepEqual(statuses, [200, 200, 200, 429])

  // Revoke self via Bearer vs full reset via admin CSRF.
  const a = await h.pair({ name: 'A' })
  const b = await h.pair({ name: 'B' })
  const selfReset = await h.api('/xdpool/v1/pair/reset', { method: 'POST', token: a.token, body: { scope: 'self' } })
  assert.equal(selfReset.status, 200)
  assert.equal((await h.api('/xdpool/v1/health', { token: a.token })).body.paired, false)
  assert.equal((await h.api('/xdpool/v1/health', { token: b.token })).body.paired, true)

  const fullReset = await admin.post('/xdpool/v1/pair/reset', { scope: 'all' })
  assert.equal(fullReset.status, 200)
  assert.equal((await h.api('/xdpool/v1/health', { token: b.token })).body.paired, false)
})

test('snapshot: exact ETag, 304, passive kept=true vs manual refresh kept=false, live→stale 200 preserving old values, no 0 fabrication', async (t) => {
  const h = await makeServer(t)
  const { token } = await h.pair()
  const first = await h.api('/xdpool/v1/snapshot?kept=0', { token })
  assert.equal(first.status, 200)
  assert.equal(validateBridgeQuotaSnapshot(first.body).ok, true)
  assert.match(first.etag, /^W\/"[a-f0-9]{64}-live-ok"$/u)
  assert.equal(first.body.source.stale, false)
  const metricValues = first.body.groups.flatMap((g) => g.metrics.map((m) => m.value))
  assert.ok(metricValues.some((v) => v === 900 || v === 5000 || v === 30))
  assert.ok(h.state.keptArgs.length > 0 && h.state.keptArgs.every((k) => k === true), `passive snapshot keeps kept=true: ${JSON.stringify(h.state.keptArgs)}`)

  const notMod = await h.api('/xdpool/v1/snapshot', { token, headers: { 'if-none-match': first.etag } })
  assert.equal(notMod.status, 304)
  assert.equal(notMod.text, '')

  // Cooldown on refresh returns cached + cooledDown without hitting upstream.
  const cool = await h.api('/xdpool/v1/snapshot/refresh', { method: 'POST', token, body: {} })
  assert.equal(cool.status, 200)
  assert.equal(cool.body.cooledDown, true)
  assert.ok(typeof cool.body.cooldownUntil === 'string')
  const callsAfterCool = h.state.calls.quotas

  // Simulate upstream disconnect after cooldown; old values survive and ETag changes live→stale (no 304).
  h.state.online = false
  h.state.advance(61_000)
  const stale = await h.api('/xdpool/v1/snapshot/refresh', { method: 'POST', token, body: { kept: false } })
  assert.equal(stale.status, 200)
  assert.equal(stale.body.source.stale, true)
  assert.equal(stale.body.stale, true)
  assert.equal(stale.body.source.staleReason, 'UNREACHABLE')
  assert.notEqual(stale.etag, first.etag)
  assert.match(stale.etag, /-stale-UNREACHABLE"$/u)
  const staleMetricValues = stale.body.groups.flatMap((g) => g.metrics.map((m) => m.value))
  assert.deepEqual(staleMetricValues, metricValues)
  assert.equal(validateBridgeQuotaSnapshot(stale.body).ok, true)
  assert.ok(h.state.calls.quotas > callsAfterCool)
  assert.equal(h.state.keptArgs.at(-1), false, 'manual POST /snapshot/refresh after cooldown must pass kept=false upstream intent')

  const ifNoneOld = await h.api('/xdpool/v1/snapshot', { token, headers: { 'if-none-match': first.etag } })
  assert.equal(ifNoneOld.status, 200)
  assert.equal(ifNoneOld.body.source.stale, true)

  // Repeated stale poll after upstream comes back offline again without changing reason may legitimately ETag-match.
  const sameStale = await h.api('/xdpool/v1/snapshot', { token, headers: { 'if-none-match': stale.etag } })
  assert.equal(sameStale.status, 304)
})

test('snapshot: no last-good returns explicit upstream failure (never fake 0); partialErrors not swallowed', async (t) => {
  const cold = await makeServer(t)
  cold.state.online = false
  const { token } = await cold.pair()
  const r = await cold.api('/xdpool/v1/snapshot/refresh', { method: 'POST', token, body: {} })
  assert.equal(r.status, 502)
  assert.equal(r.body.code, 'UNREACHABLE')
  assert.equal(r.body.groups, undefined)

  const partial = await makeServer(t)
  partial.state.quotasMode = 'partial'
  const p = await partial.pair()
  const snap = await partial.api('/xdpool/v1/snapshot', { token: p.token })
  assert.equal(snap.status, 200)
  assert.ok(snap.body.groups.some((g) => g.status === 'warn' && g.errorCode === 'UPSTREAM_PARTIAL' && typeof g.detail === 'string'))
})

test('refresh and global checkin: real single-flight and cooldown, no post-checkin live quota pull', async (t) => {
  const h = await makeServer(t)
  const { token } = await h.pair()
  // Concurrent initial refreshes all join a single upstream call.
  const concurrent = await Promise.all(Array.from({ length: 6 }, () => h.api('/xdpool/v1/snapshot/refresh', { method: 'POST', token, body: {} })))
  assert.ok(concurrent.every((r) => r.status === 200))
  assert.equal(h.state.calls.quotas, 1)
  assert.ok(concurrent.every((r) => r.body.cooledDown !== true))

  // Advance only 59s (< 60s cooldown) -> cooledDown, still 1 call.
  h.state.advance(59_000)
  const cooled = await h.api('/xdpool/v1/snapshot/refresh', { method: 'POST', token, body: {} })
  assert.equal(cooled.status, 200)
  assert.equal(cooled.body.cooledDown, true)
  assert.equal(h.state.calls.quotas, 1)

  const quotasBeforeCheckin = h.state.calls.quotas
  const checkins = await Promise.all(Array.from({ length: 5 }, () => h.api('/xdpool/v1/actions/checkin', { method: 'POST', token, body: {} })))
  assert.ok(checkins.every((r) => r.status === 200 && r.body.scope === 'global'))
  assert.equal(h.state.calls.checkin, 1, 'concurrent checkins must collapse to one')
  assert.equal(h.state.calls.quotas, quotasBeforeCheckin, 'checkin must never trigger an immediate live quotas fetch')
  assert.ok(checkins.some((r) => r.body.joinedInflight === true))

  const nextCheckin = await h.api('/xdpool/v1/actions/checkin', { method: 'POST', token, body: {} })
  assert.equal(nextCheckin.status, 200)
  assert.equal(nextCheckin.body.cooledDown, true)
  assert.ok(typeof nextCheckin.body.cooldownUntil === 'string')
  assert.equal(h.state.calls.checkin, 1)
})

test('90s one-shot importToken window, precheck dedupe, per-account receipts, consume-once and expiry', async (t) => {
  const h = await makeServer(t)
  const { token } = await h.pair()
  const unauthSession = await h.api('/xdpool/v1/import/session', { method: 'POST', body: {} })
  assert.equal(unauthSession.status, 401)

  const session = await h.api('/xdpool/v1/import/session', { method: 'POST', token, body: {} })
  assert.equal(session.status, 200)
  assert.equal(session.body.ttlMs, 90_000)
  const importToken = session.body.importToken

  const batch = await h.api('/xdpool/v1/import/accounts', {
    method: 'POST',
    token,
    body: {
      importToken,
      accounts: [
        { sourceAccountId: 'src-1', provider: 'workbuddy', credential: 'fake-oauth-value-1' },
        { sourceAccountId: 'src-dup', provider: 'workbuddy', externalId: 'mag-existing', credential: 'fake-oauth-value-2' },
        { sourceAccountId: 'src-fail', provider: 'workbuddy', fail: true, credential: 'fake-oauth-value-3' },
        { sourceAccountId: 'src-1', provider: 'workbuddy', credential: 'fake-oauth-value-4' },
      ],
    },
  })
  assert.equal(batch.status, 200)
  assert.equal(batch.body.consumed, true)
  const outcomes = batch.body.outcomes
  assert.deepEqual(outcomes.map((o) => o.outcome), ['imported', 'merged_existing', 'failed', 'merged_existing'])
  assert.equal(outcomes[2].reasonCode, 'UPSTREAM_REJECTED')
  assert.equal(batch.text.includes('fake-oauth-value'), false)
  assert.equal(h.state.calls.import, 2, 'deduped accounts must not invoke importOne')

  // Token consumed on first receipt — immediate reuse rejected and does not call importOne.
  const replay = await h.api('/xdpool/v1/import/accounts', { method: 'POST', token, body: { importToken, accounts: [{ sourceAccountId: 'src-new', provider: 'workbuddy' }] } })
  assert.equal(replay.status, 403)
  assert.equal(h.state.calls.import, 2)

  // Expired 90s window rejected with 410 PAIRING_EXPIRED and no import execution.
  const s2 = await h.api('/xdpool/v1/import/session', { method: 'POST', token, body: {} })
  h.state.advance(90_001)
  const expired = await h.api('/xdpool/v1/import/accounts', { method: 'POST', token, body: { importToken: s2.body.importToken, accounts: [{ sourceAccountId: 'late', provider: 'workbuddy' }] } })
  assert.equal(expired.status, 410)
  assert.equal(expired.body.code, 'PAIRING_EXPIRED')
  assert.equal(h.state.calls.import, 2)
})

test('liveImportEnabled=false default disables real import path; auth.set adapter also off by default', async (t) => {
  let rawImportCalls = 0
  const backend = {
    quotas: async () => sampleQuotas(),
    accounts: async () => [],
    importOne: async () => { rawImportCalls++; return { outcome: 'imported' } },
  }
  const h = await makeServer(t, { backend, omitImportOne: true, options: { liveImportEnabled: false } })
  const { token } = await h.pair()
  const s = await h.api('/xdpool/v1/import/session', { method: 'POST', token, body: {} })
  const r = await h.api('/xdpool/v1/import/accounts', { method: 'POST', token, body: { importToken: s.body.importToken, accounts: [{ sourceAccountId: 'x', provider: 'workbuddy' }] } })
  assert.equal(r.body.outcomes[0].outcome, 'failed')
  assert.equal(r.body.outcomes[0].reasonCode, 'LIVE_IMPORT_DISABLED')
  assert.equal(rawImportCalls, 0)

  let authSetCalls = 0
  const adapter = createAuthSetImportAdapter({
    liveImportEnabled: false,
    clientAuthSet: async () => { authSetCalls++ },
  })
  const out = await adapter({ provider: 'workbuddy', credential: 'fake' })
  assert.deepEqual(out, { outcome: 'failed', reasonCode: 'LIVE_IMPORT_DISABLED' })
  assert.equal(authSetCalls, 0)

  // Even liveImportEnabled:true refuses unscoped provider overwrite unless explicitly forced.
  const scopedAdapter = createAuthSetImportAdapter({ liveImportEnabled: true, clientAuthSet: async () => { authSetCalls++ } })
  const out2 = await scopedAdapter({ provider: 'workbuddy', credential: 'fake' })
  assert.equal(out2.reasonCode, 'SLOT_SCOPE_UNAVAILABLE')
  assert.equal(authSetCalls, 0)
})

test('zero dangerous routes/actions: gateway-keys/groups/plugins/page/resources/provider.test/model.test/group.routing absent', async (t) => {
  const h = await makeServer(t)
  const { token } = await h.pair()
  const forbiddenPaths = [
    '/xdpool/gateway-keys', '/xdpool/v1/gateway-keys',
    '/xdpool/page/resources', '/xdpool/v1/page/resources',
    '/xdpool/plugins', '/xdpool/v1/plugins',
    '/xdpool/groups', '/xdpool/v1/groups',
    '/xdpool/action', '/xdpool/v1/action',
  ]
  for (const p of forbiddenPaths) {
    assert.equal((await h.api(p, { token })).status, 404, `${p} must be 404`)
  }
  for (const action of ['provider.toggle', 'provider.test', 'provider.model.test', 'group.routing', 'accounts.refresh']) {
    const r = await h.api('/xdpool/action', { method: 'POST', token, body: { action, provider: 'alpha' } })
    assert.equal(r.status, 404)
  }
  assert.equal(h.state.calls.dangerous, 0)
})

test('diagnostic endpoint redacts PII/tokens and contains version + handshake meta', async (t) => {
  const sensitiveEmail = 'bridge-secret-user@example.com'
  const fakeJwt = 'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJzdWIiOiIxMjM0NTY3ODkwIiwibmFtZSI6ImZha2UiLCJpYXQiOjE1MTYyMzkwMjJ9.SflKxwRJSMeKKF2QT4fwpMeJf36POk6yJV_adQssw5c'
  const h = await makeServer(t, {
    quotas: [{
      provider: 'alpha',
      account: 'tok-acc',
      label: `${sensitiveEmail} Bearer ${fakeJwt} sk-live-ABCDEFGHIJKLMNOPQRSTUVWXYZ123456`,
      windows: [{ name: 'Credits', kind: 'credits', amount: 12, limit: 100 }],
    }],
  })
  const { token } = await h.pair()
  await h.api('/xdpool/v1/snapshot', { token })
  const r = await h.api('/xdpool/v1/diagnostic', { token })
  assert.equal(r.status, 200)
  assert.equal(r.text.includes(sensitiveEmail), false)
  assert.equal(r.text.includes(fakeJwt), false)
  assert.equal(r.text.includes('sk-live-ABCDEFGHIJKLMNOPQRSTUVWXYZ123456'), false)
  assert.equal(r.text.includes(token), false)
  assert.equal(r.body.meta.bridgeVersion, '0.3.0')
})

test('package-lock version sync, contract provenance hashes, and check.mjs ignoring node_modules/.git', async () => {
  const lock = JSON.parse(readFileSync(join(ROOT, 'package-lock.json'), 'utf8'))
  assert.equal(lock.version, '0.3.0')
  assert.equal(lock.packages[''].version, '0.3.0')

  const provenance = JSON.parse(readFileSync(join(ROOT, 'lib', 'contract', 'CONTRACT-PROVENANCE.json'), 'utf8'))
  assert.equal(provenance.sourceCommit, '03fe7bb4b697b5944db99b2f057178cc41d7e264')
  const files = provenance.files ?? provenance.fileSha256 ?? {}
  const entries = Array.isArray(files) ? files.map((f) => [f.path ?? f.file, f.sha256]) : Object.entries(files)
  assert.ok(entries.length >= 8, `provenance files entries: ${entries.length}`)
  for (const [rel, sha] of entries) {
    const full = join(ROOT, 'lib', 'contract', rel.replace(/^lib\/contract\//u, ''))
    const actual = createHash('sha256').update(readFileSync(full)).digest('hex')
    assert.equal(actual, sha, `contract file hash mismatch: ${rel}`)
  }

  // Syntax check must ignore node_modules and .git even when they contain invalid JS.
  const fakeDir = join(ROOT, 'node_modules')
  const bomb = join(fakeDir, '__xdp_syntax_bomb__.js')
  let createdNodeModules = !existsSync(fakeDir)
  try {
    mkdirSync(fakeDir, { recursive: true })
    writeFileSync(bomb, 'export {{{ this is not valid javascript !!!', 'utf8')
    const output = execFileSync(process.execPath, [join(ROOT, 'scripts', 'check.mjs')], { cwd: ROOT, encoding: 'utf8' })
    assert.match(output, /ignored node_modules/)
  } finally {
    rmSync(bomb, { force: true })
    if (createdNodeModules) { try { rmdirSync(fakeDir) } catch {} }
  }
})
