// Report sections from pride.kentcountyde.gov for a single parcel.
const reports = {
  t: (() => {
const clean = (s) =>
  String(s ?? '')
    .trim()
    .replace(/\s+/g, ' ')
    .toUpperCase()
const unknown =
  /\b(?:UNK|UNKNOWN|INVALID|UNSPECIFIED|UNLISTED|NOT PROVIDED|TO BE DETERMINED|NOT KNOWN|UNAVAILABLE|UNASSIGNED|UNNAMED|UNDETERMINED|UNADDRESSED|UNDEFINED|NOT (?:AVAILABLE|APPLICABLE|ASSIGNED)|NO (?:STREET|ADDRESS|NAME)|WITHHELD|REDACTED|VARIOUS|MULTIPLE|PENDING|TBD|TBA|NOT FOUND|MISSING|RESTRICTED|ADDRESS UNKNOWN|NONE|NULL|VACANT|TEST|N\/?A|P\.?\s*O\.? BOX)\b/
const suffixes =
  'Rd St Cir Dr Ln Ct Ave Pike Way Blvd Pl Pkwy Ter Sq Aly Hwy Trl Path Run Xing Walk Loop Mews Rdg Bnd Plz Pt Row Grn Vw Cv Ctr Gln Park Ext Tpke Hts Lndg'.split(
    ' ',
  )
const direction = /^(?:N|S|E|W|NE|NW|SE|SW)$/
function address(line, city = null, postal = null, state = 'DE') {
  // Some records print the unit between house number and street.
  const text = clean(line).replace(/^(\d+[A-Z]?) (APT|UNIT|STE|SUITE) ([A-Z0-9-]+) (.+)$/, '$1 $4 $2 $3')
  const m = /^(.+?)(?:,? (?:APT |UNIT |SUITE |STE |# *)([A-Z0-9]+(?:-[A-Z0-9]+)*))?$/.exec(text)
  if (!m || unknown.test(text) || /^0+$/.test(m[2])) throw Error('Missing or placeholder street or unit')
  const words = m[1].split(' '),
    number = words.shift()
  const post = words.length > 2 && direction.test(words.at(-1)) ? words.pop() : null
  const raw = words.pop()
  const suffix =
    suffixes.find((s) => s.toUpperCase() === raw) ??
    {
      DRIVE: 'Dr',
      ROAD: 'Rd',
      STREET: 'St',
      AVENUE: 'Ave',
      COURT: 'Ct',
      LANE: 'Ln',
      HIGHWAY: 'Hwy',
      BOULEVARD: 'Blvd',
    }[raw]
  const pre = words.length > 1 && direction.test(words[0]) ? words.shift() : null
  const zip = /^([0-9][0-9][0-9]\d\d)(?:-(\d{4})?)?$/.exec(postal)
  if (
    !/^\d+[A-Z]?$/.test(number) ||
    !/[1-9]/.test(number) ||
    !suffix ||
    !words.length ||
    words.some(
      (w) =>
        /\b(?:N|S|E|W|NE|NW|SE|SW)\b/.test(w) ||
        !/^[-A-Z0-9']+$/.test(w) ||
        /^(?:APT|STE|SUITE|BLDG|UNIT|LOT)$/.test(w),
    ) ||
    !/[A-Z]/.test(words.join('')) ||
    words.some((w) => /^0+$/.test(w)) ||
    (city !== null && (!/^[A-Z][A-Z '-]+$/.test(city) || unknown.test(city))) ||
    (postal !== null && (!zip || /^(00000|99999)$/.test(zip[1])))
  )
    throw Error('Unsupported or ambiguous address')
  return {
    country_code: 'US',
    state_code: state,
    county_name: 'Kent',
    city_name: city,
    postal_code: zip?.[1] ?? null,
    plus_four_postal_code: zip?.[2] ?? null,
    street_number: number,
    street_pre_directional_text: pre,
    street_name: words.join(' '),
    street_suffix_type: suffix,
    street_post_directional_text: post,
    unit_identifier: m[2] ?? null,
    route_number: null,
  }
}

const url = 'https://pride.kentcountyde.gov/print/print/'
function query(id) {
  if (typeof id !== 'string' || !/^(?!0{17}$)\d{17}$/.test(id))
    throw Error('Expected compact Kent map number')
  return { propertyid: [id] }
}
function field(s, label) {
  const parts = s.split('<b>' + label + ':</b>')
  if (parts.length !== 2) throw Error('Expected a single ' + label)
  return clean(
    parts[1]
      .split('</div>')[0]
      .replace(/&nbsp;/g, ' ')
      .replace(/&amp;/g, '&')
      .replace(/&#39;/g, "'"),
  )
}
function card(s, id) {
  const models = [...s.matchAll(/var model = (\{[^\r\n]+\});/g)]
  if (
    models.length !== 1 ||
    !s.includes('KENT COUNTY LEVY COURT') ||
    !s.includes('PROPERTY RECORD REPORT') ||
    !s.includes('</html>')
  )
    throw Error('Missing or ambiguous Kent report')
  const a = JSON.parse(models[0][1])
  query(a.PropertyID)
  const parts = [a.ParcelID1, a.ParcelID2, a.ParcelID3, a.ParcelID4, a.ParcelID5, a.ParcelID6]
  if (
    a.PropertyID !== id ||
    a.ParcelID !== field(s, 'Parcel ID') ||
    !/^\d \d{2} \d{5} \d{2} \d{4} \d{3}$/.test(a.ParcelID) ||
    parts.join(' ') !== a.ParcelID ||
    parts.join('') !== id ||
    a.ParcelID7 ||
    a.IsMultiPropertyLocation ||
    a.LocationEndNumber ||
    a.AlternateStreetNumber
  )
    throw Error('Conflicting or multiple Kent parcels')
  const line = field(s, 'Location Address')
  if (
    !/^199\d{2}$/.test(a.LocationZip) ||
    !clean(a.LocationCity) ||
    line !== clean(a.FormattedLocation) + ', ' + clean(a.LocationCity) + ', DE ' + a.LocationZip
  )
    throw Error('Unverified location address')
  const site = address(a.FormattedLocation, clean(a.LocationCity), a.LocationZip)
  if (
    site.street_number !== clean(a.StreetNumber) ||
    site.street_name !== clean(a.StreetName) ||
    clean(site.street_pre_directional_text) !== clean(a.StreetDirection) ||
    [a.CondoUnit, a.ApartmentUnitNumber].some((u) => clean(u) && clean(u) !== site.unit_identifier)
  )
    throw Error('Conflicting address fields')
  if (
    field(s, 'Property Type') !== clean(a.LandUseCodeDescription) ||
    field(s, 'Legal Description') !== clean(a.LegalDescription)
  )
    throw Error('Contradictory property details')
  return { a, site }
}

function assessment(a, s) {
  const values = [a.TotalLandValue, a.TotalBuildingValue, a.TotalYardItemValue, a.TotalValue]
  if (
    !s.includes('<legend>Assessed Values:</legend>') ||
    !Number.isInteger(a.YearID) ||
    a.YearID < 1901 ||
    a.YearID > 2100 ||
    values.some((v) => !Number.isFinite(v) || v < 0) ||
    a.TotalValue !== a.TotalLandValue + a.TotalBuildingValue + a.TotalYardItemValue
  )
    throw Error('Missing or conflicting assessment year or values')
  return {
    tax_year: a.YearID,
    property_land_amount: a.TotalLandValue,
    property_building_amount: a.TotalBuildingValue,
    property_assessed_value_amount: a.TotalValue,
    monthly_tax_amount: null,
    period_start_date: null,
    period_end_date: null,
  }
}

const assessmentUrl = (a) =>
  'https://pride.kentcountyde.gov/propertyinfo/taxableassessment/' + a.ParcelID.replace(/ /g, '%20')
function checked(html, a, tax) {
  const titles = [...html.matchAll(/<h3[^>]*>\s*Property Information - ([^<]+)<\/h3>/gi)]
  if (
    titles.length !== 1 ||
    clean(titles[0][1]) !==
      clean(a.FormattedLocation + ', ' + a.LocationCity + ' - (' + a.ParcelID + ')') ||
    !html.includes('Taxable Assessment') ||
    !html.includes('</html>')
  )
    throw Error('Conflicting assessment header')
  function dollars(label) {
    const parts = html.split('>' + label + ':</label>')
    const raw = parts[1]?.split('<')[0].trim()
    if (parts.length !== 2 || !/^\$(?:0|[1-9]\d{0,2}(?:,\d{3})*)$/.test(raw))
      throw Error('Invalid or missing ' + label)
    return Number(raw.slice(1).replace(/,/g, ''))
  }
  if (
    dollars('Assessed Land') !== a.TotalLandValue ||
    dollars('Assessed Improvements') !== a.TotalBuildingValue + a.TotalYardItemValue ||
    dollars('Assessed Total') !== a.TotalValue ||
    dollars('Appraised Land') + dollars('Appraised Improvements') !== dollars('Appraised Total')
  )
    throw Error('Report and taxable assessment disagree')
  tax.property_market_value_amount = dollars('Appraised Total')
  tax.property_taxable_value_amount = dollars('Total Taxable Assessment')
  tax.property_exemption_amount = dollars('Total Exemptions')
  if (
    tax.property_taxable_value_amount > tax.property_assessed_value_amount ||
    tax.property_exemption_amount > tax.property_assessed_value_amount
  )
    throw Error('Contradictory taxable value')
  return tax
}
async function acquireParcel({ input, params, tools }) {
  if (
    !input ||
    Array.isArray(input) ||
    Object.keys(input).length !== 1 ||
    !Object.hasOwn(input, 'parcel_id') ||
    Object.keys(params ?? {}).length ||
    typeof input.parcel_id !== 'string'
  )
    throw Error('Expected parcel_id only')
  const id = input.parcel_id
  const r = await tools.http.request({ method: 'GET', url, multiValueQueryString: query(id) })
  if (r.status !== 200) throw Error('Kent property report HTTP ' + r.status)
  const { a } = card(r.text(), id)
  await tools.capture.save('record', r)

  const page = await tools.http.request({ method: 'GET', url: assessmentUrl(a) + '/' })
  if (page.status !== 200) throw Error('Kent taxable assessment HTTP ' + page.status)
  checked(page.text(), a, assessment(a, r.text()))
  await tools.capture.save('assessment', page)
}

// Direct CSV selectors remain strings, including padding and leading zeroes.
async function fetch(context) {
  const row = context.input
  const keys = row && typeof row === 'object' && !Array.isArray(row) ? Object.keys(row) : []
  if (keys.length !== 1 || !['request_identifier', 'parcel_id'].includes(keys[0]) ||
      typeof row[keys[0]] !== 'string' || !row[keys[0]].trim()) {
    throw Error('INVALID_PARCEL_SELECTOR')
  }
  return acquireParcel({ ...context, input: { parcel_id: row[keys[0]] } })
}
    return fetch
  })(),
  s: (() => {
const clean = (s) =>
  String(s ?? '')
    .trim()
    .replace(/\s+/g, ' ')
    .toUpperCase()
const unknown =
  /\b(?:UNK|UNKNOWN|INVALID|UNSPECIFIED|UNLISTED|NOT PROVIDED|TO BE DETERMINED|NOT KNOWN|UNAVAILABLE|UNASSIGNED|UNNAMED|UNDETERMINED|UNADDRESSED|UNDEFINED|NOT (?:AVAILABLE|APPLICABLE|ASSIGNED)|NO (?:STREET|ADDRESS|NAME)|WITHHELD|REDACTED|VARIOUS|MULTIPLE|PENDING|TBD|TBA|NOT FOUND|MISSING|RESTRICTED|ADDRESS UNKNOWN|NONE|NULL|VACANT|TEST|N\/?A|P\.?\s*O\.? BOX)\b/
const suffixes =
  'Rd St Cir Dr Ln Ct Ave Pike Way Blvd Pl Pkwy Ter Sq Aly Hwy Trl Path Run Xing Walk Loop Mews Rdg Bnd Plz Pt Row Grn Vw Cv Ctr Gln Park Ext Tpke Hts Lndg'.split(
    ' ',
  )
const direction = /^(?:N|S|E|W|NE|NW|SE|SW)$/
function address(line, city = null, postal = null, state = 'DE') {
  // Some records print the unit between house number and street.
  const text = clean(line).replace(/^(\d+[A-Z]?) (APT|UNIT|STE|SUITE) ([A-Z0-9-]+) (.+)$/, '$1 $4 $2 $3')
  const m = /^(.+?)(?:,? (?:APT |UNIT |SUITE |STE |# *)([A-Z0-9]+(?:-[A-Z0-9]+)*))?$/.exec(text)
  if (!m || unknown.test(text) || /^0+$/.test(m[2])) throw Error('Missing or placeholder street or unit')
  const words = m[1].split(' '),
    number = words.shift()
  const post = words.length > 2 && direction.test(words.at(-1)) ? words.pop() : null
  const raw = words.pop()
  const suffix =
    suffixes.find((s) => s.toUpperCase() === raw) ??
    {
      DRIVE: 'Dr',
      ROAD: 'Rd',
      STREET: 'St',
      AVENUE: 'Ave',
      COURT: 'Ct',
      LANE: 'Ln',
      HIGHWAY: 'Hwy',
      BOULEVARD: 'Blvd',
    }[raw]
  const pre = words.length > 1 && direction.test(words[0]) ? words.shift() : null
  const zip = /^([0-9][0-9][0-9]\d\d)(?:-(\d{4})?)?$/.exec(postal)
  if (
    !/^\d+[A-Z]?$/.test(number) ||
    !/[1-9]/.test(number) ||
    !suffix ||
    !words.length ||
    words.some(
      (w) =>
        /\b(?:N|S|E|W|NE|NW|SE|SW)\b/.test(w) ||
        !/^[-A-Z0-9']+$/.test(w) ||
        /^(?:APT|STE|SUITE|BLDG|UNIT|LOT)$/.test(w),
    ) ||
    !/[A-Z]/.test(words.join('')) ||
    words.some((w) => /^0+$/.test(w)) ||
    (city !== null && (!/^[A-Z][A-Z '-]+$/.test(city) || unknown.test(city))) ||
    (postal !== null && (!zip || /^(00000|99999)$/.test(zip[1])))
  )
    throw Error('Unsupported or ambiguous address')
  return {
    country_code: 'US',
    state_code: state,
    county_name: 'Kent',
    city_name: city,
    postal_code: zip?.[1] ?? null,
    plus_four_postal_code: zip?.[2] ?? null,
    street_number: number,
    street_pre_directional_text: pre,
    street_name: words.join(' '),
    street_suffix_type: suffix,
    street_post_directional_text: post,
    unit_identifier: m[2] ?? null,
    route_number: null,
  }
}

const url = 'https://pride.kentcountyde.gov/print/print/'
function query(id) {
  if (typeof id !== 'string' || !/^(?!0{17}$)\d{17}$/.test(id))
    throw Error('Expected compact Kent map number')
  return { propertyid: [id] }
}
function field(s, label) {
  const parts = s.split('<b>' + label + ':</b>')
  if (parts.length !== 2) throw Error('Expected a single ' + label)
  return clean(
    parts[1]
      .split('</div>')[0]
      .replace(/&nbsp;/g, ' ')
      .replace(/&amp;/g, '&')
      .replace(/&#39;/g, "'"),
  )
}
function card(s, id) {
  const models = [...s.matchAll(/var model = (\{[^\r\n]+\});/g)]
  if (
    models.length !== 1 ||
    !s.includes('KENT COUNTY LEVY COURT') ||
    !s.includes('PROPERTY RECORD REPORT') ||
    !s.includes('</html>')
  )
    throw Error('Missing or ambiguous Kent report')
  const a = JSON.parse(models[0][1])
  query(a.PropertyID)
  const parts = [a.ParcelID1, a.ParcelID2, a.ParcelID3, a.ParcelID4, a.ParcelID5, a.ParcelID6]
  if (
    a.PropertyID !== id ||
    a.ParcelID !== field(s, 'Parcel ID') ||
    !/^\d \d{2} \d{5} \d{2} \d{4} \d{3}$/.test(a.ParcelID) ||
    parts.join(' ') !== a.ParcelID ||
    parts.join('') !== id ||
    a.ParcelID7 ||
    a.IsMultiPropertyLocation ||
    a.LocationEndNumber ||
    a.AlternateStreetNumber
  )
    throw Error('Conflicting or multiple Kent parcels')
  const line = field(s, 'Location Address')
  if (
    !/^199\d{2}$/.test(a.LocationZip) ||
    !clean(a.LocationCity) ||
    line !== clean(a.FormattedLocation) + ', ' + clean(a.LocationCity) + ', DE ' + a.LocationZip
  )
    throw Error('Unverified location address')
  const site = address(a.FormattedLocation, clean(a.LocationCity), a.LocationZip)
  if (
    site.street_number !== clean(a.StreetNumber) ||
    site.street_name !== clean(a.StreetName) ||
    clean(site.street_pre_directional_text) !== clean(a.StreetDirection) ||
    [a.CondoUnit, a.ApartmentUnitNumber].some((u) => clean(u) && clean(u) !== site.unit_identifier)
  )
    throw Error('Conflicting address fields')
  if (
    field(s, 'Property Type') !== clean(a.LandUseCodeDescription) ||
    field(s, 'Legal Description') !== clean(a.LegalDescription)
  )
    throw Error('Contradictory property details')
  return { a, site }
}

const transferUrl = (a) =>
  'https://pride.kentcountyde.gov/propertyinfo/transfers/' + a.ParcelID.replace(/ /g, '%20')
function history(html, a) {
  const titles = [...html.matchAll(/<h3[^>]*>\s*Property Information - ([^<]+)<\/h3>/gi)]
  if (
    titles.length !== 1 ||
    clean(titles[0][1]) !==
      clean(a.FormattedLocation + ', ' + a.LocationCity + ' - (' + a.ParcelID + ')') ||
    !html.includes('Transfer Information') ||
    !html.includes('</html>')
  )
    throw Error('Conflicting transfer header')
  function day(raw) {
    if (!raw || raw === '1/1/1900' || raw === '12/30/1899') return null
    const m = /^(\d{1,2})\/(\d{1,2})\/(\d{4})$/.exec(raw)
    if (!m) throw Error('Invalid sale date')
    const date = m[3] + '-' + m[1].padStart(2, '0') + '-' + m[2].padStart(2, '0')
    if (date < '1800-01-01' || date > '2100-01-01' || new Date(date).toISOString().slice(0, 10) !== date)
      throw Error('Invalid sale day')
    return date
  }
  const rows = html.split('>Recorded Date:</label>').slice(1)
  if (!rows.length || rows.length !== html.split('>Sale Date:</label>').length - 1)
    throw Error('Incomplete transfer ledger')
  const dates = new Set(),
    instruments = new Map()
  for (const row of rows) {
    const get = (label) => {
      const parts = row.split('>' + label + ':</label>')
      if (parts.length !== 2) throw Error('Missing or duplicate transfer field')
      return clean(parts[1].split('<')[0])
    }
    const recorded = day(clean(row.split('<')[0])),
      sold = day(get('Sale Date')),
      instrument = get('Doc/Cert#')
    if (instrument && instrument !== '0') {
      const key = [recorded, sold, get('Sale Price')].join('/')
      if (instruments.has(instrument) && instruments.get(instrument) !== key)
        throw Error('Conflicting transfer instrument')
      instruments.set(instrument, key)
    }
    // A recording date alone cannot establish the date of sale. Several
    // grantor rows can share a date. The ledger has no parcel allocation flag.
    if (sold) dates.add(sold)
  }
  if (!dates.size) throw Error('No dated transfer')
  return [...dates].sort().reverse()
}
async function acquireParcel({ input, params, tools }) {
  if (
    !input ||
    Array.isArray(input) ||
    Object.keys(input).length !== 1 ||
    !Object.hasOwn(input, 'parcel_id') ||
    Object.keys(params ?? {}).length ||
    typeof input.parcel_id !== 'string'
  )
    throw Error('Expected parcel_id only')
  const id = input.parcel_id
  const r = await tools.http.request({ method: 'GET', url, multiValueQueryString: query(id) })
  if (r.status !== 200) throw Error('Kent property report HTTP ' + r.status)
  const { a } = card(r.text(), id)
  await tools.capture.save('record', r)

  const page = await tools.http.request({ method: 'GET', url: transferUrl(a) + '/' })
  if (page.status !== 200) throw Error('Kent transfer report HTTP ' + page.status)
  history(page.text(), a)
  await tools.capture.save('transfers', page)
}

// Direct CSV selectors remain strings, including padding and leading zeroes.
async function fetch(context) {
  const row = context.input
  const keys = row && typeof row === 'object' && !Array.isArray(row) ? Object.keys(row) : []
  if (keys.length !== 1 || !['request_identifier', 'parcel_id'].includes(keys[0]) ||
      typeof row[keys[0]] !== 'string' || !row[keys[0]].trim()) {
    throw Error('INVALID_PARCEL_SELECTOR')
  }
  return acquireParcel({ ...context, input: { parcel_id: row[keys[0]] } })
}
    return fetch
  })()
}

// A single portal lookup per selector. Identical read requests share a response
// only within this fetch. Include the full query, headers and body in the key.
export async function fetch(context) {
  const cache = new Map()
  const evidence = []
  const http = {}
  for (const method of ['get', 'request']) {
    http[method] = async (...args) => {
      const key = JSON.stringify([method, args])
      if (!cache.has(key)) cache.set(key, context.tools.http[method](...args))
      return cache.get(key)
    }
  }
  for (const [section, read] of Object.entries(reports)) {
    const names = new Set()
    const capture = {
      async save(name, response) {
        if (names.has(name)) throw Error('DUPLICATE_CAPTURE')
        names.add(name)
        const existing = evidence.find(e => e.response === response && e.name === name)
        if (existing) existing.sections += section
        else evidence.push({ sections: section, name, response })
      }
    }
    await read({ ...context, tools: { ...context.tools, http, capture } })
    if (!names.size) throw Error('EMPTY_REPORT')
  }
  for (const { sections, name, response } of evidence) {
    await context.tools.capture.save(sections + '-' + name, response)
  }
}
