import { writeFileSync } from 'node:fs'

import { CHANNELS } from '../src/channels.mjs'
import { renderSnapshotScript } from '../src/runtime-snapshot.mjs'
import { buildSnapshot } from '../src/snapshot.mjs'

const output = new URL('../page/snapshot.js', import.meta.url)
const snapshot = buildSnapshot({ channels: CHANNELS })
writeFileSync(output, renderSnapshotScript(snapshot))
