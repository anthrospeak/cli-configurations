const clean = (v) =>
  String(v ?? '')
    .trim()
    .toUpperCase()
    .replace(/\s+/g, ' ')
const invalid =
  /\b(?:UNASSIGNED|UNNAMED|UNKNOWN|UNK|NOT AVAILABLE|NOT ASSIGNED|NULL|NONE|N A|NA|VARIOUS|MULTIPLE|VACANT|TBA|TBD|TEST|UNAVAILABLE|INVALID|REDACTED|WITHHELD|PLACEHOLDER|NO (?:SITUS|ADDRESS|STREET)|BOX|X{2,})\b/
const suffix = {
  AVENUE: 'Ave',
  BOULEVARD: 'Blvd',
  STREET: 'St',
  DRIVE: 'Dr',
  ROAD: 'Rd',
  HIGHWAY: 'Hwy',
  COURT: 'Ct',
  WAY: 'Way',
  PLACE: 'Pl',
  LANE: 'Ln',
  CIRCLE: 'Cir',
  TERRACE: 'Ter',
  TRAIL: 'Trl',
  PARKWAY: 'Pkwy',
  ALLEY: 'Aly',
  COVE: 'Cv',
  LOOP: 'Loop',
  SQUARE: 'Sq',
  ROW: 'Row',
  PASS: 'Pass',
  RUN: 'Run',
  PLAZA: 'Plz',
  PARK: 'Park',
  PATH: 'Path',
  WALK: 'Walk',
  GROVE: 'Grv',
  RIDGE: 'Rdg',
  BEND: 'Bnd',
  POINT: 'Pt',
  COMMON: 'Cmn',
}
const direction = { EAST: 'E', WEST: 'W', NORTH: 'N', SOUTH: 'S' }
function unit(text) {
  if (!text) return null
  const m = /^(?:UNIT|APT|STE|SUITE|SPACE|#) *(?:SUITE )?([A-Z\d]+(?:-[A-Z\d]+)*)$/.exec(text)
  if (!m || invalid.test(m[1]) || /^0+$|^(?:UNIT|APT|STE|SUITE|SPACE|BLDG)$/.test(m[1]))
    throw invalidSourceRecord;
  return m[1]
}
function site(line, city, zip, secondary = '') {
  const m = /^([1-9]\d{0,5}) ([A-Z\d][A-Z\d '.-]*?) ([A-Z]+)(?: ((?:UNIT|APT|STE|SUITE|SPACE|#).*))?$/.exec(
    line,
  )
  if (
    !m ||
    /^9{5,}$/.test(m[1]) ||
    invalid.test(line) ||
    invalid.test(city) ||
    !/^[A-Z][A-Z '-]+$/.test(city) ||
    !suffix[m[3]] ||
    !/[A-Z]/.test(m[2]) ||
    /\b(?:UNIT|APT|STE|SUITE|SPACE|BLDG|LOT|PMB)\b/.test(m[2])
  )
    throw invalidSourceRecord;
  const inline = unit(m[4]),
    extra = unit(secondary)
  if (inline && extra && inline !== extra) throw Error('Conflicting site units')
  const parts = m[2].split(' ')
  const pre = parts.length > 1 && direction[parts[0]] ? direction[parts.shift()] : null
  const street = parts.join(' ')
  if (/\b(?:E|N|NE|NW|S|SE|SW|W)\b/.test(street)) throw invalidSourceRecord;
  return {
    street_number: m[1],
    street_name: street,
    street_suffix_type: suffix[m[3]],
    street_pre_directional_text: pre,
    street_post_directional_text: null,
    unit_identifier: inline || extra,
    route_number: null,
    city_name: city,
    county_name: 'Solano',
    state_code: 'CA',
    country_code: 'US',
    postal_code: zip,
    plus_four_postal_code: null,
  }
}
const origin = 'https://ca-solano.publicaccessnow.com'
const valid = (id) => typeof id === 'string' && /^(?!0{10}$)\d{10}$/.test(id)
const endpoints = {
  summary: ['/API/AccountSummary/AccountSummary/GetData', '472'],
  values: ['/API/DataDisplay/DataSources/GetData', '473'],
}
function requestFor(name, id) {
  const [path, moduleId] = endpoints[name]
  return {
    url: origin + path,
    method: 'GET',
    headers: { ModuleId: moduleId, TabId: '39' },
    multiValueQueryString: name === 'summary' ? { p: [id] } : { p: [id], itemsPerPage: ['500'], page: ['1'] },
  }
}
function summary(data, id) {
  const fields = {}
  for (const group of data.summaryData)
    for (const c of group.columnData) {
      const name = c.name.text,
        value = c.value.text
      if (Object.hasOwn(fields, name)) throw Error('Ambiguous property summary')
      fields[name] = value
    }
  if (!valid(id) || fields.APN !== id) throw invalidSourceRecord;
  const m =
    /^(.+) (BENICIA|DIXON|FAIRFIELD|RIO VISTA|SUISUN CITY|VACAVILLE|VALLEJO|ELMIRA|BIRDS LANDING|CORDELIA|GREEN VALLEY|WINTERS|TRAVIS AFB) CA(?: (9\d{4}))?$/.exec(
      clean(fields['Property Address']),
    )
  if (!m) throw Error('Missing or ambiguous property address')
  const address = site(m[1], m[2], m[3] || null)
  const legal = fields.Description?.trim() || null
  const prop = { property_type: 'LandParcel', parcel_identifier: id, property_legal_description_text: legal }
  const subdivision = /SubdivisionName (.+?) SubdivisionName:/i.exec(legal)
  if (subdivision) prop.subdivision = subdivision[1].trim()
  const use = clean(fields.Class)
  if (/\b(?:SINGLE FAMILY|RESIDENTIAL|APARTMENT|DUPLEX|TRIPLEX)\b/.test(use))
    prop.property_usage_type = 'Residential'
  else if (/\bCOMMERCIAL\b/.test(use)) prop.property_usage_type = 'Commercial'
  else if (/\bINDUSTRIAL\b/.test(use)) prop.property_usage_type = 'Industrial'
  else if (/\bAGRICULTURAL\b/.test(use)) prop.property_usage_type = 'Agricultural'
  if (/ - SINGLE FAMILY (?:RES|CONDOMINIUM\/PUD)$/.test(use)) {
    prop.number_of_units_type = 'One'
    prop.number_of_units = 1
  }
  return { prop, address }
}
function values(row) {
  const data = {}
  for (const cell of row.values) {
    if (Object.hasOwn(data, cell.column) || cell.isReplacedWithCustomValue)
      throw Error('Ambiguous history cell')
    data[cell.column] = cell.value
  }
  return data
}
async function mapPreparedRecord({ input, readCapture, writeJson, writeRelationship }) {
  const records = input.captures.captures
  const data = JSON.parse(await readCapture('summary'))
  const id = records[0]?.request?.multiValueQueryString?.p?.[0]
  const { prop, address } = summary(data, id)
  const link = (type, from, to) =>
    writeRelationship({ type, from, to, name: 'rel_' + type + '_' + from + '_' + to })
  async function emit(type, name, record, key) {
    await writeJson(name, record)
    await link(type + '_has_source_http_request', name, 'req_' + key)
  }
  if (records.length !== 2 || (input.parcel_id != null && input.parcel_id !== id))
    throw invalidSourceRecord;
  for (const [i, name] of Object.keys(endpoints).entries()) {
    const { request: req } = records[i],
      q = req.multiValueQueryString
    const expected = requestFor(name, id),
      wanted = expected.multiValueQueryString
    if (
      records[i].name !== name ||
      req.url !== expected.url ||
      req.method !== 'GET' ||
      !q ||
      Object.keys(q).length !== Object.keys(wanted).length ||
      Object.keys(wanted).some((k) => JSON.stringify(q[k]) !== JSON.stringify(wanted[k]))
    )
      throw Error('Assessor request mismatch')
    await writeJson('req_' + name, req)
    await link('source_http_request_has_source_document', 'req_' + name, input.capture_documents[name])
  }
  if (/^Parcel: (YES|NO)$/i.test(prop.property_legal_description_text))
    prop.property_legal_description_text = null
  await emit('property', 'property', prop, 'summary')
  await emit('normalized_address', 'address', address, 'summary')
  await link('property_has_address', 'property', 'address')
  const history = JSON.parse(await readCapture('values'))
  const original_url = origin + '/Assessor/PropertySearch/Detail.aspx?p=' + id
  const legal = prop.property_legal_description_text || ''
  const location = {
    latitude: null,
    longitude: null,
    township: null,
    range: null,
    section: null,
    block: /\bBlock: ([A-Z0-9-]+)\b/i.exec(legal)?.[1] || null,
    lot: /\bLot: ([A-Z0-9-]+)\b/i.exec(legal)?.[1] || null,
  }
  await emit('location', 'location', location, 'summary')
  await link('property_has_location', 'property', 'location')
  function amount(s) {
    if (typeof s !== 'string' || !/^-?\d+(?:\.0+)?$/.test(s) || !Number.isSafeInteger(Number(s)))
      throw Error('Invalid assessed amount')
    return Number(s)
  }
  let count = 0
  const seen = new Set()
  for (const [i, g] of history.groups.entries()) {
    const year = g.groupedColumns.find((c) => c.name === 'TaxYear')?.value
    const key = g.groupedColumns.find((c) => c.name === 'AsmtId')?.value
    if (!/^(19|20)\d\d$/.test(year) || !/^\d+$/.test(key) || seen.has(key))
      throw invalidSourceRecord;
    seen.add(key)
    const totals = {},
      components = {}
    let event
    for (const group of g.groups) {
      const type = clean(group.groupedColumns.find((c) => c.name === 'ValueTypeDescr')?.value)
      if (
        !type ||
        Object.hasOwn(totals, type) ||
        !group.rows.length ||
        group.totals.length !== 1 ||
        group.totals[0].column !== 'ValueAmount'
      )
        throw invalidSourceRecord;
      const total = amount(group.totals[0].value)
      let sum = 0
      for (const item of group.rows) {
        const row = values(item),
          n = amount(row.ValueAmount)
        if (clean(row.ValueTypeDescr) !== type) throw invalidSourceRecord;
        count++
        sum += n
        if (type === 'ASSESSMENT VALUE') {
          const part = clean(row.Attribute1Formatted)
          if (!part || Object.hasOwn(components, part)) throw Error('Ambiguous assessment component')
          components[part] = n
          const current = row.RollCaste + ' ' + row.AsmtEventType + ' ' + row.EventDate.split(' ')[0]
          if (event && event !== current) throw Error('Conflicting assessment events')
          event = current
        }
      }
      if (total !== sum) throw Error('Assessment subtotal conflict')
      totals[type] = total
    }
    const assessed = totals['ASSESSMENT VALUE'],
      taxable = totals['NET TAXABLE VALUE']
    if (assessed == null || taxable == null) throw Error('Incomplete assessment')
    const exemption = Object.entries(totals)
      .filter(([k]) => /EXEMPTION/.test(k))
      .reduce((s, [, v]) => s + v, 0)
    if (assessed - exemption !== taxable) throw Error('Net value conflict')
    // Supplemental adjustments can reduce a prior assessment. Check the
    // signed arithmetic above, then omit negative amounts the schema cannot
    // represent. Keep the event and its original signed rows in the capture.
    const nonnegative = value => value >= 0 ? value : null
    const tax = {
      tax_year: Number(year),
      ...(assessed >= 0 ? { property_assessed_value_amount: assessed } : {}),
      ...(taxable >= 0 ? { property_taxable_value_amount: taxable } : {}),
      property_building_amount: nonnegative(components.IMPROVEMENT),
      property_land_amount: nonnegative(components.LAND),
      property_exemption_amount: nonnegative(exemption),
      monthly_tax_amount: null,
      period_start_date: null,
      period_end_date: null,
    }
    const name = 'Solano APN ' + id + ' assessment ' + key + ' ' + year + ' ' + event
    await emit('tax', 'tax_' + i, tax, 'values')
    await emit('file', 'file_' + i, { name, original_url }, 'values')
    await link('property_has_tax', 'property', 'tax_' + i)
    await link('tax_has_file', 'tax_' + i, 'file_' + i)
    await link('property_has_file', 'property', 'file_' + i)
  }
  if (!count || count !== history.totalItems) throw Error('Missing or truncated assessment history')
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
    if (!parts[1].includes('t')) continue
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
