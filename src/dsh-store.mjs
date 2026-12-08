import { readFile } from 'node:fs/promises'
import { join } from 'node:path'

function channelKey(row) {
  if (row.provider) return row.provider
  const match = String(row.credential?.sourcePath || '').match(/^channel-pack:([^:]+):/)
  return match ? match[1] : ''
}

export function parseAggregate(json, channels) {
  const rows = Array.isArray(json?.accounts) ? json.accounts : []
  const result = []
  for (const row of rows) {
    const channel = channels.find(item => item.dshChannelKeys.includes(channelKey(row)))
    const access = row.credential?.accessToken || row.credential?.access
    if (!channel || typeof access !== 'string' || access === '') continue
    result.push({
      channelId: channel.id,
      providerId: channel.providerId,
      accountId: String(row.id || access),
      displayName: row.displayName || row.label || channel.displayName,
      status: row.status || 'unknown',
      modelCount: Number(row.modelCount || 0),
      quotaText: typeof row.quotaText === 'string' ? row.quotaText : undefined,
      source: 'dsh',
      importedToMagpie: false,
      access,
      refresh: row.credential?.refreshToken || row.credential?.refresh,
      expires: row.credential?.expiresAt,
    })
  }
  return result
}

async function readAccountFile(dshHome, filename, channels) {
  try {
    const text = await readFile(join(dshHome, '.xdpool', filename), 'utf8')
    return parseAggregate(JSON.parse(text), channels)
  } catch {
    return []
  }
}

export async function readDshAccounts(dshHome, channels) {
  const aggregate = await readAccountFile(dshHome, 'aggregate.json', channels)
  if (aggregate.length) return aggregate
  return readAccountFile(dshHome, 'accounts.json', channels)
}
