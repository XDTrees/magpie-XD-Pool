export function buildSnapshot({ channels, accounts = [], models = {} }) {
  const signedChannels = new Set(accounts.map(account => account.channelId))
  const rows = channels.map(channel => ({
    id: channel.id,
    displayName: channel.displayName,
    providerId: channel.providerId,
    signedIn: signedChannels.has(channel.id),
    source: signedChannels.has(channel.id) ? 'dsh-import' : 'none',
    modelCount: models[channel.id] || 0,
    quota: undefined,
    checkin: undefined,
    loginHint: channel.loginHint,
  }))

  return {
    at: Date.now(),
    channels: rows,
    summary: {
      total: rows.length,
      signedIn: rows.filter(row => row.signedIn).length,
      unsignedIn: rows.filter(row => !row.signedIn).length,
      models: rows.reduce((sum, row) => sum + row.modelCount, 0),
    },
  }
}
