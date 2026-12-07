export async function importAccounts(input, accounts) {
  const set = input?.client?.auth?.set
  const result = { imported: 0, skipped: 0, failed: 0 }
  if (typeof set !== 'function') {
    result.skipped = accounts.length
    return result
  }

  for (const account of accounts) {
    try {
      await set({
        path: { id: account.providerId },
        body: {
          type: 'oauth',
          accountId: account.accountId,
          access: account.access,
          ...(account.refresh ? { refresh: account.refresh } : {}),
          ...(account.expires ? { expires: account.expires } : {}),
          channel: account.channelId,
          name: account.displayName || account.channelId,
        },
      })
      result.imported += 1
    } catch {
      result.failed += 1
    }
  }
  return result
}
