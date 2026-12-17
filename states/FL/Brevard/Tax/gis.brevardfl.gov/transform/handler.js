const statewide =
  'https://services9.arcgis.com/Gh9awoU677aKree0/arcgis/rest/services/Florida_Statewide_Cadastral/FeatureServer/0/query'
const county =
  'https://gis.brevardfl.gov/gissrv/rest/services/Base_Map/Parcel_New_WKID2881/MapServer/5/query'
const text = (v) =>
  String(v ?? '')
    .trim()
    .replace(/\s+/g, ' ')
function parcelId(value) {
  if (typeof value !== 'string' || !/^\d{2}[ A-Z]?\d{4}-[A-Z0-9]+(?:-[A-Z0-9.*]+)+$/i.test(value.trim()))
    throw Error('Expected Brevard parcel ID as text')
  return value.trim().toUpperCase()
}
const stateQuery = (id) => "CO_NO=15 AND PARCEL_ID='" + id + "'"
function single(data) {
  if (data.error || data.exceededTransferLimit || data.features?.length !== 1)
    throw Error('Expected one complete parcel result')
  return data.features[0].attributes
}
function account(row, id) {
  if (row.CO_NO !== 15 || row.PARCEL_ID !== id || !/^\d{7}$/.test(row.ALT_KEY))
    throw Error('State parcel mismatch')
  return row.ALT_KEY
}
function check(row, card, id) {
  const key = account(row, id)
  if (String(card.TaxAcct) !== key || String(card.PROPERTY_ID) !== key || text(card.PARCEL_ID) !== id)
    throw Error('Appraiser account or parcel mismatch')
  // The county GIS street fields omit post-directions. Retain those from the state roll.
  const street = [card.STREET_NUMBER, card.STREET_DIRECTION_PREFIX, card.STREET_NAME, card.STREET_TYPE]
    .map(text)
    .filter(Boolean)
    .join(' ')
  const suffix = text(row.PHY_ADDR1).slice(street.length)
  if (
    !/^\d+[A-Z]?$/.test(text(card.STREET_NUMBER)) ||
    !text(card.STREET_NAME) ||
    text(row.PHY_ADDR1) !== street + suffix ||
    !/^([ ](?:N|S|E|W|NE|NW|SE|SW))?$/.test(suffix) ||
    !text(card.CITY) ||
    text(card.CITY) !== text(row.PHY_CITY) ||
    text(card.ZIP_CODE) !== text(row.PHY_ZIPCD) ||
    !/^\d{5}$/.test(text(card.ZIP_CODE)) ||
    text(row.PHY_ADDR2) ||
    text(card.CONDO_NUMBER) ||
    Number(card.CONDONUMBER) > 0
  )
    throw Error('Conflicting or ambiguous situs or unit')
  return suffix.trim() || null
}
export async function handler({
  input,
  readCapture,
  readCaptureBytes,
  ocr,
  writeJson,
  writeRelationship,
}) {
  const requests = new Map(input.captures.captures.map((c) => [c.name, c.request]))
  const row = single(JSON.parse(await readCapture('roll')))
  const card = single(JSON.parse(await readCapture('card')))
  const id = parcelId(row.PARCEL_ID)
  const post = check(row, card, id)
  const key = row.ALT_KEY
  function verify(name, url, query) {
    const req = requests.get(name)
    if (
      req?.url !== url ||
      req.method !== 'GET' ||
      Object.entries(query).some(
        ([k, v]) =>
          req.multiValueQueryString?.[k]?.length !== 1 || req.multiValueQueryString[k][0] !== v,
      )
    )
      throw Error('Capture routing mismatch: ' + name)
  }
  verify('roll', statewide, { where: stateQuery(id) })
  verify('card', county, { where: 'TaxAcct=' + key })
  const link = (type, from, to) =>
    writeRelationship({ type, from, to, name: 'rel_' + from + '_to_' + to + '_' + type })
  const sources = async (name, refs) => {
    for (const ref of refs)
      await link(
        name.replace(/_\d+$/, '') + '_has_source_http_request',
        name,
        'source_http_request_' + ref,
      )
  }
  async function emit(name, data, refs = ['card', 'roll']) {
    await writeJson(name, data)
    await sources(name, refs)
  }
  for (const [name, req] of requests) {
    const source = 'source_http_request_' + name
    await writeJson(source, req)
    await link('source_http_request_has_source_document', source, input.capture_documents[name])
  }
  function streetType(type) {
    const word = text(type)
    const full = {
      DRIVE: 'DR',
      STREET: 'ST',
      AVENUE: 'AVE',
      ROAD: 'RD',
      BOULEVARD: 'BLVD',
      COURT: 'CT',
      CIRCLE: 'CIR',
      LANE: 'LN',
      PLACE: 'PL',
      TERRACE: 'TER',
      PARKWAY: 'PKWY',
      TRAIL: 'TRL',
      HIGHWAY: 'HWY',
    }
    const abbr = full[word] || word
    return abbr ? abbr[0] + abbr.slice(1).toLowerCase() : null
  }
  const address = {
    street_number: text(card.STREET_NUMBER),
    street_pre_directional_text: text(card.STREET_DIRECTION_PREFIX) || null,
    street_name: text(card.STREET_NAME),
    street_suffix_type: streetType(card.STREET_TYPE),
    street_post_directional_text: post,
    unit_identifier: null,
    city_name: text(card.CITY),
    county_name: 'Brevard',
    state_code: 'FL',
    postal_code: text(card.ZIP_CODE),
    plus_four_postal_code: null,
    route_number: null,
    country_code: 'US',
  }
  await emit('normalized_address', address)
  const built = row.ACT_YR_BLT >= 1700 && row.ACT_YR_BLT <= row.ASMNT_YR ? row.ACT_YR_BLT : undefined
  const home = card.USE_CODE === '0110' && row.DOR_UC === '001'
  await emit('property', {
    parcel_identifier: id,
    property_type: 'LandParcel',
    property_legal_description_text: text(card.LEGAL_DESC) || null,
    subdivision: text(card.SUBDIVISION_NAME) || undefined,
    property_structure_built_year: built,
    number_of_units: row.NO_RES_UNT > 0 ? row.NO_RES_UNT : undefined,
    property_usage_type: home ? 'Residential' : undefined,
    build_status: built ? 'Improved' : undefined,
  })
  await link('property_has_address', 'property', 'normalized_address')
  await emit('location', {
    township: text(row.TWN) || null,
    range: text(row.RNG) || null,
    section: text(row.SEC) || null,
    block: text(card.BLOCK) === '*' ? null : text(card.BLOCK) || null,
    lot: text(card.LOT) || null,
  })
  await link('property_has_location', 'property', 'location')
  await emit(
    'file',
    {
      name: 'Brevard County parcel assessment',
      original_url: county + '?returnGeometry=false&outFields=%2A&f=json&where=TaxAcct%3D' + key,
    },
    ['card'],
  )
  await link('property_has_file', 'property', 'file')
  await emit(
    'file_1',
    {
      name: 'Florida cadastral roll ' + row.ASMNT_YR,
      original_url: input.captures.sourceUrl.replaceAll('*', '%2A'),
    },
    ['roll'],
  )
  await link('property_has_file', 'property', 'file_1')
  if (
    !Number.isInteger(row.ASMNT_YR) ||
    row.ASMNT_YR < 1900 ||
    row.LND_VAL !== card.LAND_VALUE ||
    !Number.isFinite(card.BLDG_VALUE)
  )
    throw Error('Missing or inconsistent assessment')
  // Use non-school assessed / taxable values together. The school exemption can differ.
  const tax = {
    tax_year: row.ASMNT_YR,
    property_land_amount: row.LND_VAL,
    property_building_amount: card.BLDG_VALUE,
    property_market_value_amount: row.JV,
    property_assessed_value_amount: row.AV_NSD,
    property_taxable_value_amount: row.TV_NSD,
    school_taxable_value_amount: row.TV_SD,
    monthly_tax_amount: null,
    period_end_date: null,
    period_start_date: null,
  }
  if (Number.isFinite(row.AV_NSD) && Number.isFinite(row.TV_NSD) && row.AV_NSD >= row.TV_NSD)
    tax.property_exemption_amount = row.AV_NSD - row.TV_NSD
  if (row.JV_HMSTD > 0 && row.AV_HMSTD > 0 && row.JV_HMSTD >= row.AV_HMSTD)
    tax.homestead_cap_loss_amount = row.JV_HMSTD - row.AV_HMSTD
  await emit('tax', tax)
  await link('property_has_tax', 'property', 'tax')
  if (card.HOMESTEAD_VALUE > 0) {
    await emit('tax_exemption', {
      exemption_type: 'Homestead',
      exemption_value: card.HOMESTEAD_VALUE,
      tax_year: row.ASMNT_YR,
    })
    await link('tax_has_exemptions', 'tax', 'tax_exemption')
  }
  await link('tax_has_file', 'tax', 'file')
  await link('tax_has_file', 'tax', 'file_1')
}
