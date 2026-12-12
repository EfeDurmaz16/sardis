import { isDeepStrictEqual } from 'node:util'
import { auditOrders } from './audit.js'
import { snapshot } from './snapshot.js'
import type { Finding, Order } from './types.js'

function record(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function count(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0
}

function id(value: unknown): value is string {
  return typeof value === 'string' && value.length > 0 && value.trim() === value
}

function currency(value: unknown): value is string {
  return typeof value === 'string' && /^[a-z]{3}$/.test(value)
}

function error(code: string, id: string, message: string): Finding {
  return { code, id, message, severity: 'error' }
}

type Observed = Order & { capturedMinor: number }

/** Audit gross captures per distinct Charge, never individual multicapture events. */
export function auditStripe(input: unknown): Finding[] {
  try {
    input = snapshot(input)
  } catch {
    return [error('invalid_input', 'input', 'Expected plain Stripe snapshot data.')]
  }
  // has_more alone cannot distinguish a complete export from its final page.
  if (!record(input) || Object.keys(input).length !== 3 || input.complete !== true
    || !Array.isArray(input.expected) || !input.expected.length || !record(input.charges)
    || input.charges.object !== 'list' || input.charges.url !== '/v1/charges'
    || input.charges.has_more !== false || !Array.isArray(input.charges.data)) {
    return [error('invalid_input', 'input', 'Provide expectations and a complete Stripe Charge list.')]
  }
  const orders = new Map<string, { currency: string, order: Observed }>()
  for (const [i, row] of input.expected.entries()) {
    if (!record(row) || Object.keys(row).length !== 4 || !id(row.id)
      || !count(row.expected) || !count(row.expectedMinor) || !currency(row.currency)) {
      return [error('invalid_order', `expected[${i}]`, 'Check order ID, capture count, amount and lowercase currency.')]
    }
    if (orders.has(row.id)) return [error('duplicate_id', row.id, 'Repeated order expectation.')]
    orders.set(row.id, {
      currency: row.currency,
      order: { id: row.id, expected: row.expected, expectedMinor: row.expectedMinor, captures: 0, capturedMinor: 0 },
    })
  }

  const seen = new Map<string, unknown>()
  const findings: Finding[] = []
  for (const [i, charge] of input.charges.data.entries()) {
    const path = `charges.data[${i}]`
    if (!record(charge) || charge.object !== 'charge' || !id(charge.id)
      || charge.livemode !== false || !record(charge.metadata) || !id(charge.metadata.order_id)
      || !currency(charge.currency) || !count(charge.amount_captured)
      || (charge.status !== 'succeeded' && charge.status !== 'failed')
      || charge.captured !== (charge.amount_captured > 0)
      || (charge.captured && charge.status !== 'succeeded')) {
      return [error('invalid_charge', path, 'Expected a test Charge with unambiguous capture state and metadata.order_id.')]
    }
    if (seen.has(charge.id)) {
      if (!isDeepStrictEqual(seen.get(charge.id), charge)) {
        return [error('invalid_charge', path, 'Conflicting snapshots for the same Charge ID.')]
      }
      continue
    }
    seen.set(charge.id, charge)
    const match = orders.get(charge.metadata.order_id)
    if (!match) {
      findings.push(error('extra_order', path, 'Charge references an unexpected order.'))
    } else if (charge.currency !== match.currency) {
      findings.push(error('currency_mismatch', match.order.id, 'Unexpected Charge currency.'))
    } else if (charge.captured) {
      match.order.captures++
      match.order.capturedMinor += charge.amount_captured
      if (!Number.isSafeInteger(match.order.capturedMinor)) {
        return [error('invalid_charge', path, 'Captured total exceeds safe integer range.')]
      }
    }
  }
  return findings.concat(auditOrders({ orders: Array.from(orders.values(), row => row.order) }))
}
