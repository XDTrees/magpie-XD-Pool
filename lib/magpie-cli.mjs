/**
 * Official Magpie CLI bridge for magpie-xdpool.
 *
 * Uses only `execFile` against the official `magpie` binary with strict
 * argument validation (no shell interpolation, no direct reads/writes of
 * Magpie private storage files).
 */
import { execFile } from 'node:child_process'
import { existsSync } from 'node:fs'
import { dirname, join } from 'node:path'

const ID_RE = /^[a-z0-9][a-z0-9._-]{0,63}$/iu
const MODEL_ID_RE = /^[a-z0-9~][a-z0-9._:/~-]{0,127}$/iu
const ROUTING_STRATEGIES = new Set(['smart', 'order', 'pace', 'usage', 'rotate', 'weight', 'manual'])

export function isValidId(value) {
  return typeof value === 'string' && ID_RE.test(value.trim())
}

export function isValidModelId(value) {
  return typeof value === 'string' && MODEL_ID_RE.test(value.trim())
}

export function isValidRouting(value) {
  return typeof value === 'string' && ROUTING_STRATEGIES.has(value.trim())
}

export function resolveMagpieBin({ magpieBin, env = process.env } = {}) {
  const candidates = []
  if (typeof magpieBin === 'string' && magpieBin.trim() !== '') candidates.push(magpieBin.trim())
  if (typeof env.MAGPIE_BIN === 'string' && env.MAGPIE_BIN.trim() !== '') candidates.push(env.MAGPIE_BIN.trim())
  if (typeof env.MAGPIE_CONFIG_DIR === 'string' && env.MAGPIE_CONFIG_DIR.trim() !== '') {
    const parent = dirname(env.MAGPIE_CONFIG_DIR.trim())
    candidates.push(join(parent, process.platform === 'win32' ? 'magpie.exe' : 'magpie'))
  }
  if (typeof env.MAGPIE_HOME === 'string' && env.MAGPIE_HOME.trim() !== '') {
    candidates.push(join(env.MAGPIE_HOME.trim(), process.platform === 'win32' ? 'magpie.exe' : 'magpie'))
  }
  if (process.platform === 'win32') {
    if (typeof env.LOCALAPPDATA === 'string' && env.LOCALAPPDATA !== '') {
      candidates.push(join(env.LOCALAPPDATA, 'magpie', 'magpie.exe'))
    }
  }
  // When the plugin host itself is the Magpie executable, use that exact binary.
  if (/magpie(?:\.exe)?$/iu.test(process.execPath)) candidates.push(process.execPath)
  for (const candidate of candidates) {
    if (existsSync(candidate)) return candidate
  }
  return process.platform === 'win32' ? 'magpie.exe' : 'magpie'
}

export function parseProvidersOutput(stdout) {
  const providers = []
  for (const rawLine of String(stdout ?? '').split(/\r?\n/u)) {
    const line = rawLine.trim()
    if (line === '' || line.startsWith('usage:')) continue
    const bulletIdx = line.search(/[●○]/u)
    if (bulletIdx === -1) continue
    const enabled = line[bulletIdx] === '●'
    const left = line.slice(0, bulletIdx).trim()
    const right = line.slice(bulletIdx + 1).trim()
    const leftCols = left.split(/\s{2,}/u).map((s) => s.trim()).filter(Boolean)
    if (leftCols.length < 2) continue
    let name = leftCols[0]
    let custom = false
    if (/\scustom$/u.test(name)) {
      custom = true
      name = name.replace(/\scustom$/u, '').trim()
    }
    const id = leftCols[1]
    const host = leftCols[2] ?? ''
    const rightCols = right.split(/\s{2,}/u).map((s) => s.trim()).filter(Boolean)
    const authSummary = rightCols[0] ?? ''
    const modelsSummary = rightCols[1] ?? ''
    const modelMatch = /(\d+)\s+of\s+(\d+)\s+models/iu.exec(modelsSummary)
    providers.push({
      id,
      name,
      custom,
      host,
      enabled,
      authSummary,
      modelsSummary,
      activeModels: modelMatch ? Number(modelMatch[1]) : null,
      totalModels: modelMatch ? Number(modelMatch[2]) : null,
    })
  }
  return providers
}

