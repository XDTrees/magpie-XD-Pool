import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'

import { generateSnapshot } from '../scripts/generate-snapshot.mjs'

test('生成快照时读取本机 Magpie provider 列表', () => {
  const magpieConfigDir = mkdtempSync(join(tmpdir(), 'magpie-config-'))
  const outputFile = join(mkdtempSync(join(tmpdir(), 'snapshot-')), 'snapshot.js')
  writeFileSync(join(magpieConfigDir, 'plugin-providers.json'), JSON.stringify([
    { id: 'workbuddy', name: 'WorkBuddy', signedIn: true, api: 'SECRET_API' },
    { id: 'zcode', name: 'ZCode', signedIn: true },
  ]))

  generateSnapshot({ magpieConfigDir, outputFile })

  const code = readFileSync(outputFile, 'utf8')
  const snapshot = JSON.parse(code.replace(/^window\.__XDPOOL_HUB_SNAPSHOT__\s*=\s*/, '').replace(/;\s*$/, ''))
  assert.equal(snapshot.summary.magpieProviders, 2)
  assert.ok(snapshot.providerChoices.some(item => item.id === 'zcode' && item.source === 'magpie'))
  assert.doesNotMatch(code, /SECRET_API/)
})
