const url =
  'https://services2.arcgis.com/LvWGAAhHwbCJ2GMP/arcgis/rest/services/Lee_County_Parcels/FeatureServer/0/query'
function where(id) {
  if (typeof id !== 'string' || !/^(?:0[1-9]|[12]\d|3[0-6])\d{4}[A-Z0-9]{11}$/.test(id))
    throw invalidSourceRecord;
  return "STRAP='" + id + "'"
}
function query(id) {
  return {
    where: [where(id)],
    outFields: ['*'],
    returnGeometry: ['true'],
    outSR: ['4326'],
    f: ['json'],
  }
}
function record(data, id) {
  if (data.error || data.exceededTransferLimit || data.features?.length !== 1)
    throw invalidSourceRecord;
  const r = data.features[0].attributes
  if (
    r.STRAP !== id ||
    r.TRSPARCEL !== id.slice(2, 6) + id.slice(0, 2) + id.slice(6) ||
    r.BLOCK !== id.slice(8, 13) ||
    r.LOT !== id.slice(13) ||
    !Number.isSafeInteger(r.FOLIOID) ||
    r.FOLIOID <= 0 ||
    !r.Property_URL?.endsWith('?folioID=' + r.FOLIOID)
  )
    throw invalidSourceRecord;
  if (
    [r.SITEADDR, r.SITENUMBER, r.SITEUNIT, r.SITESTREET, r.SITECITY, r.SITEZIP, r.O_NAME].some(
      (v) => /^OBOR$/i.test(String(v).trim()),
    )
  )
    throw Error('Masked Lee parcel')
  return r
}
const clean = (v) =>
  String(v ?? '')
    .trim()
    .replace(/\s+/g, ' ')
const upper = (v) => clean(v).toUpperCase()
const masked =
  /\b(?:OBOR|CONFIDENTIAL|REDACTED|UNKNOWN|UNK|N\/?A|NONE|NULL|TBD|TBA|UNASSIGNED|NOT KNOWN|ADDRESS UNKNOWN|UNAVAILABLE|NOT AVAILABLE|NOT APPLICABLE|NO ADDRESS|MISSING|NO SITUS|NO NAME|NO SITE|UNDEVELOPED|NONAME|UNDETERMINED|ADDRESS PENDING|NOT LISTED|NO LOCATION|TO BE DETERMINED|NOT DISCLOSED|NO STREET|NO CITY|EXEMPT|PROTECTED|UNDISCLOSED|WITHHELD|MASKED|UNNAMED|VACANT|UNDETERMINED|INVALID|MULTIPLE|PENDING|TEST|UNLISTED|NOT PROVIDED|NOT ASSIGNED|PRIVATE|RESTRICTED|X{2,})\b/
