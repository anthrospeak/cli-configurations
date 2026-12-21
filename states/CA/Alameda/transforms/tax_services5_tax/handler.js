const root = 'https://services5.arcgis.com/ROBnTHSNjoZ2Wm1P/arcgis/rest/services/'
function roll(year) {
  return (
    root +
    'Assessor_Office_Secured_Tax_Roll_' +
    year +
    '_to_' +
    (year + 1) +
    '/FeatureServer/' +
    (year === 2026 ? 6 : year === 2021 ? 1 : 0) +
    '/query'
  )
}

const text = (value) =>
  String(value ?? '')
    .trim()
    .replace(/\s+/g, ' ')
    .toUpperCase()
const aliases = {
  AVENUE: 'AVE',
  STREET: 'ST',
  DRIVE: 'DR',
  ROAD: 'RD',
  LANE: 'LN',
  PLACE: 'PL',
  TERRACE: 'TER',
  COURT: 'CT',
  CIRCLE: 'CIR',
  BOULEVARD: 'BLVD',
  PARKWAY: 'PKWY',
  HIGHWAY: 'HWY',
  TRAIL: 'TRL',
}
function street(line) {
  const words = text(line).replace(/\./g, '').split(' ')
  const last = words.length - 1
  if (last > 0 && Object.hasOwn(aliases, words[last])) words[last] = aliases[words[last]]
  return words.join(' ')
}
function address(row) {
  const parts = street(row.SitusStreetName).split(' ')
  const direction = /^(N|NE|E|SE|S|SW|W|NW)$/
  const pre = parts.length > 1 && direction.test(parts[0]) ? parts.shift() : null
  const post = parts.length > 1 && direction.test(parts[parts.length - 1]) ? parts.pop() : null
  const suffix =
    parts.length > 1 &&
    /^(AVE|ST|DR|RD|TER|LN|CT|WAY|PL|BLVD|CIR|TRL|PKWY|CMN|PLZ|LOOP|SQ|HWY|PT|PATH|WALK|ROW|ALY|VW|CV|GLN|RDG|HTS|VIS|XING|EXPY|RUN|PARK|BND|HL|GRV|CRK)$/.test(
      parts[parts.length - 1],
    )
      ? parts.pop()
      : null
  const number = text(row.SitusStreetNumber),
    city = text(row.SitusCity),
    zip = text(row.SitusZip)
  const missing =
    /^(?:N\/?A|UNKNOWN|UNK|NONE|NULL|NOT (?:AVAILABLE|ASSIGNED|APPLICABLE)|NO (?:ADDRESS|SITUS)|UNASSIGNED|UNNAMED|TBD|VACANT|[0 -]+)$/
  const unit = text(row.SitusUnit)
  const plus = text(row.SitusZip_4)
  if (
    !/^[1-9]\d*(?:[A-Z]|-\d+| 1\/2)?$/.test(number) ||
    !/[A-Z]/.test(parts.join(' ')) ||
    missing.test(parts.join(' ')) ||
    /^(?:P\s*O BOX|POST OFFICE BOX|GENERAL DELIVERY)\b|#|\b(?:UNIT|APT|STE|SUITE)\b/.test(
      parts.join(' '),
    ) ||
    !/^[A-Z][A-Z '-]*$/.test(city) ||
    missing.test(city) ||
    !/^9\d{4}$/.test(zip) ||
    zip === '99999' ||
    (unit && (missing.test(unit) || !/[A-Z0-9]/.test(unit))) ||
    (plus && !/^\d{4}$/.test(plus))
  )
    throw invalidSourceRecord;
  return {
    street_number: number,
    street_name: parts.join(' '),
    street_pre_directional_text: pre,
    street_post_directional_text: post,
    street_suffix_type: suffix ? suffix[0] + suffix.slice(1).toLowerCase() : null,
    unit_identifier: unit || null,
    route_number: null,
    city_name: city,
    county_name: 'Alameda',
    state_code: 'CA',
    country_code: 'US',
    postal_code: zip,
    plus_four_postal_code: plus && plus !== '0000' ? plus : null,
  }
}

function propertyFor(id, use) {
  const value = {
    parcel_identifier: id,
    property_type: 'LandParcel',
    property_legal_description_text: null,
  }
  // Assessor use labels SFR, 2plex/duplex and Condo-Res.
  if (['1100', '2200', '7300'].includes(use)) {
    value.property_usage_type = 'Residential'
    if (use === '2200') value.structure_form = 'Duplex'
    if (use === '7300') value.property_type = 'Unit'
  }
  return value
}

// The fixed-width key also encodes the book letter and the optional subparcel.
function sortKey(id) {
  const [, book, letter, page, parcel, sub = '0'] = /^(\d+)([A-Z]?)-(\d+)-(\d+)(?:-(\d+))?$/.exec(
    id,
  )
  return (
    book.padStart(3, '0') +
    (letter || ' ') +
    page.padStart(4, '0') +
    parcel.padStart(3, '0') +
    sub.padStart(2, '0')
  )
}

