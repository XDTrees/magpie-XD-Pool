/**
 * Hardened pairing store.
 * - `requestId` identifies a request; high-entropy `pollSecret` is required to poll/ack.
 * - Only hashes of code, pollSecret and client Bearer tokens are persisted.
 * - Approved token plaintext stays only in memory until `ack` (or delivery window expiry).
 */
import { createHash, randomBytes, timingSafeEqual } from 'node:crypto'
import { chmodSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { dirname } from 'node:path'
import { PAIRING_TTL_MS } from './protocol.mjs'

const CODE_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789'

function hash(value) {
  return createHash('sha256').update(String(value), 'utf8').digest('hex')
}

function codeHash(requestId, code) {
  return hash(`${requestId}\u0000${String(code ?? '').toUpperCase()}`)
}

function tokenHash(token) {
  return hash(`token\u0000${token}`)
}

function pollHash(secret) {
  return hash(`poll\u0000${secret}`)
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
  return { version: 2, requests: {}, clients: {} }
}

export function createPairingStore({
  filePath,
  now = () => Date.now(),
  ttlMs = PAIRING_TTL_MS,
  ackWindowMs = 120_000,
} = {}) {
  let state = emptyState()
  let lastSaved = 0
  const deliveries = new Map() // requestId -> { token, clientId, expiresAtMs } (memory only)

  function persist() {
    if (!filePath) return
    mkdirSync(dirname(filePath), { recursive: true })
    const tmp = `${filePath}.${process.pid}.tmp`
    writeFileSync(tmp, `${JSON.stringify(state, null, 2)}\n`, 'utf8')
    try { chmodSync(tmp, 0o600) } catch {}
    renameSync(tmp, filePath)
  }

  function save(force = false) {
    const stamp = now()
    if (!force && stamp - lastSaved < 1000) return
    lastSaved = stamp
    persist()
  }

  function load() {
    try {
      const parsed = JSON.parse(readFileSync(filePath, 'utf8'))
      if (parsed && typeof parsed === 'object' && (parsed.version === 1 || parsed.version === 2)) {
        const clients = parsed.clients && typeof parsed.clients === 'object' ? parsed.clients : {}
        // v1 records have no pollSecretHash; keep their client tokens, never treat legacy requests as securely pollable.
        const requests = {}
        for (const [id, r] of Object.entries(parsed.requests ?? {})) {
          if (r && typeof r === 'object' && typeof r.pollSecretHash === 'string') requests[id] = r
        }
        state = { version: 2, requests, clients }
      }
    } catch {
      state = emptyState()
    }
    cleanup()
  }

  function expireIfNeeded(request) {
    if (!request) return
    const stamp = now()
    if ((request.status === 'pending' || (request.status === 'approved' && !request.ackedAtMs)) && stamp > Number(request.expiresAtMs)) {
      if (request.status !== 'expired') {
        request.status = 'expired'
        save(true)
      }
    }
  }

  function cleanup() {
    const stamp = now()
    let changed = false
    for (const [id, request] of Object.entries(state.requests)) {
      expireIfNeeded(request)
      if (request.status !== 'pending' && stamp - Number(request.createdAtMs) > ttlMs * 4) {
        delete state.requests[id]
        deliveries.delete(id)
        changed = true
      }
    }
    for (const [id, d] of deliveries) {
      if (stamp > d.expiresAtMs) deliveries.delete(id)
    }
    if (changed) save(true)
  }

  function createRequest({ clientName, clientVersion, protocol = '1.0' } = {}) {
    if (typeof protocol !== 'string' || !protocol.startsWith('1.')) {
      return { ok: false, code: 'protocol_mismatch', message: `协议不兼容：需要 1.x，收到 ${String(protocol)}` }
    }
    cleanup()
    const stamp = now()
    const requestId = randomBytes(16).toString('hex')
    const pollSecret = randomBytes(32).toString('base64url')
    const code = makeCode()
    state.requests[requestId] = {
      id: requestId,
      clientName: String(clientName ?? '').slice(0, 120) || 'DSH',
      clientVersion: String(clientVersion ?? '').slice(0, 80),
      protocol: String(protocol),
      codeHash: codeHash(requestId, code),
      pollSecretHash: pollHash(pollSecret),
      status: 'pending',
      createdAtMs: stamp,
      expiresAtMs: stamp + ttlMs,
      clientId: undefined,
      ackedAtMs: undefined,
    }
    save(true)
    return { ok: true, requestId, pollSecret, code, expiresAt: new Date(stamp + ttlMs).toISOString() }
  }

  function findRequest(requestId, pollSecret) {
    const request = state.requests[String(requestId ?? '')]
    if (!request) return { ok: false, code: 'not_found' }
    expireIfNeeded(request)
    if (typeof pollSecret === 'string' && !safeEqualHex(request.pollSecretHash, pollHash(pollSecret))) {
      return { ok: false, code: 'PAIRING_DENIED', reason: 'invalid_poll_secret' }
    }
    if (request.status === 'expired') return { ok: false, code: 'PAIRING_EXPIRED' }
    if (request.status === 'denied') return { ok: false, code: 'PAIRING_DENIED' }
    return { ok: true, request }
  }

  function mintDelivery(request) {
    const stamp = now()
    const clientId = request.clientId ?? randomBytes(12).toString('hex')
    const token = randomBytes(32).toString('base64url')
    state.clients[clientId] = {
      id: clientId,
      name: request.clientName,
      version: request.clientVersion,
      protocol: request.protocol,
      createdAtMs: state.clients[clientId]?.createdAtMs ?? stamp,
      lastSeenAtMs: stamp,
      tokenHash: tokenHash(token),
    }
    request.clientId = clientId
    const windowEnd = Math.min(Number(request.expiresAtMs), stamp + ackWindowMs)
    request.deliveryExpiresAtMs = windowEnd
    deliveries.set(request.id, { token, clientId, expiresAtMs: windowEnd })
    save(true)
    return { clientId, token }
  }

  function approve(requestId, code) {
    const found = findRequest(requestId) // approval side does NOT need pollSecret
    if (!found.ok) return found
    const request = found.request
    if (request.status === 'approved') return { ok: true, status: 'approved' }
    if (request.status !== 'pending') return { ok: false, code: 'PAIRING_EXPIRED' }
    if (!safeEqualHex(request.codeHash, codeHash(request.id, code))) {
      return { ok: false, code: 'bad_code', message: '配对码不正确' }
    }
    request.status = 'approved'
    request.approvedAtMs = now()
    save(true)
    return { ok: true, status: 'approved' }
  }

  function deny(requestId) {
    const request = state.requests[String(requestId ?? '')]
    if (!request) return { ok: false, code: 'not_found' }
    expireIfNeeded(request)
    if (request.status === 'denied') return { ok: true, status: 'denied' }
    if (request.status !== 'pending') return { ok: false, code: 'PAIRING_EXPIRED' }
    request.status = 'denied'
    deliveries.delete(request.id)
    save(true)
    return { ok: true, status: 'denied' }
  }

  function status(requestId, pollSecret) {
    if (typeof pollSecret !== 'string' || pollSecret.length < 16) return { ok: false, code: 'PAIRING_DENIED' }
    const found = findRequest(requestId, pollSecret)
    if (!found.ok) return found
    const request = found.request
    if (request.status === 'pending') {
      return { ok: true, status: 'pending', expiresAt: new Date(request.expiresAtMs).toISOString() }
    }
    if (request.ackedAtMs) {
      return { ok: true, status: 'approved', clientId: request.clientId, acked: true }
    }
    let delivery = deliveries.get(request.id)
    if (!delivery || now() > delivery.expiresAtMs) {
      if (request.deliveryExpiresAtMs && now() > request.deliveryExpiresAtMs) {
        return { ok: false, code: 'PAIRING_EXPIRED', reason: 'token_delivery_window_expired' }
      }
      const fresh = mintDelivery(request)
      delivery = { ...fresh, expiresAtMs: request.deliveryExpiresAtMs }
    }
    return {
      ok: true,
      status: 'approved',
      clientId: delivery.clientId,
      token: delivery.token,
      expiresAt: new Date(delivery.expiresAtMs).toISOString(),
    }
  }

  function ack(requestId, pollSecret) {
    if (typeof pollSecret !== 'string' || pollSecret.length < 16) return { ok: false, code: 'PAIRING_DENIED' }
    const found = findRequest(requestId, pollSecret)
    if (!found.ok) return found
    const request = found.request
    if (request.status !== 'approved') return { ok: false, code: 'PAIRING_DENIED', reason: 'not_approved' }
    request.ackedAtMs = now()
    deliveries.delete(request.id)
    save(true)
    return { ok: true, status: 'acked' }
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
    return Object.values(state.clients).map((client) => ({
      id: client.id,
      name: client.name,
      version: client.version,
      protocol: client.protocol,
      createdAt: new Date(client.createdAtMs).toISOString(),
      lastSeenAt: new Date(client.lastSeenAtMs).toISOString(),
    })).sort((a, b) => a.createdAt.localeCompare(b.createdAt))
  }

  function listPending() {
    cleanup()
    const stamp = now()
    // Deliberately minimal: no pollSecret, code, codeHash or raw request object.
    return Object.values(state.requests)
      .filter((request) => request.status === 'pending' && stamp <= Number(request.expiresAtMs))
      .map((request) => ({
        id: request.id,
        requestId: request.id,
        clientName: request.clientName,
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

  function resetAll() {
    const revoked = Object.keys(state.clients).length
    state.clients = {}
    state.requests = {}
    deliveries.clear()
    save(true)
    return revoked
  }

  load()
  return {
    createRequest, approve, deny, status, ack, authenticate,
    listClients, listPending, revoke, resetAll,
    revokeAll: resetAll,
  }
}

export { codeHash as _codeHash, tokenHash as _tokenHash }
