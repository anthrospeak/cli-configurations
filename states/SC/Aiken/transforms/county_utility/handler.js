// City of Aiken PublicGIS parcel points. Aiken County GeoServices parcels,
// Aiken County Assessor CAMA. Only verified City of Aiken tax district sites.
const url =
  'https://utility.arcgis.com/usrsvcs/servers/1449373f385d40b089816eb560902057/rest/services/PublicGIS/MapServer/15/query'
const valid = (id) =>
  typeof id === 'string' &&
  /^(?!000-00-00-000)\d{3}-\d{2}-\d{2}-\d{3}$/.test(id)
const query = (id) => ({
  where: ["PARCEL_ASR='" + id + "' AND TaxDistrict='CITY OF AIKEN'"],
  outFields: ['*'],
  returnGeometry: ['true'],
  outSR: ['4326'],
  f: ['json'],
})
const clean = (v) =>
  String(v ?? '')
    .trim()
    .replace(/\s+/g, ' ')
    .toUpperCase()
const missing =
  /\b(?:NONE|NOT ASSIGNED|NOT APPLICABLE|NOT PROVIDED|NO NAME|NO NUMBER|NO LOCATION|UNDEVELOPED|UNLISTED|TBD|TBA|NULL|UNKNOWN|UNNAMED|UNASSIGNED|UNAVAILABLE|NOT AVAILABLE|NO ADDRESS|NO SITUS|NO STREET|VACANT|MULTIPLE|VARIOUS|UNDETERMINED|UNDEFINED|UNK|NA|P O BOX|PO BOX|LOT|TRACT|UNLOCATED|TEST|DUMMY)\b/
const point = (x, y) =>
  Number.isFinite(x) &&
  Number.isFinite(y) &&
  x > -82.04 &&
  x < -81.16 &&
  y > 33.17 &&
  y < 33.91
