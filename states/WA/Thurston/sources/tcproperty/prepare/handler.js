// Report sections from tcproperty.co.thurston.wa.us for a single parcel.
const reports = {
  c: (() => {
function selector(input, params) {
  if (
    !input ||
    Array.isArray(input) ||
    Object.keys(input).join() !== 'parcel_id' ||
    typeof input.parcel_id !== 'string' ||
    !/^(?:067-)?(?!0+$)\d{11}$/.test(input.parcel_id) ||
    Object.keys(params || {}).length
  )
    throw Error('Expected Thurston parcel_id only')
  return input.parcel_id.replace(/^067-/, '')
}
const clean = (v) =>
  String(v ?? '')
    .trim()
    .replace(/\s+/g, ' ')
    .toUpperCase()
function address(street, sub, city, zip) {
  const m =
    /^([1-9]\d{0,5}[A-Z]?) (?:(N|S|E|W|NE|NW|SE|SW) )?([A-Z0-9][A-Z0-9 '-]*?) (AVE|AV|AVENUE|ST|STREET|RD|ROAD|DR|DRIVE|BLVD|HWY|CIR|CT|COURT|LN|LANE|LP|LOOP|PL|PKWY|TER|TRL|WAY)(?: (N|S|E|W|NE|NW|SE|SW))?(?:,? (?:# ?|UNIT |APT |STE |SUITE )([A-Z0-9-]+))?$/.exec(
      clean(street),
    )
  const unit = clean(sub).replace(/^(?:# ?|UNIT |APT |STE |SUITE )/, '')
  const town = clean(city),
    postal = clean(zip)
  if (
    !m ||
    !/[A-Z]/.test(m[3]) ||
    /^9{4,}/.test(m[1]) ||
    /\b(N|S|E|W|NE|NW|SE|SW|APT|UNIT|STE|SUITE|LOT|BLDG|PO BOX|P O BOX)\b/.test(
      m[3],
    ) ||
    /\b(NO ADDRESS|NO SITE|NO SITUS|UNKNOWN|UNASSIGNED|NOT ASSIGNED|UNNAMED|UNAVAILABLE|NOT AVAILABLE|INVALID|REDACTED|WITHHELD|NO NAME|TBD|NONE|NULL|N A|NA|UNK|XXX+|VACANT|MULTIPLE|PENDING)\b/.test(
      [m[3], town, unit, m[6]].join(' '),
    ) ||
    (unit && m[6] && m[6] !== unit) ||
    (unit && !/^[A-Z0-9][A-Z0-9-]*$/.test(unit)) ||
    /^[-0]+$/.test(unit || m[6]) ||
    (town && !/^[A-Z][A-Z '-]+$/.test(town)) ||
    (postal && !/^98\d{3}(-?\d{4})?$/.test(postal))
  )
    throw Error('Missing, conflicting or unsupported Thurston situs')
  const suffix =
    {
      AV: 'Ave',
      AVENUE: 'Ave',
      STREET: 'St',
      ROAD: 'Rd',
      DRIVE: 'Dr',
      COURT: 'Ct',
      LANE: 'Ln',
      LP: 'Loop',
    }[m[4]] || m[4][0] + m[4].slice(1).toLowerCase()
  return {
    street_number: m[1],
    street_pre_directional_text: m[2] || null,
    street_name: m[3],
    street_suffix_type: suffix,
    street_post_directional_text: m[5] || null,
    unit_identifier: unit || m[6] || null,
    route_number: null,
    city_name: town || null,
    state_code: 'WA',
    county_name: 'Thurston',
    country_code: 'US',
    postal_code: postal.slice(0, 5) || null,
    plus_four_postal_code: postal.length > 5 ? postal.slice(-4) : null,
  }
}
const pages = ['basic', 'card', 'sales', 'account']
const origin = 'https://tcproperty.co.thurston.wa.us'
function request(page, id) {
  if (typeof id !== 'string' || !/^(?!0+$)\d{11}$/.test(id))
    throw Error('Invalid parcel number')
  if (page === 'account')
    return {
      method: 'GET',
      url: origin + '/ascendweb/parcelinfopaytaxes.aspx',
      multiValueQueryString: { parcel_number: [id] },
    }
  return {
    method: 'GET',
    url: origin + '/propsql/' + (page === 'card' ? 'basic_p' : page) + '.asp',
    multiValueQueryString:
      page === 'card' ? { pn: [id] } : { fe: ['PR'], pn: [id] },
  }
}
function href(page, id) {
  const req = request(page, id)
  return (
    req.url +
    '?' +
    Object.entries(req.multiValueQueryString)
      .map(([k, [v]]) => k + '=' + v)
      .join('&')
  )
}
const text = (v) =>
  String(v ?? '')
    .replace(/\s+/g, ' ')
    .trim()
function rows($, scope = 'tr') {
  return $(scope)
    .toArray()
    .map((tr) =>
      $(tr)
        .children('th,td')
        .toArray()
        .map((c) => text($(c).text())),
    )
}
function single(values, label) {
  if (values.length !== 1 || !values[0])
    throw Error('Missing or ambiguous ' + label)
  return values[0]
}
function field(table, label) {
  return single(
    table.filter((r) => r[0] === label).map((r) => r[1]),
    label,
  )
}
function parsePage($, page, id, previous) {
  const table = page === 'account' ? [] : rows($)
  const record = previous || { id, docs: {} }
  if (page === 'card') {
    if (
      single(
        table
          .filter((r) => /^Parcel Number: \d{11}$/.test(r[0]))
          .map((r) => r[0]),
        'card',
      ) !==
        'Parcel Number: ' + id ||
      clean(field(table, 'Situs Address:')) !== record.street
    )
      throw Error('Conflicting property card')
  } else if (page === 'account') {
    // A+ links this parcel's own Property Account Summary. Read only the
    // labeled site header after checking the exact tab URL and parcel.
    const get = (k) =>
      single(
        $('#MainContent_m' + k)
          .toArray()
          .map((e) => text($(e).text())),
        k,
      )
    const m = /^(.+?)\s*,\s*([^,]+), WA (98\d{3}(?:-\d{4})?)$/.exec(
      get('SitusAddress'),
    )
    if (
      get('ParcelNumber') !== id ||
      !m ||
      clean(m[1]) !== record.street ||
      clean(m[2]) !== record.site.city_name
    )
      throw Error('Conflicting property account')
    record.site = address(m[1], null, m[2], m[3])
  } else {
    const header = single(
      $('b')
        .toArray()
        .map((e) => text($(e).text()))
        .filter((t) => /^Property:/.test(t)),
      'property number',
    )
    if (
      header !== 'Property: ' + id ||
      !$('th')
        .toArray()
        .some((e) => clean($(e).text()) === page.toUpperCase() + ' INFORMATION')
    )
      throw Error('Wrong A+ record')
    if (page === 'basic') {
      const line = /^([^,]+),\s*([^,]+)$/.exec(field(table, 'Situs Address:'))
      if (!line) throw Error('Missing or ambiguous property street')
      record.street = clean(line[1])
      record.site = address(line[1], null, line[2], null)
      const links = $('a[href]')
        .toArray()
        .map((a) => $(a).attr('href'))
      for (const tab of pages.slice(1)) {
        const expected = href(tab, id)
        if (
          !links.includes(expected) &&
          !links.includes(expected.replace(origin + '/propsql/', ''))
        )
          throw Error('Missing parcel tab ' + tab)
      }
    }
  }
  record.docs[page] = $
  return record
}

async function acquireParcel({ input, params, tools }) {
  const id = selector(input, params)
  let record
  for (const page of pages) {
    if (record) await new Promise((resolve) => setTimeout(resolve, 1100))
    const r = await tools.http.request(request(page, id))
    if (r.status !== 200) throw Error('Thurston HTTP ' + r.status)
    const html = r.text()
    if (
      /__RequestVerificationToken|access_token|sessionid|auth_token|api_key|set-cookie/i.test(
        html,
      )
    )
      throw Error('Unexpected authentication material')
    record = parsePage(tools.cheerio.load(html), page, id, record)
    await tools.capture.save(page, r)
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
function selector(input, params) {
  if (
    !input ||
    Array.isArray(input) ||
    Object.keys(input).join() !== 'parcel_id' ||
    typeof input.parcel_id !== 'string' ||
    !/^(?:067-)?(?!0+$)\d{11}$/.test(input.parcel_id) ||
    Object.keys(params || {}).length
  )
    throw Error('Expected Thurston parcel_id only')
  return input.parcel_id.replace(/^067-/, '')
}
const clean = (v) =>
  String(v ?? '')
    .trim()
    .replace(/\s+/g, ' ')
    .toUpperCase()
function address(street, sub, city, zip) {
  const m =
    /^([1-9]\d{0,5}[A-Z]?) (?:(N|S|E|W|NE|NW|SE|SW) )?([A-Z0-9][A-Z0-9 '-]*?) (AVE|AV|AVENUE|ST|STREET|RD|ROAD|DR|DRIVE|BLVD|HWY|CIR|CT|COURT|LN|LANE|LP|LOOP|PL|PKWY|TER|TRL|WAY)(?: (N|S|E|W|NE|NW|SE|SW))?(?:,? (?:# ?|UNIT |APT |STE |SUITE )([A-Z0-9-]+))?$/.exec(
      clean(street),
    )
  const unit = clean(sub).replace(/^(?:# ?|UNIT |APT |STE |SUITE )/, '')
  const town = clean(city),
    postal = clean(zip)
  if (
    !m ||
    !/[A-Z]/.test(m[3]) ||
    /^9{4,}/.test(m[1]) ||
    /\b(N|S|E|W|NE|NW|SE|SW|APT|UNIT|STE|SUITE|LOT|BLDG|PO BOX|P O BOX)\b/.test(
      m[3],
    ) ||
    /\b(NO ADDRESS|NO SITE|NO SITUS|UNKNOWN|UNASSIGNED|NOT ASSIGNED|UNNAMED|UNAVAILABLE|NOT AVAILABLE|INVALID|REDACTED|WITHHELD|NO NAME|TBD|NONE|NULL|N A|NA|UNK|XXX+|VACANT|MULTIPLE|PENDING)\b/.test(
      [m[3], town, unit, m[6]].join(' '),
    ) ||
    (unit && m[6] && m[6] !== unit) ||
    (unit && !/^[A-Z0-9][A-Z0-9-]*$/.test(unit)) ||
    /^[-0]+$/.test(unit || m[6]) ||
    (town && !/^[A-Z][A-Z '-]+$/.test(town)) ||
    (postal && !/^98\d{3}(-?\d{4})?$/.test(postal))
  )
    throw Error('Missing, conflicting or unsupported Thurston situs')
  const suffix =
    {
      AV: 'Ave',
      AVENUE: 'Ave',
      STREET: 'St',
      ROAD: 'Rd',
      DRIVE: 'Dr',
      COURT: 'Ct',
      LANE: 'Ln',
      LP: 'Loop',
    }[m[4]] || m[4][0] + m[4].slice(1).toLowerCase()
  return {
    street_number: m[1],
    street_pre_directional_text: m[2] || null,
    street_name: m[3],
    street_suffix_type: suffix,
    street_post_directional_text: m[5] || null,
    unit_identifier: unit || m[6] || null,
    route_number: null,
    city_name: town || null,
    state_code: 'WA',
    county_name: 'Thurston',
    country_code: 'US',
    postal_code: postal.slice(0, 5) || null,
    plus_four_postal_code: postal.length > 5 ? postal.slice(-4) : null,
  }
}
const pages = ['basic', 'value', 'account']
const origin = 'https://tcproperty.co.thurston.wa.us'
function request(page, id) {
  if (typeof id !== 'string' || !/^(?!0+$)\d{11}$/.test(id))
    throw Error('Invalid parcel number')
  if (page === 'account')
    return {
      method: 'GET',
      url: origin + '/ascendweb/parcelinfopaytaxes.aspx',
      multiValueQueryString: { parcel_number: [id] },
    }
  return {
    method: 'GET',
    url: origin + '/propsql/' + page + '.asp',
    multiValueQueryString:
      page === 'basic_p' ? { pn: [id] } : { fe: ['PR'], pn: [id] },
  }
}
function href(page, id) {
  const req = request(page, id)
  return (
    req.url +
    '?' +
    Object.entries(req.multiValueQueryString)
      .map(([k, [v]]) => k + '=' + v)
      .join('&')
  )
}
const text = (v) =>
  String(v ?? '')
    .replace(/\s+/g, ' ')
    .trim()
function rows($, scope = 'tr') {
  return $(scope)
    .toArray()
    .map((tr) =>
      $(tr)
        .children('th,td')
        .toArray()
        .map((c) => text($(c).text())),
    )
}
function single(values, label) {
  if (values.length !== 1 || !values[0])
    throw Error('Missing or ambiguous ' + label)
  return values[0]
}
function field(table, label) {
  return single(
    table.filter((r) => r[0] === label).map((r) => r[1]),
    label,
  )
}
function parsePage($, page, id, previous) {
  const table = rows($)
  const record = previous || { id, docs: {} }
  if (page === 'basic_p') {
    if (
      single(
        table.filter((r) => /^Parcel Number:/.test(r[0])).map((r) => r[0]),
        'card',
      ) !==
        'Parcel Number: ' + id ||
      clean(field(table, 'Situs Address:')) !== record.street
    )
      throw Error('Conflicting property card')
  } else if (page === 'account') {
    const get = (k) =>
      single(
        $('#MainContent_m' + k)
          .toArray()
          .map((e) => text($(e).text())),
        k,
      )
    const m = /^(.+?)\s*,\s*([^,]+), WA (98\d{3}(?:-\d{4})?)$/.exec(
      get('SitusAddress'),
    )
    if (
      get('ParcelNumber') !== id ||
      !m ||
      clean(m[1]) !== record.street ||
      clean(m[2]) !== record.site.city_name
    )
      throw Error('Conflicting property account')
    record.site = address(m[1], null, m[2], m[3])
  } else {
    const header = single(
      $('b')
        .toArray()
        .map((e) => text($(e).text()))
        .filter((t) => /^Property:/.test(t)),
      'property number',
    )
    if (
      header !== 'Property: ' + id ||
      !$('th')
        .toArray()
        .some((e) => clean($(e).text()) === page.toUpperCase() + ' INFORMATION')
    )
      throw Error('Wrong A+ record')
    if (page === 'basic') {
      const line = /^([^,]+),\s*([^,]+)$/.exec(field(table, 'Situs Address:'))
      if (!line) throw Error('Missing or ambiguous property street')
      record.street = clean(line[1])
      record.site = address(line[1], null, line[2], null)
      const links = $('a[href]')
        .toArray()
        .map((a) => $(a).attr('href'))
      for (const tab of pages.slice(1)) {
        const expected = href(tab, id)
        if (
          !links.includes(expected) &&
          !links.includes(expected.replace(origin + '/propsql/', ''))
        )
          throw Error('Missing parcel tab ' + tab)
      }
    }
  }
  record.docs[page] = $
  return record
}

async function acquireParcel({ input, params, tools }) {
  const id = selector(input, params)
  let record
  for (const page of pages) {
    if (record) await new Promise((resolve) => setTimeout(resolve, 1100))
    const r = await tools.http.request(request(page, id))
    if (r.status !== 200) throw Error('Thurston HTTP ' + r.status)
    const html = r.text()
    if (
      /__RequestVerificationToken|access_token|sessionid|auth_token|api_key|set-cookie/i.test(
        html,
      )
    )
      throw Error('Unexpected authentication material')
    record = parsePage(tools.cheerio.load(html), page, id, record)
    await tools.capture.save(page, r)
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
