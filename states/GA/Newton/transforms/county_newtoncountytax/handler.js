// The commissioner publishes one complete, fully quoted CSV per snapshot.
const url = 'https://newtoncountytax.com/wp-content/uploads/2026/12/gadelinquentreal-12.1.26.csv'
const validId = (id) => typeof id === 'string' && /^[A-Z0-9]{16}$/.test(id) && !/^0+$/.test(id)
const clean = (s) =>
  String(s ?? '')
    .trim()
    .replace(/\s+/g, ' ')

function fields(line) {
  const values = []
  const field = /"((?:[^"]|"")*)"(,|$)/y
  do {
    const match = field.exec(line)
    if (!match) throw Error('Malformed Newton CSV')
    values.push(clean(match[1].replace(/""/g, '"')))
    if (!match[2]) return values
  } while (field.lastIndex < line.length)
  throw Error('Truncated Newton CSV row')
}

function bills(text, id) {
  if (!validId(id)) throw invalidSourceRecord;
  const lines = text.trimEnd().split(/\r?\n/)
  const keys = fields(lines[0])
  // Only the published 1 December snapshot is supported. Reject partial downloads.
  if (
    lines.length !== 5908 ||
    keys.length !== 142 ||
    new Set(keys).size !== keys.length ||
    keys[2] !== 'ParcelNum' ||
    ![
      'Location',
      'Year',
      'Bill #',
      'Taxes',
      'CountyName',
      'LegalDesc',
      'FMV',
      'LandValue',
      'BuildingValue',
      'PropertyType',
      'Acres',
      'PIN #',
    ].every((k) => keys.includes(k))
  )
    throw invalidSourceRecord;
  const result = []
  for (let i = 1; i < lines.length; i++) {
    if (!lines[i].includes(id)) continue
    const values = fields(lines[i])
    if (values.length !== keys.length) throw Error('Incomplete tax row')
    if (values[2] !== id) continue
    const r = Object.fromEntries(keys.map((k, j) => [k, values[j]]))
    if (
      !r.Printed.startsWith('12/1/2026 ') ||
      r.CountyName !== 'Newton' ||
      r.PropertyType !== 'REAL' ||
      !/^\d+$/.test(r['Bill #']) ||
      !/^[1-9]\d*[A-Z]? [A-Z0-9]/.test(r.Location) ||
      (r['PIN #'] && r['PIN #'] !== id) ||
      !/^(19|20)\d\d$/.test(r.Year) ||
      +r.Year > 2026 ||
      result.some((v) => v.Year === r.Year || v.Location !== r.Location)
    )
      throw invalidSourceRecord;
    result.push(r)
  }
  if (!result.length) throw Error('Parcel absent from December 2026 Newton delinquent real estate roll')
  return result.sort((a, b) => +b.Year - +a.Year)
}

const unknown =
  /\b(?:UNKNOWN|UNK|UNKN|TBD|TBA|NULL|NONE|NA|N A|UNNAMED|NO NAME|NONAME|NO STREET|NO ADDRESS|NOT AVAILABLE|NOT ASSIGNED|VACANT|UNASSIGNED|PENDING|UNAVAILABLE|UNADDRESSED|UNDEFINED|UNDETERMINED|X+|T\.B\.D|N\.A|UNLISTED|NOT APPLICABLE|NOT KNOWN|NOT PROVIDED|UNDEVELOPED|UNASSIGN|UNADD|UNNAMED ROAD|NO SITE|UNLOCATED|ADDRESS|T B D|NOT SET|NOT FOUND|MISSING|TEST|NOT YET|PARCEL|MULTIPLE)\b/
const suffixes =
  'Rd Dr St Ln Cir Trl Ct Way Ave Ter Pl Blvd Pkwy Trce Hwy Pt Rdg Walk Cv Run Xing Mdws Pass Lndg Loop Aly Sq Ext Bnd Path Grv Byp Vw Plz Park Hls Hts Trak Wl Bch Crk Est Gln Is Lk Mnr Mill Brg Grn Vly Mdw Wls Btm Knl'.split(
    ' ',
  )
