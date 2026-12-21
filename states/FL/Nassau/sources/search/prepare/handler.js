const clean = (x) =>
  String(x ?? '')
    .trim()
    .replace(/\s+/g, ' ')
const origin = 'https://search.ncpafl.com'
function path(id) {
  // The appraiser's key puts range, township direction and township before section.
  if (typeof id !== 'string' || !/^\d{2}[0-9A-Z]{2}\d{2}[A-Z0-9]{12}$/.test(id) || /^0+$/.test(id))
    throw Error('Expected compact Nassau parcel ID')
  return '/parcel/' + id.slice(4, 6) + ' ' + id[3] + ' ' + id[2] + id.slice(0, 2) + id.slice(6)
}
const parcelUrl = (id) => origin + path(id).replaceAll(' ', '%20')
function street(s) {
  const m =
    /^([1-9]\d*[A-Z]?) (?:(N|S|E|W|NE|NW|SE|SW) )?([A-Z0-9 '-]+?) (AV|AVE|BLVD|BND|CIR|CRES|CT|CV|DR|HWY|LN|LOOP|PATH|PKWY|PL|PT|RD|RUN|ST|TER|TRCE|TRL|WAY|XING|WALK|PASS|SQ|GLN|LNDG|ROW)(?: (N|S|E|W|NE|NW|SE|SW))?(?: (?:UNIT |APT |SUITE |STE |# ?)?([A-Z0-9-]+))?$/.exec(
      s,
    )
  if (
    !m ||
    !/[A-Z]/.test(m[3]) ||
    /\b(?:X+|0+|NA|TBA|TBD|NONE|NULL|UNK|TEST|PRIVATE|PENDING|NO STREET|NO NAME|NO ADDRESS|NO CITY|NOT AVAILABLE|UNKNOWN|UNAVAILABLE|UNDETERMINED|UNASSIGNED|UNNAMED|NOT ASSIGNED|CONFIDENTIAL|MASKED|EXEMPT|VACANT|REDACTED|WITHHELD|UNIT|APT|STE|SUITE|PO BOX|MULTIPLE|INVALID|MISSING|NOT PROVIDED|UNLISTED|UNDEFINED|NOT APPLICABLE|NOT KNOWN|NO SITUS|NO LOCATION|ADDRESS|NONAME|TO BE ASSIGNED|UNDEVELOPED|UNDISCLOSED|UNIDENTIFIED)\b/.test(
      [m[3], m[6]].join(' '),
    ) ||
    /\b(?:ST|RD|DR|CT|BLVD|AVE|LN|WAY|PL) \d|\b(?:N|S|E|W|NE|NW|SE|SW)\b/.test(m[3]) ||
    (m[6] && !/^[A-Z0-9]+(?:-[A-Z0-9]+)*$/.test(m[6]))
  )
    throw Error('Missing or ambiguous street')
  return {
    street_number: m[1],
    street_pre_directional_text: m[2] || null,
    street_name: m[3],
    street_suffix_type: m[4] === 'AV' ? 'Ave' : m[4][0] + m[4].slice(1).toLowerCase(),
    street_post_directional_text: m[5] || null,
    unit_identifier: m[6] || null,
    city_name: null,
    postal_code: null,
    plus_four_postal_code: null,
    state_code: 'FL',
    country_code: 'US',
    route_number: null,
  }
}
function parcel($) {
  const pin = clean($('h1').text()).match(
    /^Parcel (\d\d-[A-Z0-9]{2}-\d\d-[A-Z0-9]{4}-[A-Z0-9]{4}-[A-Z0-9]{4})$/,
  )?.[1]
  if (!pin || $('h1').length !== 1) throw Error('Missing Nassau parcel heading')
  const id = pin.replaceAll('-', '')
  const table = $('.parcel-detail table.grid-1d')
  const refs = $('a[href$="/print"]')
  if (table.length !== 1 || refs.length !== 1 || refs.attr('href') !== path(id) + '/print')
    throw Error('Conflicting parcel record')
  const fields = {}
  table.find('tr').each((_, r) => {
    const label = clean($(r).find('th').text()),
      cell = $(r).find('td')
    if (
      !label ||
      Object.hasOwn(fields, label) ||
      cell.length !== 1 ||
      (label === 'Situs Address' && cell.find('br').length)
    )
      throw Error('Ambiguous parcel summary')
    fields[label] = clean(cell.text())
  })
  const line = fields['Situs Address']
  if (
    !line ||
    $('title').length !== 1 ||
    clean($('title').text()) !== line + ' - ' + pin + ' - Nassau County'
  )
    throw Error('Conflicting situs or parcel')
  const site = { ...street(line.toUpperCase()), county_name: 'Nassau' }
  const legal = clean($('section.legal').clone().find('h2').remove().end().text()) || null
  const use = fields['Use Code']?.match(/^(\d{4}): /)?.[1]
  if (!use) throw Error('Missing Nassau use code')
  const unit = legal?.match(/^UNIT\s+#?([A-Z0-9-]+)\b/i)?.[1]
  if (
    unit &&
    (/^(?:UNITS? [^ ]+ (?:AND|&|THRU|TO) |UNITS? [^ ]+,)/i.test(legal) ||
      (legal.match(/\bUNIT\s+#?[A-Z0-9-]+/gi) || []).length !== 1)
  )
    throw Error('Multiple legal units')
  if (
    (use.startsWith('04') && (!site.unit_identifier || /^UNITS\b/.test(legal))) ||
    (unit && unit !== site.unit_identifier) ||
    (site.unit_identifier && !/(?:UNIT |APT |SUITE |STE |# ?)[A-Z0-9-]+$/i.test(line) && !unit)
  )
    throw Error('Missing or conflicting unit evidence')
  const paths = new Set()
  $('a[href^="/trims/"]').each((_, a) => {
    const href = $(a).attr('href')
    if (!/^\/trims\/20\d{2}\//.test(href) || href.slice(12) !== pin)
      throw Error('Conflicting notice reference')
    paths.add(href)
  })
  if (!paths.size) throw Error('No linked Nassau tax notice')
  const noticeUrl = origin + [...paths].sort().pop()
  return { id, site, legal, fields, use, pin, noticeUrl }
}
async function acquireParcel({ input, params, tools }) {
  if (
    !input ||
    Array.isArray(input) ||
    Object.keys(input).join() !== 'parcel_id' ||
    Object.keys(params ?? {}).length
  )
    throw Error('Only parcel_id is supported')
  const response = await tools.http.get(parcelUrl(input.parcel_id))
  if (response.status !== 200) throw Error('Appraiser HTTP ' + response.status)
  const html = response.text()
  if (/__VIEWSTATE|access_token|csrf|sessionid|password|api_key|auth_token/i.test(html))
    throw Error('Unexpected session data')
  const { id, noticeUrl } = parcel(tools.cheerio.load(html))
  if (id !== input.parcel_id) throw Error('Parcel ID mismatch')
  const notice = await tools.http.get(noticeUrl)
  if (notice.status !== 200 || String.fromCharCode(...notice.body.slice(0, 5)) !== '%PDF-')
    throw Error('Missing notice PDF')
  await tools.capture.save('parcel', response)
  await tools.capture.save('notice', notice)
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
