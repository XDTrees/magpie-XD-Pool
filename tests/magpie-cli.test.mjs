import { test } from 'node:test'
import assert from 'node:assert/strict'
import { resolveMagpieBin } from '../lib/magpie-cli.mjs'

test('falls back to a PATH lookup without machine-specific paths', () => {
  const bin = resolveMagpieBin({ env: {} })
  assert.equal(bin, process.platform === 'win32' ? 'magpie.exe' : 'magpie')
  assert.equal(/[A-Za-z]:[\\/]/u.test(bin), false)
})

test('honors the MAGPIE_BIN override', () => {
  const bin = resolveMagpieBin({ env: { MAGPIE_BIN: process.execPath } })
  assert.equal(bin, process.execPath)
})
