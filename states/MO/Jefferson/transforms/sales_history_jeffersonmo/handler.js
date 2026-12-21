const root = 'https://jeffersonmo.devnetwedge.com/parcel/view/'
const panel = '#OverviewJefferson'
const label = 'SITE ADDRESS'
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
function ownership(p) {
  const $ = p.$
  const cards = $('#Names4 .panel-body > div > div')
  if (!cards.length) throw Error('Missing owner information')
  return cards.toArray().map((el) => {
    function value(label) {
      const cell = $(el)
        .find('.inner-label')
        .filter((_, e) => clean($(e).text()) === label)
      if (cell.length > 1) throw Error('Ambiguous owner detail')
      return clean(cell.next().text())
    }
    const address = $(el)
      .find('.inner-label')
      .filter((_, e) => clean($(e).text()) === 'ADDRESS')
      .next()
      .clone()
    address.find('br').replaceWith('\n')
    const mail = address.text().trim().split('\n').map(clean)
    return {
      owner: value('OWNER'),
      mail,
      doc: value('DEED DOCUMENT #'),
      book: value('DEED BOOK'),
      page: value('DEED PAGE'),
      date: value('DOCUMENT DATE'),
    }
  })
}
function dated(s) {
  if (!s) return null
  const m = /^(\d{1,2})\/(\d{1,2})\/((?:18|19|20)\d\d)$/.exec(s)
  if (!m) throw Error('Invalid ownership date')
  const d = m[3] + '-' + m[1].padStart(2, '0') + '-' + m[2].padStart(2, '0')
  if (
    ['1899-12-30', '1900-01-01'].includes(d) ||
    new Date(d).toISOString().slice(0, 10) !== d ||
    d > new Date().toISOString().slice(0, 10)
  )
    throw invalidSourceRecord;
  return d
}
async function transfers(out, county) {
  const deeds = new Map()
  const plat = dated(clean(out.current.$('#Legal1 tbody td').last().text()))
  for (const p of out.pages) {
    for (const r of ownership(p)) {
      const date = dated(r.date)
      const key = r.doc || (r.book && r.page ? r.book + '/' + r.page : null)
      if (!key) continue
      if (
        !r.owner ||
        /\b(?:UNKNOWN|REDACTED|WITHHELD|NONE|UNAVAILABLE)\b/.test(r.owner) ||
        (r.doc && !/^[A-Z0-9-]+$/.test(r.doc))
      )
        throw Error('Invalid owner or instrument')
      const prev = deeds.get(key)
      if (prev) {
        if ((prev.date && date && prev.date !== date) || prev.owner !== r.owner)
          prev.disputed = true
        if (date) prev.dates.add(date)
        prev.owners.add(r.owner)
        if (date && !prev.date) prev.date = date
        if (!prev.pages.includes(p)) prev.pages.push(p)
      } else
        deeds.set(key, {
          ...r,
          key,
          date,
          pages: [p],
          owners: new Set([r.owner]),
          dates: new Set(date ? [date] : []),
        })
    }
  }
  // Only dated ownership deeds following a different named owner for this parcel.
  // A plat date, tax year, price or owner's mailing address cannot date a transfer.
  const ordered = [...deeds.values()]
    .filter((r) => r.date)
    .sort((a, b) => b.date.localeCompare(a.date))
  let count = 0
  for (const [i, r] of [...deeds.values()].entries()) {
    const first = r.pages[0]
    const doc = {
      ...(r.doc ? { instrument_number: r.doc } : {}),
      ...(r.book ? { book: r.book } : {}),
      ...(r.page ? { page: r.page } : {}),
    }
    if (county) {
      r.deed = await out.put('deed', doc, 'deed_' + i, first.req)
      for (const p of r.pages) {
        if (p !== first) await out.link('deed_has_source_http_request', r.deed, p.req)
        await out.link('deed_has_file', r.deed, p.file)
      }
    }
  }
  for (const [i, r] of ordered.entries()) {
    const previous = ordered[i + 1]
    if (
      r.disputed ||
      !previous ||
      previous.owners.has(r.owner) ||
      [...previous.dates].some((d) => d > r.date) ||
      (plat && r.date < plat) ||
      (/^\d{4}R-/.test(r.doc) && r.doc.slice(0, 4) !== r.date.slice(0, 4))
    )
      continue
    if (previous.date === r.date) throw invalidSourceRecord;
    const p = r.pages[0]
    const sale = await out.put(
      'sales_history',
      { ownership_transfer_date: r.date },
      'sales_history_' + count,
      p.req,
    )
    for (const req of new Set([...r.pages.slice(1), ...previous.pages].map((x) => x.req)))
      if (req !== p.req) await out.link('sales_history_has_source_http_request', sale, req)
    r.sale = sale
    if (county || !count) await out.link('property_has_sales_history', 'property', sale)
    if (county) await out.link('sales_history_has_deed', sale, r.deed)
    else {
      const file = await out.attach(
        'file',
        { name: 'Jefferson MO ownership deed ' + r.key + ' ' + r.date, original_url: p.url },
        'property_has_file',
        'file_deed_' + count,
        p.req,
      )
      if (!count) await out.link('sales_history_has_file', sale, file)
    }
    count++
  }
  if (!county && !count) throw invalidSourceRecord;
  return ordered
}
async function mapPreparedRecord(h) {
  await transfers(await report(h), false)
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
