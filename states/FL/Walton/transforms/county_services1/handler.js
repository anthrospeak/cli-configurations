const layer =
  'https://services1.arcgis.com/TaXHPwWfIMuzJ7Ov/arcgis/rest/services/CitizenServe/FeatureServer/0/query'
const clean = (v) =>
  String(v ?? '')
    .trim()
    .replace(/\s+/g, ' ')
const upper = (v) => clean(v).toUpperCase()
function where(id) {
  if (typeof id !== 'string' || !/^(?:0[1-9]|[12]\d|3[0-6])\d[NS]\d{2}[A-Z0-9]{12}$/.test(id))
    throw invalidSourceRecord;
  return "GIS_FIG='" + id + "'"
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
    /^(?:0+|NONE|NA|TBD|UNKNOWN)$/.test(m[6] || unit || '') ||
    /\b(?:PO BOX|MULTIPLE|UNDETERMINED|UNASSIGNED|NOT AVAILABLE|ADDRESS PENDING|NO NAME|NO STREET|NOT KNOWN|NO SITUS|MASKED|INVALID|NO LOCATION|NOT PROVIDED|PENDING|TO BE DETERMINED|UNDEVELOPED|RESTRICTED|NOT DISCLOSED|NOT LISTED|NO RECORD|UNDISCLOSED|UNLISTED)\b/.test(
      upper([line, extra, city].join(' ')),
    ) ||
    /^(?:ADDRESS|UNKNOWN STREET|NO SITE|NA|TBA|MISSING|TO BE ASSIGNED|NO CITY|TEST|NOT APPLICABLE|NONAME)$/.test(
      m[3],
    ) ||
    /^(?:NA|TBA|NO CITY|NO NAME|TEST|NOT APPLICABLE|MISSING)$/.test(upper(city)) ||
    / (?:ST|RD|DR|AVE|CT|LN|WAY|BLVD|PL) [0-9]+ /.test(m[3] + ' ') ||
    !/[A-Z]/.test(m[3]) ||
    /\b(?:N|E|W|S|NW|NE|SW|SE)\b/.test(m[3]) ||
    /\b(?:UNIT|APT|STE|SUITE)\b/.test(m[3]) ||
    !/^([A-Z][A-Z '-]+)$/.test(upper(city)) ||
    /^(?:NOT AVAILABLE|NOT PROVIDED|MASKED|INVALID|UNDETERMINED)$/.test(upper(city)) ||
    placeholder.test(upper([line, extra, city].join(' '))) ||
    !(state === 'FL' ? /^3[2-4]\d{3}$/ : /^(?!00000)\d{5}$/).test(clean(postal)) ||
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
    postal_code: clean(postal),
    plus_four_postal_code: null,
    state_code: state,
    country_code: 'US',
  }
}

// CitizenServe publishes one feature per address, including vacant records
// and multiple points on some parcels. There is no selector for picking a point.
function record(data, id) {
  if (
    data.error ||
    data.exceededTransferLimit ||
    !Array.isArray(data.features) ||
    data.features.length !== 1
  )
    throw invalidSourceRecord;
  const r = data.features[0].attributes
  const printed = id.replace(/^(..)(..)(..)(.....)(...)(....)$/, '$1-$2-$3-$4-$5-$6')
  if (r.GIS_FIG !== id || r.PARCELNO !== printed || !Number.isSafeInteger(r.OBJECTID))
    throw invalidSourceRecord;
  const line = [r.AddrNum, r.RoadPreDir, r.RoadName, r.RoadType, r.RoadPostDir]
    .map(upper)
    .filter(Boolean)
    .join(' ')
  const city = upper(r.Municipality)
  if (
    !Number.isSafeInteger(r.AddrNum) ||
    r.AddrNum <= 0 ||
    !upper(r.RoadName) ||
    !upper(r.RoadType) ||
    !/^32[45]\d{2}$/.test(r.ZipCode) ||
    upper(r.ShortAddress) !== line ||
    upper(r.FullAddr).replace(/ +,/g, ',') !== line + ', ' + city + ' ' + r.ZipCode ||
    /\b(?:CONDO(?:MINIUM)?|MULTI.?FAMILY|APARTMENT|UNIT|APT|SUITE)\b/i.test(
      [r.USEDESC, r.LEGAL1, r.LEGAL2, r.LEGAL3, r.AddressType].join(' '),
    )
  )
    throw invalidSourceRecord;
  const site = address(line, '', city, r.ZipCode)
  if (
    site.street_number !== String(r.AddrNum) ||
    site.street_name !== upper(r.RoadName) ||
    (site.street_pre_directional_text || '') !== upper(r.RoadPreDir) ||
    (site.street_post_directional_text || '') !== upper(r.RoadPostDir) ||
    site.unit_identifier
  )
    throw invalidSourceRecord;
  const sale = clean(r.SALEDATE),
    book = clean(r.SALEBOOK),
    page = clean(r.SALEPAGE)
  if (
    (sale || book || page) &&
    (!/^\d{4}-\d\d-\d\d$/.test(sale) ||
      !Number.isFinite(Date.parse(sale)) ||
      new Date(sale).toISOString().slice(0, 10) !== sale ||
      sale < '1800-01-01' ||
      sale === '1899-12-30' ||
      sale === '1900-01-01' ||
      sale > '2100-12-31' ||
      !/^[1-9]\d*$/.test(book.replace(/^0+/, '')) ||
      !/^[1-9]\d*$/.test(page.replace(/^0+/, '')))
  )
    throw invalidSourceRecord;
  return { r, site: { ...site, county_name: 'Walton' }, sale, book, page }
}
async function mapPreparedRecord({ input, readCapture, writeJson, writeRelationship }) {
  const data = JSON.parse(await readCapture('parcel')),
    id = data.features?.[0]?.attributes?.GIS_FIG
  const request = input.captures.captures[0]?.request,
    q = request?.multiValueQueryString
  if (
    input.captures.captures.length !== 1 ||
    input.captures.captures[0].name !== 'parcel' ||
    input.captures.captures[0].path !== 'captures/parcel.json' ||
    input.captures.captures[0].type !== 'json' ||
    Object.keys(request || {})
      .sort()
      .join() !== 'method,multiValueQueryString,url' ||
    request?.url !== layer ||
    request.method !== 'GET' ||
    Object.keys(q || {}).length !== 4 ||
    Object.entries({ where: where(id), outFields: '*', returnGeometry: 'false', f: 'json' }).some(
      ([k, v]) => !Array.isArray(q[k]) || q[k]?.length !== 1 || q[k][0] !== v,
    )
  )
    throw invalidSourceRecord;
  const expectedURL =
    layer +
    '?where=' +
    encodeURIComponent(where(id)).replaceAll("'", '%27').replaceAll('%20', '+') +
    '&outFields=*&returnGeometry=false&f=json'
  if (input.captures.sourceUrl !== expectedURL || (input.captures.request_identifier != null && input.captures.request_identifier !== id))
    throw invalidSourceRecord;
  const { r, site, sale, book, page } = record(data, id)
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
    input.capture_documents.parcel,
  )
  await emit('normalized_address', site)

  const legal = [r.LEGAL1, r.LEGAL2, r.LEGAL3].map(clean).filter(Boolean).join(' ')
  const type = upper(r.USEDESC)
  const sf = type === 'SINGLE FAMILY'
  const vacant = type === 'VACANT'
  const lotParts = /^LOT ([A-Z0-9]+),? (?:BL(?:OCK|K) ([A-Z0-9]+),? )?(.+?) PB \d/.exec(legal)
  const subdivision = lotParts?.[3].replace(/ S\/D$/, '').split(/ (?:PHASE|PH|AKA|A\/K\/A) /)[0]
  await emit('property', {
    parcel_identifier: id,
    property_type: sf ? 'SingleFamily' : vacant ? 'VacantLand' : 'LandParcel',
    property_usage_type: sf ? 'Residential' : undefined,
    build_status: vacant ? 'VacantLand' : undefined,
    subdivision,
    zoning: clean(r.ZONE_CLASS) || undefined,
    property_legal_description_text: legal || null,
  })
  await link('property_has_address', 'property', 'normalized_address')
  const geo = r.POINT_X != null || r.POINT_Y != null
  if (
    geo &&
    (!Number.isFinite(r.POINT_X) ||
      !Number.isFinite(r.POINT_Y) ||
      r.POINT_X < -87 ||
      r.POINT_X > -85 ||
      r.POINT_Y < 30 ||
      r.POINT_Y > 31.1)
  )
    throw Error('Unexpected Walton point')
  await emit('location', {
    township: null,
    section: null,
    range: null,
    block: lotParts?.[2] || /\bLOT [A-Z0-9]+ BLK ([A-Z0-9]+) /.exec(legal)?.[1] || null,
    lot: lotParts?.[1] || null,
    latitude: r.POINT_Y,
    longitude: r.POINT_X,
  })
  await link('property_has_location', 'property', 'location')
  await emit('file', {
    name:
      'Walton County GIS ' +
      r.PARCELNO +
      // The flood entity also requires an explicit insurance decision, absent here.
      (clean(r.FLD_ZONE) ? ' flood zone ' + clean(r.FLD_ZONE) : '') +
      (sale ? ' sale ' + sale + ' OR ' + book + '/' + page : ''),
    original_url: input.captures.sourceUrl.replaceAll('*', '%2A'),
  })
  await link('property_has_file', 'property', 'file')

  await emit('parcel', { parcel_identifier: id })
  await link('property_has_parcel', 'property', 'parcel')
  if (Number.isFinite(r.ACRES) && r.ACRES > 0) {
    await emit('lot', {
      lot_size_acre: r.ACRES,
      lot_type: r.ACRES > 0.25 ? 'GreaterThanOneQuarterAcre' : 'LessThanOrEqualToOneQuarterAcre',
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
  }
  const owner = clean(r.NAME)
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
    /^[A-Z]{2,}, [A-Z]{2,}(?: [A-Z]+)?$/.test(owner) &&
    !/\b(?:AND|PUBLIC|BOARD|DISTRICT|AUTHORITY|SOCIETY|NATIONAL|UNITED|STATES|TRUSTEES|TR|TTEE|CO|COMPANY|SCHOOL|PARTNERSHIP|SECRETARY|Estate|Trust|Trustee|Trustees|Heirs|County|State|City|Bank|Church|Holdings|University|Properties|Investments|Partners|Development|Foundation|LLC|Inc|Corp|LP|JR|SR|II|III|IV|ET|AL|LTD|ASSN|USA|SCHOOL|UNKNOWN|PROTECTED|CONFIDENTIAL|EXEMPT|REDACTED|DEPT|DEPARTMENT|FAMILY|REALTY|ENTERPRISES|GROUP|HOMES|LAND|FLORIDA)\b/i.test(
      owner,
    )
  ) {
    const [last_name, first_name, middle_name] = owner
      .replace(',', '')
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
        upper(r.PRCL_STATE),
      ) &&
      !clean(r.OWNADDRES3) &&
      (!clean(r.PRCL_COUNTRY) || ['USA', 'US'].includes(upper(r.PRCL_COUNTRY)))
    ) {
      let mail
      try {
        mail = address(
          r.OWNADDRES1,
          r.OWNADDRES2,
          r.PRCL_CITY,
          typeof r.PRCL_ZIPCODE === 'number' && r.PRCL_ZIPCODE > 0
            ? String(r.PRCL_ZIPCODE).padStart(5, '0')
            : r.PRCL_ZIPCODE,
          upper(r.PRCL_STATE),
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

  if (sale) {
    await emit('sales_history', { ownership_transfer_date: sale })
    await link('property_has_sales_history', 'property', 'sales_history')

    await emit('deed', { book, page })
    await link('sales_history_has_deed', 'sales_history', 'deed')
    await link('deed_has_file', 'deed', 'file')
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
