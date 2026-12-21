const clean = v => String(v ?? '').replace(/\s+/g, ' ').trim()
const upper = v => clean(v).toUpperCase()
const unknown = /\b(?:TBD|TBA|UNKNOWN|UNK|UNASSIGNED|UNNAMED|NONE|NULL|N A|NA|NO ADDRESS|NO NAME|NOT ASSIGNED|NOT AVAILABLE|NO SITUS|UNAVAILABLE|UNDETERMINED|UNLISTED|EXEMPT|WITHHELD|CONFIDENTIAL|REDACTED|RESTRICTED|VACANT|MULTIPLE|PO BOX|PRIVATE|PENDING|TEST|INVALID|X{2,})\b/
function address(line, locality) {
  const city = upper(locality).match(/^([A-Z][A-Z '-]+) (33[89]\d\d|342\d\d)(?:-(\d{4}))?$/)
  const street = upper(line).replace(/\./g, '').match(
    /^([1-9]\d*[A-Z]?) (?:(N|S|E|W|NE|NW|SE|SW) )?([A-Z0-9 '-]+?) (ST|RD|DR|LN|AVE?|TRL|CT|PL|WAY|CIR|TER|BLVD|PKWY|LOOP|RUN|CV|PT|PASS|XING|TRCE|BND|WALK|HWY|PATH|GLN|LNDG|SQ|PLZ|ROW)(?: (N|S|E|W|NE|NW|SE|SW))?(?: (?:- )?(?:APT |UNIT |STE |SUITE |# ?)([A-Z0-9]+(?:-[A-Z0-9]+)*))?$/
  )
  if (!city || !street || unknown.test(upper(line + ' ' + locality)) ||
      /\b(?:UNIT|BLDG|APT|STE|SUITE|OR|AND|N|S|E|W|NE|NW|SE|SW)\b/.test(street[3]) ||
      !/[A-Z]/.test(street[3]) || /^0+$/.test(street[6] || ''))
    throw Error('Missing or ambiguous Charlotte property address')
  const suffix = street[4] === 'AV' ? 'AVE' : street[4]
  return {
    street_number: street[1], street_pre_directional_text: street[2] || null,
    street_name: street[3], street_suffix_type: suffix[0] + suffix.slice(1).toLowerCase(),
    street_post_directional_text: street[5] || null, unit_identifier: street[6] || null,
    route_number: null, city_name: city[1], postal_code: city[2],
    plus_four_postal_code: city[3] || null, state_code: 'FL', county_name: 'Charlotte', country_code: 'US',
  }
}
const base = 'https://www.ccappraiser.com/'
const text = node => clean(node.text())
function parcel(id) {
  if (typeof id !== 'string' || !/^(?!0+$)\d{12}$/.test(id)) throw Error('Invalid Charlotte account')
  return id
}
function card($, id) {
  parcel(id)
  if (text($('h1')) !== 'Property Record Information for ' + id ||
      text($('title')) !== 'Charlotte County Property Appraiser - Real Property Record Card for ' + id ||
      $('meta[name="description"]').attr('content') !== 'Charlotte County Property Appraiser - Real Property Record Card for Parcel ' + id)
    throw Error('Missing or conflicting Charlotte account')
  function field(label) {
    const labelNode = $('strong').filter((_, el) => text($(el)) === label + ':')
    if (labelNode.length !== 1) throw Error('Missing or repeated ' + label)
    return text(labelNode.parent().next())
  }
  const site = address(field('Property Address'), field('Property City & Zip'))
  const use = upper(field('Current Use'))
  if (use.includes('CONDOMINIUM') && !site.unit_identifier) throw Error('Missing condo unit')
  return {site, use, field}
}
function years($) {
  const result = []
  $('input[onclick]').each((_, node) => {
    const year = $(node).attr('onclick').match(/RPSearchValueHistory\.asp\?yr=(\d{4})'/)?.[1]
    if (year) result.push(year)
  })
  if (new Set(result).size !== result.length || result.some(y => !/^20\d\d$/.test(y)))
    throw Error('Ambiguous tax history links')
  return result
}
async function acquireParcel({input, params, tools}) {
  if (Object.keys(input || {}).join() !== 'parcel_id' || Object.keys(params || {}).length)
    throw Error('Only parcel_id is accepted')
  const id = parcel(input.parcel_id)
  async function read(page, key, value, name) {
    const reply = await tools.http.request({
      method: 'GET', url: base + page, multiValueQueryString: { [key]: [value] },
    })
    if (reply.status !== 200) throw Error('Appraiser HTTP ' + reply.status)
    const html = reply.text()
    if (/sessionid|__VIEWSTATE|__RequestVerificationToken|access_token|set-cookie|captcha/i.test(html))
      throw Error('Unexpected private state or challenge')
    const $ = tools.cheerio.load(html)
    if (name === 'card') card($, id)
    else if (text($('h1')) !== 'Value History for ' + id + ' for the ' + value + ' Tax Roll')
      throw Error('Value history account or year mismatch')
    await tools.capture.save(name, reply)
    return $
  }
  const $ = await read('show_parcel.asp', 'acct', id, 'card')
  // The appraiser binds its own history links to the just-displayed parcel.
  // Use the HTTP client's ephemeral cookie jar, verifying each response independently.
  const first = years($)
  if (first.length !== 1) throw Error('Missing or ambiguous value history')
  const current = await read('RPSearchValueHistory.asp', 'yr', first[0], 'year-' + first[0])
  const linked = years(current)
  if (!linked.includes(first[0])) throw Error('Missing current roll')
  for (const year of linked)
    if (year !== first[0]) await read('RPSearchValueHistory.asp', 'yr', year, 'year-' + year)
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
