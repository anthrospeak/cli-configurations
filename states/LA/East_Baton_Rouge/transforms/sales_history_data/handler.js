const clean = (value) =>
  String(value ?? '')
    .trim()
    .replace(/\s+/g, ' ')
    .toUpperCase()
const bad =
  /\b(?:UNKNOWN|UNNAMED|UNASSIGNED|UNK|NONE|NULL|TBA|TBD|PENDING|TEST|NO ADDRESS|NO NAME|N\/?A|VACANT|WITHHELD|UNAVAILABLE|NOT ASSIGNED|PO BOX|REDACTED|MISSING|PLACEHOLDER)\b/
function address(line, city = null, zip = null, unit = null, county = true, allowBare = false) {
  const text = clean(line).replaceAll('.', '')
  const marker = /(?: (?:APT |UNIT |STE |SUITE |# ?)|#)([0-9A-Z-]+)$/
  const inline = marker.exec(text)?.[1]
  unit = clean(unit).replace(/^(?:APT |UNIT |STE |SUITE |# ?)/, '') || null
  if (inline && unit && unit !== inline) throw invalidSourceRecord;
  unit = unit || inline || null
  const parts = text.replace(marker, '').split(' '),
    number = parts.shift()
  const dir = (s) =>
    ({ NORTH: 'N', SOUTH: 'S', EAST: 'E', WEST: 'W' })[s] ||
    (/^(N|S|E|W|NE|NW|SE|SW)$/.test(s) ? s : null)
  const pre = parts.length > 2 ? dir(parts[0]) : null
  if (pre) parts.shift()
  const post = parts.length > 2 ? dir(parts.at(-1)) : null
  if (post) parts.pop()
  const aliases = {
    ROAD: 'Rd',
    STREET: 'St',
    AVENUE: 'Ave',
    DRIVE: 'Dr',
    LANE: 'Ln',
    BOULEVARD: 'Blvd',
    HIGHWAY: 'Hwy',
    COURT: 'Ct',
    CIRCLE: 'Cir',
    PLACE: 'Pl',
    TERRACE: 'Ter',
    PARKWAY: 'Pkwy',
    TRAIL: 'Trl',
    TRACE: 'Trce',
    AV: 'Ave',
  }
  const suffix =
    aliases[parts.at(-1)] ||
    'Rd St Ave Dr Ln Blvd Hwy Ct Cir Pl Ter Pkwy Trl Trce Way Loop Cv Sq Park Pt Run Xing Pass Walk Path Bnd Plz Aly Row Rdg Gln Grv'
      .split(' ')
      .find((s) => s.toUpperCase() === parts.at(-1))
  if (suffix) parts.pop()
  const name = parts.join(' ')
  if (
    !/^[1-9]\d*[A-Z]?$/.test(number) ||
    (!suffix &&
      !(allowBare && parts.length === 1 && /^[A-Z]{3,}$/.test(name)) &&
      !/^RUE [A-Z]+$/.test(name)) ||
    !/^[A-Z0-9 '-]+$/.test(name) ||
    !/[A-Z]/.test(name) ||
    bad.test(text) ||
    parts.some((s) => /^(N|S|E|W|NE|NW|SE|SW|BLDG|APT|UNIT|STE|SUITE|FLOOR)$/.test(s)) ||
    (unit && (!/^[A-Z0-9][A-Z0-9-]*$/.test(unit) || /^0+$/.test(unit) || bad.test(unit))) ||
    (city !== null && (bad.test(city) || !/^[A-Z][A-Z '-]+$/.test(city))) ||
    (zip !== null && !/^\d{5}(?:-\d{4})?$/.test(zip))
  )
    throw invalidSourceRecord;
  return {
    street_number: number,
    street_name: name,
    street_pre_directional_text: pre,
    street_post_directional_text: post,
    street_suffix_type: suffix || null,
    unit_identifier: unit,
    route_number: null,
    city_name: city,
    state_code: 'LA',
    postal_code: zip?.slice(0, 5) || null,
    plus_four_postal_code: zip?.slice(6) || null,
    ...(county ? { county_name: 'East Baton Rouge' } : {}),
    country_code: 'US',
  }
}

function parcel(id) {
  if (typeof id !== 'string' || !/^\d{3}-\d{4}-\d(?:-\d){0,2}$/.test(id) || !/[1-9]/.test(id))
    throw invalidSourceRecord;
  return id.replaceAll('-', '').replace(/^0+/, '')
}

const url = 'https://data.brla.gov/resource/myfc-nh6n.json'
const query = (id) => ({
  assessment_no: [id],
  $limit: ['1000'],
  $order: ['tax_year DESC,unit_type,:id'],
})
function select(rows, id) {
  const pin = parcel(id)
  if (!Array.isArray(rows) || !rows.length || rows.length >= 1000)
    throw invalidSourceRecord;
  const years = new Map()
  let site = null
  for (const a of rows) {
    if (
      a.assessment_no !== id ||
      a.assessment_no_new !== pin ||
      a.assessment_type !== 'REAL PROPERTY' ||
      !/^20\d\d$/.test(a.tax_year)
    )
      throw invalidSourceRecord;
    const year = Number(a.tax_year)
    if (!years.has(year)) years.set(year, [])
    years.get(year).push(a)
    // Some editions omit the entire situs column. Compare every populated edition, including units.
    if (a.parcel_address != null) {
      const current = address(a.parcel_address)
      if (site && JSON.stringify(site) !== JSON.stringify(current))
        throw invalidSourceRecord;
      site = current
    }
  }
  if (!site) throw invalidSourceRecord;
  const latest = [...years.keys()].sort((a, b) => b - a)
  function field(key) {
    for (const year of latest) {
      const values = [
        ...new Set(
          years
            .get(year)
            .map((a) => a[key]?.trim())
            .filter(Boolean),
        ),
      ]
      if (values.length > 1) throw Error('Conflicting ' + key)
      if (values.length) return values[0]
    }
    return null
  }
  return { id, site, years, field }
}

async function evidence({ input, readCapture, writeJson, writeRelationship }, field, title) {
  const captures = input.captures.captures,
    request = captures[0]?.request,
    q = request?.multiValueQueryString,
    id = q?.[field]?.[0],
    expected = query(id)
  if (
    captures.length !== 1 ||
    captures[0].name !== 'source' ||
    request?.url !== url ||
    request.method !== 'GET' ||
    request.body != null ||
    !q ||
    Object.keys(q).length !== Object.keys(expected).length ||
    Object.entries(expected).some(([k, v]) => JSON.stringify(q[k]) !== JSON.stringify(v))
  )
    throw invalidSourceRecord;
  const record = select(JSON.parse(await readCapture('source')), id)
  const link = (type, from, to) =>
    writeRelationship({ type, from, to, name: 'rel_' + from + '_' + to })
  const emit = async (type, value, name = type) => {
    await writeJson(name, value)
    await link(type + '_has_source_http_request', name, 'source_http_request')
    return name
  }
  await writeJson('source_http_request', request)
  await link(
    'source_http_request_has_source_document',
    'source_http_request',
    input.capture_documents.source,
  )
  await emit('file', {
    name: 'East Baton Rouge Parish ' + title,
    original_url: input.captures.sourceUrl,
  })
  await emit('normalized_address', record.site)
  return { ...record, link, emit }
}

async function mapPreparedRecord(ctx) {
  const { id, site, field, years, emit, link } = await evidence(ctx, 'assessment_no', 'Tax Roll')
  const use = field('structure_use'),
    vacant = field('vacant_lot_yn')
  const property = {
    parcel_identifier: id,
    property_type:
      site.unit_identifier && /\bCONDOMINIUM\b/.test(field('subdivision_name') || '')
        ? 'Condominium'
        : 'LandParcel',
    property_legal_description_text: field('legal_description'),
    subdivision: field('subdivision_name'),
  }
  if (use === 'RESIDENTIAL' || use === 'COMMERCIAL')
    property.property_usage_type = use === 'RESIDENTIAL' ? 'Residential' : 'Commercial'
  if (vacant === 'YES') property.build_status = 'VacantLand'
  if (
    vacant === 'NO' &&
    years
      .get(Math.max(...years.keys()))
      .some((x) => x.unit_type === 'IMPROVEMENT' && Number(x.total_value) > 0)
  )
    property.build_status = 'Improved'
  await emit('property', property)
  await link('property_has_address', 'property', 'normalized_address')
  await link('property_has_file', 'property', 'file')
  const block = field('block_no'),
    lot = field('lot_no')
  const plss = /\bSEC(?:TION)?\.?\s*(\d+),?\s*T(\d+[NS]),?\s*R(\d+[EW])\b/i.exec(
    property.property_legal_description_text || '',
  )
  if (block || lot || plss) {
    await emit('location', {
      township: plss?.[2] || null,
      range: plss?.[3] || null,
      section: plss?.[1] || null,
      block,
      lot,
    })
    await link('property_has_location', 'property', 'location')
  }

  // Each roll repeats its latest conveyance across components. Some older instrument
  // numbers were reformatted in subsequent editions. Only dates fit Sales History.
  const dates = new Set(),
    instruments = new Map()
  for (const [year, rows] of years) {
    for (const row of rows) {
      const value = row.transfer_date,
        ref = row.conv_instrument_no?.trim()
      if (!value) continue
      if (
        value === '1900-01-01T00:00:00.000' ||
        value === '1899-12-30T00:00:00.000' ||
        (value === '1999-05-05T00:00:00.000' && (!ref || /^0+$/.test(ref)))
      )
        continue
      const date = value.slice(0, 10)
      if (
        !/^\d{4}-\d\d-\d\dT00:00:00\.000$/.test(value) ||
        date < '1800-01-01' ||
        Number(date.slice(0, 4)) > year ||
        new Date(date).toISOString().slice(0, 10) !== date
      )
        throw invalidSourceRecord;
      if (ref && /^[0-9-]+$/.test(ref) && /[1-9]/.test(ref)) {
        if (instruments.has(ref) && instruments.get(ref) !== date)
          throw invalidSourceRecord;
        instruments.set(ref, date)
      }
      dates.add(date)
    }
  }
  if (!dates.size) throw Error('No supported transfer dates')
  // The group permits one property and one file link. Source-link every historical row.
  const latest = [...dates].sort().reverse()
  for (const date of latest) {
    const sale = await emit(
      'sales_history',
      { ownership_transfer_date: date },
      'sales_history_' + date.replaceAll('-', ''),
    )
    if (date !== latest[0]) continue
    await link('property_has_sales_history', 'property', sale)
    await link('sales_history_has_file', sale, 'file')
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
