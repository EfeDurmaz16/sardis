# @sardis/testkit

Test payment retries, compare spending decisions and reconcile ledger entries
offline. Node 22+, ESM, MIT. No runtime dependencies, Sardis account or
payment credentials. The caller owns the test provider and storage.

## Run from source

From the repository root with Node 22 and pnpm 9.15.4 installed, run

```sh
pnpm install --frozen-lockfile
pnpm --filter @sardis/testkit build
pnpm --filter @sardis/testkit test
cd packages/sardis-testkit
npm pack
echo '{"orders":[{"id":"A","expected":1,"captures":1}]}' | node dist/cli.js audit -
```

In another project install the resulting archive with
`npm install --save-dev /path/to/sardis-testkit-0.1.0.tgz`. In npm scripts, use
`sardis-testkit audit orders.json`, `sardis-testkit diff decisions.json` or
`sardis-testkit reconcile ledger.json`. A dash reads stdin. Each report contains
`ok` and `findings`. Exit 0 means no errors, 1 indicates a violated expectation
and 2 means invalid input or invocation. Use synthetic or redacted IDs since
findings include them. The library returns findings directly. Fail your test
when any finding has severity `error`.

## Count effects separately from requests

```json
{
  "expectedIds": ["A"],
  "requireReceipts": true,
  "orders": [{
    "id": "A", "expected": 1, "captures": 1, "receipts": 1,
    "maxAttempts": 1, "attempts": 2,
    "expectedStatus": "settled", "status": "settled"
  }]
}
```

This fails the attempt limit even though exactly one capture occurred.
Supply one row per logical order. Use a separate source of expected IDs so
an entirely missing row cannot disappear from the test. Counts and minor
units must be nonnegative safe integers. Unknown fields are rejected.

- Required fields are id, expected capture count (`expected`) and `captures`.
- Optional `receipts` must equal captures. Set `requireReceipts` to reject missing counts.
- Optional `refunds` defaults to a target of zero. Optional `fulfillments`
  defaults to the expected capture count. Override with `expectedRefunds`
  or `expectedFulfillments` for partial payments and split shipments.
- Optional pairs are attempts/maxAttempts, authorizations/expectedAuthorizations,
  capturedMinor/expectedMinor and status/expectedStatus. Status is an exact
  string comparison. Keep amounts in one currency per order.
- Omitted observations are unchecked. A passing count cannot prove identity.

## Compare decisions

```json
{
  "before": [{"id": "A", "outcome": "requires_approval"}],
  "after": [{"id": "A", "outcome": "allow"}]
}
```

`comparePolicies` flags permission increases in the order deny,
requires_approval, allow. A restriction or changed optional string reason is
informational. Unknown outcomes, duplicate IDs and missing or added decisions
fail. Supply one nonempty comparison. These checks cannot authorize payment.

```js
import { replayPolicies } from '@sardis/testkit'
const limit = cap => ({ id, amount }) => ({
  id, outcome: amount > cap ? 'requires_approval' : 'allow',
})
const findings = replayPolicies([{ id: 'A', amount: 501n }], limit(500n), limit(600n))
```

Use synchronous callbacks with independent state and an explicit clock.
Each receives its own copy of each plain data event, in input order. Bigints
are supported in callbacks. Do not use buffers, custom classes or accessors.
Supply your own decision engine and model any cumulative balance changes.

## Match ledger entries

`reconcile` expects `expected` and `observed` arrays of entries like this one.

```json
{"id":"capture-1","orderId":"A","merchant":"shop","currency":"USD","minor":499,"kind":"capture","receiptId":"r1"}
```

Use an independent reference for each expected entry. Match on stable ID,
then compare fields exactly. Use one unique receipt per capture or refund.
These comparisons cannot validate receipt signatures or real settlement.

## Inject faults

