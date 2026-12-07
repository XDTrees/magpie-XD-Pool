export function redactAccount(value) {
  const text = String(value || '')
  if (text.includes('@')) {
    const [name, domain] = text.split('@')
    const suffix = domain.split('.').at(-1) || ''
    return `${name.slice(0, 2)}***${suffix}`
  }
  if (text.length <= 6) return text
  return `${text.slice(0, 3)}***${text.slice(-2)}`
}

export function toAccountDetail(row) {
  return {
    id: String(row.accountId || ''),
    channelId: row.channelId,
    displayName: row.displayName || row.channelId,
    maskedAccount: redactAccount(row.accountId),
    status: row.status || 'unknown',
    source: row.source || 'dsh',
    importedToMagpie: Boolean(row.importedToMagpie),
    modelCount: Number(row.modelCount || 0),
    quotaText: row.quotaText || undefined,
    expiresAt: row.expiresAt || undefined,
    note: row.note || undefined,
  }
}
