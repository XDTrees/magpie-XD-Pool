/**
 * Magpie plugin entry. Import-safe: no server, file write or timer starts
 * until Magpie calls server(input, options) for the page service.
 */
import { homedir } from 'node:os'
import { join } from 'node:path'
import { startControlService } from './lib/control-service.mjs'

function dataDirOf(input) {
  const fromInput = input?.directory || input?.worktree
  if (typeof fromInput === 'string' && fromInput.trim() !== '') return fromInput
  if (typeof process.env.MAGPIE_CONFIG_DIR === 'string' && process.env.MAGPIE_CONFIG_DIR.trim() !== '') return process.env.MAGPIE_CONFIG_DIR
  return join(homedir(), '.config', 'magpie')
}

const plugin = {
  id: 'magpie-xdpool',
  async server(input = {}, options = {}) {
    const started = await startControlService({
      dataDir: dataDirOf(input),
      options,
      env: process.env,
    })
    return { ok: true, port: started.port, url: `http://127.0.0.1:${started.port}`, close: started.close }
  },
}

export default plugin
