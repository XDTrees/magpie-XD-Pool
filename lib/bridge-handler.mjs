/**
 * Pure HTTP handler factory — NO `node:http` import and no listener creation here.
 * `lib/control-service.mjs` is the only thin socket listener shell.
 *
 * Loopback security boundary:
 * - Host must be 127.0.0.1 / localhost / [::1]; Origin (if present) must equal same-origin
 *   or an explicitly configured allowlist entry.
 * - Every POST/DELETE requires `application/json` AND `X-XDPool-Bridge: 1`.
 * - Admin page mutations additionally require a one-time CSRF token bound to an HttpOnly
 *   SameSite=Strict session cookie. Cross-site browser scripts and DNS rebinding cannot pass.
 * - Loopback protection does NOT make unpaired requests trustworthy: reading snapshot,
 *   refreshing, checkin, importing and diagnostic all still require a paired Bearer token.
 */
import { createHash, randomBytes, timingSafeEqual } from 'node:crypto'
import { chmodSync, constants as fsConstants, copyFileSync, existsSync, mkdirSync, readFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { createPairingStore } from './pairing.mjs'
import { createMagpieClient } from './magpie-client.mjs'
import { normalizeGatewayBase, PROTOCOL_VERSION, SERVICE_NAME, SERVICE_VERSION, PAIRING_TTL_MS } from './protocol.mjs'
import { createSnapshotController, etagForSnapshot } from './snapshot-controller.mjs'
import { exportDiagnosticSnapshot, fromLegacyBridge } from './contract/index.ts'

export const LOOPBACK_WARNING = '仅限本机回环 127.0.0.1/::1 访问：拒绝非回环 Host、跨源 Origin、缺失自定义头的跨站写请求；网页来源无 CORS 通配授权。配对与快照接口仍强制 Bearer 鉴权。'
export const BRIDGE_SCHEMA_VERSION = 1

const PAGE_DIR = fileURLToPath(new URL('../page/', import.meta.url))
const LOOPBACK_HOSTS = new Set(['127.0.0.1', 'localhost', '[::1]'])
const JSON_BODY_LIMIT = 1024 * 1024

function sha256(value) {
  return createHash('sha256').update(String(value), 'utf8').digest('hex')
}

function randomToken(bytes = 24) {
  return randomBytes(bytes).toString('base64url')
}

function safeEqual(a, b) {
  if (typeof a !== 'string' || typeof b !== 'string' || a.length !== b.length) return false
  try {
    return timingSafeEqual(Buffer.from(a), Buffer.from(b))
  } catch {
    return false
  }
}

function isValidHostHeader(hostHeader) {
  if (typeof hostHeader !== 'string' || hostHeader.trim() === '') return false
  const raw = hostHeader.trim()
  if (/[\s/@\\]/u.test(raw)) return false
  try {
    const u = new URL(`http://${raw}`)
    return LOOPBACK_HOSTS.has(u.hostname.toLowerCase())
  } catch {
    return false
  }
}

function originCheck(req, options) {
  const origin = req.headers.origin
  const host = String(req.headers.host ?? '').trim()
  const allowedOrigins = Array.isArray(options.allowedOrigins) ? options.allowedOrigins : []
  if (origin === undefined || origin === '') return { ok: true, explicitCorsOrigin: null }
  if (typeof origin !== 'string' || origin === 'null') return { ok: false }
  try {
    const u = new URL(origin)
    if (u.protocol !== 'http:' && u.protocol !== 'https:') return { ok: false }
    const expectedOrigin = new URL(`http://${host}`).origin
    if (origin.toLowerCase() === expectedOrigin.toLowerCase() || allowedOrigins.includes(origin)) {
      return { ok: true, explicitCorsOrigin: allowedOrigins.includes(origin) ? origin : null }
    }
    return { ok: false }
  } catch {
    return { ok: false }
  }
}

function sendJson(res, status, body, extraHeaders = {}) {
  const payload = JSON.stringify(body)
  res.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'content-length': Buffer.byteLength(payload),
    'cache-control': 'no-store',
    'x-content-type-options': 'nosniff',
    'referrer-policy': 'no-referrer',
    ...extraHeaders,
  })
  res.end(payload)
}

