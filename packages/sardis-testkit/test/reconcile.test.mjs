import assert from 'node:assert/strict'
import test from 'node:test'
import { reconcile } from '../dist/reconcile.js'

const payment = { id: 'p', orderId: 'o', merchant: 'M', currency: 'USD', minor: 0, kind: 'capture', receiptId: 'r' }
const refund = { ...payment, id: '__proto__', kind: 'refund', minor: Number.MAX_SAFE_INTEGER, receiptId: 'R' }
function codes(expected, observed) {
  const findings = reconcile({ expected, observed })
  assert.ok(findings.every(f => f.severity === 'error'))
  assert.doesNotMatch(JSON.stringify(findings), /private/)
  return findings.map(f => f.code)
}

test('matches exact IDs regardless of row order', () => {
  assert.deepEqual(codes([payment, refund], [refund, payment]), [])
  assert.deepEqual(codes([payment], []), ['missing_id'])
  assert.deepEqual(codes([], [refund]), ['extra_id'])
  assert.deepEqual(codes([payment], [{ ...payment, id: 'P' }]), ['extra_id', 'missing_id'])
})

test('reports each changed field without echoing values', () => {
  const changed = { ...refund, id: 'p', orderId: 'O', merchant: 'private', currency: 'usd' }
  assert.deepEqual(codes([payment], [changed]), [
    'order_mismatch', 'merchant_mismatch', 'currency_mismatch', 'amount_mismatch', 'kind_mismatch', 'receipt_mismatch',
  ])
})

test('detects repeated IDs and shared receipts on either side', () => {
  const pair = [payment, refund]
  const reused = [payment, { ...refund, receiptId: payment.receiptId }]
  const repeated = [...pair, payment]
  assert.deepEqual(codes(repeated, pair), ['duplicate_id'])
  assert.deepEqual(codes(pair, repeated), ['duplicate_id'])
  assert.deepEqual(codes(reused, pair), ['duplicate_receipt', 'receipt_mismatch'])
  assert.deepEqual(codes(pair, reused), ['duplicate_receipt', 'receipt_mismatch'])
})

test('rejects malformed input without reporting spurious missing payments', () => {
  for (const input of [null, [], {}, { expected: [], observed: [] }, { expected: [payment], observed: null },
    { expected: [payment], observed: [], extra: true }]) {
    assert.equal(reconcile(input)[0].code, 'invalid_input')
  }
  const bad = [null, [], {}, { ...payment, private: true }, { ...payment, kind: 'Capture' },
    ...Object.keys(payment).flatMap(k => [' ', undefined, null].map(v => ({ ...payment, [k]: v }))),
    ...[-1, 0.5, NaN, Infinity, '0', 2 ** 53].map(minor => ({ ...payment, minor }))]
  for (const row of bad) {
    assert.deepEqual(codes([row], [payment]), ['invalid_entry'])
    assert.deepEqual(codes([payment], [row]), ['invalid_entry'])
  }
})
