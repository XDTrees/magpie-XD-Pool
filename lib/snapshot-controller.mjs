/**
 * Stateful snapshot cache/single-flight/cooldown controller around pure Package A adapters.
 * Passive reads request `{ kept: true }` (Magpie kept view); manual refresh requests `{ kept: false }`.
 * Both go through single-flight and cooldown throttling; warm last-good restore never throttles first fetch.
 */
import {
  fromLegacyBridge,
  markSnapshotStale,
  withSnapshotId,
  validateBridgeQuotaSnapshot,
} from './contract/index.ts'
import { SERVICE_VERSION } from './protocol.mjs'

const DEFAULT_REFRESH_COOLDOWN_MS = 60_000
const DEFAULT_CHECKIN_COOLDOWN_MS = 5 * 60_000
const DEFAULT_CACHE_TTL_MS = 15_000
const IMPORT_TTL_MS = 90_000

function finitePositive(value, fallback) {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0 ? value : fallback
}

export function mapBridgeError(error) {
  const status = typeof error?.status === 'number' ? error.status : undefined
  const rawCode = String(error?.code ?? error?.bridgeCode ?? '').toUpperCase()
  if (rawCode === 'AUTH_INVALID' || status === 401 || status === 403) return { status: status === 403 && rawCode !== 'AUTH_INVALID' ? 502 : 401, code: 'AUTH_INVALID' }
  if (rawCode === 'RATE_LIMITED' || status === 429) return { status: 429, code: 'RATE_LIMITED' }
  if (rawCode === 'SCHEMA_MISMATCH' || status === 422) return { status: 502, code: 'SCHEMA_MISMATCH' }
  return { status: 502, code: 'UNREACHABLE' }
}

function normalizeQuotasResult(raw) {
  if (Array.isArray(raw)) return { quotas: raw, partialErrors: [] }
  if (raw && typeof raw === 'object') {
    if (Array.isArray(raw.quotas)) return { quotas: raw.quotas, partialErrors: normalizePartial(raw.partialErrors) }
    if (Array.isArray(raw.data)) return { quotas: raw.data, partialErrors: normalizePartial(raw.partialErrors) }
  }
  return { quotas: [], partialErrors: [] }
}

function normalizePartial(value) {
  if (!value) return []
  if (Array.isArray(value)) return value
  if (typeof value === 'object') return Object.entries(value).map(([provider, message]) => ({ provider, message: String(message) }))
  return [String(value)]
}

/** Fold Step 0 native cache time hints (`until`, `resetSecs`) into fields Package A understands. */
export function enrichLegacyWindows(quotas, nowMs) {
  return (quotas ?? []).map((q) => ({
    ...q,
    windows: (Array.isArray(q?.windows) ? q.windows : []).map((w) => {
      const out = { ...w }
      const untilIso = typeof w.until === 'string' && Number.isFinite(Date.parse(w.until)) ? w.until : null
      const resetSecs = typeof w.resetSecs === 'number' && Number.isFinite(w.resetSecs) && w.resetSecs > 0 ? w.resetSecs : null
      if (!out.runsOutAt && untilIso) out.runsOutAt = untilIso
      if (!out.resetsAt && untilIso) out.resetsAt = untilIso
      if (!out.resetsAt && resetSecs !== null) out.resetsAt = new Date(nowMs + resetSecs * 1000).toISOString()
      return out
    }),
  }))
}

function withGlobalCheckinCooldown(snapshot, cooldownUntilIso) {
  const next = structuredClone(snapshot)
  for (const group of next.groups) {
    for (const action of group.actions) {
      if (action.id === 'checkin') {
        action.cooldownUntil = cooldownUntilIso
        action.disabled = true
        action.disabledReason = '签到冷却中（全局 WorkBuddy 日签）'
      }
    }
  }
  return withSnapshotId(next)
}

