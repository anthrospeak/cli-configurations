const clean = (v) =>
  String(v ?? '')
    .trim()
    .replace(/\s+/g, ' ')
const upper = (v) => clean(v).toUpperCase()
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
const endpoint =
  'https://gis4.cama.io/arcgis/rest/services/Highlands/HighlandsCounty_Thematic/MapServer/0/query'
function query(id) {
  if (typeof id !== 'string' || !/^[ACLS]\d{6}[A-Z0-9]{11}$/.test(id))
    throw invalidSourceRecord;
  return {
    where: ["PARCELNO='" + id + "'"],
    outFields: ['*'],
    returnGeometry: ['true'],
    outSR: ['4326'],
    f: ['json'],
  }
}
function get(data, id) {
  if (data.error || data.exceededTransferLimit || data.features?.length !== 1)
    throw invalidSourceRecord;
  const r = data.features[0].attributes
  if (
    r.PARCELNO !== id ||
    r.StrapNum !== id ||
    r.STRAP !== id.slice(5, 7) + id.slice(3, 5) + id.slice(1, 3) + id.slice(7) + id[0]
  )
    throw invalidSourceRecord;
  const zip = clean(r.SiteAddrZip).match(/^(338\d\d)(?:-(\d{4})?)?$/)
  const street = [
    r.SiteAddrStNum,
    r.SiteAddrStPrefix,
    r.SiteAddrStName,
    r.SiteAddrStSuffix,
    r.SiteAddrStSuffixDir,
  ]
    .map(clean)
    .filter(Boolean)
    .join(' ')
  const site = address(street, '', r.SiteAddrCity, zip?.[1])
  if (
    !Number.isSafeInteger(r.SiteAddrStNum) ||
    site.street_number !== String(r.SiteAddrStNum) ||
    site.street_name !== upper(r.SiteAddrStName) ||
    upper(site.street_suffix_type) !== upper(r.SiteAddrStSuffix).replace(/^AV$/, 'AVE') ||
    upper(site.street_pre_directional_text) !== upper(r.SiteAddrStPrefix) ||
    upper(site.street_post_directional_text) !== upper(r.SiteAddrStSuffixDir) ||
    (clean(r.FloorNumbe) && clean(r.FloorNumbe) !== '0') ||
    [4, 5].includes(r.DORCd)
  )
    throw invalidSourceRecord;
  return { r, site: { ...site, county_name: 'Highlands', plus_four_postal_code: zip[2] || null } }
}
function history(r) {
  const entries = [],
    seen = new Set()
  for (const i of [1, 2, 3]) {
    const stamp = r['SaleDate' + i],
      book = clean(r['SaleOrBook' + i]),
      page = clean(r['SaleOrPage' + i]),
      price = r['SalePrice' + i],
      code = clean(r['SaleTransactionCode' + i])
    const qualification = clean(r['SaleQualifiedCode' + i]),
      condition = clean(r['SaleVacantImproved' + i])
    const reason = r[i === 2 ? 'vac_impr_SaleReasonCode2' : 'SaleReasonCode' + i]
    if (
      !stamp &&
      !Number(book) &&
      !Number(page) &&
      !price &&
      !code &&
      !qualification &&
      !condition &&
      !clean(r['SaleGrantee' + i]) &&
      !clean(r['SaleGrantor' + i]) &&
      !reason
    )
      continue
    if (
      !stamp ||
      !Number.isSafeInteger(stamp) ||
      stamp % 86400000 !== 0 ||
      !/^\d+$/.test(book) ||
      !/^\d+$/.test(page) ||
      Number(book) <= 0 ||
      Number(page) <= 0 ||
      seen.has(book + '/' + page)
    )
      throw Error('Missing or conflicting recording')
    const date = new Date(stamp).toISOString().slice(0, 10)
    if (
      !/^(18|19|20)\d\d-/.test(date) ||
      ['1899-12-30', '1900-01-01'].includes(date) ||
      (price != null && (!Number.isFinite(price) || price < 0))
    )
      throw invalidSourceRecord;
    seen.add(book + '/' + page)
    // Florida DOR transfer code 05 records the combined sale on each parcel.
    const multi =
      Number(reason) === 5 ||
      Number(qualification) === 5 ||
      /MULTI|BULK|PACKAGE|COMBINED/i.test(
        [code, qualification, reason, r['SaleGrantor' + i], r['SaleGrantee' + i]].join(' '),
      )
    entries.push({
      i,
      book,
      page,
      code,
      date,
      price: !multi && price > 0 ? price : undefined,
      reference: [date, 'OR ' + book + '/' + page, code, qualification, condition, reason].join(
        ' ',
      ),
    })
  }
  return entries
}
async function mapPreparedRecord({ input, readCapture, writeJson, writeRelationship }) {
  const data = JSON.parse(await readCapture('parcel'))
  const id = data.features?.[0]?.attributes?.PARCELNO
  const expected = query(id)
  const c = input.captures,
    request = c.captures[0]?.request,
    q = request?.multiValueQueryString
  const url =
    endpoint +
    '?where=PARCELNO%3D%27' +
    id +
    '%27&outFields=*&returnGeometry=true&outSR=4326&f=json'
  if (
    c.captures.length !== 1 ||
    c.captures[0].name !== 'parcel' ||
    c.sourceUrl !== url ||
    (c.request_identifier != null && c.request_identifier !== id) ||
    request?.url !== endpoint ||
    request.method !== 'GET' ||
    Object.keys(q || {}).length !== 5 ||
    Object.keys(expected).some(
      (k) => !Array.isArray(q[k]) || q[k].length !== 1 || q[k][0] !== expected[k][0],
    )
  )
    throw invalidSourceRecord;
  const { r, site } = get(data, id)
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
  const lines = Array.from({ length: 22 }, (_, n) =>
    clean(r[n === 11 ? 'vac_impr_LegalLine12' : 'LegalLine' + (n + 1)]),
  )
  const legal = lines.filter(Boolean).join(' ')
  const use = r.DORCd
  if (!Number.isInteger(use) || use < 0 || use > 99) throw Error('Invalid property use')
  const types = [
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
  const usage =
    use === 87
      ? 'GovernmentProperty'
      : use === 19
        ? 'OfficeBuilding'
        : use < 10
          ? 'Residential'
          : use < 40
            ? 'Commercial'
            : use < 50
              ? 'Industrial'
              : use < 70
                ? 'Agricultural'
                : undefined
  const subdivision = legal.match(/^(.+?) (?:PB |PER TB |UNREC\b)/)?.[1]
  await emit('property', {
    parcel_identifier: id,
    property_legal_description_text: legal || null,
    property_type: types[use] || 'LandParcel',
    property_usage_type: usage,
    structure_form: use === 2 ? 'MobileHome' : undefined,
    build_status:
      r.ParcelVacantImprovedFlag === 'I'
        ? 'Improved'
        : r.ParcelVacantImprovedFlag === 'V'
          ? 'VacantLand'
          : undefined,
    subdivision,
  })
  await link('property_has_address', 'property', 'normalized_address')
  // Legal descriptions use UNIT for subdivision phases. It is not a situs unit.
  await emit('location', {
    section: id.slice(1, 3),
    township: id.slice(3, 5),
    range: id.slice(5, 7),
    lot: legal.match(/\bLOT ([A-Z0-9]+)(?= BLK | \.\d+ ACRES$|$|-LESS\b)/)?.[1] || null,
    block: legal.match(/\bBLK ([A-Z0-9]+)$/)?.[1] || null,
  })
  await link('property_has_location', 'property', 'location')
  const transfers = history(r)
  await emit('file', {
    name: 'Highlands parcel ' + id + ' ' + transfers.map((t) => t.reference).join(', '),
    original_url: url.replace('*', '%2A'),
  })
  await link('property_has_file', 'property', 'file')
  await emit('parcel', { parcel_identifier: id })
  await link('property_has_parcel', 'property', 'parcel')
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
          !Number.isFinite(x) || !Number.isFinite(y) || x < -82 || x > -80 || y < 26 || y > 28,
      )
    )
      throw invalidSourceRecord;
    await emit('geometry', {
      polygon: ring.map(([longitude, latitude]) => ({ longitude, latitude })),
    })
    await link('parcel_has_geometry', 'parcel', 'geometry')
  }
  const sqft = r.OverrideLandSqft
  if (Number.isSafeInteger(sqft) && sqft > 0) {
    await emit('lot', {
      lot_type: sqft > 10890 ? 'GreaterThanOneQuarterAcre' : 'LessThanOrEqualToOneQuarterAcre',
      lot_length_feet: null,
      lot_width_feet: null,
      lot_area_sqft: sqft,
      lot_size_acre: sqft / 43560,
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
  for (const t of transfers) {
    const name = 'sales_history_' + t.i
    await emit(
      'sales_history',
      { ownership_transfer_date: t.date, purchase_price_amount: t.price },
      name,
    )
    await link('property_has_sales_history', 'property', name)
    if (['DC', 'PB'].includes(t.code)) continue
    const deed = 'deed_' + t.i
    await emit(
      'deed',
      {
        book: t.book,
        page: t.page,
        deed_type: {
          WD: 'Warranty Deed',
          QC: 'Quitclaim Deed',
          TD: 'Tax Deed',
          SW: 'Special Warranty Deed',
        }[t.code],
      },
      deed,
    )
    await link('sales_history_has_deed', name, deed)
    await link('deed_has_file', deed, 'file')
  }
  // Names in this file are surname first. Never expand a shared surname, trustee
  // shorthand or a truncated second name into a new party.
  const parties = new Map()
  async function party(raw) {
    const name = clean(raw)
    if (
      !name ||
      /\b(?:REDACTED|EXEMPT|CONFIDENTIAL|UNKNOWN|TRUST|TRUSTEE|TR|TRS|FBO|CUSTODIAN|ESTATE|ET AL|WITHHELD)\b|\//.test(
        name,
      )
    )
      return
    if (parties.has(name)) return parties.get(name)
    let kind, value
    if (
      /\b(?:LLC|INC|LTD|LLP|CORP|CORPORATION|LP)\.?$/.test(name) &&
      !/(?:LLC|INC|LP|CORP)\.? (?:AND|\+|&)/.test(name) &&
      (!name.includes('+') || /^[A-Z] \+ [A-Z] [A-Z ]+ (?:LLC|INC|CORP)$/.test(name))
    ) {
      kind = 'company'
      value = { name, sunbiz_document_number: null }
    } else if (
      /^[A-Z]{2,} [A-Z]{2,}(?: [A-Z]+)?$/.test(name) &&
      name.length < 30 &&
      !/\b(?:JR|SR|II|III|IV|AND|OR|AS|CO|COMPANY|BANK|HOLDINGS|INVESTMENTS|ENTERPRISES|FAMILY|COUNTY|BOARD|LAND|REALTY|PROPERTIES|TRANSPORTATION|DEPARTMENT|STATE|CITY|GOVERNMENT|FLORIDA|LLC|LTD|INC|CORP|LP|HOMES|DEVELOPMENT|CHURCH|ASSOCIATION|MANAGEMENT|DISTRICT|FOUNDATION|GROUP|SCHOOL|AUTHORITY|UNITED|STATES|REVOCABLE|HEIRS)\b/.test(
        name,
      )
    ) {
      const [last_name, first_name, middle_name] = name
        .split(' ')
        .map((w) => w[0] + w.slice(1).toLowerCase())
      kind = 'person'
      value = {
        first_name,
        last_name,
        middle_name: middle_name || null,
        prefix_name: null,
        suffix_name: null,
        birth_date: null,
        us_citizenship_status: null,
        veteran_status: null,
      }
    } else return
    const key = kind + '_' + (parties.size + 1)
    await emit(kind, value, key)
    const result = { kind, key }
    parties.set(name, result)
    return result
  }
  const first = clean(r.OwnerName1),
    second = clean(r.OwnerName2)
  const names = first.endsWith('+') && second ? [first.slice(0, -1), second] : second ? [] : [first]
  const owners = []
  for (const raw of new Set(names)) {
    const owner = await party(raw)
    if (!owner) continue
    owners.push(owner)
    await link(owner.kind + '_has_property', owner.key, 'property')
  }
  if (owners.length) {
    const zip = clean(r.MailingAddrZipcode).match(/^(\d{5})(?:-(\d{4})?)?$/)
    const state = upper(r.MailingAddrState)
    let mail
    if (zip && state === 'FL' && !clean(r.MailingAddrCountry)) {
      try {
        const road = upper(r.MailingAddrLine1).match(/^([1-9]\d*) US (\d+) (N|E|S|W)$/)
        if (
          road &&
          !clean(r.MailingAddrLine2) &&
          /^3[2-4]\d{3}$/.test(zip[1]) &&
          /^[A-Z ]{2,}$/.test(upper(r.MailingAddrCity)) &&
          !/UNKNOWN|REDACTED|NONE|EXEMPT|WITHHELD|CONFIDENTIAL|TBD|MISSING|^NA$/.test(
            upper(r.MailingAddrCity),
          )
        ) {
          mail = {
            street_number: road[1],
            street_pre_directional_text: null,
            street_name: 'US',
            street_suffix_type: null,
            street_post_directional_text: road[3],
            unit_identifier: null,
            route_number: road[2],
            city_name: upper(r.MailingAddrCity),
            postal_code: zip[1],
            state_code: state,
            country_code: 'US',
          }
        } else
          mail = address(
            upper(r.MailingAddrLine1).replace(/ TERR$/, ' TER'),
            r.MailingAddrLine2,
            r.MailingAddrCity,
            zip[1],
            state,
          )
        mail.plus_four_postal_code = zip[2] || null
      } catch {
        /* Unstructured mailing address. Never substitute a situs. */
      }
    }
    if (mail) {
      await emit('normalized_address', mail, 'normalized_address_mail')
      for (const owner of owners)
        await link(owner.kind + '_has_mailing_address', owner.key, 'normalized_address_mail')
    }
  }
  for (const { i } of transfers) {
    for (const raw of new Set([clean(r['SaleGrantor' + i]), clean(r['SaleGrantee' + i])])) {
      const person = await party(raw)
      if (person) await link('sales_history_has_' + person.kind, 'sales_history_' + i, person.key)
    }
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