function sendError(res, status, code, message, extra = {}, extraHeaders = {}) {
  const body = { ok: false, code, error: { code, message, ...extra }, ...extra }
  sendJson(res, status, body, extraHeaders)
}

async function readJsonBody(req) {
  const chunks = []
  let total = 0
  for await (const chunk of req) {
    const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk)
    total += buf.length
    if (total > JSON_BODY_LIMIT) {
      const err = new Error('body too large')
      err.httpStatus = 413
      throw err
    }
    chunks.push(buf)
  }
  const text = Buffer.concat(chunks).toString('utf8')
  if (text.trim() === '') return {}
  try {
    const value = JSON.parse(text)
    if (!value || typeof value !== 'object' || Array.isArray(value)) {
      const err = new Error('JSON body must be an object')
      err.httpStatus = 400
      throw err
    }
    return value
  } catch (error) {
    if (error.httpStatus) throw error
    const err = new Error('invalid JSON')
    err.httpStatus = 400
    throw err
  }
}

function createSlidingLimiter({ limit, windowMs, now }) {
  const buckets = new Map()
  return {
    take(key) {
      const t = now()
      const cutoff = t - windowMs
      const list = (buckets.get(key) ?? []).filter((stamp) => stamp > cutoff)
      if (list.length >= limit) {
        buckets.set(key, list)
        const retryAfterSec = Math.max(1, Math.ceil((list[0] + windowMs - t) / 1000))
        return { ok: false, retryAfterSec }
      }
      list.push(t)
      buckets.set(key, list)
      if (buckets.size > 2000) {
        for (const [k, arr] of buckets) if (arr.every((s) => s <= cutoff)) buckets.delete(k)
      }
      return { ok: true, retryAfterSec: 0 }
    },
  }
}

function parseCookies(header) {
  const out = {}
  if (typeof header !== 'string') return out
  for (const part of header.split(';')) {
    const eq = part.indexOf('=')
    if (eq <= 0) continue
    const key = part.slice(0, eq).trim()
    const val = part.slice(eq + 1).trim()
    out[key] = val
  }
  return out
}

function normalizeBackend(rawBackend, options, fetchImpl) {
  const baseUrl = normalizeGatewayBase(options.gateway || process.env.MAGPIE_GATEWAY_URL || 'http://127.0.0.1:3425')
  const client = rawBackend ?? createMagpieClient({ baseUrl, ...(fetchImpl ? { fetchImpl } : {}), timeoutMs: options.magpieTimeoutMs ?? 10_000 })
  return {
    raw: client,
    async quotas(opts) {
      // Pass refresh intent through: passive reads use kept=true; manual refresh uses kept=false.
      return await client.quotas({ kept: opts?.kept !== false })
    },
    async accounts() {
      if (typeof client.accounts !== 'function') return []
      return await client.accounts()
    },
    async usage(period) {
      if (typeof client.usage !== 'function') return null
      return await client.usage(period)
    },
  }
}

const FORBIDDEN_PATHS = new Set([
  '/gateway-keys', '/page/resources', '/plugins', '/groups', '/action',
  '/v1/gateway-keys', '/v1/page/resources', '/v1/plugins', '/v1/groups',
  '/xdpool/gateway-keys', '/xdpool/page/resources', '/xdpool/plugins', '/xdpool/groups', '/xdpool/action',
  '/xdpool/v1/groups', '/xdpool/v1/gateway-keys', '/xdpool/v1/plugins', '/xdpool/v1/action',
])

/**
 * One-time, non-destructive migration into the flat plugin-owned `targetDataDir`.
 * Only runs when `targetDataDir/pairing.json` does NOT exist yet; copies (never moves or deletes)
 * `pairing.json` and `last-good.json` from the first legacy candidate that has `pairing.json`.
 * Must run before `createPairingStore` and `createSnapshotController` read from disk.
 */
