import type { Finding } from './types.js'

const strings = ['id', 'orderId', 'merchant', 'currency', 'receiptId'] as const
type Entry = Record<typeof strings[number], string> & { minor: number, kind: 'capture' | 'refund' }
const checks = {
  orderId: 'order_mismatch', merchant: 'merchant_mismatch', currency: 'currency_mismatch',
  minor: 'amount_mismatch', kind: 'kind_mismatch', receiptId: 'receipt_mismatch',
} satisfies Record<Exclude<keyof Entry, 'id'>, string>

function record(x: unknown): x is Record<string, unknown> {
  return typeof x === 'object' && x !== null && !Array.isArray(x)
}

function isEntry(x: unknown): x is Entry {
  return record(x) && Object.keys(x).length === strings.length + 2
    && strings.every(k => Object.hasOwn(x, k) && typeof x[k] === 'string' && x[k].trim() !== '')
    && Object.hasOwn(x, 'minor') && typeof x.minor === 'number' && Number.isSafeInteger(x.minor) && x.minor >= 0
    && Object.hasOwn(x, 'kind') && (x.kind === 'capture' || x.kind === 'refund')
}

function error(id: string, code: string, message: string): Finding {
  return { id, code, message, severity: 'error' }
}

export function reconcile(input: unknown): Finding[] {
  if (!record(input) || Object.keys(input).length !== 2
    || !Object.hasOwn(input, 'expected') || !Array.isArray(input.expected)
    || !Object.hasOwn(input, 'observed') || !Array.isArray(input.observed)
    || !(input.expected.length || input.observed.length)) {
    return [error('input', 'invalid_input', 'Provide expected and observed arrays with at least one entry.')]
  }
  const findings: Finding[] = []
  const duplicates = new Set<string>()
  function index(rows: unknown[], side: string) {
    const entries = new Map<string, Entry>()
    const owners = new Map<string, string>()
    for (const [i, row] of rows.entries()) {
      if (!isEntry(row)) {
        findings.push(error(`${side}[${i}]`, 'invalid_entry', 'Invalid payment entry.'))
        continue
      }
      const { id, receiptId } = row
      if (entries.has(id)) duplicates.add(id)
      entries.set(id, row)
      const owner = owners.get(receiptId)
      if (owner !== undefined && owner !== id) {
        findings.push(error(id, 'duplicate_receipt', `Receipt reused in ${side}.`))
      } else owners.set(receiptId, id)
    }
    return entries
  }
  const expected = index(input.expected, 'expected')
  const observed = index(input.observed, 'observed')
  for (const id of duplicates) findings.push(error(id, 'duplicate_id', 'Repeated payment ID.'))
  if (findings.some(f => f.code === 'invalid_entry')) return findings

  for (const id of [...new Set([...expected.keys(), ...observed.keys()])].sort()) {
    if (duplicates.has(id)) continue
    const a = expected.get(id)
    const b = observed.get(id)
    if (!a) findings.push(error(id, 'extra_id', 'Unexpected payment.'))
    else if (!b) findings.push(error(id, 'missing_id', 'Payment absent from observed entries.'))
    else {
      for (const key of Object.keys(checks) as (keyof typeof checks)[]) {
        if (a[key] !== b[key]) findings.push(error(id, checks[key], `Different ${key}.`))
      }
    }
  }
  return findings
}
