// Henrico County GIS, Tax Parcels and CAMA Data External. A GPIN can
// describe a condominium complex with several distinct CAMA accounts.
const url =
  'https://portal.henrico.gov/mapping/rest/services/Layers/Tax_Parcels_and_CAMA_Data_External/FeatureServer/0/query'
const valid = (id) =>
  typeof id === 'string' && /^[78]\d\d-\d{3}-\d{4}$/.test(id)
const query = (id) => ({
  where: ["GPIN='" + id + "'"],
  outFields: ['*'],
  returnGeometry: ['true'], outSR: ['4326'],
  f: ['json'],
})
const clean = (v) =>
  v == null ? '' : v.trim().replace(/\s+/g, ' ').toUpperCase()
const bad =
  /\b(?:N A|NA|UNKNOWN|UNK|UNASSIGNED|NOT ASSIGNED|NO SITUS|NO SITE|NOT AVAILABLE|NOT PROVIDED|UNLOCATED|MISSING|NOT APPLICABLE|UNNAMED|UNADDRESSED|REDACTED|NONE|UNAVAILABLE|PENDING|NO (?:STREET|NAME|ADDRESS)|ADDRESS|VACANT|TBD|TBA|MULTIPLE|VARIOUS|TEST|NULL|UNDEFINED|PO BOX|P O BOX|X+)\b/
const suffixes =
  'Rds Blvd Lk Pike Ky Vw Curv Psge Ldg Mt Un Mdw Via Cor Kys Vl Pr Cv Isle Lgt Hbr Btm Hl Mews Hls Pnes Lgts Strm Hwy Trwy Skwy Is Est Vws Ave Exts Cvs Row Rte Fall Gtwy Wls Clb Frk Cpe Fwy Knls Rdg Jct Rst Spgs Cir Crst Expy Smt Trfy Cors Land Uns Jcts Ways Trl Way Trlr Aly Spg Pkwy Cmn Dr Grns Oval Cirs Pt Shls Vly Hts Clf Flt Mall Frds Cyn Lndg Mdws Rd Xrds Ter Prt Radl Grvs Rdgs Inlt Trak Byu Vlgs Ctr Ml Cts Arc Bnd Riv Flds Mtwy Msn Shrs Rue Crse Cres Anx Drs Sts Holw Vlg Prts Sta Fld Xrd Wall Tpke Ft Bg Knl Plz St Cswy Bgs Rnch Frks Ln Mtn Ctrs Orch Iss Brks Br Fls Trce Park Gdns Rpds Shl Lf Rpd Lcks Gln Pl Path Vis Lks Run Frg Brg Sqs Xing Pln Glns Blfs Plns Dl Clfs Ext Pass Gdn Brk Grn Mnr Cp Pne Spur Opas Upas Tunl Sq Lck Ests Shr Dm Mls Wl Mnrs Stra Frgs Frst Flts Ct Mtns Frd Nck Ramp Vlys Pts Bch Loop Byp Cmns Fry Walk Hbrs Dv Hvn Blf Grv Crk'.split(
    ' ',
  )
