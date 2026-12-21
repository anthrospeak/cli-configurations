// Henrico County GIS, Tax Parcels and CAMA Data External. A GPIN can
// describe a condominium complex with several distinct CAMA accounts.
const url =
  'https://portal.henrico.gov/mapping/rest/services/Layers/Tax_Parcels_and_CAMA_Data_External/FeatureServer/0/query'
const valid = (id) =>
  typeof id === 'string' && /^[78]\d\d-\d{3}-\d{4}$/.test(id)
const query = (id) => ({
  where: ["GPIN='" + id + "'"],
  outFields: ['*'],
  returnGeometry: ['true'],
  outSR: ['4326'],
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
    throw Error('Missing, partial or ambiguous Henrico parcel')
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
    throw Error('Conflicting or inactive Henrico account')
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
    throw Error('Missing or conflicting Henrico situs, place or unit')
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
async function acquireParcel({ input, params, tools }) {
  const id = input?.parcel_id
  if (
    !valid(id) ||
    Array.isArray(input) ||
    !Object.hasOwn(input, 'parcel_id') ||
    Object.keys(input).length !== 1 ||
    Object.keys(params ?? {}).length
  )
    throw Error('Only parcel_id containing a Henrico GPIN is accepted')
  const res = await tools.http.request({
    method: 'GET',
    url,
    multiValueQueryString: query(id),
  })
  if (res.status !== 200) throw Error('Henrico GIS HTTP ' + res.status)
  readParcel(res.json(), id)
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
