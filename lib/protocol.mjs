/**
 * XDPool × Magpie protocol 1.0 — pure normalization helpers.
 * No I/O, no side effects: the control service owns all state.
 */
import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'

export const PROTOCOL_VERSION = '1.0'
export const SERVICE_NAME = 'magpie-xdpool'
// Single source of truth: package.json version (never hard-coded in protocol code).
const pkgMeta = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8'))
export const SERVICE_VERSION = String(pkgMeta.version)
export const DEFAULT_CONTROL_PORT = 3477
export const DEFAULT_GATEWAY_PORT = 3425
export const PAIRING_TTL_MS = 5 * 60 * 1000

export const ERROR_CODES = Object.freeze([
  'bad_request',
  'protocol_mismatch',
  'pairing_required',
  'pairing_pending',
  'pairing_expired',
  'pairing_denied',
  'unauthorized',
  'magpie_offline',
  'magpie_error',
  'not_found',
  'rate_limited',
  'internal',
  'UNREACHABLE',
  'AUTH_INVALID',
  'SCHEMA_MISMATCH',
  'SNAPSHOT_STALE',
  'RATE_LIMITED',
  'PAIRING_EXPIRED',
  'PAIRING_DENIED',
  'UPSTREAM_PARTIAL',
  'UNKNOWN_ERROR',
])

export function protocolError(code, message, extra = {}) {
  return { ok: false, error: { code, message, ...extra } }
}

