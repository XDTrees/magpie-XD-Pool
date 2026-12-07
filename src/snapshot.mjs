import { toAccountDetail } from './account-details.mjs'
import { buildProviderChoices } from './provider-choices.mjs'

export function buildSnapshot({ channels, accounts = [], models = {}, magpieProviders = [] }) {
  const signedChannels = new Set(accounts.map(account => account.channelId))
  const rows = channels.map(channel => ({
    id: channel.id,
    displayName: channel.displayName,
    providerId: channel.providerId,
    signedIn: signedChannels.has(channel.id),
    source: signedChannels.has(channel.id) ? 'dsh-import' : 'none',
    accountCount: accounts.filter(account => account.channelId === channel.id).length,
    modelCount: models[channel.id] || 0,
    quota: undefined,
    checkin: undefined,
    loginHint: channel.loginHint,
  }))

  return {
    at: Date.now(),
    summary: {
      total: rows.length,
      signedIn: rows.filter(row => row.signedIn).length,
      unsignedIn: rows.filter(row => !row.signedIn).length,
      models: rows.reduce((sum, row) => sum + row.modelCount, 0),
      channels: rows.length,
      accounts: accounts.length,
      magpieProviders: magpieProviders.length,
      imported: accounts.filter(account => account.importedToMagpie).length,
    },
    channels: rows,
    accounts: accounts.map(toAccountDetail),
    providerChoices: buildProviderChoices({ channels, magpieProviders }),
  }
}
