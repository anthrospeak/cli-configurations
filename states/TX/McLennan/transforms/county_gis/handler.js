const endpoint = 'https://gis.wacotx.gov/server/rest/services/Parcels/MapServer/0/query'
const validId = (id) => typeof id === 'string' && /^[1-9]\d{0,8}$/.test(id)

function query(id) {
  return {
    where: ['PROP_ID=' + id],
    outFields: ['*'],
    returnGeometry: ['true'],
    outSR: ['4326'],
    f: ['json'],
  }
}

// One PID can have multiple mapped lots. Every parcel-level value must agree.
// Never add repeated valuations, lot areas or sale amounts.
function checked(data, id) {
  if (
    !validId(id) ||
    data.error ||
    data.exceededTransferLimit ||
    !Array.isArray(data.features) ||
    !data.features.length ||
    data.spatialReference?.wkid !== 4326 ||
    data.geometryType !== 'esriGeometryPolygon'
  )
    throw invalidSourceRecord;
  const a = data.features[0].attributes
  const pins = new Set()
  const fields = (
    'GEO_ID primary_situs situs_num situs_street_prefx situs_street situs_street_sufix ' +
    'situs_city situs_state situs_zip situs_display Address prop_type_cd legal_desc legal_desc_2 ' +
    'legal_acreage land_total_sqft abs_subdv_desc tract_or_lot block zoning state_cd file_as_name ' +
    'addr_line1 addr_line2 addr_line3 addr_city addr_zip addr_state GRANTEE_DOC DATE_DOC CURRENT_DOC ' +
    'deed_dt deed_num deed_type_cd_1 DEED_TYPE_CD sl_dt sl_price market appraised_val assessed_val prop_val_yr'
  ).split(' ')
  for (const { attributes: row, geometry } of data.features) {
    if (
      !Number.isSafeInteger(row.PROP_ID) ||
      String(row.PROP_ID) !== id ||
      row.PropID !== id ||
      row.PIN !== id + row.EXT ||
      pins.has(row.PIN) ||
      !/^\d{3}$/.test(row.EXT) ||
      !/^\d{15}$/.test(row.GEO_ID) ||
      row.primary_situs !== 'Y' ||
      upper(row.prop_type_cd) !== 'R' ||
      fields.some((k) => row[k] !== a[k]) ||
      (row.MCADPropertyURL && !row.MCADPropertyURL.includes('/View/' + id + '?')) ||
      (row.BLOCK_NUM && upper(row.BLOCK_NUM) !== upper(row.block)) ||
      (row.LOT_TRACT_NUM && !upper(row.tract_or_lot).split(' ').includes(upper(row.LOT_TRACT_NUM)))
    )
      throw invalidSourceRecord;
    pins.add(row.PIN)
    if (
      !geometry?.rings?.length ||
      geometry.rings.some(
        (r) =>
          !Array.isArray(r) ||
          r.length < 4 ||
          r[0][0] !== r.at(-1)[0] ||
          r[0][1] !== r.at(-1)[1] ||
          r.some(
            ([x, y]) =>
              !Number.isFinite(x) ||
              !Number.isFinite(y) ||
              x <= -97.78 ||
              x >= -96.75 ||
              y <= 31.1 ||
              y >= 31.96,
          ),
      )
    )
      throw invalidSourceRecord;
  }
  const address = situs(a)
  const street = [a.situs_num, a.situs_street_prefx, a.situs_street, a.situs_street_sufix]
    .map(upper)
    .filter(Boolean)
    .join(' ')
  if (
    upper(a.Address) !== street ||
    upper(a.situs_display) !== street + ' ' + upper(a.situs_city) + ', ' + text(a.situs_zip)
  )
    throw invalidSourceRecord;
  return { a, address }
}

const text = (value) =>
  String(value ?? '')
    .trim()
    .replace(/\s+/g, ' ')
const upper = (value) => text(value).toUpperCase()

const direction = /^(?:[NS][EW]?|[EW])$/
const placeholder =
  /^(?:NOT ON FILE|ADDRESS PENDING|NO PHYSICAL ADDRESS|NOT AVAILABLE|UNLOCATED|MULTIPLE|TBC|T\.B\.D\.)$|\b(?:TEST|PLACEHOLDER|NOT KNOWN|NOT LISTED|NO SITE|ADDRESS PENDING|UNDEFINED|RESTRICTED|UNKNOWN|UNK|UNASSIGNED|UNAVAILABLE|UNNAMED|UNDETERMINED|UNDEVELOPED|UNDISCLOSED|UNADDRESSED|INVALID|NONE|NULL|TBD|TBA|VACANT|PENDING|REDACTED|CONFIDENTIAL|NO (?:NAME|SITUS|STREET|ADDRESS|LOCATION|NUMBER)|ADDRESS NOT FOUND|NOT PROVIDED|VARIOUS|UNLISTED|NOT (?:ASSIGNED|AVAILABLE|APPLICABLE))\b|^X+(?: |$)|^N\s*\/?\s*A$/
