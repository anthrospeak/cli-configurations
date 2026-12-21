// Rome-Floyd GIS, CurrentParcels June 2026. Only LOCATION is the property address.
const url =
  'https://services2.arcgis.com/nV67H1IJR8GS6SAA/arcgis/rest/services/CurrentParcels/FeatureServer/0/query'
const clean = (v) =>
  String(v ?? '')
    .trim()
    .replace(/\s+/g, ' ')
    .toUpperCase()
const valid = (id) => typeof id === 'string' && /^[A-Z]\d{2}[A-Z]?\d{3}[A-Z0-9]{0,6}$/.test(id)
const key = (id) => id.replace(/^([A-Z]\d\d)(?=\d)/, '$1 ')
const query = (id) => ({
  where: ["Parcel_No='" + key(id) + "'"],
  outFields: ['*'],
  outSR: ['4326'],
  returnCentroid: ['true'],
  returnGeometry: ['false'],
  f: ['json'],
})
const missing =
  /\b(?:UNASSIGNED|UNNAMED|UNADDRESSED|UNKNOWN|UNAVAILABLE|UNLISTED|UNDISCLOSED|UNDEVELOPED|UNASSIGNABLE|UNK|UNDEFINED|UNDETERMINED|VACANT|PENDING|MULTIPLE|VARIOUS|NONE|NULL|NA|N A|NO (?:NAME|ADDRESS|STREET)|NOT (?:APPLICABLE|ASSIGNED|AVAILABLE|PROVIDED|KNOWN)|REDACTED|NONAME|NO SITUS|NO LOCATION|T\.B\.D|TBD|TBA|X+)\b/
const direction = /^(?:N|S|E|W|NE|NW|SE|SW)$/
const suffixes =
  'Ave Blvd Cir Ct Dr Hwy Ln Loop Pkwy Pl Rd Rdg Sq St Ter Trce Trl Vw Way Xing Pt Cv Bnd Run Walk Ext'.split(
    ' ',
  )
