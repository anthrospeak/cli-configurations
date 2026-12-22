const text = (v) =>
  String(v ?? '')
    .trim()
    .replace(/\s+/g, ' ')
const upper = (v) => text(v).toUpperCase()
const streetKey = (v) =>
  upper(v)
    .replace(/\./g, '')
    .replace(
      /\b(ROAD|LANE|DRIVE|WY|TRAIL|COURT|STREET|AVENUE|TRACE)$/,
      (x) =>
        ({
          ROAD: 'RD',
          LANE: 'LN',
          DRIVE: 'DR',
          WY: 'WAY',
          TRAIL: 'TRL',
          COURT: 'CT',
          STREET: 'ST',
          AVENUE: 'AVE',
          TRACE: 'TRCE',
        })[x],
    )

function address(line) {
  const parts = streetKey(line).split(' ')
  const number = parts.shift()
  const direction = /^(N|S|E|W|NE|NW|SE|SW)$/
  const post = direction.test(parts.at(-1)) ? parts.pop() : null
  const pre = direction.test(parts[0]) ? parts.shift() : null
  const suffix =
    'St Ave Blvd Cir Ct Dr Ln Pkwy Pl Rd Ter Trl Way Aly Hwy Sq Loop Path Pass Row Walk Cmn Cv Expy Trce Grv Vw Pt Run Vis Cres Plz Fwy Xing Rdg Gln Mtn'
      .split(' ')
      .find((v) => upper(v) === parts.at(-1))
  if (suffix) parts.pop()
  if (
    !/^[1-9]\d*[A-Z]?$/.test(number) ||
    !parts.length ||
    /\b(UNIT|STE|APT|SUITE)\b|#/.test(upper(line)) ||
    !/^[A-Z0-9 '-]*[A-Z][A-Z0-9 '-]*$/.test(parts.join(' ')) ||
    /\b(UNKNOWN|UNASSIGNED|TBD|UNNAMED|NOT ASSIGNED|NO ADDRESS|NULL|NONE|VACANT|UNAVAILABLE|UNDETERMINED|MULTIPLE|LOT|TRACT|PO BOX)\b/.test(
      upper(line),
    )
  )
    throw invalidSourceRecord;
  return {
    street_number: number,
    street_name: parts.join(' '),
    street_suffix_type: suffix ?? null,
    street_pre_directional_text: pre,
    street_post_directional_text: post,
    unit_identifier: null,
    route_number: null,
    city_name: null,
    state_code: 'GA',
    country_code: 'US',
    postal_code: null,
    plus_four_postal_code: null,
    county_name: 'Forsyth',
  }
}

async function context(ctx) {
  const { input, readCapture, writeJson, writeRelationship } = ctx
  const link = (type, from, to) => writeRelationship({ type, name: 'rel_' + from + '_' + to, from, to })
  const requests = {}
  for (const { name, request } of input.captures.captures) {
    const key = 'source_http_request_' + name.replace(/-/g, '_')
    requests[name] = key
    await writeJson(key, request)
    await link('source_http_request_has_source_document', key, input.capture_documents[name])
  }
  async function put(type, key, value, ...sources) {
    await writeJson(key, value)
    for (const src of sources) await link(type + '_has_source_http_request', key, requests[src])
  }

  const request = (name) => input.captures.captures.find((c) => c.name === name).request
  const id = decodeURIComponent(request('history').body.split('SearchCriteria.Criteria1=')[1])
  if (!/^[A-Z0-9]{3,5} +[A-Z0-9]{3,6}$/.test(id)) throw invalidSourceRecord;
  return { put, link, id, request }
}
import { load } from 'cheerio'

function table($, selector) {
  const result = []
  $(selector).each((_, row) => {
    const cells = []
    $(row)
      .children('th,td')
      .each((_, el) => cells.push(text($(el).text())))
    if (cells.length) result.push(cells)
  })
  return result
}

