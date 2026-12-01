#!/usr/bin/env node
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const pkg = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8'))
const minimum = JSON.parse(fs.readFileSync(path.join(root, 'config/dsh-compatibility.json'), 'utf8'))
const imSource = fs.readFileSync(path.join(root, 'src/main/services/dsh/im-url.ts'), 'utf8')
const imVersion = /export const DSH_IM_VERSION = '([^']+)'/.exec(imSource)?.[1]
const dshVersion = pkg.dependencies['@deepseek-ai/dsh-sdk-client']

function parse(version) {
  const match = /^(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z.-]+))?$/.exec(version)
  if (!match) throw new Error(`Unsupported version: ${version}`)
  return {
    core: match.slice(1, 4).map(Number),
    pre: match[4] ? match[4].split('.').map((part) => (/^\d+$/.test(part) ? Number(part) : part)) : null,
  }
}

function comparePart(a, b) {
  if (typeof a === 'number' && typeof b === 'number') return a - b
  if (typeof a === 'number') return -1
  if (typeof b === 'number') return 1
  return a.localeCompare(b)
}

function compare(a, b) {
  for (let i = 0; i < 3; i++) {
    const diff = a.core[i] - b.core[i]
    if (diff) return diff
  }
  if (!a.pre && !b.pre) return 0
  if (!a.pre) return 1
  if (!b.pre) return -1
  for (let i = 0; i < Math.max(a.pre.length, b.pre.length); i++) {
    const diff = comparePart(a.pre[i] ?? 0, b.pre[i] ?? 0)
    if (diff) return diff
  }
  return 0
}

const rows = [
  ['app', pkg.version, minimum.minimumAppVersion],
  ['dsh', dshVersion, minimum.minimumDshVersion],
  ['dsh-im', imVersion, minimum.minimumDshImVersion],
]
let failed = false
for (const [name, actual, min] of rows) {
  if (!actual) {
    console.error(`[dsh-compat] ✗ ${name}: version not found`)
    failed = true
    continue
  }
  if (compare(parse(actual), parse(min)) < 0) {
    console.error(`[dsh-compat] ✗ ${name} ${actual} < minimum ${min}`)
    failed = true
  } else {
    console.log(`[dsh-compat] ✓ ${name} ${actual} >= ${min}`)
  }
}
if (failed) process.exit(1)
console.log('[dsh-compat] PASS')