function address(raw, legal = '') {
  const line = clean(raw)
  const m =
    /^([1-9]\d*[A-Z]?) (?:#([A-Z0-9-]+) )?(.+?)(?: (?:#|UNIT |APT |STE |SUITE ) *([A-Z0-9-]+))?$/.exec(
      line,
    )
  if (
    !m ||
    missing.test(line) ||
    /\b(?:P\.?\s*O\.? BOX|PRIVATE MAILBOX|GENERAL DELIVERY|N\/A)\b/.test(line)
  )
    throw Error('Missing or placeholder Floyd address')
  const unit = m[4] || m[2] || null
  const condo = /\bCONDOS?\b|\bCONDOMINIUMS?\b/.test(legal)
  const other = [...legal.matchAll(/\bUNIT\s*#?([A-Z0-9-]+)\b/g)]
  if (
    (m[2] && m[4] && m[2] !== m[4]) ||
    (unit && !/^(?!0+$)(?!APT$|UNIT$|STE$|SUITE$)[A-Z0-9]+(?:-[A-Z0-9]+)*$/.test(unit)) ||
    (condo && !unit) ||
    other.some((x) => x[1] !== unit)
  )
    throw invalidSourceRecord;
  const words = m[3].split(' ')
  let number = m[1]
  // The assessor places single-letter house suffixes in NUMBER before the road name.
  if (words.length >= 3 && /^[A-Z]$/.test(words[0]) && !direction.test(words[0]))
    number += ' ' + words.shift()
  const pre = words.length >= 3 && direction.test(words[0]) ? words.shift() : null
  const post = words.length >= 3 && direction.test(words.at(-1)) ? words.pop() : null
  const last = words.at(-1)
  const suffix =
    {
      ROAD: 'Rd',
      AVENUE: 'Ave',
      LANE: 'Ln',
      DRIVE: 'Dr',
      STREET: 'St',
      HIGHWAY: 'Hwy',
      CIRCLE: 'Cir',
      COURT: 'Ct',
      TRAIL: 'Trl',
      BOULEVARD: 'Blvd',
    }[last] || suffixes.find((t) => t.toUpperCase() === last)
  if (suffix) words.pop()
  const street = words.join(' ')
  if (
    !suffix ||
    /^\d+\s+/.test(street) ||
    /\b(?:APT|UNIT|SUITE|STE|LOT|BLDG|TRLR)[0-9]/.test(street) ||
    !/[A-Z]/.test(street) ||
    !/^[A-Z0-9][A-Z0-9 '.-]*$/.test(street) ||
    words.some((w) => direction.test(w)) ||
    /\b(?:PO BOX|P O BOX|UNIT|LOT|BLDG|SUITE|STE|APT|TRLR|ROOM|FLOOR|RD|DR|AVE|LN|HWY|CT|CIR|WAY|PL|TRL)\b/.test(
      street,
    )
  )
    throw invalidSourceRecord;
  return {
    street_number: number,
    street_name: street,
    street_suffix_type: suffix,
    street_pre_directional_text: pre,
    street_post_directional_text: post,
    unit_identifier: unit,
    route_number: null,
    city_name: null,
    postal_code: null,
    plus_four_postal_code: null,
    state_code: 'GA',
    country_code: 'US',
    county_name: 'Floyd',
  }
}
function point(x, y) {
  return (
    Number.isFinite(x) && Number.isFinite(y) && x > -85.49 && x < -84.99 && y > 34.06 && y < 34.6
  )
}
function unpack(data, id) {
  if (
    !valid(id) ||
    data.error ||
    data.exceededTransferLimit ||
    data.spatialReference?.wkid !== 4326 ||
    data.geometryType !== 'esriGeometryPolygon' ||
    !Array.isArray(data.features) ||
    !data.features.length
  )
    throw invalidSourceRecord;
  const f = data.features[0],
    a = f.attributes
  if (
    !a ||
    !Number.isSafeInteger(a.OBJECTID) ||
    a.OBJECTID <= 0 ||
    a.Parcel_No !== key(id) ||
    typeof a.LOCATION !== 'string' ||
    !point(f.centroid?.x, f.centroid?.y)
  )
    throw invalidSourceRecord;
  const legal = clean(a.LEGAL_DESC)
  const site = address(a.LOCATION, legal)
  if (data.features.length !== 1) throw invalidSourceRecord;
  if (a.qpublic && /([?&])KeyValue=([^&]+)/i.exec(a.qpublic)?.[2]?.replace(/%20/g, ' ') !== key(id))
    throw invalidSourceRecord;
  return { a, site, legal, centroid: f.centroid, rows: data.features.map((v) => v.attributes) }
}
function valuations(a) {
  const years = Object.keys(a)
    .filter((k) => /^VALUE_\d{4}$/.test(k))
    .map((k) => Number(k.slice(6)))
    .sort((x, y) => y - x)
  if (years[0] !== 2026) throw invalidSourceRecord;
  const result = []
  for (const year of years) {
    const value = a['VALUE_' + year]
    if (value == null || value === 0) continue
    if (!Number.isSafeInteger(value) || value < 0 || year < 1900)
      throw invalidSourceRecord;
    const tax = {
      tax_year: year,
      property_market_value_amount: value,
      property_building_amount: null,
      monthly_tax_amount: null,
      period_start_date: null,
      period_end_date: null,
    }
    // Only the latest roll has a land/improvement split.
    if (year === 2026) {
      const parts = [a.LAND_VAL, a.IMP_VAL]
      if (parts.some((v) => v != null && (!Number.isSafeInteger(v) || v < 0)))
        throw Error('Invalid current valuation components')
      if (parts.every((v) => v != null)) {
        if (a.LAND_VAL + a.IMP_VAL !== value) throw Error('Conflicting current appraisal')
        tax.property_land_amount = a.LAND_VAL
        tax.property_building_amount = a.IMP_VAL
      }
    }
    result.push(tax)
  }
  return result
}
async function mapPreparedRecord({ input, writeJson, writeRelationship, readCaptureBytes }) {
  const captures = input.captures.captures
  const selector = captures.find((c) => c.name === 'parcel')?.request?.multiValueQueryString
    ?.where?.[0]
  const id = /^Parcel_No='([A-Z0-9 ]+)'$/.exec(selector)?.[1].replace(' ', '')
  if (!valid(id)) throw invalidSourceRecord;
  const link = (type, from, to) =>
    writeRelationship({ name: [type, from, to].join('_'), type, from, to })
  const source = (name) => 'source_http_request_' + name
  const seen = new Set()
  async function read(name, want) {
    const req = captures.find((c) => c.name === name)?.request,
      q = req?.multiValueQueryString
    if (
      seen.has(name) ||
      req?.url !== url ||
      req.method !== 'GET' ||
      Object.keys(req).some((k) => !['method', 'url', 'multiValueQueryString'].includes(k)) ||
      !q ||
      Object.keys(q).length !== Object.keys(want).length ||
      Object.entries(want).some(
        ([k, v]) => !Array.isArray(q[k]) || q[k].length !== 1 || q[k][0] !== v[0],
      )
    )
      throw Error('Unexpected Floyd evidence ' + name)
    seen.add(name)
    await writeJson(source(name), req)
    if (input.capture_documents)
      await link(
        'source_http_request_has_source_document',
        source(name),
        input.capture_documents[name],
      )
    return JSON.parse(readCaptureBytes(name).toString())
  }
  async function entity(type, record, index = '') {
    const name = type + index
    await writeJson(name, record)
    await link(type + '_has_source_http_request', name, source('parcel'))
    return name
  }
  const data = await read('parcel', query(id))
  const { a, site, legal, centroid, rows } = unpack(data, id)
  const condo = /\b(?:CONDOS?|CONDOMINIUMS?)\b/.test(legal)
  const property = {
    parcel_identifier: a.Parcel_No,
    property_type: condo ? 'Condominium' : 'LandParcel',
    property_legal_description_text: legal && !missing.test(legal) ? legal : null,
  }
  const plat = /^UNIT\s*#?[A-Z0-9-]+\s+([A-Z0-9 \x27-]+ CONDOS?)\s+PB\s*\d+-\d+$/.exec(legal)
  if (plat && !missing.test(plat[1])) property.subdivision = plat[1]
  const use = {
    A: 'Agricultural',
    V: 'Conservation',
    I: 'Industrial',
    R: 'Residential',
    C: 'Commercial',
    T: 'TransitionalProperty',
    U: 'Utility',
  }[clean(a.DIGCLASS)]
  if (use) property.property_usage_type = use

  await entity('property', property)
  await link('property_has_address', 'property', await entity('normalized_address', site))
  const loc = {
    longitude: centroid.x,
    latitude: centroid.y,
    lot: /^(?:LOT|LT)\s*(\d+[A-Z]?)\b/.exec(legal)?.[1] || null,
    block: /\b(?:BLK|BLOCK)\s*([A-Z0-9]+)\b/.exec(legal)?.[1] || null,
    section: null,
    range: null,
    township: null,
  }
  await link('property_has_location', 'property', await entity('location', loc))
  const original_url =
    url +
    '?' +
    Object.entries(query(id))
      .map(
        ([k, v]) =>
          k + '=' + encodeURIComponent(v[0]).replaceAll("'", '%27').replaceAll('*', '%2A'),
      )
      .join('&')
  await link(
    'property_has_file',
    'property',
    await entity('file', { name: 'Rome-Floyd GIS CurrentParcels June 2026 ' + id, original_url }),
  )
  const annual = valuations(a)
  if (!annual.length) throw Error('No Floyd valuations')
  const district = clean(a.TAXDISTRIC)
  if (district === '02-COUNTY') {
    await entity('tax_authority', {
      authority_name: 'Floyd County',
      authority_category: 'County',
      authority_account_identifier: null,
    })
    await link('property_has_tax_authority', 'property', 'tax_authority')
  }
  for (const tax of annual) {
    const name = await entity('tax', tax, '_' + tax.tax_year)
    await link('property_has_tax', 'property', name)
    await link('tax_has_file', name, 'file')
    if (tax.tax_year === 2026 && district === '02-COUNTY')
      await link('tax_has_authority', name, 'tax_authority')
    if (tax.tax_year === 2026 && /^S[1-9](?:L[0-9A-Z]+)?$/.test(clean(a.HOMEEXEMPT))) {
      const exemption = await entity('tax_exemption', {
        tax_year: tax.tax_year,
        exemption_type: 'Homestead',
      })
      await link('tax_has_exemptions', name, exemption)
    }
  }
  if (seen.size !== captures.length) throw invalidSourceRecord;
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
