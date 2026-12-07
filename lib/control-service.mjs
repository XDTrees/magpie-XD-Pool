/**
 * XDPool Bridge control plane. Runs inside Magpie's plugin host as the
 * `server` of a page service. It reads only Magpie's official Gateway API
 * and keeps its own pairing state under <magpie data>/magpie-xdpool/.
 */
import http from 'node:http'
import { readFileSync, mkdirSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { createPairingStore } from './pairing.mjs'
import { createMagpieClient } from './magpie-client.mjs'
import { createMagpieCli } from './magpie-cli.mjs'
import {
  PROTOCOL_VERSION, SERVICE_NAME, SERVICE_VERSION, DEFAULT_CONTROL_PORT,
  normalizeGatewayBase, normalizeCatalog, normalizeAccounts, normalizeQuotas, normalizeUsage,
  protocolError, stableError,
} from './protocol.mjs'

const PAGE_HTML = fileURLToPath(new URL('../page/index.html', import.meta.url))
const PAGE_BOOT_JS = fileURLToPath(new URL('../page/boot.js', import.meta.url))
const PAGE_ICON_SVG = fileURLToPath(new URL('../page/icon.svg', import.meta.url))
const MAX_BODY = 64 * 1024
const CACHE_MS = 10_000

function json(res, status, body, cors = false) {
  const text = JSON.stringify(body)
  res.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'content-length': Buffer.byteLength(text),
    'cache-control': 'no-store',
    ...(cors ? {
      'access-control-allow-origin': '*',
      'access-control-allow-headers': 'content-type',
      'access-control-allow-methods': 'GET, POST, DELETE, OPTIONS',
    } : {}),
  })
  res.end(text)
}

function bearerOf(req) {
  const header = req.headers.authorization
  if (typeof header !== 'string') return ''
  const match = /^Bearer\s+(.+)$/iu.exec(header.trim())
  return match?.[1]?.trim() ?? ''
}

function readBody(req) {
  return new Promise((resolve, reject) => {
    let size = 0
    const chunks = []
    req.on('data', (chunk) => {
      size += chunk.length
      if (size > MAX_BODY) {
        reject(Object.assign(new Error('body too large'), { code: 'too_large' }))
        req.destroy()
        return
      }
      chunks.push(chunk)
    })
    req.on('end', () => {
      if (chunks.length === 0) return resolve({})
      try {
        const parsed = JSON.parse(Buffer.concat(chunks).toString('utf8'))
        resolve(parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : {})
      } catch {
        reject(Object.assign(new Error('invalid JSON'), { code: 'bad_json' }))
      }
    })
    req.on('error', reject)
  })
}

function isCorsPath(path) {
  return path.startsWith('/xdpool/page/') || path.startsWith('/xdpool/pair/')
}

