// Delaware County Board of Assessment, PA, iasWorld Public Access.
// Own use only. The county prohibits sale of its data.
const url = 'http://delcorealestate.co.delaware.pa.us/pt/Datalets/Datalet.aspx'
const query = (pin, mode) => ({ mode: [mode], UseSearch: ['no'], pin: [pin] })
const valid = (pin) => typeof pin === 'string' && /^\d{11}$/.test(pin) && !/^(?:0+|9+)$/.test(pin)
const clean = (s) =>
  String(s ?? '')
    .trim()
    .replace(/\s+/g, ' ')
const invalid =
  /\b(?:UNKNOWN|UNK|UNASSIGNED|UNNAMED|NOT ASSIGNED|NONE|NULL|NO NAME|NO STREET|NO ADDRESS|NO SITUS|NOT AVAILABLE|NOT APPLICABLE|VACANT|VARIOUS|MULTIPLE|PENDING|TBD|TBA|TEST|NA|ADDRESS|UNAVAILABLE|UNDEFINED|WITHHELD|REDACTED|BOX|LOT|BLDG|AND)\b/
function site(line, municipality, legal) {
  const match =
    /^([1-9]\d*[A-Z]?) ([A-Z0-9' -]+?)(?: (?:APT |UNIT |SUITE |STE |# ?)([A-Z0-9]+(?:-[A-Z0-9]+)*))?$/.exec(
      line,
    )
  if (!match || invalid.test(line) || invalid.test(municipality) || /^0+$/.test(match[3]))
    throw Error('Missing or invalid situs')
  const unit = match[3] || null
  const legalUnits = [...legal.toUpperCase().matchAll(/\b(?:UNIT|APT|STE|SUITE)\s*#?\s*([A-Z0-9-]+)\b/g)]
  if (
    legalUnits.some((m) => m[1] !== unit) ||
    (!unit && /\b(?:CONDO|CONDOMINIUM|UNIT|APT|SUITE)\b/i.test(legal))
  )
    throw Error('Missing or conflicting unit')
  const words = match[2].split(' ')
  const direction = /^(N|S|W|E|NE|NW|SE|SW)$/
  const post = direction.test(words.at(-1)) ? words.pop() : null
  const last = words.pop()
  const suffix =
    {
      AV: 'Ave',
      AVENUE: 'Ave',
      ROAD: 'Rd',
      STREET: 'St',
      TERR: 'Ter',
      TE: 'Ter',
      LA: 'Ln',
      LANE: 'Ln',
      DRIVE: 'Dr',
      COURT: 'Ct',
      CIRCLE: 'Cir',
    }[last] ||
    'Ave Blvd Cir Ct Dr Hwy Ln Pl Pkwy Rd Sq St Ter Trl Way Aly Loop Cv Pt Plz Row Walk Park Pass Run Path Bnd Ext Mews Hts Pike Rdg'
      .split(' ')
      .find((x) => x.toUpperCase() === last)
  const pre = direction.test(words[0]) ? words.shift() : null
  if (
    !suffix ||
    !words.length ||
    words.some((w) => direction.test(w) || !/[A-Z]/.test(w) || /^(APT|UNIT|STE|SUITE|N-A)$/.test(w))
  )
    throw Error('Ambiguous street or unit')
  return {
    street_number: match[1],
    street_name: words.join(' '),
    street_pre_directional_text: pre,
    street_post_directional_text: post,
    street_suffix_type: suffix,
    unit_identifier: unit,
    route_number: null,
    municipality_name: municipality,
    county_name: 'Delaware',
    state_code: 'PA',
    country_code: 'US',
    // Locality and ZIP on the owner panels are mailing fields.
    city_name: null,
    postal_code: null,
    plus_four_postal_code: null,
  }
}
function rows($, id) {
  const t = $('table[id="' + id + '"]')
  if (t.length !== 1) throw Error('Missing or duplicated table ' + id)
  return t
    .find('tr')
    .toArray()
    .map((tr) =>
      $(tr)
        .children('td,th')
        .toArray()
        .map((cell) => clean($(cell).text())),
    )
    .filter((row) => row.some(Boolean))
}
function fields($, id) {
  const out = Object.create(null)
  let last
  for (const row of rows($, id)) {
    const [key, value] = row
    if (row.length !== 2 || Object.hasOwn(out, key)) throw Error('Invalid or repeated field in ' + id)
    if (!key) {
      if (last !== 'Legal Description:') throw Error('Unexpected continuation in ' + id)
      out[last] = clean(out[last] + ' ' + value)
    } else {
      out[key] = value
      last = key
    }
  }
  return out
}
function identify($, pin, mode, previous) {
  function read(selector, attr) {
    const el = $(selector)
    if (el.length !== 1) throw Error('Missing or duplicate ' + selector)
    return attr ? el.attr(attr) : clean(el.text())
  }
  const hidden = (k) => read('#hd' + k, 'value')
  const year = hidden('TaxYear'),
    line = read('h1 td.DataletHeaderBottom[align=right]').toUpperCase()
  if (
    !valid(pin) ||
    hidden('Pin') !== pin ||
    hidden('XPin') !== pin ||
    hidden('Mode') !== mode.toUpperCase() ||
    hidden('Jur') !== '023' ||
    hidden('Card') !== '1' ||
    !/^20\d\d$/.test(year) ||
    +year > new Date().getUTCFullYear() + 1 ||
    read('h1 td.DataletHeaderTop[align=left]') !== 'PARID: ' + pin ||
    read('h1 td.DataletHeaderTop[align=right]') !== 'PROPERTY LOCATION:' ||
    $('a.NavArrows[title="next page"]').length
  )
    throw Error('Wrong or incomplete Delaware County parcel page')
  if (previous) {
    if (line !== previous.line || year !== previous.year) throw Error('Conflicting parcel headers')
    return previous
  }
  const parcel = fields($, 'Parcel'),
    legal = parcel['Legal Description:'] || ''
  const district = /^(\d{2}) ([A-Z][A-Z .'-]+)$/.exec(parcel['Municipality:'])
  if (
    !district ||
    district[1] !== pin.slice(0, 2) ||
    !parcel['Map Number:']?.startsWith(district[1] + '-') ||
    !parcel['Property Type:'] ||
    line !== parcel['Site Location:']?.toUpperCase()
  )
    throw Error('Conflicting municipality or site')
  return { year, line, parcel, legal, address: site(line, district[2], legal) }
}

const modes = ['profileall_pub', 'residential']
async function acquireParcel({ input, params, tools }) {
  const pin = input?.parcel_id
  if (
    !valid(pin) ||
    Array.isArray(input) ||
    Object.keys(input).join() !== 'parcel_id' ||
    Object.keys(params || {}).length
  )
    throw Error('Only an 11-digit Delaware parcel_id string is accepted')
  let record
  for (const mode of modes) {
    if (record) await new Promise((resolve) => setTimeout(resolve, 1800))
    const response = await tools.http.request({
      url,
      method: 'GET',
      multiValueQueryString: query(pin, mode),
    })
    if (response.status !== 200) throw Error('Delaware public access HTTP ' + response.status)
    const $ = tools.cheerio.load(response.text())
    record = identify($, pin, mode, record)
    await tools.capture.save(mode.replaceAll('_', '-'), response)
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
