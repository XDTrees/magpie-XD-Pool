import { writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

import { CHANNELS } from '../src/channels.mjs'
import { readDshAccounts } from '../src/dsh-store.mjs'
import { readMagpieProviders } from '../src/magpie-providers.mjs'
import { renderSnapshotScript } from '../src/runtime-snapshot.mjs'
import { buildSnapshot } from '../src/snapshot.mjs'

const defaultOutput = fileURLToPath(new URL('../page/snapshot.js', import.meta.url))
const defaultMagpieConfigDir = join(homedir(), '.config', 'magpie')

export async function generateSnapshot({
  outputFile = defaultOutput,
  magpieConfigDir = defaultMagpieConfigDir,
  dshHome = process.env.XDPOOL_HOME || '',
} = {}) {
  const magpieProviders = readMagpieProviders(magpieConfigDir)
  const accounts = await readDshAccounts(dshHome, CHANNELS)
  const snapshot = buildSnapshot({ channels: CHANNELS, accounts, magpieProviders })
  writeFileSync(outputFile, renderSnapshotScript(snapshot))
  return snapshot
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  generateSnapshot().catch((error) => {
    console.error(error)
    process.exitCode = 1
  })
}
