const url =
  'https://services2.arcgis.com/zPFLSOZ5HzUzzTQb/arcgis/rest/services/ParcelCAMA_Current_2025/FeatureServer/0/query'
const clean = (v) =>
  String(v ?? '')
    .trim()
    .replace(/\s+/g, ' ')
const validId = (id) =>
  typeof id === 'string' && /^[A-Z]\d{3}[A-Z0-9]{4,6}$/.test(id)
function query(id) {
  return {
    where: ["PARCEL_NO_1='" + id + "'"],
    outFields: ['*'],
    returnGeometry: ['true'],
    outSR: ['4326'],
    geometryPrecision: ['7'],
    f: ['json'],
  }
}
function parcel(data, id) {
  const row = data.features?.[0],
    a = row?.attributes
  if (
    !validId(id) ||
    data.error ||
    data.exceededTransferLimit ||
    data.features?.length !== 1 ||
    !a ||
    clean(a.PARCEL_NO_1) !== id ||
    clean(a.NWPARID) !== id ||
    [a.MAP_ROUTE, a.MAP_ROUTE_1].some(
      (v) => clean(v).replace('-', '') !== id,
    ) ||
    (clean(a.parcel_no) && clean(a.parcel_no).replace('-', '') !== id) ||
    !Number.isSafeInteger(a.REALKEY_1) ||
    a.REALKEY_1 <= 0 ||
    a.OBJKEY !== a.REALKEY_1 ||
    (a.realkey && a.realkey !== a.REALKEY_1)
  )
    throw invalidSourceRecord;
  return row
}
const suffixes =
  'Aly Anx Arc Ave Bch Bg Bgs Blf Blfs Blvd Bnd Br Brg Brk Brks Btm Byp Byu Cir Cirs Clb Clf Clfs Cmn Cmns Cor Cors Cp Cpe Cres Crk Crse Crst Cswy Ct Ctr Ctrs Cts Curv Cv Cvs Cyn Dl Dm Dr Drs Dv Est Ests Expy Ext Exts Fall Fld Flds Fls Flt Flts Frd Frds Frg Frgs Frk Frks Frst Fry Ft Fwy Gdn Gdns Gln Glns Grn Grns Grv Grvs Gtwy Hbr Hbrs Hl Hls Holw Hts Hvn Hwy Inlt Is Isle Iss Jct Jcts Knl Knls Ky Kys Land Lck Lcks Ldg Lf Lgt Lgts Lk Lks Ln Lndg Loop Mall Mdw Mdws Mews Ml Mls Mnr Mnrs Msn Mt Mtn Mtns Mtwy Nck Opas Orch Oval Park Pass Path Pike Pkwy Pl Pln Plns Plz Pne Pnes Pr Prt Prts Psge Pt Pts Radl Ramp Rd Rdg Rdgs Rds Riv Rnch Row Rpd Rpds Rst Rte Rue Run Shl Shls Shr Shrs Skwy Smt Spg Spgs Spur Sq Sqs St Sta Stra Strm Sts Ter Tpke Trak Trce Trfy Trl Trlr Trwy Tunl Un Uns Upas Via Vis Vl Vlg Vlgs Vly Vlys Vw Vws Walk Wall Way Ways Wl Wls Xing Xrd Xrds'.split(
    ' ',
  )
const expanded = {
  TERR: 'Ter',
  OVERPASS: 'Opas',
  TERRACE: 'Ter',
  ROAD: 'Rd',
  DRIVE: 'Dr',
  WAY: 'Way',
  TRAIL: 'Trl',
  STREET: 'St',
  COURT: 'Ct',
  LANE: 'Ln',
  AVENUE: 'Ave',
  CIRCLE: 'Cir',
  PARKWAY: 'Pkwy',
  BOULEVARD: 'Blvd',
  PLACE: 'Pl',
  HIGHWAY: 'Hwy',
  CROSSING: 'Xing',
  RIDGE: 'Rdg',
}
const suffix = (s) => expanded[s] || suffixes.find((x) => x.toUpperCase() === s)
const placeholder =
  /\b(UNKNOWN|UNK|UNKN|TBD|TBA|NULL|NONE|N A|NA|UNNAMED|NO NAME|NONAME|NO STREET|NO ADDRESS|NOT AVAILABLE|NOT ASSIGNED|VACANT|UNASSIGNED|PENDING|UNAVAILABLE|UNADDRESSED|UNDEFINED|UNDETERMINED|X+|T\.B\.D|N\.A|UNLISTED|NOT APPLICABLE|NOT KNOWN|NOT PROVIDED|UNKNOWN STREET|UNDEVELOPED|ADDRESS PENDING)\b/

