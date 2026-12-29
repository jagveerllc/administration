import { readFileSync } from 'node:fs'

// source-current is an additive change set over the last pre-delegation Accounts release.
// Only checked-in, locally reviewed definitions supply identifiers and history pins.
const read = file => readFileSync(new URL(file, import.meta.url), 'utf8')
const pins = JSON.parse(read('schemas.json'))
const legacy = pins.source
const delta = pins['source-current']
const current = {
  tables: { ...legacy.tables, ...delta.tables },
  history: [...legacy.history, ...delta.history]
}

// The creator migrations leave all report, restriction and staff tables unchanged.
const creators = { tables: current.tables, history: [...current.history, ...pins['source-creators'].history] }
const remedies = { tables: current.tables, history: [...creators.history, ...pins['source-remedies'].history] }
const support = { tables: current.tables, history: [...remedies.history, ...pins['source-support'].history] }
const reviewed = [legacy, current, creators, remedies, support]
export const sources = reviewed.map(schema => schema.history.at(-1))
export const target = pins.target.history.at(-1)

function matches(schema) {
  const tables = Object.keys(schema.tables).map(t => "'" + t + "'").join(',')
  const query = read('shape.sql').replace('@TABLES@', tables)
  const encoded = Buffer.from(JSON.stringify(schema)).toString('base64')
  return `((${query}) IS NOT DISTINCT FROM convert_from(decode('${encoded}','base64'),'UTF8')::jsonb)`
}

export const sourcePin = `CASE ${reviewed.map((schema, i) =>
  `WHEN ${matches(schema)} THEN '${sources[i]}'`).join('\n  ')} END`
export const targetMatches = matches(pins.target)
