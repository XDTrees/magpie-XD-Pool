import { test } from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { startLoopbackServer } from '../lib/control-service.mjs'
import { createSnapshotController } from '../lib/snapshot-controller.mjs'
import { createMagpieClient } from '../lib/magpie-client.mjs'
import * as magpieCli from '../lib/magpie-cli.mjs'
import { redactSnapshot } from '../lib/contract/redact.ts'
import { PROTOCOL_VERSION } from '../lib/protocol.mjs'

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))

function sampleQuotas() {
  return [
    {
      provider: 'alpha',
      account: 'acc-alpha-1',
      label: 'synthetic-alpha-label',
      windows: [
        { name: 'Credits', kind: 'credits', unit: 'credits', amount: 900, limit: 1000, remaining: 900, outlasts: true },
      ],
    },
  ]
}

async function api(base, path, opts = {}) {
  const method = opts.method ?? 'GET'
  const headers = { ...(opts.headers ?? {}) }
  if (method === 'POST' || method === 'DELETE') {
    headers['content-type'] = 'application/json'
    headers['x-xdpool-bridge'] = '1'
  }
  if (opts.token) headers.authorization = `Bearer ${opts.token}`
  if (opts.origin !== undefined) headers.origin = opts.origin
  const res = await fetch(`${base}${path}`, {
    method,
    headers,
    ...(opts.body !== undefined ? { body: JSON.stringify(opts.body) } : {}),
  })
  const text = await res.text()
  let body = null
  try { body = text ? JSON.parse(text) : null } catch { body = text }
  return { status: res.status, headers: res.headers, text, body, etag: res.headers.get('etag') }
}

function makeBackend(overrides = {}) {
  const state = { keptArgs: [], importCalls: 0, quotaCalls: 0, online: true }
  return {
    state,
    backend: {
      quotas: async (opts) => {
        state.quotaCalls++
        state.keptArgs.push(opts?.kept)
        await sleep(5)
        if (!state.online) throw Object.assign(new Error('synthetic upstream offline'), { status: 503 })
        return sampleQuotas()
      },
      accounts: async () => [{ provider: 'alpha', id: 'acc-alpha-1', label: 'synthetic-alpha-label' }],
      ...overrides,
    },
  }
}

async function pair(base) {
  const reqRes = await api(base, '/xdpool/v1/pair/request', {
    method: 'POST',
    body: { clientName: 'GPT-review-test', protocol: PROTOCOL_VERSION },
  })
  assert.equal(reqRes.status, 200)
  const { requestId, pollSecret, code } = reqRes.body
  const csrfRes = await api(base, '/xdpool/v1/csrf')
  const cookie = csrfRes.headers.getSetCookie()[0].split(';')[0]
  let csrfToken = csrfRes.body.csrfToken
  const app = await api(base, '/xdpool/v1/pair/approve', {
    method: 'POST',
    body: { requestId, code },
    headers: { cookie, 'x-csrf-token': csrfToken },
  })
  assert.equal(app.status, 200)
  if (app.body.csrfToken) csrfToken = app.body.csrfToken
  const st = await api(base, '/xdpool/v1/pair/status', { method: 'POST', body: { requestId, pollSecret } })
  assert.equal(st.status, 200)
  assert.equal(typeof st.body.token, 'string')
  const ack = await api(base, '/xdpool/v1/pair/ack', { method: 'POST', body: { requestId, pollSecret } })
  assert.equal(ack.status, 200)
  return { token: st.body.token, clientId: st.body.clientId, requestId, pollSecret, cookie, csrfToken, code }
}

async function startServer(t, deps, options = {}) {
  const started = await startLoopbackServer({
    port: 0,
    host: '127.0.0.1',
    deps: {
      options: { refreshCooldownMs: 60_000, checkinCooldownMs: 300_000, cacheTtlMs: 15_000, ...options },
      runCheckin: async () => ({ ok: true, output: 'synthetic ok' }),
      ...deps,
    },
  })
  t.after(async () => { await started.close() })
  return started
}

// ---------- P1 #4: cold-start lockout + kept intent pass-through ----------

