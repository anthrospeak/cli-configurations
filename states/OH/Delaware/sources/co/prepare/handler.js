const valid = id => typeof id === 'string' && /^(?!0{14}|888888|999999)\d{14}$/.test(id)
const clean = v => String(v ?? '').toUpperCase().trim().replace(/\s+/g, ' ')
const bad = /\b(?:UNK|UNKNOWN|UNASSIGNED|NOT ASSIGNED|UNAVAILABLE|UNNAMED|NONE|NULL|UNDEFINED|NO NAME|NO ADDRESS|NO SITUS|NOT AVAILABLE|NOT APPLICABLE|UNDETERMINED|NONAME|UNDEVELOPED|ADDRESS|SITUS|VACANT|VARIOUS|MULTIPLE|PENDING|TBD|TEST|N\/?A|PO BOX|P O BOX|REDACTED|WITHHELD|PLACEHOLDER|MISSING|NO STREET|UNNUMBERED)\b/
const direction = /^(?:N|NE|E|SE|S|SW|W|NW)$/
const suffixes = 'Ave Blvd Cir Ct Dr Hwy Ln Pl Pkwy Rd Sq St Ter Trl Way Aly Loop Cv Pt Plz Row Walk Park Pass Run Path Bnd Ext Mews Hts'.split(' ')

function site(line, city = null, zip = null) {
  const m = /^([1-9]\d*[A-Z]?) ([A-Z0-9' -]+?)(?: (?:APT |UNIT |SUITE |STE |# ?)([A-Z0-9-]+))?$/.exec(line)
  if (!m || bad.test(line) || /^0+[A-Z]?$/.test(m[3]) ||
      (city !== null && (!/^[A-Z][A-Z '-]*$/.test(city) || bad.test(city))) ||
      (zip !== null && !/^43\d{3}(?:-\d{4})?$/.test(zip)))
    throw Error('Invalid Delaware County property address')
  const parts = m[2].split(' ')
  const post = direction.test(parts.at(-1)) ? parts.pop() : null
  const route = /^(STATE ROUTE|US HIGHWAY|COUNTY ROAD) ([1-9]\d*[A-Z]?)$/.exec(parts.join(' '))
  const suffix = route ? null : suffixes.find(s => s.toUpperCase() === parts.at(-1))
  if (!route && !suffix) throw Error('Unrecognized street suffix or unit')
  parts.pop()
  const pre = direction.test(parts[0]) ? parts.shift() : null
  if (!parts.length || parts.some(s => direction.test(s) || !/[A-Z1-9]/.test(s) ||
      /^(?:APT|UNIT|STE|SUITE|BLDG|LOT)$/.test(s))) throw Error('Ambiguous property address')
  return {street_number: m[1], street_name: parts.join(' '), street_suffix_type: suffix,
    street_pre_directional_text: pre, street_post_directional_text: post,
    unit_identifier: m[3] || null, route_number: route?.[2] || null,
    city_name: city, postal_code: zip?.slice(0,5) || null, plus_four_postal_code: zip?.slice(6) || null,
    state_code: 'OH', county_name: 'Delaware', country_code: 'US'}
}

function selector(input, params) {
  if (!input || Array.isArray(input) || Object.keys(input).join() !== 'parcel_id' ||
      !valid(input.parcel_id) || Object.keys(params || {}).length)
    throw Error('Only the 14-digit Delaware parcel_id is accepted')
  return input.parcel_id
}

const root = 'https://co.delaware.oh.us/'
function row(html, id) {
  const matches = [...html.matchAll(/<tr><td>([0-9-]+)<\/td><td>[^<]*<\/td><td>([^<]*)<\/td><td[^>]*><span[^>]*onclick=gen\('([0-9-]+)'\)>Generate Bill<\/span>/g)]
  const [part, address, printed] = matches[0]?.slice(1) || []
  if (!valid(id) || matches.length !== 1 || !/id=xresult value=1\s*>/.test(html) ||
      !/^\d{3}-\d{3}-\d{2}-\d{3}-\d{3}$/.test(part) || part !== printed ||
      part.replaceAll('-', '') !== id) throw Error('Missing or conflicting tax bill selection')
  site(clean(address))
  return {part, line: clean(address)}
}

async function acquireParcel({input, params, tools}) {
  const id = selector(input, params)
  async function get(name, path, value) {
    const request = value ? {method:'POST', body:'var1=' + value,
      headers:{'content-type':'application/x-www-form-urlencoded'}} : {method:'GET'}
    await new Promise(resolve => setTimeout(resolve, 1800))
    const r = await tools.http.request({...request, url:root + path})
    if (r.status !== 200 || !r.body.length) throw Error(name + ' HTTP ' + r.status)
    await tools.capture.save(name, r)
    return r
  }
  const {part} = row((await get('search', 'tb/results.asp', id)).text(), id)
  if ((await get('generate', 'tb/gen.asp', part)).text() !== 'OK') throw Error('Tax bill unavailable')
  const bill = await get('bill', 'court/files/' + part + '.pdf')
  if (String.fromCharCode(...bill.body.slice(0,5)) !== '%PDF-') throw Error('Expected tax bill PDF')
}

// Direct CSV selectors remain strings, including padding and leading zeroes.
export async function fetch(context) {
  const row = context.input
  const keys = row && typeof row === 'object' && !Array.isArray(row) ? Object.keys(row) : []
  if (keys.length !== 1 || !['request_identifier', 'parcel_id'].includes(keys[0]) ||
      typeof row[keys[0]] !== 'string' || !row[keys[0]].trim()) {
    throw Error('INVALID_PARCEL_SELECTOR')
  }
  return acquireParcel({ ...context, input: { parcel_id: row[keys[0]] } })
}
