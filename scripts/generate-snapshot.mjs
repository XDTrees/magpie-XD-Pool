import { writeFileSync } from 'node:fs'

const output = new URL('../page/snapshot.js', import.meta.url)
const snapshot = { channels: [], summary: { total: 0, signedIn: 0, unsignedIn: 0, models: 0 } }
writeFileSync(output, `window.__XDPOOL_HUB_SNAPSHOT__ = ${JSON.stringify(snapshot)};\n`)
