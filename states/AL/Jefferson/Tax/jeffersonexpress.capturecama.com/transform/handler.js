const tidy = (value) =>
  String(value ?? '')
    .replace(/\s+/g, ' ')
    .trim()
const upper = (value) => tidy(value).toUpperCase()
const parcelKey = (value) => tidy(value).replace(/[ .-]/g, '')
function street(value) {
  const tokens = upper(value).replace(/\./g, '').split(' ')
  const street_number = tokens.shift()
  const direction = /^(N|S|E|W|NE|SE|NW|SW)$/
  const post = direction.test(tokens.at(-1)) ? tokens.pop() : null
  const pre = direction.test(tokens[0]) && tokens.length > 2 ? tokens.shift() : null
  const names = {
    AVENUE: 'AVE',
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
    !/^[1-9]\d*[A-Z]?$/.test(street_number) ||
    !tokens.length ||
    /#|\b(APT|STE|SUITE|UNIT|BLDG)\b/i.test(value)
  )
    throw Error('Missing street or ambiguous unit')
  return {
    street_number,
    street_name: tokens.join(' '),
    street_suffix_type: suffix ? suffix[0] + suffix.slice(1).toLowerCase() : null,
    street_pre_directional_text: pre,
    street_post_directional_text: post,
  }
}
function sameStreet(value, address) {
  return Object.entries(street(value)).every(([k, v]) => address[k] === v)
}
async function context({ input, readCapture, writeJson, writeRelationship }) {
  const captures = input.captures.captures
  const req = (name) => captures.find((c) => c.name === name)?.request
  const read = async (name) => JSON.parse(await readCapture(name))
  const gis = await read('gis')
  const row = gis.features?.[0]?.attributes
  const id = row?.PARCELID
  if (
    typeof id !== 'string' ||
    !/^\d{16}$/.test(id) ||
    gis.features.length !== 1 ||
    gis.exceededTransferLimit ||
    parcelKey(row.ParcelNo) !== id ||
    req('gis')?.url !==
      'https://jccgis.jccal.org/server/rest/services/BOE/JCParcelsWMS/MapServer/0/query' ||
    req('gis').multiValueQueryString.where.join() !== "PARCELID='" + id + "'" ||
    (input.parcel && input.parcel.parcel_identifier !== id)
  )
    throw Error('BOE parcel mismatch')
  const address = {
    ...street(row.ADDRAPT_PS),
    unit_identifier: null,
    city_name: upper(row.Property_City),
    state_code: 'AL',
    postal_code: tidy(row.ZIP),
    plus_four_postal_code: null,
    county_name: 'Jefferson',
    country_code: 'US',
    route_number: null,
  }
  if (
    tidy(row.APARTMENT) ||
    upper(row.Property_State) !== 'AL' ||
    !address.city_name ||
    !/^\d{5}$/.test(address.postal_code) ||
    (tidy(row.ADDR_APR) && !sameStreet(row.ADDR_APR, address))
  )
    throw Error('Conflicting Jefferson situs')
  const link = (type, from, to) =>
    writeRelationship({ type, from, to, name: 'rel_' + from + '_to_' + to })
  const source = (name) => 'source_http_request_' + name.replace(/-/g, '_')
  for (const { name, request } of captures) {
    await writeJson(source(name), request)
    if (input.capture_documents?.[name])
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
  await emit('normalized_address', 'normalized_address', address, 'gis')
  return { read, req, emit, link, row, id, address, captures }
}

async function assessment(ctx) {
  const base = await context(ctx)
  const { emit, link, row, req, read, id, address } = base
  async function rows(name, method, year, building) {
    const request = req(name),
      body = request?.json
    const records = await read(name)
    if (
      request?.url !== 'https://jeffersonexpress.capturecama.com/Get' + method ||
      parcelKey(body?.parcelno) !== id ||
      (year != null && body.recordyear !== year) ||
      (building && body.bldgid !== building.Id) ||
      !Array.isArray(records) ||
      records.some(
        (r) =>
          (name !== 'years' && parcelKey(r.ParcelNo ?? r.ParcelNum) !== id) ||
          (year != null && r.RecordYear !== year) ||
          (building &&
            (r.BldgNo !== building.BldgNo ||
              (r.BuildingId ?? r.BldgId ?? building.Id) !== building.Id)),
      )
    )
      throw Error('Conflicting ' + name + ' evidence')
    return records
  }
  const years = await rows('years', 'ParcelSpecificSearchYears')
  const year = Math.max(...years.map((r) => r.RecordYear))
  const cards = await rows('current', 'ParcelDetail', year),
    current = cards[0]
  const city = upper(current?.PropCity).replace(/^BHAM$/, 'BIRMINGHAM')
  if (
    cards.length !== 1 ||
    !sameStreet(current.PropAddr1, address) ||
    tidy(current.PropAddr2) ||
    (city && city !== address.city_name) ||
    (tidy(current.PropZip) && tidy(current.PropZip).slice(0, 5) !== address.postal_code) ||
    (tidy(current.PropState) && upper(current.PropState) !== 'AL')
  )
    throw Error('CAPture situs mismatch')
  async function property(extra = {}, ...sources) {
    await emit(
      'property',
      'property',
      {
        parcel_identifier: id,
        property_type: 'LandParcel',
        property_legal_description_text: tidy(row.Legal_Desc) || tidy(current.MetesBounds) || null,
        subdivision: tidy(row.SUBDIV_NAME) || undefined,
        ...extra,
      },
      'gis',
      'current',
      ...sources,
    )
    await link('property_has_address', 'property', 'normalized_address')
    const field = (value) => (tidy(value) && tidy(value) !== '0' ? tidy(value) : null)
    const lot =
      /\bLOTS\s+([\dA-Z]+\s*&\s*[\dA-Z]+)/i.exec(row.Legal_Desc)?.[1] || field(current.Lot1)
    await emit(
      'location',
      'location',
      {
        lot,
        block: field(current.Block1) || /\bBLK (\w+)/.exec(row.Legal_Desc)?.[1] || null,
        section: field(current.Sec1),
        township: field(current.Township1),
        range: field(current.Range1),
      },
      'current',
      'gis',
    )
    await link('property_has_location', 'property', 'location')
  }
  return { ...base, rows, year, years, current, property }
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
  if (!items.length) return []
  if (cents(items.reduce((sum, r) => sum + r.ItemTotalTax, 0)) !== cents(card.TotalTax))
    throw Error('Tax distribution mismatch')
  const active = items.filter((r) => Number(r.MillageRate) > 0)
  const taxable = (r) => r.ItemValue - r.ItemExmtValue
  if (active.length && active.every((r) => r.ItemValue === card.AssessedValue)) {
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
    const title = { STATE: 'Alabama', COUNTY: 'Jefferson County', CITY: tidy(r.MunDesc) }[type]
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

export async function handler(ctx) {
  const c = await assessment(ctx)
  await c.property()
  await c.emit(
    'file',
    'file',
    { name: 'Jefferson County payments ' + c.id, original_url: c.req('payments').url },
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
  for (const r of await c.rows('rolls', 'OwnershipHistory')) {
    if (r.RecordYear <= c.year) Object.assign(entry(r.RecordYear, 'rolls'), assessmentValues(r))
  }
  for (const r of await c.rows('payments', 'TaxPmts')) {
    if (!Number.isFinite(r.TotalTax)) throw Error('Missing annual tax')
    const tax = entry(r.RecordYear, 'payments')
    tax.yearly_tax_amount = cents((tax.yearly_tax_amount || 0) + r.TotalTax)
  }
  for (const { RecordYear: y } of c.years) {
    const name = y === c.year ? 'current' : 'year-' + y
    const cards = await c.rows(name, 'ParcelDetail', y)
    if (cards.length !== 1) throw Error('Missing annual card')
    const r = cards[0],
      tax = entry(y, name)
    Object.assign(tax, assessmentValues(r))
    for (const source of await charges(c, r, tax, records.get(y).edges)) entry(y, source)
    if (tax.yearly_tax_amount == null && Number.isFinite(r.TotalTax))
      tax.yearly_tax_amount = cents(r.TotalTax)
  }
  for (const [year, { fields, sources, edges }] of records) {
    await c.emit('tax', 'tax_' + year, fields, ...sources)
    for (const [type, to] of edges) await c.link(type, 'tax_' + year, to)
    await c.link('tax_has_file', 'tax_' + year, 'file')
    await c.link('property_has_tax', 'property', 'tax_' + year)
  }
}
