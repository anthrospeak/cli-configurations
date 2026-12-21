// Montgomery County, Pennsylvania. Personal noncommercial use only.
// https://propertyrecords.montcopa.org/pt/Forms/HtmlFrame.aspx?mode=content/search/disclaimers/SearchDisclaimer.htm
const clean = (v) =>
  String(v ?? '')
    .trim()
    .replace(/\s+/g, ' ')
function check(ok, why) {
  if (!ok) throw Error(why)
}
function validate(id) {
  check(
    typeof id === 'string' && /^(?!00|99)\d{12}$/.test(id),
    'Expected a 12-digit Montgomery parcel_id string',
  )
}
function address(line, zip = '') {
  const m =
    /^([1-9]\d{0,5}[A-Z]?) ([A-Z0-9][A-Z0-9 .'-]+?)(?: (?:APT |UNIT |STE |#)([A-Z0-9]+(?:-[A-Z0-9]+)?))?$/.exec(
      line,
    )
  check(
    m &&
      !/^9{4,}/.test(m[1]) &&
      !/\b(?:NA|N A|UNK|UNKNOWN|NONE|NULL|UNNAMED|UNASSIGNED|NOT ASSIGNED|NOT AVAILABLE|UNAVAILABLE|NO NAME|NO STREET|MISSING|UNDEFINED|TBD|TBA|VACANT|VARIOUS|MULTIPLE|ADDRESS|REDACTED|TEST|WITHHELD|BOX|AND|OR|X+)\b/.test(
        line,
      ),
    'Invalid property location',
  )
  const [, number, road, unit] = m,
    words = road.split(' ')
  const dir = (x) => /^(?:N|S|E|W|NE|NW|SE|SW)$/.test(x)
  const post = dir(words.at(-1)) ? words.pop() : null
  const suffix =
    'Ave St Rd Dr Ct Cir Ln Way Ter Blvd Pl Sq Pike Hwy Pkwy Trl Aly Path Run Row Walk Plz Loop Xing Mews'
      .split(' ')
      .find((s) => s.toUpperCase() === words.at(-1))
  check(suffix, 'Unrecognized street suffix')
  words.pop()
  const pre = dir(words[0]) ? words.shift() : null
  const name = words.join(' ')
  check(
    /[A-Z]/.test(name) &&
      !/\b(?:APT|UNIT|BLDG|STE|SUITE|LOT|RD|AVE|STREET|DR|LN|CT|\d+)\b/.test(name) &&
      !words.some(dir) &&
      !/^0+$/.test(unit),
    'Ambiguous street or unit',
  )
  check(!zip || /^1[89]\d{3}(?:-\d{4})?$/.test(zip), 'Invalid situs ZIP')
  return {
    country_code: 'US',
    state_code: 'PA',
    county_name: 'Montgomery',
    city_name: null,
    postal_code: zip.slice(0, 5) || null,
    plus_four_postal_code: zip.slice(6) || null,
    street_number: number,
    street_name: name,
    street_suffix_type: suffix,
    street_pre_directional_text: pre,
    street_post_directional_text: post,
    unit_identifier: unit || null,
    route_number: null,
  }
}
const modes = ['profileall', 'lot', 'asmt_last', 'assess_hist', 'sale_hist', 'residential']
const url = 'https://propertyrecords.montcopa.org/pt/datalets/datalet.aspx'
const query = (id, mode) => ({ mode: [mode], UseSearch: ['no'], pin: [id] })
function table($, name) {
  const t = $('table[id="' + name + '"]')
  check(t.length === 1, 'Missing or ambiguous ' + name)
  return t
}
function fields($, name) {
  const out = Object.create(null)
  table($, name)
    .find('tr')
    .each((_, r) => {
      const k = $(r).children('td.DataletSideHeading'),
        v = $(r).children('td.DataletData'),
        label = clean(k.text())
      if (!label && !clean($(r).text())) return
      check(
        k.length === 1 && v.length === 1 && label && (!(label in out) || label === 'Remarks'),
        'Unexpected ' + name + ' field ' + label,
      )
      out[label] = clean([out[label], v.text()].join(' '))
    })
  return out
}
function verify($, id, mode, profile) {
  validate(id)
  const get = (key) => {
    const node = $('input[id="' + key + '"]')
    check(node.length === 1, 'Missing or duplicate ' + key)
    return node.attr('value')
  }
  const year = get('hdTaxYear')
  check(
    /^20\d\d$/.test(year) &&
      clean($('title').text()) === 'Montgomery, Pennsylvania' &&
      clean($('td.DataletHeaderTop[align=left]').text()) === 'PARID: ' + id,
    'Conflicting Montgomery header',
  )
  for (const [key, v] of Object.entries({
    hdPin: id,
    hdXPin: id,
    hdJur: '046',
    hdXJur: '046',
    hdMode: mode.toUpperCase(),
    hdCard: '1',
  }))
    check(get(key) === v, 'Conflicting ' + key)
  const right = $('td.DataletHeaderBottom[align=right]'),
    line = clean(right.text())
  check(
    right.length === 1 &&
      !$('a.NavArrows[title="next page"]').length &&
      !/\b\d+ of \d+\b/.test(clean($('.holder').text())),
    'Ambiguous location or multiple cards',
  )
  const site = address(line)
  if (mode === 'profileall') {
    const p = fields($, 'Parcel')
    check(
      p.Parid === id.replace(/^(..)(..)(.....)(..)(.)$/, '$1-$2-$3-$4-$5') &&
        p['Property Location'] === line,
      'Conflicting parcel ID or situs',
    )
    check(
      p['Land Use Code'] === '1101' && p['Land Use Description'] === 'R - SINGLE FAMILY',
      'Expected single-family profile',
    )
    return { year, line, p, site }
  }
  check(year === profile.year && line === profile.line, 'Conflicting tax year or property location')
  return profile
}
async function acquireParcel({ input, params, tools }) {
  const id = input?.parcel_id
  validate(id)
  check(
    Object.keys(input).join() === 'parcel_id' && !Object.keys(params || {}).length,
    'Only parcel_id is accepted',
  )
  async function get(q) {
    const resp = await tools.http.request({ url, method: 'GET', multiValueQueryString: q })
    check(resp.status === 200, 'Montgomery County HTTP ' + resp.status)
    check(
      !/sessionid|access_token|auth_token|api_key|password|set-cookie|__RequestVerificationToken|g-recaptcha|grecaptcha\.|hcaptcha|cf-turnstile|access denied/i.test(
        resp.text(),
      ),
      'Restricted or sensitive response',
    )
    return resp
  }
  const pause = () => new Promise((resolve) => setTimeout(resolve, 1800))

  let profile
  for (const mode of modes) {
    if (profile) await pause()
    const response = await get(query(id, mode))
    profile = verify(tools.cheerio.load(response.text()), id, mode, profile)
    await tools.capture.save(mode.replace('_', ''), response)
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
