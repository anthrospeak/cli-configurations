const norm = (s) =>
  String(s ?? '')
    .trim()
    .toUpperCase()
    .replace(/\./g, '')
    .replace(/\s+/g, ' ')
const suffix = {
  AV: 'Ave',
  AVE: 'Ave',
  AVENUE: 'Ave',
  DR: 'Dr',
  DRIVE: 'Dr',
  RD: 'Rd',
  ROAD: 'Rd',
  PKWY: 'Pkwy',
  PARKWAY: 'Pkwy',
  CIR: 'Cir',
  CIRCLE: 'Cir',
  CT: 'Ct',
  COURT: 'Ct',
  LN: 'Ln',
  LANE: 'Ln',
  HWY: 'Hwy',
  HIGHWAY: 'Hwy',
  ST: 'St',
  STREET: 'St',
  TRL: 'Trl',
  TRAIL: 'Trl',
  PL: 'Pl',
  PLACE: 'Pl',
  BLVD: 'Blvd',
  BOULEVARD: 'Blvd',
  WAY: 'Way',
  TER: 'Ter',
  RUN: 'Run',
  LOOP: 'Loop',
  XING: 'Xing',
}
function siteAddress(raw) {
  const line = norm(raw)
  const unit = line.match(/,? (?:APT|UNIT|STE|SUITE|#) *([A-Z0-9-]+)$/)
  const parts = (unit ? line.slice(0, unit.index) : line).split(' ')
  const street_number = parts.shift()
  const dir = (s) =>
    ({ NORTH: 'N', SOUTH: 'S', EAST: 'E', WEST: 'W' })[s] ||
    (/^(?:N|S|E|W|NE|NW|SE|SW)$/.test(s) ? s : null)
  const street_post_directional_text = dir(parts.at(-1))
  if (street_post_directional_text) parts.pop()
  const street_suffix_type = suffix[parts.pop()]
  const street_pre_directional_text = parts.length > 1 ? dir(parts[0]) : null
  if (street_pre_directional_text) parts.shift()
  const street_name = parts.join(' ')
  if (
    parts
      .slice(0, -1)
      .some((word, i) => suffix[word] && /^\d/.test(parts[i + 1]))
  )
    throw Error('Multiple numbered streets')
  if (
    !/^[1-9]\d{0,6}[A-Z]?$/.test(street_number) ||
    !street_suffix_type ||
    !/^[A-Z0-9'-]+(?: [A-Z0-9'-]+)*$/.test(street_name) ||
    !/[A-Z]/.test(street_name) ||
    /\b(?:UNKNOWN|UNK|NONE|NULL|VACANT|NOT AVAILABLE|UNDETERMINED|TBA|UNASSIGNED|UNNAMED|TBD|UNAVAILABLE|NOT ASSIGNED|NO ADDRESS|LOT|TRACT|BOX|UNIT|APT|MULTIPLE)\b/.test(
      street_name,
    ) ||
    /^(?:UNKNOWN|NONE|NULL|TBD)$/.test(unit?.[1])
  )
    throw invalidSourceRecord;
  return {
    country_code: 'US',
    state_code: 'SC',
    county_name: 'York',
    city_name: null,
    postal_code: null,
    plus_four_postal_code: null,
    street_number,
    street_name,
    street_pre_directional_text,
    street_post_directional_text,
    street_suffix_type,
    unit_identifier: unit?.[1] || null,
    route_number: null,
  }
}
async function mapPreparedRecord({
  input,
  readCapture,
  writeJson,
  writeRelationship,
}) {
  const captures = input.captures.captures
  const requests = {}
  const link = (type, from, to) =>
    writeRelationship({ type, name: 'rel_' + from + '_' + to, from, to })
  for (const { name, request } of captures) {
    requests[name] = request
    const key = 'source_http_request_' + name
    await writeJson(key, request)
    await link(
      'source_http_request_has_source_document',
      key,
      input.capture_documents[name],
    )
  }
  async function emit(type, key, value, source) {
    await writeJson(key, value)
    await link(
      type + '_has_source_http_request',
      key,
      'source_http_request_' + source,
    )
  }

  const id = requests.search1.body.match(/&searchQuery=(\d{10})&/)?.[1]
  if (
    !id ||
    (input.captures.request_identifier != null &&
      input.captures.request_identifier !== id)
  )
    throw invalidSourceRecord;
  await emit(
    'property',
    'property',
    {
      parcel_identifier: id,
      property_type: 'LandParcel',
      property_legal_description_text: null,
    },
    'bill1',
  )
  const sites = []
  let lot = null,
    lotSource = 'bill1'

  // The index contains amounts paid. The individual receipt supplies
  // the actual levy, its parcel number and the annual valuations.
  const bills = []
  let total = null,
    seen = 0
  for (const c of captures.filter((c) => /^search\d+$/.test(c.name))) {
    if (!c.request.body.includes('&searchQuery=' + id + '&'))
      throw invalidSourceRecord;
    const data = JSON.parse(await readCapture(c.name))
    if (total === null) total = data.totalRecords
    seen += data.records.length
    if (
      data.totalRecords !== total ||
      !c.request.body.includes('&page=' + data.currentPage + '&') ||
      c.name !== 'search' + data.currentPage
    )
      throw Error('Tax page mismatch')
    if (
      !data.success ||
      data.totalPages !==
        captures.filter((x) => x.name.startsWith('search')).length
    )
      throw invalidSourceRecord;
    bills.push(...data.records.filter((r) => r.recordType === 'Property'))
  }
  if (
    seen !== total ||
    !bills.length ||
    bills.length !== captures.filter((c) => c.name.startsWith('bill')).length
  )
    throw invalidSourceRecord;
  await emit(
    'tax_authority',
    'tax_authority',
    {
      authority_name: 'York County',
      authority_category: 'County',
      authority_account_identifier: null,
    },
    'search1',
  )
  await link('property_has_tax_authority', 'property', 'tax_authority')

  if (new Set(bills.map((b) => b.receiptNumber)).size !== bills.length)
    throw Error('Duplicate tax receipt')
  for (const [i, row] of bills.entries()) {
    const source = 'bill' + (i + 1)
    const html = await readCapture(source)
    function field(key) {
      const value = html
        .match(new RegExp('id="' + key + '">([^<]*)<'))?.[1]
        .trim()
      if (html.split('id="' + key + '"').length !== 2 || !value)
        throw invalidSourceRecord;
      return value
    }
    function money(key) {
      const raw = field(key)
      if (!/^-?\$[0-9]+(?:,\d{3})*(?:\.\d{2})?$/.test(raw))
        throw Error('Invalid tax currency')
      const amount = Number(raw.replace(/[$,]/g, ''))
      if (!Number.isFinite(amount)) throw invalidSourceRecord;
      return amount
    }
    if (
      requests[source].body !==
        'command=VIEW_PAGE&receiptNumber=' + row.receiptNumber ||
      field('parcelNumber').replace(/-/g, '') !== id ||
      field('receiptNumber') !== row.receiptNumber ||
      field('taxYear') !== row.taxYear ||
      field('recordType') !== 'Property'
    )
      throw invalidSourceRecord;
    const year = Number(row.taxYear)
    if (!Number.isInteger(year) || year < 1800)
      throw invalidSourceRecord;

    const tax = {
      tax_year: year,
      property_building_amount: null,
      monthly_tax_amount: null,
      period_start_date: null,
      period_end_date: null,
      property_assessed_value_amount: money('assessedValue'),
      // The appraisal is neither an explicit market value nor the taxable amount after exemptions.
      yearly_tax_amount:
        Math.round((money('baseTaxes') + money('baseCredits')) * 100) / 100,
    }

    const description = norm(field('propertyDescription')).replace(
      / +\([0-9.]+\)(?: BDII RW)?$/,
      '',
    )
    const reported = description.match(/^(?:LOT|LT) +#? *(\d+[A-Z]?)\b/)?.[1]
    if (reported && lot && reported !== lot)
      throw invalidSourceRecord;
    if (reported) {
      lot = reported
      lotSource = source
    }
    if (/^\d+[A-Z]? /.test(description))
      sites.push({ source, a: siteAddress(description) })
    const indexed = norm(row.propertyDescription)
    if (
      /^\d+[A-Z]? /.test(indexed) &&
      !norm(field('propertyDescription')).startsWith(indexed)
    ) {
      const indexSite = siteAddress(indexed.replace(/ +\([0-9.]+\)$/, ''))
      if (
        !sites.length ||
        JSON.stringify(indexSite) !== JSON.stringify(sites.at(-1).a)
      )
        throw Error('Tax index and receipt address conflict')
    }
    const key = 'tax_' + (i + 1),
      file = 'file_' + (i + 1)
    await emit('tax', key, tax, source)
    await emit(
      'file',
      file,
      {
        name: 'York County property tax bill ' + row.receiptNumber,
        original_url: requests[source].url,
      },
      source,
    )
    await link('property_has_tax', 'property', key)
    await link('property_has_file', 'property', file)
    await link('tax_has_file', key, file)
    if (!i) {
      await link('tax_has_authority', key, 'tax_authority')
    }
  }
  if (!sites.length) throw Error('No numbered street in York tax descriptions')
  const a =
    sites.find(
      (s) =>
        s.a.street_pre_directional_text || s.a.street_post_directional_text,
    )?.a || sites[0].a
  for (const site of sites)
    for (const [key, value] of Object.entries(site.a))
      if ((value !== null || key === 'unit_identifier') && a[key] !== value)
        throw Error('Conflicting York tax descriptions')
  await emit(
    'location',
    'location',
    {
      lot,
      block: null,
      township: null,
      range: null,
      section: null,
      latitude: null,
      longitude: null,
    },
    lotSource,
  )
  await link('property_has_location', 'property', 'location')
  await writeJson('normalized_address', a)
  for (const site of sites)
    await link(
      'normalized_address_has_source_http_request',
      'normalized_address',
      'source_http_request_' + site.source,
    )
  await link('property_has_address', 'property', 'normalized_address')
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
