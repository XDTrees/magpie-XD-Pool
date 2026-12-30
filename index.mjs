/**
 * Magpie plugin entry (`default { id, server }`, confirmed by Step 0).
 * Import-safe: no listener, timer or file write until `server(input, options)` runs.
 * Never imports `node:http` directly — server wiring lives in `lib/control-service.mjs`.
 */
import { homedir } from 'node:os'
import { join } from 'node:path'
import { startControlService } from './lib/control-service.mjs'

/**
 * Explicit, flat plugin-owned data root (handler writes pairing.json / last-good.json
 * directly into it, never under an extra `magpie-xdpool/` child). NEVER uses
 * input.directory / input.worktree as data root nor any guessed input.dataDir.
 */
export function dataDirOf(input = {}, options = {}, env = process.env) {
  if (typeof options.dataDir === 'string' && options.dataDir.trim() !== '') return options.dataDir.trim()
  if (typeof env.XDPOOL_BRIDGE_DATA_DIR === 'string' && env.XDPOOL_BRIDGE_DATA_DIR.trim() !== '') return env.XDPOOL_BRIDGE_DATA_DIR.trim()
  if (typeof env.LOCALAPPDATA === 'string' && env.LOCALAPPDATA.trim() !== '') {
    return join(env.LOCALAPPDATA, 'magpie-xdpool-bridge')
  }
  return join(homedir(), '.local', 'share', 'magpie-xdpool-bridge')
}

const plugin = {
  id: 'magpie-xdpool',
  async server(input = {}, options = {}) {
    const started = await startControlService({
      dataDir: dataDirOf(input, options),
      // Read-only legacy migration source (`<input.directory>/magpie-xdpool/pairing.json`);
      // never used as a write root.
      inputDirectory: typeof input?.directory === 'string' && input.directory.trim() !== '' ? input.directory : undefined,
      options,
      env: process.env,
      port: options.port,
      host: '127.0.0.1',
    })
    return { ok: true, port: started.port, url: `http://127.0.0.1:${started.port}`, close: started.close }
  },
}

export default plugin