function centroid(ring) {
  const [lon, lat] = ring[0]
  let x = 0,
    y = 0,
    area = 0
  for (let i = 1; i < ring.length; i++) {
    const ax = ring[i - 1][0] - lon,
      ay = ring[i - 1][1] - lat
    const bx = ring[i][0] - lon,
      by = ring[i][1] - lat
    const w = ax * by - bx * ay
    area += w
    x += (ax + bx) * w
    y += (ay + by) * w
  }
  if (!area) throw invalidSourceRecord;
  return {
    longitude: +(lon + x / (3 * area)).toFixed(7),
    latitude: +(lat + y / (3 * area)).toFixed(7),
  }
}

// SITEADDRESS contains the street and postdirection. UNIT is published separately.
// CITY, STATE and ZIP are the owner's mailing columns.
function address(a) {
  const [line, number, street, type, post, unit, zip] = [
    'SITEADDRESS',
    'HOUSE_NO',
    'STREET_NAM',
    'STTYPE',
    'STDIRECT',
    'UNIT',
    'SITE_ZIP',
  ].map((k) => clean(a[k]))
  if (
    !['STTYPE', 'STDIRECT', 'UNIT', 'EXTENSION'].every((k) =>
      Object.hasOwn(a, k),
    ) ||
    line !== [number, street, type, post].filter(Boolean).join(' ') ||
    !/^[1-9]\d*$/.test(number) ||
    clean(a.EXTENSION) ||
    !/^[A-Z0-9][A-Z0-9 '.-]*$/.test(street) ||
    !/[A-Z]/.test(street) ||
    placeholder.test(street) ||
    /\b(?:BLANK|NOT ON FILE|NOT SET|NOT YET ASSIGNED|ADDRESS UNKNOWN|TO BE DETERMINED|UNLISTED|NO SITUS|NO SITE)\b/.test(
      street,
    ) ||
    /\b(LOT|UNIT|APT|SUITE|STE|BLDG|PO BOX|MULTIPLE|VARIOUS|BOX|REDACTED|WITHHELD|PRIVATE ADDRESS)\b/.test(
      street,
    ) ||
    (type && !suffix(type)) ||
    (post && !/^(?:N|S|W|E|NE|NW|SE|SW)$/.test(post)) ||
    (unit &&
      (!/^[A-Z0-9][A-Z0-9-]*$/.test(unit) ||
        placeholder.test(unit) ||
        /^0+$/.test(unit))) ||
    (zip && !/^3\d{4}(?:\d{4})?$/.test(zip))
  )
    throw invalidSourceRecord;
  return {
    street_number: number,
    street_name: street,
    street_suffix_type: suffix(type) || null,
    street_pre_directional_text: null,
    street_post_directional_text: post || null,
    unit_identifier: unit || null,
    city_name: null,
    postal_code: zip.slice(0, 5) || null,
    plus_four_postal_code: zip.slice(5) || null,
    county_name: 'Bibb',
    state_code: 'GA',
    country_code: 'US',
    route_number: null,
  }
}
function transfer(a) {
  const date = a.SALEDATE,
    price = clean(a.SALEPRICE)
  if (date == null && (!price || price === '0')) return null
  const sale = { ownership_transfer_date: null }
  if (date != null) {
    if (
      !Number.isSafeInteger(date) ||
      date % 86400000 ||
      date < Date.UTC(1800, 0, 1) ||
      date > Date.now() + 86400000 ||
      [Date.UTC(1899, 11, 30), Date.UTC(1900, 0, 1), 0].includes(date)
    )
      throw invalidSourceRecord;
    sale.ownership_transfer_date = new Date(date).toISOString().slice(0, 10)
  }
  if (price) {
    if (
      !/^\d+(?:\.\d{1,2})?$/.test(price) ||
      Number(price) > Number.MAX_SAFE_INTEGER
    )
      throw invalidSourceRecord;
    if (
      !/\b(?:MULTI(?:PLE)?[- ]?(?:PARCELS?|LOTS?)|BULK|PACKAGE|PORTFOLIO|ASSEMBLAGE)\b/i.test(
        [a.REASON, a.LEGAL_DESC].join(' '),
      )
    )
      sale.purchase_price_amount = Number(price)
  }
  return sale.ownership_transfer_date || sale.purchase_price_amount
    ? sale
    : null
}
async function mapPreparedRecord({
  input,
  readCapture,
  writeJson,
  writeRelationship,
}) {
  const [capture, ...other] = input.captures.captures
  const request = capture?.request,
    q = request?.multiValueQueryString
  const id = /^PARCEL_NO_1='([^']+)'$/.exec(q?.where?.[0])?.[1]
  if (
    other.length ||
    capture?.name !== 'parcel' ||
    request?.url !== url ||
    request.method !== 'GET' ||
    !validId(id) ||
    Object.keys(q).length !== Object.keys(query(id)).length ||
    Object.entries(query(id)).some(
      ([k, v]) => !Array.isArray(q[k]) || q[k].length !== 1 || q[k][0] !== v[0],
    )
  )
    throw invalidSourceRecord;
  const data = JSON.parse(await readCapture('parcel')),
    row = parcel(data, id),
    a = row.attributes
  const site = address(a),
    sale = transfer(a)
  const rings = row.geometry?.rings
  if (
    data.spatialReference?.wkid !== 4326 ||
    rings?.length !== 1 ||
    rings[0].length < 4 ||
    rings[0].some(
      ([x, y]) =>
        !Number.isFinite(x) ||
        !Number.isFinite(y) ||
        x < -84 ||
        x > -83.4 ||
        y < 32.6 ||
        y > 33,
    ) ||
    rings[0][0].join() !== rings[0].at(-1).join()
  )
    throw invalidSourceRecord;
  const ring = rings[0]
  const location = {
    lot: clean(a.LOT_INFO) || null,
    township: null,
    range: null,
    section: null,
    block: null,
    ...centroid(ring),
  }
  const property = {
    parcel_identifier: id,
    property_type: 'LandParcel',
    property_legal_description_text: clean(a.LEGAL_DESC) || null,
    subdivision: clean(a.SUBD_NAME) || null,
    zoning: clean(a.ZONINGCODE) || null,
  }
  const usage = {
    R: 'Residential',
    C: 'Commercial',
    I: 'Industrial',
    A: 'Agricultural',
  }[clean(a.DIGCLASS)]
  if (usage) property.property_usage_type = usage
  const link = (type, from, to) =>
    writeRelationship({ name: [type, from, to].join('_'), type, from, to })
  async function entity(name, fields, type = name) {
    await writeJson(name, fields)
    await link(type + '_has_source_http_request', name, 'source_http_request')
  }
  await writeJson('source_http_request', request)
  if (input.capture_documents)
    await link(
      'source_http_request_has_source_document',
      'source_http_request',
      input.capture_documents.parcel,
    )
  await entity('property', property)
  await entity('normalized_address', site)
  await link('property_has_address', 'property', 'normalized_address')
  await entity('location', location)
  await link('property_has_location', 'property', 'location')
  const search = Object.entries(q)
    .map(
      ([k, v]) =>
        k +
        '=' +
        encodeURIComponent(v[0]).replace(/'/g, '%27').replace(/\*/g, '%2A'),
    )
    .join('&')
  await entity('file', {
    name: 'Macon-Bibb CAMA parcel ' + id,
    original_url: url + '?' + search,
    file_format: null,
  })
  await link('property_has_file', 'property', 'file')
  await entity('parcel', { parcel_identifier: id })
  await link('property_has_parcel', 'property', 'parcel')
  await entity('geometry', {
    polygon: ring.map(([longitude, latitude]) => ({ longitude, latitude })),
  })
  await link('parcel_has_geometry', 'parcel', 'geometry')
  const acres = a.TOTALACRES_1
  if (acres != null && (!Number.isFinite(acres) || acres < 0))
    throw Error('Invalid parcel acreage')
  if (acres > 0) {
    await entity('lot', {
      lot_size_acre: acres,
      lot_area_sqft: Math.round(acres * 43560),
      lot_type:
        acres > 0.25
          ? 'GreaterThanOneQuarterAcre'
          : 'LessThanOrEqualToOneQuarterAcre',
      lot_length_feet: null,
      lot_width_feet: null,
      landscaping_features: null,
      view: null,
      fencing_type: null,
      fence_height: null,
      fence_length: null,
      driveway_material: null,
      driveway_condition: null,
      lot_condition_issues: null,
    })
    await link('property_has_lot', 'property', 'lot')
  }
  if (sale) {
    await entity('sales_history', sale)
    await link('property_has_sales_history', 'property', 'sales_history')
    // The DBF DEEDPAGE field is two fixed-width five-character columns.
    const ref = /^([ 0-9]{5})([ 0-9]{5})$/.exec(a.DEEDPAGE)
    if (ref && ref.slice(1).every((x) => /^ *\d+$/.test(x) && Number(x) > 0)) {
      await entity('deed', { book: ref[1].trim(), page: ref[2].trim() })
      await link('sales_history_has_deed', 'sales_history', 'deed')
    }
  }
  const owners = parseOwners(clean(a.LASTNAME)),
    mailing = mailingAddress(a)
  if (owners.length && mailing)
    await entity('normalized_address_mail', mailing, 'normalized_address')
  for (const [i, [type, party]] of owners.entries()) {
    const name = type + '_' + (i + 1)
    await entity(name, party, type)
    await link(type + '_has_property', name, 'property')
    if (mailing)
      await link(type + '_has_mailing_address', name, 'normalized_address_mail')
  }
}
function parseOwners(raw) {
  if (
    !raw ||
    placeholder.test(raw) ||
    /\b(?:ET AL|ETAL|ESTATE|HEIRS|TRUSTEE|REDACTED|WITHHELD)\b/.test(raw)
  )
    return []
  if (/\b(?:LLC|INC|CORP|LTD|LLP|LP|COMPANY|CHURCH|AUTHORITY)\.?$/.test(raw))
    return [['company', { name: raw, sunbiz_document_number: null }]]
  if (
    /\b(?:TRUST|ASSOC|PROPERTIES|BANK|CORPORATION|ENTERPRISES|COUNTY|CITY|HOLDINGS|INVESTMENTS|GROUP|LLC|INC|LP|JR|SR|II|III|IV)\b/.test(
      raw,
    )
  )
    return []
  // CAMA lists surname first, followed by the given name(s) and optional initials.
  const m =
    /^([A-Z][A-Z'-]+) ([A-Z][A-Z'-]+)(?: ([A-Z]))?(?: & ([A-Z][A-Z'-]+)(?: ([A-Z]))?)?$/.exec(
      raw,
    )
  if (!m) return []
  const title = (s) =>
    s.toLowerCase().replace(/(^|[ '-])[a-z]/g, (c) => c.toUpperCase())
  return [2, 4]
    .filter((i) => m[i])
    .map((i) => [
      'person',
      {
        last_name: title(m[1]),
        first_name: title(m[i]),
        middle_name: m[i + 1] || null,
        suffix_name: null,
        prefix_name: null,
        birth_date: null,
        us_citizenship_status: null,
        veteran_status: null,
      },
    ])
}
// The owner's separate mailing fields never participate in the property address.
function mailingAddress(a) {
  const lines = [a.ADDRESS1, a.ADDRESS2, a.ADDRESS3].map(clean).filter(Boolean)
  const city = clean(a.CITY),
    state = clean(a.STATE),
    zip = clean(a.ZIP).replace(/^(\d{5})(\d{4})$/, '$1-$2')
  if (
    lines.length !== 1 ||
    !/^[A-Z][A-Z '-]+$/.test(city) ||
    !/^[A-Z]{2}$/.test(state) ||
    !/^\d{5}(?:-\d{4})?$/.test(zip) ||
    placeholder.test(city + ' ' + lines[0])
  )
    return null
  const sub = /^([1-9]\d*)-([A-Z]) (.+)$/.exec(lines[0])
  const street = sub ? sub[1] + ' ' + sub[3] : lines[0]
  const m = /^([1-9]\d*) ([A-Z][A-Z '.-]*) ([A-Z]+)$/.exec(street)
  if (!m || !suffix(m[3]) || /\b(?:UNIT|APT|STE)\b/.test(m[2])) return null
  return {
    street_number: m[1],
    street_name: m[2].replace(/^(?:N|E|S|W|NE|NW|SE|SW) /, ''),
    street_suffix_type: suffix(m[3]),
    street_pre_directional_text:
      /^(N|E|S|W|NE|NW|SE|SW) /.exec(m[2])?.[1] || null,
    street_post_directional_text: null,
    unit_identifier: sub?.[2] || null,
    route_number: null,
    city_name: city,
    state_code: state,
    country_code: 'US',
    postal_code: zip.slice(0, 5),
    plus_four_postal_code: zip.slice(6) || null,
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
