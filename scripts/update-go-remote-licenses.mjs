// Regenerate the upstream license bundle for server/go.mod dependencies.
// Trailing whitespace is normalized so the generated bundle passes git diff --check.
// Run after changing Go dependencies, then update the pinned hash in scripts/lib/repo-notices.mjs.
import { execFileSync } from 'node:child_process'
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const mod = readFileSync(join(ROOT, 'server/go.mod'), 'utf8')
const cache = execFileSync('go', ['env', 'GOMODCACHE'], { encoding: 'utf8' }).trim()
const entries = []
for (const line of mod.split(/\r?\n/)) {
  const match = /^\s*([^\s]+)\s+(v[^\s]+)/.exec(line)
  if (match) entries.push([match[1], match[2]])
}

const chunks = [
  'Education Advisor remote-access Go dependencies',
  'Generated from server/go.mod; each module license follows its heading.',
  '',
]
for (const [name, version] of entries) {
  const dir = join(cache, `${name}@${version}`)
  const license = ['LICENSE', 'LICENSE.txt', 'LICENSE.md']
    .map((file) => join(dir, file))
    .find((file) => existsSync(file))
  if (!license) throw new Error(`Missing license for ${name}@${version}`)
  const text = readFileSync(license, 'utf8')
    .split(/\r?\n/)
    .map((line) => line.replace(/[ \t]+$/, ''))
    .join('\n')
    .trim()
  chunks.push('='.repeat(78), `${name} ${version}`, '='.repeat(78), text, '')
}

const out = join(ROOT, 'THIRD-PARTY-LICENSES/go/REMOTE_ACCESS_LICENSES.txt')
mkdirSync(dirname(out), { recursive: true })
writeFileSync(out, `${chunks.join('\n').trimEnd()}\n`)
console.log(`Wrote ${entries.length} module licenses to ${out}`)
