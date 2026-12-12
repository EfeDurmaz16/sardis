import assert from 'node:assert/strict'
import { test } from 'node:test'
import { spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { auditOrders } from '../dist/index.js'

const good = { id: 'a', expected: 1, captures: 1 }
function codes(row) {
  return auditOrders({ orders: [{ ...good, ...row }] }).map(x => x.code)
}

test('checks each independent financial observation', () => {
  assert.deepEqual(codes({}), [])
  assert.deepEqual(codes({ expected: 2, captures: 2, receipts: 2, refunds: 1, expectedRefunds: 1 }), [])
  assert.deepEqual(codes({ expected: 0, captures: 0, receipts: 0 }), [])
  assert.deepEqual(codes({ expected: 0, captures: 1 }), ['duplicate_capture'])
  assert.deepEqual(codes({ captures: 0 }), ['missing_capture'])
  assert.deepEqual(codes({ captures: 2, receipts: 1, refunds: 1, fulfillments: 2,
    authorizations: 0, expectedAuthorizations: 1, capturedMinor: 10, expectedMinor: 5,
    attempts: 2, maxAttempts: 1 }), ['duplicate_capture','receipt_mismatch','refund_mismatch',
      'fulfillment_mismatch','authorization_mismatch','amount_mismatch','attempt_limit'])
})

test('optional inventory and receipt contract catch incomplete exports', () => {
  const input = { orders: [good], expectedIds: ['b'], requireReceipts: true }
  assert.deepEqual(auditOrders(input).map(x => x.code), ['extra_order','unobserved_receipts','missing_order'])
  assert.equal(auditOrders({ ...input, expectedIds: ['a','a'] })[0].code, 'invalid_input')
  assert.equal(auditOrders({ orders: [good, good] })[0].code, 'duplicate_id')
})

test('malformed counters and incomplete pairs cannot silently pass', () => {
  for (const row of [{ id: ' ' }, { captures: -1 }, { expected: 0.1 }, { captures: Infinity },
    { refunds: 2 ** 53 }, { attempts: 2 }, { expectedMinor: 1 }, { expectedRefunds: 1 },
    { expectedFulfillments: 1 }, { authorizations: 1 }, { capturedMinorr: 0 }]) {
    assert.deepEqual(codes(row), ['invalid_order'])
  }
})

test('CLI distinguishes success, findings and invalid input on stdin', () => {
  const cli = fileURLToPath(new URL('../dist/cli.js', import.meta.url))
  const decision = outcome => [{ id: 'item', outcome }]
  for (const [cmd, data, status] of [
    ['audit', { orders: [good] }, 0], ['audit', { orders: [] }, 2],
    ['audit', { orders: [{ ...good, captures: 2 }] }, 1],
    ['diff', { before: decision('allow'), after: decision('deny') }, 0],
    ['diff', { before: decision('deny'), after: decision('allow') }, 1],
    ['diff', { before: [], after: [] }, 2], ['oops', {}, 2],
  ]) {
    const result = spawnSync(process.execPath, [cli, cmd, '-'], { input: JSON.stringify(data), encoding: 'utf8' })
    assert.equal(result.status, status, result.stderr)
    if (cmd !== 'oops') assert.equal(JSON.parse(result.stdout).ok, status === 0)
  }
  assert.equal(spawnSync(process.execPath, [cli, 'audit', '-'], { input: '{' }).status, 2)
})

test('compares business state independently of the payment count', () => {
  assert.deepEqual(codes({ status: 'paid', expectedStatus: 'open' }), ['status_mismatch'])
  assert.deepEqual(codes({ status: 'open', expectedStatus: 'open' }), [])
  assert.deepEqual(codes({ status: 'paid' }), ['invalid_order'])
})
