/**
 * Pairing store for the XDPool Bridge. Owns only this plugin's own data
 * directory; it never reads or writes Magpie's providers.json/logins.json.
 */
import { createHash, randomBytes, timingSafeEqual } from 'node:crypto'
import { chmodSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { dirname } from 'node:path'
import { PAIRING_TTL_MS } from './protocol.mjs'

const CODE_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789'

function hash(value) {
  return createHash('sha256').update(value).digest('hex')
}

function codeHash(requestId, code) {
  return hash(`${requestId}\u0000${code.toUpperCase()}`)
}

function tokenHash(token) {
  return hash(`token\u0000${token}`)
}

function safeEqualHex(a, b) {
  if (typeof a !== 'string' || typeof b !== 'string' || a.length !== b.length) return false
  try {
    return timingSafeEqual(Buffer.from(a, 'hex'), Buffer.from(b, 'hex'))
  } catch {
    return false
  }
}

function makeCode() {
  const bytes = randomBytes(6)
  let out = ''
  for (const byte of bytes) out += CODE_ALPHABET[byte % CODE_ALPHABET.length]
  return out
}

function emptyState() {
  return { version: 1, requests: {}, clients: {} }
}

export function createPairingStore({ filePath, now = () => Date.now(), ttlMs = PAIRING_TTL_MS }) {
  let state = emptyState()
  let lastSaved = 0

  function load() {
    try {
      const parsed = JSON.parse(readFileSync(filePath, 'utf8'))
      if (parsed && typeof parsed === 'object' && parsed.version === 1) {
        state = {
          version: 1,
          requests: parsed.requests && typeof parsed.requests === 'object' ? parsed.requests : {},
          clients: parsed.clients && typeof parsed.clients === 'object' ? parsed.clients : {},
        }
      }
    } catch {
      state = emptyState()
    }
    cleanup()
  }

  function save(force = false) {
    const stamp = now()
    if (!force && stamp - lastSaved < 1000) return
    lastSaved = stamp
    mkdirSync(dirname(filePath), { recursive: true })
    const tmp = `${filePath}.${process.pid}.tmp`
    writeFileSync(tmp, `${JSON.stringify(state, null, 2)}\n`, 'utf8')
    try {
      chmodSync(tmp, 0o600)
    } catch {}
    renameSync(tmp, filePath)
  }

  function cleanup() {
    const stamp = now()
    let changed = false
    for (const [id, request] of Object.entries(state.requests)) {
      if (request.status === 'pending' && stamp > Number(request.expiresAtMs)) {
        request.status = 'expired'
        changed = true
      }
      // Keep expired requests for a short while so a polling client gets
      // "expired" instead of "not found"; then remove them.
      if (request.status !== 'pending' && stamp - Number(request.createdAtMs) > ttlMs * 4) {
        delete state.requests[id]
        changed = true
      }
    }
    if (changed) save(true)
  }

  function createRequest({ clientName, clientVersion, protocol }) {
    if (typeof protocol !== 'string' || !protocol.startsWith('1.')) {
      return { ok: false, code: 'protocol_mismatch', message: `协议不兼容：需要 1.x，收到 ${String(protocol)}` }
    }
    cleanup()
    const stamp = now()
    const requestId = randomBytes(16).toString('hex')
    const code = makeCode()
    const request = {
      id: requestId,
      clientName: String(clientName ?? '').slice(0, 120) || 'DSH',
      clientVersion: String(clientVersion ?? '').slice(0, 80),
      protocol: String(protocol),
      codeHash: codeHash(requestId, code),
      status: 'pending',
      createdAtMs: stamp,
      expiresAtMs: stamp + ttlMs,
      tokenDelivered: false,
      clientId: undefined,
    }
    state.requests[requestId] = request
    save(true)
    return {
      ok: true,
      requestId,
      code,
      expiresAt: new Date(request.expiresAtMs).toISOString(),
    }
  }

  function findRequest(requestId) {
    const request = state.requests[requestId]
    if (!request) return { ok: false, code: 'not_found' }
    if (request.status === 'pending' && now() > Number(request.expiresAtMs)) {
      request.status = 'expired'
      save(true)
    }
    if (request.status === 'expired') return { ok: false, code: 'pairing_expired' }
    if (request.status === 'denied') return { ok: false, code: 'pairing_denied' }
    return { ok: true, request }
  }

  function approve(requestId, code) {
    const found = findRequest(requestId)
    if (!found.ok) return found
    const request = found.request
    if (request.status === 'approved') return { ok: true, status: 'approved' }
    if (request.status !== 'pending') return { ok: false, code: 'pairing_expired' }
    if (!safeEqualHex(request.codeHash, codeHash(requestId, String(code ?? '')))) {
      return { ok: false, code: 'bad_code', message: '配对码不正确' }
    }
    request.status = 'approved'
    request.approvedAtMs = now()
    save(true)
    return { ok: true, status: 'approved' }
  }

  function deny(requestId) {
    const found = findRequest(requestId)
    if (!found.ok) return found
    if (found.request.status === 'pending') {
      found.request.status = 'denied'
      save(true)
    }
    return { ok: true, status: 'denied' }
  }

  function status(requestId) {
    const found = findRequest(requestId)
    if (!found.ok) return found
    const request = found.request
    if (request.status === 'pending') {
      return { ok: true, status: 'pending', expiresAt: new Date(request.expiresAtMs).toISOString() }
    }
    if (request.status === 'denied') return { ok: true, status: 'denied' }
    if (request.status === 'expired') return { ok: true, status: 'expired' }
    if (request.status !== 'approved') return { ok: true, status: 'pending' }
    if (request.tokenDelivered) {
      return { ok: true, status: 'approved', clientId: request.clientId }
    }
    const clientId = randomBytes(12).toString('hex')
    const token = randomBytes(32).toString('base64url')
    const stamp = now()
    state.clients[clientId] = {
      id: clientId,
      name: request.clientName,
      version: request.clientVersion,
      protocol: request.protocol,
      createdAtMs: stamp,
      lastSeenAtMs: stamp,
      tokenHash: tokenHash(token),
    }
    request.tokenDelivered = true
    request.clientId = clientId
    save(true)
    return {
      ok: true,
      status: 'approved',
      clientId,
      token,
      expiresAt: new Date(request.expiresAtMs).toISOString(),
    }
  }

  function authenticate(token) {
    if (typeof token !== 'string' || token.length < 16) return null
    const candidate = tokenHash(token)
    for (const [id, client] of Object.entries(state.clients)) {
      if (safeEqualHex(client.tokenHash, candidate)) {
        client.lastSeenAtMs = now()
        save()
        return { id, name: client.name, protocol: client.protocol, createdAtMs: client.createdAtMs }
      }
    }
    return null
  }

  function listClients() {
    return Object.values(state.clients)
      .map((client) => ({
        id: client.id,
        name: client.name,
        version: client.version,
        protocol: client.protocol,
        createdAt: new Date(client.createdAtMs).toISOString(),
        lastSeenAt: new Date(client.lastSeenAtMs).toISOString(),
      }))
      .sort((a, b) => a.createdAt.localeCompare(b.createdAt))
  }

  function listPending() {
    cleanup()
    const stamp = now()
    return Object.values(state.requests)
      .filter((request) => request.status === 'pending' && stamp <= Number(request.expiresAtMs))
      .map((request) => ({
        id: request.id,
        clientName: request.clientName,
        clientVersion: request.clientVersion,
        createdAt: new Date(request.createdAtMs).toISOString(),
        expiresAt: new Date(request.expiresAtMs).toISOString(),
      }))
  }

  function revoke(clientId) {
    if (!state.clients[clientId]) return false
    delete state.clients[clientId]
    save(true)
    return true
  }

  function revokeAll() {
    const count = Object.keys(state.clients).length
    state.clients = {}
    save(true)
    return count
  }

  load()
  return { createRequest, approve, deny, status, authenticate, listClients, listPending, revoke, revokeAll, _state: () => state }
}

export { codeHash as _codeHash, tokenHash as _tokenHash }
