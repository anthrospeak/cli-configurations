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
    throw invalidSourceRecord;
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
    throw invalidSourceRecord;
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
    throw invalidSourceRecord;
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

async function mapPreparedRecord({
  input,
  readCapture,
  writeJson,
  writeRelationship,
}) {
  const [c, ...extra] = input.captures.captures
  const req = c?.request,
    q = req?.multiValueQueryString
  const id = /^GPIN='([^']+)'$/.exec(q?.where?.[0])?.[1]
  if (
    !valid(id) ||
    extra.length ||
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
      (x) => x != null && x !== id,
    ) ||
    !input.capture_documents?.parcel
  )
    throw invalidSourceRecord;
  const { a, site, rings } = parcel(JSON.parse(await readCapture(c.name)), id)
  const source = 'source_http_request'
  const link = (type, from, to) =>
    writeRelationship({ name: 'rel_' + from + '_' + to, type, from, to })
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
  }
  const property = {
    parcel_identifier: id,
    property_type: 'LandParcel',
    property_legal_description_text: null,
  }
  const subdivision = clean(a.SubdivisionName)
  if (subdivision && !bad.test(subdivision.toUpperCase()))
    property.subdivision = subdivision
  await emit('property', property, null)
  await emit('parcel', { parcel_identifier: id })
  await emit('normalized_address', site, 'address')
  const original_url =
    url +
    '?' +
    Object.entries(q)
      .map(
        ([k, [v]]) =>
          k +
          '=' +
          encodeURIComponent(v).replace(/'/g, '%27').replace(/\*/g, '%2A'),
      )
      .join('&')
  await emit('file', {
    name: 'Prince William County Parcel CAMA Public ' + id + '.json',
    original_url,
  })
  if (rings.length === 1) {
    await emit(
      'geometry',
      {
        polygon: rings[0].map(([longitude, latitude]) => ({
          latitude,
          longitude,
        })),
      },
      null,
    )
    await link('parcel_has_geometry', 'parcel', 'geometry')
  }
  const lot = clean(a.LotNumber),
    block = clean(a.SubdivisionBlock)
  if (lot || block)
    await emit('location', {
      lot: lot || null,
      block: block || null,
      section: null,
      range: null,
      township: null,
    })
  const acres = a.CAMA_DeedAcre || a.Acreage
  if (acres != null && acres !== 0) {
    if (!Number.isFinite(acres) || acres < 0 || Math.round(acres * 43560) < 1)
      throw Error('Invalid acreage')
    await emit('lot', {
      lot_size_acre: acres,
      lot_area_sqft: Math.round(acres * 43560),
      lot_length_feet: null,
      lot_width_feet: null,
      lot_type: null,
      driveway_material: null,
      driveway_condition: null,
      fencing_type: null,
      fence_height: null,
      fence_length: null,
      lot_condition_issues: null,
      landscaping_features: null,
      view: null,
    })
  }
  // RecordedDate describes the cadastral record. Neither reference supplies a dated sale.
  const deeds = new Set()
  for (const [instrument, book, page] of [
    [a.DeedInstrument, a.DeedBook, a.DeedPage],
    [a.CAMA_CONVEYANCE, a.CAMA_BOOK, a.CAMA_PAGE],
  ]) {
    const deed = {}
    for (const [key, value] of Object.entries({
      instrument_number: instrument,
      book,
      page,
    })) {
      if (value == null || value === '' || /^0+$/.test(value)) continue
      if (!/^[0-9A-Z-]+$/.test(clean(value)))
        throw Error('Invalid deed reference')
      deed[key] = clean(value)
    }
    const signature = JSON.stringify(deed)
    if (Object.keys(deed).length && !deeds.has(signature)) {
      deeds.add(signature)
      await emit('deed', deed, null, 'deed_' + deeds.size)
    }
  }
  const owner = clean(a.CAMA_OWNER_CUR)
  if (
    /^[A-Z0-9][A-Z0-9 .'-]+ (?:LLC|INC\.?|CORP\.?|LTD\.?)$/.test(owner) &&
    !bad.test(owner)
  ) {
    await emit('company', { name: owner, sunbiz_document_number: null }, null)
    await link('company_has_property', 'company', 'property')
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