function migrateLegacyDataIfNeeded(targetDataDir, legacyDirs, logger) {
  const targetPairing = join(targetDataDir, 'pairing.json')
  try {
    if (existsSync(targetPairing)) return
  } catch {
    return
  }
  const targetResolved = resolve(targetDataDir)
  const seen = new Set()
  for (const candidate of legacyDirs) {
    if (typeof candidate !== 'string' || candidate.trim() === '') continue
    const normalized = resolve(candidate)
    if (normalized === targetResolved || seen.has(normalized)) continue
    seen.add(normalized)
    const legacyPairing = join(normalized, 'pairing.json')
    try {
      if (!existsSync(legacyPairing)) continue
      mkdirSync(targetDataDir, { recursive: true })
      if (!existsSync(targetPairing)) {
        copyFileSync(legacyPairing, targetPairing, fsConstants.COPYFILE_EXCL)
        try { chmodSync(targetPairing, 0o600) } catch { /* best effort on Windows */ }
      }
      const legacyLastGood = join(normalized, 'last-good.json')
      const targetLastGood = join(targetDataDir, 'last-good.json')
      if (existsSync(legacyLastGood) && !existsSync(targetLastGood)) {
        try {
          copyFileSync(legacyLastGood, targetLastGood, fsConstants.COPYFILE_EXCL)
          try { chmodSync(targetLastGood, 0o600) } catch { /* best effort */ }
        } catch { /* warm cache copy is non-fatal */ }
      }
      logger('info', 'bridge copied legacy pairing data to flat dataDir (legacy files preserved)', { migrated: true })
      return
    } catch (error) {
      logger('warn', 'bridge legacy data migration skipped', { code: typeof error?.code === 'string' ? error.code : 'UNKNOWN' })
    }
  }
}