export function parseGroupsOutput(stdout) {
  const groups = []
  for (const rawLine of String(stdout ?? '').split(/\r?\n/u)) {
    const line = rawLine.trim()
    if (line === '' || line.startsWith('removed:') || line.startsWith('(') || line.startsWith('found groups')) continue
    const groupMatch = /\bgroup\/([a-z0-9._-]+)\b/iu.exec(line)
    if (!groupMatch) continue
    const id = groupMatch[1]
    const fullId = `group/${id}`
    const name = line.slice(0, groupMatch.index).trim() || id
    const rest = line.slice(groupMatch.index + fullId.length).trim()
    const parts = rest.split(/\s{2,}/u).map((s) => s.trim()).filter(Boolean)
    const meta = parts[0] ?? ''
    const membersPart = parts.slice(1).join('  ')
    const metaPieces = meta.split('·').map((s) => s.trim()).filter(Boolean)
    const strategy = metaPieces[0] ?? ''
    const rulesMatch = /(\d+)\s+rules?/iu.exec(meta)
    const rulesCount = rulesMatch ? Number(rulesMatch[1]) : 0
    const agentMatch = /←\s*(.+)$/u.exec(membersPart)
    const usedBy = agentMatch ? agentMatch[1].trim() : ''
    const cleanMembers = agentMatch ? membersPart.slice(0, agentMatch.index).trim() : membersPart
    const members = cleanMembers === ''
      ? []
      : cleanMembers.split(/\s*·\s*/u).map((item) => {
          const notServed = /\(not served:\s*([^)]+)\)/iu.exec(item)
          const modelId = item.replace(/\s*\(not served:[^)]+\)/iu, '').trim()
          return {
            id: modelId,
            served: !notServed,
            ...(notServed ? { reason: notServed[1].trim() } : {}),
          }
        }).filter((m) => m.id !== '')
    groups.push({
      id,
      fullId,
      name,
      strategy,
      rulesCount,
      usedBy,
      members,
    })
  }
  return groups
}

export function parseGroupRulesOutput(stdout) {
  const rules = []
  let inRules = false
  for (const rawLine of String(stdout ?? '').split(/\r?\n/u)) {
    const trimmed = rawLine.trim()
    if (trimmed === '') continue
    if (/^rules\s+\d+\s+/u.test(trimmed)) {
      inRules = true
      rules.push(trimmed.replace(/^rules\s+\d+\s+/u, '').trim())
      continue
    }
    if (inRules) {
      if (/^\d+\s+/u.test(trimmed)) {
        rules.push(trimmed.replace(/^\d+\s+/u, '').trim())
      } else {
        inRules = false
      }
    }
  }
  return rules
}

export function parseProviderModelsOutput(stdout, providerId) {
  const models = []
  let inModels = false
  let truncatedCount = 0
  const prefix = `${providerId}/`
  for (const rawLine of String(stdout ?? '').split(/\r?\n/u)) {
    const trimmed = rawLine.trim()
    if (trimmed === '') continue
    if (/^models\s+/u.test(trimmed)) {
      inModels = true
      continue
    }
    if (!inModels) continue
    const moreMatch = /^…\s*(\d+)\s+more/iu.exec(trimmed)
    if (moreMatch) {
      truncatedCount = Number(moreMatch[1])
      continue
    }
    if (/^[a-z]+\s{2,}/u.test(trimmed) && !trimmed.startsWith(prefix)) {
      inModels = false
      continue
    }
    const cols = trimmed.split(/\s{2,}/u).map((s) => s.trim()).filter(Boolean)
    const fullId = cols[0] ?? ''
    if (!fullId.startsWith(prefix)) continue
    const modelId = fullId.slice(prefix.length)
    models.push({
      providerId,
      modelId,
      fullId,
      displayName: cols[1] ?? modelId,
    })
  }
  return { models, truncatedCount }
}

