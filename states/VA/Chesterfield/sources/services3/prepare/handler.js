// Chesterfield County GIS, ParcelsEnriched. GPIN is not always unique.
// Name is the text representation of the 15-digit TaxID.
const url =
  'https://services3.arcgis.com/TsynfzBSE6sXfoLq/arcgis/rest/services/Cadastral_ProdA/FeatureServer/3/query'
const valid = (id) =>
  typeof id === 'string' && /^[1-9]\d{9}(?:\d{5})?$/.test(id)
const query = (id) => ({
  where: [(id.length === 10 ? 'GPIN' : 'Name') + "='" + id + "'"],
  outFields: ['*'],
  returnGeometry: ['true'],
  outSR: ['4326'],
  f: ['json'],
})
const clean = (v) => v?.trim().toUpperCase().replace(/\s+/g, ' ') || ''
const invalid =
  /\b(?:TEST|MISSING|NO SITUS|NO SITE|T B D|UNADDRESSED|NOT PROVIDED|NOT KNOWN|NOT APPLICABLE|UNDETERMINED|UNLOCATED|NOT SET|N A|NA|UNKNOWN|UNK|REDACTED|VACANT|UNNAMED|NONE|NO NAME|NO STREET|NO ADDRESS|NULL|UNAVAILABLE|NOT AVAILABLE|UNDEFINED|UNASSIGNED|NOT ASSIGNED|TBD|TBA|MULTIPLE|VARIOUS|PENDING|PO BOX|P O BOX|X+)\b/
function parcel(data, id) {
  if (
    !valid(id) ||
    data.error ||
    data.exceededTransferLimit ||
    !Array.isArray(data.features) ||
    data.features.length !== 1
  )
    throw Error('Missing, ambiguous or incomplete Chesterfield parcel')
  const r = data.features[0].attributes
  if (
    !Number.isSafeInteger(r.OBJECTID) ||
    !Number.isSafeInteger(r.TaxID) ||
    String(r.TaxID) !== r.Name ||
    !/^[1-9]\d{14}$/.test(r.Name) ||
    r.GPIN !== r.Name.slice(0, 10) ||
    id !== (id.length === 10 ? r.GPIN : r.Name)
  )
    throw Error('Conflicting GPIN or TaxID')
  const number = String(r.HouseNum),
    street = clean(r.StreetName),
    suffix = clean(r.StreetType),
    dir = clean(r.StreetDir)
  const line = clean(r.Address)
  const unit = line.match(
    / (?:UNIT |APT |STE |SUITE |# ?)([A-Z0-9]+(?:-[A-Z0-9]+)?)$/,
  )
  const base = unit ? line.slice(0, unit.index) : line
  const before = [number, dir, street, suffix].filter(Boolean).join(' ')
  const after = [number, street, suffix, dir].filter(Boolean).join(' ')
  const zips = [clean(r.Zip), clean(r.ZipZip)].filter(Boolean)
  if (
    !/^[1-9]\d{0,5}$/.test(number) ||
    /^9{5,}$/.test(number) ||
    !/[A-Z]/.test(street) ||
    !/^[A-Z0-9][A-Z0-9 '-]*$/.test(street) ||
    invalid.test(line) ||
    /\b(?:UNIT|APT|STE|SUITE|BLDG|LOT|N|S|E|W|NW|NE|SW|SE)\b/.test(street) ||
    !suffix ||
    (dir && !/^(?:[NS][EW]?|[EW])$/.test(dir)) ||
    (base !== before && base !== after) ||
    new Set(zips).size !== 1 ||
    !/^23(?:1(?:12|13|14|20)|2(?:24|25|34|35|36|37)|8(?:03|31|32|34|36|38))$/.test(
      zips[0],
    ) ||
    (unit && /^(?:0+|UNIT|APT|STE|SUITE)$/.test(unit[1])) ||
    (!unit &&
      (/CONDO/.test(clean(r.ParcelType) + ' ' + clean(r.SubdivisionName)) ||
        !r.Name.endsWith('00000')))
  )
    throw Error('Incomplete or conflicting numbered situs, unit or ZIP')
  const type =
    'Rds Blvd Lk Pike Ky Vw Curv Psge Ldg Mt Un Mdw Via Cor Kys Vl Pr Cv Isle Lgt Hbr Btm Hl Mews Hls Pnes Lgts Strm Hwy Trwy Skwy Is Est Vws Ave Exts Cvs Row Rte Fall Gtwy Wls Clb Frk Cpe Fwy Knls Rdg Jct Rst Spgs Cir Crst Expy Smt Trfy Cors Land Uns Jcts Ways Trl Way Trlr Aly Spg Pkwy Cmn Dr Grns Oval Cirs Pt Shls Vly Hts Clf Flt Mall Frds Cyn Lndg Mdws Rd Xrds Ter Prt Radl Grvs Rdgs Inlt Trak Byu Vlgs Ctr Ml Cts Arc Bnd Riv Flds Mtwy Msn Shrs Rue Crse Cres Anx Drs Sts Holw Vlg Prts Sta Fld Xrd Wall Tpke Ft Bg Knl Plz St Cswy Bgs Rnch Frks Ln Mtn Ctrs Orch Iss Brks Br Fls Trce Park Gdns Rpds Shl Lf Rpd Lcks Gln Pl Path Vis Lks Run Frg Brg Sqs Xing Pln Glns Blfs Plns Dl Clfs Ext Pass Gdn Brk Grn Mnr Cp Pne Spur Opas Upas Tunl Sq Lck Ests Shr Dm Mls Wl Mnrs Stra Frgs Frst Flts Ct Mtns Frd Nck Ramp Vlys Pts Bch Loop Byp Cmns Fry Walk Hbrs Dv Hvn Blf Grv Crk'
      .split(' ')
      .find((s) => s.toUpperCase() === suffix)
  if (!type) throw Error('Unsupported street suffix')
  return {
    r,
    site: {
      street_number: number,
      street_name: street,
      street_suffix_type: type,
      street_pre_directional_text: (base === before && dir) || null,
      street_post_directional_text: (base === after && dir) || null,
      unit_identifier: unit?.[1] || null,
      county_name: 'Chesterfield',
      city_name: null,
      state_code: 'VA',
      country_code: 'US',
      postal_code: zips[0],
      plus_four_postal_code: null,
      route_number: null,
    },
  }
}

async function acquireParcel({ input, params, tools }) {
  const id = input?.parcel_id
  if (
    !valid(id) ||
    Array.isArray(input) ||
    Object.keys(input).length !== 1 ||
    !Object.hasOwn(input, 'parcel_id') ||
    Object.keys(params ?? {}).length
  )
    throw Error('Only a Chesterfield parcel_id string is accepted')
  const res = await tools.http.request({
    method: 'GET',
    url,
    multiValueQueryString: query(id),
  })
  if (res.status !== 200) throw Error('Chesterfield GIS HTTP ' + res.status)
  parcel(res.json(), id)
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
