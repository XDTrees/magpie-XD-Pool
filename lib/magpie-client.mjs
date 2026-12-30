/** Official Magpie Gateway read client. No internal files, no admin API. */
import { normalizeGatewayBase } from './protocol.mjs'

export class MagpieHttpError extends Error {
  constructor(message, status) {
    super(message)
    this.name = 'MagpieHttpError'
    this.status = status
  }
}

export function createMagpieClient({ baseUrl, fetchImpl = fetch, timeoutMs = 6000 }) {
  const root = normalizeGatewayBase(baseUrl)

  async function request(path, { timeout = timeoutMs } = {}) {
    const started = Date.now()
    const response = await fetchImpl(`${root}${path}`, {
      headers: { accept: 'application/json', 'user-agent': 'magpie-xdpool/0.1.0' },
      signal: AbortSignal.timeout(timeout),
    })
    const text = await response.text()
    let body
    try {
      body = text === '' ? undefined : JSON.parse(text)
    } catch {
      body = undefined
    }
    if (!response.ok) {
      const message = typeof body?.error?.message === 'string' ? body.error.message : `HTTP ${response.status}`
      throw new MagpieHttpError(message, response.status)
    }
    return { body, latencyMs: Date.now() - started }
  }

  async function health() {
    const started = Date.now()
    try {
      const { body } = await request('/api/hello', { timeout: 3000 })
      return { online: true, version: typeof body?.version === 'string' ? body.version : '', latencyMs: Date.now() - started }
    } catch {
      return { online: false, version: '', latencyMs: null }
    }
  }

  async function models() {
    /*
     * Only the default list. `?kind=all` is Magpie's internal diagnostic view
     * and includes providers/models the user hid; using it here would turn DSH
     * into a bypass of Magpie's visibility decisions.
     */
    const { body } = await request('/v1/models', { timeout: 8000 })
    return Array.isArray(body?.data) ? body.data : []
  }

  async function accounts() {
    const { body } = await request('/v1/magpie/accounts', { timeout: 6000 })
    return Array.isArray(body?.data) ? body.data : []
  }

  async function quotas(opts = {}) {
    // Passive cached view sends ?kept=1 (verified Magpie literal `kept=1` kept view).
    // Explicit live refresh intent (`kept: false`) omits `kept` entirely so query parsers
    // cannot misread string values like "false" as truthy presence.
    const path = opts?.kept === false ? '/v1/magpie/quotas' : '/v1/magpie/quotas?kept=1'
    const { body } = await request(path, { timeout: 5000 })
    return Array.isArray(body?.data) ? body.data : []
  }

  async function usage(period = '30d') {
    const safe = /^[a-z0-9_-]{1,20}$/iu.test(period) ? period : '30d'
    const { body } = await request(`/v1/magpie/usage?period=${encodeURIComponent(safe)}`, { timeout: 6000 })
    return body ?? {}
  }

  return { root, health, models, accounts, quotas, usage }
}
