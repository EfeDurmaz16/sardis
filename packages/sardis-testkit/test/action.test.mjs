import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import test from 'node:test'

const action = fileURLToPath(new URL('../dist/action.js', import.meta.url))
const cli = fileURLToPath(new URL('../dist/cli.js', import.meta.url))
const privateId = 'sensitive-id\n::error::injected'
function check(t, mode, input, expectedCode, file = 'data.json') {
  const dir = mkdtempSync(join(tmpdir(), 'testkit-action-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const summary = join(dir, 'summary')
  const output = join(dir, 'output')
  writeFileSync(join(dir, 'data.json'), JSON.stringify(input))
  const result = spawnSync(process.execPath, [action], { encoding: 'utf8', cwd: dir, env: {
    INPUT_MODE: mode, INPUT_FILE: file, GITHUB_WORKSPACE: dir,
    GITHUB_STEP_SUMMARY: summary, GITHUB_OUTPUT: output,
  } })
  assert.equal(result.status, expectedCode, result.stderr)
  const text = readFileSync(summary, 'utf8')
  assert.doesNotMatch(text + result.stdout + result.stderr, /sensitive-id|injected/)
  if (file === 'data.json') {
    const run = spawnSync(process.execPath, [cli, mode, file], { cwd: dir, encoding: 'utf8' })
    assert.equal(run.status, expectedCode)
  }
  return { text, outputs: () => readFileSync(output, 'utf8') }
}

test('policy regression fails the job with aggregate counts only', t => {
  const decision = outcome => [{ id: privateId, outcome }]
  const failed = check(t, 'diff', { before: decision('deny'), after: decision('allow') }, 1)
  assert.match(failed.text, /permission_widened/)
  assert.equal(failed.outputs(), 'errors=1\nchanges=0\n')
  const passed = check(t, 'diff', { before: decision('allow'), after: decision('deny') }, 0)
  assert.equal(passed.outputs(), 'errors=0\nchanges=1\n')
})

test('Stripe and Postgres checks work through both the CLI and action', t => {
  const charge = { object: 'charge', id: 'ch_1', livemode: false, captured: true,
    currency: 'usd', amount_captured: 499, metadata: { order_id: privateId + 'A' }, status: 'succeeded' }
  const stripe = { complete: true, expected: [{ id: privateId + 'A', expected: 1, expectedMinor: 499, currency: 'usd' }],
    charges: { object: 'list', url: '/v1/charges', has_more: false, data: [charge] } }
  check(t, 'stripe', stripe, 0)
  stripe.charges.data.push({ ...charge, id: 'ch_2' })
  assert.match(check(t, 'stripe', stripe, 1).text, /duplicate_capture/)
  const entry = { id: privateId, order_id: 'A', merchant: 'shop', currency: 'USD',
    minor: '499', kind: 'capture', receipt_id: 'r1', side: 'expected' }
  check(t, 'postgres', [entry, { ...entry, side: 'observed' }], 0)
  assert.match(check(t, 'postgres', [entry], 1).text, /missing_id/)
})

test('invalid mode, incomplete data and paths outside workspace fail closed', t => {
  check(t, 'toString', {}, 2)
  check(t, 'stripe', {}, 2)
  check(t, 'audit', {}, 2, '../data.json')
  check(t, 'audit', {}, 2, action)
})
