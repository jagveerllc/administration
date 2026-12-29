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
export const sources = [legacy, current, creators].map(schema => schema.history.at(-1))
export const target = pins.target.history.at(-1)

function matches(schema) {
  const tables = Object.keys(schema.tables).map(t => "'" + t + "'").join(',')
  const query = read('shape.sql').replace('@TABLES@', tables)
  const encoded = Buffer.from(JSON.stringify(schema)).toString('base64')
  return `((${query}) IS NOT DISTINCT FROM convert_from(decode('${encoded}','base64'),'UTF8')::jsonb)`
}

export const sourcePin = `CASE WHEN ${matches(legacy)} THEN '${sources[0]}'
  WHEN ${matches(current)} THEN '${sources[1]}'
  WHEN ${matches(creators)} THEN '${sources[2]}' END`
export const targetMatches = matches(pins.target)
