const clean = (x) =>
  String(x ?? '')
    .trim()
    .toUpperCase()
    .replace(/\s+/g, ' ')
const invalid =
  /\b(?:REDACTED|UNASSIGNED|UNAVAILABLE|UNADDRESSED|UNNAMED|UNKNOWN|T B D|TEST|MISSING|NOT PROVIDED|ADDRESS|NO SITE|NO CITY|NOT KNOWN|NO STREET|UNLOCATED|NOT APPLICABLE|NOT SET|UNLISTED|UNDETERMINED|UNDEFINED|UNK|VACANT|NO NAME|NOT ASSIGNED|NOT AVAILABLE|TBD|TBA|NONE|N A|NA|NULL|MULTIPLE|VARIOUS|PENDING|NONAME|X+|PLACEHOLDER|NOT FOUND)\b/
function street(text, separateUnit) {
  const line = clean(text).replace(/\.(?= |$)/g, '')
  const marker = /(?:^| )(?:UNIT |SUITE |STE |APT |SPACE |SPC |# ?)([A-Z0-9]+(?:-[A-Z0-9]+)?)$/
  const inline = marker.exec(line)?.[1],
    separate = clean(separateUnit)
  if (
    separate &&
    !/^(?:(?:UNIT |SUITE |STE |APT |SPACE |SPC |# ?))?[A-Z0-9]+(?:-[A-Z0-9]+)?$/.test(separate)
  )
    throw invalidSourceRecord;
  const unit = marker.exec(separate)?.[1] || separate || inline || null
  if (
    (inline && unit !== inline) ||
    (unit && /^(?:0+|UNIT|APT|STE|SUITE|SPC|SPACE|BLDG|LOT)$/.test(unit)) ||
    invalid.test(line.replaceAll('.', '') + ' ' + separate)
  )
    throw invalidSourceRecord;
  const words = line.replace(marker, '').split(' '),
    number = words.shift()
  const dir = /^(?:N|S|E|W|NE|NW|SE|SW)$/
  const pre = dir.test(words[0]) && words.length > 2 ? words.shift() : null
  const post = dir.test(words.at(-1)) && words.length > 2 ? words.pop() : null
  const suffixes = {
    AVENUE: 'Ave',
    STREET: 'St',
    COURT: 'Ct',
    BOULEVARD: 'Blvd',
    DRIVE: 'Dr',
    PLACE: 'Pl',
    CIRCLE: 'Cir',
    ROAD: 'Rd',
    LANE: 'Ln',
    TRAIL: 'Trl',
    PARKWAY: 'Pkwy',
    HIGHWAY: 'Hwy',
    TERRACE: 'Ter',
  }
  const suffix =
    suffixes[words.at(-1)] ||
    'Ave Blvd Cir Ct Dr Hwy Ln Loop Pkwy Pl Rd Rdg St Ter Trl Way Xing'
      .split(' ')
      .find((t) => t.toUpperCase() === words.at(-1))
  if (suffix) words.pop()
  const name = words.join(' ')
  if (
    !/^[1-9]\d{0,5}[A-Z]?$/.test(number) ||
    /^9{5,}/.test(number) ||
    !/[A-Z]/.test(name) ||
    !/^[A-Z0-9][A-Z0-9 '-]*$/.test(name) ||
    /\b(?:BOX|P O|APT|UNIT|SUITE|STE|SPC|SPACE|BLDG|LOT|PARCEL|TRLR|FLOOR|N|S|W|E|NE|NW|SE|SW)\b/.test(
      name,
    ) ||
    /^\d+ /.test(name) ||
    (!suffix && !/^(?:ROAD|AVENUE|HIGHWAY|HWY|STATE ROUTE) \d+[A-Z]?$/.test(name))
  )
    throw invalidSourceRecord;
  return {
    street_number: number,
    street_name: name,
    street_suffix_type: suffix || null,
    street_pre_directional_text: pre,
    street_post_directional_text: post,
    unit_identifier: unit,
    route_number: null,
  }
}
function address(parts, city, zip) {
  if (!/^[A-Z][A-Z '-]+$/.test(city) || invalid.test(city) || !/^9[56]\d{3}(?:-\d{4})?$/.test(zip))
    throw Error('Missing or invalid situs locality')
  return {
    ...parts,
    city_name: city,
    county_name: 'Nevada',
    state_code: 'CA',
    country_code: 'US',
    postal_code: zip.slice(0, 5),
    plus_four_postal_code: zip.slice(6) || null,
  }
}
function query(id, layer) {
  if (typeof id !== 'string' || !/^(?!0{12}|9{12})\d{12}$/.test(id))
    throw invalidSourceRecord;
  const q = {
    where: ["APN='" + id + "'"],
    outFields: ['*'],
    returnGeometry: ['false'],
    f: ['json'],
  }
  if (layer === 'situs') Object.assign(q, { returnGeometry: ['true'], outSR: ['4326'] })
  return q
}
function row(d, id) {
  if (d.error || d.exceededTransferLimit || !Array.isArray(d.features) || d.features.length !== 1)
    throw invalidSourceRecord;
  const a = d.features[0].attributes
  if (a.APN !== id || !a.REPORT_URL?.endsWith('&APN=' + id))
    throw invalidSourceRecord;
  return a
}
function situs(a) {
  const short = a.APN.slice(0, 9)
  if (
    a.APN_FORMATTED !== short.match(/.../g).join('-') ||
    clean(a.SitusStreetName2) ||
    a.State !== 'CA'
  )
    throw Error('Ambiguous situs or parcel number')
  return address(street(a.ADDRESS), clean(a.PostOffice), clean(a.ZipCode))
}
function assessment(a) {
  const year = a.RollYear
  const amounts = [
    a.TotalLandValue,
    a.TotalImproveValue,
    a.BusinessPersonalPropVal,
    a.BusinessFixturesVal,
    a.GrossRollValue,
    a.ExemptionValue,
    a.NetRollValue,
  ]
  if (
    a.Status !== 'A' ||
    !/^20\d\d$/.test(year) ||
    amounts.some((v) => !Number.isSafeInteger(v) || v < 0) ||
    amounts.slice(0, 4).reduce((x, y) => x + y, 0) !== a.GrossRollValue ||
    a.GrossRollValue - a.ExemptionValue !== a.NetRollValue
  )
    throw invalidSourceRecord;
  return {
    tax_year: Number(year),
    property_land_amount: a.TotalLandValue,
    property_building_amount: a.TotalImproveValue,
    property_assessed_value_amount: a.GrossRollValue,
    property_exemption_amount: a.ExemptionValue,
    property_taxable_value_amount: a.NetRollValue,
    period_start_date: null,
    period_end_date: null,
    monthly_tax_amount: null,
  }
}
const urls = {
  roll: 'https://maps.nevadacountyca.gov/arcgis/rest/services/web_public/parcel_mail_situs_external/MapServer/0/query',
}
function check(data, id) {
  const a = row(data.roll, id),
    site = situs(a)
  if (clean(a.SitusPO_Zip) !== site.city_name + ', CA ' + clean(a.ZipCode))
    throw invalidSourceRecord;
  return { a, site, tax: assessment(a) }
}
async function mapPreparedRecord({ input, readCapture, writeJson, writeRelationship }) {
  const caps = input.captures.captures,
    data = {}
  const id = /^APN='(\d{12})'$/.exec(caps[0]?.request?.multiValueQueryString?.where?.[0])?.[1]
  if (
    caps.length !== Object.keys(urls).length ||
    (input.parcel_id != null && input.parcel_id !== id) ||
    (input.parcel != null && input.parcel.parcel_identifier !== id)
  )
    throw invalidSourceRecord;
  const link = (type, from, to) =>
    writeRelationship({ name: 'rel_' + from + '_to_' + to, type, from, to })
  for (const { name, request: req, path, type } of caps) {
    const q = req.multiValueQueryString,
      expected = query(id, name)
    if (
      !Object.hasOwn(urls, name) ||
      data[name] ||
      path !== 'captures/' + name + '.json' ||
      type !== 'json' ||
      req.url !== urls[name] ||
      req.method !== 'GET' ||
      Object.keys(req).length !== 3 ||
      Object.keys(q).length !== Object.keys(expected).length ||
      Object.keys(expected).some((k) => JSON.stringify(q[k]) !== JSON.stringify(expected[k]))
    )
      throw invalidSourceRecord;
    data[name] = JSON.parse(await readCapture(name))
  }
  const { a, site, tax } = check(data, id)
  for (const { name, request } of caps) {
    const key = 'source_http_request_' + name
    await writeJson(key, request)
    await link('source_http_request_has_source_document', key, input.capture_documents[name])
  }
  const main = Object.keys(urls).at(-1)
  async function emit(name, fields, relation = name, source = main, origin = 'property') {
    await writeJson(name, fields)
    await link(name + '_has_source_http_request', name, 'source_http_request_' + source)
    if (name !== 'property') await link(origin + '_has_' + relation, origin, name)
  }
  const property = {
    parcel_identifier: a.APN,
    property_type: 'LandParcel',
    property_legal_description_text: a.LegalDescription?.trim() || null,
    zoning: a.ZONING?.trim() || null,
  }
  const legal = clean(a.LegalDescription)
  const subdivision = /^LOT \d+ ([A-Z][A-Z '-]+(?: PHASE \d+| \d+)?)$/.exec(legal)?.[1]
  if (subdivision && !/^(?:BLK|BLOCK|SEC|SECTION|PM|TR) /.test(subdivision))
    property.subdivision = subdivision
  await emit('property', property)
  await emit('normalized_address', site, 'address')
  await emit('tax', tax)
  if (a.ExemptionValue > 0)
    await emit(
      'tax_exemption',
      { tax_year: tax.tax_year, exemption_value: a.ExemptionValue },
      'exemptions',
      main,
      'tax',
    )
  const loc = {
    lot: /\bLOT ([A-Z0-9]+)\b/.exec(legal)?.[1] || null,
    block: /\bBLK ([A-Z0-9]+)\b/.exec(legal)?.[1] || null,
    township: null,
    range: null,
    section: null,
  }
  await emit('location', loc)
  await emit('file', {
    name: 'Nevada County assessment roll ' + tax.tax_year + ' APN ' + a.APN,
    original_url:
      urls.roll +
      '?' +
      Object.entries(query(a.APN, main))
        .map(
          ([k, v]) =>
            k + '=' + encodeURIComponent(v[0]).replaceAll("'", '%27').replaceAll('*', '%2A'),
        )
        .join('&'),
  })
  await link('tax_has_file', 'tax', 'file')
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
