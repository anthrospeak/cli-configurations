const layer = 'https://gis.putnam-fl.com/arcserver/rest/services/Parcels_PA/FeatureServer/0/query'
const clean = (v) =>
  String(v ?? '')
    .trim()
    .replace(/\s+/g, ' ')
const upper = (v) => clean(v).toUpperCase()
function where(id) {
  if (
    typeof id !== 'string' ||
    !/^(?!00-00-00-0000-0000-0000$)\d{2}-\d{2}-\d{2}-[0-9A-Z]{4}-[0-9A-Z]{4}-[0-9A-Z]{4}$/.test(id)
  )
    throw invalidSourceRecord;
  return "PARCELID='" + id + "'"
}
function address(line, extra, city, postal, state = 'FL') {
  const road = upper(line).match(
    /^([1-9]\d*) (?:(N|S|E|W|NE|NW|SE|SW) )?(COUNTY|STATE|US) (RD|HWY) (\d+[A-Z]?)$/,
  )
  const m =
    road ||
    upper(line)
      .replace(/\./g, '')
      .match(
        /^([1-9]\d*[A-Z]?) (?:(N|S|E|W|NE|NW|SE|SW) )?([A-Z0-9 '-]+?) (ST|RD|DR|LN|AVE?|TRL|CT|PL|WAY|CIR|TER|BLVD|PKWY|LOOP|RUN|CV|PT|PASS|XING|TRCE|BND|WALK|HWY|PATH|GLN|LNDG|PK|SQ|PLZ|ROW)(?: (N|S|E|W|NE|NW|SE|SW))?(?: (?:APT |UNIT |STE |SUITE |# ?)([A-Z0-9-]+))?$/,
      )
  const unit = upper(extra).match(/^(?:APT |UNIT |STE |SUITE |# ?)([A-Z0-9-]+)$/)?.[1]
  const placeholder =
    /\b(?:N\/?A|UNK(?:NOWN)?|TBD|UNAVAILABLE|UNASSIGNED|UNNAMED|NONE|NULL|REDACTED|PRIVATE|CONFIDENTIAL|EXEMPT|WITHHELD|VACANT|NO ADDRESS|NOT ASSIGNED|NO SITUS|X{2,})\b/
  if (
    !m ||
    /^(?:0+|NONE|NA|TBD|UNKNOWN|X+|TEST)$/.test(m[6] || unit || '') ||
    /\b(?:PO BOX|MULTIPLE|UNDETERMINED|UNASSIGNED|NOT AVAILABLE|ADDRESS PENDING|NO NAME|NO STREET|NOT KNOWN|NO SITUS|MASKED|INVALID|NO LOCATION|NOT PROVIDED|PENDING|TO BE DETERMINED|UNDEVELOPED|RESTRICTED|NOT DISCLOSED|NOT LISTED|NO RECORD|UNDISCLOSED|UNLISTED)\b/.test(
      upper([line, extra, city].join(' ')),
    ) ||
    /^(?:ADDRESS|UNKNOWN STREET|X+|NO SITE|NA|TBA|MISSING|TO BE ASSIGNED|NO CITY|TEST|NOT APPLICABLE|NONAME)$/.test(
      m[3],
    ) ||
    /^(?:NA|TBA|X+|NO CITY|NO NAME|TEST|NOT APPLICABLE|MISSING)$/.test(upper(city)) ||
    / (?:ST|RD|DR|AVE|CT|LN|WAY|BLVD|PL) [0-9]+ /.test(m[3] + ' ') ||
    !/[A-Z]/.test(m[3]) ||
    /\b(?:N|E|W|S|NW|NE|SW|SE)\b/.test(m[3]) ||
    /\b(?:UNIT|APT|STE|SUITE)\b/.test(m[3]) ||
    !/^([A-Z][A-Z '-]+)$/.test(upper(city)) ||
    /^(?:NOT AVAILABLE|NOT PROVIDED|MASKED|INVALID|UNDETERMINED)$/.test(upper(city)) ||
    placeholder.test(upper([line, extra, city].join(' '))) ||
    (postal != null &&
      !(state === 'FL' ? /^3[2-4]\d{3}$/ : /^(?!00000)\d{5}$/).test(clean(postal))) ||
    (clean(extra) && !unit) ||
    (m[6] && unit && m[6] !== unit)
  )
    throw invalidSourceRecord;
  const suffix = m[4] === 'AV' ? 'AVE' : m[4]
  return {
    street_number: m[1],
    street_pre_directional_text: m[2] || null,
    street_name: m[3],
    street_suffix_type: suffix[0] + suffix.slice(1).toLowerCase(),
    street_post_directional_text: road ? null : m[5] || null,
    unit_identifier: m[6] || unit || null,
    route_number: road ? road[5] : null,
    city_name: upper(city),
    postal_code: clean(postal) || null,
    plus_four_postal_code: null,
    state_code: state,
    country_code: 'US',
  }
}
function record(data, id) {
  if (
    data.error ||
    data.exceededTransferLimit ||
    !Array.isArray(data.features) ||
    data.features.length !== 1
  )
    throw invalidSourceRecord;
  const r = data.features[0].attributes
  if (
    r.PARCELID !== id ||
    (clean(r.LOWPARCELID) && r.LOWPARCELID !== id) ||
    (clean(r.PA_URL) &&
      clean(r.PA_URL) !== 'https://apps.putnam-fl.com/pa/property/?type=api&parcel=' + id)
  )
    throw invalidSourceRecord;
  const parts = upper(r.SITEADDRESS).match(
    /^(.+?) (CRESCENT CITY|EAST PALATKA|FLORAHOME|GEORGETOWN|HAWTHORNE|INTERLACHEN|MELROSE|PALATKA|POMONA PARK|SAN MATEO|SATSUMA|WELAKA)(?: (32[016]\d\d))?$/,
  )
  if (!parts || clean(r.BUILDING)) throw Error('Missing or ambiguous site or building')
  const extra = upper(r.UNIT)
  const site = address(parts[1], extra ? 'UNIT ' + extra : '', parts[2], parts[3])
  if (/^004/.test(clean(r.USECD)) && !site.unit_identifier) throw invalidSourceRecord;
  return { r, site: { ...site, county_name: 'Putnam' } }
}
async function mapPreparedRecord({ input, readCapture, writeJson, writeRelationship }) {
  const data = JSON.parse(await readCapture('gis')),
    id = data.features?.[0]?.attributes?.PARCELID
  const request = input.captures.captures[0]?.request,
    q = request?.multiValueQueryString
  if (
    input.captures.captures.length !== 1 ||
    input.captures.captures[0].name !== 'gis' ||
    request?.url !== layer ||
    request.method !== 'GET' ||
    Object.keys(q || {}).length !== 5 ||
    Object.entries({
      where: where(id),
      outFields: '*',
      returnGeometry: 'true',
      outSR: '4326',
      f: 'json',
    }).some(([k, v]) => !Array.isArray(q[k]) || q[k]?.length !== 1 || q[k][0] !== v)
  )
    throw invalidSourceRecord;
  const expectedURL =
    layer +
    '?where=' +
    encodeURIComponent(where(id)).replaceAll("'", '%27').replaceAll('%20', '+') +
    '&outFields=*&returnGeometry=true&outSR=4326&f=json'
  if (input.captures.sourceUrl !== expectedURL || (input.captures.request_identifier != null && input.captures.request_identifier !== id))
    throw invalidSourceRecord;
  const { r, site } = record(data, id)
  const link = (type, from, to) =>
    writeRelationship({ type, from, to, name: 'rel_' + from + '_' + to })
  const emit = async (type, value, name = type) => {
    await writeJson(name, value)
    await link(type + '_has_source_http_request', name, 'source_http_request')
  }
  await writeJson('source_http_request', request)
  await link(
    'source_http_request_has_source_document',
    'source_http_request',
    input.capture_documents.gis,
  )
  await emit('normalized_address', site)

  const legal = clean(r.LEGAL) || null
  const use = clean(r.USECD)
  const kindByUse = {
    '00000': 'VacantLand',
    '00100': 'SingleFamily',
    '00200': 'MobileHome',
    '00400': 'Condominium',
  }
  const built = Number(r.RESYRBLT)
  const subdivision = clean(r.CNVYNAME) || /^(.+?) MB\d+ P\d+\b/.exec(legal || '')?.[1]
  await emit('property', {
    parcel_identifier: id,
    property_type: kindByUse[use] || 'LandParcel',
    property_legal_description_text: legal,
    property_usage_type: kindByUse[use] ? 'Residential' : undefined,
    property_structure_built_year:
      Number.isInteger(built) && built >= 1700 && built <= 2100 ? built : undefined,
    subdivision,
    build_status:
      use === '00000' ? 'VacantLand' : r.NBRSTRUCT > 0 || r.MOBILEHOME > 0 ? 'Improved' : undefined,
    structure_form: use === '00200' ? 'MobileHome' : undefined,
  })
  await link('property_has_address', 'property', 'normalized_address')
  // Putnam's parcel search breaks the parcel number into section, township,
  // range, subdivision, block and lot. Use only the returned STR components.
  const [section, township, range] = r.PARCELID.split('-')
  const block = /\bBLK ([A-Z0-9]+)\b/.exec(legal || '')?.[1]
  const lot = /\bLOT ([A-Z0-9]+)(?:$| OR\b)/.exec(legal || '')?.[1]
  await emit('location', {
    township: township !== '00' ? township : null,
    range: range !== '00' ? range : null,
    section: +section > 0 && +section <= 36 ? section : null,
    block: block || null,
    lot: lot && !/\bLOTS\b|\+|\bPT OF\b/.test(legal) ? lot : null,
  })
  await link('property_has_location', 'property', 'location')
  await emit('file', {
    // The layer does not label the area units or establish conditioned space.
    name:
      'Putnam County GIS parcel ' +
      id +
      (Number(r.STATEDAREA) > 0 ? ' stated area ' + clean(r.STATEDAREA) : '') +
      (r.RESFLRAREA > 0 ? ' residential floor area ' + clean(r.RESFLRAREA) : ''),
    original_url: input.captures.sourceUrl.replaceAll('*', '%2A'),
  })
  await link('property_has_file', 'property', 'file')
  await emit('parcel', { parcel_identifier: id })
  await link('property_has_parcel', 'property', 'parcel')
  // The target geometry supports one ring. Preserve holes and multipart
  // parcels in the original feature instead of flattening their boundaries.
  const rings = data.features[0].geometry?.rings
  if (rings?.length === 1) {
    const ring = rings[0]
    if (
      data.spatialReference?.wkid !== 4326 ||
      data.geometryType !== 'esriGeometryPolygon' ||
      ring.length < 4 ||
      String(ring[0]) !== String(ring[ring.length - 1]) ||
      new Set(ring.map(String)).size < 3 ||
      ring.some(
        ([x, y]) =>
          !Number.isFinite(x) ||
          !Number.isFinite(y) ||
          x < -82.2 ||
          x > -81.4 ||
          y < 29.2 ||
          y > 30,
      )
    )
      throw invalidSourceRecord;
    const polygon = ring.map(([longitude, latitude]) => ({ longitude, latitude }))
    await emit('geometry', { polygon })
    await link('parcel_has_geometry', 'parcel', 'geometry')
  }
  // Putnam real-property GIS orders names surname first. Reject truncation and joint roles.
  const owner = clean(r.OWNERNME2) ? '' : clean(r.OWNERNME1)
  let kind, party
  if (
    !/\/|\b(?:LLC|CORP|INC|LP)\.? (?:&|AND) |\b(?:ET AL|CONFIDENTIAL|REDACTED|EXEMPT|WITHHELD|UNKNOWN)\b/i.test(
      owner,
    ) &&
    /\b(?:LLC|INC|CORP|LTD|LP|ASSOCIATION|BANK|CORPORATION)\.?$/i.test(owner)
  ) {
    kind = 'company'
    party = { name: owner, sunbiz_document_number: null }
  } else if (
    owner.length < 30 &&
    /^[A-Z]{2,} [A-Z]{2,}(?: [A-Z]+)?$/.test(owner) &&
    !/\b(?:AND|OR|AS|AKA|FBO|REV|LIFE|LIVING|LIV|MGT|LLP|PROPS|PA|FARM|FARMS|HOLDING|VENTURES|CAPITAL|INVESTMENT|MANAGEMENT|SERVICES|SOLUTIONS|PROPERTIES|PROPERT|EMERGENCY|GOVERNMENT|PUBLIC|BOARD|DISTRICT|AUTHORITY|SOCIETY|NATIONAL|UNITED|STATES|TRUSTEES|TR|TTEE|CO|COMPANY|SCHOOL|PARTNERSHIP|SECRETARY|Estate|Trust|Trustee|Trustees|Heirs|County|State|City|Bank|Church|Holdings|University|Properties|Investments|Partners|Development|Foundation|LLC|Inc|Corp|LP|JR|SR|II|III|IV|ET|AL|LTD|ASSN|USA|SCHOOL|UNKNOWN|PROTECTED|CONFIDENTIAL|EXEMPT|REDACTED|DEPT|DEPARTMENT|FAMILY|REALTY|ENTERPRISES|GROUP|HOMES|LAND|FLORIDA)\b/i.test(
      owner,
    )
  ) {
    const [last_name, first_name, middle_name] = owner
      .split(' ')
      .map((x) => x[0] + x.slice(1).toLowerCase())
    kind = 'person'
    party = {
      birth_date: null,
      prefix_name: null,
      suffix_name: null,
      us_citizenship_status: null,
      veteran_status: null,
      last_name,
      first_name,
      middle_name: middle_name || null,
    }
  }
  if (party) {
    await emit(kind, party)
    await link(kind + '_has_property', kind, 'property')

    if (
      /^(?:A[KLRZ]|C[AOT]|D[CE]|FL|GA|HI|I[ADLN]|K[SY]|LA|M[ADEINOST]|N[CDEHJMVY]|O[HKR]|PA|RI|S[CD]|T[NX]|UT|V[AT]|W[AIVY])$/.test(
        upper(r.PSTLSTATE),
      )
    ) {
      let mail
      try {
        mail = address(
          upper(r.PSTLADDRESS)
            .replace(/ STREET$/, ' ST')
            .replace(/ HIGHWAY (A1A)(?= |$)/, ' $1 HWY'),
          '',
          r.PSTLCITY,
          typeof r.PSTLZIP5 === 'number' && r.PSTLZIP5 > 0
            ? String(r.PSTLZIP5).padStart(5, '0')
            : r.PSTLZIP5,
          upper(r.PSTLSTATE),
        )
      } catch {
        /* Unsupported mailing address, never use for site */
      }
      if (mail && mail.postal_code) {
        if (/^(?!0000)\d{4}$/.test(clean(r.PSTLZIP4)))
          mail.plus_four_postal_code = clean(r.PSTLZIP4)
        await emit('normalized_address', mail, 'normalized_address_mail')
        await link(kind + '_has_mailing_address', kind, 'normalized_address_mail')
      }
    }
  }
  if (r.NBRSTRUCT > 0 || r.MOBILEHOME > 0) {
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
    structure.number_of_buildings = r.NBRSTRUCT || r.MOBILEHOME
    if (Number.isInteger(r.FLOORCOUNT) && r.FLOORCOUNT > 0)
      structure.number_of_stories = r.FLOORCOUNT
    await emit('structure', structure)
    await link('property_has_structure', 'property', 'structure')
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
