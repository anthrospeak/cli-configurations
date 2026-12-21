// Mead & Hunt public view of City of Rehoboth Beach tax parcels, ArcGIS item 6aecf52bf516470fb42138e6f9c2b5d9.
// County account references, city record identifiers and street components must all agree.
const url =
  'https://services2.arcgis.com/2gKap7KMz7fy1U4a/arcgis/rest/services/TaxParcelsImperviousSurfacesPublicView/FeatureServer/0/query'
const parcel = /^334-\d{2}\.\d{2}-[1-9]\d{0,4}\.\d{2}$/
function query(id) {
  if (typeof id !== 'string' || !parcel.test(id)) throw invalidSourceRecord;
  return {
    where: ["COUNTY_ACC='" + id + "'"],
    outFields: ['*'],
    returnGeometry: ['true'],
    outSR: ['4326'],
    f: ['json'],
  }
}
function record(data) {
  const f = data.features?.[0],
    a = f?.attributes
  if (
    data.error ||
    data.exceededTransferLimit ||
    data.features?.length !== 1 ||
    typeof a?.COUNTY_ACC !== 'string' ||
    !parcel.test(a.COUNTY_ACC) ||
    a.PIN !== a.COUNTY_ACC.replaceAll('-', '') ||
    a.sussex_parcel_number !== a.COUNTY_ACC ||
    a.sussex_parent_parcel !== a.COUNTY_ACC ||
    !Number.isSafeInteger(a.corb_parcelid) ||
    a.corb_parcelid <= 0 ||
    String(a.corb_parcelid) !== a.parcelid ||
    a.parcel_id_txt !== a.parcelid ||
    a.Status !== 'A' ||
    a.status_1 !== 'A' ||
    a.Units !== 1 ||
    a.Modified !== 0 ||
    !['Y', 'N'].includes(a.vacant_lot) ||
    !(a.Parcel_Acres > 0) ||
    !Number.isFinite(a.Parcel_Acres)
  )
    throw invalidSourceRecord;
  const rings = f.geometry?.rings
  if (
    data.spatialReference?.wkid !== 4326 ||
    rings?.length !== 1 ||
    rings[0].length < 4 ||
    JSON.stringify(rings[0][0]) !== JSON.stringify(rings[0].at(-1)) ||
    rings[0].some(
      ([x, y]) =>
        !Number.isFinite(x) ||
        !Number.isFinite(y) ||
        x < -75.12 ||
        x > -75.05 ||
        y < 38.69 ||
        y > 38.75,
    )
  )
    throw invalidSourceRecord;
  return { a, ring: rings[0] }
}
const clean = (s) =>
  String(s ?? '')
    .trim()
    .replace(/\s+/g, ' ')
    .toUpperCase()
const unknown =
  /\b(?:UNK|UNKNOWN|INVALID|UNSPECIFIED|UNLISTED|NOT PROVIDED|TO BE DETERMINED|NOT KNOWN|UNAVAILABLE|UNASSIGNED|UNNAMED|UNDETERMINED|UNADDRESSED|UNDEFINED|NOT (?:AVAILABLE|APPLICABLE|ASSIGNED)|NO (?:STREET|ADDRESS|NAME)|WITHHELD|REDACTED|VARIOUS|MULTIPLE|PENDING|TBD|TBA|NOT FOUND|MISSING|RESTRICTED|ADDRESS UNKNOWN|NONE|NULL|VACANT|TEST|N\/?A|P\.?\s*O\.? BOX)\b/
const suffixes =
  'Rd St Cir Dr Ln Ct Ave Pike Way Blvd Pl Pkwy Ter Sq Aly Hwy Trl Path Run Xing Walk Loop Mews Rdg Bnd Plz Pt Row Grn Vw Cv Ctr Gln Park Ext Tpke Hts Lndg'.split(
    ' ',
  )
