import assert from 'node:assert/strict'
import { test } from 'node:test'
import { auditStripe } from '../dist/stripe.js'

const order = { id: 'A', expected: 1, expectedMinor: 499, currency: 'usd' }
const charge = {
  object: 'charge', id: 'ch_1', livemode: false, status: 'succeeded', captured: true,
  amount: 500, amount_captured: 499, currency: 'usd', metadata: { order_id: 'A' },
}
function fixture(data = [charge], expected = [order]) {
  return { complete: true, expected, charges: { object: 'list', url: '/v1/charges', has_more: false, data } }
}
function codes(input) {
  return auditStripe(input).map(f => f.code)
}

test('counts gross captured minor units once per distinct Charge, including refunded charges', () => {
  const refunded = { ...charge, refunded: true, amount_refunded: 499 }
  const auth = { ...charge, id: 'ch_auth', captured: false, amount_captured: 0 }
  const failed = { ...auth, id: 'ch_failed', status: 'failed' }
  assert.deepEqual(auditStripe(fixture([refunded, structuredClone(refunded), auth, failed])), [])
  assert.deepEqual(codes(fixture([auth, failed])), ['missing_capture', 'amount_mismatch'])
  assert.deepEqual(codes(fixture([charge, { ...charge, id: 'ch_2' }])), ['duplicate_capture', 'amount_mismatch'])
  assert.deepEqual(codes(fixture([{ ...charge, amount_captured: 500 }])), ['amount_mismatch'])
})

test('links each Charge to an independent order and currency', () => {
  const second = { ...order, id: 'B', currency: 'jpy' }
  const other = { ...charge, id: 'ch_2', metadata: { order_id: 'B' }, currency: 'jpy' }
  assert.deepEqual(auditStripe(fixture([other, charge], [order, second])), [])
  assert.deepEqual(codes(fixture([charge, other])), ['extra_order'])
  assert.deepEqual(codes(fixture([charge], [order, second])), ['missing_capture', 'amount_mismatch'])
  assert.ok(codes(fixture([{ ...charge, currency: 'eur' }])).includes('currency_mismatch'))
  assert.deepEqual(auditStripe(fixture([], [{ ...order, expected: 0, expectedMinor: 0 }])), [])
})

test('rejects incomplete exports and invalid expectations', () => {
  const input = fixture()
  for (const invalid of [null, {}, { ...input, complete: false }, { ...input, expected: [] },
    { expected: input.expected, charges: input.charges }, { ...input, extra: true }]) {
    assert.deepEqual(codes(invalid), ['invalid_input'])
  }
  for (const override of [{ has_more: true }, { has_more: undefined }, { url: '/v1/refunds' },
    { object: 'event' }, { data: null }]) {
    assert.deepEqual(codes({ ...input, charges: { ...input.charges, ...override } }), ['invalid_input'])
  }
  for (const override of [{ id: ' ' }, { currency: 'USD' }, { expectedMinor: 0.1 }, { expected: -1 }, { captures: 1 }]) {
    assert.deepEqual(codes(fixture([], [{ ...order, ...override }])), ['invalid_order'])
  }
  assert.deepEqual(codes(fixture([], [order, order])), ['duplicate_id'])
})

test('fails closed on live, ambiguous, malformed or contradictory observations', () => {
  for (const override of [{ livemode: true }, { livemode: undefined }, { metadata: {} }, { id: '' },
    { object: 'payment_intent' }, { currency: 'USD' }, { status: 'pending' }, { status: 'failed' },
    { captured: false }, { amount_captured: 0 }, { amount_captured: -1 }, { amount_captured: 1.2 },
    { amount_captured: Number.MAX_SAFE_INTEGER + 1 }]) {
    assert.deepEqual(codes(fixture([{ ...charge, ...override }])), ['invalid_charge'])
  }
  for (const override of [{ amount_captured: 500 }, { metadata: { order_id: 'B' } }, { refunded: true }]) {
    assert.deepEqual(codes(fixture([charge, { ...charge, ...override }])), ['invalid_charge'])
  }
  assert.deepEqual(codes(fixture([charge, { ...charge, id: 'ch_2', amount_captured: Number.MAX_SAFE_INTEGER }])), ['invalid_charge'])
})
