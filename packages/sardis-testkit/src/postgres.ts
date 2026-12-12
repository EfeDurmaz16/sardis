import { reconcile } from './reconcile.js'
import type { Finding } from './types.js'

// Read both views in one snapshot, preserving duplicates and exact bigint text.
export const POSTGRES_LEDGER_SQL = `
SELECT 'expected' AS side, id, order_id, merchant, currency, minor::text AS minor, kind, receipt_id
FROM sardis_testkit.expected
UNION ALL
SELECT 'observed' AS side, id, order_id, merchant, currency, minor::text AS minor, kind, receipt_id
FROM sardis_testkit.observed
ORDER BY side, id, receipt_id`

const columns = ['side', 'id', 'order_id', 'merchant', 'currency', 'minor', 'kind', 'receipt_id']

function isRow(row: unknown): row is Record<string, unknown> {
  return typeof row === 'object' && row !== null && !Array.isArray(row)
    && Object.keys(row).length === columns.length && columns.every(k => Object.hasOwn(row, k))
}

export function auditPostgres(input: unknown): Finding[] {
  if (!Array.isArray(input)) return reconcile(null)
  const ledger: { expected: unknown[], observed: unknown[] } = { expected: [], observed: [] }
  for (const [i, row] of input.entries()) {
    if (!isRow(row) || (row.side !== 'expected' && row.side !== 'observed')
      || typeof row.minor !== 'string' || !/^(0|[1-9][0-9]{0,15})$/.test(row.minor)) {
      return [{ id: `rows[${i}]`, code: 'invalid_entry', message: 'Invalid PostgreSQL ledger row.', severity: 'error' }]
    }
    ledger[row.side].push({
      id: row.id, orderId: row.order_id, merchant: row.merchant, currency: row.currency,
      minor: Number(row.minor), kind: row.kind, receiptId: row.receipt_id,
    })
  }
  return reconcile(ledger)
}

/** Inject sql => pool.query(sql) with read-only access to both views. */
export async function checkPostgres(query: (sql: string) => Promise<{ rows: unknown[] }>): Promise<Finding[]> {
  try {
    const result = await query(POSTGRES_LEDGER_SQL)
    return auditPostgres(result.rows)
  } catch {
    return [{ id: 'postgres', code: 'query_failed', message: 'Cannot read PostgreSQL ledger.', severity: 'error' }]
  }
}
