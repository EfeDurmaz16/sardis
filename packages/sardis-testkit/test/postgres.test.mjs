import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdtempSync, rmSync } from 'node:fs'
import test from 'node:test'
import { auditPostgres, checkPostgres, POSTGRES_LEDGER_SQL } from '../dist/postgres.js'

const expected = {
  side: 'expected', id: 'p', order_id: 'o', merchant: 'shop', currency: 'USD',
  minor: '9007199254740991', kind: 'capture', receipt_id: 'r',
}
const observed = { ...expected, side: 'observed' }
const codes = rows => auditPostgres(rows).map(f => f.code)

test('preserves independent rows, duplicates and exact minor units', () => {
  assert.deepEqual(codes([observed, expected]), [])
  assert.deepEqual(codes([expected]), ['missing_id'])
  assert.deepEqual(codes([observed]), ['extra_id'])
  assert.deepEqual(codes([expected, observed, observed]), ['duplicate_id'])
  assert.deepEqual(codes([expected, { ...observed, minor: '0', receipt_id: 'other' }]),
    ['amount_mismatch', 'receipt_mismatch'])
})

test('rejects malformed exports and lossy conversions', () => {
  for (const rows of [null, {}, [], { rows: [expected, observed] }]) {
    assert.deepEqual(codes(rows), ['invalid_input'])
  }
  for (const row of [null, [], {}, { ...expected, side: 'other' }, { ...expected, extra: true },
    { ...expected, order_id: ' ' }, { ...expected, kind: null },
    ...[0, null, ' ', '-1', '01', '1.0', '1e2', '9007199254740992', '9223372036854775807']
      .map(minor => ({ ...expected, minor }))]) {
    assert.deepEqual(codes([row, observed]), ['invalid_entry'])
  }
})

test('makes one fixed query and fails closed without exposing driver diagnostics', async () => {
  const calls = []
  assert.deepEqual(await checkPostgres(async (...args) => {
    calls.push(args)
    return { rows: [expected, observed] }
  }), [])
  assert.deepEqual(calls, [[POSTGRES_LEDGER_SQL]])
  const findings = await checkPostgres(async () => { throw new Error('private') })
  assert.equal(findings[0].code, 'query_failed')
  assert.equal(findings[0].severity, 'error')
  assert.doesNotMatch(JSON.stringify(findings), /private/)
})

test('reads two views on a disposable socket-only PostgreSQL cluster', {
  skip: process.env.SARDIS_TESTKIT_POSTGRES !== '1',
}, async () => {
  const dir = mkdtempSync('/tmp/sardis-pg-')
  const data = dir + '/data'
  // Ignore all existing PG* settings, including service, hostaddr and credentials.
  function run(command, ...args) {
    return execFileSync(command, args, { encoding: 'utf8', env: { PATH: process.env.PATH, HOME: dir, LC_ALL: 'C' } })
  }
  function sql(statement) {
    return run('psql', '-XAtqw', '-v', 'ON_ERROR_STOP=1', '-h', dir, '-U', 'fixture', '-d', 'postgres', '-c', statement)
  }
  let started = false
  try {
    run('initdb', '-D', data, '-U', 'fixture', '--auth-local=trust', '--auth-host=reject', '--no-sync')
    run('pg_ctl', '-D', data, '-l', dir + '/log', '-o', `-c listen_addresses= -k ${dir}`, '-w', 'start')
    started = true
    sql(`
      CREATE SCHEMA sardis_testkit;
      CREATE TABLE reference_entries (id text, order_id text, merchant text, currency text,
        minor bigint, kind text, receipt_id text);
      CREATE TABLE actual_entries (LIKE reference_entries);
      CREATE VIEW sardis_testkit.expected AS SELECT * FROM reference_entries;
      CREATE VIEW sardis_testkit.observed AS SELECT * FROM actual_entries;
      INSERT INTO reference_entries VALUES ('p', 'o', 'shop', 'USD', 9007199254740991, 'capture', 'r');
      INSERT INTO actual_entries VALUES ('p', 'o', 'shop', 'USD', 9007199254740991, 'capture', 'r');
    `)
    const check = () => checkPostgres(async statement => ({
      rows: JSON.parse(sql(`BEGIN READ ONLY; SELECT json_agg(t) FROM (${statement}) t; COMMIT`)),
    }))
    assert.deepEqual(await check(), [])
    sql('INSERT INTO actual_entries SELECT * FROM actual_entries')
    assert.deepEqual((await check()).map(f => f.code), ['duplicate_id'])
    sql('DELETE FROM actual_entries')
    assert.deepEqual((await check()).map(f => f.code), ['missing_id'])
  } finally {
    if (started) run('pg_ctl', '-D', data, '-m', 'immediate', '-w', 'stop')
    rmSync(dir, { recursive: true, force: true })
  }
})
