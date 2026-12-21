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
    throw invalidSourceRecord;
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
    throw invalidSourceRecord;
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
    throw invalidSourceRecord;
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
    throw invalidSourceRecord;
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
    throw invalidSourceRecord;
  if (
    field(s, 'Property Type') !== clean(a.LandUseCodeDescription) ||
    field(s, 'Legal Description') !== clean(a.LegalDescription)
  )
    throw Error('Contradictory property details')
  return { a, site }
}

const transferUrl = (a) =>
  'https://pride.kentcountyde.gov/propertyinfo/transfers/' + a.ParcelID.replace(/ /g, '%20')
function history(html, a, report) {
  const titles = [...html.matchAll(/<h3[^>]*>\s*Property Information - ([^<]+)<\/h3>/gi)]
  if (
    titles.length !== 1 ||
    clean(titles[0][1]) !==
      clean(a.FormattedLocation + ', ' + a.LocationCity + ' - (' + a.ParcelID + ')') ||
    !html.includes('Transfer Information') ||
    !html.includes('</html>')
  )
    throw invalidSourceRecord;
  function day(raw) {
    if (!raw || raw === '1/1/1900' || raw === '12/30/1899') return null
    const m = /^(\d{1,2})\/(\d{1,2})\/(\d{4})$/.exec(raw)
    if (!m) throw Error('Invalid sale date')
    const date = m[3] + '-' + m[1].padStart(2, '0') + '-' + m[2].padStart(2, '0')
    if (date < '1800-01-01' || date > '2100-01-01' || new Date(date).toISOString().slice(0, 10) !== date)
      throw invalidSourceRecord;
    return date
  }
  const rows = html.split('>Recorded Date:</label>').slice(1)
  if (!rows.length || rows.length !== html.split('>Sale Date:</label>').length - 1)
    throw invalidSourceRecord;
  const dates = new Set(),
    instruments = new Map()
  const printed = report.split('<b>Recorded Date:</b>').slice(1)
  if (printed.length > rows.length) throw invalidSourceRecord;
  for (const [i, row] of rows.entries()) {
    const get = (label) => {
      const parts = row.split('>' + label + ':</label>')
      if (parts.length !== 2) throw Error('Missing or duplicate transfer field')
      return clean(parts[1].split('<')[0])
    }
    const recorded = day(clean(row.split('<')[0])),
      sold = day(get('Sale Date')),
      instrument = get('Doc/Cert#')
    if (
      i < printed.length &&
      (day(field(printed[i], 'Sale Date')) !== sold || field(printed[i], 'Price') !== get('Sale Price'))
    )
      throw invalidSourceRecord;
    if (instrument && instrument !== '0') {
      const key = [recorded, sold, get('Sale Price')].join('/')
      if (instruments.has(instrument) && instruments.get(instrument) !== key)
        throw invalidSourceRecord;
      instruments.set(instrument, key)
    }
    // A recording date alone cannot establish the date of sale. Several
    // grantor rows can share a date. The ledger has no parcel allocation flag.
    if (sold) dates.add(sold)
  }
  if (!dates.size) throw Error('No dated transfer')
  return [...dates].sort().reverse()
}
async function mapPreparedRecord({ input, readCapture, writeJson, writeRelationship }) {
  const captures = input.captures.captures,
    req = captures.find((c) => c.name === 'record')?.request
  if (captures.length !== 2 || req?.method !== 'GET' || req.url !== url.slice(0, -1) || req.body != null)
    throw invalidSourceRecord;
  function verify(q) {
    const actual = req.multiValueQueryString
    if (
      !actual ||
      Object.keys(actual).length !== Object.keys(q).length ||
      Object.keys(q).some((k) => JSON.stringify(q[k]) !== JSON.stringify(actual[k]))
    )
      throw Error('Conflicting record selector')
  }
  const link = (type, from, to) =>
    writeRelationship({ type, from, to, name: 'relationship_' + type + '_' + from + '_' + to })
  const source = 'source_http_request_record'
  await writeJson(source, req)
  if (input.capture_documents?.record)
    await link('source_http_request_has_source_document', source, input.capture_documents.record)
  async function entity(type, value, name = type) {
    await writeJson(name, value)
    await link(type + '_has_source_http_request', name, source)
  }
  const value = (s) => (clean(s) && !unknown.test(clean(s)) && !/^0+$/.test(clean(s)) ? clean(s) : null)

  const s = await readCapture('record')
  const { a, site } = card(s, req.multiValueQueryString?.propertyid?.[0])
  verify(query(a.PropertyID))
  const property = {
    parcel_identifier: a.PropertyID,
    property_type: 'LandParcel',
    property_legal_description_text: value(a.LegalDescription),
  }
  if (a.LandUseCode === 'R') property.property_usage_type = 'Residential'
  if (a.LandUseCodeDescription === 'Single Family Dwelling') property.property_type = 'SingleFamily'
  if (a.LandUseCodeDescription === 'Residential - Vacant Land') property.build_status = 'VacantLand'
  if (a.ImprovedStatusDescription === 'IMPROVED') property.build_status = 'Improved'
  if (a.YearBuilt > 0) {
    if (
      !Number.isInteger(a.YearBuilt) ||
      a.YearBuilt < 1600 ||
      a.YearBuilt > a.YearID + 1 ||
      property.build_status === 'VacantLand'
    )
      throw Error('Conflicting construction year')
    property.property_structure_built_year = a.YearBuilt
    if (field(s, 'Year Built') !== String(a.YearBuilt)) throw invalidSourceRecord;
    if (/^TWNHSE/.test(field(s, 'Building Type'))) property.structure_form = 'TownhouseRowhouse'
  }
  if (a.TotalFinishedArea >= 10) property.livable_floor_area = String(a.TotalFinishedArea)
  if (value(a.SubdivisionDescription)) property.subdivision = value(a.SubdivisionDescription)
  if (value(a.Zone1)) property.zoning = value(a.Zone1)
  await entity('property', property)
  await entity('normalized_address', site)
  await link('property_has_address', 'property', 'normalized_address')
  await entity('location', {
    lot: value(a.Lot),
    block: value(a.Block),
    section: value(a.Section),
    range: value(a.Range),
    township: null,
  })
  await link('property_has_location', 'property', 'location')
  await entity('file', {
    name: 'Kent County Levy Court property record',
    original_url: url + '?propertyid=' + a.PropertyID,
  })
  await link('property_has_file', 'property', 'file')

  const request = captures.find((c) => c.name === 'transfers')?.request
  if (
    request?.method !== 'GET' ||
    request.url !== transferUrl(a) ||
    request.body != null ||
    Object.keys(request.multiValueQueryString ?? {}).length
  )
    throw Error('Conflicting transfer request')
  const rows = history(await readCapture('transfers'), a, s)
  const src = 'source_http_request_transfers'
  await writeJson(src, request)
  if (input.capture_documents?.transfers)
    await link('source_http_request_has_source_document', src, input.capture_documents.transfers)
  const file = 'file_transfers'
  await writeJson(file, {
    name: 'Kent County Levy Court transfer ledger',
    original_url: transferUrl(a) + '/',
  })
  await link('file_has_source_http_request', file, src)
  for (const [i, day] of rows.entries()) {
    const name = 'sales_history_' + i
    await writeJson(name, { ownership_transfer_date: day })
    await link('sales_history_has_source_http_request', name, src)
    if (i === 0) await link('sales_history_has_file', name, file)
    if (i === 0) await link('property_has_sales_history', 'property', name)
  }
}