export function parsePluginsOutput(stdout) {
  const plugins = []
  let current = null
  for (const rawLine of String(stdout ?? '').split(/\r?\n/u)) {
    if (rawLine.trim() === '') continue
    if (!/^\s/u.test(rawLine)) {
      const m = /^(.+?)\s{2,}(on|off)\s*$/u.exec(rawLine.trim())
      if (m) {
        current = {
          name: m[1].trim(),
          enabled: m[2] === 'on',
          details: [],
        }
        plugins.push(current)
      }
    } else if (current !== null) {
      current.details.push(rawLine.trim())
    }
  }
  return plugins
}

export function parseGatewayKeysOutput(stdout) {
  const keys = []
  const lines = String(stdout ?? '').split(/\r?\n/u).map((l) => l.trim()).filter(Boolean)
  for (const line of lines) {
    if (line.startsWith('ID ') || line.startsWith('ID\t')) continue
    const cols = line.split(/\s{2,}/u).map((s) => s.trim()).filter(Boolean)
    if (cols.length < 4) continue
    keys.push({
      id: cols[0] ?? '',
      name: cols[1] ?? '',
      state: cols[2] ?? '',
      maskedKey: cols[3] ?? '',
      limit: cols[4] ?? '-',
      models: cols[5] ?? 'all',
      accounts: cols[6] ?? 'all',
      access: cols[7] ?? 'full',
    })
  }
  return keys
}

