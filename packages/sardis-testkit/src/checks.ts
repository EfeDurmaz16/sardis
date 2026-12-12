import { auditOrders, comparePolicies, reconcile, auditStripe, auditPostgres } from './index.js'

export const checks = {
  audit: auditOrders, diff: comparePolicies, reconcile, stripe: auditStripe, postgres: auditPostgres,
}
export type Mode = keyof typeof checks

export function validMode(value: unknown): value is Mode {
  return typeof value === 'string' && Object.hasOwn(checks, value)
}

export function runCheck(command: Mode, input: unknown) {
  const findings = checks[command](input)
  const invalid = findings.some(f => f.code.startsWith('invalid_') || f.code === 'duplicate_id')
  const ok = !findings.some(f => f.severity === 'error')
  return { report: { command, ok, findings }, exitCode: invalid ? 2 : ok ? 0 : 1 }
}
