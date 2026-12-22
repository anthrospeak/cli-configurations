// Stafford County GIS, Parcels. The compact key is a separate published field.
// A padded tax-map request must agree with PRCLID including its internal spaces.
const url =
  'https://services1.arcgis.com/qKiA6JuCrE2l72iL/arcgis/rest/services/Parcels/FeatureServer/0/query'
const valid = (id) =>
  typeof id === 'string' && /^(?![0 ]+$)[0-9][0-9A-Z ]{0,20}[0-9A-Z]$/.test(id)
const compact = (id) => id.replaceAll(' ', '')
const query = (id) => ({
  where: [
    "PARCEL_ID_NSP='" +
      compact(id) +
      "'" +
      (id.includes(' ') ? " AND TRIM(BOTH ' ' FROM PRCLID)='" + id + "'" : ''),
  ],
  outFields: ['*'],
  returnGeometry: ['true'],
  outSR: ['4326'],
  f: ['json'],
})
const clean = (x) => {
  if (x != null && typeof x !== 'string') throw Error('Invalid parcel text')
  return (x ?? '').trim().toUpperCase().replace(/ +/g, ' ')
}
const bad =
  /\b(?:NO SITUS|NO ADDRESS|NO NAME|NOT ASSIGNED|NOT AVAILABLE|NOT PROVIDED|UNADDRESSED|UNASSIGNED|UNNAMED|UNAVAILABLE|UNKNOWN|UNDEFINED|NONAME|REDACTED|MISSING|INVALID|DUMMY|TEST|PENDING|NONE|NULL|TBD|T B D|TBA|UNK|VARIOUS|MULTIPLE|NA|N A|VACANT|ADDRESS|PO BOX|P O BOX|X+)\b/
function parcel(data, id) {
  const feature = data.features?.[0],
    a = feature?.attributes
  const key = a?.PRCLID?.trim()
  if (
    !valid(id) ||
    data.error ||
    data.exceededTransferLimit ||
    !Array.isArray(data.features) ||
    data.features.length !== 1 ||
    !valid(key) ||
    compact(key) !== a.PARCEL_ID_NSP ||
    (id !== key && id !== a.PARCEL_ID_NSP) ||
    clean(a.Locality) !== 'STAFFORD' ||
    (a.PARID3?.trim() && a.PARID3.trim() !== String(a.PRCLKEY))
  )
    throw Error('Missing, ambiguous or conflicting Stafford parcel')
  const number = clean(a.STNO),
    name = clean(a.STNAME),
    suffix = clean(a.SUFFIX),
    post = clean(a.POSTDIR)
  const city = clean(a.CITY),
    zip = clean(a.ZIP)
  const type =
    'Rds Blvd Lk Pike Ky Vw Curv Psge Ldg Mt Un Mdw Via Cor Kys Vl Pr Cv Isle Lgt Hbr Btm Hl Mews Hls Pnes Lgts Strm Hwy Trwy Skwy Is Est Vws Ave Exts Cvs Row Rte Fall Gtwy Wls Clb Frk Cpe Fwy Knls Rdg Jct Rst Spgs Cir Crst Expy Smt Trfy Cors Land Uns Jcts Ways Trl Way Trlr Aly Spg Pkwy Cmn Dr Grns Oval Cirs Pt Shls Vly Hts Clf Flt Mall Frds Cyn Lndg Mdws Rd Xrds Ter Prt Radl Grvs Rdgs Inlt Trak Byu Vlgs Ctr Ml Cts Arc Bnd Riv Flds Mtwy Msn Shrs Rue Crse Cres Anx Drs Sts Holw Vlg Prts Sta Fld Xrd Wall Tpke Ft Bg Knl Plz St Cswy Bgs Rnch Frks Ln Mtn Ctrs Orch Iss Brks Br Fls Trce Park Gdns Rpds Shl Lf Rpd Lcks Gln Pl Path Vis Lks Run Frg Brg Sqs Xing Pln Glns Blfs Plns Dl Clfs Ext Pass Gdn Brk Grn Mnr Cp Pne Spur Opas Upas Tunl Sq Lck Ests Shr Dm Mls Wl Mnrs Stra Frgs Frst Flts Ct Mtns Frd Nck Ramp Vlys Pts Bch Loop Byp Cmns Fry Walk Hbrs Dv Hvn Blf Grv Crk'
      .split(' ')
      .find((t) => t.toUpperCase() === suffix)
  const street = [number, name, suffix, post].filter(Boolean).join(' ')
  // The layer has no explicit unit field. Reject unexplained address components.
  if (
    !/^[1-9]\d{0,4}[A-Z]?$/.test(number) ||
    /^99999/.test(number) ||
    !type ||
    !/^[A-Z0-9][A-Z0-9 '.-]*$/.test(name) ||
    !/[A-Z]/.test(name) ||
    /\b(?:UNIT|APT|STE|SUITE|BLDG|LOT|BOX|N|S|E|W|NE|NW|SE|SW)\b/.test(name) ||
    (post && !/^(?:N|E|S|W|NE|NW|SE|SW)$/.test(post)) ||
    clean(a.STSUB) ||
    !Object.hasOwn(a, 'STSUB') ||
    clean(a.FULLADD) !== street ||
    (clean(a.GEAC_ADDRE) && clean(a.GEAC_ADDRE) !== street) ||
    !/^[A-Z][A-Z '-]+$/.test(city) ||
    !/^(?:2240[56]|2255[46])(?:-\d{4})?$/.test(zip) ||
    [name, city].some((s) => bad.test(s.replaceAll('.', '')))
  )
    throw Error('Missing or inconsistent Stafford situs')
  const site = {
    street_number: number,
    street_name: name,
    street_suffix_type: type,
    street_pre_directional_text: null,
    street_post_directional_text: post || null,
    route_number: null,
    unit_identifier: null,
    city_name: city,
    county_name: 'Stafford',
    state_code: 'VA',
    country_code: 'US',
    postal_code: zip.slice(0, 5),
    plus_four_postal_code: zip.slice(6) || null,
  }
  const rings = feature.geometry?.rings
  if (
    data.spatialReference?.wkid !== 4326 ||
    data.geometryType !== 'esriGeometryPolygon' ||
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
            !Number.isFinite(y) ||
            x < -77.9 ||
            x > -77.2 ||
            y < 38.23 ||
            y > 38.65,
        ),
    )
  )
    throw Error('Invalid Stafford boundary')
  return { a, site, rings, key }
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
    throw Error('Only a Stafford parcel_id string is accepted')
  const response = await tools.http.request({
    url,
    method: 'GET',
    multiValueQueryString: query(id),
  })
  if (response.status !== 200)
    throw Error('GIS Parcels HTTP ' + response.status)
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
