// Checks the layout elephant-cli reads: states/<STATE>/<County>/<Data_group>/<source host>/<step>/handler.js
//   node check.mjs
// <STATE> is the two-letter code, <County> and <Data_group> use _ for spaces, <source host> is the host the
// scripts read from, and <step> is prepare (exports list and fetch, with optional params.json defaults) or
// transform (exports handler). An empty handler.js is a placeholder: listed, not an error.
import { readdirSync, readFileSync, statSync } from 'node:fs'

const dirs = (path) => readdirSync(path).filter((name) => statSync(`${path}/${name}`).isDirectory())
const exports = { prepare: ['list', 'fetch'], transform: ['handler'] }
const problems = []
const placeholders = []
let scripts = 0
for (const state of dirs('states')) {
  if (!/^[A-Z]{2}$/.test(state)) problems.push(`states/${state}: not a two-letter state code`)
  for (const county of dirs(`states/${state}`)) {
    if (/\s/.test(county)) problems.push(`states/${state}/${county}: use _ for spaces`)
    for (const group of dirs(`states/${state}/${county}`)) {
      if (/\s/.test(group)) problems.push(`states/${state}/${county}/${group}: use _ for spaces`)
      for (const host of dirs(`states/${state}/${county}/${group}`)) {
        const at = `states/${state}/${county}/${group}/${host}`
        if (!/^[a-z0-9-]+(\.[a-z0-9-]+)+$/.test(host)) problems.push(`${at}: not a host name`)
        const steps = dirs(at)
        for (const step of steps) {
          if (!exports[step]) {
            problems.push(`${at}/${step}: a step is prepare or transform`)
            continue
          }
          const code = readFileSync(`${at}/${step}/handler.js`, 'utf8')
          if (!code.trim()) {
            placeholders.push(`${at}/${step}`)
            continue
          }
          scripts++
          for (const name of exports[step]) {
            const exported = new RegExp(`export\\s+(async\\s+)?function\\s+${name}\\b|export\\s*\\{[^}]*\\b${name}\\b`)
            if (!exported.test(code)) problems.push(`${at}/${step}/handler.js: does not export ${name}`)
          }
          try {
            const params = readFileSync(`${at}/${step}/params.json`, 'utf8')
            if (step !== 'prepare') problems.push(`${at}/${step}/params.json: only prepare takes params`)
            const value = JSON.parse(params)
            if ('disclaimerApproved' in value) problems.push(`${at}/${step}/params.json: never default an operator approval`)
          } catch (error) {
            if (error.code !== 'ENOENT') problems.push(`${at}/${step}/params.json: ${error.message}`)
          }
        }
      }
    }
  }
}
console.log(`${scripts} scripts`)
for (const at of placeholders) console.log(`placeholder (empty): ${at}`)
for (const problem of problems) console.error(problem)
process.exit(problems.length ? 1 : 0)