const suffixes = {
  STREET: 'St',
  ROAD: 'Rd',
  LANE: 'Ln',
  DRIVE: 'Dr',
  AVENUE: 'Ave',
  BOULEVARD: 'Blvd',
  TERRACE: 'Ter',
  TRAIL: 'Trl',
  PARKWAY: 'Pkwy',
  COURT: 'Ct',
  CIRCLE: 'Cir',
  PLACE: 'Pl',
  COVE: 'Cv',
  CROSSING: 'Xing',
  HIGHWAY: 'Hwy',
  FREEWAY: 'Fwy',
}
function streetParts(number, pre, raw) {
  const unit = / (?:# *|(?:APT|UNIT|STE|SUITE|HOUSE) +#? *)([A-Z0-9]+(?:-[A-Z0-9]+)*)$/.exec(raw)
  const words = (unit ? raw.slice(0, unit.index) : raw).split(' ')
  if (!pre && direction.test(words[0])) pre = words.shift()
  const post = direction.test(words.at(-1)) ? words.pop() : null
  const last = words.at(-1)
  let suffix = null
  if (words.length > 1) {
    suffix =
      suffixes[last] ||
      (/^(?:RD|DR|LN|AVE|ST|BLVD|CT|TER|HWY|FWY|TRL|CIR|CV|PKWY|WAY|PL|LOOP|XING|RUN|TRCE|BND|WALK|PATH|PASS|SQ|VW|PT|GLN|CRK)$/.test(
        last,
      )
        ? last[0] + last.slice(1).toLowerCase()
        : null)
    if (suffix) words.pop()
  }
  const street = words.join(' ')
  if (
    /^(?:ST|STREET|ROAD|RD|DR|BLVD|LN|AVE|CT|HWY|PKWY|WAY|LOOP|PL|TRAIL|CIR|TER)$/.test(street) ||
    !/^[1-9]\d*[A-Z]?$/.test(number) ||
    (pre && !direction.test(pre)) ||
    !/^[A-Z0-9][A-Z0-9 .'-]*$/.test(street) ||
    !/[A-Z]/.test(street) ||
    /^(?:[0-9]+|N[ .-]?A|T\.?B\.?D\.?)$/.test(street) ||
    /\b(?:[NS][EW]?|[EW]|UNIT|APT|APARTMENT|SUITE|STE|BLDG|BUILDING|LOT|P\.?O\.? BOX)\b/.test(street) ||
    /^(?:GENERAL DELIVERY|P\.? ?O\.? ?BOX|PRIVATE ROAD UNKNOWN)\b/.test(street) ||
    (!/^(?:CO|COUNTY) RD \d+[A-Z]?$/.test(street) &&
      /\b(?:ST|AVE|RD|DR|BLVD|LN|CT|PL|PKWY) \d+[A-Z]?$/.test(street)) ||
    placeholder.test(street) ||
    (unit && (placeholder.test(unit[1]) || /^0+$/.test(unit[1])))
  )
    throw invalidSourceRecord;
  return {
    street_number: number,
    street_pre_directional_text: pre || null,
    street_name: street,
    street_suffix_type: suffix,
    street_post_directional_text: post,
    unit_identifier: unit?.[1] || null,
    route_number: /^(?:FM|CR|SH|HWY|COUNTY ROAD|STATE HIGHWAY) (\d+[A-Z]?)$/.exec(street)?.[1] || null,
  }
}

// Situs suffixes include suites. A subdivision phase in the legal description is not a suite.
function situs(a) {
  const city = upper(a.situs_city)
  const zip = /^(\d{5})(?:-?(\d{4}))?$/.exec(text(a.situs_zip))
  const street = upper(a.situs_street)
  const tail = upper(a.situs_street_sufix)
  const parts =
    /^(?:(ST|RD|DR|LN|CT|CV|AVE|BLVD|TRL|WAY|HWY|LOOP|PL|PKWY|CIR|TER|[NS][EW]?|[EW])(?: |$))?(?:(?:# *|(?:UNIT|STE|APT|SUITE) +#?)([A-Z0-9]+(?:-[A-Z0-9]+)*))?$/.exec(
      tail,
    )
  if (
    !street ||
    !city ||
    !zip ||
    !/^76\d{3}$/.test(zip[1]) ||
    !parts ||
    /^(?:P\.? ?O\.? ?BOX|N[ .\/-]?A|NO ADDRESS|TBD)\b/.test(street) ||
    (parts[1] &&
      !direction.test(parts[1]) &&
      / (?:ST|RD|DR|LN|CT|CV|AVE|BLVD|TRL|WAY|HWY|LOOP|PL|PKWY|CIR|TER)$/.test(street)) ||
    upper(a.situs_state) !== 'TX' ||
    (city && !/^[A-Z][A-Z '-]+$/.test(city)) ||
    placeholder.test(city) ||
    (text(a.situs_zip) && (!zip || /^(00000|99999)$/.test(zip[1])))
  )
    throw invalidSourceRecord;
  const raw = street + (parts[1] ? ' ' + parts[1] : '') + (parts[2] ? ' #' + parts[2] : '')
  const address = streetParts(upper(a.situs_num), upper(a.situs_street_prefx), raw)
  const legal = [a.legal_desc, a.legal_desc2].map(upper).join(' ')
  const suites = [...legal.matchAll(/\b(?:STE|SUITE|APT|APARTMENT)\s+#?([A-Z0-9-]+)/g)]
  if (suites.some((m) => m[1] !== address.unit_identifier)) throw invalidSourceRecord;
  if (
    /\bCONDO(?:S|MINIUMS?)?\b/.test(legal) ||
    address.unit_identifier ||
    /\bUNIT +#?[A-Z0-9]/.test(legal)
  ) {
    const units = [...legal.matchAll(/\bUNIT\s+#?([A-Z0-9-]+)/g)]
    if (!address.unit_identifier || units.some((m) => m[1] !== address.unit_identifier))
      throw invalidSourceRecord;
  }
  return {
    ...address,
    country_code: 'US',
    state_code: 'TX',
    county_name: 'McLennan',
    city_name: city || null,
    postal_code: zip?.[1] || null,
    plus_four_postal_code: zip?.[2] || null,
  }
}

function person(first, middle, last, suffix) {
  const title = (x) => x.toLowerCase().replace(/\b[a-z]/g, (c) => c.toUpperCase())
  return {
    first_name: title(first),
    middle_name: middle ? title(middle) : null,
    last_name: title(last),
    suffix_name: { JR: 'Jr.', SR: 'Sr.' }[suffix] || suffix || null,
    prefix_name: null,
    birth_date: null,
    us_citizenship_status: null,
    veteran_status: null,
  }
}
function parties(label) {
  const name = upper(label).replace(/\s+(?:ET ?AL|ET ?UX|LTE)\.?$/, '')
  if (!name || /\b(?:UNKNOWN|CONFIDENTIAL|REDACTED|ESTATE OF|TRUSTEE|TRUST|EST)\b/.test(name)) return []
  if (
    (/\b(LLC|LTD|L P|LP|INC|CORP|BANK|CORPORATION)\.?$/.test(name) || /^BANK OF [A-Z ]+$/.test(name)) &&
    !/[&]|\bAND\b/.test(name)
  )
    return [['company', { name, sunbiz_document_number: null }]]
  // McLennan CAD files by surname first. A second given name alone does not establish a surname.
  const first = name.split(/\s*&\s*|\s+AND\b/)[0]
  if (
    /\b(?:HOMES?|ISD|BANK|BUILDERS|GROUP|PROPERTIES|HOLDINGS|COMPANY|CO|LLC|INC|INVESTMENTS|REALTY|PARTNERS|ASSOCIATION|SCHOOL|CHURCH|DISTRICT|CITY OF|ESTATE)\b/.test(
      first,
    )
  )
    return []
  const m = /^([A-Z'-]+),? ([A-Z'-]+)(?: ([A-Z'-]+))?(?: (JR|SR|II|III|IV))?$/.exec(first)
  if (!m) return []
  const suffix = m[4] || (/^(JR|SR|II|III|IV)$/.test(m[3]) ? m[3] : null)
  return [['person', person(m[2], suffix === m[3] ? null : m[3], m[1], suffix)]]
}

function mailingOf(x) {
  const line = [x.addrDeliveryLine, x.addrUnitDesignator].map(upper).filter(Boolean).join(' ')
  const m = /^([1-9]\d*[A-Z]?) (.+)$/.exec(line)
  const zip = /^(\d{5})(?:-(\d{4}))?$/.exec(upper(x.addrZip))
  if (
    !m ||
    !zip ||
    /^(00000|99999)$/.test(zip[1]) ||
    !/^[A-Z][A-Z '-]+$/.test(upper(x.addrCity)) ||
    placeholder.test(upper(x.addrCity)) ||
    upper(x.addrState) !== 'TX'
  )
    return
  try {
    return {
      ...streetParts(m[1], '', m[2]),
      city_name: upper(x.addrCity),
      state_code: 'TX',
      postal_code: zip[1],
      plus_four_postal_code: zip[2] || null,
      country_code: 'US',
    }
  } catch {
    return // Unparsed mailing lines cannot supply any property facts.
  }
}

async function mapPreparedRecord({ input, readCapture, writeJson, writeRelationship }) {
  const [capture, ...extra] = input.captures.captures
  if (extra.length || capture?.name !== 'parcel' || !input.capture_documents?.parcel)
    throw invalidSourceRecord;
  const data = JSON.parse(await readCapture('parcel'))
  const id = data.features?.[0]?.attributes?.PropID
  const { a, address } = checked(data, id)
  const request = capture.request
  const q = request.multiValueQueryString
  const expected = query(id)
  const url =
    endpoint +
    '?' +
    Object.entries(expected)
      .map(([k, v]) => k + '=' + encodeURIComponent(v[0]))
      .join('&')
  if (
    request.method !== 'GET' ||
    request.url !== endpoint ||
    input.captures.sourceUrl !== url ||
    Object.keys(q).length !== Object.keys(expected).length ||
    Object.entries(expected).some(([k, v]) => !Array.isArray(q[k]) || q[k].length !== 1 || q[k][0] !== v[0])
  )
    throw invalidSourceRecord;
  let index = 0
  const link = (type, from, to) => writeRelationship({ type, from, to, name: 'relationship_' + ++index })
  async function emit(type, value, name = type) {
    await writeJson(name, value)
    await link(type + '_has_source_http_request', name, 'source_http_request')
  }
  await writeJson('source_http_request', request)
  await link(
    'source_http_request_has_source_document',
    'source_http_request',
    input.capture_documents.parcel,
  )
  const legal = [a.legal_desc, a.legal_desc_2].map(text).filter(Boolean).join(' ')
  const property = {
    parcel_identifier: id,
    property_type: 'LandParcel',
    property_legal_description_text: legal || null,
  }
  if (text(a.zoning)) property.zoning = text(a.zoning)
  if (a.state_cd === 'A1') property.property_usage_type = 'Residential'
  if (a.abs_subdv_ind === 'S' && text(a.abs_subdv_desc)) property.subdivision = text(a.abs_subdv_desc)
  const lot = upper(a.tract_or_lot)
  const block = upper(a.block)
  const printedLot = /\bLOT (.+?)(?: BLOCK | ACRES? |$)/.exec(upper(legal))?.[1]
  const printedBlock = /\bBLOCK ([A-Z0-9-]+)/.exec(upper(legal))?.[1]
  if ((printedLot && lot && printedLot !== lot) || (printedBlock && block && printedBlock !== block))
    throw invalidSourceRecord;
  await emit('property', property)
  await emit('normalized_address', address)
  await link('property_has_address', 'property', 'normalized_address')
  await emit('location', {
    lot: lot || null,
    block: block || null,
    section: null,
    township: null,
    range: null,
  })
  await link('property_has_location', 'property', 'location')
  await emit('file', { name: 'City of Waco parcel ' + id, original_url: url.replaceAll('*', '%2A') })
  await link('property_has_file', 'property', 'file')
  await emit('parcel', { parcel_identifier: id })
  await link('property_has_parcel', 'property', 'parcel')
  // A ring with holes cannot be flattened into a single polygon.
  for (const [i, f] of data.features.entries()) {
    if (f.geometry.rings.length !== 1) continue
    const name = 'geometry_' + i
    await emit(
      'geometry',
      { polygon: f.geometry.rings[0].map(([longitude, latitude]) => ({ longitude, latitude })) },
      name,
    )
    await link('parcel_has_geometry', 'parcel', name)
  }
  const acres = a.legal_acreage
  if (Number.isFinite(acres) && acres > 0) {
    await emit('lot', {
      lot_size_acre: acres,
      lot_area_sqft: Math.round(a.land_total_sqft > 0 ? a.land_total_sqft : acres * 43560),
      lot_type: acres > 0.25 ? 'GreaterThanOneQuarterAcre' : 'LessThanOrEqualToOneQuarterAcre',
      lot_width_feet: null,
      lot_length_feet: null,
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
  const lines = [a.addr_line1, a.addr_line2, a.addr_line3].map(upper).filter(Boolean)
  const mail =
    lines.length === 1 &&
    mailingOf({
      addrDeliveryLine: lines[0],
      addrCity: a.addr_city,
      addrState: a.addr_state,
      addrZip: a.addr_zip,
    })
  for (const [type, record] of parties(a.file_as_name)) {
    await emit(type, record)
    await link(type + '_has_property', type, 'property')
    if (mail) {
      await emit('normalized_address', mail, 'normalized_address_mail')
      await link(type + '_has_mailing_address', type, 'normalized_address_mail')
    }
  }
  const year = a.prop_val_yr
  if (
    !Number.isInteger(year) ||
    year < 1900 ||
    year > new Date().getUTCFullYear() + 1 ||
    ![a.assessed_val, a.market].every((v) => Number.isFinite(v) && v >= 0) ||
    !a.market
  )
    throw invalidSourceRecord;
  await emit('tax', {
    tax_year: year,
    property_building_amount: null,
    property_market_value_amount: a.market,
    property_assessed_value_amount: a.assessed_val,
    monthly_tax_amount: null,
    period_start_date: null,
    period_end_date: null,
  })
  await link('property_has_tax', 'property', 'tax')
  // The layer reports only the latest transaction. Do not pair a prior sale
  // amount with a more recent deed or allocate consideration across lots.
  if (
    a.deed_dt !== a.DATE_DOC ||
    (a.sl_dt != null && a.sl_dt !== a.deed_dt) ||
    upper(a.deed_type_cd_1) !== upper(a.DEED_TYPE_CD) ||
    (text(a.deed_num) && !/^0+$/.test(text(a.deed_num)) && text(a.deed_num) !== text(a.CURRENT_DOC))
  )
    throw Error('Conflicting deed and sale references')
  const date =
    a.sl_dt ??
    (['WD', 'QCD', 'SWD', 'GD', 'DL'].includes(upper(a.DEED_TYPE_CD)) && text(a.CURRENT_DOC)
      ? a.deed_dt
      : null)
  if (date == null) {
    if (a.sl_price || a.deed_dt) throw Error('Unverified sale date')
    return
  }
  if (
    !Number.isSafeInteger(date) ||
    date % 86400000 ||
    date > Date.now() ||
    date <= Date.UTC(1900, 0, 1) ||
    (a.sl_price != null && (!Number.isFinite(a.sl_price) || a.sl_price < 0))
  )
    throw invalidSourceRecord;
  const sale = { ownership_transfer_date: new Date(date).toISOString().slice(0, 10) }
  if (
    a.sl_dt != null &&
    a.sl_price > 0 &&
    data.features.length === 1 &&
    !a.sl_comment &&
    !a.consideration &&
    text(a.CURRENT_DOC) &&
    /^[A-Z0-9-]+$/.test(lot) &&
    !/\b(?:LOTS|MULTIPLE|PART OF|TRACTS)\b/i.test(legal)
  )
    sale.purchase_price_amount = a.sl_price
  await emit('sales_history', sale)
  await link('property_has_sales_history', 'property', 'sales_history')

  const ref = text(a.CURRENT_DOC)
  const pair = /^(\d+)\/(\d+)$/.exec(ref)
  const deed = {}
  if (pair) {
    deed.volume = pair[1]
    deed.page = pair[2]
  } else if (/^\d+$/.test(ref) && !/^0+$/.test(ref)) deed.instrument_number = ref
  if (upper(a.DEED_TYPE_CD) === 'WD') deed.deed_type = 'Warranty Deed'
  if (upper(a.DEED_TYPE_CD) === 'QCD') deed.deed_type = 'Quitclaim Deed'
  if (/^0*[1-9]\d*$/.test(text(a.deed_book_id))) deed.book = text(a.deed_book_id)
  if (/^0*[1-9]\d*$/.test(text(a.deed_book_page))) deed.page = text(a.deed_book_page)
  if (Object.keys(deed).length) {
    await emit('deed', deed)
    await link('sales_history_has_deed', 'sales_history', 'deed')
    await link('deed_has_file', 'deed', 'file')
  }
  if (upper(a.GRANTEE_DOC) === upper(a.file_as_name))
    for (const [type] of parties(a.GRANTEE_DOC))
      await link('sales_history_has_' + type, 'sales_history', type)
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
