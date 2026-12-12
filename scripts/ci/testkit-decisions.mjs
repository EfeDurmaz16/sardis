// A pull request cannot change its own baseline by editing the vector file.
import { execFileSync } from 'node:child_process'
import { readFileSync, writeFileSync } from 'node:fs'
import { simulateSpend } from '../../packages/sardis-reference/dist/index.js'

const file = 'packages/sardis-reference/__tests__/vectors/policy-decisions.json'
const base = process.env.TESTKIT_BASE_SHA
if (base && !/^[a-f0-9]{40}$/.test(base)) throw new Error('Invalid base revision')
const source = base
  ? execFileSync('git', ['show', base + ':' + file], { encoding: 'utf8' })
  : readFileSync(file, 'utf8')
const vectors = JSON.parse(source, (key, value) => key === 'minor' ? BigInt(value) : value)
const before = vectors.map(({ name, expected }) => ({ id: name, ...expected }))
const after = vectors.map(({ name, policy, spend, now }) => {
  const { outcome, reason } = simulateSpend(policy, spend, { now })
  return { id: name, outcome, reason }
})
writeFileSync('testkit-decisions.json', JSON.stringify({ before, after }))
console.log(`Compared ${vectors.length} cases against ${base || 'checked-in expectations'}.`)
