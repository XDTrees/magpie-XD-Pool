/**
 * Magpie binary path resolution for the loopback control service.
 *
 * Only global checkin (`magpie accounts checkin`) is executed by this package
 * (via `lib/control-service.mjs` with `execFile` and no shell). Unused dangerous
 * CLI wrappers (gateway keys, provider toggle, group routing, provider/model
 * tests, account refresh, etc.) and their parsers are intentionally not exported.
 */
import { existsSync } from 'node:fs'
import { dirname, join } from 'node:path'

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