function readParcel(data, id) {
  if (
    !valid(id) ||
    data.error ||
    data.exceededTransferLimit ||
    !Array.isArray(data.features) ||
    data.features.length !== 1
  )
    throw invalidSourceRecord;
  const a = data.features[0].attributes
  if (
    a.GPIN !== id ||
    a.CAMA_GPIN !== id ||
    !Number.isSafeInteger(a.OBJECTID) ||
    a.OBJECTID <= 0 ||
    typeof a.PID !== 'string' ||
    !/^[1-9]\d*$/.test(a.PID) ||
    a.ACCOUNT_STATUS !== 0
  )
    throw invalidSourceRecord;
  const number = String(a.HOUSE_NUMBER),
    name = clean(a.ST_NAME),
    type = clean(a.ST_TYPE),
    pre = clean(a.PRE_DIR),
    post = clean(a.SUF_DIR)
  const suffix = suffixes.find((s) => s.toUpperCase() === type)
  const street = [number, pre, name, type, post].filter(Boolean).join(' ')
  const full = clean(a.FULL_ADDRESS),
    city = clean(a.CITY).match(/^([A-Z][A-Z '-]+) VA$/)?.[1],
    zip = clean(a.ZIP_CODE)
  const marker = / (?:APT |UNIT |STE |SUITE |# ?)([A-Z0-9]+(?:-[A-Z0-9]+)*)$/
  const inline = marker.exec(full)
  const unitOf = (v) => clean(v).replace(/^(?:APT |UNIT |STE |SUITE |# ?)/, '')
  const units = [inline?.[1], unitOf(a.UNIT), unitOf(a.PARCEL_UNIT)].filter(
    Boolean,
  )
  const unit = units[0] || null
  if (
    !Number.isSafeInteger(a.ADDRESS_KEY) ||
    a.ADDRESS_KEY <= 0 ||
    !/^[1-9]\d{0,4}$/.test(number) ||
    number === '99999' ||
    !Number.isSafeInteger(a.HOUSE_NUMBER) ||
    number !== clean(a.PARCEL_STREET_NUMBER) ||
    !suffix ||
    !/[A-Z]/.test(name) ||
    !/^[A-Z0-9][A-Z0-9 '.-]*$/.test(name) ||
    /\b(?:APT|STE|UNIT|SUITE|LOT|BLDG|TRLR)\b/.test(name) ||
    [pre, post].some((v) => v && !/^(?:[NS][WE]?|[WE])$/.test(v)) ||
    street !== full.replace(marker, '') ||
    [number, clean(a.PARCEL_STREET_DIRECTION), clean(a.PARCEL_STREET_NAME)]
      .filter(Boolean)
      .join(' ') !== street ||
    new Set(units).size > 1 ||
    (unit &&
      (!/^[A-Z0-9]+(?:-[A-Z0-9]+)*$/.test(unit) ||
        /^(?:0+|APT|STE|UNIT|SUITE)$/.test(unit))) ||
    (!unit &&
      (/CONDO/.test(clean(a.USE_DESCRIPTION)) ||
        /^UN /.test(clean(a.SUBDIVISION_LOT)))) ||
    !city ||
    city.trim() !== city ||
    !/^23\d{3}(?:-\d{4})?$/.test(zip) ||
    [full, city, unit || ''].some((s) =>
      bad.test(s.replace(/[.\/]/g, ' ').replace(/\s+/g, ' ')),
    )
  )
    throw invalidSourceRecord;
  return {
    a,
    site: {
      street_number: number,
      street_name: name,
      street_suffix_type: suffix,
      street_pre_directional_text: pre || null,
      street_post_directional_text: post || null,
      unit_identifier: unit,
      city_name: city,
      county_name: 'Henrico',
      state_code: 'VA',
      country_code: 'US',
      postal_code: zip.slice(0, 5),
      plus_four_postal_code: zip.slice(6) || null,
      route_number: null,
    },
  }
}

async function mapPreparedRecord({
  input,
  readCapture,
  writeJson,
  writeRelationship,
}) {
  const [c, ...rest] = input.captures.captures,
    req = c?.request,
    q = req?.multiValueQueryString
  const id = q?.where?.[0]?.match(/^GPIN='([0-9-]+)'$/)?.[1]
  if (
    !valid(id) ||
    rest.length ||
    c.name !== 'parcel' ||
    c.path !== 'captures/parcel.json' ||
    c.type !== 'json' ||
    req.method !== 'GET' ||
    req.url !== url ||
    Object.keys(req).length !== 3 ||
    Object.keys(q).length !== Object.keys(query(id)).length ||
    Object.entries(query(id)).some(
      ([k, [v]]) => !Array.isArray(q[k]) || q[k].length !== 1 || q[k][0] !== v,
    ) ||
    [input.captures.request_identifier, input.parcel?.parcel_identifier].some(
      (v) => v != null && v !== id,
    )
  )
    throw invalidSourceRecord;
  const replay =
    url +
    '?' +
    Object.entries(query(id))
      .map(([k, [v]]) => k + '=' + encodeURIComponent(v).replace(/'/g, '%27'))
      .join('&')
  if (input.captures.sourceUrl !== replay) throw invalidSourceRecord;
  const data = JSON.parse(await readCapture(c.name))
  const { a, site } = readParcel(data, id)
  const link = (type, from, to) =>
    writeRelationship({ type, from, to, name: 'rel_' + from + '_' + to })
  const source = 'source_http_request'
  await writeJson(source, req)
  await link(
    'source_http_request_has_source_document',
    source,
    input.capture_documents.parcel,
  )
  async function emit(type, value, rel = type, key = type) {
    await writeJson(key, value)
    await link(type + '_has_source_http_request', key, source)
    if (rel) await link('property_has_' + rel, 'property', key)
    return key
  }
  const original_url = replay.replace(/\*/g, '%2A')
  const use = clean(a.USE_DESCRIPTION)
  const oneFamily = /\(1 FAM\)/.test(use)
  const prop = {
    parcel_identifier: a.GPIN,
    property_type: oneFamily
      ? 'SingleFamily'
      : use.includes('TOWNHOUSE')
        ? 'Townhouse'
        : use === 'CONDOMINIUM'
          ? 'Condominium'
          : use.startsWith('VACANT ')
            ? 'VacantLand'
            : 'LandParcel',
    property_legal_description_text:
      a.LEGAL_DESCRIPTION?.trim().replace(/\s+/g, ' ') || null,
  }
  if (a.RESIDENTIAL_COMMERCIAL === 'R') prop.property_usage_type = 'Residential'
  if (a.RESIDENTIAL_COMMERCIAL === 'C') prop.property_usage_type = 'Commercial'
  if (oneFamily) prop.number_of_units = 1
  if (a.NUMBER_UNITS_APARTMENT > 0) {
    if (oneFamily || !Number.isSafeInteger(a.NUMBER_UNITS_APARTMENT))
      throw Error('Conflicting apartment count')
    prop.number_of_units = a.NUMBER_UNITS_APARTMENT
  }
  const sub = clean(a.SUBDIVISION_NAME)
  if (sub && sub !== 'ACREAGE' && !bad.test(sub)) prop.subdivision = sub
  if (a.YEAR_BUILT) {
    if (
      !Number.isInteger(a.YEAR_BUILT) ||
      a.YEAR_BUILT < 1600 ||
      a.YEAR_BUILT > 2100
    )
      throw Error('Invalid construction year')
    prop.property_structure_built_year = a.YEAR_BUILT
    if (a.SQFT_FINISHED > 0) prop.build_status = 'Improved'
  }
  if (a.SQFT_FINISHED) {
    if (!Number.isSafeInteger(a.SQFT_FINISHED) || a.SQFT_FINISHED < 10)
      throw Error('Invalid finished area')
    if (a.RESIDENTIAL_COMMERCIAL === 'R')
      prop.livable_floor_area = String(a.SQFT_FINISHED)
  }
  await emit('property', prop, null)
  await emit('normalized_address', site, 'address')
  const part = (v, label) =>
    clean(v).startsWith(label + ' ') ? clean(v).slice(label.length + 1) : null
  await emit('location', {
    lot: part(a.SUBDIVISION_LOT, 'LT'),
    block: part(a.SUBDIVISION_BLOCK, 'BL'),
    section: part(a.SUBDIVISION_SECTION, 'SC'),
    range: null,
    township: null,
  })
  await emit('file', {
    name: 'Henrico County GIS Tax Parcels and CAMA Data ' + id + '.json',
    original_url,
  })
  // The publisher labels these two pairs as current and last year.
  const year = Number(a.TAX_YEAR)
  if (!/^(19|20)\d\d$/.test(a.TAX_YEAR)) throw Error('Missing assessment year')
  for (const period of ['CURRENT', 'PRIOR']) {
    const land = a['LAND_VALUE_' + period],
      building = a['IMPROVEMENTS_VALUE_' + period]
    if (land == null && building == null) {
      if (period === 'CURRENT') throw Error('Missing current assessment')
      continue
    }
    if (
      [land, building].some(
        (v) => v != null && (!Number.isSafeInteger(v) || v < 0),
      )
    )
      throw Error('Invalid assessment value')
    const prior = period === 'PRIOR'
    if (
      prior &&
      !['LAND_VALUE_PRIOR', 'IMPROVEMENTS_VALUE_PRIOR'].every((name) =>
        data.fields.some((f) => f.name === name && /Last Yr\./.test(f.alias)),
      )
    )
      throw Error('Missing prior year labels')
    const key = await emit(
      'tax',
      {
        tax_year: year - Number(prior),
        property_land_amount: land ?? null,
        property_building_amount: building ?? null,
        property_assessed_value_amount:
          land != null && building != null ? land + building : null,
        monthly_tax_amount: null,
        period_start_date: null,
        period_end_date: null,
      },
      'tax',
      prior ? 'tax_prior' : 'tax',
    )
    await link('tax_has_file', key, 'file')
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
