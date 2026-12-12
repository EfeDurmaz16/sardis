#!/usr/bin/env node
import { readFileSync } from 'node:fs'
import { checks, runCheck, validMode } from './checks.js'

const [command, file, ...extra] = process.argv.slice(2)
const usage = `Usage: sardis-testkit <${Object.keys(checks).join('|')}> <file.json|->`
if (command === '--help') {
  console.log(usage)
} else if (!file || extra.length || !validMode(command)) {
  console.error(usage)
  process.exitCode = 2
} else {
  try {
    const input: unknown = JSON.parse(readFileSync(file === '-' ? 0 : file, 'utf8'))
    const { report, exitCode } = runCheck(command, input)
    console.log(JSON.stringify(report, null, 2))
    process.exitCode = exitCode
  } catch {
    console.error('Cannot read or evaluate the input JSON.')
    process.exitCode = 2
  }
}
