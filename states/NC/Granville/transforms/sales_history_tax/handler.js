const clean = (v) =>
  String(v ?? '')
    .trim()
    .replace(/\s+/g, ' ')
    .toUpperCase()
const parcelPattern = /^(?!0+$)\d{12}$/
const missing =
  /\b(?:UNDETERMINED|NO PHYSICAL ADDRESS|UNKNOWN|UNK|UNASSIGNED|UNNAMED|TBD|VACANT|NONE|NULL|NA|N\/A|NO NAME|NO ADDRESS|NO STREET|NO SITUS|NOT ASSIGNED|NOT AVAILABLE|UNDEFINED|MULTIPLE|AND|OR|PO BOX|P O BOX|UNAVAILABLE)\b/
const suffixes =
  'Rd Ln Ct Blvd Ave St Ter Cir Hwy Dr Pkwy Pl Trl Loop Way Run Path Walk Xing Rdg Trce Aly Sq Pt Ext Cv Bnd Drs Grv Lndg Pass Park Brg Gln Lk Vw Crk Hbr Row Hts Vly Trak'.split(
    ' ',
  )
const direction = /^(?:N|S|E|W|NE|NW|SE|SW)$/
function street(raw, city, zip, unit) {
  const line = clean(raw).replace(/\./g, '')
  const part =
    /^(0*[1-9]\d*[A-Z]?) (.+?)(?: (?:UNIT |APT |STE |SUITE |#\s*)([A-Z0-9]+(?:-[A-Z0-9]+)*))?$/.exec(line)
  city = clean(city)
  zip = clean(zip)
  unit = clean(unit).replace(/^#\s*/, '')
  if (
    !part ||
    missing.test(line) ||
    missing.test(city) ||
    missing.test(unit) ||
    (city &&
      (!/^[A-Z][A-Z '-]*$/.test(city) || /^(?:APT|SUITE|UNIT|STE|N|S|E|W|NE|NW|SE|SW)\b/.test(city))) ||
    (zip && !/^(?!00000|99999)\d{5}(?:-?\d{4})?$/.test(zip)) ||
    (unit && !/^[A-Z0-9]+(?:-[A-Z0-9]+)*$/.test(unit)) ||
    (unit && part[3] && unit !== part[3]) ||
    /^0+$/.test(part[3] || unit)
  )
    throw invalidSourceRecord;
  const bits = part[2].split(' ')
  const pre = direction.test(bits[0]) ? bits.shift() : null
  const post = direction.test(bits.at(-1)) ? bits.pop() : null
  const suffix = suffixes.find((x) => x.toUpperCase() === bits.at(-1))
  if (suffix) bits.pop()
  const name = bits.join(' ')
  if (
    !/^[A-Z0-9][A-Z0-9 '-]*$/.test(name) ||
    /\b(?:UNIT|APT|STE|SUITE|LOT|BLDG|BUILDING|BOX)\b/.test(name) ||
    ((!suffix || /\b\d+\b/.test(name)) && !/^(?:US |NC )?HWY \d+[A-Z]?$/.test(name))
  )
    throw invalidSourceRecord;
  return {
    country_code: 'US',
    state_code: 'NC',
    county_name: 'Granville',
    street_number: part[1],
    street_pre_directional_text: pre,
    street_name: name,
    street_suffix_type: suffix || null,
    street_post_directional_text: post,
    route_number: null,
    unit_identifier: part[3] || unit || null,
    city_name: city || null,
    postal_code: zip.slice(0, 5) || null,
    plus_four_postal_code: zip.replace('-', '').slice(5) || null,
  }
}

const base = 'http://tax.granvillecounty.org/ITSPublic/'
function check(ok, msg) {
  if (!ok) throw Error(msg)
}
function fields($) {
  const out = {}
  for (const el of $('.info-row-label').toArray()) {
    const label = clean($(el).text()).replace(/ *:$/, '')
    const value = $(el).next('.info-row-text')
    check(!Object.hasOwn(out, label) && value.length === 1, 'Conflicting field ' + label)
    out[label] = clean(value.text())
  }
  return out
}
function num(v) {
  check(/^(?:\d+|\d{1,3}(?:,\d{3})+)(?:\.\d+)?$/.test(v), 'Invalid number ' + v)
  return Number(v.replace(/,/g, ''))
}
function rows(data, n) {
  check(
    Array.isArray(data.rows) &&
      data.numRecords === data.rows.length &&
      data.total <= 1 &&
      data.rows.every((r) => r.cell?.length === n),
    'Unexpected or incomplete table',
  )
  return data.rows
}
function tableId(html, table) {
  const hits = [...html.matchAll(new RegExp('PopulateTable\\("' + table + '", \'\\{~id~:~(\\d+)~', 'g'))]
  check(hits.length === 1, 'Missing or repeated ' + table)
  return hits[0][1]
}
async function gather(id, post, load) {
  async function table(name, Table, params, n) {
    const data = JSON.parse(
      await post(name, 'Base/StaticTableData/', {
        Page: 1,
        NumRows: null,
        Table,
        PostData: JSON.stringify(params),
      }),
    )
    return rows(data, n)
  }
  async function search(Table, sort) {
    const html = await post(Table.toLowerCase() + 'form', Table + '/GetSearchTablePartial/', {
      PageSize: 50,
      ParcelSearch: 'false',
      ParcelNumber: id,
    })
    check(html.includes('PopulateTable("' + Table + '"'), 'Unexpected search page')
    const data = JSON.parse(
      await post(Table.toLowerCase(), Table + '/GetSearchTableData', {
        Page: 1,
        NumRows: 25,
        Table,
        SortBy: sort,
        SortOrder: 'Asc',
      }),
    )
    return rows(data, Table === 'RealEstateSearch' ? 10 : 9)
  }
  const list = await search('RealEstateSearch', 'AccountName1')
  check(list.length === 1, 'Expected one Granville parcel')
  const [pin, year, count, site, account, owner, coowner, , legal, alt] = list[0].cell
  check(
    pin === id && /^20\d\d$/.test(year) && list[0].id === id + '/' + year && /^\d+$/.test(count),
    'Mismatched parcel or year',
  )
  const query = { parcelNumber: id, taxYear: year }
  const html = await post('parcel', 'RealEstateSearch/ViewParcel', query)
  const info = fields(load(html))
  for (const [k, v] of Object.entries({
    'PARCEL NUMBER': id,
    ADDRESS: site,
    'ACCOUNT NUMBER': account,
    'OWNER NAME 1': owner,
    'OWNER NAME 2': coowner,
    'LEGAL DESCRIPTION': legal,
    'ALTERNATE PARCEL IDENTIFIER': alt,
  })) {
    check(info[k] === clean(v), 'Mismatched ' + k)
  }
  const address = street(site)
  const prop = {
    parcel_identifier: id,
    property_type: +count ? 'Building' : 'LandParcel',
    property_legal_description_text: info['LEGAL DESCRIPTION'] || null,
  }
  if (+count) prop.build_status = 'Improved'
  const prid = tableId(html, 'SalesData')
  check(
    html.includes('AppraisalCard.aspx?prid=' + prid + "'") &&
      html.includes('ParcelProfileEntry.aspx?parcel=' + id + '"'),
    'Conflicting parcel links',
  )
  const result = { id, year, info, address, prop, prid }
  const basic = await post('deedinfo', 'BasicSearch/ViewParcel', query)
  const $ = load(basic)
  const values = fields($)
  const parcelRows = $('legend')
    .toArray()
    .filter((el) => clean($(el).text()) === 'PARCEL NUMBER')
  check(
    parcelRows.length === 1 &&
      clean($(parcelRows[0]).parent().find('li').text()) === id &&
      values.ADDRESS === info.ADDRESS &&
      tableId(basic, 'SalesData') === prid,
    'Conflicting deed parcel',
  )
  const date = /^(\d{1,2})\/(\d{1,2})\/(\d{4})$/.exec(values['DEED DATE'])
  const ref = /^(\d+) \/ (\d+)$/.exec(values['DEED BOOK/PAGE'])
  check(date && ref && +ref[1] && +ref[2], 'Missing deed date or book/page')
  const day = date[3] + '-' + date[1].padStart(2, '0') + '-' + date[2].padStart(2, '0')
  check(
    day > '1900-01-01' && +date[3] <= +year && new Date(day).toISOString().slice(0, 10) === day,
    'Invalid transfer date',
  )
  const sales = await table('sales', 'SalesData', { id: prid }, 9)
  const latest = sales.filter(({ cell: c }) => c[1] === ref[1] && c[2] === ref[2])
  check(
    latest.length &&
      latest.every(
        ({ cell: c }) =>
          +c[3] === +date[1] &&
          c[4] === date[3] &&
          JSON.stringify(c.slice(1)) === JSON.stringify(latest[0].cell.slice(1)),
      ),
    'Inconsistent deed history',
  )
  // Earlier transfers have no day. Only one qualified, improved entry with
  // a positive parcel price is eligible. Duplicate or bulk prices stay in evidence.
  const row = latest[0].cell
  const sale = { ownership_transfer_date: day }
  if (
    latest.length === 1 &&
    row[6] === 'Qualified' &&
    row[7] === 'Improved' &&
    row[8] &&
    num(row[8]) > 0 &&
    !/\b(?:MULTI|MULTIPLE|PARCELS|LOTS|TRACTS|BULK|COMBINED)\b|&|\+/.test(clean(legal) + ' ' + clean(row[5]))
  )
    sale.purchase_price_amount = num(row[8])
  Object.assign(result, { sale, deed: { book: ref[1], page: ref[2] } })

  return result
}
function context({ input, writeJson, writeRelationship }) {
  const caps = input.captures.captures,
    used = new Set()
  let seq = 0
  const link = (type, from, to) => writeRelationship({ type, from, to, name: 'rel_' + ++seq })
  async function cite(type, key, source) {
    const req = 'source_http_request_' + source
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
      !parcelPattern.test(id) ||
      [input.captures.request_identifier, input.parcel?.parcel_identifier].some((x) => x != null && x !== id)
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
  const id = caps.find((c) => c.name === 'realestatesearchform')?.request?.json?.ParcelNumber
  check(typeof id === 'string', 'Invalid selector type')
  verify(id)
  const read = new Set()
  const r = await gather(
    id,
    async (name, path, json) => {
      const req = caps.find((c) => c.name === name)?.request
      check(
        !read.has(name) &&
          req?.method === 'POST' &&
          req.url === (base + path).replace(/\/$/, '') &&
          Object.keys(req.multiValueQueryString || {}).length === 0 &&
          Object.keys(req.json || {}).length === Object.keys(json).length &&
          Object.entries(json).every(([k, v]) => req.json[k] === v),
        'Mismatched source ' + name,
      )
      read.add(name)
      return helpers.readCapture(name)
    },
    load,
  )
  check(read.size === caps.length, 'Unexpected evidence')
  const { prop, address, info, year } = r
  const page = await helpers.readCapture('parcel')
  check(
    page.includes(base + 'AppraisalCard.aspx?prid=' + r.prid + "'") &&
      page.includes(base + 'TaxBillSearch/Parcel?id=' + id + "'"),
    'Conflicting source links',
  )
  async function property() {
    await put('property', prop)
    await cite('property', 'property', 'realestatesearchform')
    await cite('property', 'property', 'realestatesearch')
    await put('normalized_address', address)
    await cite('normalized_address', 'normalized_address', 'realestatesearch')
    await link('property_has_address', 'property', 'normalized_address')
  }

  await property()
  await put('sales_history', r.sale, 'deedinfo')
  await cite('sales_history', 'sales_history', 'sales')
  await link('property_has_sales_history', 'property', 'sales_history')
  await put('file', {
    name: 'Granville County parcel appraisal card ' + id,
    original_url: base + 'AppraisalCard.aspx?prid=' + r.prid,
  })
  await link('property_has_file', 'property', 'file')
  await link('sales_history_has_file', 'sales_history', 'file')
  const township = /Twp:\s*([^<\r\n]+)/i.exec(await helpers.readCapture('deedinfo'))
  await put(
    'location',
    {
      lot: /^LOT ([A-Z0-9-]+)\b/.exec(info['LEGAL DESCRIPTION'])?.[1] || null,
      block: null,
      range: null,
      township: township?.[1].trim() || null,
      section: null,
    },
    'deedinfo',
  )
  await link('property_has_location', 'property', 'location')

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
  // Other consumers use these captures from the same unchanged source archive.
  const other = new Set(["areas#","buildings","locationcodes","parts#"])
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