export function isRecord(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

export function asString(value, fallback = '') {
  return typeof value === 'string' ? value : fallback
}

export function asFiniteNumber(value) {
  return typeof value === 'number' && Number.isFinite(value) ? value : null
}

export function asInteger(value) {
  const n = asFiniteNumber(value)
  return n === null ? null : Math.trunc(n)
}

/** Accepts MAGPIE_ADDR (`[::]:3425`), a host:port, or a full URL. */
export function normalizeGatewayBase(raw) {
  const text = asString(raw).trim()
  if (text === '') return `http://127.0.0.1:${DEFAULT_GATEWAY_PORT}`
  let url
  try {
    url = new URL(/^[a-z]+:\/\//iu.test(text) ? text : `http://${text}`)
  } catch {
    return `http://127.0.0.1:${DEFAULT_GATEWAY_PORT}`
  }
  const host = url.hostname === '::' || url.hostname === '0.0.0.0' || url.hostname === '[::]' ? '127.0.0.1' : url.hostname
  const port = url.port === '' ? String(DEFAULT_GATEWAY_PORT) : url.port
  return `http://${host.includes(':') ? `[${host}]` : host}:${port}`
}

export function normalizeModel(row) {
  if (!isRecord(row)) return null
  const id = asString(row.id).trim()
  if (id === '') return null
  const provider = asString(row.owned_by ?? row.provider).trim() || 'magpie'
  const kind = ['chat', 'image', 'video', 'embedding', 'rerank', 'audio'].includes(row.kind) ? row.kind : 'chat'
  const input = row.modalities?.input ?? row.input_modalities ?? []
  const output = row.modalities?.output ?? row.output_modalities ?? []
  const inputModalities = Array.isArray(input)
    ? input.filter((x) => typeof x === 'string')
    : typeof input === 'string' ? input.split(/\s+/u).filter(Boolean) : []
  const outputModalities = Array.isArray(output)
    ? output.filter((x) => typeof x === 'string')
    : typeof output === 'string' ? output.split(/\s+/u).filter(Boolean) : []
  const declaredLevels = Array.isArray(row.reasoning_levels) ? row.reasoning_levels : []
  const levels = declaredLevels.length > 0 ? declaredLevels : (row.supported_reasoning_levels ?? [])
  const reasoningLevels = Array.isArray(levels)
    ? levels.map((item) => (typeof item === 'string' ? item : asString(item?.effort ?? item?.id))).filter(Boolean)
    : []
  return {
    id,
    displayName: asString(row.display_name ?? row.displayName ?? row.name).trim() || id,
    provider,
    kind,
    contextWindow: asInteger(row.context_window ?? row.context_length),
    maxOutputTokens: asInteger(row.max_output_tokens ?? row.max_tokens),
    inputModalities,
    outputModalities,
    reasoning: row.reasoning === true || reasoningLevels.length > 0,
    reasoningLevels,
    source: 'magpie',
  }
}

export function catalogRevision(models) {
  const stable = models
    .map((m) => [m.id, m.displayName, m.provider, m.kind, m.contextWindow, m.maxOutputTokens, m.inputModalities, m.outputModalities, m.reasoning, m.reasoningLevels])
    .sort((a, b) => String(a[0]).localeCompare(String(b[0])))
  return createHash('sha256').update(JSON.stringify(stable)).digest('hex').slice(0, 16)
}

export function normalizeCatalog(payload, now = Date.now()) {
  const rows = Array.isArray(payload?.data) ? payload.data : []
  const models = rows.map(normalizeModel).filter(Boolean)
  return {
    revision: catalogRevision(models),
    fetchedAt: new Date(now).toISOString(),
    models,
  }
}

export function normalizeAccounts(payload) {
  const rows = Array.isArray(payload?.data) ? payload.data : []
  return rows
    .filter(isRecord)
    .map((row) => {
      const provider = asString(row.provider).trim()
      const id = asString(row.id).trim()
      if (provider === '' || id === '') return null
      return {
        provider,
        id,
        label: asString(row.label ?? row.user ?? row.providerName ?? id).trim() || id,
        kind: asString(row.kind, 'account').trim() || 'account',
        enabled: row.on !== false,
        ...(asString(row.plan).trim() ? { plan: asString(row.plan).trim() } : {}),
        ...(asString(row.user).trim() ? { user: asString(row.user).trim() } : {}),
      }
    })
    .filter(Boolean)
}

export function normalizeWindows(raw) {
  if (!Array.isArray(raw)) return []
  return raw
    .filter(isRecord)
    .map((w) => ({
      name: asString(w.name ?? w.title).trim() || 'allowance',
      used: asFiniteNumber(w.used),
      remaining: asFiniteNumber(w.remaining),
      amount: asFiniteNumber(w.amount),
      limit: asFiniteNumber(w.limit),
      unit: asString(w.unit).trim(),
      resetsAt: typeof w.resetsAt === 'string' ? w.resetsAt : null,
      runsOutAt: typeof w.runsOutAt === 'string' ? w.runsOutAt : null,
      runsOut: asFiniteNumber(w.runsOut),
      outlasts: asFiniteNumber(w.outlasts),
      // Structured unit metadata is forwarded untouched: the DSH side classifies
      // units from it first, and only falls back to names when it is absent.
      ...(asString(w.kind).trim() ? { kind: asString(w.kind).trim() } : {}),
      ...(asString(w.resourceType).trim() ? { resourceType: asString(w.resourceType).trim() } : {}),
      ...(w.estimated === true || w.estimate === true ? { estimated: true } : {}),
      ...(w.aside === true ? { aside: true } : {}),
      ...(w.unlimited === true ? { unlimited: true } : {}),
      display: asString(w.display).trim(),
    }))
}

export function normalizeQuotas(payload) {
  const rows = Array.isArray(payload?.data) ? payload.data : []
  return rows
    .filter(isRecord)
    .map((row) => {
      const provider = asString(row.provider).trim()
      if (provider === '') return null
      return {
        provider,
        name: asString(row.name ?? row.providerName ?? provider).trim() || provider,
        kind: asString(row.kind, 'subscription').trim() || 'subscription',
        ...(asString(row.plan).trim() ? { plan: asString(row.plan).trim() } : {}),
        ...(asString(row.user).trim() ? { user: asString(row.user).trim() } : {}),
        ...(asString(row.alias).trim() ? { alias: asString(row.alias).trim() } : {}),
        ...(asString(row.balance).trim() ? { balance: asString(row.balance).trim() } : {}),
        ...(asString(row.error).trim() ? { error: asString(row.error).trim() } : {}),
        windows: normalizeWindows(row.windows),
        ...(typeof row.readAt === 'string' ? { readAt: row.readAt } : {}),
        ...(typeof row.lastServedAt === 'string' ? { lastServedAt: row.lastServedAt } : {}),
        ...(row.last === true ? { last: true } : {}),
      }
    })
    .filter(Boolean)
}

function normalizeUsageRow(row) {
  return {
    calls: asInteger(row.calls) ?? 0,
    errors: asInteger(row.errors) ?? 0,
    input: asInteger(row.input) ?? 0,
    output: asInteger(row.output) ?? 0,
    cacheRead: asInteger(row.cache_read ?? row.cacheRead) ?? 0,
    cacheWrite: asInteger(row.cache_write ?? row.cacheWrite) ?? 0,
    reasoning: asInteger(row.reasoning) ?? 0,
    cost: asFiniteNumber(row.cost) ?? 0,
  }
}

export function normalizeUsage(payload, period = '30d') {
  const row = isRecord(payload) ? payload : {}
  const series = Array.isArray(row.series)
    ? row.series.filter(isRecord).map((pt) => ({
        label: asString(pt.label),
        time: typeof pt.time === 'string' ? pt.time : null,
        ...normalizeUsageRow(pt),
      }))
    : []
  const models = Array.isArray(row.models)
    ? row.models.filter(isRecord).map((m) => ({
        id: asString(m.id ?? m.model),
        model: asString(m.model ?? m.id),
        provider: asString(m.provider),
        ...normalizeUsageRow(m),
      })).filter((m) => m.id !== '')
    : []
  const providers = Array.isArray(row.providers)
    ? row.providers.filter(isRecord).map((p) => ({
        id: asString(p.id ?? p.provider),
        name: asString(p.name ?? p.id ?? p.provider),
        ...normalizeUsageRow(p),
      })).filter((p) => p.id !== '')
    : []

  return {
    period: asString(row.period, period) || period,
    since: typeof row.since === 'string' ? row.since : null,
    bucket: asString(row.bucket) || null,
    calls: asInteger(row.calls) ?? 0,
    errors: asInteger(row.errors) ?? 0,
    input: asInteger(row.input) ?? 0,
    output: asInteger(row.output) ?? 0,
    cacheRead: asInteger(row.cache_read) ?? 0,
    cacheWrite: asInteger(row.cache_write) ?? 0,
    reasoning: asInteger(row.reasoning) ?? 0,
    cost: asFiniteNumber(row.cost) ?? 0,
    unpriced: asInteger(row.unpriced) ?? 0,
    currency: asString(row.currency, 'USD') || 'USD',
    timed: asInteger(row.timed) ?? 0,
    ttftMs: asFiniteNumber(row.ttft_ms) ?? 0,
    decodeMs: asFiniteNumber(row.decode_ms) ?? 0,
    decodeOut: asInteger(row.decode_out) ?? 0,
    decodeN: asInteger(row.decode_n) ?? 0,
    series,
    models,
    providers,
  }
}

export function stableError(error) {
  if (error?.name === 'TimeoutError' || error?.name === 'AbortError') return protocolError('magpie_offline', 'Magpie 网关请求超时')
  if (error?.status !== undefined) return protocolError('magpie_error', `Magpie 返回 HTTP ${error.status}`, { status: error.status })
  return protocolError('magpie_offline', error instanceof Error ? error.message : String(error))
}