const direction = /^(?:N|S|E|W|NE|NW|SE|SW)$/
function address(line, city = null, postal = null, state = 'DE') {
  // Some records print the unit between house number and street.
  const text = clean(line).replace(
    /^(\d+[A-Z]?) (APT|UNIT|STE|SUITE) ([A-Z0-9-]+) (.+)$/,
    '$1 $4 $2 $3',
  )
  const m = /^(.+?)(?:,? (?:APT |UNIT |SUITE |STE |# *)([A-Z0-9]+(?:-[A-Z0-9]+)*))?$/.exec(text)
  if (!m || unknown.test(text) || /^0+$/.test(m[2]))
    throw Error('Missing or placeholder street or unit')
  const words = m[1].split(' '),
    number = words.shift()
  const post = words.length > 2 && direction.test(words.at(-1)) ? words.pop() : null
  const raw = words.pop()
  const suffix =
    suffixes.find((s) => s.toUpperCase() === raw) ??
    {
      DRIVE: 'Dr',
      ROAD: 'Rd',
      STREET: 'St',
      AVENUE: 'Ave',
      CIRCLE: 'Cir',
      COURT: 'Ct',
      LANE: 'Ln',
      HIGHWAY: 'Hwy',
      BOULEVARD: 'Blvd',
    }[raw]
  const pre = words.length > 1 && direction.test(words[0]) ? words.shift() : null
  const zip = /^([0-9][0-9][0-9]\d\d)(?:-(\d{4})?)?$/.exec(postal)
  if (
    !/^\d+[A-Z]?$/.test(number) ||
    !/[1-9]/.test(number) ||
    !suffix ||
    !words.length ||
    words.some(
      (w) =>
        /\b(?:N|S|E|W|NE|NW|SE|SW)\b/.test(w) ||
        !/^[-A-Z0-9']+$/.test(w) ||
        /^(?:APT|STE|SUITE|BLDG|UNIT|LOT)$/.test(w),
    ) ||
    !/[A-Z]/.test(words.join('')) ||
    words.some((w) => /^0+$/.test(w)) ||
    (city !== null && (!/^[A-Z][A-Z '-]+$/.test(city) || unknown.test(city))) ||
    (postal !== null && (!zip || /^(00000|99999)$/.test(zip[1])))
  )
    throw invalidSourceRecord;
  return {
    country_code: 'US',
    state_code: state,
    county_name: 'Sussex',
    city_name: city,
    postal_code: zip?.[1] ?? null,
    plus_four_postal_code: zip?.[2] ?? null,
    street_number: number,
    street_pre_directional_text: pre,
    street_name: words.join(' '),
    street_suffix_type: suffix,
    street_post_directional_text: post,
    unit_identifier: m[2] ?? null,
    route_number: null,
  }
}

function situs(a) {
  if (
    [a.street_number, a.street_name, a.street_type, a.address_full].some(
      (s) => typeof s !== 'string' || !clean(s),
    ) ||
    typeof a.street_number_suffix !== 'string' ||
    typeof a.unit_number !== 'string'
  )
    throw Error('Missing address fields')
  const site = address(a.address_full)
  if (
    site.street_number !== clean(a.street_number) + clean(a.street_number_suffix) ||
    [site.street_pre_directional_text, site.street_name].filter(Boolean).join(' ') !==
      clean(a.street_name) ||
    site.street_suffix_type.toUpperCase() !== clean(a.street_type) ||
    site.street_post_directional_text ||
    (site.unit_identifier ?? '') !== clean(a.unit_number)
  )
    throw invalidSourceRecord;
  return site
}
async function mapPreparedRecord({ input, readCapture, writeJson, writeRelationship }) {
  const captures = input.captures.captures,
    req = captures[0]?.request
  if (
    captures.length !== 1 ||
    captures[0].name !== 'record' ||
    req?.url !== url ||
    req.method !== 'GET' ||
    req.body != null
  )
    throw invalidSourceRecord;
  const { a, ring } = record(JSON.parse(await readCapture('record')))
  const q = query(a.COUNTY_ACC),
    actual = req.multiValueQueryString
  if (
    !actual ||
    Object.keys(actual).length !== Object.keys(q).length ||
    Object.keys(q).some((k) => JSON.stringify(q[k]) !== JSON.stringify(actual[k]))
  )
    throw Error('Conflicting capture query')
  const site = situs(a)
  const link = (type, from, to) => writeRelationship({ type, from, to, name: 'rel_' + from + '_' + to })
  const source = 'source_http_request_record'
  await writeJson(source, req)
  await link('source_http_request_has_source_document', source, input.capture_documents.record)
  async function entity(type, obj, key = type) {
    await writeJson(key, obj)
    await link(type + '_has_source_http_request', key, source)
  }
  const property = {
    parcel_identifier: a.COUNTY_ACC,
    property_type: 'LandParcel',
    property_legal_description_text: null,
  }
  if (clean(a.Zoning) && !unknown.test(clean(a.Zoning)))
    property.zoning = [a.Zoning, a.Zoning2].filter(Boolean).join(' / ')
  if (clean(a.subdivision) && !unknown.test(clean(a.subdivision)))
    property.subdivision = clean(a.subdivision)
  if (a.vacant_lot === 'Y') {
    if (a.building_value > 0) throw Error('Vacancy conflicts with building value')
    property.build_status = 'VacantLand'
  } else if (a.building_value > 0) property.build_status = 'Improved'
  await entity('property', property)
  await entity('normalized_address', site)
  await link('property_has_address', 'property', 'normalized_address')
  // County requires a location. The view gives a boundary, not a building point.
  await entity('location', {
    township: null,
    range: null,
    section: clean(a.section_) && !unknown.test(clean(a.section_)) ? clean(a.section_) : null,
    block: null,
  })
  await link('property_has_location', 'property', 'location')
  await entity('parcel', { parcel_identifier: a.COUNTY_ACC })
  await link('property_has_parcel', 'property', 'parcel')
  await entity('geometry', { polygon: ring.map(([longitude, latitude]) => ({ longitude, latitude })) })
  await link('parcel_has_geometry', 'parcel', 'geometry')
  await entity('lot', {
    lot_size_acre: a.Parcel_Acres,
    lot_type: a.Parcel_Acres > 0.25 ? 'GreaterThanOneQuarterAcre' : 'LessThanOrEqualToOneQuarterAcre',
    lot_area_sqft: null,
    lot_length_feet: null,
    lot_width_feet: null,
    landscaping_features: null,
    view: null,
    fencing_type: null,
    fence_height: null,
    fence_length: null,
    driveway_material: null,
    driveway_condition: null,
    lot_condition_issues: null,
  })
  await link('property_has_lot', 'property', 'lot')
  // No insurance determination or assessment year is published in this view.
  // Keep the flood zone and undated values in the capture.
  const seen = new Set()
  for (const [index, raw] of [a.owner_name1, a.owner_name2].entries()) {
    const owner = clean(raw)
    if (!owner || unknown.test(owner) || seen.has(owner)) continue
    seen.add(owner)
    let kind, key
    if (/^[A-Z0-9 .'’-]+,? (?:INC|LLC|LP|LLP|CORP|LTD)\.?$/.test(owner)) {
      kind = 'company'
      key = kind + '_' + index
      await entity(kind, { name: raw.trim(), sunbiz_document_number: null }, key)
    } else {
      // Comma separates the surname. Do not expand a shared surname, trust or trustee.
      const first = owner.split(' & ')[0].replace(/ ET AL\.?$/, '')
      if (
        /\b(?:TR|TTEE|TRUST|TRUSTEE|ESTATE|FAMILY|PARTNERSHIP|ASSOCIATES|COUNTY|INC|LLC|CORP|BANK|HOLDINGS|PROPERTIES|COMPANY|OF|LAND|DEVELOPMENT|REALTY|INVESTMENTS|JR|SR|II|III|IV)\b/.test(
          first,
        )
      )
        continue
      const person = /^([A-Z]{2,}), ([A-Z]{2,})(?: ([A-Z]+)\.?)?$/.exec(first)
      if (!person) continue
      const title = (s) => (s ? s[0] + s.slice(1).toLowerCase() : null)
      kind = 'person'
      key = kind + '_' + index
      await entity(
        kind,
        {
          last_name: title(person[1]),
          first_name: title(person[2]),
          middle_name: title(person[3]),
          prefix_name: null,
          suffix_name: null,
          birth_date: null,
          us_citizenship_status: null,
          veteran_status: null,
        },
        key,
      )
    }
    await link(kind + '_has_property', key, 'property')
    // Only one delivery block, associated with the primary addressee.
    if (
      index === 0 &&
      clean(a.owner_addr1) &&
      !clean(a.owner_addr2) &&
      clean(a.owner_city) &&
      clean(a.owner_zip) &&
      /^[A-Z]{2}$/.test(clean(a.owner_state))
    ) {
      let mail
      try {
        mail = address(a.owner_addr1, clean(a.owner_city), clean(a.owner_zip), clean(a.owner_state))
      } catch {
        continue
      }
      delete mail.county_name
      await entity('normalized_address', mail, 'normalized_address_mail')
      await link(kind + '_has_mailing_address', key, 'normalized_address_mail')
    }
  }
  const original_url =
    url +
    '?' +
    Object.entries(q)
      .map(([k, v]) => k + '=' + encodeURIComponent(v[0]).replaceAll('*', '%2A').replaceAll("'", '%27'))
      .join('&')
  await entity('file', { name: 'City of Rehoboth Beach parcels via Mead & Hunt', original_url })
  await link('property_has_file', 'property', 'file')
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
