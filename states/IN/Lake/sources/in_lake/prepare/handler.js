const clean = (value) =>
  String(value ?? '')
    .replace(/\s+/g, ' ')
    .trim()
function address(line, unit, cityZip) {
  const bad =
    /^(?:UNK|UNKNOWN|VACANT|NONE|NULL|UNASSIGNED|UNINCORPORATED|UNNAMED|NO (?:STREET|NAME|ADDRESS)|NOT (?:ASSIGNED|AVAILABLE|APPLICABLE)|TBD|TBA|N\/?A|-+|0+)$/
  cityZip = cityZip.replace(/\./g, '')
  const place = /^([A-Z][A-Z '-]*) IN (46[34]\d{2})(?:-(\d{4}))?$/.exec(cityZip)
  if (
    !place ||
    bad.test(place[1]) ||
    /\b(?:UNK|UNKNOWN|TBD|TBA|UNASSIGNED|NONE|NULL|UNAVAILABLE|NOT ASSIGNED|REDACTED)\b/.test(place[1]) ||
    typeof unit !== 'string' ||
    !line
  )
    throw Error('Missing Lake property address')
  const marker = /(?:^| )(?:APT |STE |UNIT |SUITE |# ?)([A-Z0-9-]+)$/
  const inline = marker.exec(line)?.[1]
  unit = marker.exec(unit)?.[1] || unit
  if (/^(?:APT|STE|UNIT|SUITE|BLDG|FLOOR)$/.test(unit)) throw Error('Missing unit number')
  if (unit.includes(' ') && !/^(?:APT|STE|UNIT|SUITE|#) [A-Z0-9-]+$/.test(unit)) throw Error('Ambiguous unit')
  if (inline && unit && unit !== inline) throw Error('Conflicting unit')
  unit = unit || inline || null
  if (unit && (bad.test(unit) || !/^[A-Z0-9]+(?:-[A-Z0-9]+)*$/.test(unit))) throw Error('Invalid unit')
  const words = line.replace(marker, '').split(' '),
    number = words.shift()
  const dir = (s) => /^(?:N|E|S|W|NE|NW|SE|SW)$/.test(s)
  const pre = dir(words[0]) && words.length > 2 ? words.shift() : null
  const post = dir(words.at(-1)) && words.length > 2 ? words.pop() : null
  const suffixes =
    'Rd St Ct Ave Cir Dr Blvd Ln Trl Way Pl Ter Pkwy Hwy Cv Pt Bnd Trce Pass Walk Path Run Xing Sq Loop Gln Plz Ests Rdg'.split(
      ' ',
    )
  const aliases = {
    PLACE: 'Pl',
    AV: 'Ave',
    CR: 'Cir',
    BL: 'Blvd',
    LA: 'Ln',
    PK: 'Pkwy',
    ROAD: 'Rd',
    STREET: 'St',
    DRIVE: 'Dr',
    COURT: 'Ct',
    LANE: 'Ln',
    AVENUE: 'Ave',
    CIRCLE: 'Cir',
  }
  const end = words.pop(),
    suffix = suffixes.find((k) => k.toUpperCase() === end) || aliases[end]
  const name = words.join(' ')
  if (
    !/^[1-9]\d*[A-Z]?$/.test(number) ||
    /^9{5,}$/.test(number) ||
    !suffix ||
    !/[A-Z]/.test(name) ||
    !/^[A-Z0-9 '-]+$/.test(name) ||
    bad.test(name) ||
    words.some(dir) ||
    /\b(?:APT|UNIT|STE|BLDG|SUITE|FLOOR|WITHHELD|TEMPORARY|VARIOUS|MULTIPLE|TEST|PLACEHOLDER|INVALID|PENDING|UNK|UNKNOWN|VACANT|PO BOX|UNASSIGNED|UNNAMED|TBD|NONE|NULL|NO (?:NAME|STREET|ADDRESS)|NOT (?:ASSIGNED|AVAILABLE)|UNAVAILABLE|UNDETERMINED|UNSPECIFIED|NOT FOUND|TBA|NOT APPLICABLE|REDACTED|COMMON PROPERTY)\b/.test(
      name,
    )
  )
    throw Error('Ambiguous or placeholder situs')
  return {
    street_number: number,
    street_name: name,
    street_pre_directional_text: pre,
    street_post_directional_text: post,
    street_suffix_type: suffix,
    unit_identifier: unit,
    city_name: place[1],
    state_code: 'IN',
    postal_code: place[2],
    plus_four_postal_code: place[3] || null,
    county_name: 'Lake',
    country_code: 'US',
    route_number: null,
  }
}
// Lake County Treasurer, public account page. Both query keys are representations of the same state PIN.
const origin = 'https://in-lake.publicaccessnow.com'
const modules = {
  parcel: '465',
  current: '462',
  caps: '621',
  levies: '622',
  details: '623',
  due: '660',
  bill: '636',
  prior: '624',
  installments: '629',
}
function request(k, id) {
  if (typeof id !== 'string' || !/^45-\d{2}-\d{2}-\d{3}-\d{3}\.\d{3}-\d{3}$/.test(id))
    throw Error('Expected formatted Lake parcel ID')
  return {
    url:
      origin + '/API/' + (k === 'bill' ? 'PaymentBill/Bill' : 'AccountSummary/AccountSummary') + '/GetData',
    method: 'GET',
    headers: { ModuleId: modules[k], TabId: '49' },
    multiValueQueryString: { p: [id.replace(/[.-]/g, '')], a: [id], moduleId: [modules[k]] },
  }
}
function cells(r) {
  if (!Array.isArray(r.summaryData) || !r.summaryData.length) throw Error('No public summary data')
  return r.summaryData.flatMap((g) =>
    g.columnData.map((c) => {
      if (c.isRedactedField || c.value.isRedactedField) throw Error('Redacted account')
      return [clean(c.name.text), clean(c.value.text)]
    }),
  )
}
function field(rows, name) {
  const matches = rows.filter(([k]) => k === name)
  if (matches.length !== 1 || !matches[0][1]) throw Error('Missing or ambiguous ' + name)
  return matches[0][1]
}
function parcel(data, id) {
  const fields = cells(data)
  if (field(fields, 'Parcel Number') !== id || field(fields, 'Property Type') !== 'Real Property')
    throw Error('Account mismatch')
  // This module prints the street direction before the house number.
  const m =
    /^(?:(N|S|W|E|NW|NE|SW|SE) )?(\d+[A-Z]?) (.+?), ([A-Z][A-Z. '-]*) IN\. (46[34]\d{2}(?:-\d{4})?)$/.exec(
      field(fields, 'Location').toUpperCase(),
    )
  if (!m) throw Error('Missing complete Lake property location')
  const site = address([m[2], m[1], m[3]].filter(Boolean).join(' '), '', m[4] + ' IN ' + m[5])
  const year = field(fields, 'Tax Year')
  const y = /^(20\d{2}) Pay (20\d{2})$/.exec(year)
  if (!y || +y[2] !== +y[1] + 1) throw Error('Invalid tax year')
  const legal = field(fields, 'Legal Description')
  const unit = /\b(?:APT|APARTMENT)[. ]+([A-Z0-9-]+)/i.exec(legal)
  if (
    (unit && unit[1].toUpperCase() !== site.unit_identifier) ||
    (/\bCONDOMINI/i.test(legal) && !site.unit_identifier)
  )
    throw Error('Missing or inconsistent site unit')
  return { site, legal, year, y: +y[1], district: field(fields, 'Taxing Unit') }
}
async function acquireParcel({ input, params, tools }) {
  if (
    !input ||
    Array.isArray(input) ||
    Object.keys(input).join() !== 'parcel_id' ||
    Object.keys(params ?? {}).length
  )
    throw Error('Only parcel_id is accepted')
  const id = input.parcel_id
  for (const key of Object.keys(modules)) {
    const response = await tools.http.request(request(key, id))
    if (response.status !== 200) throw Error('Treasurer ' + key + ' HTTP ' + response.status)
    const data = response.json()
    if (key === 'parcel') parcel(data, id)
    else if (key === 'bill') {
      if (
        !data.sections?.length ||
        !data.sections.every((s) => s.groups.every((g) => g.tile.fields[1]?.value === id))
      )
        throw Error('Missing or conflicting tax bill')
    } else cells(data)
    await tools.capture.save(key, response)
  }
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