const invalidSourceRecord = Symbol("invalidSourceRecord")


async function transformReport(context) {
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

// Read only this report's captures. Keep original request objects and map
// each local name back to the actual embedded document in the shared ZIP.
export async function handler(context) {
  const archive = context.input?.captures
  if (!Array.isArray(archive?.captures)) return context.block('UNSUPPORTED_CAPTURE_FORMAT')
  const captures = [], names = new Map(), documents = Object.create(null)
  for (const item of archive.captures) {
    const parts = /^([cst]+)-(.+)$/.exec(item?.name)
    if (!parts || !item.request) return context.reject('INVALID_CAPTURE_METADATA')
    if (!parts[1].includes('s')) continue
    const name = parts[2]
    if (names.has(name)) return context.reject('DUPLICATE_CAPTURE')
    names.set(name, item.name)
    documents[name] = context.input.capture_documents?.[item.name]
    captures.push({ ...item, name })
  }
  if (!captures.length) return context.reject('MISSING_REPORT')
  function resolve(name) {
    if (!names.has(name)) throw Error('UNKNOWN_CAPTURE')
    return names.get(name)
  }
  return transformReport({
    ...context,
    input: { ...context.input, capture_documents: documents, captures: { ...archive, captures } },
    readCapture: name => context.readCapture(resolve(name)),
    readCaptureBytes: name => context.readCaptureBytes(resolve(name)),
  })
}