`await runScenarios(factory)` requests a fresh adapter per scenario. Implement
the exported `Adapter` interface with a disposable, isolated provider. Each
adapter owns one unique order ID, expects one capture and reuses its key.
Supply plain data from inspect. The runner calls close even after errors.
Pass the result to `auditOrders` and check findings. A completed run alone
does not assert correctness.

| Scenario | Adapter responsibility |
| --- | --- |
| parallel | Let both submits overlap at the vulnerable boundary |
| lost-response | Confirm provider acceptance, discard the response, then allow retry |
| restart | Crash after acceptance, restart and reconcile without another submit |
| duplicate-webhook | Deliver the same provider event twice after submission |
| expired-retry | Expire the key while retaining the durable order, then retry |

The runner verifies fault acknowledgements. An adapter must throw on setup
or injection failure and provide its own timeouts. The package does not
kill processes or connect to providers. Use independent provider and local
records to count effects. Never wire live payment credentials into CI.

## Stripe charge exports

Run `sardis-testkit stripe charges.json` or call `auditStripe(input)` with a
complete, isolated, test-mode [Charge list](https://docs.stripe.com/api/charges/list)
and independent order expectations. Collect all pages before setting
`complete`. A final page alone cannot prove completeness. Keep only synthetic
IDs and fields needed for the audit.

```json
{
  "complete": true,
  "expected": [{"id": "A", "expected": 1, "expectedMinor": 499, "currency": "usd"}],
  "charges": {
    "object": "list", "url": "/v1/charges", "has_more": false,
    "data": [{
      "object": "charge", "id": "ch_1", "livemode": false,
      "status": "succeeded", "captured": true, "amount_captured": 499,
      "currency": "usd", "metadata": {"order_id": "A"}
    }]
  }
}
```

Each distinct captured Charge counts once. Identical rows are deduplicated.
Conflicting snapshots, pending charges and live data fail validation.
The amount is gross captured minor units. A refund does not erase a capture.
Use another source for refunds and individual events inside a multicapture
Charge. Testkit never requests a key or fetches Stripe data.

## PostgreSQL

Provide two read-only views named `sardis_testkit.expected` and
`sardis_testkit.observed`. Each exposes text columns `id`, `order_id`,
`merchant`, `currency`, `kind`, `receipt_id` and a nonnegative bigint
`minor`. Use separate sources for expected and observed effects.
Do not grant write access. Bind an isolated test pool with a query timeout.

```js
import { checkPostgres } from '@sardis/testkit'

export async function verifyLedger(pool) {
  const findings = await checkPostgres(sql => pool.query(sql))
  if (findings.length) throw new Error('Ledger mismatch or query failure')
}
```

One fixed SELECT reads both views. UNION ALL preserves duplicates. For
`sardis-testkit postgres rows.json` and `auditPostgres(rows)`, export the
rows of `POSTGRES_LEDGER_SQL` as a JSON array. It includes a side column
(expected or observed) and minor as unsigned decimal text. The upper bound
is Number.MAX_SAFE_INTEGER. Use the same unique receipt convention as reconcile.

For a disposable integration test, expose initdb, pg_ctl and psql on PATH
and run `SARDIS_TESTKIT_POSTGRES=1 pnpm --filter @sardis/testkit test` as
a non-root user after building. This creates a socket-only cluster.

## GitHub Action

Install the archive as a dev dependency and commit the lockfile. Use this
step after checkout, dependency installation and generation of your evidence.
The same action works at `./packages/sardis-testkit` in a built Sardis checkout.

```yaml
- name: Check financial changes
  uses: ./node_modules/@sardis/testkit
  with:
    mode: diff
    file: decisions.json
```

Supported modes match the CLI. The JSON file must be in the workspace.
Findings appear as aggregate counts in the Actions job summary. Errors fail
the check. Outputs are named errors and changes. The action needs no token,
write permission or PR comment. Use a read-only pull_request workflow and
compare with independent base evidence. Do not execute untrusted changes
with secrets.
