import { appendFileSync, readFileSync, realpathSync, statSync } from 'node:fs'
import { isAbsolute, relative, resolve, sep } from 'node:path'
import { runCheck, validMode } from './checks.js'

function loadInput() {
  const file = process.env.INPUT_FILE
  if (!file || isAbsolute(file)) throw new Error()
  const workspace = realpathSync(process.env.GITHUB_WORKSPACE ?? process.cwd())
  const path = realpathSync(resolve(workspace, file))
  const local = relative(workspace, path)
  const stats = statSync(path)
  if (local.split(sep).includes('..') || isAbsolute(local) || !stats.isFile()) throw new Error()
  return JSON.parse(readFileSync(path, 'utf8')) as unknown
}

function summary(text: string) {
  if (process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY, text + '\n')
  console.log(text)
}

try {
  const mode = process.env.INPUT_MODE
  if (!validMode(mode)) throw new Error()
  const { report, exitCode } = runCheck(mode, loadInput())
  // Never interpolate user-controlled IDs, amounts, raw rows or decision reasons.
  const counts = new Map<string, number>()
  let errors = 0
  for (const finding of report.findings) {
    const key = finding.severity + ' / ' + finding.code
    counts.set(key, (counts.get(key) ?? 0) + 1)
    if (finding.severity === 'error') errors++
  }
  const changes = report.findings.length - errors
  const lines = [
    '## Sardis · ' + mode + (report.ok ? ' passed' : ' failed'),
    '', `${errors} errors, ${changes} informational findings.`,
  ]
  if (counts.size) {
    lines.push('', '| Finding | Count |', '| --- | ---: |')
    for (const [label, count] of [...counts].sort()) lines.push(`| ${label} | ${count} |`)
  }
  summary(lines.join('\n'))
  if (process.env.GITHUB_OUTPUT) appendFileSync(process.env.GITHUB_OUTPUT, `errors=${errors}\nchanges=${changes}\n`)
  if (errors) console.log(`::error title=Sardis ${mode}::${errors} failed checks. See the job summary.`)
  process.exitCode = exitCode
} catch {
  summary('## Sardis check failed\n\nCheck the mode and workspace JSON evidence file.')
  console.log('::error title=Sardis::Unable to evaluate financial evidence.')
  process.exitCode = 2
}
