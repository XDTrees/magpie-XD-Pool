import { readFileSync } from 'node:fs'
import { join } from 'node:path'

export function readMagpieProviders(configDir) {
  try {
    const raw = JSON.parse(readFileSync(join(configDir, 'plugin-providers.json'), 'utf8'))
    if (!Array.isArray(raw)) return []
    return raw
      .filter(provider => provider && provider.id)
      .map(provider => ({
        id: provider.id,
        name: provider.name || provider.id,
        signedIn: Boolean(provider.signedIn),
        accountCount: Array.isArray(provider.accounts) ? provider.accounts.length : 0,
        modelCount: provider.models && typeof provider.models === 'object' ? Object.keys(provider.models).length : 0,
      }))
  } catch {
    return []
  }
}