test('P1 #4: warm last-good keeps nextRefreshAt=0 so first snapshot fetches immediately; failure falls back to last-good', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'xdp-cold-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const fixedNow = Date.now()

  const seedBackend = {
    quotas: async () => sampleQuotas(),
    accounts: async () => [{ provider: 'alpha', id: 'acc-alpha-1', label: 'synthetic-alpha-label' }],
  }
  const c1 = createSnapshotController({
    backend: seedBackend,
    now: () => fixedNow,
    options: { refreshCooldownMs: 60_000 },
    dataDir: dir,
  })
  const seeded = await c1.refreshSnapshot({ kept: false })
  assert.equal(seeded.cooledDown, false)
  assert.equal(existsSync(join(dir, 'last-good.json')), true)

  // Restart at the EXACT same timestamp with healthy upstream -> immediate refresh despite warm last-good.
  const b2 = { keptArgs: [], async quotas(opts) { this.keptArgs.push(opts?.kept); return sampleQuotas() }, async accounts() { return [] } }
  const c2 = createSnapshotController({
    backend: b2,
    now: () => fixedNow,
    options: { refreshCooldownMs: 60_000 },
    dataDir: dir,
  })
  const live = await c2.getSnapshot()
  assert.equal(b2.keptArgs.length, 1, 'first getSnapshot after warm restore must not be blocked by 60s cooldown')
  assert.deepEqual(b2.keptArgs, [true], 'passive getSnapshot uses kept=true cache view')
  assert.equal(live.snapshot.source.stale, false)

  // Immediate manual refresh is still protected by 60s cooldown (anti-abuse).
  const cool = await c2.refreshSnapshot({ kept: false })
  assert.equal(cool.cooledDown, true)
  assert.equal(b2.keptArgs.length, 1, 'manual refresh during cooldown does not hit upstream')

  // After cooldown elapses, manual refresh passes kept:false upstream.
  const later = fixedNow + 61_000
  const c3Now = { t: later }
  const c3 = createSnapshotController({
    backend: b2,
    now: () => c3Now.t,
    options: { refreshCooldownMs: 60_000 },
    dataDir: dir,
  })
  // Fresh controller c3 has no last-good throttle either; after its first passive read, manual refresh uses kept:false.
  await c3.getSnapshot()
  c3Now.t += 61_000
  const manual = await c3.refreshSnapshot({ kept: false })
  assert.equal(manual.cooledDown, false)
  assert.equal(b2.keptArgs.at(-1), false, 'manual refresh passes kept=false intent')

  // Restart again with failing upstream -> warm last-good serves stale fallback immediately after trying upstream.
  const bFail = { calls: 0, async quotas() { this.calls++; throw Object.assign(new Error('down'), { status: 503 }) }, async accounts() { return [] } }
  const c4 = createSnapshotController({
    backend: bFail,
    now: () => later + 200_000,
    options: { refreshCooldownMs: 60_000 },
    dataDir: dir,
  })
  const fallback = await c4.getSnapshot()
  assert.equal(bFail.calls, 1, 'fallback attempt happened immediately without cold-start cooldown lock')
  assert.equal(fallback.snapshot.source.stale, true)
})

test('P1 #4: magpie-client encodes kept=true as ?kept=1 and omits kept for kept=false', async () => {
  const urls = []
  const fetchImpl = async (url) => {
    urls.push(String(url))
    return new Response(JSON.stringify({ data: [] }), { status: 200, headers: { 'content-type': 'application/json' } })
  }
  const client = createMagpieClient({ baseUrl: 'http://127.0.0.1:3425', fetchImpl })
  await client.quotas({ kept: true })
  await client.quotas({ kept: false })
  assert.equal(new URL(urls[0]).searchParams.get('kept'), '1')
  assert.equal(new URL(urls[1]).pathname, '/v1/magpie/quotas')
  assert.equal(new URL(urls[1]).searchParams.has('kept'), false, 'kept=false omits query param so string "false" is never misread')
})

// ---------- P1 #5: flat dataDir and one-time safe legacy migration ----------

