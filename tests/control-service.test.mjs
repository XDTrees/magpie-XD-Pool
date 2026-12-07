import { test } from 'node:test'
import assert from 'node:assert/strict'
import http from 'node:http'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createControlService } from '../lib/control-service.mjs'
import plugin from '../index.mjs'

function listen(handler) {
  return new Promise((resolve) => {
    const server = http.createServer(handler)
    server.listen(0, '127.0.0.1', () => resolve({ server, port: server.address().port }))
  })
}

function json(res, status, body) {
  const text = JSON.stringify(body)
  res.writeHead(status, { 'content-type': 'application/json', 'content-length': Buffer.byteLength(text) })
  res.end(text)
}

async function fakeMagpie() {
  const calls = []
  const { server, port } = await listen((req, res) => {
    const url = new URL(req.url, 'http://127.0.0.1')
    calls.push(`${url.pathname}${url.search}`)
    if (url.pathname === '/api/hello') return json(res, 200, { name: 'magpie', version: '0.1.5685' })
    if (url.pathname === '/v1/models') {
      return json(res, 200, { data: [
        { id: 'group/smart-split', display_name: 'Smart Split', owned_by: 'workbuddy', kind: 'chat', context_window: 1000000, max_output_tokens: 128000, modalities: { input: 'text image', output: 'text' }, reasoning: true, reasoning_levels: [], supported_reasoning_levels: [{ effort: 'low' }, { effort: 'high' }] },
        { id: 'workbuddy/glm-5.3', display_name: 'GLM-5.3', owned_by: 'workbuddy', context_window: 1000000 },
      ] })
    }
  if (url.pathname === '/v1/magpie/accounts') return json(res, 200, { data: [{ provider: 'workbuddy', id: 'a1', label: 'account-1', kind: 'account', on: true }] })
    if (url.pathname === '/v1/magpie/quotas') return json(res, 200, { data: [{ provider: 'workbuddy', name: 'WorkBuddy', kind: 'subscription', plan: 'Free', windows: [{ name: 'Total', used: 10, limit: 100, unit: 'credits', display: '10 / 100' }] }] })
    if (url.pathname === '/v1/magpie/usage') return json(res, 200, { period: '30d', calls: 3, errors: 0, input: 100, output: 20, cache_read: 5, cache_write: 1, cost: 0.1 })
    return json(res, 404, { error: { message: 'not found' } })
  })
  return { server, url: `http://127.0.0.1:${port}`, calls }
}

async function request(base, path, { method = 'GET', token, body } = {}) {
  const response = await fetch(`${base}${path}`, {
    method,
    headers: {
      ...(body !== undefined ? { 'content-type': 'application/json' } : {}),
      ...(token ? { authorization: `Bearer ${token}` } : {}),
    },
    body: body === undefined ? undefined : JSON.stringify(body),
  })
  const text = await response.text()
  let json
  try { json = text === '' ? undefined : JSON.parse(text) } catch { json = undefined }
  return { status: response.status, body: json, text }
}

