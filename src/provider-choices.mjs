function keyOf(value) {
  return String(value || '').toLowerCase().replace(/[^a-z0-9一-龥]+/g, '')
}

export function buildProviderChoices({ channels, magpieProviders = [] }) {
  const result = []
  const byKey = new Map()

  for (const provider of magpieProviders) {
    const item = {
      id: provider.id,
      displayName: provider.name || provider.id,
      source: 'magpie',
      providerId: provider.id,
      signedIn: Boolean(provider.signedIn),
      searchText: `${provider.id} ${provider.name || ''}`,
      canOpenInMagpie: true,
      loginHint: `magpie plugin login ${provider.id}`,
    }
    result.push(item)
    byKey.set(keyOf(provider.id), item)
  }

  for (const channel of channels) {
    const nativeId = channel.magpieNativeProvider || channel.providerId
    const nativeKey = keyOf(nativeId)
    const existing = byKey.get(nativeKey)
    if (existing) {
      existing.source = 'both'
      existing.searchText += ` ${channel.providerId} ${channel.displayName} ${(channel.searchAliases || []).join(' ')}`
      continue
    }
    const item = {
      id: channel.providerId,
      displayName: channel.displayName,
      source: 'xdpool',
      providerId: channel.providerId,
      signedIn: false,
      searchText: `${channel.providerId} ${channel.displayName} ${(channel.searchAliases || []).join(' ')}`,
      canOpenInMagpie: true,
      loginHint: `magpie plugin login ${channel.providerId}`,
    }
    result.push(item)
    byKey.set(nativeKey, item)
  }

  return result
}