function address(p) {
  if (
    typeof p.LocationAddress !== 'string' ||
    typeof p.LocationCity !== 'string' ||
    typeof p.LocationZip !== 'string'
  )
    throw Error('Missing Aiken location')
  const line = clean(p.LocationAddress).replace(/\.(?= |$)/g, '')
  const city = clean(p.LocationCity)
  const zip = clean(p.LocationZip).match(/^(29[018](?!00)\d{2})(?:-?(\d{4}))?$/)
  const m =
    /^([1-9]\d{0,5}[A-Z]?) (.+?)(?:,? (?:APT |UNIT |STE |SUITE |# ?)([A-Z0-9]+(?:-[A-Z0-9]+)*))?$/.exec(
      line,
    )
  if (
    p.LocationAddressMultiple !== 'N' ||
    !m ||
    missing.test(line) ||
    /^0+$/.test(m[3]) ||
    !zip ||
    !/^[A-Z][A-Z '-]+$/.test(city) ||
    missing.test(city) ||
    !['', 'SC'].includes(clean(p.LocationState))
  )
    throw Error('Invalid or multiple Aiken sites')
  // A legal unit alone is insufficient to populate a missing situs unit.
  const unit = clean(p.LegalDescription).match(
    /\b(?:UNIT|APT|SUITE) #?([A-Z0-9-]+)\b/,
  )?.[1]
  if (unit && unit !== m[3]) throw invalidSourceRecord;
  const parts = m[2].split(' ')
  const dir = /^(N|E|S|W|NE|NW|SE|SW)$/
  const post = dir.test(parts.at(-1)) ? parts.pop() : null
  const suffix =
    'Dr St Ct Rd Ln Blvd Rdg Pl Pkwy Hwy Cir Ter Trl Way Ave Aly Loop Run Pt Cv Walk Xing Sq Path Grv Br Bnd Row Trce Ext Mnr'
      .split(' ')
      .find((s) => s.toUpperCase() === parts.at(-1))
  if (suffix) parts.pop()
  const pre = parts.length > 1 && dir.test(parts[0]) ? parts.shift() : null
  const name = parts.join(' ')
  if (
    !suffix ||
    !/^[A-Z0-9][A-Z0-9 '-]*$/.test(name) ||
    !/[A-Z]/.test(name) ||
    /\b(?:AND|OR|APT|UNIT|SUITE|STE|BOX|BLDG|BUILDING|\d+[A-Z]?)\b/.test(name)
  )
    throw invalidSourceRecord;
  return {
    country_code: 'US',
    state_code: 'SC',
    county_name: 'Aiken',
    city_name: city,
    postal_code: zip[1],
    plus_four_postal_code: zip[2] ?? null,
    street_number: m[1],
    street_name: name,
    street_suffix_type: suffix,
    street_pre_directional_text: pre,
    street_post_directional_text: post,
    unit_identifier: m[3] ?? null,
    route_number: null,
  }
}
function record(data, id) {
  const f = data.features?.[0],
    p = f?.attributes
  if (
    data.error ||
    data.exceededTransferLimit ||
    data.features?.length !== 1 ||
    data.spatialReference?.wkid !== 4326 ||
    data.geometryType !== 'esriGeometryPoint' ||
    p?.TaxDistrict !== 'CITY OF AIKEN' ||
    p.PARCEL_ASR !== id ||
    clean(p.LocationCity) !== 'AIKEN' ||
    !/^2980[13]$/.test(clean(p.LocationZip)) ||
    !point(f.geometry?.x, f.geometry?.y)
  )
    throw invalidSourceRecord;

  // Check the independent address fields on this same feature. AS400 can
  // expand suffixes and omit the trailing directional. Never copy it to situs.
  const site = address(p)
  if (
    p.COAMuni !== 'Yes' ||
    clean(p.ShortAddUnit) !== clean(p.LocationAddress) ||
    !Number.isFinite(p.LAT) ||
    !Number.isFinite(p.LON) ||
    Math.abs(p.LAT - f.geometry.y) > 0.00001 ||
    Math.abs(p.LON - f.geometry.x) > 0.00001
  )
    throw invalidSourceRecord;
  const words = {
    DRIVE: 'DR',
    ROAD: 'RD',
    STREET: 'ST',
    CIRCLE: 'CIR',
    LANE: 'LN',
    COURT: 'CT',
    AVENUE: 'AVE',
    BOULEVARD: 'BLVD',
    PARKWAY: 'PKWY',
  }
  const other = clean(p.AS400_Add)
    .split(' ')
    .map((w) => (Object.hasOwn(words, w) ? words[w] : w))
    .join(' ')
  const main = clean(p.LocationAddress)
  if (
    other &&
    other !== main &&
    (!site.street_post_directional_text ||
      site.unit_identifier ||
      other + ' ' + site.street_post_directional_text !== main)
  )
    throw invalidSourceRecord;
  return { p, site, feature: f }
}
function transfer(p) {
  if (p.SaleDate == null) return {}
  if (
    !Number.isSafeInteger(p.SaleDate) ||
    ![14400000, 18000000].includes(p.SaleDate % 86400000) ||
    p.SaleDate < Date.UTC(1900, 0, 2) ||
    Math.floor(p.SaleDate / 86400000) === 0 ||
    p.SaleDate > Date.now()
  )
    throw invalidSourceRecord;
  const day = new Date(p.SaleDate).toISOString().slice(0, 10)
  const ref = /^(\d+)\s*\/\s*(\d+)$/.exec(clean(p.SaleBookPage))
  const deed =
    ref && Number(ref[1]) && Number(ref[2])
      ? { book: ref[1], page: ref[2] }
      : null
  const amount = p.SalePrice
  if (amount != null && (!Number.isFinite(amount) || amount < 0))
    throw invalidSourceRecord;
  const multi =
    /\b(?:MULTI(?:PLE)?|OTHER PARCELS?|MULTI[- ]?PARCEL|MULTIPLE[- ]?PARCEL|MORE THAN ONE|BUNDLE|PACKAGE SALE|INCLUDES? OTHER|ADDITIONAL PARCEL|MULTIPLE[- ]?LOT|PARCELS|TRACTS|MULTIPARCEL|MULTILOT|MULTITRACT|MULTITMS|MULTIPLEPARCELS|BULK|GROUP SALE|PACKAGE|ET AL PARCELS|COMBINED|PART OF SALE|\d+ (?:PARCELS|TRACTS)|LOTS? [A-Z0-9-]+ (?:&|AND|THRU|TO))\b|&/.test(
      clean(
        [p.LegalDescription, p.LocationDescription, p.BuildingDescription].join(
          ' ',
        ),
      ),
    )
  // The count is only an allocation guard for this sale. No other parcel is fetched.
  const check =
    deed &&
    amount > 0 &&
    !multi &&
    p.SaleBookPage === deed.book + '/' + deed.page
      ? {
          where: [
            "SaleBookPage='" +
              p.SaleBookPage +
              "' OR (SaleDate=DATE '" +
              day +
              "' AND SalePrice=" +
              amount +
              ')',
          ],
          returnCountOnly: ['true'],
          f: ['json'],
        }
      : null
  return { day, deed, check }
}
function unique(data) {
  if (
    data.error ||
    data.exceededTransferLimit ||
    !Number.isSafeInteger(data.count) ||
    data.count < 1
  )
    throw Error('Missing sale count')
  return data.count === 1
}
function sameRequest(cap, name, q) {
  const r = cap?.request,
    actual = r?.multiValueQueryString
  if (
    cap?.name !== name ||
    r?.method !== 'GET' ||
    r.url !== url ||
    !actual ||
    Object.keys(actual).length !== Object.keys(q).length ||
    Object.entries(q).some(
      ([k, v]) => JSON.stringify(actual[k]) !== JSON.stringify(v),
    )
  )
    throw Error('Unexpected Aiken request')
}
async function mapPreparedRecord({
  input,
  readCapture,
  writeJson,
  writeRelationship,
}) {
  const caps = input.captures.captures
  const id = /^PARCEL_ASR='([^']+)'/.exec(
    caps[0]?.request?.multiValueQueryString?.where?.[0],
  )?.[1]
  if (
    !valid(id) ||
    [input.captures.request_identifier, input.parcel?.parcel_identifier].some(
      (x) => x != null && x !== id,
    )
  )
    throw invalidSourceRecord;
  sameRequest(caps[0], 'parcel', query(id))
  const expectedUrl =
    url +
    '?' +
    Object.entries(query(id))
      .map(
        ([k, [v]]) =>
          k +
          '=' +
          encodeURIComponent(v).replace(/'/g, '%27').replace(/%20/g, '+'),
      )
      .join('&')
  if (input.captures.sourceUrl !== expectedUrl)
    throw invalidSourceRecord;
  const { p, site, feature } = record(
    JSON.parse(await readCapture('parcel')),
    id,
  )
  const { day, deed, check } = transfer(p)

  if (caps.length !== (check ? 2 : 1)) throw Error('Unexpected evidence count')
  if (check) sameRequest(caps[1], 'allocation', check)
  const priced = check && unique(JSON.parse(await readCapture('allocation')))
  let seq = 0
  const link = (type, from, to) =>
    writeRelationship({ name: 'rel_' + ++seq, type, from, to })
  const src = 'source_http_request'
  for (const cap of caps) {
    const key = cap.name === 'parcel' ? src : src + '_allocation'
    await writeJson(key, cap.request)
    await link(
      'source_http_request_has_source_document',
      key,
      input.capture_documents[cap.name],
    )
  }
  async function emit(type, value, key = type) {
    await writeJson(key, value)
    await link(type + '_has_source_http_request', key, src)
  }
  const legal = clean(p.LegalDescription)
  const lot = legal.match(
    /\b(?:LT|LOTS?) ([A-Z0-9]+(?:-[A-Z0-9]+)*)\b(?! *(&|AND\b|,|THRU\b|TO\b))/,
  )?.[1]
  const property = {
    parcel_identifier: p.PARCEL_ASR,
    property_type: 'LandParcel',
    property_legal_description_text: legal || null,
  }
  if (clean(p.ZONING) && !missing.test(clean(p.ZONING)))
    property.zoning = clean(p.ZONING)
  if (
    /^(?:(?:OWNER|NON[- ]OWNER) OCCUPIED )?RESIDENTIAL$/.test(
      clean(p.PropertyClassType),
    )
  )
    property.property_usage_type = 'Residential'
  await emit('property', property)
  await emit('normalized_address', site)
  await link('property_has_address', 'property', 'normalized_address')
  const { x, y } = feature.geometry
  await emit('location', {
    latitude: y,
    longitude: x,
    township: null,
    range: null,
    section: null,
    block: legal.match(/\b(?:BLK|BLOCK) ([A-Z0-9-]+)\b/)?.[1] ?? null,
    lot: lot ?? null,
  })
  await link('property_has_location', 'property', 'location')
  await emit('file', {
    name: 'Aiken parcel ' + id,
    original_url: expectedUrl.replace('*', '%2A'),
  })
  await link('property_has_file', 'property', 'file')
  if (day) {
    const sale = { ownership_transfer_date: day }
    if (priced) sale.purchase_price_amount = p.SalePrice
    await emit('sales_history', sale)
    if (check)
      await link(
        'sales_history_has_source_http_request',
        'sales_history',
        src + '_allocation',
      )
    await link('property_has_sales_history', 'property', 'sales_history')

    if (deed) {
      await emit('deed', deed)
      await link('sales_history_has_deed', 'sales_history', 'deed')
    }
  }
  // CAMA mixes personal name orders. Only explicit singular corporate names
  // support structured parties without guessing which component is a surname.
  const companies = new Map()
  for (const field of day
    ? ['OwnerName', 'SaleBuyer', 'SaleSeller']
    : ['OwnerName']) {
    const name = clean(p[field])
    if (
      !/^[A-Z0-9][A-Z0-9 .'-]*,? (?:LLC|INC|CORP|LP|LLP|LTD|COMPANY)\.?$/.test(
        name,
      ) ||
      /\b(?:ET AL|AND|TRUSTEE|HEIRS|C\/O)\b/.test(name)
    )
      continue
    if (!companies.has(name)) {
      const key = 'company_' + (companies.size + 1)
      await emit('company', { name, sunbiz_document_number: null }, key)
      companies.set(name, { key })
    }
    const party = companies.get(name)
    if (field === 'OwnerName')
      await link('company_has_property', party.key, 'property')
    else if (!party.sale) {
      await link('sales_history_has_company', 'sales_history', party.key)
      party.sale = true
    }
  }
  await emit('parcel', { parcel_identifier: p.PARCEL_ASR })
  await link('property_has_parcel', 'property', 'parcel')

  const acres = p.Calc_Acres
  if (Number.isFinite(acres) && acres > 0) {
    await emit('lot', {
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
