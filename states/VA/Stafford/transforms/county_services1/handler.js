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
    throw invalidSourceRecord;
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
    throw invalidSourceRecord;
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
    throw invalidSourceRecord;
  return { a, site, rings, key }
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
  const id = /'([^']+)'$/.exec(q?.where?.[0])?.[1]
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
  const { a, site, rings, key } = parcel(
    JSON.parse(await readCapture(c.name)),
    id,
  )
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
    parcel_identifier: key,
    property_type: clean(a.DUTYPE) === 'SF' ? 'SingleFamily' : 'LandParcel',
    property_legal_description_text: null,
  }
  // APA 1120 is attached townhomes and 7110 is residential construction.
  // Neither code establishes a unit count or a completed dwelling.
  if (clean(a.DUTYPE) === 'SF' || (!clean(a.DUTYPE) && [1120, 7110].includes(a.APA)))
    property.property_usage_type = 'Residential'
  if (a.EXDU != null && a.EXDU !== 0) {
    if (!Number.isSafeInteger(a.EXDU) || a.EXDU < 1)
      throw Error('Invalid dwelling count')
    property.number_of_units = a.EXDU
  }
  await emit('property', property, null)
  await emit('parcel', { parcel_identifier: key })
  await emit('normalized_address', site, 'address')
  const original_url =
    url +
    '?' +
    Object.entries(q)
      .map(
        ([k, [v]]) =>
          k +
          '=' +
          encodeURIComponent(v)
            .replaceAll('(', '%28')
            .replaceAll(')', '%29')
            .replace(/'/g, '%27')
            .replace(/\*/g, '%2A'),
      )
      .join('&')
  await emit('file', {
    name: 'Stafford County GIS Parcels ' + key + '.json',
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
  // CAPTLOT includes the sublot. SECTNUM is not a PLSS section.
  const parts = clean(a.LOTNUM) + clean(a.SLOTNUM)
  const lot = clean(a.CAPTLOT) || parts
  const block = clean(a.BLOCKNUM)
  if (parts && lot !== parts) throw invalidSourceRecord;
  if ([lot, block].some((value) => bad.test(value)))
    throw invalidSourceRecord;
  if (lot || block)
    await emit('location', {
      lot: lot || null,
      block: block || null,
      section: null,
      range: null,
      township: null,
    })
  // Shape__Area is stored in the native layer's square US survey feet (EPSG:2924).
  const area = a.Shape__Area
  if (area != null) {
    if (!Number.isFinite(area) || area < 1) throw invalidSourceRecord;
    await emit('lot', {
      lot_area_sqft: Math.round(area),
      lot_size_acre: area / 43560,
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
