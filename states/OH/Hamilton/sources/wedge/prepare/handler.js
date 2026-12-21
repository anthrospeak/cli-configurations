// Report sections from wedge.hcauditor.org for a single parcel.
const reports = {
  c: (() => {
const pages = ['summary', 'appraisal']
const clean = (s) =>
  String(s ?? '')
    .trim()
    .replace(/\s+/g, ' ')
const directions = /^(N|E|S|W|NE|SE|SW|NW)$/
const suffixes =
  'St Ave Blvd Rd Dr Ct Pl Pkwy Ln Ter Cir Way Aly Hwy Trl Sq Run Pike Pt Vw Path Walk Hl Rdg Row Park'.split(
    ' ',
  )
const unknown =
  /\b(?:UNKNOWN|UNK|UNDEFINED|NOT ASSIGNED|NOT APPLICABLE|NONAME|NO STREET|NOT KNOWN|NOT PROVIDED|UNDEVELOPED|NO NUMBER|SITUS|UNIDENTIFIED|NULL|NONE|TBD|TEST|PENDING|UNASSIGNED|UNNAMED|UNAVAILABLE|NO NAME|NO ADDRESS|NO SITUS|ADDRESS|UNDETERMINED|NOT AVAILABLE|VARIOUS|MULTIPLE|VACANT|NA|PO BOX|N A)\b/

function site(line, city = null, zip = null) {
  const value = clean(line).toUpperCase()
  const match =
    /^([1-9]\d*[A-Z]?) ([A-Z0-9'. -]+?)(?: (?:UNIT |APT |STE |SUITE |# ?)([A-Z0-9-]+))?$/.exec(
      value,
    )
  if (!match || unknown.test(value) || (match[3] && !/[A-Z1-9]/.test(match[3])))
    throw Error('Invalid property address')
  const words = match[2].split(' ')
  const post = directions.test(words.at(-1)) ? words.pop() : null
  const end = words.pop()
  const suffix =
    { AV: 'Ave', WY: 'Way', LA: 'Ln', HILL: 'Hl', RIDGE: 'Rdg', VIEW: 'Vw' }[end] ||
    suffixes.find((s) => s.toUpperCase() === end)
  const pre = directions.test(words[0]) ? words.shift() : null
  if (
    !suffix ||
    !words.length ||
    words.some(
      (w) => !/[A-Z]/.test(w) || directions.test(w) || /^(?:APT|UNIT|STE|SUITE|LOT|BLDG)$/.test(w),
    )
  )
    throw Error('Ambiguous street or unit')
  return {
    street_number: match[1],
    street_name: words.join(' '),
    street_suffix_type: suffix,
    street_pre_directional_text: pre,
    street_post_directional_text: post,
    unit_identifier: match[3] || null,
    route_number: null,
    city_name: city,
    postal_code: zip?.slice(0, 5) || null,
    plus_four_postal_code: zip?.slice(6) || null,
    county_name: 'Hamilton',
    state_code: 'OH',
    country_code: 'US',
  }
}

const origin = 'https://wedge.hcauditor.org'
const titles = {
  summary: 'Property Summary',
  appraisal: 'Appraisal Information',
  transfers: 'Transfer History',
  value_history: 'Value History',
  payment_details: 'Payment Details',
}
const text = (s) =>
  clean(
    s
      .replace(/<[^>]*>/g, ' ')
      .replace(/&amp;/g, '&')
      .replace(/&#39;|&apos;/g, "'")
      .replace(/&quot;/g, '"')
      .replace(/&nbsp;/g, ' '),
  )

function header(html, page) {
  const values = {}
  for (const [, k, v] of html.matchAll(/<dt\b[^>]*>([^<]+)<\/dt>\s*<dd>([^<]*)<\/dd>/g)) {
    if (Object.hasOwn(values, k)) throw Error('Duplicate parcel header')
    values[k] = text(v)
  }
  const pin = values['Parcel ID']
  const year = /^(20\d\d) Payable 20\d\d$/.exec(values['Tax Year'])?.[1]
  if (
    !/[1-9]/.test(pin?.slice(0, 13)) ||
    !/^\d{3}-\d{4}-\d{4}-\d{2}$/.test(pin) ||
    !year ||
    !html.includes('<title>' + titles[page] + ' | ' + pin + ' | ' + year + '</title>')
  )
    throw Error('Missing or conflicting Auditor identifiers')
  const full = pin.replaceAll('-', '')
  const path = '/view/re/' + full + '/' + year + '/'
  if (!html.includes('href="' + path + page + '" aria-current="page"'))
    throw Error('Incorrect Auditor page')
  return { id: '0' + full.slice(0, 11), path, year: Number(year), address: site(values.Address) }
}

async function acquireParcel({ input, tools, params }) {
  if (
    !input ||
    Object.keys(input).join() !== 'parcel_id' ||
    Object.keys(params || {}).length ||
    typeof input.parcel_id !== 'string' ||
    !/^0\d{11}$/.test(input.parcel_id) ||
    /^0+$/.test(input.parcel_id)
  )
    throw Error('Expected only a 12-digit Hamilton parcel_id')
  // The Auditor resolves book/page/parcel to the current record suffix and tax year.
  const key = input.parcel_id.slice(1)
  const entry = await tools.http.get(origin + '/view/re/' + key)
  const path = entry.headers.location
  if (
    entry.status !== 302 ||
    !/^\/view\/re\/\d{13}\/20\d\d\/summary$/.test(path) ||
    !path.startsWith('/view/re/' + key)
  )
    throw Error('No matching Auditor record redirect: HTTP ' + entry.status)
  let primary
  for (const page of pages) {
    const url = origin + path.replace(/summary$/, page)
    const reply = await tools.http.get(url)
    if (reply.status !== 200) throw Error('Auditor HTTP ' + reply.status)
    const info = header(reply.text(), page)
    if (
      info.id !== input.parcel_id ||
      origin + info.path + page !== url ||
      (primary && JSON.stringify(primary) !== JSON.stringify(info))
    )
      throw Error('Conflicting parcel pages')
    primary = info
    await tools.capture.save(page.replace('_', ''), reply)
  }
}

// Direct CSV selectors remain strings, including padding and leading zeroes.
async function fetch(context) {
  const row = context.input
  const keys = row && typeof row === 'object' && !Array.isArray(row) ? Object.keys(row) : []
  if (keys.length !== 1 || !['request_identifier', 'parcel_id'].includes(keys[0]) ||
      typeof row[keys[0]] !== 'string' || !row[keys[0]].trim()) {
    throw Error('INVALID_PARCEL_SELECTOR')
  }
  return acquireParcel({ ...context, input: { parcel_id: row[keys[0]] } })
}
    return fetch
  })(),
  t: (() => {
const pages = ['summary', 'value_history', 'payment_details']
const clean = (s) =>
  String(s ?? '')
    .trim()
    .replace(/\s+/g, ' ')
const directions = /^(N|E|S|W|NE|SE|SW|NW)$/
const suffixes =
  'St Ave Blvd Rd Dr Ct Pl Pkwy Ln Ter Cir Way Aly Hwy Trl Sq Run Pike Pt Vw Path Walk Hl Rdg Row Park'.split(
    ' ',
  )
const unknown =
  /\b(?:UNKNOWN|UNK|UNDEFINED|NOT ASSIGNED|NOT APPLICABLE|NONAME|NO STREET|NOT KNOWN|NOT PROVIDED|UNDEVELOPED|NO NUMBER|SITUS|UNIDENTIFIED|NULL|NONE|TBD|TEST|PENDING|UNASSIGNED|UNNAMED|UNAVAILABLE|NO NAME|NO ADDRESS|NO SITUS|ADDRESS|UNDETERMINED|NOT AVAILABLE|VARIOUS|MULTIPLE|VACANT|NA|PO BOX|N A)\b/

function site(line, city = null, zip = null) {
  const value = clean(line).toUpperCase()
  const match =
    /^([1-9]\d*[A-Z]?) ([A-Z0-9'. -]+?)(?: (?:UNIT |APT |STE |SUITE |# ?)([A-Z0-9-]+))?$/.exec(
      value,
    )
  if (!match || unknown.test(value) || (match[3] && !/[A-Z1-9]/.test(match[3])))
    throw Error('Invalid property address')
  const words = match[2].split(' ')
  const post = directions.test(words.at(-1)) ? words.pop() : null
  const end = words.pop()
  const suffix =
    { AV: 'Ave', WY: 'Way', LA: 'Ln', HILL: 'Hl', RIDGE: 'Rdg', VIEW: 'Vw' }[end] ||
    suffixes.find((s) => s.toUpperCase() === end)
  const pre = directions.test(words[0]) ? words.shift() : null
  if (
    !suffix ||
    !words.length ||
    words.some(
      (w) => !/[A-Z]/.test(w) || directions.test(w) || /^(?:APT|UNIT|STE|SUITE|LOT|BLDG)$/.test(w),
    )
  )
    throw Error('Ambiguous street or unit')
  return {
    street_number: match[1],
    street_name: words.join(' '),
    street_suffix_type: suffix,
    street_pre_directional_text: pre,
    street_post_directional_text: post,
    unit_identifier: match[3] || null,
    route_number: null,
    city_name: city,
    postal_code: zip?.slice(0, 5) || null,
    plus_four_postal_code: zip?.slice(6) || null,
    county_name: 'Hamilton',
    state_code: 'OH',
    country_code: 'US',
  }
}

const origin = 'https://wedge.hcauditor.org'
const titles = {
  summary: 'Property Summary',
  appraisal: 'Appraisal Information',
  transfers: 'Transfer History',
  value_history: 'Value History',
  payment_details: 'Payment Details',
}
const text = (s) =>
  clean(
    s
      .replace(/<[^>]*>/g, ' ')
      .replace(/&amp;/g, '&')
      .replace(/&#39;|&apos;/g, "'")
      .replace(/&quot;/g, '"')
      .replace(/&nbsp;/g, ' '),
  )

function header(html, page) {
  const values = {}
  for (const [, k, v] of html.matchAll(/<dt\b[^>]*>([^<]+)<\/dt>\s*<dd>([^<]*)<\/dd>/g)) {
    if (Object.hasOwn(values, k)) throw Error('Duplicate parcel header')
    values[k] = text(v)
  }
  const pin = values['Parcel ID']
  const year = /^(20\d\d) Payable 20\d\d$/.exec(values['Tax Year'])?.[1]
  if (
    !/[1-9]/.test(pin?.slice(0, 13)) ||
    !/^\d{3}-\d{4}-\d{4}-\d{2}$/.test(pin) ||
    !year ||
    !html.includes('<title>' + titles[page] + ' | ' + pin + ' | ' + year + '</title>')
  )
    throw Error('Missing or conflicting Auditor identifiers')
  const full = pin.replaceAll('-', '')
  const path = '/view/re/' + full + '/' + year + '/'
  if (!html.includes('href="' + path + page + '" aria-current="page"'))
    throw Error('Incorrect Auditor page')
  return { id: '0' + full.slice(0, 11), path, year: Number(year), address: site(values.Address) }
}

async function acquireParcel({ input, tools, params }) {
  if (
    !input ||
    Object.keys(input).join() !== 'parcel_id' ||
    Object.keys(params || {}).length ||
    typeof input.parcel_id !== 'string' ||
    !/^0\d{11}$/.test(input.parcel_id) ||
    /^0+$/.test(input.parcel_id)
  )
    throw Error('Expected only a 12-digit Hamilton parcel_id')
  // The Auditor resolves book/page/parcel to the current record suffix and tax year.
  const key = input.parcel_id.slice(1)
  const entry = await tools.http.get(origin + '/view/re/' + key)
  const path = entry.headers.location
  if (
    entry.status !== 302 ||
    !/^\/view\/re\/\d{13}\/20\d\d\/summary$/.test(path) ||
    !path.startsWith('/view/re/' + key)
  )
    throw Error('No matching Auditor record redirect: HTTP ' + entry.status)
  let primary
  for (const page of pages) {
    const url = origin + path.replace(/summary$/, page)
    const reply = await tools.http.get(url)
    if (reply.status !== 200) throw Error('Auditor HTTP ' + reply.status)
    const info = header(reply.text(), page)
    if (
      info.id !== input.parcel_id ||
      origin + info.path + page !== url ||
      (primary && JSON.stringify(primary) !== JSON.stringify(info))
    )
      throw Error('Conflicting parcel pages')
    primary = info
    await tools.capture.save(page.replace('_', ''), reply)
  }
}

// Direct CSV selectors remain strings, including padding and leading zeroes.
async function fetch(context) {
  const row = context.input
  const keys = row && typeof row === 'object' && !Array.isArray(row) ? Object.keys(row) : []
  if (keys.length !== 1 || !['request_identifier', 'parcel_id'].includes(keys[0]) ||
      typeof row[keys[0]] !== 'string' || !row[keys[0]].trim()) {
    throw Error('INVALID_PARCEL_SELECTOR')
  }
  return acquireParcel({ ...context, input: { parcel_id: row[keys[0]] } })
}
    return fetch
  })(),
  s: (() => {
const pages = ['summary', 'transfers']
const clean = (s) =>
  String(s ?? '')
    .trim()
    .replace(/\s+/g, ' ')
const directions = /^(N|E|S|W|NE|SE|SW|NW)$/
const suffixes =
  'St Ave Blvd Rd Dr Ct Pl Pkwy Ln Ter Cir Way Aly Hwy Trl Sq Run Pike Pt Vw Path Walk Hl Rdg Row Park'.split(
    ' ',
  )
const unknown =
  /\b(?:UNKNOWN|UNK|UNDEFINED|NOT ASSIGNED|NOT APPLICABLE|NONAME|NO STREET|NOT KNOWN|NOT PROVIDED|UNDEVELOPED|NO NUMBER|SITUS|UNIDENTIFIED|NULL|NONE|TBD|TEST|PENDING|UNASSIGNED|UNNAMED|UNAVAILABLE|NO NAME|NO ADDRESS|NO SITUS|ADDRESS|UNDETERMINED|NOT AVAILABLE|VARIOUS|MULTIPLE|VACANT|NA|PO BOX|N A)\b/

function site(line, city = null, zip = null) {
  const value = clean(line).toUpperCase()
  const match =
    /^([1-9]\d*[A-Z]?) ([A-Z0-9'. -]+?)(?: (?:UNIT |APT |STE |SUITE |# ?)([A-Z0-9-]+))?$/.exec(
      value,
    )
  if (!match || unknown.test(value) || (match[3] && !/[A-Z1-9]/.test(match[3])))
    throw Error('Invalid property address')
  const words = match[2].split(' ')
  const post = directions.test(words.at(-1)) ? words.pop() : null
  const end = words.pop()
  const suffix =
    { AV: 'Ave', WY: 'Way', LA: 'Ln', HILL: 'Hl', RIDGE: 'Rdg', VIEW: 'Vw' }[end] ||
    suffixes.find((s) => s.toUpperCase() === end)
  const pre = directions.test(words[0]) ? words.shift() : null
  if (
    !suffix ||
    !words.length ||
    words.some(
      (w) => !/[A-Z]/.test(w) || directions.test(w) || /^(?:APT|UNIT|STE|SUITE|LOT|BLDG)$/.test(w),
    )
  )
    throw Error('Ambiguous street or unit')
  return {
    street_number: match[1],
    street_name: words.join(' '),
    street_suffix_type: suffix,
    street_pre_directional_text: pre,
    street_post_directional_text: post,
    unit_identifier: match[3] || null,
    route_number: null,
    city_name: city,
    postal_code: zip?.slice(0, 5) || null,
    plus_four_postal_code: zip?.slice(6) || null,
    county_name: 'Hamilton',
    state_code: 'OH',
    country_code: 'US',
  }
}

const origin = 'https://wedge.hcauditor.org'
const titles = {
  summary: 'Property Summary',
  appraisal: 'Appraisal Information',
  transfers: 'Transfer History',
  value_history: 'Value History',
  payment_details: 'Payment Details',
}
const text = (s) =>
  clean(
    s
      .replace(/<[^>]*>/g, ' ')
      .replace(/&amp;/g, '&')
      .replace(/&#39;|&apos;/g, "'")
      .replace(/&quot;/g, '"')
      .replace(/&nbsp;/g, ' '),
  )

function header(html, page) {
  const values = {}
  for (const [, k, v] of html.matchAll(/<dt\b[^>]*>([^<]+)<\/dt>\s*<dd>([^<]*)<\/dd>/g)) {
    if (Object.hasOwn(values, k)) throw Error('Duplicate parcel header')
    values[k] = text(v)
  }
  const pin = values['Parcel ID']
  const year = /^(20\d\d) Payable 20\d\d$/.exec(values['Tax Year'])?.[1]
  if (
    !/[1-9]/.test(pin?.slice(0, 13)) ||
    !/^\d{3}-\d{4}-\d{4}-\d{2}$/.test(pin) ||
    !year ||
    !html.includes('<title>' + titles[page] + ' | ' + pin + ' | ' + year + '</title>')
  )
    throw Error('Missing or conflicting Auditor identifiers')
  const full = pin.replaceAll('-', '')
  const path = '/view/re/' + full + '/' + year + '/'
  if (!html.includes('href="' + path + page + '" aria-current="page"'))
    throw Error('Incorrect Auditor page')
  return { id: '0' + full.slice(0, 11), path, year: Number(year), address: site(values.Address) }
}

async function acquireParcel({ input, tools, params }) {
  if (
    !input ||
    Object.keys(input).join() !== 'parcel_id' ||
    Object.keys(params || {}).length ||
    typeof input.parcel_id !== 'string' ||
    !/^0\d{11}$/.test(input.parcel_id) ||
    /^0+$/.test(input.parcel_id)
  )
    throw Error('Expected only a 12-digit Hamilton parcel_id')
  // The Auditor resolves book/page/parcel to the current record suffix and tax year.
  const key = input.parcel_id.slice(1)
  const entry = await tools.http.get(origin + '/view/re/' + key)
  const path = entry.headers.location
  if (
    entry.status !== 302 ||
    !/^\/view\/re\/\d{13}\/20\d\d\/summary$/.test(path) ||
    !path.startsWith('/view/re/' + key)
  )
    throw Error('No matching Auditor record redirect: HTTP ' + entry.status)
  let primary
  for (const page of pages) {
    const url = origin + path.replace(/summary$/, page)
    const reply = await tools.http.get(url)
    if (reply.status !== 200) throw Error('Auditor HTTP ' + reply.status)
    const info = header(reply.text(), page)
    if (
      info.id !== input.parcel_id ||
      origin + info.path + page !== url ||
      (primary && JSON.stringify(primary) !== JSON.stringify(info))
    )
      throw Error('Conflicting parcel pages')
    primary = info
    await tools.capture.save(page.replace('_', ''), reply)
  }
}

// Direct CSV selectors remain strings, including padding and leading zeroes.
async function fetch(context) {
  const row = context.input
  const keys = row && typeof row === 'object' && !Array.isArray(row) ? Object.keys(row) : []
  if (keys.length !== 1 || !['request_identifier', 'parcel_id'].includes(keys[0]) ||
      typeof row[keys[0]] !== 'string' || !row[keys[0]].trim()) {
    throw Error('INVALID_PARCEL_SELECTOR')
  }
  return acquireParcel({ ...context, input: { parcel_id: row[keys[0]] } })
}
    return fetch
  })()
}

// A single portal lookup per selector. Identical read requests share a response
// only within this fetch. Include the full query, headers and body in the key.
export async function fetch(context) {
  const cache = new Map()
  const evidence = []
  const http = {}
  for (const method of ['get', 'request']) {
    http[method] = async (...args) => {
      const key = JSON.stringify([method, args])
      if (!cache.has(key)) cache.set(key, context.tools.http[method](...args))
      return cache.get(key)
    }
  }
  for (const [section, read] of Object.entries(reports)) {
    const names = new Set()
    const capture = {
      async save(name, response) {
        if (names.has(name)) throw Error('DUPLICATE_CAPTURE')
        names.add(name)
        const existing = evidence.find(e => e.response === response && e.name === name)
        if (existing) existing.sections += section
        else evidence.push({ sections: section, name, response })
      }
    }
    await read({ ...context, tools: { ...context.tools, http, capture } })
    if (!names.size) throw Error('EMPTY_REPORT')
  }
  for (const { sections, name, response } of evidence) {
    await context.tools.capture.save(sections + '-' + name, response)
  }
}
