const layer =
  'https://gis.palmcoast.gov/hosting/rest/services/External/Op_FlaglerCountyParcels/FeatureServer/0/query'
const clean = (v) =>
  String(v ?? '')
    .trim()
    .replace(/\s+/g, ' ')
const upper = (v) => clean(v).toUpperCase()
function where(id) {
  if (
    typeof id !== 'string' ||
    !/^(?!0{2}-00-00-)\d{2}-\d{2}-\d{2}-[A-Z0-9]{4}-[A-Z0-9]{5}-[A-Z0-9]{4}$/.test(id)
  )
    throw invalidSourceRecord;
  return "PARCELNO='" + id + "'"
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
    /\b(?:N\/?A|UNK(?:NOWN)?|TBD|PLACEHOLDER|UNDETERMINED|NOT KNOWN|NO SITE|NOT APPLICABLE|UNKNOWN ADDRESS|NOT AVAILABLE|UNAVAILABLE|UNASSIGNED|UNNAMED|NONE|NULL|REDACTED|PRIVATE|CONFIDENTIAL|EXEMPT|WITHHELD|VACANT|NO ADDRESS|NOT ASSIGNED|NO SITUS|X{2,})\b/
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

function record(data, id) {
  if (data.error || data.exceededTransferLimit || data.features?.length !== 1)
    throw invalidSourceRecord;
  const r = data.features[0].attributes
  const [section, township, range, sub, block, lot] = id.split('-')
  if (
    r.PARCELNO !== id ||
    r.geo_id !== id ||
    r.simpleGeo !== id.replaceAll('-', '') ||
    r.parcelNum !== range + township + section + sub + block + lot ||
    (clean(r.census_block_group) && !clean(r.census_block_group).startsWith('12035')) ||
    r.confidential !== 'F' ||
    r.OUT_DATE != null ||
    [r.township_section, r.township_code, r.range_code].some(
      (x, i) => clean(x) && clean(x) !== [section, township, range][i],
    )
  )
    throw invalidSourceRecord;
  if ([r.house2, r.hse2suf, r.hsesuf, r.routeNum, r.st_zip4].some(clean))
    throw Error('Additional or ambiguous site fields')
  const label = upper(r.situs_unit),
    value = upper(r.situs_building_num)
  const unit = [label, value].filter(Boolean).join(' ')
  const line = [r.situs_num, r.situs_street_prefx, r.situs_street, r.situs_street_sufix]
    .map(clean)
    .filter(Boolean)
    .join(' ')
  const site = address(line, unit, r.situs_city, r.situs_zip)
  const condo =
    upper(r.property_use_desc) === 'CONDOMINIUM' ||
    r.condoComplex > 0 ||
    /^0004/.test(clean(r.property_use_cd))
  const units = [...upper(r.Legal).matchAll(/\bUNIT\s+#?([A-Z0-9-]+)\b/g)]
  if (
    !/^321\d\d$/.test(site.postal_code) ||
    !/^[1-9]\d*[A-Z]?$/.test(clean(r.situs_num)) ||
    !clean(r.situs_street) ||
    (condo && (!site.unit_identifier || units.some((m) => m[1] !== site.unit_identifier)))
  )
    throw invalidSourceRecord;
  return { r, site: { ...site, county_name: 'Flagler' } }
}
async function mapPreparedRecord({ input, readCapture, writeJson, writeRelationship }) {
  const data = JSON.parse(await readCapture('roll')),
    id = data.features?.[0]?.attributes?.PARCELNO
  const request = input.captures.captures[0]?.request,
    q = request?.multiValueQueryString
  if (
    input.captures.captures.length !== 1 ||
    input.captures.captures[0].name !== 'roll' ||
    request?.url !== layer ||
    request.method !== 'GET' ||
    Object.keys(request).sort().join() !== 'method,multiValueQueryString,url' ||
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

  const legal = clean(r.Legal) || null
  const type = upper(r.property_use_desc)
  const types = {
    'SINGLE FAMILY': 'SingleFamily',
    'MANUFACTURED HOME': 'ManufacturedHome',
    'MOBILE HOME': 'MobileHome',
    CONDOMINIUM: 'Condominium',
    VACANT: 'VacantLand',
    DUPLEX: 'MultipleFamily',
  }
  const residential = Object.hasOwn(types, type) && type !== 'VACANT'
  const plat = /^(.+? SEC(?:TION)? \d+) (?:BLK?|BLOCK) (\w+) (?:LOT|LT) (\w+)\b/.exec(legal || '')
  await emit('property', {
    parcel_identifier: id,
    property_type: Object.hasOwn(types, type) ? types[type] : 'LandParcel',
    property_legal_description_text: legal,
    property_usage_type: residential ? 'Residential' : undefined,
    ownership_estate_type: type === 'CONDOMINIUM' ? 'Condominium' : undefined,
    structure_form:
      type === 'MANUFACTURED HOME'
        ? 'ManufacturedHousing'
        : type === 'MOBILE HOME'
          ? 'MobileHome'
          : type === 'DUPLEX'
            ? 'Duplex'
            : undefined,
    subdivision:
      plat?.[1] ||
      (type === 'CONDOMINIUM' ? /^(.+? CONDO.*?) UNIT /.exec(legal || '')?.[1] : undefined),
    build_status:
      type === 'VACANT'
        ? 'VacantLand'
        : r.regImpCnt > 0 && r.reg_imprvVal > 0
          ? 'Improved'
          : undefined,
  })
  await link('property_has_address', 'property', 'normalized_address')
  await emit('location', {
    section: clean(r.township_section) || null,
    township: clean(r.township_code) || null,
    range: clean(r.range_code) || null,
    block: plat?.[2] || clean(r.block) || null,
    lot: plat?.[3] || clean(r.lot) || null,
  })
  await link('property_has_location', 'property', 'location')
  const transfers = [],
    seen = new Set()
  for (const i of [1, 2, 3]) {
    const field = (k) => r[(i === 1 ? k[0].toLowerCase() + k.slice(1) : k) + i]
    const stamp = field('SaleDt'),
      book = clean(field('Book')),
      page = clean(field('Page')),
      code = clean(field('Inst'))
    const instrument = clean(r['FSALP_DOC_NBR_' + i])
    if (stamp == null && !book && !page && !code && !instrument && !r['SaleAdj' + i]) continue
    if (
      !Number.isSafeInteger(stamp) ||
      !stamp ||
      stamp < Date.UTC(1800, 0) ||
      !Number.isSafeInteger(r.LastUpdated) ||
      stamp > r.LastUpdated
    )
      throw invalidSourceRecord;
    const date = new Date(stamp).toISOString().slice(0, 10)
    const ref = book + '/' + page
    if (
      date === '1900-01-01' ||
      date === '1970-01-01' ||
      !/^0*[1-9]\d*\/0*[1-9]\d*$/.test(ref) ||
      (instrument && (typeof r['FSALP_DOC_NBR_' + i] !== 'string' || !/^\d+$/.test(instrument))) ||
      seen.has(ref) ||
      (instrument && seen.has(instrument)) ||
      transfers.some((t) => t.date < date)
    )
      throw invalidSourceRecord;
    seen.add(ref)
    if (instrument) seen.add(instrument)
    transfers.push({ date, book, page, code, instrument })
  }
  const refs = transfers.map(
    (t) =>
      t.date +
      ' ' +
      t.code +
      ' OR ' +
      t.book +
      '/' +
      t.page +
      (t.instrument ? ' #' + t.instrument : ''),
  )
  await emit('file', {
    name: 'Flagler parcel ' + id + ' ' + refs.join(', '),
    original_url: input.captures.sourceUrl.replaceAll('*', '%2A'),
  })
  await link('property_has_file', 'property', 'file')
  await emit('parcel', { parcel_identifier: id })
  await link('property_has_parcel', 'property', 'parcel')
  if (Number.isFinite(r.TotalSq) && Math.round(r.TotalSq) > 0) {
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
    lot.lot_area_sqft = Math.round(r.TotalSq)

    lot.lot_type =
      r.TotalSq > 10890 ? 'GreaterThanOneQuarterAcre' : 'LessThanOrEqualToOneQuarterAcre'
    await emit('lot', lot)
    await link('property_has_lot', 'property', 'lot')
  }
  // Flagler file_as_name orders names surname first. Only link unambiguous names.
  const filing = clean(r.file_as_name)
  // A leading owner before an explicit separator can be read on its own.
  // Omit continuations when a second surname would have to be inferred.
  const joint = /^([A-Z]{2,} [A-Z]{2,}(?: [A-Z])?) &(?: |$)/.exec(filing)
  const owner = joint?.[1] || filing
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
  if (party && (joint || (!clean(r.addr_line1) && !clean(r.linked_cd)))) {
    await emit(kind, party)
    await link(kind + '_has_property', kind, 'property')

    if (
      /^(?:A[KLRZ]|C[AOT]|D[CE]|FL|GA|HI|I[ADLN]|K[SY]|LA|M[ADEINOST]|N[CDEHJMVY]|O[HKR]|PA|RI|S[CD]|T[NX]|UT|V[AT]|W[AIVY])$/.test(
        upper(r.addr_state),
      ) &&
      (!clean(r.country_cd) || /^(US|USA)$/.test(upper(r.country_cd)))
    ) {
      let mail
      try {
        mail = address(
          upper(r.addr_line2)
            .replace(/\bPARKWAY(?= (?:NE|NW|SE|SW)$|$)/, 'PKWY')
            .replace(/ PLACE$/, ' PL'),
          r.addr_line3,
          r.addr_city,
          typeof r.zip === 'number' && r.zip > 0 ? String(r.zip).padStart(5, '0') : r.zip,
          upper(r.addr_state),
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

  // The service calls this field SaleAdj. It does not establish the unadjusted consideration paid for this parcel.
  for (const [index, t] of transfers.entries()) {
    const name = 'sales_history_' + (index + 1)
    await emit('sales_history', { ownership_transfer_date: t.date }, name)

    await link('property_has_sales_history', 'property', name)
    const deed = 'deed_' + (index + 1)
    await emit(
      'deed',
      {
        book: t.book,
        page: t.page,
        instrument_number: t.instrument || undefined,
        deed_type: {
          WD: 'Warranty Deed',
          QC: 'Quitclaim Deed',
          QCD: 'Quitclaim Deed',
          SWD: 'Special Warranty Deed',
        }[t.code],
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
