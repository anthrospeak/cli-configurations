// Lubbock Economic Development Alliance, City of Lubbock building permits.
const url = 'https://lubbock-eda.github.io/city-permits-map/permits.geojson'
const pattern = /^(?:COMM|RES)-\d{6}-\d{4}$/
function day(x) {
  if (
    typeof x !== 'string' ||
    !/^\d{4}-\d\d-\d\d$/.test(x) ||
    new Date(x).toISOString().slice(0, 10) !== x
  )
    throw Error('Invalid date')
  return x
}
function read(data) {
  if (data.type !== 'FeatureCollection' || !Array.isArray(data.features) || !data.features.length)
    throw Error('Missing permit collection')
  const index = new Map()
  for (const f of data.features) {
    const a = f.properties
    const m = /^(\d{1,2})\/(\d{1,2})\/(\d{4})$/.exec(a?.issued)
    if (!m || +m[3] !== a.year || !pattern.test(a.permit) || index.has(a.permit))
      throw Error('Missing or conflicting permit identity')
    const issued = day([m[3], m[1].padStart(2, '0'), m[2].padStart(2, '0')].join('-'))
    index.set(a.permit, { a, issued })
  }
  return index
}
async function report(tools, params) {
  if (Object.keys(params ?? {}).length) throw Error('No permit parameters')
  const response = await tools.http.get(url)
  if (response.status !== 200 || !['application/geo+json', 'application/json'].includes(response.type))
    throw Error('Permit report unavailable: ' + response.status)
  return { response, index: read(response.json()) }
}
export async function list({ from, to, params, tools, ...extra }) {
  if (Object.keys(extra).length || day(from) > day(to)) throw Error('Use issue dates only')
  const { index } = await report(tools, params)
  const rows = []
  for (const [permit, { issued }] of index)
    if (issued >= from && issued <= to) rows.push({ permit, issued })
  return { rows, portalTotal: rows.length }
}
export async function fetch({ input, params, tools }) {
  if (
    !input ||
    Object.keys(input).sort().join() !== 'issued,permit' ||
    typeof input.permit !== 'string' ||
    !pattern.test(input.permit) ||
    !day(input.issued)
  )
    throw Error('Expected a listed permit')
  const { response, index } = await report(tools, params)
  if (index.get(input.permit)?.issued !== input.issued) throw Error('Permit and issue date disagree')
  // Elephant stores GeoJSON as JSON. Preserve the publisher's exact response bytes.
  await tools.capture.save(input.permit.toLowerCase() + '-' + input.issued, {
    ...response,
    type: 'application/json',
  })
}
