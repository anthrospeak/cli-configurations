const pinPattern = /^(?!0000-00-0000\.000$)\d{4}-\d{2}-\d{4}\.\d{3}$/
const clean = (v) =>
  String(v ?? '')
    .toUpperCase()
    .trim()
    .replace(/\s+/g, ' ')
function check(ok, message) {
  if (!ok) throw Error(message)
}
function valid(id) {
  return typeof id === 'string' && pinPattern.test(id)
}
function select(input, params) {
  check(
    !Object.keys(params || {}).length &&
      Object.keys(input || {}).join() === 'parcel_id' &&
      valid(input.parcel_id),
    'Expected only Harnett parcel_id (map PIN)',
  )
  return input.parcel_id
}
const bad =
  /\b(?:UNKNOWN|UNASSIGNED|UNNAMED|NOT ASSIGNED|NONE|NULL|UNDEFINED|TBD|N\/A|NA|VACANT|NO ADDRESS|NO NAME|NO SITUS|NOT AVAILABLE|PO BOX|P O BOX|MULTIPLE|AND|OR|UNDETERMINED|UNK)\b/
const dir = /^(N|S|E|W|NE|NW|SE|SW)$/
const suffixes =
  'Rd Ln Ct Blvd Ave St Ter Cir Hwy Dr Pkwy Pl Trl Loop Way Run Path Walk Xing Rdg Trce Aly Sq Pt Ext Cv Bnd Drs Grv Lndg Pass Park Brg Gln Lk Vw Crk Hbr Row Hts Vly Trak Pnes Bch Ml Hls Fld Cmn Cor Crst Frd Holw'.split(
    ' ',
  )