export function createBridgeHandler(deps = {}) {
  const options = deps.options ?? {}
  const env = deps.env ?? process.env
  const now = typeof deps.now === 'function' ? deps.now : () => Date.now()
  const logger = typeof deps.logger === 'function' ? deps.logger : () => {}
  if (typeof deps.dataDir !== 'string' || deps.dataDir.trim() === '') {
    throw new Error('createBridgeHandler requires an explicit plugin-owned dataDir')
  }
  const dataDir = deps.dataDir
  const legacyDataDirs = [
    ...(Array.isArray(deps.legacyDataDirs) ? deps.legacyDataDirs : []),
    ...(typeof deps.legacyDataDir === 'string' ? [deps.legacyDataDir] : []),
    join(dataDir, 'magpie-xdpool'),
    ...(typeof deps.inputDirectory === 'string' && deps.inputDirectory.trim() !== '' ? [join(deps.inputDirectory, 'magpie-xdpool')] : []),
  ]
  migrateLegacyDataIfNeeded(dataDir, legacyDataDirs, logger)

  const pairing = deps.pairing ?? createPairingStore({
    filePath: join(dataDir, 'pairing.json'),
    now,
    ttlMs: options.pairingTtlMs ?? PAIRING_TTL_MS,
    ackWindowMs: options.ackWindowMs ?? 120_000,
  })

  const rawBackend = deps.backend ?? deps.magpie ?? deps.MagpieBackendPort
  let backend = rawBackend
    ? {
        raw: rawBackend,
        quotas: (opts) => rawBackend.quotas({ kept: opts?.kept !== false }),
        accounts: () => (typeof rawBackend.accounts === 'function' ? rawBackend.accounts() : Promise.resolve([])),
        usage: (period) => (typeof rawBackend.usage === 'function' ? rawBackend.usage(period) : Promise.resolve(null)),
      }
    : normalizeBackend(null, { ...options, gateway: options.gateway || env.MAGPIE_GATEWAY_URL }, deps.fetchImpl)

  const defaultImportOne = typeof deps.importOne === 'function'
    ? deps.importOne
    : options.liveImportEnabled === true && typeof rawBackend?.importOne === 'function'
      ? (item, ctx) => rawBackend.importOne(item, ctx)
      : undefined

  const controller = deps.snapshotController ?? createSnapshotController({
    backend,
    runCheckin: deps.runCheckin,
    importOne: defaultImportOne,
    now,
    logger,
    options,
    dataDir,
  })

  const pairRequestLimiter = createSlidingLimiter({
    limit: options.pairRequestLimit ?? 12,
    windowMs: options.pairRateWindowMs ?? 60_000,
    now,
  })
  const pairFailLimiter = createSlidingLimiter({
    limit: options.pairFailLimit ?? 15,
    windowMs: options.pairRateWindowMs ?? 60_000,
    now,
  })

  // In-memory CSRF sessions bound to HttpOnly SameSite=Strict cookie.
  const csrfSessions = new Map() // sha256(sid) -> { token, used:Set<string>, createdAtMs }

  function lookupSession(req) {
    const sid = parseCookies(req.headers.cookie).xdp_bridge_session
    if (!sid) return null
    const record = csrfSessions.get(sha256(sid))
    if (!record || now() - record.createdAtMs > 30 * 60_000) return null
    return record
  }

  function issueSession(req, rotate = false) {
    const existing = lookupSession(req)
    if (existing && !rotate) return { session: existing, cookie: null }
    const sid = randomToken(24)
    const session = { token: randomToken(24), used: new Set(), createdAtMs: now() }
    csrfSessions.set(sha256(sid), session)
    if (csrfSessions.size > 1000) {
      const cutoff = now() - 30 * 60_000
      for (const [k, s] of csrfSessions) if (s.createdAtMs < cutoff) csrfSessions.delete(k)
    }
    return { session, cookie: `xdp_bridge_session=${sid}; HttpOnly; SameSite=Strict; Path=/; Max-Age=1800` }
  }

  function rotateCsrf(session) {
    session.used.add(session.token)
    if (session.used.size > 64) session.used.clear()
    session.token = randomToken(24)
    return session.token
  }

  function verifyCsrf(req, body, session) {
    if (!session) return { ok: false, status: 403, code: 'CSRF_REQUIRED', message: '需要管理页会话 Cookie 与一次性 CSRF token' }
    const supplied = req.headers['x-csrf-token'] ?? body?.csrfToken
    if (typeof supplied !== 'string' || supplied === '' || session.used.has(supplied) || !safeEqual(supplied, session.token)) {
      return { ok: false, status: 403, code: 'CSRF_TOKEN_INVALID', message: 'CSRF token 缺失、错误或为已使用的一次性 token' }
    }
    return { ok: true, nextToken: rotateCsrf(session) }
  }

  function bearerClient(req) {
    const auth = req.headers.authorization
    if (typeof auth !== 'string' || !auth.startsWith('Bearer ')) return null
    return pairing.authenticate(auth.slice(7).trim())
  }

  function requireBearer(req, res, corsHeaders = {}) {
    const client = bearerClient(req)
    if (!client) {
      sendError(res, 401, 'AUTH_INVALID', '需要有效的已配对 Bearer token', { reason: 'pairing_required' }, corsHeaders)
      return null
    }
    return client
  }

  function clientIp(req) {
    return req.socket?.remoteAddress ?? 'local'
  }

  async function handlePairRequest(req, res, body, headers) {
    const limit = pairRequestLimiter.take(clientIp(req))
    if (!limit.ok) {
      sendError(res, 429, 'RATE_LIMITED', '配对请求过于频繁，请稍后重试', { retryAfterSec: limit.retryAfterSec }, { ...headers, 'retry-after': String(limit.retryAfterSec) })
      return true
    }
    const created = pairing.createRequest({
      clientName: body.clientName ?? 'DSH',
      clientVersion: body.clientVersion ?? '',
      protocol: body.protocol ?? PROTOCOL_VERSION,
    })
    if (!created.ok) {
      sendError(res, 400, 'UNKNOWN_ERROR', created.message, { legacyCode: created.code }, headers)
      return true
    }
    // Requester receives requestId + pollSecret + human code. Pending lists NEVER expose pollSecret.
    sendJson(res, 200, { ok: true, ...created }, headers)
    return true
  }

  async function handlePairStatus(req, url, res, body, headers) {
    const requestId = url.searchParams.get('requestId') ?? body.requestId ?? ''
    const pollSecret = url.searchParams.get('pollSecret') ?? body.pollSecret
    const result = pairing.status(requestId, pollSecret)
    if (!result.ok) {
      if (result.code === 'PAIRING_DENIED') {
        const limit = pairFailLimiter.take(`${clientIp(req)}:status:${requestId}`)
        if (!limit.ok) {
          sendError(res, 429, 'RATE_LIMITED', '轮询校验失败次数过多', { retryAfterSec: limit.retryAfterSec }, { ...headers, 'retry-after': String(limit.retryAfterSec) })
          return true
        }
        sendError(res, 403, 'PAIRING_DENIED', 'pollSecret 不匹配或握手已拒绝', {}, headers)
        return true
      }
      if (result.code === 'PAIRING_EXPIRED') {
        sendError(res, 410, 'PAIRING_EXPIRED', '配对请求或 token 投递窗口已过期，请重置握手后重新配对', {}, headers)
        return true
      }
      sendError(res, 404, 'NOT_FOUND', '配对请求不存在', {}, headers)
      return true
    }
    sendJson(res, 200, result, headers)
    return true
  }

  async function handlePairAck(req, res, body, headers) {
    const result = pairing.ack(body.requestId, body.pollSecret)
    if (!result.ok) {
      const status = result.code === 'not_found' ? 404 : result.code === 'PAIRING_EXPIRED' ? 410 : 403
      const code = status === 404 ? 'NOT_FOUND' : result.code
      sendError(res, status, code, status === 404 ? '配对请求不存在' : '无法确认 token 投递（ACK 失败）', {}, headers)
      return true
    }
    sendJson(res, 200, result, headers)
    return true
  }

  return async function bridgeHandler(req, res) {
    let pathname = '/'
    let url
    try {
      const rawUrl = String(req.url ?? '/')
      // Reject absolute-form request targets (proxy confusion / Host mismatch bypass).
      if (/^https?:\/\//iu.test(rawUrl)) {
        sendError(res, 400, 'FORBIDDEN', '仅接受 origin-form 请求路径')
        return
      }
      url = new URL(rawUrl, 'http://127.0.0.1')
      pathname = url.pathname
    } catch {
      sendError(res, 400, 'UNKNOWN_ERROR', '非法请求路径')
      return
    }

    const corsHeaders = {}
    if (!isValidHostHeader(req.headers.host)) {
      sendError(res, 403, 'FORBIDDEN', 'Host 校验拒绝：仅允许 127.0.0.1 / localhost / [::1]')
      return
    }
    const origin = originCheck(req, options)
    if (!origin.ok) {
      sendError(res, 403, 'FORBIDDEN', 'Origin 校验拒绝：必须与本机同源或属于显式白名单')
      return
    }
    if (origin.explicitCorsOrigin !== null) {
      corsHeaders['access-control-allow-origin'] = origin.explicitCorsOrigin
      corsHeaders.vary = 'Origin'
    }

    if (req.method === 'OPTIONS') {
      const preflightHeaders = origin.explicitCorsOrigin !== null
        ? { ...corsHeaders, 'access-control-allow-methods': 'GET, POST, DELETE', 'access-control-allow-headers': 'content-type, authorization, x-xdpool-bridge, x-csrf-token', 'access-control-max-age': '60' }
        : { 'cache-control': 'no-store', allow: 'GET, POST, DELETE' }
      res.writeHead(204, preflightHeaders)
      res.end()
      return
    }

    let body = {}
    if (req.method === 'POST' || req.method === 'DELETE') {
      const ct = String(req.headers['content-type'] ?? '').toLowerCase()
      if (!ct.startsWith('application/json')) {
        sendError(res, 415, 'UNSUPPORTED_MEDIA_TYPE', '所有 POST/DELETE 必须使用 Content-Type: application/json', {}, corsHeaders)
        return
      }
      if (req.headers['x-xdpool-bridge'] !== '1') {
        sendError(res, 403, 'FORBIDDEN', '缺少自定义头 X-XDPool-Bridge: 1', {}, corsHeaders)
        return
      }
      try {
        body = await readJsonBody(req)
      } catch (error) {
        sendError(res, error.httpStatus ?? 400, 'UNKNOWN_ERROR', error.httpStatus === 413 ? '请求体过大' : 'JSON 请求体非法', {}, corsHeaders)
        return
      }
    }

    // Explicitly reject removed control-plane routes (belt and braces; canonical router also 404s).
    if (FORBIDDEN_PATHS.has(pathname)) {
      sendError(res, 404, 'NOT_FOUND', '该路由已从 Bridge v0.3 移除', {}, corsHeaders)
      return
    }

    const relative = pathname.startsWith('/xdpool/v1/')
      ? pathname.slice('/xdpool/v1'.length)
      : pathname.startsWith('/xdpool/')
        ? pathname.slice('/xdpool'.length)
        : pathname

    try {
      // Static management page and script (loopback + Host/Origin validated).
      if ((pathname === '/' || pathname === '/index.html') && req.method === 'GET') {
        const { session, cookie } = issueSession(req)
        const html = readFileSync(join(PAGE_DIR, 'index.html'), 'utf8').replaceAll('__CSRF_TOKEN__', session.token)
        res.writeHead(200, {
          'content-type': 'text/html; charset=utf-8',
          'cache-control': 'no-store',
          'content-security-policy': "default-src 'self'; script-src 'self'; style-src 'unsafe-inline'; connect-src 'self' http://127.0.0.1:* http://localhost:*; img-src 'self' data:",
          'x-content-type-options': 'nosniff',
          'referrer-policy': 'no-referrer',
          ...(cookie ? { 'set-cookie': cookie } : {}),
        })
        res.end(html)
        return
      }
      if (pathname === '/boot.js' && req.method === 'GET') {
        const js = readFileSync(join(PAGE_DIR, 'boot.js'), 'utf8')
        res.writeHead(200, { 'content-type': 'text/javascript; charset=utf-8', 'cache-control': 'no-store', 'x-content-type-options': 'nosniff' })
        res.end(js)
        return
      }

      // Health (no upstream call, public metadata only).
      if (relative === '/health' && req.method === 'GET') {
        const bearer = bearerClient(req)
        sendJson(res, 200, {
          ok: true,
          service: { name: SERVICE_NAME, version: SERVICE_VERSION, protocol: PROTOCOL_VERSION },
          bridgeVersion: SERVICE_VERSION,
          schemaVersion: BRIDGE_SCHEMA_VERSION,
          protocolVersion: PROTOCOL_VERSION,
          paired: bearer !== null,
          mode: 'loopback',
          warning: LOOPBACK_WARNING,
        }, corsHeaders)
        return
      }

      if (relative === '/csrf' && req.method === 'GET') {
        const { session, cookie } = issueSession(req, true)
        const nextToken = rotateCsrf(session)
        sendJson(res, 200, { ok: true, csrfToken: nextToken }, cookie ? { ...corsHeaders, 'set-cookie': cookie } : corsHeaders)
        return
      }

      if (relative === '/page/state' && req.method === 'GET') {
        const { session, cookie } = issueSession(req)
        // Read-only state fetch reuses the current session CSRF token; never rotates on GET.
        const csrfToken = session.token
        sendJson(res, 200, {
          ok: true,
          csrfToken,
          service: { name: SERVICE_NAME, version: SERVICE_VERSION, protocol: PROTOCOL_VERSION },
          bridgeVersion: SERVICE_VERSION,
          mode: 'loopback',
          warning: LOOPBACK_WARNING,
          pending: pairing.listPending(),
          clients: pairing.listClients(),
        }, cookie ? { ...corsHeaders, 'set-cookie': cookie } : corsHeaders)
        return
      }

      if (relative === '/pair/request' && req.method === 'POST') {
        await handlePairRequest(req, res, body, corsHeaders)
        return
      }
      if (relative === '/pair/status' && (req.method === 'GET' || req.method === 'POST')) {
        await handlePairStatus(req, url, res, body, corsHeaders)
        return
      }
      if (relative === '/pair/ack' && req.method === 'POST') {
        await handlePairAck(req, res, body, corsHeaders)
        return
      }

      if ((relative === '/pair/approve' || relative === '/page/approve') && req.method === 'POST') {
        const session = lookupSession(req)
        const csrf = verifyCsrf(req, body, session)
        if (!csrf.ok) {
          sendError(res, csrf.status, csrf.code, csrf.message, {}, corsHeaders)
          return
        }
        const result = pairing.approve(body.requestId, body.code)
        if (!result.ok) {
          if (result.code === 'bad_code') {
            const limit = pairFailLimiter.take(`${clientIp(req)}:approve`)
            if (!limit.ok) {
              sendError(res, 429, 'RATE_LIMITED', '配对码错误次数过多', { retryAfterSec: limit.retryAfterSec, csrfToken: csrf.nextToken }, { ...corsHeaders, 'retry-after': String(limit.retryAfterSec) })
              return
            }
          }
          const status = result.code === 'PAIRING_EXPIRED' ? 410 : result.code === 'not_found' ? 404 : 403
          const code = status === 410 ? 'PAIRING_EXPIRED' : status === 404 ? 'NOT_FOUND' : 'PAIRING_DENIED'
          sendError(res, status, code, result.message ?? '无法批准该配对请求', { csrfToken: csrf.nextToken }, corsHeaders)
          return
        }
        sendJson(res, 200, { ok: true, status: result.status, csrfToken: csrf.nextToken }, corsHeaders)
        return
      }

      if ((relative === '/pair/deny' || relative === '/page/deny') && req.method === 'POST') {
        const session = lookupSession(req)
        const csrf = verifyCsrf(req, body, session)
        if (!csrf.ok) {
          sendError(res, csrf.status, csrf.code, csrf.message, {}, corsHeaders)
          return
        }
        const result = pairing.deny(body.requestId)
        if (!result.ok) {
          sendError(res, 410, 'PAIRING_EXPIRED', '配对请求已过期或已处理', { csrfToken: csrf.nextToken }, corsHeaders)
          return
        }
        sendJson(res, 200, { ok: true, status: result.status, csrfToken: csrf.nextToken }, corsHeaders)
        return
      }

      if (relative === '/pair/reset' && req.method === 'POST') {
        // Self reset with Bearer revokes only this client; full reset requires admin CSRF.
        const self = bearerClient(req)
        if (self !== null && (body.scope === 'self' || !lookupSession(req))) {
          pairing.revoke(self.id)
          sendJson(res, 200, { ok: true, scope: 'self', revoked: 1 }, corsHeaders)
          return
        }
        const session = lookupSession(req)
        const csrf = verifyCsrf(req, body, session)
        if (!csrf.ok) {
          sendError(res, csrf.status, csrf.code, csrf.message, {}, corsHeaders)
          return
        }
        const revoked = pairing.resetAll()
        sendJson(res, 200, { ok: true, scope: 'all', revoked, csrfToken: csrf.nextToken }, corsHeaders)
        return
      }

      if (relative === '/pair/revoke' && req.method === 'POST') {
        const session = lookupSession(req)
        const csrf = verifyCsrf(req, body, session)
        if (!csrf.ok) {
          sendError(res, csrf.status, csrf.code, csrf.message, {}, corsHeaders)
          return
        }
        const revoked = pairing.revoke(String(body.clientId ?? ''))
        sendJson(res, 200, { ok: true, revoked: revoked ? 1 : 0, csrfToken: csrf.nextToken }, corsHeaders)
        return
      }

      if (relative === '/pair/client' && req.method === 'DELETE') {
        const self = bearerClient(req)
        if (self !== null && (body.clientId === undefined || body.clientId === self.id)) {
          pairing.revoke(self.id)
          sendJson(res, 200, { ok: true, scope: 'self' }, corsHeaders)
          return
        }
        const session = lookupSession(req)
        const csrf = verifyCsrf(req, body, session)
        if (!csrf.ok) {
          sendError(res, csrf.status, csrf.code, csrf.message, {}, corsHeaders)
          return
        }
        const revoked = pairing.revoke(String(body.clientId ?? ''))
        sendJson(res, 200, { ok: true, revoked: revoked ? 1 : 0, csrfToken: csrf.nextToken }, corsHeaders)
        return
      }

      if (relative === '/snapshot' && req.method === 'GET') {
        if (!requireBearer(req, res, corsHeaders)) return
        const { snapshot } = await controller.getSnapshot()
        const etag = etagForSnapshot(snapshot)
        const inm = req.headers['if-none-match']
        const matches = typeof inm === 'string' && (inm.trim() === '*' || inm.split(',').map((x) => x.trim()).includes(etag))
        if (matches) {
          res.writeHead(304, { etag, 'cache-control': 'no-store', ...corsHeaders })
          res.end()
          return
        }
        sendJson(res, 200, {
          ...snapshot,
          ok: true,
          stale: snapshot.source.stale === true,
          staleReason: snapshot.source.staleReason ?? null,
          bridgeVersion: SERVICE_VERSION,
        }, { ...corsHeaders, etag })
        return
      }

      if (relative === '/snapshot/refresh' && req.method === 'POST') {
        if (!requireBearer(req, res, corsHeaders)) return
        let result
        try {
          result = await controller.refreshSnapshot({ kept: false })
        } catch (error) {
          const code = String(error?.bridgeCode ?? 'UNREACHABLE')
          const status = code === 'AUTH_INVALID' ? 401 : code === 'RATE_LIMITED' ? 429 : 502
          sendError(res, status, code, '当前无可用快照且上游读取失败', { stale: false, staleReason: code }, corsHeaders)
          return
        }
        const snapshot = result.snapshot
        sendJson(res, 200, {
          ...snapshot,
          ok: true,
          stale: snapshot.source.stale === true,
          staleReason: snapshot.source.staleReason ?? null,
          cooledDown: result.cooledDown === true,
          cooldownUntil: result.cooldownUntil ?? null,
          bridgeVersion: SERVICE_VERSION,
        }, { ...corsHeaders, etag: etagForSnapshot(snapshot) })
        return
      }

      if (relative === '/actions/checkin' && req.method === 'POST') {
        if (!requireBearer(req, res, corsHeaders)) return
        const result = await controller.checkin()
        sendJson(res, result.ok ? 200 : 502, result, corsHeaders)
        return
      }

      if (relative === '/import/session' && req.method === 'POST') {
        const client = requireBearer(req, res, corsHeaders)
        if (!client) return
        sendJson(res, 200, controller.openImportSession(client.id), corsHeaders)
        return
      }

      if (relative === '/import/accounts' && req.method === 'POST') {
        // Requires BOTH a paired Bearer token and a one-shot 90s importToken; loopback enforced globally.
        if (!requireBearer(req, res, corsHeaders)) return
        const result = await controller.consumeImportAccounts({ importToken: body.importToken, accounts: body.accounts ?? body.items })
        sendJson(res, result.httpStatus, result.body, corsHeaders)
        return
      }

      if (relative === '/diagnostic' && req.method === 'GET') {
        if (!requireBearer(req, res, corsHeaders)) return
        let snapshot
        try {
          snapshot = (await controller.getSnapshot()).snapshot
        } catch {
          snapshot = fromLegacyBridge({ quotas: [] }, { bridgeVersion: SERVICE_VERSION, sourceMode: 'cache' })
        }
        const exported = exportDiagnosticSnapshot(snapshot, {
          bridgeVersion: SERVICE_VERSION,
          schemaVersion: BRIDGE_SCHEMA_VERSION,
          mode: 'loopback',
          handshake: 'paired-bearer-verified',
          clientCount: pairing.listClients().length,
        })
        sendJson(res, 200, exported, corsHeaders)
        return
      }

      sendError(res, 404, 'NOT_FOUND', '路由不存在', {}, corsHeaders)
    } catch (error) {
      const mappedCode = error?.bridgeCode ?? (error?.code === 'SCHEMA_MISMATCH' ? 'SCHEMA_MISMATCH' : 'UNREACHABLE')
      const status = mappedCode === 'AUTH_INVALID' ? 401 : mappedCode === 'RATE_LIMITED' ? 429 : 502
      logger('error', 'bridge request failed', { code: mappedCode })
      if (!res.headersSent) sendError(res, status, mappedCode, 'Bridge 暂时无法提供该数据（已按契约保护旧快照）', {}, corsHeaders)
      else res.end()
    }
  }
}

export { createBridgeHandler as default }
