import assert from 'node:assert/strict'
import test from 'node:test'
import { runScenarios } from '../dist/scenarios.js'

function adapter(id, trace = []) {
  const record = (event, value) => async () => {
    trace.push(event)
    return value
  }
  return {
    submit: record('submit'),
    submitAndLoseResponse: record('lose', 'accepted-response-lost'),
    crashAfterAcceptance: record('crash', 'accepted-crashed'),
    restart: record('restart'),
    reconcile: record('reconcile'),
    deliverWebhook: record('deliver'),
    expireKey: record('expire', 'expired'),
    inspect: record('inspect', { id, expected: 1, captures: 1 }),
    close: record('close'),
  }
}

test('uses fresh adapters and reconciles after restart without a client retry', async () => {
  const traces = {}
  const { orders } = await runScenarios(async scenario => {
    const trace = []
    traces[scenario] = trace
    return adapter(scenario, trace)
  })
  assert.deepEqual(traces, {
    parallel: ['submit', 'submit', 'inspect', 'close'],
    'lost-response': ['lose', 'submit', 'inspect', 'close'],
    restart: ['crash', 'restart', 'reconcile', 'inspect', 'close'],
    'duplicate-webhook': ['submit', 'deliver', 'deliver', 'inspect', 'close'],
    'expired-retry': ['submit', 'expire', 'submit', 'inspect', 'close'],
  })
  assert.deepEqual(orders.map(order => order.id), Object.keys(traces))
})

test('starts both submissions before awaiting either and drains before cleanup', async () => {
  const trace = []
  const failure = new Error('provider error')
  await assert.rejects(runScenarios(() => ({
    ...adapter('parallel', trace),
    async submit() {
      const first = trace.push('start') === 1
      await Promise.resolve()
      if (first) {
        trace.push('failed')
        throw failure
      }
      await new Promise(resolve => setImmediate(resolve))
      trace.push('finished')
    },
  })), error => error === failure)
  assert.deepEqual(trace, ['start', 'start', 'failed', 'finished', 'close'])
})

for (const method of ['submitAndLoseResponse', 'crashAfterAcceptance', 'expireKey']) {
  test(`requires positive confirmation from ${method}`, async () => {
    const trace = []
    await assert.rejects(runScenarios(id => ({
      ...adapter(id, trace),
      async [method]() { trace.push('missed') },
    })), /Fault not acknowledged/)
    assert.deepEqual(trace.slice(-2), ['missed', 'close'])
  })
}

test('preserves unexpected fault and cleanup errors together', async () => {
  const failure = new Error('disconnected before acceptance')
  const cleanup = new Error('cleanup error')
  await assert.rejects(runScenarios(id => ({
    ...adapter(id),
    async submitAndLoseResponse() { throw failure },
    async close() { if (id === 'lost-response') throw cleanup },
  })), error => {
    assert.ok(error instanceof AggregateError)
    assert.deepEqual(error.errors, [failure, cleanup])
    return true
  })
})

test('rejects reused adapters, repeated or empty ids, and vacuous expectations', async () => {
  const shared = adapter('shared')
  await assert.rejects(runScenarios(() => shared), /Reused adapter/)
  for (const id of ['shared', ' ']) {
    await assert.rejects(runScenarios(() => adapter(id)), /unique order id/)
  }
  await assert.rejects(runScenarios(id => ({
    ...adapter(id),
    async inspect() { return { id, expected: 0, captures: 0 } },
  })), /one intended capture/)
})

test('snapshots missing and duplicate captures before cleanup for auditing', async () => {
  const { orders } = await runScenarios(id => {
    const order = { id, expected: 1, captures: id === 'restart' ? 0 : 2 }
    return {
      ...adapter(id),
      async inspect() { return order },
      async close() { order.captures = 1 },
    }
  })
  assert.deepEqual(orders.map(order => order.captures), [2, 2, 0, 2, 2])
})

test('does not silently discard hidden observations while taking a snapshot', async () => {
  class Result {
    id = 'x'
    expected = 1
    captures = 1
    get receipts() { return 0 }
  }
  await assert.rejects(runScenarios(id => ({
    ...adapter(id), async inspect() { return new Result() },
  })), /plain data/)
})
