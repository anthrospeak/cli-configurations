// County of Ventura RMA, Ventura_County_Parcels (2018 snapshot).
// Select the property columns at the service. Owner and mailing data are excluded.
const endpoint =
  'https://services5.arcgis.com/umIjvohPcWJU5ij6/arcgis/rest/services/Ventura_County_Parcels/FeatureServer/0/query'
const fields =
  'APN,APN_SUFFIX,APN10,APN_STATUS,MULTI,VOID_YR,SITUS,SITUS_NR,SITUS_DIR,SITUS_STRE,SITUS_TYP,SITUS_UNIT,CONDO_UNIT,CONDO_BLDG,MH_SPACE,TRACT,BLK,LOT,LOT_SUB,MAP_NR,SITE_USE,ZONE,YR_BLT,DT_SALE,DOC_NR,DOC_DT,DOC_TYPE,EFF_DOC_DT' +
  ',SQ_FT_L,ACREAGE,LOT_WIDTH,LOT_DEPTH,FRONTAGE,FLR_1A,FLR_2A,FLR_3A,BAL_A,POR_A,BSMT_A,ADDN_1A,ADDN_2A,OTHER_A,GAR_A,CARPT_A,PAT_A,EN_PAT_A,POOL_A,DECK_A,FP,BEDS,FAM_DEN,DINING,UTIL_RM,OTHER_RMS,TOT_RMS,BATHS,OFFICE_A,MEZZ_A,RETAIL_A,SHOP_A,STORAGE_A,WHSE_A'
const text = (value) =>
  String(value ?? '')
    .trim()
    .replace(/\s+/g, ' ')
    .toUpperCase()
function query(id) {
  if (typeof id !== 'string' || !/^(?!0{9}|9{9})\d{9,10}$/.test(id))
    throw Error('Expected Ventura APN or APN10')
  return {
    where: [(id.length === 10 ? 'APN10' : 'APN') + "='" + id + "'"],
    outFields: [fields],
    outSR: ['4326'],
    returnGeometry: ['true'],
    returnCentroid: ['true'],
    f: ['json'],
  }
}
const invalid =
  /\b(?:UNKNOWN|NONE|NULL|NA|N A|TBD|TBA|UNK|UNNAMED|UNASSIGNED|UNAVAILABLE|VARIOUS|MULTIPLE|UNDETERMINED|NOT ASSIGNED|NOT AVAILABLE|NO ADDRESS|NO STREET|NO SITUS|VACANT|PO BOX|INVALID|REDACTED|PRIVATE|TEST|X+)\b/
