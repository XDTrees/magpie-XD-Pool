import { readFile } from 'node:fs/promises'
import { join } from 'node:path'

export function parseAggregate(json, channels) {
  const rows = Array.isArray(json?.accounts) ? json.accounts : []
  const result = []
  for (const row of rows) {
    const channel = channels.find(item => item.dshChannelKeys.includes(row.provider))
    const access = row.credential?.accessToken || row.credential?.access
    if (!channel || typeof access !== 'string' || access === '') continue
    result.push({
      channelId: channel.id,
      providerId: channel.providerId,
      accountId: String(row.id || access),
      displayName: typeof row.displayName === 'string' ? row.displayName : channel.displayName,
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

export async function readDshAccounts(dshHome, channels) {
  try {
    const text = await readFile(join(dshHome, '.xdpool', 'aggregate.json'), 'utf8')
    return parseAggregate(JSON.parse(text), channels)
  } catch {
    return []
  }
}