export function etagForSnapshot(snapshot) {
  const livePart = snapshot.source.stale ? 'stale' : 'live'
  const reasonPart = snapshot.source.stale ? (snapshot.source.staleReason ?? 'SNAPSHOT_STALE') : 'ok'
  return `W/"${snapshot.snapshotId}-${livePart}-${reasonPart}"`
}

function safeAccountKey(item) {
  const provider = String(item?.provider ?? item?.targetProvider ?? '').trim().toLowerCase()
  const explicit = item?.externalId ?? item?.magpieAccountId ?? item?.accountKey
  if (typeof explicit === 'string' && explicit.trim() !== '') return `${provider}\u0000id:${explicit.trim().toLowerCase()}`
  const user = item?.user ?? item?.label ?? item?.email
  if (typeof user === 'string' && user.trim() !== '') return `${provider}\u0000user:${user.trim().toLowerCase()}`
  return null
}

function existingKeysFromAccounts(accounts) {
  const keys = new Set()
  for (const acc of accounts ?? []) {
    if (!acc || typeof acc !== 'object') continue
    const provider = String(acc.provider ?? '').trim().toLowerCase()
    for (const field of ['id', 'externalId']) {
      if (typeof acc[field] === 'string' && acc[field] !== '') keys.add(`${provider}\u0000id:${acc[field].trim().toLowerCase()}`)
    }
    for (const field of ['user', 'label', 'email']) {
      if (typeof acc[field] === 'string' && acc[field] !== '') keys.add(`${provider}\u0000user:${acc[field].trim().toLowerCase()}`)
    }
  }
  return keys
}

