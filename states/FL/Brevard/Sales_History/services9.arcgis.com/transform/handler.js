const url =
  'https://services9.arcgis.com/Gh9awoU677aKree0/arcgis/rest/services/Florida_Statewide_Cadastral/FeatureServer/0/query'
const query = (id) => ({
  returnGeometry: ['false'],
  outFields: ['*'],
  f: ['json'],
  where: ["CO_NO=15 AND PARCEL_ID='" + id + "'"],
})

const text = (value) =>
  String(value ?? '')
    .trim()
    .replace(/\s+/g, ' ')
function parcelId(value) {
  if (
    typeof value !== 'string' ||
    !/^\d{2}[ A-Z]?\d{4}-[A-Z0-9]+(?:-[A-Z0-9.*]+)+$/i.test(value.trim())
  )
    throw Error('Expected Brevard parcel ID as text')
  return value.trim().toUpperCase()
}
function required(value) {
  const v = text(value)
  if (
    !v ||
    /^(?:0+|N\/?A|NONE|NULL|UNKNOWN|UNASSIGNED|UNAVAILABLE|VACANT|NO (?:SITUS|ADDRESS)|NOT AVAILABLE|TBD|ADDRESS PENDING|REDACTED|EXEMPT|CONFIDENTIAL|[-*]+)$/i.test(
      v,
    )
  )
    throw Error('Missing or placeholder situs')
  return v
}
function record(data, id) {
  if (data.error || data.exceededTransferLimit || data.features?.length !== 1)
    throw Error('Expected one complete parcel result')
  const row = data.features[0].attributes
  if (text(row.PARCEL_ID) !== id) throw Error('Wrong parcel')

  if (row.CO_NO !== 15 || text(row.PARCELNO) !== id || !/^\d{7}$/.test(text(row.ALT_KEY)))
    throw Error('Conflicting roll identity')
  if (!Number.isInteger(row.ASMNT_YR) || row.ASMNT_YR < 1900) throw Error('Invalid roll year')
  situs(row)
  return row
}
function situs(row) {
  const zip = required(row.PHY_ZIPCD),
    city = required(row.PHY_CITY),
    line = required(row.PHY_ADDR1)
  const parts = line.match(
    /^([1-9]\d*[A-Z]?) (?:(N|S|E|W|NE|NW|SE|SW) )?(.+) ([A-Z]{2,9})(?: (N|S|E|W|NE|NW|SE|SW))?(?: (?:APT |UNIT |STE |# ?)([A-Z0-9-]+))?$/,
  )
  if (
    !parts ||
    !/^3[234]\d{3}$/.test(zip) ||
    !/[a-z]/i.test(city) ||
    /#|\b(?:APT|UNIT|STE)\b/.test(parts[3])
  )
    throw Error('Ambiguous physical address')
  const line2 = text(row.PHY_ADDR2)
  const unit = line2 ? line2.match(/^(?:APT |UNIT |STE |# ?)([A-Z0-9-]+)$/)?.[1] : null
  if (line2 && (!unit || (parts[6] && parts[6] !== unit))) throw Error('Unresolved unit')
  return {
    number: parts[1],
    pre: parts[2] || null,
    name: required(parts[3]),
    type: parts[4],
    post: parts[5] || null,
    unit: unit || parts[6] ? required(unit || parts[6]) : null,
    city,
    zip,
  }
}

export async function handler({ input, readCapture, writeJson, writeRelationship }) {
  const captures = input.captures.captures
  if (captures.length !== 1 || captures[0].name !== 'parcel')
    throw Error('Expected one parcel capture')
  const req = captures[0].request
  const data = JSON.parse(await readCapture('parcel'))
  const id = parcelId(data.features?.[0]?.attributes?.PARCEL_ID)
  const row = record(data, id)
  const fields = query(id),
    values = req.multiValueQueryString
  if (
    req.url !== url ||
    req.method !== 'GET' ||
    Object.keys(values).length !== Object.keys(fields).length ||
    Object.keys(fields).some((k) => values[k]?.length !== 1 || values[k][0] !== fields[k][0])
  )
    throw Error('Wrong parcel capture request')
  const link = (type, from, to) =>
    writeRelationship({ type, from, to, name: 'rel_' + from + '_to_' + to + '_' + type })
  const source = 'source_http_request_parcel'
  await writeJson(source, req)
  await link('source_http_request_has_source_document', source, input.capture_documents.parcel)
  async function emit(name, data) {
    await writeJson(name, data)
    await link(name.replace(/_\d+$/, '') + '_has_source_http_request', name, source)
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

  const a = situs(row)
  await emit('normalized_address', {
    street_number: a.number,
    street_pre_directional_text: a.pre,
    street_name: a.name,
    street_suffix_type: streetType(a.type),
    street_post_directional_text: a.post,
    unit_identifier: a.unit,
    city_name: a.city,
    postal_code: a.zip,
    county_name: 'Brevard',
    state_code: 'FL',
    country_code: 'US',
    plus_four_postal_code: null,
    route_number: null,
  })
  const built =
    Number.isInteger(row.ACT_YR_BLT) && row.ACT_YR_BLT >= 1700 && row.ACT_YR_BLT <= row.ASMNT_YR
      ? row.ACT_YR_BLT
      : undefined
  await emit('property', {
    parcel_identifier: id,
    property_type: 'LandParcel',
    property_legal_description_text: text(row.S_LEGAL) || null,
    property_structure_built_year: built,
    number_of_units: row.NO_RES_UNT > 0 ? row.NO_RES_UNT : undefined,
    property_usage_type: row.DOR_UC === '001' ? 'Residential' : undefined,
    build_status: built ? 'Improved' : undefined,
  })
  await link('property_has_address', 'property', 'normalized_address')
  await emit('location', {
    township: text(row.TWN) || null,
    range: text(row.RNG) || null,
    section: text(row.SEC) || null,
    block: null,
  })
  await link('property_has_location', 'property', 'location')
  await emit('file', {
    name: 'Florida cadastral roll ' + row.ASMNT_YR,
    original_url: input.captures.sourceUrl.replaceAll('*', '%2A'),
  })
  await link('property_has_file', 'property', 'file')

  const transfers = new Map()
  for (const i of [1, 2]) {
    const year = row['SALE_YR' + i],
      month = text(row['SALE_MO' + i]),
      price = row['SALE_PRC' + i]
    const book = text(row['OR_BOOK' + i]),
      page = text(row['OR_PAGE' + i]),
      number = text(row['CLERK_NO' + i])
    if (!year && !month && !price && !book && !page && !number) continue
    if (
      !Number.isInteger(year) ||
      year < 1800 ||
      year > row.ASMNT_YR ||
      !/^(?:0?[1-9]|1[0-2])$/.test(month) ||
      !Number.isFinite(price) ||
      price <= 0 ||
      !(number || (book && page)) ||
      text(row['M_PAR_SAL' + i])
    )
      throw Error('Incomplete or multi-parcel sale')
    const key = book && page ? book + '/' + page : number
    if (transfers.has(key)) throw Error('Conflicting or duplicate sale references')
    transfers.set(key, price)
  }
  if (!transfers.size) throw Error('No priced transfer on roll')
  let index = 0
  for (const price of transfers.values()) {
    // The roll gives month and year only.
    const sale = 'sales_history_' + index++
    await emit(sale, { ownership_transfer_date: null, purchase_price_amount: price })
    // The group permits one direct sale and one sale file. Both slots retain source links.
    if (index === 1) await link('property_has_sales_history', 'property', sale)
    if (index === 1) await link('sales_history_has_file', sale, 'file')
  }
}