export function createMagpieCli({ magpieBin, env = process.env, runner } = {}) {
  const bin = resolveMagpieBin({ magpieBin, env })

  function run(args, { timeoutMs = 20_000 } = {}) {
    if (typeof runner === 'function') return runner(args, { timeoutMs })
    return new Promise((resolve) => {
      execFile(bin, args, {
        encoding: 'utf8',
        timeout: timeoutMs,
        maxBuffer: 2 * 1024 * 1024,
        windowsHide: true,
        env,
      }, (error, stdout, stderr) => {
        if (error) {
          const code = error.code === 'ENOENT' ? 'cli_unavailable' : error.killed ? 'timeout' : 'magpie_error'
          resolve({
            ok: false,
            code,
            stdout: String(stdout ?? ''),
            stderr: String(stderr ?? error.message ?? ''),
            message: String(stderr || stdout || error.message || 'magpie CLI 执行失败').trim().slice(0, 600),
          })
          return
        }
        resolve({
          ok: true,
          stdout: String(stdout ?? ''),
          stderr: String(stderr ?? ''),
        })
      })
    })
  }

  async function listProviders() {
    const res = await run(['providers'], { timeoutMs: 20_000 })
    if (!res.ok) return res
    return { ok: true, data: parseProvidersOutput(res.stdout) }
  }

  async function listGroups() {
    const res = await run(['groups'], { timeoutMs: 25_000 })
    if (!res.ok) return res
    const groups = parseGroupsOutput(res.stdout)
    await Promise.all(groups.map(async (g) => {
      if (g.rulesCount > 0 && isValidId(g.id)) {
        const ruleRes = await run(['group', 'rule', g.id], { timeoutMs: 15_000 })
        g.rules = ruleRes.ok ? parseGroupRulesOutput(ruleRes.stdout) : []
      } else {
        g.rules = []
      }
    }))
    return { ok: true, data: groups }
  }

  async function listPlugins() {
    const res = await run(['plugin', 'list'], { timeoutMs: 20_000 })
    if (!res.ok) return res
    return { ok: true, data: parsePluginsOutput(res.stdout) }
  }

  async function listGatewayKeys() {
    const res = await run(['gateway-key', 'list'], { timeoutMs: 12_000 })
    if (!res.ok) return res
    return { ok: true, data: parseGatewayKeysOutput(res.stdout) }
  }

  async function toggleProvider(providerId, enabled) {
    if (!isValidId(providerId)) return { ok: false, code: 'bad_request', message: '无效的 providerId' }
    const cmd = enabled ? 'on' : 'off'
    const res = await run(['provider', cmd, providerId.trim()], { timeoutMs: 15_000 })
    if (!res.ok) return res
    return { ok: true, output: (res.stdout || res.stderr || `provider ${providerId} ${cmd}`).trim() }
  }

  async function getProviderModels(providerId) {
    if (!isValidId(providerId)) return { ok: false, code: 'bad_request', message: '无效的 providerId' }
    const res = await run(['provider', 'show', providerId.trim()], { timeoutMs: 20_000 })
    if (!res.ok) return res
    const parsed = parseProviderModelsOutput(res.stdout, providerId.trim())
    return { ok: true, data: parsed }
  }

  async function testProvider(providerId, modelId) {
    if (!isValidId(providerId)) return { ok: false, code: 'bad_request', message: '无效的 providerId' }
    const args = ['provider', 'test', providerId.trim()]
    if (modelId !== undefined && modelId !== '') {
      if (!isValidModelId(modelId)) return { ok: false, code: 'bad_request', message: '无效的 modelId' }
      args.push(modelId.trim())
    }
    const started = Date.now()
    const res = await run(args, { timeoutMs: 30_000 })
    const latencyMs = Date.now() - started
    if (!res.ok) {
      return {
        ok: false,
        code: res.code ?? 'magpie_error',
        providerId: providerId.trim(),
        ...(modelId ? { modelId: modelId.trim() } : {}),
        latencyMs,
        message: res.message ?? '连通测试失败',
      }
    }
    return {
      ok: true,
      providerId: providerId.trim(),
      ...(modelId ? { modelId: modelId.trim() } : {}),
      latencyMs,
      output: (res.stdout || res.stderr || '测试完成').trim(),
      testedAt: new Date().toISOString(),
    }
  }

  async function refreshProviderModels(providerId) {
    if (!isValidId(providerId)) return { ok: false, code: 'bad_request', message: '无效的 providerId' }
    const res = await run(['provider', 'models', providerId.trim()], { timeoutMs: 25_000 })
    if (!res.ok) return res
    return { ok: true, output: (res.stdout || res.stderr || '模型列表已刷新').trim() }
  }

  async function setGroupRouting(groupId, routing) {
    if (!isValidId(groupId)) return { ok: false, code: 'bad_request', message: '无效的 groupId' }
    if (!isValidRouting(routing)) return { ok: false, code: 'bad_request', message: '不支持的路由策略' }
    const res = await run(['group', 'set', groupId.trim(), `routing=${routing.trim()}`], { timeoutMs: 15_000 })
    if (!res.ok) return res
    return { ok: true, output: (res.stdout || res.stderr || `已将 ${groupId} 策略改为 ${routing}`).trim() }
  }

  async function runCheckin() {
    const res = await run(['accounts', 'checkin'], { timeoutMs: 30_000 })
    if (!res.ok) return res
    return { ok: true, output: (res.stdout || res.stderr || '签到执行完成').trim() }
  }

  async function runAccountsRefresh() {
    const res = await run(['accounts', 'refresh'], { timeoutMs: 30_000 })
    if (!res.ok) return res
    return { ok: true, output: (res.stdout || res.stderr || '订阅登录态刷新完成').trim() }
  }

  return {
    bin,
    run,
    listProviders,
    getProviderModels,
    listGroups,
    listPlugins,
    listGatewayKeys,
    toggleProvider,
    testProvider,
    refreshProviderModels,
    setGroupRouting,
    runCheckin,
    runAccountsRefresh,
  }
}
