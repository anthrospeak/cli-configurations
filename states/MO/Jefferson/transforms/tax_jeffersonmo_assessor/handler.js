const root = 'https://jeffersonmo-assessor.devnetwedge.com/parcel/view/'
const panel = '#OverviewJeffersonAssessor'
const label = 'PHYSICAL ADDRESS'
const clean = (s) => (typeof s === 'string' ? s.trim().replace(/\s+/g, ' ').toUpperCase() : '')
const valid = (id) => typeof id === 'string' && /^(?!0+$)\d{14}(?:\d{2})?$/.test(id)
function mask(id) {
  return id.replace(
    /^(..)(.)(.)(..)(.)(.)(...)(...)(..)?$/,
    (_, a, b, c, d, e, f, g, h, i) =>
      a + '-' + b + '.' + c + '-' + d + '.' + e + '-' + f + '-' + g + '-' + h + (i ? '.' + i : ''),
  )
}
function site(line, city, zip, legal, classification) {
  const bad =
    /\b(UNKNOWN|UNK|NONE|TBD|UNASSIGNED|REDACTED|VACANT|NULL|NA|UNAVAILABLE|PENDING|TEMPORARY|UNNAMED|WITHHELD|NOT ASSIGNED|NOT AVAILABLE|NO ADDRESS|ADDRESS|TEST|NO NAME|PO BOX|P O BOX|MULTIPLE|VARIOUS|CONFIDENTIAL|MISSING|X+)\b/
  const m = /^([1-9]\d{0,5}[A-Z]?) (.+?)(?: (?:UNIT |APT |STE |SUITE |# ?)([A-Z0-9-]+))?$/.exec(
    clean(line).replaceAll('.', ''),
  )
  if (
    !m ||
    bad.test(m[0]) ||
    bad.test(city) ||
    (city && !/^[A-Z][A-Z '-]+$/.test(city)) ||
    !/^63[06]\d\d(-\d{4})?$/.test(zip)
  )
    throw Error('Missing or placeholder situs')
  const words = m[2].split(' '),
    dir = /^(?:N|S|E|W|NE|NW|SE|SW)$/
  const pre = dir.test(words[0]) && words.length > 2 ? words.shift() : null
  const post = dir.test(words.at(-1)) && words.length > 2 ? words.pop() : null
  const types =
    'Ave Blvd Cir Ct Cv Dr Hwy Ln Loop Lndg Park Pkwy Pl Rd Rdg Run Sq St Ter Trl Way Xing Pt Path Trce Hts Grv Gln Holw Crk'.split(
      ' ',
    )
  const full = {
    ROAD: 'RD',
    STREET: 'ST',
    LANE: 'LN',
    DRIVE: 'DR',
    CIRCLE: 'CIR',
    COURT: 'CT',
    TRAIL: 'TRL',
    AVENUE: 'AVE',
    PLACE: 'PL',
    LANDING: 'LNDG',
  }
  const last = words.at(-1),
    suffix = types.find((t) => t.toUpperCase() === (full[last] || last))
  if (suffix) words.pop()
  const name = words.join(' ')
  const route =
    /^(?:OLD )?(?:STATE |US |MO )?(?:ROAD|HWY|HIGHWAY|ROUTE) (\d+[A-Z]?|[A-Z]{1,2})$/.exec(name)
  if (
    (!suffix && !route) ||
    !/[A-Z]/.test(name) ||
    !/^[-A-Z0-9 ']+$/.test(name) ||
    /\b(LOT|UNIT|APT|STE|SUITE|BLDG|AND|OR|FL|FLOOR|DR|RD|CT|LN|AVE|BLVD|STREET|DRIVE|N|NE|E|SE|S|SW|W|NW)\b/.test(
      name,
    ) ||
    (!route && /\b\d+\b/.test(name))
  )
    throw invalidSourceRecord;
  let unit = m[3] || null
  if (/^CONDO/.test(classification) || /\bCONDO(?:MINIUM)?\b/.test(legal)) {
    const units = [...legal.matchAll(/\bUNIT\s+([A-Z0-9-]+)\b/g)]
    const bldg = /\bBLDG (\d+)\b/.exec(legal)?.[1]
    if (units.length !== 1 || /\bUNITS\b|\bUNIT [A-Z0-9-]+ (?:&|AND|THRU) /.test(legal))
      throw Error('Ambiguous condominium unit')
    const code = units[0][1],
      letter = /[A-Z]$/.exec(m[1])?.[0]
    if ((unit && unit !== code) || (letter && letter !== code && (!bldg || bldg + letter !== code)))
      throw invalidSourceRecord;
    unit = code
  }
  if (unit && (!/^[A-Z0-9]+(?:-[A-Z0-9]+)*$/.test(unit) || /^0+$/.test(unit) || bad.test(unit)))
    throw invalidSourceRecord;
  return {
    street_number: m[1],
    street_pre_directional_text: pre,
    street_name: name,
    street_suffix_type: suffix || null,
    street_post_directional_text: post,
    route_number: route?.[1] || null,
    unit_identifier: unit,
    city_name: city || null,
    state_code: 'MO',
    postal_code: zip.slice(0, 5),
    plus_four_postal_code: zip.slice(6) || null,
    county_name: 'Jefferson',
    country_code: 'US',
  }
}
function table($, selector, header) {
  const t = $(selector)
  const values = (nodes) => nodes.toArray().map((el) => clean($(el).text()))
  if (t.length !== 1 || values(t.find('thead th')).join('|') !== header)
    throw Error('Unexpected columns in ' + selector)
  return t
    .find('tbody tr')
    .toArray()
    .map((tr) => {
      const row = values($(tr).children('td'))
      if (row.length !== header.split('|').length) throw invalidSourceRecord;
      return row
    })
}
function overview($, id, prior) {
  const box = $(panel)
  function field(label) {
    const key = box.find('.inner-label').filter((_, el) => clean($(el).text()) === label)
    if (key.length !== 1 || !key.next().hasClass('inner-value'))
      throw Error('Missing or duplicate ' + label)
    return key.next()
  }
  const text = (k) => clean(field(k).text())
  const year = clean(field('TAX YEAR').children('span').text())
  if (
    !valid(id) ||
    box.length !== 1 ||
    text('PARCEL NUMBER') !== mask(id) ||
    clean($('title').text()) !== 'PARCEL DETAILS FOR ' + id ||
    !clean($('body').text()).includes('JEFFERSON COUNTY PROPERTY TAX INQUIRY') ||
    !/^20\d\d$/.test(year)
  )
    throw invalidSourceRecord;
  const years = field('TAX YEAR')
    .find('a')
    .toArray()
    .map((el) => {
      const y = clean($(el).text()).match(/^TAX YEAR (20\d\d)$/)?.[1]
      if (!y || $(el).attr('href') !== '/parcel/view/' + id + '/' + y)
        throw invalidSourceRecord;
      return y
    })
  if (
    !years.includes(year) ||
    new Set(years).size !== years.length ||
    (!prior && years.some((y) => y > year))
  )
    throw invalidSourceRecord;
  const rows = table(
    $,
    '#Legal1 table',
    'LEGAL DESCRIPTION|SECTION/TOWNSHIP/RANGE|PLAT DOCUMENT NUMBER|PLAT BOOK|PLAT PAGE|PLAT DATE',
  )
  if (rows.length !== 1 || !rows[0][0]) throw invalidSourceRecord;
  const [legal, str] = rows[0],
    classification = text('CLASS')
  const raw = field(label).text().trim()
  const m = /^([^\r\n]+)\r?\n\s*([^,\r\n]+),\s*MO\s+(\d{5}(?:-\d{4})?)$/i.exec(raw)
  if (!m && (raw || !prior)) throw Error('Missing or ambiguous physical address')
  const address = m ? site(m[1], clean(m[2]), m[3], legal, classification) : null
  return { address, legal, str, classification, year, years, text, field }
}
function output(h, id) {
  if (
    !valid(id) ||
    [h.input.parcel?.parcel_identifier, h.input.captures.request_identifier].some(
      (x) => x != null && x !== id,
    )
  )
    throw invalidSourceRecord;
  let n = 0
  const link = (type, from, to) => h.writeRelationship({ type, from, to, name: 'link_' + ++n })
  async function source(c) {
    const key = c.name === 'parcel' ? 'source_http_request' : 'source_http_request_' + c.name
    const doc = h.input.capture_documents?.[c.name]
    if (!doc) throw Error('Missing source document')
    await h.writeJson(key, c.request)
    await link('source_http_request_has_source_document', key, doc)
    return key
  }
  async function put(type, data, key = type, req = 'source_http_request') {
    await h.writeJson(key, data)
    await link(type + '_has_source_http_request', key, req)
    return key
  }
  async function attach(type, data, rel = 'property_has_' + type, key = type, req) {
    await put(type, data, key, req)
    await link(rel, 'property', key)
    return key
  }
  async function property({ address, legal, classification, str }, built) {
    const condo = /^CONDO/.test(classification)
    const p = {
      parcel_identifier: id,
      property_type: condo ? 'Condominium' : 'LandParcel',
      property_legal_description_text: legal,
    }
    const usage = /^(RESIDENTIAL|AGRICULTURAL|INDUSTRIAL|COMMERCIAL)$/.exec(classification)?.[1]
    if (usage) p.property_usage_type = usage[0] + usage.slice(1).toLowerCase()
    if (condo) p.ownership_estate_type = 'Condominium'
    if (built) {
      p.property_structure_built_year = built
      p.build_status = 'Improved'
    }
    const sub = /^(.+?) (?:LOT [A-Z0-9-]+|BLDG \d+ UNIT [A-Z0-9-]+)$/.exec(legal)?.[1]
    if (sub && !/\b(?:LOT|PT|PART|SEC|SURVEY|TR|TRACT|AC|EXC|EXCEPT)\b/.test(sub))
      p.subdivision = sub
    await put('property', p)
    const [section, township, range] = /^\d+ \d+ \d+$/.test(str)
      ? str.split(' ')
      : [null, null, null]
    await attach('location', {
      section,
      township,
      range,
      block: /\b(?:BLOCK|BLK) ([A-Z0-9-]+)\b/.exec(legal)?.[1] || null,
      lot: /\bLOT ([A-Z0-9-]+)$/.exec(legal)?.[1] || null,
    })
    await attach('normalized_address', address, 'property_has_address')
  }
  return { source, put, link, attach, property, id }
}
import { load } from 'cheerio'
function amount(s) {
  if (!/^\$?(?:\d+|\d{1,3}(?:,\d{3})+)(?:\.\d+)?$/.test(s)) throw Error('Invalid value ' + s)
  return Number(s.replace(/[$,]/g, ''))
}
function structure($, year) {
  const rows = $('[id^="Structures"] table').filter(
    (_, el) => clean($(el).find('thead th').first().text()) === 'PROPERTY TYPE',
  )
  if (rows.length !== 1) return {}
  const records = table(
    $,
    rows,
    'PROPERTY TYPE|DESCRIPTION|QUALITY|TOTAL BASE AREA|YEAR BUILT|EFF. AGE|VALUE',
  )
  if (records.length !== 1 || records[0][0] !== 'RES - RESIDENTIAL') return {}
  const [, description, , , built] = records[0]
  if (!built || built === '0') return {}
  if (!/^(?:1\d{3}|20\d\d)$/.test(built) || built > year) throw invalidSourceRecord;
  const stories = {
    'ONE STORY': 1,
    'TWO STORY': 2,
    'THREE STORY': 3,
    'ONE AND ONE-HALF STORY': 1.5,
  }[description]
  return { built: +built, stories }
}
async function report(h) {
  const list = h.input.captures.captures
  const id = list[0]?.request.url.slice(root.length).split('/')[0]
  const out = output(h, id)
  const pages = []
  for (const c of list) {
    const main = !pages.length
    const $ = load(await h.readCapture(c.name))
    const view = overview($, id, !main)
    if (view.address && !view.address.city_name) throw invalidSourceRecord;
    const { year } = view
    const first = pages[0]
    if (
      c.request.method !== 'GET' ||
      c.request.body != null ||
      Object.keys(c.request.multiValueQueryString || {}).length ||
      c.request.url !== root + id + '/' + year ||
      c.name !== (main ? 'parcel' : 'year' + year) ||
      pages.some((x) => x.year === year)
    )
      throw invalidSourceRecord;
    if (!main) {
      // An empty historic situs is usable only with the exact same legal and survey.
      if (
        !first.years.includes(year) ||
        first.str !== view.str ||
        first.legal !== view.legal ||
        (view.address && JSON.stringify(view.address) !== JSON.stringify(first.address))
      )
        throw invalidSourceRecord;
    }
    const req = await out.source(c)
    const file = await out.put(
      'file',
      {
        original_url: c.request.url,
        name: 'Jefferson County MO parcel ' + id + ' tax year ' + year,
      },
      'file_' + year,
      req,
    )
    pages.push({ ...view, $, req, file, url: c.request.url })
  }
  const current = pages[0]
  if (pages.length !== current.years.length) throw invalidSourceRecord;
  const details = structure(current.$, current.year)
  await out.property(current, details.built)
  for (const p of pages) await out.link('property_has_file', 'property', p.file)
  return { ...out, pages: pages.sort((a, b) => b.year - a.year), current, details }
}
const close = (a, b) => Math.abs(a - b) < 0.005
function annual(p, history) {
  const $ = p.$
  const rows = table(
    $,
    '#Assessments1 table',
    'ASSESSMENT PERIOD|APPRAISED LAND|ASSESSED LAND|APPRAISED BUILDING|ASSESSED BUILDING|APPRAISED TOTAL|ASSESSED TOTAL',
  ).filter((r) => r[0] === 'FINAL VALUE')
  if (rows.length !== 1) throw invalidSourceRecord;
  const [al, land, ab, building, market, assessed] = rows[0].slice(1).map(amount)
  if (
    land + building !== assessed ||
    al + ab !== market ||
    amount(p.text('ASSESSED VALUE')) !== assessed
  )
    throw invalidSourceRecord;
  const rate = amount(p.text('TAX RATE'))
  function bill(key) {
    const th = $('#Billing1 th').filter((_, el) => clean($(el).text()) === key)
    if (th.length !== 1) throw Error('Ambiguous billing row ' + key)
    return amount(clean(th.next().text()))
  }
  const tax = bill('TAX BILLED'),
    total = bill('TOTAL BILLED')
  if (
    !close(tax + bill('PENALTY BILLED') + bill('COST BILLED'), total) ||
    !close(history.get(p.year), total) ||
    !close(bill('AMOUNT PAID') + bill('TOTAL UNPAID'), total)
  )
    throw invalidSourceRecord;
  // Collector overview includes penalties. Only the billing line and district extensions measure the base tax.
  if (label === 'SITE ADDRESS' && !close(amount(p.text('TOTAL TAX')), total))
    throw invalidSourceRecord;
  const districts = table($, '#TaxBodies1 table', 'DISTRICT|TAX RATE|EXTENSION')
  const footer = $('#TaxBodies1 tfoot td')
    .toArray()
    .map((el) => clean($(el).text()))
  if (
    !districts.length ||
    footer.length !== 3 ||
    footer[0] !== 'TOTAL' ||
    amount(footer[1]) !== rate ||
    !close(amount(footer[2]), tax) ||
    !close(
      districts.reduce((n, r) => n + amount(r[2]), 0),
      tax,
    )
  )
    throw invalidSourceRecord;
  const data = {
    tax_year: +p.year,
    property_market_value_amount: market,
    property_assessed_value_amount: assessed,
    property_land_amount: land,
    property_building_amount: building,
    yearly_tax_amount: tax,
    period_start_date: null,
    period_end_date: null,
    monthly_tax_amount: null,
  }
  // Flat assessments can add a synthetic rate of 100 to the displayed total.
  if (districts.every(([, r]) => amount(r) < 100) && rate < 100)
    data.millage_rate = Number((rate * 10).toFixed(6))
  return { data, districts }
}
function category(name) {
  if (name === 'COUNTY TAX') return 'County'
  if (/^CITY OF /.test(name)) return 'Municipal'
  if (/ CID$/.test(name)) return 'Improvement District'
  if (name === 'STATE TAX') return 'State'
  if (/\bFIRE\b/.test(name)) return 'Fire District'
  if (/\bSCHOOL\b/.test(name)) return 'School District'
  if (/\bLIBRARY\b/.test(name)) return 'Library District'
  return null
}
async function taxes(out, county) {
  const $ = out.current.$
  const history = new Map()
  const rows = table(
    $,
    '#PaymentHistory1 table',
    'TAX YEAR|TOTAL DUE|TOTAL PAID|AMOUNT UNPAID|DATE PAID',
  )
  for (const [i, [year, due, paid, unpaid]] of rows.entries()) {
    if (
      history.has(year) ||
      !out.current.years.includes(year) ||
      $('#PaymentHistory1 tbody tr').eq(i).find('a').attr('href') !==
        '/parcel/view/' + out.id + '/' + year ||
      !close(amount(due), amount(paid) + amount(unpaid))
    )
      throw invalidSourceRecord;
    history.set(year, amount(due))
  }
  const names = new Map()
  let primary = false
  for (const p of out.pages) {
    const { data, districts } = annual(p, history)
    const tax = await out.attach('tax', data, 'property_has_tax', 'tax_' + p.year, p.req)
    if (!county) await out.link('tax_has_file', tax, p.file)
    const type = county ? 'tax_jurisdiction' : 'tax_authority'
    for (const [name] of districts) {
      if (!name) throw Error('Unnamed tax district')
      let key = names.get(name)
      if (!key) {
        const row = county
          ? { jurisdiction_name: name, jurisdiction_type: category(name) }
          : {
              authority_name: name,
              authority_category: category(name),
              authority_account_identifier: null,
            }
        key = await out.put(type, row, type + '_' + names.size, p.req)
        names.set(name, key)
      } else await out.link(type + '_has_source_http_request', key, p.req)
      if (county) await out.link('tax_has_tax_jurisdiction', tax, key)
      else if (!primary && name === 'COUNTY TAX') {
        await out.link('property_has_tax_authority', 'property', key)
        await out.link('tax_has_authority', tax, key)
        primary = true
      }
    }
  }
}
async function mapPreparedRecord(h) {
  await taxes(await report(h), false)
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
