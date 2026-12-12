import type { Finding, Order } from './types.js'

const counters = [
  'expected', 'captures', 'receipts', 'refunds', 'expectedRefunds', 'fulfillments',
  'expectedFulfillments', 'authorizations', 'expectedAuthorizations', 'attempts',
  'maxAttempts', 'expectedMinor', 'capturedMinor',
] as const satisfies readonly (keyof Order)[]

function record(x: unknown): x is Record<string, unknown> {
  return typeof x === 'object' && x !== null && !Array.isArray(x)
}

function isOrder(x: unknown): x is Order {
  if (!record(x) || !Object.hasOwn(x, 'id') || typeof x.id !== 'string' || !x.id.trim()) return false
  if (!Object.hasOwn(x, 'captures') || !Object.hasOwn(x, 'expected')) return false
  if (Object.keys(x).some(k => !['id', 'status', 'expectedStatus'].includes(k) && !counters.some(name => name === k))) return false
  if ('status' in x || 'expectedStatus' in x) {
    for (const field of ['status', 'expectedStatus']) {
      if (!Object.hasOwn(x, field) || typeof x[field] !== 'string' || !x[field].trim()) return false
    }
  }
  for (const key of counters) {
    if (!(key in x)) continue
    const n = x[key]
    if (!Object.hasOwn(x, key) || typeof n !== 'number' || !Number.isSafeInteger(n) || n < 0) return false
  }
  return ('attempts' in x) === ('maxAttempts' in x)
    && ('authorizations' in x) === ('expectedAuthorizations' in x)
    && ('capturedMinor' in x) === ('expectedMinor' in x)
    && (!('expectedRefunds' in x) || 'refunds' in x)
    && (!('expectedFulfillments' in x) || 'fulfillments' in x)
}

export function auditOrders(input: unknown): Finding[] {
  if (!record(input) || !Object.hasOwn(input, 'orders') || !Array.isArray(input.orders)
    || !input.orders.length || Object.keys(input).some(k => !['orders', 'expectedIds', 'requireReceipts'].includes(k))
    || ('requireReceipts' in input && typeof input.requireReceipts !== 'boolean')) {
    return [{ code: 'invalid_input', severity: 'error', id: 'input', message: 'Expected a nonempty orders array.' }]
  }
  const inventory = new Set<string>()
  if ('expectedIds' in input) {
    const list: unknown = input.expectedIds
    if (!Array.isArray(list) || !list.length || list.some(id => typeof id !== 'string' || !id.trim())
      || new Set(list).size !== list.length) {
      return [{ code: 'invalid_input', severity: 'error', id: 'input', message: 'Provide distinct expected IDs.' }]
    }
    for (const id of list) inventory.add(id)
  }
  const issues: Finding[] = []
  const ids = new Set<string>()
  for (const [i, row] of input.orders.entries()) {
    if (!isOrder(row)) {
      issues.push({ code: 'invalid_order', severity: 'error', id: `orders[${i}]`, message: 'Check the ID, nonnegative integer counters and expected/observed pairs.' })
      continue
    }
    const { id, captures, expected } = row
    const fail = (code: string, message: string) => issues.push({ id, severity: 'error', code, message })
    if (ids.has(id)) fail('duplicate_id', 'Repeated order ID.')
    ids.add(id)
    if (inventory.size && !inventory.has(id)) fail('extra_order', 'Unexpected order.')
    if (input.requireReceipts && row.receipts === undefined) fail('unobserved_receipts', 'Missing receipt count.')
    const check = (code: string, actual: number | undefined, target: number | undefined) => {
      if (actual !== undefined && actual !== target) fail(code, `Expected ${target}, observed ${actual}.`)
    }
    check(captures > expected ? 'duplicate_capture' : 'missing_capture', captures, expected)
    if (row.status !== row.expectedStatus) fail('status_mismatch', 'Unexpected final business state.')
    check('receipt_mismatch', row.receipts, captures)
    check('refund_mismatch', row.refunds, row.expectedRefunds ?? 0)
    check('fulfillment_mismatch', row.fulfillments, row.expectedFulfillments ?? expected)
    check('authorization_mismatch', row.authorizations, row.expectedAuthorizations)
    check('amount_mismatch', row.capturedMinor, row.expectedMinor)
    if (row.attempts !== undefined && row.maxAttempts !== undefined && row.attempts > row.maxAttempts) {
      fail('attempt_limit', `Allowed at most ${row.maxAttempts}, observed ${row.attempts}.`)
    }
  }
  for (const id of inventory) {
    if (!ids.has(id)) issues.push({ id, code: 'missing_order', severity: 'error', message: 'No observations for expected order.' })
  }
  return issues
}
