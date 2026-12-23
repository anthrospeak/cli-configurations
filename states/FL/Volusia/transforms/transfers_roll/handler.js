const clean = (value) =>
  String(value ?? '')
    .replace(/\s+/g, ' ')
    .trim()
const suffixes =
  /^(?:ST|DR|CT|CIR|LN|AVE|BLVD|PKWY|HWY|RD|PL|WAY|TER|TRL|LOOP|RUN|CV|SQ|PT|PATH|TRCE|PASS|XING|WALK|LNDG|GLN|PLZ|ROW|BND|HOLW|PARK|BLF|PLN|BR|KY|HBR|LKS|CSWY|GRV|LK|RTE|VW|RDG|MDWS|ML|GDNS|COR|HTS|SHRS|TRAK|IS|VLG|GTWY|PNE|VIS|EST|BCH)$/
function address(r) {
  const [no, pre, name, suffix, unit, city, zip, full] = [
    'ADRNO',
    'ADRDIR',
    'ADRSTR',
    'ADRSUF',
    'UNITNO',
    'CITYNAME',
    'ZIP1',
    'ADDRFULL',
  ].map((k) => clean(r[k]).toUpperCase())
  if (
    clean(r.ADRPRE) ||
    !/^[1-9]\d*[A-Z]?$/.test(no) ||
    (pre && !/^(?:N|NE|E|SE|S|SW|W|NW)$/.test(pre)) ||
    !/^[A-Z0-9][A-Z0-9 .'-]*$/.test(name) ||
    !/[A-Z]/.test(name) ||
    (suffix && !suffixes.test(suffix)) ||
    !/^[A-Z][A-Z .'-]+$/.test(city) ||
    !/^3[2-4]\d{3}(?:-?\d{4})?$/.test(zip) ||
    (clean(r.STATECODE) && clean(r.STATECODE) !== 'FL') ||
    /\b(?:UNKNOWN|UNASSIGNED|UNAVAILABLE|UNNAMED|TBD|VACANT|NONE|NULL|NO ADDRESS|NOT ASSIGNED|P\.?O\.? BOX|REDACTED|MULTIPLE|CONFIDENTIAL)\b/.test(
      full + ' ' + city,
    ) ||
    (unit &&
      (!/^[A-Z0-9]+(?:-[A-Z0-9]+)*$/.test(unit) || /^(0+|NA|TBD|NONE|UNKNOWN)$/.test(unit))) ||
    (/^0[45]/.test(r.PC) && !unit)
  )
    return null
  const line = [no, pre, name, suffix].filter(Boolean).join(' ')
  if (
    full !== line &&
    !(unit && [' #', ' # ', ' UNIT ', ' APT ', ' STE ', ' '].some((x) => full === line + x + unit))
  )
    return null
  return {
    street_number: no,
    street_name: name,
    street_pre_directional_text: pre || null,
    street_post_directional_text: null,
    street_suffix_type: suffix ? suffix[0] + suffix.slice(1).toLowerCase() : null,
    city_name: city,
    postal_code: zip.slice(0, 5),
    plus_four_postal_code: zip.length > 5 ? zip.slice(-4) : null,
    state_code: 'FL',
    county_name: 'Volusia',
    country_code: 'US',
    unit_identifier: unit || null,
    route_number: null,
  }
}
function parcel(r) {
  const use = clean(r.PC).slice(0, 2)
  const count = Number(r.BLDGCOUNT)
  const property = {
    parcel_identifier: r.ALT_ID,
    // VCPA splits a continuous legal description at fixed-width boundaries, including mid-word.
    property_legal_description_text: clean([r.LEGAL1, r.LEGAL2, r.LEGAL3].join('')) || null,
    property_type: ['04', '05'].includes(use)
      ? 'Unit'
      : use === '02' && count === 1
        ? 'ManufacturedHome'
        : count > 0
          ? 'Building'
          : 'LandParcel',
  }
  if (['01', '02', '03', '04', '05', '08'].includes(use))
    property.property_usage_type = 'Residential'
  if (/^[1-3]\d$/.test(use)) property.property_usage_type = 'Commercial'
  if (/^4\d$/.test(use)) property.property_usage_type = 'Industrial'
  if (count > 0) property.build_status = 'Improved'
  if (/^[1-9]\d*$/.test(clean(r.LIVUNIT))) property.number_of_units = Number(r.LIVUNIT)
  if (use === '08' && count === 1 && property.number_of_units > 1)
    property.structure_form =
      { 2: 'Duplex', 3: 'Triplex', 4: 'Quadplex' }[property.number_of_units] ?? 'MultiFamily5Plus'
  if (clean(r.SUBDIV)) property.subdivision = clean(r.SUBDIV)
  return property
}
const layer =
  'https://maps5.vcgov.org/arcgis/rest/services/Open_Data/Open_Data_3/FeatureServer/34/query'
export async function handler({
  input,
  map,
  readCapture,
  writeJson,
  writeRelationship,
  skip,
  block,
  reject,
}) {
  const captures = input.captures.captures
  const request = captures[0]?.request
  const q = request?.multiValueQueryString
  if (
    captures.length !== 1 ||
    captures[0].name !== 'ownership' ||
    request?.method !== 'GET' ||
    request.url !== layer ||
    Object.keys(q || {}).length !== 7 ||
    captures[0].provenance?.source_id !== 'ownership_pages' ||
    captures[0].provenance.kind !== 'extract' ||
    !Array.isArray(q.where) ||
    q.where.length !== 1 ||
    Object.entries({
      orderByFields: 'OBJECTID ASC',
      resultRecordCount: '1000',
      outFields: '*',
      returnGeometry: 'true',
      outSR: '4326',
      f: 'json',
    }).some(([k, v]) => !Array.isArray(q[k]) || q[k].length !== 1 || q[k][0] !== v)
  )
    return reject('UNEXPECTED_GIS_REQUEST')
  const cursor = /^(?:1=1|OBJECTID > (\d+))$/.exec(q.where[0])
  const subset = /^ALT_ID IN \('\d{4}[A-Z0-9]{8}'(?:,'\d{4}[A-Z0-9]{8}'){0,24}\)$/.test(q.where[0])
  if (!cursor && !subset) return reject('INVALID_OWNERSHIP_PAGE')
  const selected = input.captures.request_identifier
  const data = JSON.parse(await readCapture('ownership'))
  if (data.error || data.exceededTransferLimit || !Array.isArray(data.features))
    return block('INCOMPLETE_GIS_RESPONSE')
  if (!data.features.length) return skip('NO_GIS_MATCH')
  if (data.features.length !== 1) return reject('AMBIGUOUS_GIS_MATCH')
  const feature = data.features[0]
  const r = feature.attributes
  if (
    !r ||
    r.ALT_ID !== selected ||
    !Number.isSafeInteger(r.OBJECTID) ||
    r.OBJECTID <= Number(cursor?.[1] || -1) ||
    (subset && !q.where[0].includes("'" + selected + "'")) ||
    (r.PID && r.PID !== r.ALT_ID) ||
    String(r.ALTKEY) !== r.PARID
  )
    return reject('MISMATCHED_GIS_PARCEL')
  // LASTSALEDT is an ArcGIS timestamp for the local sale day. The layer gives
  // no recording or allocation flag to support assigning a total price.
  let sale = null
  if (r.LASTSALEDT != null) {
    const when = new Date(r.LASTSALEDT)
    if (
      !Number.isSafeInteger(r.LASTSALEDT) ||
      !Number.isFinite(when.getTime()) ||
      when.getUTCFullYear() < 1800 ||
      when.getUTCFullYear() > 2100
    )
      return reject('INVALID_SALE_DATE')
    sale = { ownership_transfer_date: when.toISOString().slice(0, 10) }
  }
  const capture = 'ownership'
  const report = 'Volusia County Parcel Ownership ' + r.ALT_ID
  const original_url =
    layer +
    '?where=' +
    encodeURIComponent(q.where[0])
      .replaceAll("'", '%27')
      .replaceAll('(', '%28')
      .replaceAll(')', '%29') +
    '&outFields=%2A&orderByFields=OBJECTID%20ASC&resultRecordCount=1000&returnGeometry=true&outSR=4326&f=json'
  if (!sale) return skip('NO_LAST_SALE')
  if (
    typeof r.ALT_ID !== 'string' ||
    !/^\d{4}[A-Z0-9]{8}$/.test(r.ALT_ID) ||
    /^0+$/.test(r.ALT_ID) ||
    !/^\d{7}$/.test(r.PARID)
  )
    return reject('INVALID_PARCEL_IDENTIFIERS')
  const supplied = input.captures.request_identifier
  if (
    supplied != null &&
    (typeof supplied !== 'string' || supplied.trim().toUpperCase().replace(/-/g, '') !== selected)
  )
    return reject('PARCEL_SELECTOR_MISMATCH')
  if (!/^\d+$/.test(clean(r.BLDGCOUNT))) return reject('MISSING_BUILDING_COUNT')
  const site = address(r)
  if (!site) return skip('NO_UNAMBIGUOUS_SITUS')
  const property = parcel(r)
  const link = (type, from, to) =>
    writeRelationship({ type, from, to, name: 'relationship_' + from + '_' + to })
  await writeJson('source_http_request', request)
  if (input.capture_documents)
    await link(
      'source_http_request_has_source_document',
      'source_http_request',
      input.capture_documents[capture],
    )
  async function emit(type, record, key = type) {
    await writeJson(key, record)
    await link(type + '_has_source_http_request', key, 'source_http_request')
  }
  await emit('property', property)
  await emit('normalized_address', site)
  await link('property_has_address', 'property', 'normalized_address')
  await emit('file', { name: report, original_url })
  await link('property_has_file', 'property', 'file')
  const location = {
    township: r.TOWNSHIP || null,
    range: r.RANGE || null,
    section: r.SECTION_PLSS || r.SECTION || null,
    block: r.BLOCK || null,
    lot: r.LOT || null,
  }
  if (Object.values(location).some(Boolean)) {
    await emit('location', location)
    await link('property_has_location', 'property', 'location')
  }
  // JSON leaf mappings preserve provenance even when one field uses several
  // columns, e.g. the fixed-width legal description or a split street line.
  const trace = (entity, targets) => {
    for (const [field, keys] of Object.entries(targets)) {
      for (const key of keys.split(' ')) {
        if (clean(r[key])) map(capture, ['features', 0, 'attributes', key], { entity, field })
      }
    }
  }
  trace('property', {
    parcel_identifier: 'ALT_ID',
    property_legal_description_text: 'LEGAL1 LEGAL2 LEGAL3',
    property_type: 'PC BLDGCOUNT',
    ...(property.property_usage_type && { property_usage_type: 'PC' }),
    ...(property.build_status && { build_status: 'BLDGCOUNT' }),
    ...(property.number_of_units && { number_of_units: 'LIVUNIT' }),
    ...(property.structure_form && { structure_form: 'LIVUNIT PC BLDGCOUNT' }),
    ...(property.subdivision && { subdivision: 'SUBDIV' }),
  })
  trace('normalized_address', {
    street_number: 'ADRNO',
    street_pre_directional_text: 'ADRDIR',
    street_name: 'ADRSTR',
    street_suffix_type: 'ADRSUF',
    unit_identifier: 'UNITNO',
    city_name: 'CITYNAME',
    postal_code: 'ZIP1',
    ...(site.plus_four_postal_code && { plus_four_postal_code: 'ZIP1' }),
  })
  if (Object.values(location).some(Boolean))
    trace('location', {
      township: 'TOWNSHIP',
      range: 'RANGE',
      section: 'SECTION_PLSS',
      block: 'BLOCK',
      lot: 'LOT',
    })
  if (sale) trace('sales_history', { ownership_transfer_date: 'LASTSALEDT' })
  await emit('sales_history', sale)
  await link('property_has_sales_history', 'property', 'sales_history')
  await link('sales_history_has_file', 'sales_history', 'file')
}