function checkAddress(previous, next) {
  if (previous && JSON.stringify(previous) !== JSON.stringify(next))
    throw Error('Conflicting situs or unit')
  return next
}

function assessment(r, year) {
  const { Land, Imps, HOEX, OTEX, Total_Net_Value } = r
  if (
    text(r.Delete_Date) ||
    ![Land, Imps, HOEX, OTEX, Total_Net_Value].every((x) => Number.isFinite(x) && x >= 0)
  )
    throw Error('Incomplete or inactive secured roll')
  const gross = Land + Imps
  const extra = [r.CLCA_Land, r.CLCA_Imps, r.Fixtures, r.BPP, r.HPP]
  const reconciled = Total_Net_Value + HOEX + OTEX === gross
  if (!reconciled && extra.every((x) => x === 0)) throw Error('Conflicting assessment total')
  const value = {
    tax_year: year,
    property_building_amount: Imps,
    property_land_amount: Land,
    property_exemption_amount: HOEX + OTEX,
    property_taxable_value_amount: Total_Net_Value,
    monthly_tax_amount: null,
    period_start_date: year + '-07-01',
    period_end_date: year + 1 + '-06-30',
  }

  if (reconciled) value.property_assessed_value_amount = gross
  return value
}
async function mapPreparedRecord({ input, readCapture, writeJson, writeRelationship }) {
  const captures = input.captures.captures
  function request(name) {
    const matches = captures.filter((c) => c.name === name)
    if (matches.length !== 1) throw Error('Expected one capture ' + name)
    return matches[0].request
  }
  const link = (type, from, to) =>
    writeRelationship({ type, name: 'rel_' + from + '_to_' + to, from, to })
  async function source(name) {
    const key = 'source_http_request_' + name
    await writeJson(key, request(name))
    await link('source_http_request_has_source_document', key, input.capture_documents[name])
  }
  async function emit(name, value, origin, type = name) {
    await writeJson(name, value)
    await link(type + '_has_source_http_request', name, 'source_http_request_' + origin)
  }
  const first = request('roll2019')
  const id = /^Print_Parcel='(\d{1,3}[A-Z]?-\d{1,4}-\d{1,3}(?:-\d{1,2})?)'$/.exec(
    first.multiValueQueryString.where[0],
  )?.[1]
  if (
    !id ||
    (input.parcel_id != null && input.parcel_id !== id) ||
    (input.parcel != null && input.parcel.parcel_identifier !== id) ||
    captures.length !== 8
  )
    throw invalidSourceRecord;
  async function features(name, url) {
    const r = request(name)
    const d = JSON.parse(await readCapture(name))
    const q = r.multiValueQueryString
    if (
      r.method !== 'GET' ||
      r.url !== url ||
      q.where.length !== 1 ||
      q.where[0] !== "Print_Parcel='" + id + "'" ||
      q.outFields.length !== 1 ||
      q.outFields[0] !== '*' ||
      d.error ||
      d.exceededTransferLimit ||
      !Array.isArray(d.features) ||
      d.features.some(
        (x) =>
          x.attributes?.Print_Parcel?.trim() !== id || x.attributes.Sort_Parcel !== sortKey(id),
      )
    )
      throw invalidSourceRecord;
    await source(name)
    return d
  }

  const assessments = []
  let latest, site, use, parcel
  for (let year = 2019; year <= 2026; year++) {
    const origin = 'roll' + year
    const { features: entries } = await features(origin, roll(year))
    if (!entries.length) continue
    if (entries.length !== 1) throw Error('Ambiguous secured roll')
    const r = entries[0].attributes
    site = checkAddress(
      site,
      address({
        SitusStreetNumber: r.Situs_Street_Number,
        SitusStreetName: r.Situs_Street_Name,
        SitusUnit: r.Situs_Unit,
        SitusCity: r.Situs_City,
        SitusZip: r.Situs_Zip,
        SitusZip_4: r.Situs_Zip___4,
      }),
    )
    latest = origin
    use = text(r.Use_Code)
    parcel = r.Print_Parcel.trim()
    const value = assessment(r, year)

    assessments.push({ year, value, origin })
  }
  if (!latest) throw Error('No annual assessments')

  await emit('normalized_address', site, latest)
  await emit('property', propertyFor(parcel, use), latest)
  // Required relationship. The table provides neither coordinates nor a legal location.
  await emit('location', { block: null, section: null, township: null, range: null }, latest)
  await link('property_has_location', 'property', 'location')
  await link('property_has_address', 'property', 'normalized_address')
  for (const { year, value, origin } of assessments) {
    const name = 'tax_' + year,
      file = 'file_' + year
    await emit(name, value, origin, 'tax')
    await emit(
      file,
      {
        name: 'Alameda County secured roll ' + year + '-' + (year + 1) + ' APN ' + id,
        original_url:
          roll(year) +
          '?where=Print_Parcel%3D%27' +
          id +
          '%27&outFields=%2A&returnGeometry=false&f=json',
      },
      origin,
      'file',
    )
    await link('property_has_file', 'property', file)
    await link('tax_has_file', name, file)
    await link('property_has_tax', 'property', name)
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