async function assessment(ctx, c) {
  const summary = load(await ctx.readCapture('summary'))
  const facts = Object.fromEntries(table(summary, '#collapseParcelInfo tr'))

  const m = /"data":\{"Data":(\[.*?\]),"Total":(\d+)/.exec(await ctx.readCapture('history'))
  if (!m) throw Error('Missing tax records')
  const records = JSON.parse(m[1]).sort((a, b) => b.tyYEAR - a.tyYEAR)
  const current = records[0],
    settled = records.find((r) => r.BalanceDue === 0)
  if (
    !settled ||
    records.length !== Number(m[2]) ||
    records.some(
      (r) =>
        r.ParcelNumber !== c.id ||
        r.PropertyType !== 'Real' ||
        r.ParcelID !== current.ParcelID ||
        !Number.isInteger(r.tyYEAR) ||
        (/^\d+ /.test(text(r.PhysAddress)) &&
          streetKey(r.PhysAddress) !== streetKey(current.PhysAddress)),
    ) ||
    text(c.id) !== facts.PARCEL ||
    settled.Account !== facts['ACCOUNT NUMBER'] ||
    settled.BillNum !== facts['BILL NUMBER'] ||
    !facts['LEGAL DESCRIPTION'] ||
    streetKey(facts['PROPERTY ADDRESS']) !== streetKey(current.PhysAddress)
  )
    throw invalidSourceRecord;
  const hasBill = settled === current
  const sources = hasBill ? ['summary', 'taxbill'] : ['summary']
  if (ctx.input.captures.captures.length !== sources.length + 1) throw invalidSourceRecord;
  for (const name of sources) {
    const q = c.request(name).multiValueQueryString
    if (q.pan?.[0] !== settled.Account || q.pcliID?.[0] !== String(settled.ParcelInfoID))
      throw Error('Wrong tax account')
  }
  const legal = facts['LEGAL DESCRIPTION']
  const lot = /\b(?:LT|LOT)\s*(\d+)\b/i.exec(legal)?.[1] ?? null
  let rows = [],
    credit = 0
  if (hasBill) {
    const tax = load(await ctx.readCapture('taxbill'))
    const body = text(tax('body').text())
    rows = table(tax, 'tr')
    const credits = [...body.matchAll(/HTRG Credit (-?\$[0-9,.]+)/gi)]
    if (credits.length > 1) throw Error('Ambiguous tax credit')
    if (credits.length) credit = money(credits[0][1])
    const locations = [...body.matchAll(/Map\/Parcel: (.*?) Location: /g)]
    if (
      !locations.length ||
      locations.some(
        (x) =>
          x[1] !== text(c.id) ||
          !body.slice(x.index + x[0].length).startsWith(facts['PROPERTY ADDRESS'] + ' '),
      ) ||
      !body.includes(current.tyYEAR + '-' + current.BillNum) ||
      !rows.some((r) => r.length === 1 && r[0] === legal)
    )
      throw invalidSourceRecord;
  }
  return {
    records,
    legal,
    lot,
    sources,
    rows,
    hasBill,
    credit,
    history: table(summary, '#collapseTaxHistory tr').filter((r) => /^\d{4}$/.test(r[0])),
  }
}
async function mapPreparedRecord(ctx) {
  const c = await context(ctx)
  const bill = await assessment(ctx, c)
  const { put, link, id } = c
  const current = bill.records[0]
  await put(
    'normalized_address',
    'normalized_address',
    address(current.PhysAddress),
    'history',
    ...bill.sources,
  )
  await put(
    'property',
    'property',
    { parcel_identifier: id, property_type: 'LandParcel', property_legal_description_text: bill.legal },
    ...bill.sources,
  )
  await put(
    'location',
    'location',
    { township: null, range: null, section: null, block: null, lot: bill.lot },
    'summary',
  )
  await link('property_has_address', 'property', 'normalized_address')
  await link('property_has_location', 'property', 'location')
  await taxes(c, bill)
  const r = bill.hasBill ? current : bill.records.find((x) => x.BalanceDue === 0)
  await c.put(
    'file',
    'file',
    {
      name: bill.hasBill
        ? 'Forsyth County property tax statement ' + r.tyYEAR
        : 'Forsyth County tax history through ' + current.tyYEAR,
      original_url:
        'https://forsythproperty.assurancegov.com/Property/' +
        (bill.hasBill ? 'TaxBill' : 'Summary') +
        '?pcliID=' +
        r.ParcelInfoID +
        '&pan=' +
        r.Account,
    },
    bill.hasBill ? 'taxbill' : 'summary',
  )
  await c.link('property_has_file', 'property', 'file')
  await c.link('tax_has_file', 'tax', 'file')
}
function money(cell) {
  const v = text(cell).replace(/[,$ ]/g, '')
  if (!/^-?\d+(?:\.\d+)?$/.test(v)) throw Error('Invalid monetary field')
  return Number(v)
}
async function taxes(c, b) {
  const current = b.records[0]
  if (
    b.records.length !== b.history.length ||
    new Set(b.records.map((r) => r.tyYEAR)).size !== b.records.length
  )
    throw Error('Incomplete or ambiguous annual history')
  let amounts = {},
    exemptions = []
  if (b.hasBill) {
    const values = b.rows[b.rows.findIndex((row) => row[0] === 'Building Value') + 1]
    const total = b.rows.find((row) => row[0] === 'TOTAL' && row.length === 8)
    const entities = b.rows.filter((row) => row.length === 7 && row[1]?.startsWith('$'))
    if (!values || values.length !== 6 || !total || !entities.length)
      throw Error('Incomplete tax statement')
    const fields = {
      'COUNTY M&O': 'county_taxable_value_amount',
      'SCHOOL M&O': 'school_taxable_value_amount',
      'FIRE DISTRICT': 'special_district_taxable_value_amount',
      'CITY M&O': 'city_taxable_value_amount',
    }
    amounts = {
      property_building_amount: money(values[0]),
      property_land_amount: money(values[1]),
      property_market_value_amount: money(values[2]),
      millage_rate: money(total[6]),
    }
    const assessment = b.history.find((r) => r[0] === String(current.tyYEAR))?.[5]
    if (
      !assessment ||
      amounts.property_building_amount + amounts.property_land_amount !==
        amounts.property_market_value_amount ||
      Math.abs(money(total[7]) + b.credit - current.TotalTax) > 0.01
    )
      throw Error('Conflicting bill or payment amount')
    for (const row of entities) {
      if (money(row[1]) !== amounts.property_market_value_amount || money(row[2]) !== money(assessment))
        throw invalidSourceRecord;
      if (fields[row[0]]) amounts[fields[row[0]]] = money(row[4])
      if (row[3] && money(row[3]) !== 0) exemptions.push(row)
    }
    const bases = new Set(entities.map((row) => money(row[4])))
    if (bases.size === 1) amounts.property_taxable_value_amount = money(entities[0][4])
    if (
      !Number.isFinite(current.TotalTax) ||
      Math.abs(entities.reduce((n, row) => n + money(row[6]), 0) - money(total[7])) > 0.02
    )
      throw invalidSourceRecord;
  }
  await c.put(
    'tax_authority',
    'tax_authority',
    {
      authority_name: 'Forsyth County Tax Commissioner',
      authority_category: 'County',
      authority_account_identifier: current.Account,
    },
    'summary',
    'history',
  )
  await c.link('property_has_tax_authority', 'property', 'tax_authority')
  for (const record of b.records) {
    const year = record.tyYEAR
    const row = b.history.find((r) => r[0] === String(year))
    if (!row || row.length !== 6 || !Number.isFinite(record.TotalTax) || record.tyYEAR_BILLING !== year)
      throw invalidSourceRecord;
    // Appraised and market values can differ. Use the explicit fair market
    // value on a statement, keeping the assessment as a separate field.
    const name = record === current ? 'tax' : 'tax_' + year
    // The summary includes ancillary charges. The search grid reports base tax separately.
    await c.put(
      'tax',
      name,
      {
        tax_year: year,
        yearly_tax_amount: record.TotalTax,
        property_building_amount: null,
        monthly_tax_amount: null,
        period_start_date: null,
        period_end_date: null,
        ...(row[4] && { property_market_value_amount: money(row[4]) }),
        ...(row[5] && { property_assessed_value_amount: money(row[5]) }),
        ...(record === current && amounts),
      },
      'history',
      'summary',
      ...(record === current && b.hasBill ? ['taxbill'] : []),
    )
    await c.link('property_has_tax', 'property', name)
    if (record === current) {
      await c.link('tax_has_authority', 'tax', 'tax_authority')
      // Only one direct exemption edge exists. Retain each levy-specific
      // exemption with its own rate, taxable base and statement provenance.
      for (const [i, line] of exemptions.entries()) {
        const key = 'tax_exemption_' + i
        await c.put(
          'tax_exemption',
          key,
          {
            tax_year: year,
            exemption_type: null,
            exemption_value: Math.abs(money(line[3])),
            taxable_value_amount: money(line[4]),
            tax_rate: money(line[5]) / 10,
          },
          'taxbill',
        )
        if (line[0] === 'COUNTY M&O' || exemptions.length === 1)
          await c.link('tax_has_exemptions', 'tax', key)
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
