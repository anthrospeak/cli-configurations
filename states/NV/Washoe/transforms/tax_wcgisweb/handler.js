const url =
  'https://wcgisweb.washoecounty.us/arcgis/rest/services/Assessor/Assessor_GSACAMA/MapServer/37/query'
const parcelQuery = (id) => ({
  where: ["APN='" + id + "'"],
  outFields: ['*'],
  returnGeometry: ['false'],
  f: ['json'],
})
function parcel(body) {
  if (body.error || body.exceededTransferLimit || body.features?.length !== 1)
    throw invalidSourceRecord;
  const a = body.features[0].attributes
  const id = String(a.APN)
  if (
    !/^[1-9]\d{0,7}$/.test(id) ||
    a.STRAP !== id.padStart(8, '0') ||
    !/^\d{3}-\d{3}-\d{2}$/.test(a.PIN) ||
    a.PIN.replaceAll('-', '') !== a.STRAP
  )
    throw invalidSourceRecord;
  if (a.CONF_FLG !== 0 || a.ParcelStatus?.trim() !== 'A') throw Error('Restricted or inactive parcel')
  return a
}

const clean = (v) =>
  String(v ?? '')
    .trim()
    .replace(/\s+/g, ' ')
    .toUpperCase()
const missing =
  /^(?:UNKNOWN|N\/A|NONE|TBD|NULL|NOT AVAILABLE|_?UNSPECIFIED|VACANT|NO ADDRESS|UNASSIGNED|UNDESIGNATED|PRIVATE|UNK|ADDRESS UNKNOWN|0+)$/i
const direction = /^(?:N|S|W|E|NW|NE|SW|SE)$/
const suffixes =
  'ST RD LN DR PL ROW CIR CT AVE WAY TER HWY TRL LOOP PKWY BLVD SQ PT PLZ VW RUN PASS CV PATH ALY HTS XING RDG PARK GLN'.split(
    ' ',
  )