test('pairs, authenticates and normalizes official Magpie data', async (t) => {
  const magpie = await fakeMagpie()
  const dataDir = mkdtempSync(join(tmpdir(), 'magpie-xdpool-'))
  const service = createControlService({ dataDir, options: { gateway: magpie.url } })
  const started = await service.start({ port: 0 })
  t.after(async () => { await started.close(); magpie.server.close() })
  const base = `http://127.0.0.1:${started.port}`

  const health = await request(base, '/xdpool/health')
  assert.equal(health.status, 200)
  assert.equal(health.body.gateway.online, true)
  assert.equal(health.body.service.protocol, '1.0')

  const challenge = await request(base, '/xdpool/pair/request', { method: 'POST', body: { clientName: 'DSH', clientVersion: '3.2.0', protocol: '1.0' } })
  assert.equal(challenge.status, 200)
  assert.match(challenge.body.code, /^[A-Z2-9]{6}$/)

  const wrong = await request(base, '/xdpool/pair/approve', { method: 'POST', body: { requestId: challenge.body.requestId, code: 'AAAAAA' } })
  assert.equal(wrong.status, 400)

  const approved = await request(base, '/xdpool/pair/approve', { method: 'POST', body: { requestId: challenge.body.requestId, code: challenge.body.code } })
  assert.equal(approved.status, 200)

  const status = await request(base, `/xdpool/pair/status?requestId=${challenge.body.requestId}`)
  assert.equal(status.body.status, 'approved')
  assert.ok(status.body.token)
  const token = status.body.token

  const second = await request(base, `/xdpool/pair/status?requestId=${challenge.body.requestId}`)
  assert.equal(second.body.token, undefined)

  const denied = await request(base, '/xdpool/catalog')
  assert.equal(denied.status, 401)

  const catalog = await request(base, '/xdpool/catalog', { token })
  assert.equal(catalog.status, 200)
  assert.equal(catalog.body.data.models.length, 2)
  assert.ok(magpie.calls.includes('/v1/models'))
  assert.ok(!magpie.calls.some((path) => path.includes('kind=all')), 'must not bypass Magpie visibility with kind=all')
  assert.equal(catalog.body.data.models[0].source, 'magpie')
  assert.deepEqual(catalog.body.data.models[0].inputModalities, ['text', 'image'])
  assert.deepEqual(catalog.body.data.models[0].reasoningLevels, ['low', 'high'])
  assert.equal(catalog.body.data.revision.length, 16)

  const accounts = await request(base, '/xdpool/accounts', { token })
  assert.equal(accounts.body.data[0].label, 'account-1')
  assert.equal(JSON.stringify(accounts.body).includes('token'), false)

  const quotas = await request(base, '/xdpool/quotas', { token })
  assert.equal(quotas.body.data[0].windows[0].used, 10)

  const usage = await request(base, '/xdpool/usage?period=30d', { token })
  assert.equal(usage.body.data.calls, 3)
  assert.equal(usage.body.data.cacheRead, 5)

  const page = await request(base, '/xdpool/page/state')
  assert.equal(JSON.stringify(page.body).includes('token'), false)
  assert.equal(JSON.stringify(page.body).includes('codeHash'), false)

  const revoked = await request(base, '/xdpool/pair/client', { method: 'DELETE', token })
  assert.equal(revoked.status, 200)
  const after = await request(base, '/xdpool/catalog', { token })
  assert.equal(after.status, 401)
})

test('reports an offline Magpie without inventing data', async (t) => {
  const dataDir = mkdtempSync(join(tmpdir(), 'magpie-xdpool-'))
  const service = createControlService({ dataDir, options: { gateway: 'http://127.0.0.1:1' } })
  const started = await service.start({ port: 0 })
  t.after(async () => { await started.close() })
  const base = `http://127.0.0.1:${started.port}`

  const health = await request(base, '/xdpool/health')
  assert.equal(health.status, 200)
  assert.equal(health.body.gateway.online, false)

  const challenge = await request(base, '/xdpool/pair/request', { method: 'POST', body: { clientName: 'DSH', clientVersion: 'x', protocol: '1.0' } })
  await request(base, '/xdpool/pair/approve', { method: 'POST', body: { requestId: challenge.body.requestId, code: challenge.body.code } })
  const status = await request(base, `/xdpool/pair/status?requestId=${challenge.body.requestId}`)
  const catalog = await request(base, '/xdpool/catalog', { token: status.body.token })
  assert.equal(catalog.status, 502)
  assert.equal(catalog.body.error.code, 'magpie_offline')
})

test('rejects non-1.x protocol', async (t) => {
  const dataDir = mkdtempSync(join(tmpdir(), 'magpie-xdpool-'))
  const service = createControlService({ dataDir, options: { gateway: 'http://127.0.0.1:1' } })
  const started = await service.start({ port: 0 })
  t.after(async () => { await started.close() })
  const result = await request(`http://127.0.0.1:${started.port}`, '/xdpool/pair/request', { method: 'POST', body: { clientName: 'DSH', protocol: '2.0' } })
  assert.equal(result.status, 409)
  assert.equal(result.body.error.code, 'protocol_mismatch')
})

test('plugin server starts from the Magpie host contract', async (t) => {
  const magpie = await fakeMagpie()
  const dataDir = mkdtempSync(join(tmpdir(), 'magpie-xdpool-plugin-'))
  const started = await plugin.server({ directory: dataDir }, { port: 0, gateway: magpie.url })
  t.after(async () => { await started.close?.(); magpie.server.close() })
  assert.equal(started.ok, true)
  assert.ok(started.port > 0)
  const health = await request(`http://127.0.0.1:${started.port}`, '/xdpool/health')
  assert.equal(health.body.gateway.online, true)
})