function address(number, pre, name, type, post, unit, city, zip, full) {
  const suffix = suffixes.find((s) => s.toUpperCase() === type)
  const road = [number, pre, name, type, post].filter(Boolean).join(' ')
  const line = clean(full).replace(/, /g, ' ')
  check(
    /^[1-9]\d*[A-Z]?$/.test(number) &&
      (!pre || dir.test(pre)) &&
      (!post || dir.test(post)) &&
      /^[A-Z0-9][A-Z0-9 '-]*$/.test(name) &&
      !bad.test(line) &&
      !bad.test(road) &&
      !bad.test(unit) &&
      !bad.test(city) &&
      !/\b(?:APT|STE|UNIT|LOT|BLDG|SUITE|BOX)\b/.test(name) &&
      ((suffix && !/\b\d+\b/.test(name)) || (!type && /^(US|NC) (?:HWY )?\d+[A-Z]?$/.test(name))) &&
      (!unit || /^(?!0+$)[A-Z0-9]+(?:-[A-Z0-9]+)*$/.test(unit)) &&
      /^[A-Z][A-Z '-]+$/.test(city) &&
      !dir.test(city) &&
      (!zip || /^(?!00000|99999)\d{5}$/.test(zip)),
    'Ambiguous situs',
  )
  const tail = [city, zip ? 'NC' : '', zip].filter(Boolean).join(' ')
  const units = unit
    ? [
        unit,
        '#' + unit,
        '# ' + unit,
        ...['APT', 'UNIT', 'STE', 'SUITE', 'LOT'].map((t) => t + ' ' + unit),
      ]
    : ['']
  check(
    units.some((u) => [road, u, tail].filter(Boolean).join(' ') === line),
    'Full situs conflicts with address components',
  )
  return {
    country_code: 'US',
    state_code: 'NC',
    county_name: 'Harnett',
    street_number: number,
    street_pre_directional_text: pre || null,
    street_name: name,
    street_suffix_type: suffix || null,
    street_post_directional_text: post || null,
    route_number: null,
    unit_identifier: unit || null,
    city_name: city,
    postal_code: zip || null,
    plus_four_postal_code: null,
  }
}
const base = 'https://cama.harnett.org/ITSPublicHT/'
function site(raw) {
  const line = clean(raw)
  const parts = /^(\S+) (.+) NC (\d{5})$/.exec(line)
  check(parts, 'Missing complete situs')
  const bits = parts[2].split(' ')
  const pre = dir.test(bits[0]) ? bits.shift() : ''
  const matches = []
  for (let i = 1; i < bits.length - 1; i++) {
    const type = bits[i]
    if (!suffixes.some((s) => s.toUpperCase() === type)) continue
    const rest = bits.slice(i + 1)
    const post = dir.test(rest[0]) ? rest.shift() : ''
    let unit = ''
    if (/^(UNIT|APT|STE|SUITE|LOT|#)$/.test(rest[0])) {
      rest.shift()
      unit = rest.shift()
      check(unit, 'Empty unit')
    } else if (rest[0]?.startsWith('#')) unit = rest.shift().slice(1)
    if (
      !rest.length ||
      rest.length > 3 ||
      /^(APT|UNIT|STE|LOT|SUITE|BLDG|BUILDING)\b/.test(rest.join(' '))
    )
      continue
    matches.push(
      address(
        parts[1],
        pre,
        bits.slice(0, i).join(' '),
        type,
        post,
        unit,
        rest.join(' '),
        parts[3],
        line,
      ),
    )
  }
  check(matches.length === 1, 'Ambiguous street or city')
  return matches[0]
}
function legend($, key) {
  const el = $('legend')
    .toArray()
    .filter((x) => clean($(x).text()) === key)
  check(el.length === 1, 'Missing or repeated ' + key)
  return clean($(el[0]).parent().find('li').text())
}
function fields($) {
  const result = {}
  for (const item of $('.info-row-label').toArray()) {
    const name = clean($(item).text()).replace(/ *:$/, '')
    const v = $(item).next('.info-row-text')
    check(!Object.hasOwn(result, name) && v.length === 1, 'Field conflict ' + name)
    result[name] = clean(v.text())
  }
  return result
}
function number(x) {
  check(/^(?:\d+|\d{1,3}(?:,\d{3})+)(?:\.\d+)?$/.test(x), 'Invalid amount ' + x)
  return Number(String(x).replace(/,/g, ''))
}
function tableId(html, name) {
  const ids = [...html.matchAll(new RegExp('PopulateTable\\("' + name + '", \'{~id~:~(\\d+)~', 'g'))]
  check(ids.length === 1, 'Expected one ' + name)
  return ids[0][1]
}
async function gather(id, post, load) {
  async function rows(label, url, body, n) {
    const data = JSON.parse(await post(label, url, body))
    check(
      Array.isArray(data.rows) &&
        data.rows.length === data.numRecords &&
        data.total <= 1 &&
        data.rows.every((r) => r.cell?.length === n),
      'Incomplete table ' + label,
    )
    return data.rows
  }
  async function search(table, criteria, sort) {
    const form = await post(table.toLowerCase() + 'form', table + '/GetSearchTablePartial/', {
      PageSize: 50,
      ParcelSearch: 'false',
      ...criteria,
    })
    check(
      form.includes('PopulateTable("' + (table === 'BasicSearch' ? table : 'PayTaxBills') + '"'),
      'Invalid form',
    )
    return rows(
      table.toLowerCase(),
      table + '/GetSearchTableData',
      { Page: 1, NumRows: 50, Table: table, SortBy: sort, SortOrder: 'Asc' },
      9,
    )
  }
  async function detail(label, Table, args, n) {
    return rows(
      label,
      'Base/StaticTableData/',
      { Page: 1, NumRows: null, Table, PostData: JSON.stringify(args) },
      n,
    )
  }
  const list = await search('BasicSearch', { AlternateParcelIdentifier: id }, 'AccountName1')
  check(list.length === 1, 'Expected exactly one PIN')
  const [owner, coowner, raw, land, pid, pin, y, card] = list[0].cell
  check(
    pin === id &&
      /^20\d\d$/.test(y) &&
      /^\d[\d A-Z]+$/.test(pid) &&
      list[0].id === pid + '/' + y &&
      card.includes(base + 'AppraisalCard.aspx?id=' + pid + '/' + y + "'"),
    'Map or parcel mismatch',
  )
  const html = await post('parcel', 'BasicSearch/ViewParcel', { parcelNumber: pid, taxYear: y })
  const $ = load(html),
    f = fields($)
  check(
    legend($, 'PARCEL NUMBER') === clean(pid) && legend($, 'MAP#') === id && f.ADDRESS === clean(raw),
    'Conflicting Harnett property',
  )
  const addr = site(raw),
    legal = legend($, 'LEGAL DESCRIPTION'),
    zoning = legend($, 'LOCAL ZONING'),
    township = legend($, 'TOWNSHIP')
  const property = {
    parcel_identifier: id,
    property_type: number(f.BUILDING) > 0 ? 'Building' : 'LandParcel',
    property_legal_description_text: legal || null,
  }
  if (number(f.BUILDING) > 0) property.build_status = 'Improved'
  if (zoning && !bad.test(zoning)) property.zoning = zoning
  const prid = tableId(html, 'SalesData')
  check(html.includes('AppraisalCard.aspx?prid=' + prid + "'"), 'Wrong property card')
  const result = { addr, property, township, prid }
  const blank = { monthly_tax_amount: null, period_start_date: null, period_end_date: null }
  result.current = {
    ...blank,
    tax_year: +y,
    property_building_amount: number(f.BUILDING),
    property_land_amount: number(f.LAND),
    property_market_value_amount: number(f.MARKET),
    property_assessed_value_amount: number(f.ASSESSED),
  }
  check(
    number(f.BUILDING) + number(f.OBXF) + number(f.LAND) === number(f.MARKET) &&
      number(f.MARKET) - number(f.DEFERRED) === number(f.ASSESSED),
    'Assessment imbalance',
  )
  const date = /^(\d{1,2})\/(\d{1,2})\/(\d{4})$/.exec(f['DEED DATE'])
  const book = /^(\d+) \/ (\d+)$/.exec(f['DEED BOOK/PAGE'])
  check(date && book && +book[1] && +book[2], 'Missing deed reference')
  const day = date[3] + '-' + date[1].padStart(2, '0') + '-' + date[2].padStart(2, '0')
  check(
    day > '1900-01-01' &&
      day !== '1970-01-01' &&
      date[3] <= y &&
      new Date(day).toISOString().slice(0, 10) === day,
    'Invalid deed date',
  )
  const sales = await detail('sales', 'SalesData', { id: prid }, 9)
  const latest = sales.map((r) => r.cell).filter((c) => c[1] === book[1] && c[2] === book[2])
  check(
    latest.length === 1 && +latest[0][3] === +date[1] && latest[0][4] === date[3],
    'Conflicting transfer history',
  )
  // Earlier rows only specify month and year. Do not fabricate a day.
  result.sale = { ownership_transfer_date: day }
  const c = latest[0]
  if (
    c[6] === 'Qualified' &&
    c[7] === 'Improved' &&
    c[5] === 'WD' &&
    number(c[8]) > 0 &&
    /^(L|LOT)#\w+ /.test(legal) &&
    !/[&+]|\b(?:MULTI|MULTIPLE|PARCELS|LOTS|TRACTS|BULK|COMBINED|VARIOUS|AND)\b/.test(legal)
  )
    result.sale.purchase_price_amount = number(c[8])

  result.deed = { book: book[1], page: book[2] }
  if (c[5] === 'WD') result.deed.deed_type = 'Warranty Deed'
  const acres = /^([0-9,.]+) AC$/.exec(land)
  if (acres) {
    check(f['LAND (UNITS/TYPE)'] === acres[1] + ' ACRES', 'Land conflict')
    result.acres = number(acres[1])
  }
  result.owners = [owner, coowner]
  return result
}
function context({ input, writeJson, writeRelationship }) {
  const caps = input.captures.captures,
    used = new Set()
  let seq = 0
  const link = (type, from, to) => writeRelationship({ type, from, to, name: 'rel_' + ++seq })
  async function cite(type, key, source) {
    const req = 'source_http_request_' + source.replace(/-/g, '_')
    if (!used.has(source)) {
      const cap = caps.find((c) => c.name === source)
      if (!cap) throw Error('Missing ' + source)
      await writeJson(req, cap.request)
      used.add(source)
    }
    await link(type + '_has_source_http_request', key, req)
  }
  async function put(type, data, source = 'parcel', key = type) {
    await writeJson(key, data)
    await cite(type, key, source)
    return key
  }
  function verify(id) {
    if (
      !valid(id) ||
      [input.captures.request_identifier, input.parcel?.parcel_identifier].some(
        (x) => x != null && x !== id,
      )
    )
      throw invalidSourceRecord;
  }
  function finish() {
    if (used.size !== caps.length) throw Error('Unexpected or repeated source')
  }
  return { caps, link, put, cite, verify, finish }
}

import { load } from 'cheerio'
async function mapPreparedRecord(helpers) {
  const { caps, link, put, cite, verify, finish } = context(helpers)
  const id = caps.find((c) => c.name === 'basicsearchform')?.request?.json?.AlternateParcelIdentifier
  verify(id)
  const seen = new Set()
  const r = await gather(
    id,
    async (name, path, json) => {
      const req = caps.find((c) => c.name === name)?.request
      check(
        !seen.has(name) &&
          req?.method === 'POST' &&
          req.url === (base + path).replace(/\/$/, '') &&
          !Object.keys(req.multiValueQueryString || {}).length &&
          Object.keys(req.json || {}).length === Object.keys(json).length &&
          Object.entries(json).every(([k, v]) => req.json[k] === v),
        'Mismatched request ' + name,
      )
      seen.add(name)
      return helpers.readCapture(name)
    },
    load,
  )
  check(seen.size === caps.length, 'Unexpected captures')
  await put('property', r.property)
  await cite('property', 'property', 'basicsearchform')
  await cite('property', 'property', 'basicsearch')
  await put('normalized_address', r.addr)
  await cite('normalized_address', 'normalized_address', 'basicsearch')
  await link('property_has_address', 'property', 'normalized_address')
  await put('location', {
    lot: /^(?:L|LOT)#([A-Z0-9-]+)\b/.exec(r.property.property_legal_description_text)?.[1] || null,
    township: r.township || null,
    block: null,
    section: null,
    range: null,
  })
  await link('property_has_location', 'property', 'location')
  await put('sales_history', r.sale)
  await cite('sales_history', 'sales_history', 'sales')
  await link('property_has_sales_history', 'property', 'sales_history')

  await put('deed', r.deed)
  await cite('deed', 'deed', 'sales')
  await link('sales_history_has_deed', 'sales_history', 'deed')
  await put('tax', r.current)
  await cite('tax', 'tax', 'basicsearch')
  await link('property_has_tax', 'property', 'tax')
  await put('parcel', { parcel_identifier: id })
  await link('property_has_parcel', 'property', 'parcel')
  const acres = r.acres
  if (acres > 0) {
    await put('lot', {
      ...{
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
      },
      lot_size_acre: acres,
      lot_type: acres > 0.25 ? 'GreaterThanOneQuarterAcre' : 'LessThanOrEqualToOneQuarterAcre',
    })
    await link('property_has_lot', 'property', 'lot')
  }
  for (const [index, name] of [...new Set(r.owners.map(clean))].entries()) {
    if (!name || bad.test(name) || /\b(?:ESTATE|TRUST|ETAL|HEIRS|TRUSTEE|ET UX)\b/.test(name)) continue
    let role, entity
    if (/\b(?:LLC|INC|CORP|COMPANY|LTD|LLP|LP|ASSOCIATION)\.?$/.test(name)) {
      role = 'company'
      entity = { name, sunbiz_document_number: null }
    } else {
      const parts = /^([A-Z'-]+) ([A-Z'-]+)(?: ([A-Z'-]+))?$/.exec(name)
      if (
        !parts ||
        /\b(?:JR|SR|III?|IV|STATE|COUNTY|CITY|TRUSTEES|HOLDINGS|DEVELOPMENT|PROPERTIES|FARMS|CHURCH|ENTERPRISES|GROUP|INVESTMENTS|BANK|PARTNERSHIP)\b/.test(
          name,
        )
      )
        continue
      const title = (s) => s?.toLowerCase().replace(/\b[a-z]/g, (x) => x.toUpperCase()) || null
      role = 'person'
      entity = {
        last_name: title(parts[1]),
        first_name: title(parts[2]),
        middle_name: title(parts[3]),
        birth_date: null,
        prefix_name: null,
        suffix_name: null,
        us_citizenship_status: null,
        veteran_status: null,
      }
    }
    const owner = await put(role, entity, 'basicsearch', role + '_' + index)
    await link(role + '_has_property', owner, 'property')
  }

  finish()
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