const expanded = {
  ROAD: 'Rd',
  DRIVE: 'Dr',
  STREET: 'St',
  LANE: 'Ln',
  CIRCLE: 'Cir',
  TRAIL: 'Trl',
  COURT: 'Ct',
  AVENUE: 'Ave',
  TERRACE: 'Ter',
  PLACE: 'Pl',
  BOULEVARD: 'Blvd',
  PARKWAY: 'Pkwy',
  HIGHWAY: 'Hwy',
  LANDING: 'Lndg',
  MILL: 'Ml',
}
const direction = /^(?:N|S|E|W|NE|NW|SE|SW)$/
function street(line) {
  const parts = clean(line).toUpperCase().split(' ')
  const street_number = parts.shift()
  let unit_identifier = null
  if (/^(?:STE|SUITE|APT|UNIT|#)$/.test(parts.at(-2))) {
    unit_identifier = parts.pop()
    parts.pop()
    if (
      !/^[A-Z0-9]+(?:-[A-Z0-9]+)?$/.test(unit_identifier) ||
      /^0+$/.test(unit_identifier) ||
      unknown.test(unit_identifier)
    )
      throw Error('Invalid unit')
  }
  const pre = direction.test(parts[0]) ? parts.shift() : null
  const post = direction.test(parts.at(-1)) ? parts.pop() : null
  let type = null
  if (!/^HWY \d+[A-Z]?$/.test(parts.join(' '))) {
    const last = parts.pop()
    type = expanded[last] || suffixes.find((s) => s.toUpperCase() === last)
    if (!type) throw Error('Unresolved street type or unit')
  }
  const street_name = parts.join(' ')
  if (
    !/^[1-9]\d*[A-Z]?$/.test(street_number) ||
    !/^[A-Z0-9][A-Z0-9 '.-]*$/.test(street_name) ||
    !/[A-Z]/.test(street_name) ||
    unknown.test(street_name) ||
    parts.some((s) => direction.test(s)) ||
    /\b(?:LOT|UNIT|BLDG|APT|STE|SUITE|TRLR|PO BOX|P O BOX|AND|OR)\b/.test(street_name)
  )
    throw invalidSourceRecord;
  return {
    street_number,
    street_name,
    street_suffix_type: type,
    street_pre_directional_text: pre,
    street_post_directional_text: post,
    unit_identifier,
    route_number: /^HWY (\d+[A-Z]?)$/.exec(street_name)?.[1] ?? null,
    city_name: null,
    postal_code: null,
    plus_four_postal_code: null,
    state_code: 'GA',
    county_name: 'Newton',
    country_code: 'US',
  }
}

const categories = {
  'County M & O': 'County',
  'School M & O': 'School District',
  STATE: 'State',
  Fire: 'Fire District',
  Oxford: 'Municipal',
  Porterdale: 'Municipal',
  Covington: 'Municipal',
  Newborn: 'Municipal',
  'CID HWY 278': 'Special District',
}
function amount(s) {
  if (s === '') return null
  if (!/^-?\d+(?:\.\d+)?$/.test(s) || !Number.isFinite(+s)) throw Error('Invalid Newton amount')
  return Number(s)
}
function annual(r) {
  const tax = {
    tax_year: Number(r.Year),
    monthly_tax_amount: null,
    period_start_date: null,
    period_end_date: null,
    property_building_amount: amount(r.BuildingValue),
    property_land_amount: amount(r.LandValue),
    yearly_tax_amount: amount(r.Taxes),
  }
  const market = amount(r.FMV)
  if (market != null) tax.property_market_value_amount = market
  if (
    [market, tax.property_building_amount, tax.property_land_amount, tax.yearly_tax_amount].some(
      (a) => a < 0,
    ) ||
    (market != null &&
      tax.property_land_amount != null &&
      tax.property_building_amount != null &&
      Math.abs(market - tax.property_land_amount - tax.property_building_amount) > 0.01)
  )
    throw invalidSourceRecord;
  const levies = []
  let millage = 0,
    net = 0
  for (let i = 1; i <= 10; i++) {
    const field = (k) => amount(r[k + '_' + i])
    const title = r['Entity_' + i],
      rate = field('MillageRate'),
      value = field('TaxableValue'),
      assessed = field('NetAssessment'),
      deduction = field('Exemptions')
    const category = categories[title]
    const billed = field('NetTax')
    if (!title && [rate, value, assessed, deduction, billed].some((v) => v != null))
      throw Error('Unnamed levy')
    if (!title) continue
    net += billed ?? 0
    // A flat street-light or collection charge is not itself a jurisdiction.
    if (!category && !rate && value == null && assessed == null && deduction == null) continue
    if (
      levies.some((v) => v.title === title) ||
      rate < 0 ||
      deduction > 0 ||
      (value != null && assessed != null && Math.abs(assessed + (deduction ?? 0) - value) > 0.01)
    )
      throw Error('Conflicting Newton levy')
    millage += rate ?? 0
    const exemption = deduction < 0 ? { tax_year: tax.tax_year, exemption_value: -deduction } : null
    if (exemption && value != null) exemption.taxable_value_amount = value
    if (exemption && rate != null) exemption.tax_rate = +(rate / 10).toFixed(8)
    levies.push({ title, category, assessed, value, rate, exemption })
    const role = {
      County: 'county',
      'School District': 'school',
      Municipal: 'city',
      'Special District': 'special_district',
    }[category]
    if (role && value != null) {
      const field = role + '_taxable_value_amount'
      if (field in tax && tax[field] !== value) throw invalidSourceRecord;
      tax[field] = value
    }
  }
  if (!levies.length || tax.yearly_tax_amount == null || Math.abs(net - tax.yearly_tax_amount) > 0.01)
    throw invalidSourceRecord;
  const assessments = levies.filter((l) => l.assessed != null)
  if (assessments.length && assessments.every((l) => l.assessed === assessments[0].assessed))
    tax.property_assessed_value_amount = assessments[0].assessed
  const bases = levies.filter((l) => l.value != null)
  if (bases.length && bases.every((l) => l.value === bases[0].value))
    tax.property_taxable_value_amount = bases[0].value
  if (
    bases.length &&
    bases.every((l) => l.exemption && l.exemption.exemption_value === bases[0].exemption.exemption_value)
  )
    tax.property_exemption_amount = bases[0].exemption.exemption_value
  if (levies.every((l) => l.rate != null)) tax.millage_rate = +millage.toFixed(6)
  return { tax, levies }
}

async function mapPreparedRecord({ input, readCapture, writeJson, writeRelationship }) {
  const [c, ...extra] = input.captures.captures
  const id = /^roll-([a-z0-9]{16})$/.exec(c?.name)?.[1].toUpperCase()
  if (
    !id ||
    extra.length ||
    c.request.method !== 'GET' ||
    c.request.url !== url ||
    c.request.multiValueQueryString
  )
    throw invalidSourceRecord;
  const rows = bills(await readCapture(c.name), id)
  const current = rows[0]
  const site = street(current.Location)
  const req = 'source_http_request'
  const link = (type, from, to) => writeRelationship({ type, from, to, name: [type, from, to].join('_') })
  await writeJson(req, c.request)
  if (input.capture_documents)
    await link('source_http_request_has_source_document', req, input.capture_documents[c.name])
  async function entity(type, fields, suffix = '') {
    const name = type + suffix
    await writeJson(name, fields)
    await link(type + '_has_source_http_request', name, req)
    return name
  }
  const parcel_identifier = current.ParcelNum
  const legal = current.LegalDesc
  await entity('property', {
    parcel_identifier,
    property_type: 'LandParcel',
    property_legal_description_text: legal || null,
  })
  await link('property_has_address', 'property', await entity('normalized_address', site))
  const lot = /\b(?:LT|LOT)\s*(\d+[A-Z]?)\b/.exec(legal)?.[1]
  const block = /\bBLK\s+([A-Z0-9]+)\b/.exec(legal)?.[1]
  await link(
    'property_has_location',
    'property',
    await entity('location', {
      lot: lot || null,
      block: block || null,
      section: null,
      township: null,
      range: null,
    }),
  )
  await link(
    'property_has_file',
    'property',
    await entity('file', { name: 'Newton delinquent real estate, 2026-12-01', original_url: url }),
  )

  await link('property_has_parcel', 'property', await entity('parcel', { parcel_identifier }))
  // Acres is rounded to whole acres on the roll. Retain explicit fractional acreage from the legal line.
  const stated = [...legal.matchAll(/(?:^|\s)((?:\d*\.)?\d+)\s*AC\b/g)]
  if (stated.length > 1) throw Error('Multiple legal acreages')
  const precise = stated[0]?.[1]
  const rounded = amount(current.Acres)
  if (precise && rounded > 0 && Math.abs(+precise - rounded) > (Number.isInteger(rounded) ? 0.5 : 0.005))
    throw Error('Conflicting parcel acreage')
  const acres = precise ? +precise : rounded
  if (acres > 0)
    await link(
      'property_has_lot',
      'property',
      await entity('lot', {
        lot_size_acre: acres,
        lot_area_sqft: Math.round(acres * 43560),
        lot_type: acres > 0.25 ? 'GreaterThanOneQuarterAcre' : 'LessThanOrEqualToOneQuarterAcre',
        lot_length_feet: null,
        lot_width_feet: null,
        landscaping_features: null,
        view: null,
        fencing_type: null,
        fence_height: null,
        fence_length: null,
        driveway_material: null,
        driveway_condition: null,
        lot_condition_issues: null,
      }),
    )
  // Unpunctuated owner strings do not identify person name boundaries or trust roles.
  if (
    /\b(?:LLC|CORP|LLP|LP|INC|LTD)\.?$/.test(current.Owners) &&
    !/\b(?:ET AL|TRUST|HEIRS|ESTATE)\b|[;&/]/.test(current.Owners)
  ) {
    const owner = await entity('company', { name: current.Owners, sunbiz_document_number: null })
    await link('company_has_property', owner, 'property')
    const mail = /^([A-Z][A-Z '-]+), ([A-Z]{2}) (\d{5})(?:-(\d{4}))?$/.exec(current.Address3)
    if (mail && !current.Address1 && current.Address2 && !unknown.test(mail[1])) {
      let line
      try {
        line = street(current.Address2)
      } catch {
        /* unsupported mailing line */
      }
      if (line) {
        delete line.county_name
        Object.assign(line, {
          city_name: mail[1],
          state_code: mail[2],
          postal_code: mail[3],
          plus_four_postal_code: mail[4] || null,
        })
        await link('company_has_mailing_address', owner, await entity('normalized_address', line, '_mail'))
      }
    }
  }
  for (const row of rows) {
    const { tax, levies } = annual(row)
    const key = await entity('tax', tax, '_' + row.Year)
    await link('property_has_tax', 'property', key)
    for (const [i, l] of levies.entries()) {
      const suffix = '_' + row.Year + '_' + i
      const j = await entity(
        'tax_jurisdiction',
        { jurisdiction_name: l.title, jurisdiction_type: l.category ?? null },
        suffix,
      )
      await link('tax_has_tax_jurisdiction', key, j)
      if (l.exemption)
        await link(
          'tax_jurisdiction_has_tax_exemption',
          j,
          await entity('tax_exemption', l.exemption, suffix),
        )
    }
  }
}

const invalidSourceRecord = Symbol("invalidSourceRecord")


export async function handler(context) {
  const archive = context.input?.captures
  if (!Array.isArray(archive?.captures)) return context.block('UNSUPPORTED_CAPTURE_FORMAT')
  if (!archive.captures.length) return context.reject('MISSING_CAPTURE')
  if (archive.captures.some(c => !c?.name || !c.request) ||
      new Set(archive.captures.map(c => c.name)).size !== archive.captures.length) {
    return context.reject('INVALID_CAPTURE_METADATA')
  }
  const input = context.input

  // Validate the complete record before any host writes. Host failures propagate.
  const pending = []
  try {
    await mapPreparedRecord({
      ...context, input,
      writeJson: (...args) => { pending.push(['writeJson', args]) },
      writeRelationship: (...args) => { pending.push(['writeRelationship', args]) },
    })
  } catch (error) {
    if (error === invalidSourceRecord) return context.reject('INVALID_SOURCE_EVIDENCE')
    throw error
  }
  for (const [method, args] of pending) await context[method](...args)
}