test('P1 #5: writes pairing/last-good flat in dataDir and copies legacy input.directory/magpie-xdpool files once without deleting them', async (t) => {
  const root = mkdtempSync(join(tmpdir(), 'xdp-mig-in-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  const inputDir = join(root, 'legacy-plugin-work')
  const legacyDataDir = join(inputDir, 'magpie-xdpool')
  const newDataDir = join(root, 'flat-data')

  // Seed legacy pairing + last-good using a real store at the legacy directory.
  const seed = makeBackend()
  const s1 = await startServer(t, { dataDir: legacyDataDir, backend: seed.backend })
  const p1 = await pair(s1.url)
  const snap1 = await api(s1.url, '/xdpool/v1/snapshot', { token: p1.token })
  assert.equal(snap1.status, 200)
  await s1.close()
  assert.equal(existsSync(join(legacyDataDir, 'pairing.json')), true)
  assert.equal(existsSync(join(legacyDataDir, 'last-good.json')), true)

  // New server uses flat newDataDir and legacy inputDirectory.
  const b2 = makeBackend()
  const s2 = await startServer(t, { dataDir: newDataDir, inputDirectory: inputDir, backend: b2.backend })
  assert.equal(existsSync(join(newDataDir, 'pairing.json')), true, 'pairing.json written flat (or migrated) into dataDir')
  assert.equal(existsSync(join(newDataDir, 'last-good.json')), true, 'last-good.json copied alongside pairing.json')
  assert.equal(existsSync(join(newDataDir, 'magpie-xdpool')), false, 'no extra nested magpie-xdpool directory created')

  const snap2 = await api(s2.url, '/xdpool/v1/snapshot', { token: p1.token })
  assert.equal(snap2.status, 200, 'legacy token still authenticates after migration')
  assert.equal(existsSync(join(legacyDataDir, 'pairing.json')), true, 'legacy pairing.json preserved')
  assert.equal(existsSync(join(legacyDataDir, 'last-good.json')), true, 'legacy last-good.json preserved')

  // Pair a second client on new dir so its pairing.json diverges from legacy copy.
  const p2 = await pair(s2.url)
  assert.notEqual(p2.clientId, p1.clientId)
  await s2.close()

  // Restart: existing new pairing.json must NOT be overwritten by legacy source.
  const b3 = makeBackend()
  const s3 = await startServer(t, { dataDir: newDataDir, inputDirectory: inputDir, backend: b3.backend })
  const stillWorks = await api(s3.url, '/xdpool/v1/snapshot', { token: p2.token })
  assert.equal(stillWorks.status, 200, 'second restart does not overwrite diverged new pairing.json')
})

test('P1 #5: migrates from immediate prior double-nested <dataDir>/magpie-xdpool when flat pairing.json is absent', async (t) => {
  const root = mkdtempSync(join(tmpdir(), 'xdp-mig-dbl-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  const newDataDir = join(root, 'srv-data')
  const nestedLegacy = join(newDataDir, 'magpie-xdpool')

  const seed = makeBackend()
  const s1 = await startServer(t, { dataDir: nestedLegacy, backend: seed.backend })
  const p1 = await pair(s1.url)
  await s1.close()

  const b2 = makeBackend()
  const s2 = await startServer(t, { dataDir: newDataDir, backend: b2.backend })
  assert.equal(existsSync(join(newDataDir, 'pairing.json')), true)
  assert.equal(existsSync(join(nestedLegacy, 'pairing.json')), true)
  const snap = await api(s2.url, '/xdpool/v1/snapshot', { token: p1.token })
  assert.equal(snap.status, 200)
})

// ---------- P1 #6: CORS on 401/304, read-only CSRF on /page/state, Bearer on /import/accounts ----------

test('P1 #6: 401 and 304 responses include explicit CORS headers for allowlisted Origin', async (t) => {
  const root = mkdtempSync(join(tmpdir(), 'xdp-cors-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  const allowed = 'http://127.0.0.1:59999'
  const b = makeBackend()
  const s = await startServer(t, { dataDir: root, backend: b.backend }, { allowedOrigins: [allowed] })
  const { token } = await pair(s.url)

  const unauth = await api(s.url, '/xdpool/v1/snapshot', { origin: allowed })
  assert.equal(unauth.status, 401)
  assert.equal(unauth.headers.get('access-control-allow-origin'), allowed)
  assert.match(String(unauth.headers.get('vary') ?? ''), /Origin/iu)

  const first = await api(s.url, '/xdpool/v1/snapshot', { token, origin: allowed })
  assert.equal(first.status, 200)
  const notMod = await api(s.url, '/xdpool/v1/snapshot', { token, origin: allowed, headers: { 'if-none-match': first.etag } })
  assert.equal(notMod.status, 304)
  assert.equal(notMod.headers.get('access-control-allow-origin'), allowed)
  assert.match(String(notMod.headers.get('vary') ?? ''), /Origin/iu)
})

test('P1 #6: GET /page/state reuses session CSRF token without rotation; token works once for POST then rotates', async (t) => {
  const root = mkdtempSync(join(tmpdir(), 'xdp-csrf-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  const b = makeBackend()
  const s = await startServer(t, { dataDir: root, backend: b.backend })

  const csrfRes = await api(s.url, '/xdpool/v1/csrf')
  const cookie = csrfRes.headers.getSetCookie()[0].split(';')[0]
  const initialToken = csrfRes.body.csrfToken

  const st1 = await api(s.url, '/xdpool/v1/page/state', { headers: { cookie } })
  const st2 = await api(s.url, '/xdpool/v1/page/state', { headers: { cookie } })
  assert.equal(st1.status, 200)
  assert.equal(st2.status, 200)
  assert.equal(st1.body.csrfToken, initialToken)
  assert.equal(st2.body.csrfToken, initialToken, 'GET /page/state must not rotate CSRF token')

  // Token obtained from read-only GET works for a real POST, and POST rotates it afterwards.
  const reqRes = await api(s.url, '/xdpool/v1/pair/request', {
    method: 'POST',
    body: { clientName: 'CSRF-test', protocol: PROTOCOL_VERSION },
  })
  const { requestId, code } = reqRes.body
  const app1 = await api(s.url, '/xdpool/v1/pair/approve', {
    method: 'POST',
    body: { requestId, code },
    headers: { cookie, 'x-csrf-token': st1.body.csrfToken },
  })
  assert.equal(app1.status, 200, 'CSRF token from read-only /page/state authorizes POST')
  const app2 = await api(s.url, '/xdpool/v1/pair/approve', {
    method: 'POST',
    body: { requestId, code },
    headers: { cookie, 'x-csrf-token': initialToken },
  })
  assert.equal(app2.status, 403, 'used token is invalidated after successful POST')
})

test('P1 #6: POST /import/accounts requires paired Bearer even with valid importToken; rejection does not burn importToken', async (t) => {
  const root = mkdtempSync(join(tmpdir(), 'xdp-impbearer-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  const importedItems = []
  const b = makeBackend()
  const s = await startServer(t, {
    dataDir: root,
    backend: b.backend,
    importOne: async (item) => { importedItems.push(item); return { outcome: 'imported', magpieAccountId: `mag-${item.sourceAccountId}` } },
  }, { liveImportEnabled: true })
  const { token } = await pair(s.url)

  const sess = await api(s.url, '/xdpool/v1/import/session', { method: 'POST', token, body: {} })
  assert.equal(sess.status, 200)
  const importToken = sess.body.importToken
  const accounts = [{ sourceAccountId: 'src-bearer-1', provider: 'alpha', credential: 'synthetic-cred-value-1' }]

  // Valid importToken but NO Bearer -> 401 with CORS headers (when Origin allowlisted) and zero import calls.
  const noBearer = await api(s.url, '/xdpool/v1/import/accounts', { method: 'POST', body: { importToken, accounts } })
  assert.equal(noBearer.status, 401)
  assert.equal(noBearer.body.code, 'AUTH_INVALID')
  assert.equal(importedItems.length, 0, 'import must not run without Bearer even if importToken is valid')

  // Wrong Bearer -> 401 as well.
  const badBearer = await api(s.url, '/xdpool/v1/import/accounts', { method: 'POST', token: 'invalid-bearer-token-value-0123456789abcdef', body: { importToken, accounts } })
  assert.equal(badBearer.status, 401)
  assert.equal(importedItems.length, 0)

  // Bearer was rejected before consumeImportAccounts -> importToken is still valid for the paired client.
  const withBearer = await api(s.url, '/xdpool/v1/import/accounts', { method: 'POST', token, body: { importToken, accounts } })
  assert.equal(withBearer.status, 200)
  assert.equal(withBearer.body.consumed, true)
  assert.equal(importedItems.length, 1)
})

// ---------- P1 #6: magpie-cli surface + redact.ts ----------

test('P1 #6: magpie-cli exports only resolveMagpieBin (dangerous CLI wrappers removed)', () => {
  assert.equal(typeof magpieCli.resolveMagpieBin, 'function')
  for (const key of ['listGatewayKeys', 'toggleProvider', 'setGroupRouting', 'createMagpieCli', 'testProvider', 'runAccountsRefresh']) {
    assert.equal(magpieCli[key], undefined, `${key} must not be exported`)
  }
})

test('P1 #6: redact.ts masks identity after scrubText ("Alice <a@b.com>") and masks id at ANY length', () => {
  const redacted = redactSnapshot({
    groups: [{
      id: '1234567',
      providerId: 'alpha',
      label: 'Alice <a@b.com>',
      user: 'Alice a@b.com',
      accounts: [
        { id: '12345678', label: 'Alice <a@b.com>' },
        { id: 'mid-len-98765', label: 'short' },
      ],
    }],
    snapshotId: 'public-fingerprint-kept',
  })
  const text = JSON.stringify(redacted)
  assert.equal(text.includes('Alice'), false, `raw name must not leak: ${text}`)
  assert.equal(text.includes('a@b.com'), false, `email must not leak: ${text}`)
  assert.equal(redacted.groups[0].label.includes('***'), true, 'identity label is masked')
  assert.equal(redacted.groups[0].user.includes('***'), true, 'identity user is masked')
  assert.equal(redacted.groups[0].id, '12***67', '7-char id masked')
  assert.equal(redacted.groups[0].accounts[0].id, '12***78', '8-char id masked')
  assert.notEqual(redacted.groups[0].accounts[1].id, 'mid-len-98765', '11-char id masked')
  assert.equal(redacted.groups[0].accounts[1].id.includes('***'), true)
  assert.equal(redacted.snapshotId, 'public-fingerprint-kept', 'snapshotId fingerprint remains untouched')
})
