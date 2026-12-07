const PROVIDER = 'xdpool'
const DEFAULT_BASE = 'http://127.0.0.1:3425/v1'

function normalizeBase(url) {
  return (typeof url === 'string' && url.trim() ? url.trim() : DEFAULT_BASE).replace(/\/+$/, '')
}

async function discover(baseURL, apiKey) {
  try {
    const res = await fetch(`${baseURL}/models`, {
      headers: apiKey ? { Authorization: `Bearer ${apiKey}` } : {},
    })
    if (!res.ok) return []
    const data = await res.json()
    const rows = Array.isArray(data) ? data : data.data
    if (!Array.isArray(rows)) return []
    return rows.filter(row => row && typeof row.id === 'string').map(row => ({
      id: row.id,
      name: row.name || row.id,
      limit: { context: row.contextWindow || 128000, output: row.maxTokens || 8192 },
      tool_call: true,
    }))
  } catch {
    return []
  }
}

function server() {
  return {
    async config(cfg) {
      cfg.provider ??= {}
      cfg.provider[PROVIDER] ??= {
        name: 'xdpool',
        npm: '@ai-sdk/openai-compatible',
        api: DEFAULT_BASE,
        models: {},
      }
    },
    auth: {
      provider: PROVIDER,
      single: true,
      methods: [{
        type: 'api',
        keyless: true,
        label: 'xdpool 本机网关地址（留空使用 http://127.0.0.1:3425/v1）',
        placeholder: DEFAULT_BASE,
        async authorize() { return { type: 'success', key: DEFAULT_BASE } },
      }],
      async loader(getAuth) {
        const auth = await getAuth()
        const baseURL = normalizeBase(auth?.key || auth?.apiKey)
        return { baseURL, apiKey: 'magpie', headers: {} }
      },
    },
    provider: {
      id: PROVIDER,
      async models(provider, { auth } = {}) {
        const baseURL = normalizeBase(auth?.key || auth?.apiKey || provider?.api)
        const models = await discover(baseURL, 'magpie')
        return models.length ? models : provider?.models || []
      },
    },
  }
}

export default { id: PROVIDER, server }

export const _internal = { discover, normalizeBase }
