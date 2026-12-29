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

export const sources = [legacy.history.at(-1), current.history.at(-1)]
export const target = pins.target.history.at(-1)

function matches(schema) {
  const tables = Object.keys(schema.tables).map(t => "'" + t + "'").join(',')
  const query = read('shape.sql').replace('@TABLES@', tables)
  const encoded = Buffer.from(JSON.stringify(schema)).toString('base64')
  return `((${query}) IS NOT DISTINCT FROM convert_from(decode('${encoded}','base64'),'UTF8')::jsonb)`
}

export const sourcePin = `CASE WHEN ${matches(legacy)} THEN '${sources[0]}'
  WHEN ${matches(current)} THEN '${sources[1]}' END`
export const targetMatches = matches(pins.target)
