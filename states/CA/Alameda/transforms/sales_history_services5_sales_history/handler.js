const root = 'https://services5.arcgis.com/ROBnTHSNjoZ2Wm1P/arcgis/rest/services/'
const transfers = root + 'Assessor_Office_Ownership_Transfer_List/FeatureServer/1/query'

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

// Both party roles may repeat for a single recording.
function history(entries) {
  const records = new Map()
  let site, designator
  for (const { attributes: r } of entries) {
    if (
      text(r.state_cd) !== 'CA' ||
      (text(r.unit_desig) && !text(r.unit_num)) ||
      (designator !== undefined && designator !== text(r.unit_desig)) ||
      !text(r.street_name)
    )
      throw Error('Invalid transfer situs')
    designator = text(r.unit_desig)
    site = checkAddress(
      site,
      address({
        SitusStreetNumber: r.street_num,
        SitusStreetName: [r.pre_dir, r.street_name, r.street_suffix, r.post_dir]
          .map(text)
          .filter(Boolean)
          .join(' '),
        SitusUnit: r.unit_num,
        SitusCity: r.city_name,
        SitusZip: r.zip_cd,
        SitusZip_4: r.zip_plus_4,
      }),
    )
    const prefix = text(r.doc_prefix),
      series = text(r.doc_series)
    if (
      !/^\d{4}$/.test(prefix) ||
      !/^\d{1,6}$/.test(series) ||
      !Number.isFinite(r.transfer_dt) ||
      !Number.isFinite(r.doc_dt)
    )
      throw Error('Unidentified transfer')
    const instrument = prefix + series.padStart(6, '0')
    const date = new Date(r.transfer_dt).toISOString().slice(0, 10)
    const recorded = new Date(r.doc_dt).toISOString().slice(0, 10)
    if (+series === 0 || +prefix < 1853 || date < '1853-01-01' || !recorded.startsWith(prefix))
      throw invalidSourceRecord;
    const sale = { ownership_transfer_date: date }
    // Assessor's transfer-tax indication, only for a single parcel.
    const price = text(r.value_from_trans_tax)
    if (text(r.doc_parcel_count) === '1' && /^\d+(?:\.\d+)?$/.test(price) && +price > 0)
      sale.purchase_price_amount = +price
    const item = {
      instrument,
      recorded,
      sale,
      use: text(r.use_cd),
      description: text(r.use_name),
      price,
      count: text(r.doc_parcel_count),
      series,
    }
    if (records.has(instrument) && JSON.stringify(records.get(instrument)) !== JSON.stringify(item))
      throw invalidSourceRecord;
    records.set(instrument, item)
  }

  const sales = [...records.values()].sort(
    (a, b) =>
      b.sale.ownership_transfer_date.localeCompare(a.sale.ownership_transfer_date) ||
      b.instrument.localeCompare(a.instrument),
  )
  return { sales, site }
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
  const first = request('sales')
  const id = /^apn='(\d{1,3}[A-Z]?-\d{1,4}-\d{1,3}(?:-\d{1,2})?)'$/.exec(
    first.multiValueQueryString.where[0],
  )?.[1]
  if (
    !id ||
    (input.parcel_id != null && input.parcel_id !== id) ||
    (input.parcel != null && input.parcel.parcel_identifier !== id) ||
    captures.length !== 1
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
      q.where[0] !== "apn='" + id + "'" ||
      q.outFields.length !== 1 ||
      q.outFields[0] !== '*' ||
      d.error ||
      d.exceededTransferLimit ||
      !Array.isArray(d.features) ||
      d.features.some(
        (x) => x.attributes?.apn?.trim() !== id || x.attributes.sort_apn !== sortKey(id),
      )
    )
      throw invalidSourceRecord;
    await source(name)
    return d
  }

  const { features: entries } = await features('sales', transfers)
  if (!entries.length) throw Error('No published transfers')
  const { sales, site } = history(entries)
  const use = sales[0].use

  await emit('normalized_address', site, 'sales')
  await emit('property', propertyFor(entries[0].attributes.apn.trim(), use), 'sales')
  // Required relationship. The table provides neither coordinates nor a legal location.
  await emit('location', { block: null, section: null, township: null, range: null }, 'sales')
  await link('property_has_location', 'property', 'location')
  await link('property_has_address', 'property', 'normalized_address')
  for (const [i, { instrument, recorded, sale, series }] of sales.entries()) {
    const name = 'sales_history_' + instrument,
      file = 'file_' + instrument
    await emit(name, sale, 'sales', 'sales_history')
    await emit(
      file,
      {
        name: 'Alameda ownership transfer ' + instrument + ' recorded ' + recorded,
        original_url:
          transfers +
          '?where=apn%3D%27' +
          id +
          '%27%20AND%20doc_prefix%3D%27' +
          instrument.slice(0, 4) +
          '%27%20AND%20doc_series%3D%27' +
          series +
          '%27&outFields=%2A&f=json',
      },
      'sales',
      'file',
    )
    await link('property_has_file', 'property', file)
    // The group allows only one primary transfer and one primary file link.
    if (!i) {
      await link('property_has_sales_history', 'property', name)
      await link('sales_history_has_file', name, file)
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
