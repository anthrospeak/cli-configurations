const tidy = (value) =>
  String(value ?? '')
    .replace(/\s+/g, ' ')
    .trim()
const upper = (value) => tidy(value).toUpperCase()
const parcelKey = (value) => tidy(value).replace(/[ .]/g, '')
function street(value) {
  const tokens = upper(value).replace(/\./g, '').split(' ')
  const cardinal = { NORTH: 'N', SOUTH: 'S', EAST: 'E', WEST: 'W' }
  if (tokens.length > 3 && cardinal[tokens.at(-1)])
    tokens[tokens.length - 1] = cardinal[tokens.at(-1)]
  const street_number = tokens.shift()
  const direction = /^(N|S|E|W|NE|SE|NW|SW)$/
  const post = direction.test(tokens.at(-1)) ? tokens.pop() : null
  const pre = direction.test(tokens[0]) && tokens.length > 2 ? tokens.shift() : null
  const names = {
    AVENUE: 'AVE',
    GROVE: 'GRV',
    CIRCLE: 'CIR',
    COURT: 'CT',
    DRIVE: 'DR',
    STREET: 'ST',
    LANE: 'LN',
    ROAD: 'RD',
    BOULEVARD: 'BLVD',
    PLACE: 'PL',
    PARKWAY: 'PKWY',
    TRAIL: 'TRL',
    HIGHWAY: 'HWY',
    TERRACE: 'TER',
  }
  let suffix = names[tokens.at(-1)] || tokens.at(-1)
  if (
    tokens.length > 1 &&
    /^(AVE|CIR|CT|DR|ST|LN|RD|BLVD|PL|PKWY|TRL|HWY|TER|WAY|TRCE|PT|CV|LOOP|PASS|PATH|RDG|RUN|GLN|SQ|BND|GRV|XING)$/.test(
      suffix,
    )
  )
    tokens.pop()
  else suffix = null
  if (
    !/^[1-9]\d{0,5}[A-Z]?$/.test(street_number) ||
    /^9{5,}/.test(street_number) ||
    /\b(?:PLACEHOLDER|MISSING|UNLOCATED|NONAME|NO SITE|TBA|VARIOUS|UNNUMBERED|NOT APPLICABLE|NOT FOUND|NOT KNOWN|UNLISTED|ADDRESS|NO SITUS|UNKNOWN|UNASSIGNED|DUMMY|SAMPLE)\b/.test(
      tokens.join(' '),
    ) ||
    !tokens.length ||
    !suffix ||
    !/^[A-Z0-9][A-Z0-9 '-]*$/.test(tokens.join(' ')) ||
    /\b(?:NW|NE|SE|SW|N|W|E|S|UNK|BLDG|LOT|TRLR|INVALID|REDACTED|PENDING|CONFIDENTIAL|MULTIPLE|UNDEFINED|NOT ASSIGNED|TEST)\b|^X+$/.test(
      tokens.join(' '),
    ) ||
    /[;,&/]|\bP\.?O\.? BOX\b/i.test(value) ||
    !/[A-Z]/.test(tokens.join(' ')) ||
    /\b(UNKNOWN|UNASSIGNED|VACANT|TBD|NONE|NULL|NA|N\/A|NO ADDRESS|NO SITUS|NOT AVAILABLE|UNDETERMINED|UNNAMED|UNADDRESSED|NO NAME|NOT ASSIGNED|NO STREET|ADDRESS PENDING|UNAVAILABLE)\b/.test(
      upper(value),
    ) ||
    /#|\b(APT|STE|SUITE|UNIT|BLDG)\b/i.test(value)
  )
    throw invalidSourceRecord;
  return {
    street_number,
    street_name: tokens.join(' '),
    street_suffix_type: suffix ? suffix[0] + suffix.slice(1).toLowerCase() : null,
    street_pre_directional_text: pre,
    street_post_directional_text: post,
  }
}
function situs(card) {
  const city = upper(card.PropCity)
  const zip = /^(\d{5})(?:-?(\d{4}))?$/.exec(tidy(card.PropZip))
  if (
    upper(card.PropState) !== 'AL' ||
    (tidy(card.PropZip) && !zip) ||
    (zip && !/^35[01678]\d\d$/.test(zip[1])) ||
    (city &&
      (!/^[A-Z][A-Z '-]+$/.test(city) ||
        /^(UNKNOWN|NONE|NULL|NA|N A|UNASSIGNED|NOT AVAILABLE|TBD|UNK|INVALID|UNAVAILABLE|PENDING|REDACTED|X+)$/.test(
          city,
        )))
  )
    throw Error('Invalid property locality')
  let line = upper(card.PropAddr1)
  const unit = /(?:^|\s)(?:APT\.?|UNIT|STE\.?|SUITE|#)\s*#?([A-Z0-9-]+)$/
  const inline = unit.exec(line)
  const second = upper(card.PropAddr2)
  const other = unit.exec(second)
  if ((second && (!other || other.index !== 0)) || (inline && other && inline[1] !== other[1]))
    throw Error('Ambiguous property unit')
  if (inline) line = line.slice(0, inline.index)
  const unit_identifier = inline?.[1] || other?.[1] || null
  if (
    unit_identifier &&
    (!/^[A-Z0-9]+(?:-[A-Z0-9]+)*$/.test(unit_identifier) ||
      /^(0+|NONE|NA|TBD|UNKNOWN|NULL|INVALID|UNK|UNASSIGNED|REDACTED|CONFIDENTIAL|PENDING)$/.test(
        unit_identifier,
      ))
  )
    throw Error('Invalid property unit')
  const legal = upper(card.MetesBounds)
  if (
    (tidy(card.CondoName) ||
      Number(card.CondoUnits) > 0 ||
      /\bCONDO(?:S|MINIUMS?)?\b/.test(legal)) &&
    (!unit_identifier ||
      [...legal.matchAll(/\b(?:UNIT|APT|SUITE) #?([A-Z0-9-]+)/g)].some(
        (m) => m[1] !== unit_identifier,
      ))
  )
    throw invalidSourceRecord;
  return {
    ...street(line.replace(/,$/, '')),
    unit_identifier,
    city_name: city || null,
    state_code: upper(card.PropState),
    postal_code: zip?.[1] || null,
    plus_four_postal_code: zip?.[2] && zip[2] !== '0000' ? zip[2] : null,
    county_name: 'Morgan',
    country_code: 'US',
    route_number: null,
  }
}
async function assessment({ input, readCapture, writeJson, writeRelationship }) {
  const captures = input.captures.captures
  if (new Set(captures.map((c) => c.name)).size !== captures.length)
    throw invalidSourceRecord;
  const used = new Set()
  const req = (name) => captures.find((c) => c.name === name)?.request
  const parcelno = req('years')?.json?.parcelno
  if (
    typeof parcelno !== 'string' ||
    parcelKey(parcelno) === '0000000000000000' ||
    !/^\d{2} \d{2} \d{2} \d \d{3} \d{3}\.\d{3}$/.test(parcelno) ||
    req('years').json.proptype !== 'RP'
  )
    throw invalidSourceRecord;
  const id = parcelKey(parcelno)
  const host = 'https://prodexpress.capturecama.com'
  async function rows(name, method, year, building) {
    used.add(name)
    const request = req(name),
      body = request?.json
    const records = JSON.parse(await readCapture(name))
    if (
      request?.url !== host + '/Get' + method ||
      request.method !== 'POST' ||
      Object.keys(request).sort().join() !== 'headers,json,method,url' ||
      Object.keys(request.headers).join() !== 'content-type' ||
      request.headers['content-type'] !== 'application/json' ||
      body?.parcelno !== parcelno ||
      body.tenantUrl !== 'https://morgan.capturecama.com' ||
      body.expressUrl !== host ||
      body.reserved !== '' ||
      Object.keys(body).sort().join() !==
        [
          'tenantUrl',
          'expressUrl',
          'parcelno',
          'reserved',
          ...(name === 'years' ? ['proptype'] : []),
          ...(year != null || name === 'payments' ? ['recordyear'] : []),
          ...(building ? ['bldgid'] : []),
          ...(method === 'TaxDetail' ? ['receiptnum'] : []),
        ]
          .sort()
          .join() ||
      (year != null && body.recordyear !== year) ||
      (building && body.bldgid !== building.Id) ||
      !Array.isArray(records) ||
      records.some(
        (r) =>
          (name !== 'years' && !r.ParcelNo && !r.ParcelNum) ||
          [r.ParcelNo, r.ParcelNum].some(
            (v) => v != null && (typeof v !== 'string' || v.trim() !== parcelno),
          ) ||
          (year != null && r.RecordYear !== year) ||
          (building &&
            (r.BldgNo !== building.BldgNo ||
              [r.BuildingId, r.BldgId].some((v) => v != null && v !== building.Id))),
      )
    )
      throw invalidSourceRecord;
    return records
  }
  const years = await rows('years', 'ParcelSpecificSearchYears')
  const values = years.map((r) => r.RecordYear)
  if (
    !values.length ||
    values.some((y) => !Number.isInteger(y) || y < 1900) ||
    new Set(values).size !== values.length
  )
    throw Error('Missing or ambiguous assessment years')
  const year = Math.max(...values)
  const cards = await rows('current', 'ParcelDetail', year)
  if (cards.length !== 1) throw Error('Missing or duplicate current parcel')
  const current = cards[0],
    address = situs(current)
  const link = (type, from, to) =>
    writeRelationship({ type, from, to, name: 'rel_' + from + '_to_' + to })
  const source = (name) => 'source_http_request_' + name.replace(/-/g, '_')
  for (const { name, request } of captures) {
    await writeJson(source(name), request)
    if (!input.capture_documents?.[name]) throw Error('Missing document')
    await link(
      'source_http_request_has_source_document',
      source(name),
      input.capture_documents[name],
    )
  }
  async function emit(type, name, fields, ...sources) {
    await writeJson(name, fields)
    for (const n of sources) await link(type + '_has_source_http_request', name, source(n))
  }
  await emit('normalized_address', 'normalized_address', address, 'current')
  async function property(extra = {}, ...sources) {
    const legal = tidy(current.MetesBounds)
    await emit(
      'property',
      'property',
      {
        parcel_identifier: id,
        property_type: 'LandParcel',
        property_legal_description_text: legal || null,
        subdivision: tidy(current.SubDiv1) || undefined,
        ...extra,
      },
      'current',
      ...sources,
    )
    await link('property_has_address', 'property', 'normalized_address')
    const field = (v) => (tidy(v) && !/^0+(\.0+)?$/.test(tidy(v)) ? tidy(v) : null)
    const printedLot = /^LOT\s+([0-9]+[A-Z]?)(?=\s|$)/i.exec(legal)?.[1]
    if (printedLot && field(current.Lot1) && printedLot !== field(current.Lot1))
      throw Error('Conflicting lot')
    const lot =
      /\bLOTS\s+([\dA-Z]+\s*&\s*[\dA-Z]+)/i.exec(legal)?.[1] ||
      [field(current.Lot1), field(current.Lot2)].filter(Boolean).join(' & ') ||
      printedLot ||
      null
    await emit(
      'location',
      'location',
      {
        lot,
        block: field(current.Block1) || /\bBLK (\w+)/.exec(legal)?.[1] || null,
        section: field(current.Sec1),
        township: field(current.Township1),
        range: field(current.Range1),
      },
      'current',
    )
    await link('property_has_location', 'property', 'location')
  }
  function complete() {
    if (used.size !== captures.length) throw invalidSourceRecord;
  }
  return { id, req, emit, link, rows, year, years, current, address, property, complete }
}
async function transfers(c) {
  const deeds = await c.rows('deeds', 'DeedDetail')
  if (!deeds.length) throw Error('No sale history')
  if (
    new Set(deeds.map((d) => d.Id)).size !== deeds.length ||
    deeds.some((d) => !Number.isSafeInteger(d.Id))
  )
    throw invalidSourceRecord;
  deeds.sort((a, b) => b.SaleDate.localeCompare(a.SaleDate))
  for (const [i, d] of deeds.entries()) {
    if (
      typeof d.SaleDate !== 'string' ||
      !/^\d{4}-\d\d-\d\d(?:T00:00:00(?:\.000)?Z)?$/.test(d.SaleDate)
    )
      throw Error('Invalid sale date')
    if ([d.DBook, d.DPage].some((v) => v != null && typeof v !== 'string'))
      throw Error('Invalid deed reference type')
    if (d.InstrNum != null && typeof d.InstrNum !== 'string') throw Error('Invalid instrument type')
    if (d.SalePrice != null && (!Number.isFinite(d.SalePrice) || d.SalePrice < 0))
      throw Error('Invalid sale price')
    const date = d.SaleDate.slice(0, 10)
    if (
      /^(?:1899-12-30|1900-01-01|0000-|0001-)/.test(date) ||
      !/^\d{4}-\d\d-\d\d$/.test(date) ||
      new Date(date).toISOString().slice(0, 10) !== date
    )
      throw invalidSourceRecord;
    const sale = 'sales_history_' + i
    await c.emit(
      'sales_history',
      sale,
      {
        ownership_transfer_date: date,
        purchase_price_amount:
          d.SalePrice > 0 &&
          d.IsFullDeed === 1 &&
          !(
            d.NumParcels > 1 ||
            d.MultiParcel ||
            d.ParcelCount > 1 ||
            d.multi_parcel ||
            d.parcel_count > 1 ||
            d.Parcels?.length > 1 ||
            d.IsMultiParcel ||
            d.IsMultiParcelSale ||
            d.NumberOfParcels > 1 ||
            /\b(?:MULTI[ -]?PARCEL|MULTIPLE PARCELS|(?:[2-9]|[1-9]\d+) PARCELS|OTHER PARCELS)\b/i.test(
              JSON.stringify(d),
            )
          )
            ? d.SalePrice
            : undefined,
      },
      'deeds',
    )
    // The Sales History schema allows one primary transfer link.
    if (i === 0) {
      await c.link('property_has_sales_history', 'property', sale)
      await c.link('sales_history_has_file', sale, 'file')
    }
    const instrument = tidy(d.InstrNum).replace(/^(?:[A-Z]*0+-)?0+$/, '')
    const book = tidy(d.DBook),
      page = tidy(d.DPage)
    if (
      instrument &&
      book &&
      page &&
      (book === 'I'
        ? page !== instrument
        : instrument !== book + '-' + page &&
          !(
            instrument.startsWith(book + '-' + page + '-') &&
            /^[1-9]\d*$/.test(instrument.slice(book.length + page.length + 2))
          ))
    )
      throw invalidSourceRecord;
    if (d.DeedUrl && book && page && d.DeedUrl !== '%3A%22' + book + page + '%22')
      throw Error('Conflicting reference')
  }
}

async function mapPreparedRecord(ctx) {
  const c = await assessment(ctx)
  await c.property()
  await c.emit(
    'file',
    'file',
    { name: 'Morgan County deeds ' + c.id, original_url: c.req('deeds').url },
    'deeds',
  )
  await c.link('property_has_file', 'property', 'file')
  await transfers(c)
  c.complete()
}

const invalidSourceRecord = Symbol("invalidSourceRecord")


async function transformReport(context) {
  const archive = context.input?.captures
  if (!Array.isArray(archive?.captures)) return context.block('UNSUPPORTED_CAPTURE_FORMAT')
  if (!archive.captures.length) return context.reject('MISSING_CAPTURE')
  if (archive.captures.some(c => !c?.name || !c.request) ||
      new Set(archive.captures.map(c => c.name)).size !== archive.captures.length) {
    return context.reject('INVALID_CAPTURE_METADATA')
  }
  // Other consumers use these captures from the same unchanged source archive.
  const other = new Set(["appendage-#","buildings","charges-#","constunits-#","extfeature-#","land","misc"])
  const captures = archive.captures.filter(capture => !other.has(capture.name.replace(/\d+/g, '#')))
  if (!captures.length) return context.reject('MISSING_REQUIRED_CAPTURE')
  const input = { ...context.input, captures: { ...archive, captures } }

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

// Read only this report's captures. Keep original request objects and map
// each local name back to the actual embedded document in the shared ZIP.
export async function handler(context) {
  const archive = context.input?.captures
  if (!Array.isArray(archive?.captures)) return context.block('UNSUPPORTED_CAPTURE_FORMAT')
  const captures = [], names = new Map(), documents = Object.create(null)
  for (const item of archive.captures) {
    const parts = /^([cst]+)-(.+)$/.exec(item?.name)
    if (!parts || !item.request) return context.reject('INVALID_CAPTURE_METADATA')
    if (!parts[1].includes('c')) continue
    const name = parts[2]
    if (names.has(name)) return context.reject('DUPLICATE_CAPTURE')
    names.set(name, item.name)
    documents[name] = context.input.capture_documents?.[item.name]
    captures.push({ ...item, name })
  }
  if (!captures.length) return context.reject('MISSING_REPORT')
  function resolve(name) {
    if (!names.has(name)) throw Error('UNKNOWN_CAPTURE')
    return names.get(name)
  }
  return transformReport({
    ...context,
    input: { ...context.input, capture_documents: documents, captures: { ...archive, captures } },
    readCapture: name => context.readCapture(resolve(name)),
    readCaptureBytes: name => context.readCaptureBytes(resolve(name)),
  })
}
