import { snapshot } from './snapshot.js'
import type { Order } from './types.js'

const scenarios = ['parallel', 'lost-response', 'restart', 'duplicate-webhook', 'expired-retry'] as const
export type Scenario = (typeof scenarios)[number]

/**
 * Bind each adapter to one fresh, valid order in an isolated test store.
 * Reuse its logical identity and request key for every submit, and the same
 * event for both webhook deliveries. Resolve only for known outcomes. Throw
 * for unexpected failures, including failures to inject the requested fault.
 */
export interface Adapter {
  submit(): Promise<void>
  /** Submit once and confirm acceptance before discarding the response. */
  submitAndLoseResponse(): Promise<'accepted-response-lost'>
  /** Submit once and stop the worker after acceptance, before local recording. */
  crashAfterAcceptance(): Promise<'accepted-crashed'>
  restart(): Promise<void>
  reconcile(): Promise<void>
  deliverWebhook(): Promise<void>
  /** Confirm expiry in the test store without deleting the durable order. */
  expireKey(): Promise<'expired'>
  /** Report observed counts, including any missing or duplicate side effects. */
  inspect(): Promise<Order>
  close(): Promise<void>
}

function confirm(actual: unknown, expected: string): void {
  if (actual !== expected) throw new Error(`Fault not acknowledged: ${expected}`)
}

async function exercise(scenario: Scenario, adapter: Adapter): Promise<void> {
  switch (scenario) {
    case 'parallel': {
      // Drain both calls before closing the adapter, even on synchronous throws.
      const submit = async () => adapter.submit()
      const results = await Promise.allSettled([submit(), submit()])
      const errors: unknown[] = []
      for (const result of results) {
        if (result.status === 'rejected') errors.push(result.reason)
      }
      if (errors.length === 1) throw errors[0]
      if (errors.length) throw new AggregateError(errors, 'Both submissions failed')
      return
    }
    case 'lost-response':
      confirm(await adapter.submitAndLoseResponse(), 'accepted-response-lost')
      await adapter.submit()
      return
    case 'restart':
      confirm(await adapter.crashAfterAcceptance(), 'accepted-crashed')
      await adapter.restart()
      await adapter.reconcile()
      return
    case 'duplicate-webhook':
      await adapter.submit()
      await adapter.deliverWebhook()
      await adapter.deliverWebhook()
      return
    case 'expired-retry':
      await adapter.submit()
      confirm(await adapter.expireKey(), 'expired')
      await adapter.submit()
      return
  }
}

/** Run in fixed order and preserve incorrect counts for the caller's audit. */
export async function runScenarios(
  factory: (scenario: Scenario) => Adapter | Promise<Adapter>,
): Promise<{ orders: Order[] }> {
  const orders: Order[] = []
  const ids = new Set<string>()
  const used = new WeakSet<Adapter>()
  for (const scenario of scenarios) {
    const adapter = await factory(scenario)
    if (used.has(adapter)) throw new Error(`Reused adapter for ${scenario}`)
    used.add(adapter)
    try {
      await exercise(scenario, adapter)
      const order = snapshot(await adapter.inspect())
      if (typeof order.id !== 'string' || !order.id.trim() || ids.has(order.id)) {
        throw new Error(`Expected a unique order id for ${scenario}`)
      }
      if (order.expected !== 1) throw new Error(`Expected one intended capture for ${scenario}`)
      ids.add(order.id)
      orders.push(order)
    } catch (error) {
      try {
        await adapter.close()
      } catch (cleanup) {
        throw new AggregateError([error, cleanup], `Scenario and cleanup failed: ${scenario}`)
      }
      throw error
    }
    await adapter.close()
  }
  return { orders }
}