function address(raw, city, zip) {
  let line = clean(raw)
  const unit = /(?:\s+(?:UNIT|STE|APT|SUITE)\s+|\s*#\s*)([A-Z0-9-]+)$/.exec(line)
  if (unit) line = line.slice(0, unit.index).trim()
  if (
    /[#,;&/]|(?:^| )(?:UNIT|STE|APT|SUITE|UNKNOWN|UNASSIGNED|UNNAMED|NO ADDRESS|NOT AVAILABLE|VACANT|TBD|UNK|NULL|NONE)(?: |$)/.test(
      line,
    ) ||
    missing.test(unit?.[1] ?? '')
  )
    throw invalidSourceRecord;
  const words = line.split(' '),
    number = words.shift()
  if (!/^[1-9]\d*[A-Z]?$/.test(number)) throw Error('Invalid street number')
  const pre = words.length > 1 && direction.test(words[0]) ? words.shift() : null
  const post = words.length > 1 && direction.test(words.at(-1)) ? words.pop() : null
  const suffix = words.length > 1 && suffixes.includes(words.at(-1)) ? words.pop() : null
  const name = words.join(' ')
  if (
    !/^[A-Z0-9 .'-]+$/.test(name) ||
    !/[A-Z]/.test(name) ||
    missing.test(name) ||
    direction.test(name) ||
    /\s\d+$/.test(name) ||
    /^P\.?O\.? BOX\b/.test(name) ||
    suffixes.includes(name)
  )
    throw Error('Missing or ambiguous street')
  if (city && (!/^[A-Z .'-]+$/.test(city) || missing.test(city))) throw Error('Invalid situs city')
  if (zip && !/^89\d{3}$/.test(zip)) throw Error('Invalid situs ZIP')
  return {
    street_number: number,
    street_pre_directional_text: pre,
    street_name: name,
    street_suffix_type: suffix ? suffix[0] + suffix.slice(1).toLowerCase() : null,
    street_post_directional_text: post,
    unit_identifier: unit?.[1] ?? null,
    route_number: null,
    city_name: city || null,
    postal_code: zip || null,
    plus_four_postal_code: null,
    county_name: 'Washoe',
    state_code: 'NV',
    country_code: 'US',
  }
}

async function mapPreparedRecord({ input, readCapture, writeJson, writeRelationship }) {
  const captures = input.captures.captures
  let seq = 0,
    expected = 0
  const link = (type, from, to) => writeRelationship({ type, from, to, name: 'rel_' + ++seq })
  async function evidence(name, query) {
    const entries = captures.filter((c) => c.name === name)
    const req = entries[0]?.request,
      q = req?.multiValueQueryString
    if (
      entries.length !== 1 ||
      !input.capture_documents[name] ||
      req?.url !== url ||
      req.method !== 'GET' ||
      !q ||
      Object.keys(q).length !== Object.keys(query).length ||
      Object.entries(query).some(([k, v]) => JSON.stringify(v) !== JSON.stringify(q[k]))
    )
      throw Error('Unexpected Washoe request')
    expected++
    const key = 'source_http_request_' + name
    await writeJson(key, req)
    await link('source_http_request_has_source_document', key, input.capture_documents[name])
  }
  async function emit(type, entity, key = type, refs = ['parcel']) {
    await writeJson(key, entity)
    for (const ref of refs)
      await link(type + '_has_source_http_request', key, 'source_http_request_' + ref)
    return key
  }

  const a = parcel(JSON.parse(await readCapture('parcel')))
  const query = parcelQuery(String(a.APN))
  await evidence('parcel', query)
  const raw = clean(a.FULLADDRESS)
  const number = clean(a.STREETNUM),
    dir = clean(a.STREETDIR),
    street = clean(a.STREET)
  const streets = [number, dir, street].filter(Boolean).join(' ')
  if (!number || !street || raw !== streets) throw invalidSourceRecord;
  if (clean(a.str)) {
    const detailed = [a.str, a.str_sfx, a.str_sfx_dir].map(clean).filter(Boolean).join(' ')
    if (detailed !== street || clean(a.str_num_sfx))
      throw invalidSourceRecord;
  }
  const site = address(raw, clean(a.CITY) || clean(a.SITUSZIPCITY), clean(a.SITUSZIP))
  if (clean(a.SITUSZIPCITY) && site.city_name && clean(a.SITUSZIPCITY) !== site.city_name)
    throw invalidSourceRecord;

  const meaningful = (v) => (clean(v) && !missing.test(clean(v)) ? String(v).trim() : null)
  const property = {
    parcel_identifier: a.STRAP,
    property_type: 'LandParcel',
    property_legal_description_text: meaningful(a.LEGAL),
  }
  if (a.LAND_USE === '200') {
    property.property_usage_type = 'Residential'
    property.property_type = 'SingleFamily'
  }
  const zoning = meaningful(a.ZONING)
  if (zoning) property.zoning = zoning
  const sub = meaningful(a.SUBDIVISION)
  if (sub) property.subdivision = sub
  const built = a.YEARBLT
  if (Number.isInteger(built) && built > 1700 && built <= new Date().getUTCFullYear()) {
    property.property_structure_built_year = built
    property.build_status = 'Improved'
  }
  if (Number.isSafeInteger(a.UNITS) && a.UNITS > 0) property.number_of_units = a.UNITS
  await emit('property', property)
  await emit('normalized_address', site)
  await link('property_has_address', 'property', 'normalized_address')
  const loc = {
    township: meaningful(a.TOWNSHIP),
    range: meaningful(a.RANGE),
    section: meaningful(a.SECTION),
    lot: meaningful(a.LOT),
    block: a.LEGAL ? meaningful(a.BLOCK) : null,
  }
  if (Object.values(loc).some(Boolean)) {
    await emit('location', loc)
    await link('property_has_location', 'property', 'location')
  }
  const original_url =
    url +
    '?' +
    Object.entries(query)
      .map(([k, [v]]) => k + '=' + encodeURIComponent(v).replaceAll("'", '%27').replaceAll('*', '%2A'))
      .join('&')
  await emit('file', { name: 'Washoe County parcel ' + a.PIN, original_url })
  await link('property_has_file', 'property', 'file')

  const amount = (x) => (Number.isFinite(x) && x >= 0 ? x : null)
  const year = (val) => {
    if (!/^(?:19|20)\d{2}$/.test(String(val)) || Number(val) > new Date().getUTCFullYear() + 1)
      throw invalidSourceRecord;
    return Number(val)
  }
  const base = (y) => ({
    tax_year: year(y),
    property_building_amount: null,
    monthly_tax_amount: null,
    period_start_date: null,
    period_end_date: null,
  })
  // Individually rounded assessed components may differ from the published total by one dollar.
  const tax = base(a.TAXYEAR)
  if (
    [a.LANDAPR, a.BUILDAPR, a.TOTALAPR, a.LANDASS, a.BUILDASS, a.TOTALASS].some(
      (x) => amount(x) == null,
    ) ||
    a.LANDAPR + a.BUILDAPR !== a.TOTALAPR ||
    Math.abs(a.LANDASS + a.BUILDASS - a.TOTALASS) > 1
  )
    throw invalidSourceRecord;
  Object.assign(tax, {
    property_building_amount: a.BUILDAPR,
    property_land_amount: a.LANDAPR,
    property_taxable_value_amount: a.TOTALAPR,
    property_assessed_value_amount: a.TOTALASS,
  })
  if (amount(a.EXEMPTASS) != null) tax.property_exemption_amount = a.EXEMPTASS
  const rolls = [tax]
  // FLATYEAR labels the billed amount, independently of the assessment vintage.
  if (a.FLATYEAR && a.NETTAX != null) {
    const fy = year(a.FLATYEAR)
    if (
      amount(a.NETTAX) == null ||
      amount(a.TAXVALUE) == null ||
      amount(a.ASSESSEDIMPS) == null ||
      amount(a.ASSESSEDLAND) == null ||
      Math.abs(a.ASSESSEDIMPS + a.ASSESSEDLAND - a.TAXVALUE) > 1 ||
      ![a.GROSSTAX, a.ABATE, a.EXEMPT].every(Number.isFinite) ||
      Math.abs(a.GROSSTAX + a.ABATE + a.EXEMPT - a.NETTAX) > 0.011
    )
      throw invalidSourceRecord;
    const bill = fy === tax.tax_year ? tax : base(fy)
    if (bill === tax && tax.property_assessed_value_amount !== a.TAXVALUE)
      throw invalidSourceRecord;
    // The separate bill gives assessed components only. Do not gross them up.
    if (bill !== tax) {
      bill.property_land_amount = a.ASSESSEDLAND
      bill.property_building_amount = a.ASSESSEDIMPS
    }
    bill.yearly_tax_amount = a.NETTAX
    bill.property_assessed_value_amount = a.TAXVALUE
    if (amount(a.EXEMPTION) != null) bill.property_exemption_amount = a.EXEMPTION
    if (bill !== tax) rolls.push(bill)
  }
  for (const roll of rolls) {
    const key = await emit('tax', roll, 'tax_' + roll.tax_year)
    await link('property_has_tax', 'property', key)
    await link('tax_has_file', key, 'file')
  }

  if (captures.length !== expected) throw invalidSourceRecord;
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
  // Other consumers use these captures from the same unchanged source archive.
  const other = new Set(["count#"])
  const captures = archive.captures.filter(capture => !other.has(capture.name.replace(/\d+/g, '#')))
  if (!captures.length) return context.reject('MISSING_REQUIRED_CAPTURE')
  const input = { ...context.input, captures: { ...archive, captures } }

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