export function createSnapshotController({
  backend,
  runCheckin,
  importOne,
  now = () => Date.now(),
  logger = () => {},
  options = {},
  dataDir,
} = {}) {
  const refreshCooldownMs = finitePositive(options.refreshCooldownMs, DEFAULT_REFRESH_COOLDOWN_MS)
  const checkinCooldownMs = finitePositive(options.checkinCooldownMs, DEFAULT_CHECKIN_COOLDOWN_MS)
  const cacheTtlMs = finitePositive(options.cacheTtlMs, DEFAULT_CACHE_TTL_MS)
  let currentSnapshot = null
  let currentSnapshotAt = 0
  let lastGoodSnapshot = null
  let refreshInflight = null
  let nextRefreshAt = 0
  let checkinInflight = null
  let checkinCooldownUntil = 0

  // Import tokens: one-shot 90s session windows, hashes only.
  const importSessions = new Map()
  const knownAccountKeys = new Set()

  if (dataDir) {
    try {
      // Optional warm restore of a previously validated last-good snapshot.
      const { readFileSync } = awaitFs()
      const saved = JSON.parse(readFileSync(`${dataDir.replace(/[\\/]+$/u, '')}/last-good.json`, 'utf8'))
      const check = validateBridgeQuotaSnapshot(saved?.snapshot ?? saved)
      if (check.ok) {
        lastGoodSnapshot = check.value
        currentSnapshot = markSnapshotStale(check.value, 'SNAPSHOT_STALE')
        currentSnapshotAt = now()
        // Warm last-good is fallback only: keep nextRefreshAt = 0 so the first
        // live fetch is NOT blocked by a 60s post-restore cooldown.
        nextRefreshAt = 0
      }
    } catch {
      // Cold start without warm cache is normal.
    }
  }

  function awaitFs() {
    // Static import is hoisted anyway; kept isolated so pure callers have no side effects.
    return nodeFs
  }

  function saveLastGood(snapshot) {
    if (!dataDir) return
    try {
      nodeFs.mkdirSync(dataDir, { recursive: true })
      const file = `${dataDir.replace(/[\\/]+$/u, '')}/last-good.json`
      nodeFs.writeFileSync(file, `${JSON.stringify({ snapshot }, null, 2)}\n`, { encoding: 'utf8', mode: 0o600 })
    } catch (error) {
      logger('warn', 'failed to persist last-good snapshot')
    }
  }

  async function fetchLiveOnce(opts = {}) {
    try {
      const rawQuotas = await backend.quotas({ kept: opts?.kept !== false })
      const qNorm = normalizeQuotasResult(rawQuotas)
      const partialErrors = [...qNorm.partialErrors]
      let accounts = []
      try {
        if (typeof backend.accounts === 'function') {
          const rawAccounts = await backend.accounts()
          accounts = Array.isArray(rawAccounts) ? rawAccounts : Array.isArray(rawAccounts?.data) ? rawAccounts.data : []
        }
      } catch {
        partialErrors.push({ provider: '*', message: '账号摘要读取失败，已保留可读额度窗口' })
      }
      const stamp = now()
      const snap = fromLegacyBridge({
        quotas: enrichLegacyWindows(qNorm.quotas, stamp),
        accounts,
        partialErrors,
      }, {
        nowMs: stamp,
        bridgeVersion: SERVICE_VERSION,
        sourceMode: partialErrors.length > 0 ? 'cache' : 'live',
      })
      const check = validateBridgeQuotaSnapshot(snap)
      if (!check.ok) throw Object.assign(new Error('snapshot schema invalid'), { code: 'SCHEMA_MISMATCH', status: 422 })
      lastGoodSnapshot = snap
      currentSnapshot = snap
      currentSnapshotAt = now()
      nextRefreshAt = currentSnapshotAt + refreshCooldownMs
      saveLastGood(snap)
      return { snapshot: snap, cooledDown: false, cooldownUntil: new Date(nextRefreshAt).toISOString() }
    } catch (error) {
      const mapped = mapBridgeError(error)
      currentSnapshotAt = now()
      nextRefreshAt = currentSnapshotAt + refreshCooldownMs
      if (lastGoodSnapshot !== null) {
        const stale = markSnapshotStale(lastGoodSnapshot, mapped.code)
        currentSnapshot = stale
        return { snapshot: stale, cooledDown: false, cooldownUntil: new Date(nextRefreshAt).toISOString(), upstreamCode: mapped.code }
      }
      throw Object.assign(new Error(mapped.code), { status: mapped.status, bridgeCode: mapped.code })
    }
  }

  async function refreshSnapshot(opts = {}) {
    if (refreshInflight) return await refreshInflight
    const stamp = now()
    if (currentSnapshot !== null && stamp < nextRefreshAt) {
      return { snapshot: currentSnapshot, cooledDown: true, cooldownUntil: new Date(nextRefreshAt).toISOString() }
    }
    refreshInflight = fetchLiveOnce({ kept: opts?.kept !== false }).finally(() => { refreshInflight = null })
    return await refreshInflight
  }

  async function getSnapshot() {
    if (currentSnapshot !== null) {
      const age = now() - currentSnapshotAt
      if (currentSnapshot.source.stale || age < cacheTtlMs) {
        // Stale cache only retries upstream after cooldown has elapsed.
        if (currentSnapshot.source.stale && now() >= nextRefreshAt) return await refreshSnapshot({ kept: true })
        return { snapshot: currentSnapshot, cooledDown: false, cooldownUntil: new Date(nextRefreshAt).toISOString() }
      }
    }
    return await refreshSnapshot({ kept: true })
  }

  async function checkin() {
    const stamp = now()
    if (checkinInflight) {
      const result = await checkinInflight
      return { ...result, joinedInflight: true }
    }
    if (stamp < checkinCooldownUntil) {
      return {
        ok: true,
        scope: 'global',
        cooledDown: true,
        cooldownUntil: new Date(checkinCooldownUntil).toISOString(),
        reason: '签到冷却中，未重复调用上游；不会自动拉取无冷却 live quotas',
      }
    }
    checkinInflight = (async () => {
      try {
        const result = typeof runCheckin === 'function' ? await runCheckin() : { ok: false, message: '未配置签到端口' }
        const ok = result?.ok !== false
        const end = now() + checkinCooldownMs
        checkinCooldownUntil = end
        const iso = new Date(end).toISOString()
        if (currentSnapshot !== null) currentSnapshot = withGlobalCheckinCooldown(currentSnapshot, iso)
        if (lastGoodSnapshot !== null) lastGoodSnapshot = withGlobalCheckinCooldown(lastGoodSnapshot, iso)
        return {
          ok,
          scope: 'global',
          cooledDown: false,
          cooldownUntil: iso,
          reason: 'Magpie CLI `accounts checkin` 仅支持 WorkBuddy 全部账号全局日签（无 provider/account 参数）',
          output: ok ? String(result?.output ?? '签到命令已完成').slice(0, 240) : String(result?.message ?? '签到失败').slice(0, 240),
          ...(currentSnapshot !== null ? { snapshot: currentSnapshot } : {}),
        }
      } finally {
        checkinInflight = null
      }
    })()
    return await checkinInflight
  }

  function openImportSession(clientId) {
    const token = randomImportToken()
    const ttl = IMPORT_TTL_MS
    const expiresAtMs = now() + ttl
    // Drop any expired entries opportunistically.
    for (const [k, session] of importSessions) if (now() > session.expiresAtMs) importSessions.delete(k)
    importSessions.set(hashToken(token), { expiresAtMs, clientId })
    return { ok: true, importToken: token, expiresAt: new Date(expiresAtMs).toISOString(), ttlMs: ttl, liveImportEnabled: options.liveImportEnabled === true }
  }

  async function consumeImportAccounts({ importToken, accounts }) {
    if (typeof importToken !== 'string' || importToken.length < 16) {
      return { httpStatus: 403, body: { ok: false, code: 'AUTH_INVALID', reasonCode: 'IMPORT_TOKEN_INVALID', error: { code: 'AUTH_INVALID', message: 'importToken 无效' } } }
    }
    const key = hashToken(importToken)
    const session = importSessions.get(key)
    // Consume atomically on first sight (success OR failure closes the session).
    if (session) importSessions.delete(key)
    if (!session) {
      return { httpStatus: 403, body: { ok: false, code: 'AUTH_INVALID', reasonCode: 'IMPORT_TOKEN_CONSUMED_OR_INVALID', error: { code: 'AUTH_INVALID', message: 'importToken 不存在或已被消费' } } }
    }
    if (now() >= session.expiresAtMs) {
      return { httpStatus: 410, body: { ok: false, code: 'PAIRING_EXPIRED', reasonCode: 'IMPORT_WINDOW_EXPIRED', error: { code: 'PAIRING_EXPIRED', message: 'importToken 90 秒窗口已过期' } } }
    }
    if (!Array.isArray(accounts) || accounts.length === 0 || accounts.length > 500) {
      return { httpStatus: 400, body: { ok: false, code: 'UNKNOWN_ERROR', reasonCode: 'BAD_ACCOUNTS', error: { code: 'UNKNOWN_ERROR', message: 'accounts 必须是非空数组（最多 500）' } } }
    }

    let existingAccounts = []
    let precheckOk = true
    try {
      if (typeof backend.accounts === 'function') {
        const raw = await backend.accounts()
        existingAccounts = Array.isArray(raw) ? raw : Array.isArray(raw?.data) ? raw.data : []
      }
    } catch {
      precheckOk = false // Fail closed rather than risking an overwrite.
    }
    const existingKeys = existingKeysFromAccounts(existingAccounts)
    for (const k of knownAccountKeys) existingKeys.add(k)

    const receipts = []
    const batchResults = new Map()
    for (const item of accounts) {
      const sourceAccountId = typeof item?.sourceAccountId === 'string' ? item.sourceAccountId
        : typeof item?.id === 'string' ? item.id : ''
      if (sourceAccountId === '') {
        receipts.push({ sourceAccountId: '', outcome: 'failed', reasonCode: 'BAD_SOURCE_ACCOUNT' })
        continue
      }
      if (!precheckOk) {
        receipts.push({ sourceAccountId, outcome: 'failed', reasonCode: 'PRECHECK_UNAVAILABLE' })
        continue
      }
      if (batchResults.has(sourceAccountId)) {
        const first = batchResults.get(sourceAccountId)
        receipts.push({
          sourceAccountId,
          ...(first.magpieAccountId ? { magpieAccountId: first.magpieAccountId } : {}),
          outcome: 'merged_existing',
          reasonCode: 'DUPLICATE_IN_BATCH',
        })
        continue
      }
      const keyCandidate = safeAccountKey({ ...item, id: item.externalId ?? item.magpieAccountId })
      const dedupKey = `${String(item.provider ?? '').toLowerCase()}\u0000src:${sourceAccountId}`
      if ((keyCandidate !== null && existingKeys.has(keyCandidate)) || existingKeys.has(dedupKey) || knownAccountKeys.has(dedupKey)) {
        const existingMatch = existingAccounts.find((a) => item.magpieAccountId && a.id === item.magpieAccountId) ?? existingAccounts.find((a) => a.provider === item.provider && (a.label === item.label || a.user === item.user || a.id === item.externalId))
        const magpieAccountId = existingMatch?.id ?? item.magpieAccountId ?? item.externalId
        const receipt = { sourceAccountId, ...(typeof magpieAccountId === 'string' && magpieAccountId !== '' ? { magpieAccountId } : {}), outcome: 'merged_existing', reasonCode: 'EXISTING_ACCOUNT' }
        receipts.push(receipt)
        batchResults.set(sourceAccountId, receipt)
        knownAccountKeys.add(dedupKey)
        continue
      }

      let receipt
      if (typeof importOne !== 'function') {
        receipt = { sourceAccountId, outcome: 'failed', reasonCode: 'LIVE_IMPORT_DISABLED' }
      } else {
        try {
          const result = await importOne(item, { sourceAccountId, liveImportEnabled: options.liveImportEnabled === true })
          if (result?.outcome === 'imported' || result?.outcome === 'merged_existing' || result?.outcome === 'failed') {
            receipt = {
              sourceAccountId,
              ...(typeof result.magpieAccountId === 'string' && result.magpieAccountId !== '' ? { magpieAccountId: result.magpieAccountId } : {}),
              outcome: result.outcome,
              ...(result.reasonCode ? { reasonCode: String(result.reasonCode).slice(0, 64) } : {}),
            }
          } else if (result?.ok === false) {
            receipt = { sourceAccountId, outcome: 'failed', reasonCode: String(result.reasonCode ?? 'IMPORT_FAILED').slice(0, 64) }
          } else {
            const magpieAccountId = typeof result?.magpieAccountId === 'string' ? result.magpieAccountId : typeof result?.id === 'string' ? result.id : undefined
            receipt = { sourceAccountId, ...(magpieAccountId ? { magpieAccountId } : {}), outcome: 'imported' }
          }
        } catch {
          receipt = { sourceAccountId, outcome: 'failed', reasonCode: 'IMPORT_FAILED' }
        }
      }
      receipts.push(receipt)
      batchResults.set(sourceAccountId, receipt)
      if (receipt.outcome === 'imported' || receipt.outcome === 'merged_existing') knownAccountKeys.add(dedupKey)
    }
    return { httpStatus: 200, body: { ok: true, consumed: true, outcomes: receipts, receipts, liveImportEnabled: options.liveImportEnabled === true } }
  }

  return { getSnapshot, refreshSnapshot, checkin, openImportSession, consumeImportAccounts, _state: () => ({ currentSnapshot, lastGoodSnapshot }) }
}

import * as nodeFs from 'node:fs'
import { createHash, randomBytes } from 'node:crypto'

function randomImportToken() {
  return randomBytes(32).toString('base64url')
}
function hashToken(token) {
  return createHash('sha256').update(token).digest('hex')
}
