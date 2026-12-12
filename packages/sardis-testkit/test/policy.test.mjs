import assert from 'node:assert/strict'
import test from 'node:test'
import { comparePolicies, replayPolicies } from '../dist/policy.js'

const decision = (id, outcome = 'deny') => ({ id, outcome })

test('compares by ID and emits findings in ID order', () => {
  const before = ['z', '__proto__', 'a'].map(id => decision(id))
  assert.deepEqual(comparePolicies({ before, after: [...before].reverse() }), [])
  const after = before.map(({ id }) => decision(id, 'allow'))
  assert.deepEqual(comparePolicies({ before, after }).map(f => f.id), ['__proto__', 'a', 'z'])
})

test('checks every transition including changes to approval requirements', () => {
  const outcomes = ['deny', 'requires_approval', 'allow', 'unknown']
  for (const [i, a] of outcomes.entries()) {
    for (const [j, b] of outcomes.entries()) {
      const findings = comparePolicies({ before: [decision('x', a)], after: [decision('x', b)] })
      const result = findings.map(f => [f.code, f.severity])
      if (i === 3 || j === 3) assert.deepEqual(result, [['unknown_outcome', 'error']])
      else if (i < j) assert.deepEqual(result, [['permission_widened', 'error']])
      else if (i > j) assert.deepEqual(result, [['permission_narrowed', 'info']])
      else assert.deepEqual(result, [])
    }
  }
})

test('reports reason changes without echoing policy data', () => {
  const before = [decision('x')]
  const findings = comparePolicies({ before, after: [{ ...before[0], reason: 'private' }] })
  assert.deepEqual(findings.map(f => [f.code, f.severity]), [['reason_changed', 'info']])
  assert.doesNotMatch(JSON.stringify(findings), /private/)
})

test('rejects malformed envelopes and invalid decisions on either side', () => {
  for (const input of [null, [], {}, { before: [], after: {} }, { after: [] }]) {
    assert.equal(comparePolicies(input)[0].code, 'invalid_input')
  }
  for (const row of [null, {}, decision(' '), decision(7), decision('x', 'constructor'),
    decision('x', 'yes'), { ...decision('x'), reason: null }]) {
    for (const side of ['before', 'after']) {
      const findings = comparePolicies({ before: [], after: [], [side]: [row] })
      assert.deepEqual(findings.map(f => [f.code, f.severity]), [['invalid_decision', 'error']])
    }
  }
})

test('fails closed on duplicate, missing and extra IDs', () => {
  const findings = comparePolicies({
    before: ['a', 'a', 'b', 'c'].map(id => decision(id)),
    after: ['a', 'b', 'b', 'd'].map(id => decision(id)),
  })
  assert.ok(findings.every(f => f.severity === 'error'))
  assert.deepEqual(findings.map(f => [f.id, f.code]), [
    ['a', 'duplicate_id'], ['b', 'duplicate_id'], ['c', 'missing_id'], ['d', 'extra_id'],
  ])
})

test('replays on independent deep copies and snapshots returned decisions', () => {
  const events = [{ value: decision('x', 'allow') }]
  const shared = {}
  const findings = replayPolicies(events, event => {
    event.value.outcome = 'deny'
    return Object.assign(shared, event.value)
  }, event => Object.assign(shared, event.value))
  assert.equal(events[0].value.outcome, 'allow')
  assert.equal(findings[0].code, 'permission_widened')
})

test('rejects swapped event IDs, uncloneable events and evaluator errors', () => {
  const swapped = replayPolicies(['a', 'b'], id => decision(id), id => decision(id === 'a' ? 'b' : 'a'))
  assert.equal(swapped[0].code, 'id_mismatch')
  assert.equal(replayPolicies([() => {}], decision, decision)[0].code, 'replay_failed')
  const failed = replayPolicies(['x'], decision, () => { throw Error('private') })
  assert.equal(failed[0].code, 'replay_failed')
  assert.doesNotMatch(JSON.stringify(failed), /private/)
})

test('rejects mutable shared views and inputs whose clone would change semantics', () => {
  const decide = () => decision('x')
  for (const view of [Buffer.from('USD'), new Uint8Array(new SharedArrayBuffer(2))]) {
    assert.equal(replayPolicies([{ view }], decide, decide)[0].code, 'replay_failed')
  }
  assert.deepEqual(replayPolicies([{ amount: 1n }], decide, decide), [])
})
