const layer =
  'https://services5.arcgis.com/74bZbbuf05Ctvbzv/arcgis/rest/services/Chattanooga_Parcels/FeatureServer/0/query'
const clean = (x) =>
  String(x ?? '')
    .trim()
    .toUpperCase()
    .replace(/\s+/g, ' ')
const suffix = {
  RD: 'Rd',
  ROAD: 'Rd',
  DRIVE: 'Dr',
  DR: 'Dr',
  ST: 'St',
  STREET: 'St',
  LN: 'Ln',
  LANE: 'Ln',
  WAY: 'Way',
  BLVD: 'Blvd',
  AVE: 'Ave',
  AV: 'Ave',
  AVENUE: 'Ave',
  CT: 'Ct',
  COURT: 'Ct',
  CIR: 'Cir',
  CIRCLE: 'Cir',
  PL: 'Pl',
  PLACE: 'Pl',
  TRL: 'Trl',
  TRAIL: 'Trl',
  TER: 'Ter',
  TERRACE: 'Ter',
  PKWY: 'Pkwy',
  PARKWAY: 'Pkwy',
  HWY: 'Hwy',
  HIGHWAY: 'Hwy',
  PIKE: 'Pike',
  LOOP: 'Loop',
  XING: 'Xing',
  CV: 'Cv',
  PT: 'Pt',
  TRCE: 'Trce',
  RUN: 'Run',
  PATH: 'Path',
  SQ: 'Sq',
  WALK: 'Walk',
  RDG: 'Rdg',
  BND: 'Bnd',
}
const bad =
  /\b(?:UNAVAILABLE|UNADDRESSED|UNASSIGNED|UNKNOWN|UNK|UNNAMED|NONE|NULL|N\/?A|TBD|TBA|PENDING|TEST|PLACEHOLDER|VACANT|NOT (?:ASSIGNED|AVAILABLE)|NO ADDRESS|INVALID|UNDEFINED|UNDETERMINED)\b/
