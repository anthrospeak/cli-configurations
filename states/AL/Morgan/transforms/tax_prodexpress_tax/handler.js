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
function situs(card, historical = false) {
  const city = upper(card.PropCity)
  const zip = /^(\d{5})(?:-?(\d{4}))?$/.exec(tidy(card.PropZip))
  if (
    ((!historical || tidy(card.PropState)) && upper(card.PropState) !== 'AL') ||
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
function assessmentValues(r) {
  return {
    property_building_amount: r.TotalBldgValue ?? null,
    property_land_amount: r.TotalLandValue ?? undefined,
    property_market_value_amount: r.FinalValue ?? undefined,
    property_assessed_value_amount: r.AssessedValue ?? undefined,
    property_taxable_value_amount: r.TaxableValue ?? undefined,
  }
}
const cents = (value) => Math.round(value * 100) / 100
// Keep the portal's parcel-wide TaxableValue separate from the assessed
// base after jurisdiction-specific exemptions. Rates are mills per $1,000.
async function charges(c, card, tax, edges) {
  if (!card.ReceiptNo) return []
  const source = 'charges-' + card.RecordYear
  if (c.req(source)?.json?.receiptnum !== card.ReceiptNo) throw Error('Receipt mismatch')
  const items = await c.rows(source, 'TaxDetail', card.RecordYear)
  if (
    !items.length ||
    items.some(
      (r) =>
        ![r.ItemTotalTax, r.ItemValue, r.ItemExmtValue].every(Number.isFinite) ||
        !tidy(r.MillageRate) ||
        !Number.isFinite(Number(r.MillageRate)) ||
        Number(r.MillageRate) < 0,
    )
  )
    throw Error('Missing tax distribution')
  if (cents(items.reduce((sum, r) => sum + r.ItemTotalTax, 0)) !== cents(card.TotalTax))
    throw Error('Tax distribution mismatch')
  const active = items.filter((r) => Number(r.MillageRate) > 0)
  const taxable = (r) => r.ItemValue - r.ItemExmtValue
  if (
    active.some(
      (r) =>
        r.ItemValue !== card.AssessedValue || r.ItemExmtValue < 0 || r.ItemExmtValue > r.ItemValue,
    )
  )
    throw Error('Inconsistent tax basis')
  if (active.length) {
    if (active.every((r) => r.ItemExmtValue === active[0].ItemExmtValue))
      tax.property_exemption_amount = active[0].ItemExmtValue
    tax.millage_rate = Number(active.reduce((sum, r) => sum + Number(r.MillageRate), 0).toFixed(6))
    for (const [pattern, field] of [
      [/^CITY$/, 'city_taxable_value_amount'],
      [/^COUNTY$/, 'county_taxable_value_amount'],
      [/SCHOOL/, 'school_taxable_value_amount'],
    ]) {
      const values = new Set(active.filter((r) => pattern.test(r.MillageType)).map(taxable))
      if (values.size === 1) tax[field] = [...values][0]
    }
  }
  for (const [i, r] of active.entries()) {
    const type = r.MillageType
    const category =
      { STATE: 'State', COUNTY: 'County', CITY: 'Municipal' }[type] ||
      (/SCHOOL/.test(type) ? 'School District' : null)
    const title = { STATE: 'Alabama', COUNTY: 'Morgan County', CITY: tidy(r.MunDesc) }[type]
    const entity = 'tax_authority'
    const name = entity + '_' + i
    if (card.RecordYear === c.year && title) {
      await c.emit(
        entity,
        name,
        { authority_name: title, authority_category: category, authority_account_identifier: null },
        source,
      )
      if (type === 'COUNTY') {
        await c.link('property_has_tax_authority', 'property', name)
        edges.push(['tax_has_authority', name])
      }
    }
    if (r.ItemExmtValue > 0) {
      const exemption = 'tax_exemption_' + card.RecordYear + '_' + i
      await c.emit(
        'tax_exemption',
        exemption,
        {
          tax_year: card.RecordYear,
          exemption_value: r.ItemExmtValue,
          taxable_value_amount: taxable(r),
          tax_rate: Number(r.MillageRate) / 10,
        },
        source,
      )
      if (type === 'COUNTY' && card.RecordYear === c.year)
        edges.push(['tax_has_exemptions', exemption])
    }
  }
  return [source]
}

async function mapPreparedRecord(ctx) {
  const c = await assessment(ctx)
  await c.property()
  await c.emit(
    'file',
    'file',
    { name: 'Morgan County payments ' + c.id, original_url: c.req('payments').url },
    'payments',
  )
  await c.link('property_has_file', 'property', 'file')
  const records = new Map()
  function entry(y, source) {
    if (!Number.isInteger(y) || y < 1800) throw Error('Invalid tax year')
    if (!records.has(y))
      records.set(y, {
        fields: {
          tax_year: y,
          monthly_tax_amount: null,
          period_start_date: null,
          period_end_date: null,
          property_building_amount: null,
        },
        sources: new Set(),
        edges: [],
      })
    const r = records.get(y)
    r.sources.add(source)
    return r.fields
  }
  // The ownership roll includes preliminary valuations beyond the collection year.
  const rolls = new Set()
  const receipts = new Map()
  const stubs = new Set()
  if (c.req('payments')?.json?.recordyear !== c.year) throw invalidSourceRecord;
  for (const r of await c.rows('rolls', 'OwnershipHistory')) {
    if (rolls.has(r.RecordYear)) throw Error('Duplicate assessment year')
    rolls.add(r.RecordYear)
    Object.assign(entry(r.RecordYear, 'rolls'), assessmentValues(r))
  }
  const payments = await c.rows('payments', 'TaxPmts')
  if (!payments.length) throw Error('Missing payment history')
  for (const r of payments) {
    if (!Number.isFinite(r.TotalTax) || r.TotalTax < 0) throw Error('Missing annual tax')
    // Some historical bills include an additional zero-dollar payment
    // under the very same receipt. Never combine distinct bills.
    const tax = entry(r.RecordYear, 'payments')
    const stub = r.ReceiptId === 0 && r.TotalTax === 0 && r.TotalPaid === 0 && r.FeeDue === 0
    if (receipts.has(r.RecordYear)) {
      if (
        !tidy(r.ReceiptNo) ||
        receipts.get(r.RecordYear) !== r.ReceiptNo ||
        r.ReceiptId !== 0 ||
        (!stub && !stubs.has(r.RecordYear))
      )
        throw Error('Ambiguous annual receipts')
      if (stub) continue
    }
    if (stub) stubs.add(r.RecordYear)
    else stubs.delete(r.RecordYear)
    receipts.set(r.RecordYear, r.ReceiptNo)
    tax.yearly_tax_amount = cents(r.TotalTax)
  }
  for (const { RecordYear: y } of c.years) {
    const name = y === c.year ? 'current' : 'year-' + y
    const cards = await c.rows(name, 'ParcelDetail', y)
    if (cards.length !== 1) throw Error('Missing annual card')
    const r = cards[0],
      tax = entry(y, name)
    // Compare historical addresses only for conflicts. The current card
    // alone supplies the linked situs. Some older cards stop after two
    // characters of the city and have neither state nor ZIP.
    const address = situs(r, true)
    const cityKey = (s) => s?.replace(/^MT /, 'MOUNT ')
    if (r.AccountNum !== c.current.AccountNum || !tidy(r.AccountNum))
      throw Error('Conflicting account')
    for (const [k, v] of Object.entries(address)) {
      const cur = c.address[k]
      if (v === cur) continue
      if (k === 'unit_identifier') throw Error('Conflicting historical unit')
      if (k === 'city_name') {
        if (cityKey(v) === cityKey(cur)) continue
        if (
          v?.length === 2 &&
          !tidy(r.PropState) &&
          !tidy(r.PropZip) &&
          cur?.startsWith(v) &&
          tidy(r.MetesBounds) &&
          tidy(r.MetesBounds) === tidy(c.current.MetesBounds)
        )
          continue
      }
      if (
        ['city_name', 'postal_code', 'plus_four_postal_code', 'state_code'].includes(k) &&
        (!v || !cur)
      )
        continue
      throw Error('Conflicting historical situs: ' + k)
    }
    if (
      receipts.has(y) &&
      (receipts.get(y) !== r.ReceiptNo || tax.yearly_tax_amount !== cents(r.TotalTax))
    )
      throw invalidSourceRecord;
    const fields = assessmentValues(r)
    if (Object.entries(fields).some(([k, v]) => tax[k] != null && v !== tax[k]))
      throw invalidSourceRecord;
    Object.assign(tax, fields)
    for (const source of await charges(c, r, tax, records.get(y).edges)) entry(y, source)
    if (tax.yearly_tax_amount == null && Number.isFinite(r.TotalTax))
      tax.yearly_tax_amount = cents(r.TotalTax)
  }
  for (const [year, { fields, sources, edges }] of records) {
    await c.emit('tax', 'tax_' + year, fields, ...sources)
    for (const [type, to] of edges) await c.link(type, 'tax_' + year, to)
    if (sources.has('payments')) await c.link('tax_has_file', 'tax_' + year, 'file')
    await c.link('property_has_tax', 'property', 'tax_' + year)
  }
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

// Read only this report's captures. Keep original request objects and map
// each local name back to the actual embedded document in the shared ZIP.
export async function handler(context) {
  const archive = context.input?.captures
  if (!Array.isArray(archive?.captures)) return context.block('UNSUPPORTED_CAPTURE_FORMAT')
  const captures = [], names = new Map(), documents = Object.create(null)
  for (const item of archive.captures) {
    const parts = /^([cst]+)-(.+)$/.exec(item?.name)
    if (!parts || !item.request) return context.reject('INVALID_CAPTURE_METADATA')
    if (!parts[1].includes('t')) continue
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
