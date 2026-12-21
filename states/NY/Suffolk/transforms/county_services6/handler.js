// Suffolk County (NY) assessment identifiers and property location fields.
function check(ok, message) {
  if (!ok) throw Error(message)
}
function printParts(value) {
  check(
    typeof value === 'string' && /^\d+(?:\.\d*)?-\d+(?:\.\d*)?-\d+(?:\.\d+)?$/.test(value),
    'Expected section-block-lot print key',
  )
  const [, block, lot] = value.split('-')
  return { block: block.replace(/\.$/, ''), lot }
}
const clean = (value) => {
  check(value == null || typeof value === 'string', 'Invalid address field type')
  return (value || '').trim().replace(/\s+/g, ' ').toUpperCase()
}
function address(number, street, municipality, unit, zip) {
  const n = clean(number),
    town = clean(municipality)
  const words = clean(street).split(' ')
  const aliases = {
    LA: 'Ln',
    AV: 'Ave',
    AVENUE: 'Ave',
    STREET: 'St',
    ROAD: 'Rd',
    LANE: 'Ln',
    BOULEVARD: 'Blvd',
    DRIVE: 'Dr',
    COURT: 'Ct',
    PLACE: 'Pl',
    PARKWAY: 'Pkwy',
    TERRACE: 'Ter',
  }
  const dir = (s) => /^(N|S|E|W|NE|NW|SE|SW)$/.test(s)
  const post = words.length > 2 && dir(words.at(-1)) ? words.pop() : null
  const last = words.pop()
  const suffix =
    aliases[last] ||
    'St Ave Rd Ln Ct Dr Blvd Pl Pkwy Ter Way Cir Trl Path Plz Sq Hwy Walk Tpke Cv Cres'
      .split(' ')
      .find((v) => v.toUpperCase() === last)
  const pre = words.length > 1 && dir(words[0]) ? words.shift() : null
  const name = words.join(' ')
  const missing =
    /\b(?:UNKNOWN|UNK|UNAVAILABLE|TBD|UNDETERMINED|UNASSIGNED|NOT PROVIDED|NO SITUS|UNNAMED|VACANT|NONE|NULL|TBA|NA|NO (?:ADDRESS|STREET|NAME)|NOT (?:ASSIGNED|AVAILABLE|APPLICABLE)|PO BOX)\b/
  check(
    /^[1-9]\d*[A-Z]?$/.test(n) &&
      suffix &&
      /^[A-Z0-9 '-]+$/.test(name) &&
      /[A-Z]/.test(name) &&
      !missing.test(name) &&
      !words.some(dir) &&
      !/\b(?:APT|STE|UNIT|SUITE|BLDG|FLR|FLOOR)\b/.test(name) &&
      /^[A-Z][A-Z '-]*$/.test(town) &&
      !missing.test(town),
    'Missing or ambiguous physical address',
  )
  const apt = clean(unit).replace(/^(?:APT |STE |UNIT |SUITE |# ?)/, '')
  check(
    !clean(unit) || (/^[A-Z0-9][A-Z0-9-]*$/.test(apt) && !/^0+$/.test(apt) && !missing.test(apt)),
    'Invalid property unit',
  )
  const postal = clean(zip)
  check(!postal || /^11[789]\d{2}(-\d{4})?$/.test(postal), 'Invalid property ZIP')
  return {
    street_number: n,
    street_name: name,
    street_suffix_type: suffix,
    street_pre_directional_text: pre,
    street_post_directional_text: post,
    unit_identifier: apt || null,
    route_number: null,
    municipality_name: town,
    city_name: null,
    postal_code: postal.slice(0, 5) || null,
    plus_four_postal_code: postal.slice(6) || null,
    county_name: 'Suffolk',
    state_code: 'NY',
    country_code: 'US',
  }
}
function assessment(year, land, total, market) {
  check(
    Number.isInteger(year) &&
      year >= 1900 &&
      year <= new Date().getUTCFullYear() + 1 &&
      [land, total, market].every((v) => Number.isSafeInteger(v) && v >= 0) &&
      land <= total &&
      total > 0,
    'Invalid assessment',
  )
  const tax = {
    tax_year: year,
    property_land_amount: land,
    property_assessed_value_amount: total,
    property_building_amount: null,
    monthly_tax_amount: null,
    period_start_date: null,
    period_end_date: null,
  }
  // A zero market field on a positive roll does not establish a market estimate.
  if (market > 0) tax.property_market_value_amount = market
  return tax
}
// NYS ITS Geospatial Services, Suffolk parcel attributes from NYS ORPTS.
const url =
  'https://services6.arcgis.com/EbVsqZ18sv1kVJ3k/arcgis/rest/services/NYS_Tax_Parcels_Public/FeatureServer/1/query'
function query(id) {
  check(typeof id === 'string' && /^47\d{24}$/.test(id), 'Expected Suffolk SWIS_SBL_ID')
  return {
    f: ['json'],
    where: ["COUNTY_NAME='Suffolk' AND SWIS_SBL_ID='" + id + "'"],
    outFields: ['*'],
    outSR: ['4326'],
    resultRecordCount: ['2'],
  }
}
function coordinate(x, y) {
  check(
    Number.isFinite(x) && Number.isFinite(y) && x > -73.6 && x < -71.7 && y > 40.5 && y < 41.4,
    'Invalid Suffolk coordinates',
  )
  return { longitude: x, latitude: y }
}
function read(data, id) {
  check(
    !data.error &&
      !data.exceededTransferLimit &&
      Array.isArray(data.features) &&
      data.features.length === 1 &&
      data.spatialReference?.wkid === 4326 &&
      data.geometryType === 'esriGeometryPolygon',
    'Missing or ambiguous parcel feature',
  )
  const { attributes: a, geometry } = data.features[0]
  check(
    a.COUNTY_NAME === 'Suffolk' &&
      a.SWIS === id.slice(0, 6) &&
      a.SBL === id.slice(6) &&
      a.SWIS_SBL_ID === id &&
      a.SWIS_PRINT_KEY_ID === a.SWIS + a.PRINT_KEY &&
      /^47\d{4}$/.test(a.CITYTOWN_SWIS) &&
      a.CITYTOWN_SWIS.slice(0, 4) === a.SWIS.slice(0, 4),
    'Conflicting parcel identifiers',
  )
  const parts = printParts(a.PRINT_KEY)
  check(Object.hasOwn(a, 'LOC_UNIT') && Object.hasOwn(a, 'LOC_ZIP'), 'Incomplete location evidence')
  const site = address(a.LOC_ST_NBR, a.LOC_STREET, a.MUNI_NAME, a.LOC_UNIT, a.LOC_ZIP)
  const printed = clean(a.PARCEL_ADDR),
    base = clean(a.LOC_ST_NBR) + ' ' + clean(a.LOC_STREET)
  check(
    printed === base || (site.unit_identifier && printed === base + ' ' + clean(a.LOC_UNIT)),
    'Conflicting printed situs or unit',
  )
  check(geometry?.rings?.length === 1, 'Expected one parcel ring')
  const ring = geometry.rings[0]
  check(
    ring.length >= 4 &&
      JSON.stringify(ring[0]) === JSON.stringify(ring.at(-1)) &&
      new Set(ring.map((p) => JSON.stringify(p))).size >= 3,
    'Invalid parcel ring',
  )
  const shape = { polygon: ring.map(([x, y]) => coordinate(x, y)) }

  const tax = assessment(a.ROLL_YR, a.LAND_AV, a.TOTAL_AV, a.FULL_MARKET_VAL)
  return {
    site,
    parts,
    a,
    shape,
    rows: [
      {
        tax,
        town: a.CITYTOWN_NAME,
        code: a.CITYTOWN_SWIS,
        school: a.SCHOOL_NAME,
        district: a.SCHOOL_CODE,
        book: a.BOOK,
        page: a.PAGE,
      },
    ],
  }
}
async function mapPreparedRecord({ input, readCaptureBytes, writeJson, writeRelationship }) {
  const captures = input.captures.captures
  check(
    captures.length === 1 && captures[0].name === 'assessment',
    'Expected one assessment response',
  )
  const req = captures[0].request,
    q = req.multiValueQueryString
  const data = JSON.parse(readCaptureBytes('assessment').toString())
  const id = data.features?.[0]?.attributes?.SWIS_SBL_ID
  const expected = query(id)
  check(
    req.method === 'GET' &&
      req.url === url &&
      req.body == null &&
      q &&
      Object.keys(q).length === Object.keys(expected).length &&
      Object.entries(expected).every(
        ([k, v]) => Array.isArray(q[k]) && q[k].length === 1 && q[k][0] === v[0],
      ),
    'Unexpected assessment request or parcel',
  )
  const { site, rows, a, parts, shape } = read(data, id)
  const link = (type, from, to) =>
    writeRelationship({ type, from, to, name: 'rel_' + from + '_' + to })
  const source = 'source_http_request_assessment'
  await writeJson(source, req)
  await link('source_http_request_has_source_document', source, input.capture_documents.assessment)
  async function emit(type, name, entity, edge) {
    await writeJson(name, entity)
    await link(type + '_has_source_http_request', name, source)
    if (edge) await link('property_has_' + edge, 'property', name)
  }
  const property = {
    parcel_identifier: id,
    property_legal_description_text: null,
    property_type: 'LandParcel',
  }
  // NYS ORPTS class families. The roll does not establish a particular structure form.
  const usage = {
    1: 'Agricultural',
    2: 'Residential',
    4: 'Commercial',
    5: 'Recreational',
    7: 'Industrial',
  }[a.PROP_CLASS?.[0]]
  if (usage) property.property_usage_type = usage
  if (a.YR_BLT) {
    check(
      Number.isInteger(a.YR_BLT) && a.YR_BLT >= 1600 && a.YR_BLT <= a.ROLL_YR,
      'Invalid year built',
    )
    property.property_structure_built_year = a.YR_BLT
  }
  if (a.SQFT_LIVING) {
    check(Number.isSafeInteger(a.SQFT_LIVING) && a.SQFT_LIVING >= 10, 'Invalid living area')
    property.livable_floor_area = String(a.SQFT_LIVING)
  }
  await emit('property', 'property', property)
  await emit('normalized_address', 'normalized_address', site, 'address')
  const original_url =
    url +
    '?' +
    Object.entries(expected)
      .map(
        ([k, v]) =>
          encodeURIComponent(k) +
          '=' +
          encodeURIComponent(v[0]).replaceAll("'", '%27').replaceAll('*', '%2A'),
      )
      .join('&')
  await emit('file', 'file', { name: 'NYS ITS Suffolk parcel polygon ' + id, original_url }, 'file')
  const location = { township: null, range: null, section: null, ...parts }

  await emit('location', 'location', location, 'location')
  await emit('parcel', 'parcel', { parcel_identifier: id }, 'parcel')
  const length = a.DEPTH || null,
    width = a.FRONT || null
  const acres = a.ACRES || a.CALC_ACRES || null
  const area = a.SQ_FT || null
  check(
    [length, width, area].every((v) => v == null || (Number.isSafeInteger(v) && v > 0)) &&
      (acres == null || (Number.isFinite(acres) && acres > 0)),
    'Invalid parcel measurements',
  )
  const size = acres || area / 43560
  if (length || width || size)
    await emit(
      'lot',
      'lot',
      {
        lot_length_feet: length,
        lot_width_feet: width,
        lot_area_sqft: area,
        lot_size_acre: acres,
        lot_type: !size
          ? null
          : size > 0.25
            ? 'GreaterThanOneQuarterAcre'
            : 'LessThanOrEqualToOneQuarterAcre',
        landscaping_features: null,
        view: null,
        fencing_type: null,
        fence_height: null,
        fence_length: null,
        driveway_material: null,
        driveway_condition: null,
        lot_condition_issues: null,
      },
      'lot',
    )

  await emit('geometry', 'geometry', shape)
  await link('parcel_has_geometry', 'parcel', 'geometry')
  // Keep deed references without creating a transfer from roll years.
  const deeds = new Set()
  for (const { book, page } of rows) {
    if (!book || !page || !/^(?!0+$)\d+$/.test(book) || !/^(?!0+$)\d+$/.test(page)) continue
    const key = book + '_' + page
    if (deeds.has(key)) continue
    deeds.add(key)
    const name = 'deed_' + deeds.size
    await emit('deed', name, { book: String(book), page: String(page) })
    await link('deed_has_file', name, 'file')
  }

  // Use only the latest roll. Avoid inventing a second surname from a joint entry.
  const owner = clean(a.PRIMARY_OWNER)
  const person =
    /^([A-Z][A-Z'-]+), ([A-Z]+)(?: ([A-Z]))?(?: (JR|SR|II|III|IV))?(?: & [A-Z]+(?: [A-Z])?)?$/.exec(
      owner,
    )
  const company = /^[A-Z0-9 .'-]+ (?:LLC|INC|CORP|LTD)\.?$/.test(owner)
  if (person || company) {
    const title = (v) => v.toLowerCase().replace(/(^|['-])[a-z]/g, (s) => s.toUpperCase())
    const type = person ? 'person' : 'company'
    const record = person
      ? {
          first_name: title(person[2]),
          last_name: title(person[1]),
          middle_name: person[3] || null,
          suffix_name: { JR: 'Jr.', SR: 'Sr.' }[person[4]] || person[4] || null,
          prefix_name: null,
          birth_date: null,
          us_citizenship_status: null,
          veteran_status: null,
        }
      : { name: owner, sunbiz_document_number: null }
    await emit(type, type, record)
    await link(type + '_has_property', type, 'property')
    // Owner mailing fields are never used for the property's address.
    const mail = /^(\S+) (.+)$/.exec(clean(a.MAIL_ADDR))
    const city = clean(a.MAIL_CITY)
    const zip = clean(a.MAIL_ZIP)
    if (
      mail &&
      clean(a.MAIL_STATE) === 'NY' &&
      city &&
      /^11[789]\d{2}(-\d{4})?$/.test(zip) &&
      !a.PO_BOX
    ) {
      let postal
      try {
        postal = address(mail[1], mail[2], city, null, zip)
      } catch {
        /* Non-street mail stays in the capture. */
      }
      if (postal) {
        delete postal.municipality_name
        delete postal.county_name
        postal.city_name = city
        await emit('normalized_address', 'normalized_address_mail', postal)
        await link(type + '_has_mailing_address', type, 'normalized_address_mail')
      }
    }
  }

  const authorities = new Map()
  for (const { tax, town, code, school, district } of rows) {
    const name = 'tax_' + tax.tax_year
    await emit('tax', name, tax, 'tax')

    for (const [category, label, account] of [
      ['County', 'Suffolk', null],
      ['Municipal', town, code],
      ['School District', school, district],
    ]) {
      if (!clean(label)) continue
      check(!account || /^\d{6}$/.test(account), 'Invalid tax district')
      const entity = { jurisdiction_name: label, jurisdiction_type: category }
      const unique = JSON.stringify(entity)
      if (!authorities.has(unique)) {
        const target = 'tax_jurisdiction_' + authorities.size
        authorities.set(unique, target)
        await emit('tax_jurisdiction', target, entity, null)
      }
      await link('tax_has_tax_jurisdiction', name, authorities.get(unique))
    }
  }
}




export async function handler(context) {
  const archive = context.input?.captures
  if (!Array.isArray(archive?.captures)) return context.block('UNSUPPORTED_CAPTURE_FORMAT')
  if (!archive.captures.length) return context.reject('MISSING_CAPTURE')
  if (archive.captures.some(c => !c?.name || !c.request) ||
      new Set(archive.captures.map(c => c.name)).size !== archive.captures.length) {
    return context.reject('INVALID_CAPTURE_METADATA')
  }
  const input = context.input
  return mapPreparedRecord({ ...context, input })
}
