import { snapshot } from './snapshot.js'
import type { Finding } from './types.js'

const permissions = { deny: 0, requires_approval: 1, allow: 2 } as const

export type Decision = {
  id: string
  outcome: keyof typeof permissions | 'unknown'
  reason?: string
}

function record(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function valid(value: unknown): value is Decision {
  return record(value)
    && Object.keys(value).every(k => ['id', 'outcome', 'reason'].includes(k))
    && Object.hasOwn(value, 'id') && typeof value.id === 'string' && value.id.trim() !== ''
    && Object.hasOwn(value, 'outcome') && typeof value.outcome === 'string'
    && (value.outcome === 'unknown' || Object.hasOwn(permissions, value.outcome))
    && (!('reason' in value) || typeof value.reason === 'string')
}

function error(code: string, id: string, message: string): Finding {
  return { code, id, message, severity: 'error' }
}

function index(rows: readonly unknown[], side: string, findings: Finding[]) {
  const decisions = new Map<string, Decision | null>()
  for (const [i, row] of rows.entries()) {
    if (!valid(row)) {
      findings.push(error('invalid_decision', `${side}[${i}]`, 'Invalid policy decision.'))
    } else if (decisions.has(row.id)) {
      findings.push(error('duplicate_id', row.id, `Duplicate decision in ${side}.`))
      decisions.set(row.id, null)
    } else {
      decisions.set(row.id, row)
    }
  }
  return decisions
}

export function comparePolicies(input: unknown): Finding[] {
  if (!record(input) || !Object.hasOwn(input, 'before') || !Object.hasOwn(input, 'after')
    || !Array.isArray(input.before) || !Array.isArray(input.after)
    || (!input.before.length && !input.after.length) || Object.keys(input).length !== 2) {
    return [error('invalid_input', 'input', 'Expected before and after decision arrays.')]
  }
  const findings: Finding[] = []
  const before = index(input.before, 'before', findings)
  const after = index(input.after, 'after', findings)
  for (const id of [...new Set([...before.keys(), ...after.keys()])].sort()) {
    const a = before.get(id)
    const b = after.get(id)
    if (a === undefined) findings.push(error('extra_id', id, 'Unexpected decision in after.'))
    if (b === undefined) findings.push(error('missing_id', id, 'Missing decision in after.'))
    if (a?.outcome === 'unknown' || b?.outcome === 'unknown') {
      findings.push(error('unknown_outcome', id, 'Cannot compare an unknown policy outcome.'))
    } else if (a && b) {
      const message = `${a.outcome} -> ${b.outcome}`
      if (permissions[b.outcome] > permissions[a.outcome]) {
        findings.push(error('permission_widened', id, message))
      } else if (a.outcome !== b.outcome) {
        findings.push({ code: 'permission_narrowed', id, message, severity: 'info' })
      }
      if (a.reason !== b.reason) {
        findings.push({ code: 'reason_changed', id, message: 'Decision reason changed.', severity: 'info' })
      }
    }
  }
  return findings
}

export function replayPolicies<T>(
  events: readonly T[],
  before: (event: T) => Decision,
  after: (event: T) => Decision,
): Finding[] {
  const baseline: Decision[] = []
  const candidate: Decision[] = []
  for (const [i, event] of events.entries()) {
    try {
      const a = snapshot(before(snapshot(event)))
      const b = snapshot(after(snapshot(event)))
      if (valid(a) && valid(b) && a.id !== b.id) {
        return [error('id_mismatch', `events[${i}]`, 'Policies returned different IDs for one event.')]
      }
      baseline.push(a)
      candidate.push(b)
    } catch {
      return [error('replay_failed', `events[${i}]`, 'Could not clone or evaluate policy event.')]
    }
  }
  return comparePolicies({ before: baseline, after: candidate })
}
