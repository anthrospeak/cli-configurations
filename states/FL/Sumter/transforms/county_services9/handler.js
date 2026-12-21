const layer =
  'https://services9.arcgis.com/Gh9awoU677aKree0/arcgis/rest/services/Florida_Statewide_Cadastral/FeatureServer/0/query'
const clean = (v) =>
  String(v ?? '')
    .trim()
    .replace(/\s+/g, ' ')
const upper = (v) => clean(v).toUpperCase()
function where(id) {
  if (typeof id !== 'string' || !/^[A-Z][0-9]{2}[A-Z0-9-]{3,22}[A-Z0-9]$/.test(id))
    throw invalidSourceRecord;
  return "CO_NO=70 AND PARCEL_ID='" + id + "'"
}

function address(line, extra, city, postal, state = 'FL') {
  const primary = upper(line).replace(/\./g, '')
  const town = upper(city).replace(/\./g, '')
  const secondary = upper(extra)
  const bad =
    /\b(?:N\/?A|UNK(?:NOWN)?|TBA|TBD|PENDING|MULTIPLE|UNAVAILABLE|UNASSIGNED|UNNAMED|NONE|NULL|REDACTED|PRIVATE|CONFIDENTIAL|EXEMPT|WITHHELD|VACANT|NO ADDRESS|NOT ASSIGNED|NO SITUS|X{2,}|P ?O BOX|UNDETERMINED|NOT AVAILABLE|NO NAME|NO STREET|NO SITE|NO CITY|NOT KNOWN|MASKED|INVALID|NO LOCATION|NOT PROVIDED|TO BE|UNDEVELOPED|RESTRICTED|NOT DISCLOSED|NOT LISTED|NO RECORD|UNDISCLOSED|UNLISTED|TEST|MISSING|NOT APPLICABLE|NONAME|PROTECTED)\b/
  const unitPattern = /(?:^| )(?:APT |UNIT |STE |SUITE |# ?)([A-Z0-9]+(?:-[A-Z0-9]+)*)$/
  const inline = primary.match(unitPattern)
  const other = secondary.match(unitPattern)
  const unit = inline?.[1] || other?.[1] || null
  if (
    bad.test([primary, secondary, town].join(' ')) ||
    !/^[A-Z][A-Z '-]+$/.test(town) ||
    /^(X+|CITY|ADDRESS)$/.test(town) ||
    !(state === 'FL' ? /^3[2-4]\d{3}$/ : /^(?!00000)\d{5}$/).test(clean(postal)) ||
    (secondary && other?.index !== 0) ||
    (inline && other && inline[1] !== other[1]) ||
    /^(0+|X+)$/.test(unit || '')
  )
    throw invalidSourceRecord;

  const street = primary
    .replace(unitPattern, '')
    .replace(/\bCR (\d+[A-Z]?)$/, 'COUNTY RD $1')
    .replace(/\bSR (\d+[A-Z]?)$/, 'STATE RD $1')
    .replace(/ ROAD$/, ' RD')
    .replace(/ STREET$/, ' ST')
    .replace(/ DRIVE$/, ' DR')
  const road = street.match(
    /^([1-9]\d*) (?:(N|S|E|W|NE|NW|SE|SW) )?(COUNTY|STATE|US) (RD|HWY) ([1-9]\d*[A-Z]?)$/,
  )
  const m =
    road ||
    street.match(
      /^([1-9]\d*[A-Z]?) (?:(N|S|E|W|NE|NW|SE|SW) )?([A-Z0-9 '-]+?) (ST|RD|DR|LN|AVE?|TRL|CT|PL|WAY|CIR|TER|BLVD|PKWY|LOOP|RUN|CV|PT|PASS|XING|TRCE|BND|WALK|HWY|PATH|GLN|LNDG|PARK|SQ|PLZ|ROW|VW)(?: (N|S|E|W|NE|NW|SE|SW))?$/,
    )
  if (
    !m ||
    !/[A-Z]/.test(m[3]) ||
    /^(?:X+|ADDRESS|STREET|SITE)$/.test(m[3]) ||
    /\b(?:N|E|W|S|NW|NE|SW|SE|UNIT|APT|STE|SUITE|LOT|BLDG)\b/.test(m[3]) ||
    /\b(?:ST|RD|DR|AVE|CT|LN|WAY|BLVD|PL|LOOP) \d/.test(m[3])
  )
    throw invalidSourceRecord;
  const suffix = m[4] === 'AV' ? 'AVE' : m[4]
  return {
    street_number: m[1],
    street_pre_directional_text: m[2] || null,
    street_name: m[3],
    street_suffix_type: suffix[0] + suffix.slice(1).toLowerCase(),
    street_post_directional_text: road ? null : m[5] || null,
    unit_identifier: unit,
    route_number: road ? road[5] : null,
    city_name: town,
    postal_code: clean(postal),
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
    r.CO_NO !== 70 ||
    r.PARCEL_ID !== id ||
    r.PARCELNO !== id ||
    r.FILE_T !== 'R' ||
    !Number.isInteger(r.ASMNT_YR) ||
    r.ASMNT_YR < 1900 ||
    r.ASMNT_YR > 2100 ||
    (clean(r.CENSUS_BK) && !/^12119\d+$/.test(clean(r.CENSUS_BK))) ||
    (clean(r.STATE_PAR_) && !clean(r.STATE_PAR_).startsWith('C70-'))
  )
    throw invalidSourceRecord;
  const site = address(r.PHY_ADDR1, r.PHY_ADDR2, r.PHY_CITY, r.PHY_ZIPCD)
  if (clean(r.DOR_UC) === '004' && !site.unit_identifier) throw invalidSourceRecord;
  if (!/^(?:321|335|344|347)\d\d$/.test(site.postal_code)) throw invalidSourceRecord;
  return { r, site: { ...site, county_name: 'Sumter' } }
}

async function mapPreparedRecord({ input, readCapture, writeJson, writeRelationship }) {
  const data = JSON.parse(await readCapture('roll')),
    id = data.features?.[0]?.attributes?.PARCEL_ID
  const request = input.captures.captures[0]?.request,
    q = request?.multiValueQueryString
  if (
    input.captures.captures.length !== 1 ||
    input.captures.captures[0].name !== 'roll' ||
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
    input.capture_documents.roll,
  )
  await emit('normalized_address', site)

  const legal = clean(r.S_LEGAL) || null
  const use = clean(r.DOR_UC)
  const residential = {
    '000': 'VacantLand',
    '001': 'SingleFamily',
    '002': 'MobileHome',
    '003': 'MultipleFamily',
    '004': 'Condominium',
    '005': 'Cooperative',
    '006': 'Retirement',
    '007': 'MiscellaneousResidential',
    '008': 'MultipleFamily',
    '009': 'ResidentialCommonElementsAreas',
  }
  const propertyType = residential[use] || 'LandParcel'
  const usage = /^05[4-9]$/.test(use)
    ? 'TimberLand'
    : residential[use]
      ? 'Residential'
      : /^06[0-5]$/.test(use)
        ? 'GrazingLand'
        : /^0[5-6]\d$/.test(use)
          ? 'Agricultural'
          : /^0[1-3]\d$/.test(use)
            ? 'Commercial'
            : /^04\d$/.test(use)
              ? 'Industrial'
              : undefined
  const year = (value) =>
    Number.isInteger(value) && value >= 1700 && value <= r.ASMNT_YR ? value : undefined
  const built = year(r.ACT_YR_BLT)
  const units = Number.isInteger(r.NO_RES_UNT) && r.NO_RES_UNT > 0 ? r.NO_RES_UNT : undefined
  // The shortened legal field can stop in the middle of a word. Only take a complete plat prefix.
  const subdivision = /^([A-Z0-9][A-Z0-9 '&.-]+) (?:PB(?: [A-Z0-9]|$)|UNREC SUB)/.exec(
    legal || '',
  )?.[1]
  await emit('property', {
    parcel_identifier: id,
    property_type: propertyType,
    ownership_estate_type:
      use === '004' ? 'Condominium' : use === '005' ? 'Cooperative' : undefined,
    property_legal_description_text: legal,
    property_usage_type: usage,
    subdivision,
    property_structure_built_year: built,
    property_effective_built_year: year(r.EFF_YR_BLT),
    // TOT_LVG_AR is weighted effective area and can include garages and porches.
    structure_form: use === '002' ? 'MobileHome' : undefined,
    number_of_units: units,
    number_of_units_type: [undefined, 'One', 'Two', 'Three', 'Four'][units],
    build_status: built ? 'Improved' : use === '000' ? 'VacantLand' : undefined,
  })
  await link('property_has_address', 'property', 'normalized_address')
  await emit('location', {
    township: /^\d{1,2}[NS]$/.test(clean(r.TWN)) ? clean(r.TWN) : null,
    range: /^\d{1,2}[EW]$/.test(clean(r.RNG)) ? clean(r.RNG) : null,
    section: /^(?:0?[1-9]|[12]\d|3[0-6])$/.test(clean(r.SEC)) ? clean(r.SEC) : null,
    lot:
      /\bLOTS ([A-Z0-9]+ & [A-Z0-9]+) BLK /.exec(legal || '')?.[1] ||
      /^LOT ([A-Z0-9]+) (?=[A-Z])/.exec(legal || '')?.[1] ||
      /\b(?:LT|LOT) ([A-Z0-9]+) (?:OR|BLK|BLOCK|PB)\b/i.exec(legal || '')?.[1] ||
      (legal && legal.length < 30 && /\bPB \d+ PG \d+ LOT ([A-Z0-9]+)$/i.exec(legal)?.[1]) ||
      null,
    block:
      /\b(?:BLK|BLOCK) ([A-Z0-9]+) /.exec(legal || '')?.[1] ||
      (legal && legal.length < 30 && /\b(?:BLK|BLOCK) ([A-Z0-9]+)$/.exec(legal)?.[1]) ||
      null,
  })
  await link('property_has_location', 'property', 'location')

  const transfers = []
  const seen = new Set()
  for (const i of [1, 2]) {
    const price = r['SALE_PRC' + i],
      year = r['SALE_YR' + i],
      month = clean(r['SALE_MO' + i])
    const book = clean(r['OR_BOOK' + i]),
      page = clean(r['OR_PAGE' + i]),
      instrument = clean(r['CLERK_NO' + i])
    const multi = clean(r['M_PAR_SAL' + i])
    if (
      [r['OR_BOOK' + i], r['OR_PAGE' + i], r['CLERK_NO' + i]].some(
        (v) => v != null && typeof v !== 'string',
      )
    )
      throw Error('Expected text recording identifiers')
    if (
      !price &&
      !year &&
      !month &&
      !book &&
      !page &&
      !instrument &&
      !multi &&
      !clean(r['QUAL_CD' + i]) &&
      !clean(r['VI_CD' + i])
    )
      continue
    if (
      (price != null && (!Number.isFinite(price) || price < 0)) ||
      !Number.isInteger(year) ||
      year < 1800 ||
      year > r.ASMNT_YR ||
      !/^(0[1-9]|1[0-2])$/.test(month) ||
      !(instrument || (book && page)) ||
      Boolean(book) !== Boolean(page) ||
      [book, page, instrument].some((v) => v && !/^[A-Z0-9-]+$/i.test(v))
    )
      throw invalidSourceRecord;
    const keys = [instrument && 'I' + instrument, book && page && book + '/' + page].filter(Boolean)
    if (keys.some((key) => seen.has(key))) throw Error('Duplicate recording')
    keys.forEach((key) => seen.add(key))
    // The roll gives only month precision. An aggregate amount cannot be assigned to the parcel.
    transfers.push({
      i,
      book,
      page,
      instrument,
      price:
        typeof r['M_PAR_SAL' + i] === 'string' && !multi && Number.isFinite(price) && price > 0
          ? price
          : null,
      ref:
        year +
        '-' +
        month +
        (book && page ? ' OR ' + book + '/' + page : '') +
        (instrument ? ' CFN ' + instrument : ''),
    })
  }
  await emit('file', {
    name:
      'Sumter assessment roll ' +
      r.ASMNT_YR +
      ' ' +
      id +
      (transfers.length
        ? ' sales ' +
          transfers
            .map((t) => t.i + ' ' + t.ref + (t.price == null ? '' : ' $' + t.price))
            .join(', ')
        : ''),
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
          x < -82.5 ||
          x > -81.8 ||
          y < 28.2 ||
          y > 29.1,
      )
    )
      throw invalidSourceRecord;
    const polygon = ring.map(([longitude, latitude]) => ({ longitude, latitude }))
    await emit('geometry', { polygon })
    await link('parcel_has_geometry', 'parcel', 'geometry')
  }
  // A unit count repeated as one square foot on a per-lot appraisal is not reliable area.
  if (
    Number.isInteger(r.LND_SQFOOT) &&
    r.LND_SQFOOT > 1 &&
    !(r.LND_UNTS_C === 5 && r.NO_LND_UNT === r.LND_SQFOOT)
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
    lot.lot_area_sqft = r.LND_SQFOOT

    lot.lot_type =
      lot.lot_area_sqft > 10890 ? 'GreaterThanOneQuarterAcre' : 'LessThanOrEqualToOneQuarterAcre'
    await emit('lot', lot)
    await link('property_has_lot', 'property', 'lot')
  }
  // Sumter real-property roll orders names surname first. Reject truncation and joint roles.
  // Keep a fully identified first owner. Never supply a surname to a second given name.
  const rawOwner = clean(r.OWN_NAME)
  const owner =
    /^([A-Z]{2,} [A-Z]{2,} [A-Z]) & [A-Z]{2,}(?: [A-Z])?$/.exec(rawOwner)?.[1] || rawOwner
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
    !/\b(?:AND|OR|AS|AKA|FBO|REV|LIFE|LIVING|LIV|MGT|LLP|PROPS|PA|FARM|FARMS|HOLDING|VENTURES|CAPITAL|INVESTMENT|MANAGEMENT|SERVICES|SOLUTIONS|PROPERTIES|PROPERT|PUBLIC|BOARD|DISTRICT|AUTHORITY|SOCIETY|NATIONAL|UNITED|STATES|TRUSTEES|TR|TTEE|CO|COMPANY|SCHOOL|PARTNERSHIP|SECRETARY|Estate|Trust|Trustee|Trustees|Heirs|County|State|City|Bank|Church|Holdings|University|Properties|Investments|Partners|Development|Foundation|LLC|Inc|Corp|LP|JR|SR|II|III|IV|ET|AL|LTD|ASSN|USA|SCHOOL|UNKNOWN|PROTECTED|CONFIDENTIAL|EXEMPT|REDACTED|DEPT|DEPARTMENT|FAMILY|REALTY|ENTERPRISES|GROUP|HOMES|LAND|FLORIDA)\b/i.test(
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
        upper(r.OWN_STATE),
      ) &&
      (!clean(r.OWN_STATE_) || upper(r.OWN_STATE_) === upper(r.OWN_STATE))
    ) {
      let mail
      try {
        mail = address(
          r.OWN_ADDR1,
          r.OWN_ADDR2,
          r.OWN_CITY,
          typeof r.OWN_ZIPCD === 'number' && r.OWN_ZIPCD > 0
            ? String(r.OWN_ZIPCD).padStart(5, '0')
            : r.OWN_ZIPCD,
          upper(r.OWN_STATE),
        )
      } catch {
        /* Unsupported mailing address, never use for site */
      }
      if (mail) {
        await emit('normalized_address', mail, 'normalized_address_mail')
        await link(kind + '_has_mailing_address', kind, 'normalized_address_mail')
      }
    }
  }
  if (Number.isInteger(r.NO_BULDNG) && r.NO_BULDNG > 0) {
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
    structure.number_of_buildings = r.NO_BULDNG
    await emit('structure', structure)
    await link('property_has_structure', 'property', 'structure')
  }
  const amounts = [r.JV, r.AV_NSD, r.TV_NSD, r.LND_VAL, r.TV_SD, r.AV_SD]
  if (amounts.some((x) => !Number.isFinite(x) || x < 0) || r.TV_NSD > r.AV_NSD || r.TV_SD > r.AV_SD)
    throw Error('Missing or contradictory assessments')
  await emit('tax', {
    tax_year: r.ASMNT_YR,
    property_building_amount: null,
    monthly_tax_amount: null,
    period_start_date: null,
    period_end_date: null,
    property_assessed_value_amount: r.AV_NSD,
    property_taxable_value_amount: r.TV_NSD,
    property_land_amount: r.LND_VAL,
    property_market_value_amount: r.JV,
    school_taxable_value_amount: r.TV_SD,
    property_exemption_amount: r.AV_NSD - r.TV_NSD,
    agricultural_valuation_amount:
      /^0[56]\d$/.test(use) && r.AV_CLASS_U > 0 ? r.AV_CLASS_U : undefined,
    homestead_cap_loss_amount:
      r.JV_HMSTD > 0 && r.AV_HMSTD > 0 && r.JV_HMSTD >= r.AV_HMSTD
        ? r.JV_HMSTD - r.AV_HMSTD
        : undefined,
  })
  await link('property_has_tax', 'property', 'tax')

  for (const { i, book, page, instrument, price } of transfers) {
    const name = 'sales_history_' + i
    await emit(
      'sales_history',
      { ownership_transfer_date: null, purchase_price_amount: price ?? undefined },
      name,
    )

    await link('property_has_sales_history', 'property', name)
    const deed = 'deed_' + i
    await emit(
      'deed',
      {
        book: book || undefined,
        page: page || undefined,
        instrument_number: instrument || undefined,
      },
      deed,
    )
    await link('sales_history_has_deed', name, deed)
    await link('deed_has_file', deed, 'file')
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
