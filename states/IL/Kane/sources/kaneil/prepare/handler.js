const pinPattern = /^(?!0{10}$)\d{10}$/
const clean = (s) => (typeof s === 'string' ? s.trim().replace(/\s+/g, ' ').toUpperCase() : '')
function siteAddress(line, city, state, zip) {
  const bad =
    /\b(?:UNKNOWN|UNK|UNASSIGNED|UNNAMED|TBD|VACANT|NO ADDRESS|NOT AVAILABLE|NO SITUS|UNAVAILABLE|NO NAME|NONE|NULL|UNDETERMINED|NOT ASSIGNED|UNDEVELOPED|WITHHELD|REDACTED|PENDING|PLACEHOLDER|NA|MISSING|CONFIDENTIAL|PO BOX)\b/
  const site = clean(line).replaceAll('.', '')
  city = clean(city)
  const m =
    /^((?:0*[1-9]\d*[A-Z]?|\d{1,3}[NSEW]\d{3,4})) (.+?)(?: (?:#\s*|UNIT |APT |STE |SUITE )([A-Z0-9]+(?:-[A-Z0-9]+)*))?$/.exec(
      site,
    )
  if (
    !m ||
    bad.test(site) ||
    bad.test(city) ||
    !/^([A-Z][A-Z '-]+)$/.test(city) ||
    clean(state) !== 'IL' ||
    !/^60\d{3}(-\d{4})?$/.test(clean(zip))
  )
    throw Error('Invalid Kane site address')
  const parts = m[2].split(' '),
    dir = /^(N|NE|NW|S|SE|SW|E|W)$/
  const pre = dir.test(parts[0]) ? parts.shift() : null
  const post = dir.test(parts.at(-1)) ? parts.pop() : null
  const full = {
    STREET: 'ST',
    LANE: 'LN',
    AVENUE: 'AVE',
    ROAD: 'RD',
    COURT: 'CT',
    PLACE: 'PL',
    DRIVE: 'DR',
    CIRCLE: 'CIR',
    BOULEVARD: 'BLVD',
    PARKWAY: 'PKWY',
    TERRACE: 'TER',
    TRAIL: 'TRL',
  }
  const suffixes =
    'St Ln Ave Rd Ct Pl Dr Cir Blvd Pkwy Ter Trl Sq Way Path Walk Run Loop Xing Pt Trce Plz Hwy Aly Row Hts Grv Gln Rdg Cv Crk Mnr Park'.split(
      ' ',
    )
  const last = parts.at(-1)
  const suffix = suffixes.find((x) => x.toUpperCase() === (full[last] || last))
  if (suffix) parts.pop()
  const name = parts.join(' ')
  const route = /^(?:IL |US |STATE )?(?:ROUTE|RTE|HWY) (\d+[A-Z]?)$/.exec(name)
  if (
    (!suffix && !route) ||
    !/[A-Z]/.test(name) ||
    !/^[A-Z0-9 '-]+$/.test(name) ||
    dir.test(name) ||
    /\b(?:UNIT|APT|STE|SUITE|BLDG|LOT|REAR|FL|AND|OR|FLOOR|RD|DR|LN|AVE|BLVD|CT|PL|STREET|ROAD|DRIVE)\b/.test(
      name,
    ) ||
    (!route && /\b\d+\b/.test(name))
  )
    throw Error('Ambiguous site street or unit')
  return {
    country_code: 'US',
    state_code: 'IL',
    county_name: 'Kane',
    city_name: city,
    postal_code: clean(zip).slice(0, 5),
    plus_four_postal_code: clean(zip).split('-')[1] || null,
    street_number: m[1],
    street_name: name,
    street_suffix_type: suffix || null,
    street_pre_directional_text: pre,
    street_post_directional_text: post,
    unit_identifier: m[3] || null,
    route_number: route?.[1] || null,
  }
}

const root = 'https://kaneil.devnetwedge.com/parcel/view/'
function overview($, id, prior = false) {
  const box = $('#Overview1')
  function field(label) {
    const x = box.find('.inner-label').filter((_, el) => clean($(el).text()) === label)
    if (x.length !== 1 || !x.next().hasClass('inner-value'))
      throw Error('Missing or ambiguous ' + label)
    return x.next()
  }
  const text = (k) => clean(field(k).text())
  const year = clean(field('TAX YEAR').find('p span').first().text())
  if (
    !pinPattern.test(id) ||
    clean($('title').text()) !== 'PARCEL DETAILS FOR ' + id ||
    text('PARCEL NUMBER') !== id.replace(/^(..)(..)(...)(...)$/, '$1-$2-$3-$4') ||
    !/^(?:19|20)\d\d$/.test(year) ||
    !clean($('body').text()).includes('KANE COUNTY PROPERTY TAX INQUIRY')
  )
    throw Error('Wrong parcel or tax year')
  const raw = field('SITE ADDRESS').text().trim()
  const m = /^([^\r\n]+)\r?\n\s*([^,\r\n]+),\s*([A-Z]{2})\s+(\d{5}(?:-\d{4})?)$/i.exec(raw)
  if (!m && (!prior || raw)) throw Error('Missing or ambiguous site address')
  const address = m ? siteAddress(...m.slice(1)) : null
  const legal =
    text('LEGAL DESCRIPTION (NOT FOR USE IN DEEDS OR OTHER TRANSACTIONAL DOCUMENTS)') || null
  const years = box
    .find('a[href^="/parcel/view/"]')
    .toArray()
    .map((a) => {
      const path = $(a).attr('href'),
        y = path.split('/').at(-1)
      if (
        !/^(?:19|20)\d\d$/.test(y) ||
        path !== '/parcel/view/' + id + '/' + y ||
        clean($(a).find('span').first().text()) !== 'TAX YEAR ' + y
      )
        throw Error('Wrong year link')
      return y
    })
  if (!years.includes(year) || new Set(years).size !== years.length)
    throw Error('Invalid annual history')
  return { address, year, legal, years, text }
}

function selector(input, params) {
  if (
    !input ||
    Array.isArray(input) ||
    Object.keys(input).join() !== 'parcel_id' ||
    Object.keys(params ?? {}).length ||
    typeof input.parcel_id !== 'string' ||
    !pinPattern.test(input.parcel_id)
  )
    throw Error('Expected only parcel_id as a ten-digit Kane PIN')
  return input.parcel_id
}

async function page(tools, id, year) {
  const url = root + id
  let res = await tools.http.get(year ? url + '/' + year : url)
  if (!year && res.status === 302) {
    const target = res.headers.location,
      y = target?.split('/').at(-1)
    if (!/^20\d\d$/.test(y) || !['/parcel/view/' + id + '/' + y, url + '/' + y].includes(target))
      throw Error('Unexpected parcel redirect')
    res = await tools.http.get(url + '/' + y)
  }
  if (res.status !== 200) throw Error('Kane parcel HTTP ' + res.status)
  if (/token|sessionid|set-cookie|password|bearer|api_key|csrf/i.test(res.text()))
    throw Error('Unexpected session data')
  const info = overview(tools.cheerio.load(res.text()), id, !!year)
  if (
    (year && year !== info.year) ||
    (res.url !== url + '/' + info.year && (year || res.url !== url))
  )
    throw Error('Tax year mismatch')
  return { res, info }
}

async function acquireParcel({ input, params, tools }) {
  const id = selector(input, params)
  const { res, info } = await page(tools, id)
  await tools.capture.save('parcel', res)
  const prior = info.years.filter((x) => x !== info.year)
  // Fetch only the annual detail links printed on this PIN's overview.
  for (let i = 0; i < prior.length; i += 2) {
    const pages = await Promise.all(prior.slice(i, i + 2).map((y) => page(tools, id, y)))
    for (const p of pages) await tools.capture.save('year' + p.info.year, p.res)
  }
}

// Direct CSV selectors remain strings, including padding and leading zeroes.
export async function fetch(context) {
  const row = context.input
  const keys = row && typeof row === 'object' && !Array.isArray(row) ? Object.keys(row) : []
  if (keys.length !== 1 || !['request_identifier', 'parcel_id'].includes(keys[0]) ||
      typeof row[keys[0]] !== 'string' || !row[keys[0]].trim()) {
    throw Error('INVALID_PARCEL_SELECTOR')
  }
  return acquireParcel({ ...context, input: { parcel_id: row[keys[0]] } })
}
