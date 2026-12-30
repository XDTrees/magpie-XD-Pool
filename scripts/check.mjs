import { readdirSync, statSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { join } from 'node:path'
import { execFileSync } from 'node:child_process'

const root = fileURLToPath(new URL('..', import.meta.url))
const IGNORED_DIRS = new Set(['node_modules', '.git', '.pnpm-store', 'coverage', 'dist'])
const files = []

function walk(dir) {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    if (entry.isDirectory()) {
      if (!IGNORED_DIRS.has(entry.name)) walk(join(dir, entry.name))
      continue
    }
    if (entry.isFile() && /\.(?:mjs|js|cjs)$/u.test(entry.name)) files.push(join(dir, entry.name))
  }
}

walk(root)
for (const file of files) execFileSync(process.execPath, ['--check', file], { stdio: 'inherit' })
console.log(`checked ${files.length} files (ignored node_modules/, .git/)`)
