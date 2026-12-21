// Prince William County GIS, Parcel CAMA Public. GPIN is the land parcel key.
const url =
  'https://gisweb.pwcva.gov/arcgis/rest/services/GTS/CAMA_Parcels/MapServer/4/query'
const valid = (id) =>
  typeof id === 'string' && /^(?!0000-00-0000)\d{4}-\d{2}-\d{4}$/.test(id)
const query = (id) => ({
  where: ["GPIN='" + id + "'"],
  outFields: ['*'],
  returnGeometry: ['true'],
  outSR: ['4326'],
  f: ['json'],
})
const clean = (v) =>
  typeof v === 'string' ? v.trim().replace(/\s+/g, ' ') : ''
const bad =
  /\b(?:UNASSIGNED|MISSING|UNKNOWN|TBD|TBA|NONE|UNK|VACANT|NOT ASSIGNED|NO SITUS|NO STREET|NO SITE|NOT PROVIDED|NO NAME|NONAME|NO ADDRESS|UNNAMED|REDACTED|UNAVAILABLE|UNADDRESSED|NULL|NA|N A|NOT AVAILABLE|T B D|NOT APPLICABLE|VARIOUS|MULTIPLE|PENDING|INVALID|UNDEFINED|TEST|DUMMY|PO BOX|P O BOX|X+)\b/
function parcel(data, id) {
  const feature = data.features?.[0],
    a = feature?.attributes
  if (
    !valid(id) ||
    data.error ||
    data.exceededTransferLimit ||
    !Array.isArray(data.features) ||
    data.features.length !== 1 ||
    a?.GPIN !== id ||
    a.ParcelRecordationStatus !== 'Active' ||
    [a.CAMA_GPIN, a.CAMA_MAPBLOLOT].some(
      (x) => x != null && x !== '' && x !== id,
    ) ||
    a.CAMA_Account2 ||
    a.CAMA_USECODE2
  )
    throw Error('Missing, conflicting or ambiguous active GPIN')
  // Unprefixed fields describe the site. CAMA_ADDRESS*, CAMA_UNIT and CAMA_CITY are mailing fields.
  const number = a.StreetNumber,
    name = clean(a.StreetName).toUpperCase()
  const city = clean(a.City).toUpperCase(),
    zip = clean(a.ZipCode)
  const type =
    'Rds Blvd Lk Pike Ky Vw Curv Psge Ldg Mt Un Mdw Via Cor Kys Vl Pr Cv Isle Lgt Hbr Btm Hl Mews Hls Pnes Lgts Strm Hwy Trwy Skwy Is Est Vws Ave Exts Cvs Row Rte Fall Gtwy Wls Clb Frk Cpe Fwy Knls Rdg Jct Rst Spgs Cir Crst Expy Smt Trfy Cors Land Uns Jcts Ways Trl Way Trlr Aly Spg Pkwy Cmn Dr Grns Oval Cirs Pt Shls Vly Hts Clf Flt Mall Frds Cyn Lndg Mdws Rd Xrds Ter Prt Radl Grvs Rdgs Inlt Trak Byu Vlgs Ctr Ml Cts Arc Bnd Riv Flds Mtwy Msn Shrs Rue Crse Cres Anx Drs Sts Holw Vlg Prts Sta Fld Xrd Wall Tpke Ft Bg Knl Plz St Cswy Bgs Rnch Frks Ln Mtn Ctrs Orch Iss Brks Br Fls Trce Park Gdns Rpds Shl Lf Rpd Lcks Gln Pl Path Vis Lks Run Frg Brg Sqs Xing Pln Glns Blfs Plns Dl Clfs Ext Pass Gdn Brk Grn Mnr Cp Pne Spur Opas Upas Tunl Sq Lck Ests Shr Dm Mls Wl Mnrs Stra Frgs Frst Flts Ct Mtns Frd Nck Ramp Vlys Pts Bch Loop Byp Cmns Fry Walk Hbrs Dv Hvn Blf Grv Crk'
      .split(' ')
      .find((t) => t.toUpperCase() === clean(a.StreetType).toUpperCase())
  const unit = clean(a.UnitNumber)
    .toUpperCase()
    .replace(/^(?:UNIT |APT |STE |SUITE |# ?)/, '')
  if (
    !Object.hasOwn(a, 'UnitNumber') ||
    !Number.isInteger(number) ||
    number <= 0 ||
    number >= 99999 ||
    !type ||
    !/^[A-Z0-9][A-Z0-9 '.-]*$/.test(name) ||
    !/[A-Z]/.test(name) ||
    /\b(?:UNIT|APT|STE|SUITE|BLDG|LOT|BOX|N|S|E|W|NE|NW|SE|SW)\b/.test(name) ||
    !/^[A-Z][A-Z '-]+$/.test(city) ||
    !/^(?:201|22[01])\d{2}(?:-\d{4})?$/.test(zip) ||
    [city, name, unit].some((t) => bad.test(t.replaceAll('.', ''))) ||
    (a.UnitNumber != null &&
      a.UnitNumber !== '' &&
      (!/^[A-Z0-9]+(?:-[A-Z0-9]+)*$/.test(unit) ||
        /^(?:0+|APT|STE|UNIT|SUITE)$/.test(unit)))
  )
    throw Error('Missing or ambiguous Prince William situs')
  const rings = feature.geometry?.rings
  if (
    data.spatialReference?.wkid !== 4326 ||
    !Array.isArray(rings) ||
    !rings.length ||
    rings.some(
      (r) =>
        !Array.isArray(r) ||
        r.length < 4 ||
        r[0].join() !== r.at(-1).join() ||
        r.some(
          ([x, y]) =>
            !Number.isFinite(x) ||
            x < -77.85 ||
            x > -77.16 ||
            !Number.isFinite(y) ||
            y < 38.47 ||
            y > 38.98,
        ),
    )
  )
    throw Error('Invalid Prince William parcel boundary')
  const site = {
    street_number: String(number),
    street_name: name,
    street_suffix_type: type,
    street_pre_directional_text: null,
    street_post_directional_text: null,
    route_number: null,
    unit_identifier: unit || null,
    city_name: city,
    county_name: 'Prince William',
    state_code: 'VA',
    country_code: 'US',
    postal_code: zip.slice(0, 5),
    plus_four_postal_code: zip.slice(6) || null,
  }
  return { a, site, rings }
}

async function acquireParcel({ input, tools, params, ...extra }) {
  const id = input?.parcel_id
  if (
    !valid(id) ||
    Array.isArray(input) ||
    Object.keys(input).join() !== 'parcel_id' ||
    Object.keys(params ?? {}).length ||
    Object.keys(extra).length
  )
    throw Error('Only a Prince William parcel_id string is accepted')
  const response = await tools.http.request({
    url,
    method: 'GET',
    multiValueQueryString: query(id),
  })
  if (response.status !== 200)
    throw Error('Parcel CAMA Public HTTP ' + response.status)
  parcel(response.json(), id)
  await tools.capture.save('parcel', response)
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