function site(value) {
  const raw = clean(value)
  const m =
    /^([1-9]\d*[A-Z]?) ([A-Z0-9][A-Z0-9 '-]*?)(?: (?:UNIT |APT |STE |SUITE |# ?)([A-Z0-9-]+)| (\d+[A-Z]?))?$/.exec(
      raw,
    )
  if (!m || bad.test(raw)) throw Error('Missing or invalid property address')
  const parts = m[2].split(' '),
    unit = m[3] || m[4] || null
  const dir = /^(?:N|S|W|E|NE|NW|SE|SW)$/
  const post = parts.length > 2 && dir.test(parts.at(-1)) ? parts.pop() : null
  const type = suffix[parts.pop()]
  const pre = parts.length > 1 && dir.test(parts[0]) ? parts.shift() : null
  const name = parts.join(' ')
  if (
    !type ||
    !/[A-Z]/.test(name) ||
    /\b(?:UNIT|APT|STE|SUITE|BOX|BLDG|LOT|AND|OR|\d+)\b/.test(name) ||
    parts.some((p) => dir.test(p)) ||
    (unit && !/^(?!0+$)[A-Z0-9]+(?:-[A-Z0-9]+)?$/.test(unit))
  )
    throw invalidSourceRecord;
  return {
    country_code: 'US',
    state_code: 'TN',
    county_name: 'Hamilton',
    city_name: null,
    postal_code: null,
    plus_four_postal_code: null,
    street_number: m[1],
    street_name: name,
    street_suffix_type: type,
    street_pre_directional_text: pre,
    street_post_directional_text: post,
    unit_identifier: unit,
    route_number: null,
  }
}

const pattern = /^(\d{3}[A-Z]?) ([A-Z]?) (\d{3})(?:\.(\d{2}))?$/
function parcel(data, id) {
  const m = pattern.exec(id)
  if (!m || data.error || data.exceededTransferLimit || data.features?.length !== 1)
    throw invalidSourceRecord;
  const a = data.features[0].attributes
  const gis = '033' + m[1].padEnd(5) + m[2].padEnd(2) + m[3] + (m[4] || '00')
  if (
    a.TAX_MAP_NO !== id ||
    a.GISLINK !== gis ||
    a.PBA_NUM !== gis + 'P000' ||
    a.MAP !== m[1] ||
    clean(a.GROUP_) !== m[2] ||
    a.PARCEL !== id.split(' ').at(-1)
  )
    throw invalidSourceRecord;
  const address = site(a.ADDRESS)
  if (
    clean(a.ADDRESS) !== clean([a.STNUM, a.DIRPFX, a.STNAME, a.TYPESFX].join(' ')) ||
    !clean(a.STNAME) ||
    address.street_number !== a.STNUM ||
    address.street_name !== clean(a.STNAME) ||
    address.street_suffix_type !== suffix[clean(a.TYPESFX)] ||
    (address.street_pre_directional_text || '') !== clean(a.DIRPFX)
  )
    throw invalidSourceRecord;
  return a
}
function sales(a) {
  const result = []
  for (let i = 1; i <= 4; i++) {
    const key = 'SALE' + i,
      date = a[key + 'DATE'],
      price = a[key + 'CONSD'],
      book = clean(a[key + 'BOOK']),
      page = clean(a[key + 'PAGE'])
    if ((date == null || date === -2208988800000) && !price && !book && !page) continue
    if (
      !Number.isSafeInteger(date) ||
      date <= -2208988800000 ||
      date > Date.now() ||
      date % 86400000 !== 0 ||
      (price != null && (!Number.isFinite(price) || price < 0)) ||
      (book && !/^[A-Z0-9-]+$/.test(book)) ||
      (page && !/^[A-Z0-9-]+$/.test(page))
    )
      throw invalidSourceRecord;
    if (book && page && result.some((e) => e.book === book && e.page === page))
      throw Error('Duplicate transfer reference')
    result.push({
      key: key.toLowerCase(),
      day: new Date(date).toISOString().slice(0, 10),
      price,
      book,
      page,
    })
  }
  return result.sort((x, y) => y.day.localeCompare(x.day))
}
// Count only. No other parcel or party data is requested. One deed may appear in a different slot on each parcel.
function allocation(s) {
  if (!s.book || !s.page || !(s.price > 0)) return null
  return [1, 2, 3, 4]
    .map((n) => {
      const k = 'SALE' + n
      return (
        '(' +
        k +
        "BOOK='" +
        s.book +
        "' AND " +
        k +
        "PAGE='" +
        s.page +
        "') OR (" +
        k +
        "DATE=DATE '" +
        s.day +
        "' AND " +
        k +
        'CONSD=' +
        s.price +
        ')'
      )
    })
    .join(' OR ')
}
async function mapPreparedRecord({ input, readCapture, writeJson, writeRelationship }) {
  const caps = input.captures.captures
  const link = (type, from, to) => writeRelationship({ type, from, to, name: 'rel_' + from + '_' + to })
  const requests = {}
  for (const c of caps) {
    if (!input.capture_documents?.[c.name] || requests[c.name] || c.request.method !== 'GET')
      throw Error('Missing or invalid source capture')
    requests[c.name] = c.request
    const key = 'source_http_request_' + c.name
    await writeJson(key, c.request)
    await link('source_http_request_has_source_document', key, input.capture_documents[c.name])
  }
  async function emit(type, value, key = type, ...refs) {
    await writeJson(key, value)
    for (const ref of refs) await link(type + '_has_source_http_request', key, 'source_http_request_' + ref)
  }

  const req = requests.parcel,
    q = req?.multiValueQueryString
  const id = /^TAX_MAP_NO='([^']+)'$/.exec(q?.where?.[0])?.[1]
  if (
    !id ||
    req.url !== layer ||
    Object.keys(q).sort().join() !== 'f,outFields,returnGeometry,where' ||
    q.where.length !== 1 ||
    q.f.join() !== 'json' ||
    q.outFields.join() !== '*' ||
    q.returnGeometry.join() !== 'false'
  )
    throw invalidSourceRecord;
  const a = parcel(JSON.parse(await readCapture('parcel')), id)
  const history = sales(a)
  if (caps.length !== 1 + history.filter(allocation).length) throw Error('Incomplete Hamilton evidence')
  const legal = a.LEGALDESC1?.trim() || null
  const property = {
    parcel_identifier: id,
    property_type: 'LandParcel',
    property_legal_description_text: legal,
  }
  const usage = { RS: 'Residential', AG: 'Agricultural', CO: 'Commercial', IN: 'Industrial' }[
    clean(a.CURRENTUSE)
  ]
  if (usage) property.property_usage_type = usage
  if (a.BUILDVALUE > 0) property.build_status = 'Improved'
  if (clean(a.ZONE)) property.zoning = clean(a.ZONE)
  const lot = /^LT (\d+[A-Z]?)\b/.exec(clean(legal))?.[1] ?? null
  const sub = /^LT \d+[A-Z]? (.+?) (?:SUB )?PB\s*\d/.exec(clean(legal))
  if (sub && !/\b(?:BLK|SEC|PT|LTS|TRACT)\b/.test(sub[1])) property.subdivision = sub[1]
  const main = (type, value) => emit(type, value, type, 'parcel')
  await main('property', property)
  await main('normalized_address', site(a.ADDRESS))
  await link('property_has_address', 'property', 'normalized_address')
  await main('location', { lot, block: null, township: null, range: null, section: null })
  await link('property_has_location', 'property', 'location')
  await main('file', {
    name: 'Hamilton County parcel ' + id,
    original_url:
      layer +
      '?where=' +
      encodeURIComponent(q.where[0]).replace(/'/g, '%27') +
      '&outFields=%2A&returnGeometry=false&f=json',
  })
  await link('property_has_file', 'property', 'file')
  for (const [i, s] of history.entries()) {
    const sale = { ownership_transfer_date: s.day },
      where = allocation(s),
      key = 'sales_history_' + i
    if (where) {
      const r = requests[s.key],
        params = r?.multiValueQueryString
      if (
        r?.url !== layer ||
        Object.keys(params).sort().join() !== 'f,returnCountOnly,where' ||
        params.where?.length !== 1 ||
        params.where[0] !== where ||
        params.returnCountOnly.join() !== 'true' ||
        params.f.join() !== 'json'
      )
        throw Error('Conflicting allocation request')
      const c = JSON.parse(await readCapture(s.key))
      if (c.error || c.exceededTransferLimit || !Number.isSafeInteger(c.count) || c.count < 1)
        throw Error('Missing parcel count')
      if (c.count === 1 && !/\b(?:MULTI[ -]?PARCEL|GROUP SALE|BULK SALE|PACKAGE SALE)\b/.test(clean(legal)))
        sale.purchase_price_amount = s.price
    }
    await emit('sales_history', sale, key, 'parcel', ...(where ? [s.key] : []))
    await link('property_has_sales_history', 'property', key)
    if (s.book || s.page) {
      const ref = 'deed_' + i,
        deed = {}
      if (s.book) deed.book = s.book
      if (s.page) deed.page = s.page
      await emit('deed', deed, ref, 'parcel')
      await link('sales_history_has_deed', key, ref)
      await link('deed_has_file', ref, 'file')
    }
  }
  await main('parcel', { parcel_identifier: id })
  await link('property_has_parcel', 'property', 'parcel')
  if (Number.isFinite(a.CALCACRES) && a.CALCACRES > 0) {
    await main('lot', {
      lot_size_acre: a.CALCACRES,
      lot_type: a.CALCACRES > 0.25 ? 'GreaterThanOneQuarterAcre' : 'LessThanOrEqualToOneQuarterAcre',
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
    })
    await link('property_has_lot', 'property', 'lot')
  }
  // Only independently named owners. Never infer a co-owner's surname or role.
  const raw = clean(a.OWNERNAME1)
  if (
    raw &&
    !clean(a.OWNERNAME2) &&
    !bad.test(raw) &&
    !/(?:\bET ?AL|\b(?:TR|TRUST|ESTATE|HEIRS|C\/O|ET|AND|OR|FAMILY|TRUSTEE)\b)/.test(raw)
  ) {
    let owner
    if (/^[A-Z0-9 .'-]+ (?:LLC|INC|CORP|LP|LTD)\.?$/.test(raw))
      owner = ['company', { name: raw, sunbiz_document_number: null }]
    else if (
      /^[A-Z][A-Z'-]+ [A-Z][A-Z'-]+(?: [A-Z'-]+)?$/.test(raw) &&
      !/\b(?:LLC|INC|CITY|COUNTY|BANK|ENTERPRISES|ASSOCIATION|PROPERTIES|COMPANY|HOLDINGS|CHURCH|JR|SR|II|III|IV)\b/.test(
        raw,
      )
    ) {
      const [last_name, first_name, middle] = raw
        .toLowerCase()
        .replace(/\b[a-z]/g, (c) => c.toUpperCase())
        .split(' ')
      owner = [
        'person',
        {
          last_name,
          first_name,
          middle_name: middle || null,
          suffix_name: null,
          prefix_name: null,
          birth_date: null,
          us_citizenship_status: null,
          veteran_status: null,
        },
      ]
    }
    if (owner) {
      await main(...owner)
      await link(owner[0] + '_has_property', owner[0], 'property')
      let mail
      try {
        mail = site([a.MASTNUM, a.MADIRPFX, a.MASTNAME, a.MATYPESFX].join(' '))
      } catch {}
      const zip = /^(?!00000|99999)(\d{5})(?:-?(\d{4}))?$/.exec(clean(a.MAZIP))
      if (
        mail &&
        zip &&
        /^[A-Z]{2}$/.test(clean(a.MASTATE)) &&
        /^[A-Z][A-Z '-]+$/.test(clean(a.MACITY)) &&
        !bad.test(clean(a.MACITY)) &&
        !clean(a.MALINE2)
      ) {
        delete mail.county_name
        Object.assign(mail, {
          state_code: clean(a.MASTATE),
          city_name: clean(a.MACITY),
          postal_code: zip[1],
          plus_four_postal_code: zip[2] || null,
        })
        await emit('normalized_address', mail, 'normalized_address_mail', 'parcel')
        await link(owner[0] + '_has_mailing_address', owner[0], 'normalized_address_mail')
      }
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
