import { writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

import { CHANNELS } from '../src/channels.mjs'
import { readMagpieProviders } from '../src/magpie-providers.mjs'
import { renderSnapshotScript } from '../src/runtime-snapshot.mjs'
import { buildSnapshot } from '../src/snapshot.mjs'

const defaultOutput = fileURLToPath(new URL('../page/snapshot.js', import.meta.url))
const defaultMagpieConfigDir = join(homedir(), '.config', 'magpie')

export function generateSnapshot({
  outputFile = defaultOutput,
  magpieConfigDir = defaultMagpieConfigDir,
} = {}) {
  const magpieProviders = readMagpieProviders(magpieConfigDir)
  const snapshot = buildSnapshot({ channels: CHANNELS, magpieProviders })
  writeFileSync(outputFile, renderSnapshotScript(snapshot))
  return snapshot
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  generateSnapshot()
}