function address(line, unit, city, postal, state = 'FL', site = true) {
  const street = upper(line)
  const m = street.match(
    /^([1-9]\d*[A-Z]?) (?:(N|S|E|W|NE|NW|SE|SW) )?([A-Z0-9 '-]+?) (ST|RD|DR|LN|AVE?|TRL|CT|PL|WAY|CIR|TER|BLVD|PKWY|LOOP|RUN|CV|PT|PASS|XING|TRCE|BND|WALK|HWY|PATH|GLN|LNDG|PARK|SQ|PLZ|ROW|ISLE|CSWY)(?: (N|S|E|W|NE|NW|SE|SW))?(?: (?:APT |UNIT |SUITE |STE |# ?)([A-Z0-9-]+))?$/,
  )
  const secondary = upper(unit).replace(/^(?:UNIT |APT |SUITE |STE |# ?)/, '')
  const zip = clean(postal).match(/^((?!00000)\d{5})(?:-?(\d{4}))?$/)
  if (
    !m ||
    !/[A-Z]/.test(m[3]) ||
    /^(?:X|ADDRESS|SITE|STREET)$/.test(m[3]) ||
    /\b(?:UNIT|APT|SUITE|STE|N|S|E|W|NE|NW|SE|SW|PO BOX)\b/.test(m[3]) ||
    /\b(?:ST|RD|DR|LN|AVE|CT|TER|BLVD|PKWY|PL) \d/.test(m[3]) ||
    masked.test(upper([street, unit, city].join(' '))) ||
    !/^([A-Z][A-Z '-]+)$/.test(upper(city)) ||
    !zip ||
    (site && !/^(?:339|341)\d{2}$/.test(zip[1])) ||
    (m[6] && secondary && m[6] !== secondary) ||
    (clean(unit) && !/^[A-Z0-9][A-Z0-9-]*$/.test(secondary)) ||
    /^(?:0+|X+|NONE|NULL|TBD|NA)$/.test(m[6] || secondary)
  )
    throw invalidSourceRecord;
  const suffix = m[4] === 'AV' ? 'AVE' : m[4]
  return {
    street_number: m[1],
    street_pre_directional_text: m[2] || null,
    street_name: m[3],
    street_suffix_type: suffix[0] + suffix.slice(1).toLowerCase(),
    street_post_directional_text: m[5] || null,
    unit_identifier: m[6] || secondary || null,
    route_number: null,
    city_name: upper(city),
    postal_code: zip[1],
    plus_four_postal_code: zip[2] || null,
    state_code: state,
    country_code: 'US',
    county_name: site ? 'Lee' : undefined,
  }
}
function verify(input, name, expected, id) {
  const meta = input.captures
  const capture = meta.captures[0],
    request = capture?.request,
    q = request?.multiValueQueryString
  const encode = (v) => encodeURIComponent(v).replaceAll("'", '%27').replaceAll('%20', '+')
  const href =
    url +
    '?' +
    Object.entries(expected)
      .map(([k, v]) => k + '=' + encode(v[0]))
      .join('&')
  if (
    meta.captures.length !== 1 ||
    capture.name !== name ||
    request?.method !== 'GET' ||
    request.url !== url ||
    (meta.request_identifier != null && meta.request_identifier !== id) ||
    meta.sourceUrl !== href ||
    Object.keys(q || {}).length !== Object.keys(expected).length ||
    Object.entries(expected).some(
      ([k, v]) => !Array.isArray(q[k]) || q[k].length !== 1 || q[k][0] !== v[0],
    )
  )
    throw invalidSourceRecord;
  return request
}
async function mapPreparedRecord({ input, readCapture, writeJson, writeRelationship }) {
  const capture = 'parcel',
    data = JSON.parse(await readCapture(capture))
  const id = data.features?.[0]?.attributes?.STRAP
  const request = verify(input, capture, query(id), id),
    r = record(data, id)
  const street = upper(r.SITENUMBER) + ' ' + upper(r.SITESTREET),
    unit = upper(r.SITEUNIT)
  const site = address(street, unit, r.SITECITY, r.SITEZIP)
  const legal = clean(r.LEGAL) || null
  const condo =
    r.DORCODE === '04' || !!clean(r.CONDOTYPE) || /\bCONDO(?:MINIUM)?\b/i.test(legal || '')
  if (
    upper(r.SITEADDR) !== street + (unit ? ' ' + unit : '') ||
    site.street_number !== upper(r.SITENUMBER) ||
    (condo && !unit)
  )
    throw invalidSourceRecord;
  // A subdivision phase (e.g. a plat UNIT before BLK) is not a mailing unit.
  if (condo) {
    const evidence = [
      ...upper(legal).matchAll(/\b(?:UNIT|APT|APARTMENT) #?([A-Z0-9-]+)\b(?! (?:BLK|BLOCK|PB)\b)/g),
    ]
    if (evidence.some((m) => m[1] !== site.unit_identifier)) throw invalidSourceRecord;
  }

  const link = (type, from, to) =>
    writeRelationship({ type, from, to, name: 'rel_' + from + '_' + to })
  async function emit(type, value, name = type) {
    await writeJson(name, value)
    await link(type + '_has_source_http_request', name, 'source_http_request')
  }
  await writeJson('source_http_request', request)
  await link(
    'source_http_request_has_source_document',
    'source_http_request',
    input.capture_documents[capture],
  )
  await emit('normalized_address', site)
  const original_url = input.captures.sourceUrl.replaceAll('*', '%2A')
  const use = /^\d{2}$/.test(clean(r.DORCODE)) ? Number(r.DORCODE) : undefined
  const built =
    Number.isInteger(r.MINBUILTY) &&
    r.MINBUILTY >= 1700 &&
    r.MINBUILTY <= 2100 &&
    r.MINBUILTY === r.MAXBUILTY
      ? r.MINBUILTY
      : undefined
  const details = {
    zoning: clean(r.ZONING) || undefined,
    total_area: r.TOTALAREA >= 10 ? String(r.TOTALAREA) : undefined,
  }
  const subdivision =
    legal?.match(/^(.+? CONDO(?:MINIUM)?)\b/)?.[1] || legal?.match(/^(.+?) (?:BLK|PB) \d/)?.[1]
  if (
    !Number.isFinite(r.LONGITUDE) ||
    !Number.isFinite(r.LATITUDE) ||
    r.LONGITUDE < -83 ||
    r.LONGITUDE > -81 ||
    r.LATITUDE < 26 ||
    r.LATITUDE > 27
  )
    throw invalidSourceRecord;
  // Use actual plat designations. STRAP block/lot segments may encode condo units.
  const location = {
    latitude: r.LATITUDE,
    longitude: r.LONGITUDE,
    section: id.slice(0, 2),
    township: id.slice(2, 4),
    range: id.slice(4, 6),
    block: legal?.match(/\b(?:BLK|BLOCK) ([A-Z0-9]+)\b/)?.[1] || null,
    lot: legal?.match(/\bLOTS? ([A-Z0-9]+(?: (?:\+|THRU|TO|AND) [A-Z0-9]+)*)$/)?.[1] || null,
  }
  const residential = [
    'VacantLand',
    'SingleFamily',
    'MobileHome',
    'MultipleFamily',
    'Condominium',
    'Cooperative',
    'Retirement',
    'MiscellaneousResidential',
    'MultipleFamily',
    'ResidentialCommonElementsAreas',
  ]
  const kind = residential[use] || 'LandParcel'
  const usage = residential[use]
    ? 'Residential'
    : use >= 10 && use < 40
      ? 'Commercial'
      : use >= 40 && use < 50
        ? 'Industrial'
        : use >= 50 && use < 70
          ? 'Agricultural'
          : undefined
  await emit('property', {
    parcel_identifier: id,
    property_type: kind,
    property_legal_description_text: legal,
    property_usage_type: usage,
    ownership_estate_type:
      kind === 'Condominium' ? 'Condominium' : kind === 'Cooperative' ? 'Cooperative' : undefined,
    structure_form: kind === 'MobileHome' ? 'MobileHome' : undefined,
    subdivision,
    property_structure_built_year: built,
    build_status: built ? 'Improved' : kind === 'VacantLand' ? 'VacantLand' : undefined,
    ...details,
  })
  await link('property_has_address', 'property', 'normalized_address')
  await emit('location', location)
  await link('property_has_location', 'property', 'location')

  const transfers = [],
    seen = new Set()
  for (let i = 1; i <= 4; i++) {
    const get = (k) => r['S_' + i + k]
    const ms = get('DATE'),
      amount = get('AMOUNT'),
      ref = clean(get('OR_NUM')),
      codes = [clean(get('TC')), clean(get('TOC'))].filter(Boolean)
    if (ms == null && amount == null && !ref && !codes.length && !clean(get('VI'))) continue
    if (
      !Number.isSafeInteger(ms) ||
      ms < Date.UTC(1850, 0, 1) ||
      ms >= Date.UTC(2100, 0, 1) ||
      ms === 0 ||
      (amount != null && (!Number.isFinite(amount) || amount < 0))
    )
      throw invalidSourceRecord;
    const date = new Date(ms).toISOString().slice(0, 10)
    if (
      ['1899-12-30', '1900-01-01'].includes(date) ||
      (transfers.length && transfers.at(-1).date < date)
    )
      throw invalidSourceRecord;
    const bp = ref.match(/^-B(\d+)-P(\d+)-$/)
    if (ref && (typeof get('OR_NUM') !== 'string' || (!bp && !/^\d+$/.test(ref)) || seen.has(ref)))
      throw Error('Invalid or duplicate recording reference')
    if (ref) seen.add(ref)
    // Lee's code list changed on Jan 1, 2009. Either code can flag a bulk sale.
    const old = date < '2009-01-01'
    if (codes.some((code) => !/^\d{2}$/.test(code))) throw Error('Unexpected transaction code')
    const bulk = codes.some((c) => (old ? ['02', '04', '05'].includes(c) : c === '05'))
    const sale = {
      ownership_transfer_date: date,
      purchase_price_amount: !bulk && amount > 0 ? amount : undefined,
    }
    transfers.push({
      i,
      date,
      ref,
      sale,
      deed: bp ? { book: bp[1], page: bp[2] } : ref ? { instrument_number: ref } : null,
    })
  }
  await emit('file', {
    name:
      'Lee County parcel ' +
      id +
      ' folio ' +
      r.FOLIOID +
      ' ' +
      transfers.map((t) => t.date + ' ' + t.ref).join(', '),
    original_url,
  })
  await link('property_has_file', 'property', 'file')
  for (const t of transfers) {
    const name = 'sales_history_' + t.i
    await emit('sales_history', t.sale, name)
    await link('property_has_sales_history', 'property', name)
    if (t.deed) {
      const deed = 'deed_' + t.i
      await emit('deed', t.deed, deed)
      await link('sales_history_has_deed', name, deed)
      await link('deed_has_file', deed, 'file')
    }
  }
  await emit('parcel', { parcel_identifier: id })
  await link('property_has_parcel', 'property', 'parcel')
  const rings = data.features[0].geometry?.rings
  if (
    data.geometryType !== 'esriGeometryPolygon' ||
    data.spatialReference?.wkid !== 4326 ||
    !rings?.length
  )
    throw invalidSourceRecord;
  // A single polygon cannot represent holes or disconnected lots. The capture preserves all rings.
  if (rings.length === 1) {
    const ring = rings[0]
    if (
      ring.length < 4 ||
      String(ring[0]) !== String(ring.at(-1)) ||
      new Set(ring.map(String)).size < 3 ||
      ring.some(
        ([x, y]) =>
          !Number.isFinite(x) || !Number.isFinite(y) || x < -83 || x > -81 || y < 26 || y > 27,
      )
    )
      throw invalidSourceRecord;
    await emit('geometry', {
      polygon: ring.map(([longitude, latitude]) => ({ longitude, latitude })),
    })
    await link('parcel_has_geometry', 'parcel', 'geometry')
  }
  if (
    r.STATEDAREA_SQFT > 0 ||
    r.GISACRES > 0 ||
    r.FRONTAGE > 0 ||
    r.DEPTH > 0 ||
    clean(r.LANDISON)
  ) {
    const lot = {
      lot_type: null,
      lot_length_feet: null,
      lot_width_feet: null,
      lot_area_sqft: null,
      landscaping_features: null,
      view: null,
      fencing_type: null,
      fence_height: null,
      fence_length: null,
      driveway_material: null,
      driveway_condition: null,
      lot_condition_issues: null,
    }
    if (r.STATEDAREA_SQFT > 0) {
      lot.lot_area_sqft = r.STATEDAREA_SQFT
      lot.lot_type =
        r.STATEDAREA_SQFT > 10890 ? 'GreaterThanOneQuarterAcre' : 'LessThanOrEqualToOneQuarterAcre'
    }
    if (r.GISACRES > 0) lot.lot_size_acre = r.GISACRES
    if (Number.isInteger(r.FRONTAGE) && r.FRONTAGE > 0) lot.lot_length_feet = r.FRONTAGE
    if (Number.isInteger(r.DEPTH) && r.DEPTH > 0) lot.lot_width_feet = r.DEPTH
    if (/^(BAY|CANAL|GULF|LAKE|RIVER)$/.test(clean(r.LANDISON))) lot.view = 'Waterfront'
    await emit('lot', lot)
    await link('property_has_lot', 'property', 'lot')
  }
  if (Number.isInteger(r.BLDGCOUNT) && r.BLDGCOUNT > 0) {
    const structure = {
      architectural_style_type: null,
      attachment_type: null,
      exterior_wall_material_primary: null,
      exterior_wall_material_secondary: null,
      exterior_wall_condition: null,
      exterior_wall_insulation_type: null,
      flooring_material_primary: null,
      flooring_material_secondary: null,
      subfloor_material: null,
      flooring_condition: null,
      interior_wall_structure_material: null,
      interior_wall_surface_material_primary: null,
      interior_wall_surface_material_secondary: null,
      interior_wall_finish_primary: null,
      interior_wall_finish_secondary: null,
      interior_wall_condition: null,
      roof_covering_material: null,
      roof_underlayment_type: null,
      roof_structure_material: null,
      roof_design_type: null,
      roof_condition: null,
      roof_age_years: null,
      gutters_material: null,
      gutters_condition: null,
      roof_material_type: null,
      foundation_type: null,
      foundation_material: null,
      foundation_waterproofing: null,
      foundation_condition: null,
      ceiling_structure_material: null,
      ceiling_surface_material: null,
      ceiling_insulation_type: null,
      ceiling_height_average: null,
      ceiling_condition: null,
      exterior_door_material: null,
      interior_door_material: null,
      window_frame_material: null,
      window_glazing_type: null,
      window_operation_type: null,
      window_screen_material: null,
      primary_framing_material: null,
      secondary_framing_material: null,
      structural_damage_indicators: null,
    }
    structure.number_of_buildings = r.BLDGCOUNT
    if (r.BLDGCOUNT === 1 && r.MAXSTORIES > 0) structure.number_of_stories = r.MAXSTORIES
    await emit('structure', structure)
    await link('property_has_structure', 'property', 'structure')
  }
  // Do not turn bedroom, bath, garage, carport or pool flags into finished layouts.
  // Owner columns are surname-first. Accept only complete, independently named parties.
  const names = [r.O_NAME, r.O_OTHERS].map(upper).filter(Boolean)
  const title = (s) => s?.toLowerCase().replace(/(^|[-'])[a-z]/g, (v) => v.toUpperCase()) || null
  const parties = []
  for (const raw of names) {
    if (
      masked.test(raw) ||
      raw.length >= 30 ||
      /\b(?:TRUST|TR|TRUSTEE|ET AL|ESTATE|HEIRS|TTEE|FBO|UAD|REVOCABLE|REV|FAMILY)\b/.test(raw)
    )
      continue
    if (
      /\b(?:INC|LLC|LP|LTD|CORP|CORPORATION|ASSOCIATION)\.?$/.test(raw) &&
      !/[+/]|(?:INC|LLC|LP|LTD|CORP)\.? &/.test(raw)
    ) {
      parties.push(['company', { name: raw, sunbiz_document_number: null }])
      continue
    }
    const name = raw
      .replace(/ L\/E$/, '')
      .split(/ (?:&|\+) /)[0]
      .replace(/ \+$/, '')
    if (
      !/^[A-Z][A-Z'-]+ [A-Z][A-Z'-]+(?: [A-Z]+)?$/.test(name) ||
      /\b(?:AND|OR|INC|LLC|LTD|CORP|CO|LP|LLP|JR|SR|II|III|IV|BANK|CHURCH|COUNTY|STATE|CITY|AUTHORITY|DEPARTMENT|SCHOOL|BOARD|GOVERNMENT|COMPANY|PARTNERS|SERVICES|HOLDINGS|REALTY|INVESTMENTS?|ENTERPRISES|PROPERTIES|LAND|CAPITAL|HOMES|GROUP|ASSN|FOUNDATION|BUILDERS|MANAGEMENT|ASSOCIATES|DEVELOPMENT|CONSTRUCTION)\b/.test(
        name,
      )
    )
      continue
    const [last_name, first_name, middle_name] = name.split(' ').map(title)
    parties.push([
      'person',
      {
        last_name,
        first_name,
        middle_name: middle_name || null,
        birth_date: null,
        prefix_name: null,
        suffix_name: null,
        us_citizenship_status: null,
        veteran_status: null,
      },
    ])
  }
  let mail
  if (
    parties.length &&
    !clean(r.O_COUNTRY) &&
    /^(?:A[KLRZ]|C[AOT]|D[CE]|FL|GA|HI|I[ADLN]|K[SY]|LA|M[ADEINOST]|N[CDEHJMVY]|O[HKR]|PA|RI|S[CD]|T[NX]|UT|V[AT]|W[AIVY])$/.test(
      upper(r.O_STATE),
    ) &&
    (!clean(r.O_ADDR2) || /^(?:APT |STE |SUITE |UNIT |#)/.test(upper(r.O_ADDR2)))
  ) {
    try {
      mail = address(r.O_ADDR1, r.O_ADDR2, r.O_CITY, r.O_ZIP, upper(r.O_STATE), false)
    } catch {
      /* Unparseable owner mail is never a situs. */
    }
  }
  if (mail) await emit('normalized_address', mail, 'normalized_address_mail')
  for (const [i, [kind, party]] of parties.entries()) {
    const name = kind + '_' + (i + 1)
    await emit(kind, party, name)
    await link(kind + '_has_property', name, 'property')
    if (mail) await link(kind + '_has_mailing_address', name, 'normalized_address_mail')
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
