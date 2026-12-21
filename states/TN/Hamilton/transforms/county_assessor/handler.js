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

const host = 'https://assessor.hamiltontn.gov'
const valid = /^\d{3}[A-Z]? [A-Z]? \d{3}(?:\.\d{2})?$/
function card(html, id) {
  const text = clean(
    html
      .replace(/<!--[\s\S]*?-->/g, ' ')
      .replace(/<[^>]+>/g, ' ')
      .replace(/&#xA0;|&nbsp;/gi, ' ')
      .replace(/&amp;/g, '&')
      .replace(/&#x27;/gi, "'"),
  )
  const fields =
    /CARD 1 OF (\d+) LOCATION (.+?) PROPERTY ACCOUNT NUMBER (\d+) PARCEL ID (.+?) PROPERTY TYPE /.exec(text)
  if (
    !valid.test(id) ||
    !fields ||
    fields[4] !== clean(id) ||
    !html.includes('href="/reports/Sales/' + fields[4] + '/1/0/0/0"')
  )
    throw invalidSourceRecord;
  return {
    address: site(fields[2]),
    street: fields[2],
    account: fields[3],
    count: +fields[1],
    text,
    report: host + '/reports/Sales/' + encodeURIComponent(fields[4]) + '/1/0/0/0',
  }
}
async function mapPreparedRecord({ input, readCapture, ocr, writeJson, writeRelationship }) {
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

  const m = /^https:\/\/assessor\.hamiltontn\.gov\/card\/(\d{3}[A-Z]?)_([A-Z]_)?(\d{3}(?:\.\d{2})?)$/.exec(
    requests.card?.url,
  )
  if (!m || caps.length !== 2 || caps.some((c) => c.request.multiValueQueryString))
    throw Error('Invalid assessor request')
  const id = [m[1], m[2]?.[0] || '', m[3]].join(' ')
  const c = card(await readCapture('card'), id)
  if (requests.report?.url !== c.report) throw Error('Incorrect assessor sales link')
  const html = await readCapture('report')
  const pdf = /<iframe src="data:application\/pdf;base64,(JVBER[A-Za-z0-9+/=]+)"/.exec(
    html.replace(/&#x2B;/gi, '+'),
  )?.[1]
  if (!pdf) throw Error('Missing embedded sales report')
  const pages = ocr(Buffer.from(pdf, 'base64'), { engines: true })
  if (pages.length !== 1) throw Error('Expected a single sales table')
  function iso(md) {
    const [month, day, y] = md.split('/')
    const date = y + '-' + month.padStart(2, '0') + '-' + day.padStart(2, '0')
    if (
      date <= '1900-01-01' ||
      new Date(date).toISOString().slice(0, 10) !== date ||
      Date.parse(date) > Date.now()
    )
      throw invalidSourceRecord;
    return date
  }
  function parse(text) {
    const lines = text.split(/\r?\n/).map(clean).filter(Boolean)
    const header = lines.findIndex((v) => v.startsWith('SALE DATE SALE PRICE LEGAL REFERENCE GRANTOR NAME'))
    const title = lines
      .slice(0, header)
      .join(' ')
      .replace(/\/(?= SALES$)/, '')
    if (
      header < 1 ||
      title !==
        'PROPERTY LOCATION ' +
          c.street +
          ' ACCOUNT NUMBER ' +
          c.account +
          ' PARCEL ID ' +
          clean(id) +
          ' SALES'
    )
      throw invalidSourceRecord;
    const rows = []
    for (const line of lines.slice(header + 1)) {
      const row = /^(\d{2}\/\d{2}\/\d{4}) \$([\d,]+) (\d+)[ -](\d+)(?!\d)(.*)$/.exec(line)
      if (!row) throw invalidSourceRecord;
      const day = iso(row[1]),
        book = row[3],
        page = row[4]
      if (rows.some((x) => x.day <= day || (x.book === book && x.page === page)))
        throw invalidSourceRecord;
      rows.push({ day, price: row[2], book, page, party: row[5].trim().replace(/(?:^| )RESIDENTIAL$/, '') })
    }
    return rows
  }
  const readings = Object.values(pages[0]).filter(Boolean).map(parse)
  const rows = readings[0]
  const core = (arr) => JSON.stringify(arr.map(({ day, price, book, page }) => [day, price, book, page]))
  if (!rows?.length || readings.some((arr) => core(arr) !== core(rows)))
    throw invalidSourceRecord;
  const first =
    /CURRENT PROPERTY SALES INFORMATION SALE DATE (\d+\/\d+\/\d{4}) LEGAL REFERENCE (\d+)[ -](\d+) SALE PRICE \$([\d,]+) GRANTOR/.exec(
      c.text,
    )
  if (
    !first ||
    iso(first[1]) !== rows[0].day ||
    first[2] !== rows[0].book ||
    first[3] !== rows[0].page ||
    first[4] !== rows[0].price
  )
    throw invalidSourceRecord;
  const legal = /FOR COMPLETE LEGAL, SEE RECORDED DEED\.\) (.+?) PROPERTY IMAGES/.exec(c.text)?.[1] || null
  const property = {
    parcel_identifier: id,
    property_type: 'LandParcel',
    property_legal_description_text: legal,
  }
  const desc =
    /CLASSIFIED AS (.+?) WITH A\(N\) (.+?) STYLE STRUCTURE ON THIS CARD, BUILT ABOUT (\d+) , WITH (\d+) SQUARE FEET/.exec(
      c.text,
    )
  if (!desc) throw Error('Missing assessor narrative')
  if (desc[1] === 'RESIDENTIAL') property.property_usage_type = 'Residential'
  if (Number(desc[3]) > 0 && Number(desc[4]) > 0) property.build_status = 'Improved'
  // A multi-card account need not have a single dwelling type or vintage.
  if (c.count === 1) {
    if (desc[2] === 'SINGLE - FAMILY RESIDENCE') property.property_type = 'SingleFamily'
    if (desc[2] === 'MANUFACTURED HOME') property.property_type = 'ManufacturedHome'
    if (+desc[3] >= 1700 && +desc[3] <= new Date().getUTCFullYear())
      property.property_structure_built_year = +desc[3]
  }
  const lot = /^LT (\d+[A-Z]?)\b/.exec(legal)?.[1] ?? null
  const sub = /^LT \d+[A-Z]? (.+?) (?:SUB )?PB\s*\d/.exec(legal)
  if (sub && !/\b(?:BLK|SEC|PT|LTS|TRACT)\b/.test(sub[1])) property.subdivision = sub[1]
  const main = (type, value) => emit(type, value, type, 'card')
  await main('property', property)
  await emit('normalized_address', c.address, 'normalized_address', 'card', 'report')
  await link('property_has_address', 'property', 'normalized_address')
  await main('location', { lot, block: null, township: null, range: null, section: null })
  await link('property_has_location', 'property', 'location')
  for (const ref of ['card', 'report']) {
    const file = 'file_' + ref
    await emit(
      'file',
      {
        name:
          'Hamilton County assessor ' + (ref === 'card' ? 'property card ' : 'sales report ') + clean(id),
        original_url: requests[ref].url,
      },
      file,
      ref,
    )
    await link('property_has_file', 'property', file)
  }
  // A deed-level consideration is not evidence of allocation to just this parcel.
  for (const [i, s] of rows.entries()) {
    const key = 'sales_history_' + i
    await emit(
      'sales_history',
      { ownership_transfer_date: s.day },
      key,
      'report',
      ...(i === 0 ? ['card'] : []),
    )
    await link('property_has_sales_history', 'property', key)
    const ref = 'deed_' + i
    await emit('deed', { book: s.book, page: s.page }, ref, 'report')
    await link('sales_history_has_deed', key, ref)
    await link('deed_has_file', ref, 'file_report')
    if (readings.length >= 2 && readings.every((r) => r[i].party === s.party)) {
      const person = individual(s.party)
      if (person) {
        const personKey = 'person_grantor_' + i
        await emit('person', person, personKey, 'report')
        await link('sales_history_has_person', key, personKey)
      }
    }
  }
  function individual(raw) {
    if (
      !/^[A-Z][A-Z'-]+ [A-Z][A-Z'-]+ [A-Z]$/.test(raw) ||
      bad.test(raw) ||
      /\b(?:TRUST|LLC|BANK|ESTATE|INC|CITY|COUNTY|FAMILY|HOMES|COMPANY|CHURCH)\b/.test(raw)
    )
      return
    const [last_name, first_name, middle_name] = raw
      .toLowerCase()
      .replace(/\b[a-z]/g, (a) => a.toUpperCase())
      .split(' ')
    return {
      last_name,
      first_name,
      middle_name,
      suffix_name: null,
      prefix_name: null,
      birth_date: null,
      us_citizenship_status: null,
      veteran_status: null,
    }
  }
  const owner =
    /CURRENT PROPERTY MAILING ADDRESS OWNER (.+?) CITY (.+?) STATE ([A-Z]{2}) ADDRESS (.+?) ZIP (\d{5}) CURRENT PROPERTY SALES/.exec(
      c.text,
    )
  const person = owner && individual(owner[1])
  if (person) {
    await main('person', person)
    await link('person_has_property', 'person', 'property')
    let mail
    try {
      mail = site(owner[4])
    } catch {}
    if (mail && !bad.test(owner[2]) && !/^(00000|99999)$/.test(owner[5])) {
      delete mail.county_name
      Object.assign(mail, { city_name: owner[2], state_code: owner[3], postal_code: owner[5] })
      await emit('normalized_address', mail, 'normalized_address_mail', 'card')
      await link('person_has_mailing_address', 'person', 'normalized_address_mail')
    }
  }
  await main('parcel', { parcel_identifier: id })
  await link('property_has_parcel', 'property', 'parcel')
  const acres = Number(/LAND AREA OF THIS PROPERTY IS \(([\d.]+) ACRES\)/.exec(c.text)?.[1])
  if (Number.isFinite(acres) && acres > 0) {
    await main('lot', {
      lot_size_acre: acres,
      lot_type: acres > 0.25 ? 'GreaterThanOneQuarterAcre' : 'LessThanOrEqualToOneQuarterAcre',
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