test('serves bridge page and static assets without 401', async (t) => {
  const dataDir = mkdtempSync(join(tmpdir(), 'magpie-xdpool-page-'))
  const service = createControlService({ dataDir, options: { gateway: 'http://127.0.0.1:1' } })
  const started = await service.start({ port: 0 })
  t.after(async () => { await started.close() })
  const base = `http://127.0.0.1:${started.port}`

  const html = await fetch(`${base}/`)
  assert.equal(html.status, 200)
  assert.match(html.headers.get('content-type') ?? '', /text\/html/u)

  const js = await fetch(`${base}/boot.js`)
  assert.equal(js.status, 200)
  assert.match(js.headers.get('content-type') ?? '', /javascript/u)

  const icon = await fetch(`${base}/icon.svg`)
  assert.equal(icon.status, 200)
  assert.match(icon.headers.get('content-type') ?? '', /image\/svg\+xml/u)
})

test('exposes CLI-backed providers, groups, plugins, gateway keys, and whitelisted actions', async (t) => {
  const gateway = await fakeMagpie()
  const dir = mkdtempSync(join(tmpdir(), 'magpie-xdpool-cli-'))
  const calls = []
  const cliRunner = async (args) => {
    calls.push(args)
    if (args[0] === 'provider' && args[1] === 'show' && args[2] === 'workbuddy') {
      return {
        ok: true,
        stdout: [
          '  WorkBuddy  workbuddy',
          '  models     2 exposed of 2',
          '             workbuddy/glm-5.4  GLM-5.4',
          '             workbuddy/deepseek-v4.1-flash  DeepSeek-V4.1-Flash',
        ].join('\n'),
        stderr: '',
      }
    }
    if (args[0] === 'providers') {
      return {
        ok: true,
        stdout: [
          '  WorkBuddy                         workbuddy            copilot.tencent.com          ● signed in as account-1                        19 of 19 models · fetched 43m ago',
          '  Loomy（讯飞）                     loomy                loomy                        ○ switched off                                 19 of 19 models · fetched 43m ago  magpie provider on loomy',
        ].join('\n'),
        stderr: '',
      }
    }
    if (args[0] === 'group' && args[1] === 'rule' && args[2] === 'smart-split') {
      return {
        ok: true,
        stdout: [
          '  难题给强模型  group/smart-split',
          '  rules     1 compacting → workbuddy/deepseek-v4.1-flash',
          '            2 intent "hard" → workbuddy/glm-5.4',
        ].join('\n'),
        stderr: '',
      }
    }
    if (args[0] === 'groups') {
      return {
        ok: true,
        stdout: '  难题给强模型  group/smart-split            pace · 3 rules  workbuddy/glm-5.4 · loomy/m1 (not served: Loomy is off)  ← DeepSeek Harness\n',
        stderr: '',
      }
    }
    if (args[0] === 'plugin' && args[1] === 'list') {
      return {
        ok: true,
        stdout: 'github:jichie/magpie-workbuddy-tasks (magpie-workbuddy-tasks 0.4.9)  on\n  page  WorkBuddy 任务\n',
        stderr: '',
      }
    }
    if (args[0] === 'gateway-key' && args[1] === 'list') {
      return {
        ok: true,
        stdout: 'ID                        NAME       STATE    GATEWAY KEY            LIMIT  MODELS  ACCOUNTS  ACCESS\n000000000000000000000000  test-key   enabled  sk-test-key-0000       -      all     all       full\n',
        stderr: '',
      }
    }
    return { ok: true, stdout: `ran:${args.join(' ')}`, stderr: '' }
  }
  const service = createControlService({
    dataDir: dir,
    options: { gateway: gateway.url },
    cliRunner,
  })
  const started = await service.start({ port: 0, host: '127.0.0.1' })
  t.after(async () => {
    await started.close()
    gateway.server.close()
  })

  const base = `http://127.0.0.1:${started.port}`
  const startPair = await (await fetch(`${base}/xdpool/pair/request`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ clientName: 'Test', clientVersion: '3.2.0', protocol: '1.0' }),
  })).json()
  await fetch(`${base}/xdpool/pair/approve`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ requestId: startPair.requestId, code: startPair.code }),
  })
  const { token } = await (await fetch(`${base}/xdpool/pair/status?requestId=${startPair.requestId}`)).json()
  const auth = { authorization: `Bearer ${token}` }

  const providers = await (await fetch(`${base}/xdpool/providers`, { headers: auth })).json()
  assert.equal(providers.ok, true)
  assert.equal(providers.data.length, 2)
  assert.equal(providers.data[0].id, 'workbuddy')
  assert.equal(providers.data[0].enabled, true)
  assert.equal(providers.data[1].id, 'loomy')
  assert.equal(providers.data[1].enabled, false)

  const groups = await (await fetch(`${base}/xdpool/groups`, { headers: auth })).json()
  assert.equal(groups.ok, true)
  assert.equal(groups.data[0].id, 'smart-split')
  assert.equal(groups.data[0].strategy, 'pace')
  assert.equal(groups.data[0].rulesCount, 3)
  assert.equal(groups.data[0].rules.length, 2)
  assert.match(groups.data[0].rules[0], /compacting/u)
  assert.equal(groups.data[0].members.length, 2)
  assert.equal(groups.data[0].members[1].served, false)

  const plugins = await (await fetch(`${base}/xdpool/plugins`, { headers: auth })).json()
  assert.equal(plugins.data.length, 1)
  assert.equal(plugins.data[0].enabled, true)

  const keys = await (await fetch(`${base}/xdpool/gateway-keys`, { headers: auth })).json()
  assert.equal(keys.data.length, 1)
  assert.equal(keys.data[0].name, 'test-key')

  const toggle = await (await fetch(`${base}/xdpool/action`, {
    method: 'POST',
    headers: { ...auth, 'content-type': 'application/json' },
    body: JSON.stringify({ id: 'provider.toggle', providerId: 'loomy', enabled: true }),
  })).json()
  assert.equal(toggle.ok, true)
  assert.equal(toggle.data.output, 'ran:provider on loomy')

  const badToggle = await fetch(`${base}/xdpool/action`, {
    method: 'POST',
    headers: { ...auth, 'content-type': 'application/json' },
    body: JSON.stringify({ id: 'provider.toggle', providerId: 'loomy;rm -rf /', enabled: true }),
  })
  assert.equal(badToggle.status, 400)

  const routing = await (await fetch(`${base}/xdpool/action`, {
    method: 'POST',
    headers: { ...auth, 'content-type': 'application/json' },
    body: JSON.stringify({ id: 'group.routing', groupId: 'smart-split', routing: 'order' }),
  })).json()
  assert.equal(routing.ok, true)
  assert.equal(routing.data.output, 'ran:group set smart-split routing=order')

  const checkin = await (await fetch(`${base}/xdpool/action`, {
    method: 'POST',
    headers: { ...auth, 'content-type': 'application/json' },
    body: JSON.stringify({ id: 'accounts.checkin' }),
  })).json()
  assert.equal(checkin.ok, true)
  assert.equal(checkin.data.output, 'ran:accounts checkin')

  // Provider model listing
  const pModels = await (await fetch(`${base}/xdpool/provider/models?providerId=workbuddy`, { headers: auth })).json()
  assert.equal(pModels.ok, true)
  assert.equal(pModels.data.models.length, 2)
  assert.equal(pModels.data.models[0].modelId, 'glm-5.4')

  // Exact model test requires explicit confirmed: true
  const unconfirmed = await fetch(`${base}/xdpool/action`, {
    method: 'POST',
    headers: { ...auth, 'content-type': 'application/json' },
    body: JSON.stringify({ id: 'provider.model.test', providerId: 'workbuddy', modelId: 'glm-5.4' }),
  })
  assert.equal(unconfirmed.status, 400)

  const confirmedTest = await (await fetch(`${base}/xdpool/action`, {
    method: 'POST',
    headers: { ...auth, 'content-type': 'application/json' },
    body: JSON.stringify({ id: 'provider.model.test', providerId: 'workbuddy', modelId: 'glm-5.4', confirmed: true }),
  })).json()
  assert.equal(confirmedTest.ok, true)
  assert.equal(confirmedTest.data.output, 'ran:provider test workbuddy glm-5.4')

  // Bridge page resources endpoint
  const pageRes = await (await fetch(`${base}/xdpool/page/resources`)).json()
  assert.equal(pageRes.ok, true)
  assert.equal(pageRes.gatewayKeys.length, 1)
  assert.equal(pageRes.plugins.length, 1)
})