export function createControlService({ dataDir, options = {}, env = process.env, fetchImpl = fetch, cliRunner, now = () => Date.now() } = {}) {
  const pluginDataDir = dataDir && dataDir.trim() !== '' ? join(dataDir, 'magpie-xdpool') : join(env.MAGPIE_CONFIG_DIR ?? '', 'magpie-xdpool')
  mkdirSync(pluginDataDir, { recursive: true })
  const pairing = createPairingStore({ filePath: join(pluginDataDir, 'pairing.json'), now })
  const gatewayBase = normalizeGatewayBase(options.gateway ?? env.MAGPIE_GATEWAY ?? env.MAGPIE_ADDR)
  const magpie = createMagpieClient({ baseUrl: gatewayBase, fetchImpl, timeoutMs: 8000 })
  const cli = createMagpieCli({ magpieBin: options.magpieBin, env, runner: cliRunner })
  const cache = new Map()

  async function cached(key, ttl, fn) {
    const hit = cache.get(key)
    if (hit !== undefined && now() - hit.at < ttl) return hit.value
    const value = await fn()
    cache.set(key, { at: now(), value })
    return value
  }

  function clearCache() {
    cache.clear()
  }

  async function getCatalog() {
    return await cached('catalog', CACHE_MS, async () => normalizeCatalog({ data: await magpie.models() }, now()))
  }

  async function getAccounts() {
    return await cached('accounts', CACHE_MS, async () => normalizeAccounts({ data: await magpie.accounts() }))
  }

  async function getQuotas(kept = false) {
    if (!kept) {
      const value = normalizeQuotas({ data: await magpie.quotas({ kept: false }) })
      cache.set('quotas:kept', { at: now(), value })
      return value
    }
    return await cached('quotas:kept', CACHE_MS, async () => normalizeQuotas({ data: await magpie.quotas({ kept: true }) }))
  }

  async function getUsage(period) {
    return await cached(`usage:${period}`, CACHE_MS, async () => normalizeUsage(await magpie.usage(period), period))
  }

  async function health(paired = false) {
    const gateway = await magpie.health()
    return {
      ok: true,
      service: { name: SERVICE_NAME, version: SERVICE_VERSION, protocol: PROTOCOL_VERSION },
      gateway: { baseUrl: gatewayBase, version: gateway.version, online: gateway.online, latencyMs: gateway.latencyMs },
      paired,
    }
  }

  async function handle(req, res) {
    const url = new URL(req.url ?? '/', 'http://127.0.0.1')
    const path = url.pathname
    const cors = isCorsPath(path)
    if (req.method === 'OPTIONS') {
      res.writeHead(204, cors ? {
        'access-control-allow-origin': '*',
        'access-control-allow-headers': 'content-type, authorization',
        'access-control-allow-methods': 'GET, POST, DELETE, OPTIONS',
        'access-control-max-age': '600',
      } : {})
      res.end()
      return
    }

    if (req.method === 'GET' && path === '/') {
      const html = readFileSync(PAGE_HTML)
      res.writeHead(200, { 'content-type': 'text/html; charset=utf-8', 'content-length': String(html.length), 'cache-control': 'no-store' })
      res.end(html)
      return
    }
    if (req.method === 'GET' && path === '/boot.js') {
      const js = readFileSync(PAGE_BOOT_JS)
      res.writeHead(200, { 'content-type': 'application/javascript; charset=utf-8', 'content-length': String(js.length), 'cache-control': 'no-store' })
      res.end(js)
      return
    }
    if (req.method === 'GET' && path === '/icon.svg') {
      const svg = readFileSync(PAGE_ICON_SVG)
      res.writeHead(200, { 'content-type': 'image/svg+xml', 'content-length': String(svg.length), 'cache-control': 'no-store' })
      res.end(svg)
      return
    }
    if (req.method === 'GET' && path === '/xdpool/health') {
      const token = bearerOf(req)
      const paired = token !== '' ? pairing.authenticate(token) !== null : false
      return json(res, 200, await health(paired), cors)
    }
    if (req.method === 'GET' && path === '/xdpool/capabilities') {
      return json(res, 200, {
        ok: true,
        data: {
          protocol: PROTOCOL_VERSION,
          catalog: true,
          accounts: true,
          quotas: true,
          usage: true,
          providers: true,
          groups: true,
          plugins: true,
          gatewayKeys: true,
          chat: true,
          pairing: true,
          quickActions: [
            'refresh',
            'provider.toggle',
            'provider.test',
            'provider.model.test',
            'provider.models',
            'group.routing',
            'accounts.checkin',
            'accounts.refresh',
          ],
          routeDryRun: false,
        },
      }, cors)
    }
    if (req.method === 'POST' && path === '/xdpool/pair/request') {
      const body = await readBody(req)
      const result = pairing.createRequest({
        clientName: body.clientName,
        clientVersion: body.clientVersion,
        protocol: body.protocol,
      })
      if (!result.ok) return json(res, result.code === 'protocol_mismatch' ? 409 : 400, protocolError(result.code, result.message ?? '无法创建配对请求'), cors)
      return json(res, 200, {
        ok: true,
        requestId: result.requestId,
        code: result.code,
        expiresAt: result.expiresAt,
        service: { name: SERVICE_NAME, version: SERVICE_VERSION, protocol: PROTOCOL_VERSION },
        gateway: { baseUrl: gatewayBase },
      }, cors)
    }
    if (req.method === 'POST' && (path === '/xdpool/pair/approve' || path === '/xdpool/page/approve')) {
      const body = await readBody(req)
      const result = pairing.approve(String(body.requestId ?? ''), String(body.code ?? ''))
      if (!result.ok) {
        const status = result.code === 'not_found' ? 404 : result.code === 'bad_code' ? 400 : 410
        return json(res, status, protocolError(result.code === 'bad_code' ? 'bad_request' : result.code, result.message ?? '配对批准失败'), cors)
      }
      return json(res, 200, { ok: true, status: result.status }, cors)
    }
    if (req.method === 'POST' && path === '/xdpool/pair/deny') {
      const body = await readBody(req)
      const result = pairing.deny(String(body.requestId ?? ''))
      if (!result.ok) return json(res, 404, protocolError('not_found', '配对请求不存在'), cors)
      return json(res, 200, { ok: true, status: result.status }, cors)
    }
    if (req.method === 'GET' && path === '/xdpool/pair/status') {
      const result = pairing.status(url.searchParams.get('requestId') ?? '')
      if (!result.ok) {
        const status = result.code === 'pairing_expired' ? 410 : result.code === 'pairing_denied' ? 403 : 404
        return json(res, status, protocolError(result.code, result.message ?? '配对状态不可用'), cors)
      }
      return json(res, 200, { ok: true, ...result }, cors)
    }
    if (req.method === 'GET' && path === '/xdpool/page/state') {
      const gateway = await magpie.health()
      return json(res, 200, {
        ok: true,
        service: { name: SERVICE_NAME, version: SERVICE_VERSION, protocol: PROTOCOL_VERSION },
        gateway: { baseUrl: gatewayBase, version: gateway.version, online: gateway.online, latencyMs: gateway.latencyMs },
        pending: pairing.listPending(),
        clients: pairing.listClients(),
      }, true)
    }
    if (req.method === 'GET' && path === '/xdpool/page/resources') {
      const [keysRes, pluginsRes] = await Promise.all([
        cached('cli:gateway-keys', 20_000, () => cli.listGatewayKeys()),
        cached('cli:plugins', 20_000, () => cli.listPlugins()),
      ])
      return json(res, 200, {
        ok: true,
        gatewayKeys: keysRes.ok ? keysRes.data : [],
        plugins: pluginsRes.ok ? pluginsRes.data : [],
        ...(keysRes.ok ? {} : { keysError: keysRes.message }),
        ...(pluginsRes.ok ? {} : { pluginsError: pluginsRes.message }),
      }, true)
    }

    const client = pairing.authenticate(bearerOf(req))
    if (client === null) {
      return json(res, 401, protocolError('pairing_required', '请先在 DSH 中完成 XDPool Bridge 配对'), cors)
    }

    if (req.method === 'GET' && path === '/xdpool/catalog') {
      return json(res, 200, { ok: true, data: await getCatalog() }, cors)
    }
    if (req.method === 'GET' && path === '/xdpool/accounts') {
      return json(res, 200, { ok: true, data: await getAccounts() }, cors)
    }
    if (req.method === 'GET' && path === '/xdpool/quotas') {
      const kept = url.searchParams.get('kept') === '1'
      return json(res, 200, { ok: true, data: await getQuotas(kept) }, cors)
    }
    if (req.method === 'GET' && path === '/xdpool/providers') {
      const resCli = await cached('cli:providers', CACHE_MS, () => cli.listProviders())
      if (!resCli.ok) {
        cache.delete('cli:providers')
        return json(res, resCli.code === 'cli_unavailable' ? 501 : 502, protocolError(resCli.code ?? 'magpie_error', resCli.message ?? '读取供应商列表失败'), cors)
      }
      return json(res, 200, { ok: true, data: resCli.data }, cors)
    }
    if (req.method === 'GET' && path === '/xdpool/provider/models') {
      const providerId = (url.searchParams.get('providerId') ?? '').trim()
      const resCli = await cached(`cli:provider-models:${providerId}`, 20_000, () => cli.getProviderModels(providerId))
      if (!resCli.ok) {
        cache.delete(`cli:provider-models:${providerId}`)
        const status = resCli.code === 'bad_request' ? 400 : resCli.code === 'cli_unavailable' ? 501 : 502
        return json(res, status, protocolError(resCli.code ?? 'magpie_error', resCli.message ?? '读取供应商模型失败'), cors)
      }
      return json(res, 200, { ok: true, data: resCli.data }, cors)
    }
    if (req.method === 'GET' && path === '/xdpool/groups') {
      const resCli = await cached('cli:groups', 30_000, () => cli.listGroups())
      if (!resCli.ok) {
        cache.delete('cli:groups')
        return json(res, resCli.code === 'cli_unavailable' ? 501 : 502, protocolError(resCli.code ?? 'magpie_error', resCli.message ?? '读取路由组失败'), cors)
      }
      return json(res, 200, { ok: true, data: resCli.data }, cors)
    }
    if (req.method === 'GET' && path === '/xdpool/plugins') {
      const resCli = await cached('cli:plugins', CACHE_MS, () => cli.listPlugins())
      if (!resCli.ok) {
        cache.delete('cli:plugins')
        return json(res, resCli.code === 'cli_unavailable' ? 501 : 502, protocolError(resCli.code ?? 'magpie_error', resCli.message ?? '读取插件列表失败'), cors)
      }
      return json(res, 200, { ok: true, data: resCli.data }, cors)
    }
    if (req.method === 'GET' && path === '/xdpool/gateway-keys') {
      const resCli = await cached('cli:gateway-keys', CACHE_MS, () => cli.listGatewayKeys())
      if (!resCli.ok) {
        cache.delete('cli:gateway-keys')
        return json(res, resCli.code === 'cli_unavailable' ? 501 : 502, protocolError(resCli.code ?? 'magpie_error', resCli.message ?? '读取网关 Key 失败'), cors)
      }
      return json(res, 200, { ok: true, data: resCli.data }, cors)
    }
    if (req.method === 'GET' && path === '/xdpool/usage') {
      const period = url.searchParams.get('period') ?? '30d'
      return json(res, 200, { ok: true, data: await getUsage(period) }, cors)
    }
    if (req.method === 'POST' && path === '/xdpool/refresh') {
      clearCache()
      return json(res, 200, { ok: true, data: { health: await health(true), catalog: await getCatalog() } }, cors)
    }
    if (req.method === 'GET' && path === '/xdpool/pair/clients') {
      return json(res, 200, { ok: true, data: pairing.listClients() }, cors)
    }
    if (req.method === 'DELETE' && path === '/xdpool/pair/client') {
      const body = await readBody(req).catch(() => ({}))
      const target = typeof body.clientId === 'string' && body.clientId !== '' ? body.clientId : client.id
      const removed = pairing.revoke(target)
      if (!removed) return json(res, 404, protocolError('not_found', '客户端不存在'), cors)
      return json(res, 200, { ok: true, data: { revoked: target } }, cors)
    }
    if (req.method === 'POST' && path === '/xdpool/action') {
      const body = await readBody(req)
      const actionId = typeof body.id === 'string' ? body.id.trim() : ''
      if (actionId === 'refresh') {
        clearCache()
        return json(res, 200, { ok: true, data: { id: 'refresh', health: await health(true), catalog: await getCatalog() } }, cors)
      }
      if (actionId === 'provider.toggle') {
        const result = await cli.toggleProvider(body.providerId, body.enabled === true)
        if (!result.ok) return json(res, result.code === 'bad_request' ? 400 : 502, protocolError(result.code ?? 'magpie_error', result.message ?? '切换供应商失败'), cors)
        clearCache()
        return json(res, 200, { ok: true, data: { id: actionId, providerId: body.providerId, enabled: body.enabled === true, output: result.output } }, cors)
      }
      if (actionId === 'provider.test') {
        const result = await cli.testProvider(body.providerId)
        if (!result.ok) return json(res, result.code === 'bad_request' ? 400 : 502, protocolError(result.code ?? 'magpie_error', result.message ?? '供应商测试失败'), cors)
        return json(res, 200, { ok: true, data: { id: actionId, ...result } }, cors)
      }
      if (actionId === 'provider.model.test') {
        if (body.confirmed !== true) {
          return json(res, 400, protocolError('bad_request', '模型级连通测试可能消耗额度，需要显式确认 (confirmed: true)'), cors)
        }
        const result = await cli.testProvider(body.providerId, body.modelId)
        if (!result.ok) {
          return json(res, result.code === 'bad_request' ? 400 : 502, protocolError(result.code ?? 'magpie_error', result.message ?? '模型连通测试失败', { providerId: body.providerId, modelId: body.modelId, latencyMs: result.latencyMs }), cors)
        }
        return json(res, 200, { ok: true, data: { id: actionId, ...result } }, cors)
      }
      if (actionId === 'provider.models') {
        const result = await cli.refreshProviderModels(body.providerId)
        if (!result.ok) return json(res, result.code === 'bad_request' ? 400 : 502, protocolError(result.code ?? 'magpie_error', result.message ?? '刷新模型列表失败'), cors)
        clearCache()
        return json(res, 200, { ok: true, data: { id: actionId, providerId: body.providerId, output: result.output } }, cors)
      }
      if (actionId === 'group.routing') {
        const result = await cli.setGroupRouting(body.groupId, body.routing)
        if (!result.ok) return json(res, result.code === 'bad_request' ? 400 : 502, protocolError(result.code ?? 'magpie_error', result.message ?? '修改路由策略失败'), cors)
        clearCache()
        return json(res, 200, { ok: true, data: { id: actionId, groupId: body.groupId, routing: body.routing, output: result.output } }, cors)
      }
      if (actionId === 'accounts.checkin') {
        const result = await cli.runCheckin()
        if (!result.ok) return json(res, 502, protocolError(result.code ?? 'magpie_error', result.message ?? '签到执行失败'), cors)
        clearCache()
        return json(res, 200, { ok: true, data: { id: actionId, output: result.output } }, cors)
      }
      if (actionId === 'accounts.refresh') {
        const result = await cli.runAccountsRefresh()
        if (!result.ok) return json(res, 502, protocolError(result.code ?? 'magpie_error', result.message ?? '刷新登录态失败'), cors)
        clearCache()
        return json(res, 200, { ok: true, data: { id: actionId, output: result.output } }, cors)
      }
      return json(res, 404, protocolError('not_found', '不支持的快捷操作'), cors)
    }
    return json(res, 404, protocolError('not_found', '接口不存在'), cors)
  }

  async function start({ port, host = '127.0.0.1' } = {}) {
    if (host !== '127.0.0.1' && host !== 'localhost' && host !== '::1') {
      throw new Error('XDPool Bridge 只允许监听本机回环地址')
    }
    const requested = Number(port ?? options.port ?? env.XD_POOL_BRIDGE_PORT ?? DEFAULT_CONTROL_PORT)
    const server = http.createServer((req, res) => {
      handle(req, res).catch((error) => {
        if (!res.headersSent) {
          const mapped = error?.code === 'too_large' ? protocolError('bad_request', '请求体过大')
            : error?.code === 'bad_json' ? protocolError('bad_request', '请求体不是合法 JSON')
            : stableError(error)
          json(res, mapped.error.code === 'magpie_offline' ? 502 : 500, mapped, isCorsPath(new URL(req.url ?? '/', 'http://127.0.0.1').pathname))
        } else {
          try { res.end() } catch {}
        }
      })
    })
    server.on('clientError', (_error, socket) => {
      try { socket.end('HTTP/1.1 400 Bad Request\r\n\r\n') } catch {}
    })
    await new Promise((resolve, reject) => {
      server.once('error', reject)
      server.listen(requested, host, () => {
        server.off('error', reject)
        resolve()
      })
    })
    const address = server.address()
    const actualPort = typeof address === 'object' && address !== null ? address.port : requested
    return {
      ok: true,
      port: actualPort,
      host,
      gatewayBase,
      close: () => new Promise((resolve) => {
        server.closeAllConnections?.()
        server.close(() => resolve())
      }),
    }
  }

  return { start, pairing, magpie, gatewayBase, pluginDataDir }
}

const instances = new Map()

export async function startControlService({ dataDir, options = {}, env = process.env, port, host = '127.0.0.1' } = {}) {
  const key = `${dataDir ?? ''}\u0000${port ?? options.port ?? env.XD_POOL_BRIDGE_PORT ?? DEFAULT_CONTROL_PORT}`
  const existing = instances.get(key)
  if (existing) return await existing
  const promise = (async () => {
    const service = createControlService({ dataDir, options, env })
    const started = await service.start({ port, host })
    instances.set(key, Promise.resolve(started))
    const close = started.close
    started.close = async () => {
      instances.delete(key)
      await close()
    }
    return started
  })()
  instances.set(key, promise)
  try {
    return await promise
  } catch (error) {
    instances.delete(key)
    throw error
  }
}