function site(a) {
  const number = text(a.SITUS_NR),
    pre = text(a.SITUS_DIR),
    name = text(a.SITUS_STRE)
  const type = text(a.SITUS_TYP),
    rawUnit = text(a.SITUS_UNIT)
  const unit = rawUnit.replace(/^(?:UNIT |APT |STE |SUITE |#)\s*/, '')
  const full = [number, pre, name, type, rawUnit].filter(Boolean).join(' ')
  if (
    !/^[1-9]\d*[A-Z]?$/.test(number) ||
    /^9{5,}/.test(number) ||
    (pre && !/^(?:N|S|E|W|NE|NW|SE|SW)$/.test(pre)) ||
    !/[A-Z]/.test(name) ||
    /^\d+ /.test(name) ||
    /[^A-Z0-9 '.-]/.test(name) ||
    invalid.test(full) ||
    /^(?:UNIT|APT|STE|BLDG|SUITE|SPACE|LOT)$/.test(unit) ||
    /\b(?:UNIT|STE|APT|SUITE|LOT|SPACE|BLDG|TRAILER|N|S|E|W|NE|NW|SE|SW)\b/.test(name) ||
    text(a.SITUS) !== full
  )
    throw Error('Missing, ambiguous or conflicting property situs')
  if (
    (rawUnit && (!/^[A-Z0-9]+(?:-[A-Z0-9]+)?$/.test(unit) || /^(?:0+|\d+-\d+)$/.test(unit))) ||
    [a.CONDO_UNIT, a.MH_SPACE].some((v) => text(v) && text(v).replace(/^#/, '') !== unit) ||
    text(a.CONDO_BLDG)
  )
    throw Error('Ambiguous unit or building')
  const expanded = {
    AV: 'AVE',
    BL: 'BLVD',
    CI: 'CIR',
    HY: 'HWY',
    PK: 'PKWY',
    PLZ: 'PLZ',
    WY: 'WAY',
    TR: 'TRL',
    TE: 'TER',
  }
  const end = expanded[type] || type
  const known =
    'ALY AVE BLVD CIR CT DR EXPY FWY HWY LN LOOP PKWY PL PLZ RD SQ ST TER TRL WAY CV PT ROW PATH RTE RUN WALK XING'.split(
      ' ',
    )
  if ((type && !known.includes(end)) || (!type && known.includes(name.split(' ').at(-1))))
    throw Error('Ambiguous situs suffix')
  return {
    street_number: number,
    street_pre_directional_text: pre || null,
    street_name: name,
    street_suffix_type: end ? end[0] + end.slice(1).toLowerCase() : null,
    street_post_directional_text: null,
    route_number: null,
    unit_identifier: unit || null,
    city_name: null,
    county_name: 'Ventura',
    state_code: 'CA',
    country_code: 'US',
    postal_code: null,
    plus_four_postal_code: null,
  }
}
function date(value) {
  const d = text(value)
  if (!d || /^0+$/.test(d)) return null
  const iso = d.slice(0, 4) + '-' + d.slice(4, 6) + '-' + d.slice(6)
  if (
    !/^\d{8}$/.test(d) ||
    d <= '19000101' ||
    d > '20181129' ||
    !Number.isFinite(Date.parse(iso)) ||
    new Date(iso).toISOString().slice(0, 10) !== iso
  )
    throw Error('Invalid transfer date in 2018 extract')
  return iso
}
function history(a) {
  const sale = date(a.DT_SALE)
  const kind = { GD: 'Grant Deed', QD: 'Quitclaim Deed' }[text(a.DOC_TYPE)]
  // Other document codes alone do not establish a transfer. Never attach a
  // subsequent recorded document to a different sale date.
  const recorded = kind ? date(a.DOC_DT) : null
  if (recorded && text(a.EFF_DOC_DT) && date(a.EFF_DOC_DT) !== recorded)
    throw Error('Ambiguous effective and document dates')
  if (recorded && typeof a.DOC_NR !== 'string' && a.DOC_NR != null)
    throw Error('Expected instrument number as text')
  const instrument = text(a.DOC_NR)
  if (recorded && instrument && !/^(?!0+$)\d+$/.test(instrument)) throw Error('Invalid deed number')
  const days = [...new Set([sale, recorded].filter(Boolean))].sort().reverse()
  return days.map((day) => ({
    day,
    deed:
      day === recorded
        ? { deed_type: kind, ...(instrument ? { instrument_number: instrument } : {}) }
        : null,
  }))
}
function record(data, id) {
  query(id)
  if (
    data.error ||
    data.exceededTransferLimit ||
    data.spatialReference?.wkid !== 4326 ||
    !Array.isArray(data.features) ||
    data.features.length !== 1
  )
    throw Error('Incomplete, missing or duplicate parcel')
  const feature = data.features[0],
    a = feature.attributes
  if (
    typeof a.APN !== 'string' ||
    !/^\d{9}$/.test(a.APN) ||
    typeof a.APN_SUFFIX !== 'string' ||
    !/^\d$/.test(a.APN_SUFFIX) ||
    a.APN + a.APN_SUFFIX !== a.APN10 ||
    (id !== a.APN10 && id !== a.APN) ||
    a.MULTI !== 1 ||
    text(a.VOID_YR) ||
    text(a.APN_STATUS) ||
    fields.split(',').some((k) => !Object.hasOwn(a, k))
  )
    throw Error('Mismatched, multi-part or inactive parcel')
  const address = site(a),
    transfers = history(a)

  return { feature, a, address, transfers }
}
async function acquireParcel({ input, params, tools }) {
  if (
    !input ||
    Array.isArray(input) ||
    Object.keys(input).join() !== 'parcel_id' ||
    Object.keys(params ?? {}).length
  )
    throw Error('Only parcel_id accepted')
  const id = input.parcel_id
  const res = await tools.http.request({
    url: endpoint,
    method: 'GET',
    multiValueQueryString: query(id),
  })
  if (res.status !== 200) throw Error('Ventura parcel HTTP ' + res.status)
  record(res.json(), id)
  await tools.capture.save('parcel', res)
}

// Direct CSV selectors remain strings, including padding and leading zeroes.
export async function fetch(context) {
  const row = context.input
  const keys = row && typeof row === 'object' && !Array.isArray(row) ? Object.keys(row) : []
  if (keys.length !== 1 || !['request_identifier', 'parcel_id'].includes(keys[0]) ||
      typeof row[keys[0]] !== 'string' || !row[keys[0]].trim()) {
    throw Error('INVALID_PARCEL_SELECTOR')
  }
  return acquireParcel({ ...context, input: { parcel_id: row[keys[0]] } })
}
