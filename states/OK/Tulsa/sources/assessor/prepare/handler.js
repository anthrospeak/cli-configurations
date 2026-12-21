const url = 'https://assessor.tulsacounty.org/Property/Info'
const tidy = (v) =>
  String(v ?? '')
    .replace(/\s+/g, ' ')
    .trim()
const cells = ($, tr) =>
  $(tr)
    .children('th,td')
    .toArray()
    .map((el) => tidy($(el).text()))
function field($, label) {
  const row = $('#modernPropertyInfo th')
    .filter((_, el) => tidy($(el).text()) === label)
    .parent()
  if (row.length !== 1 || row.children('td').length !== 1) throw Error('Missing or duplicate ' + label)
  return row.children('td')
}
const bad =
  /\b(?:UNKNOWN|UNK|NA|N A|N\/A|NO ADDRESS|NO SITUS|UNASSIGNED|UNAVAILABLE|UNNAMED|UNADDRESSED|VACANT|NONE|NULL|TBD|PENDING|INVALID|TEST|TBA|NOT ASSIGNED|NOT AVAILABLE|NOT PROVIDED|NOT APPLICABLE|UNDETERMINED|UNDEFINED|NO STREET|PO BOX|P O BOX)\b/
function situs(line) {
  if (!line || bad.test(line)) throw Error('Missing situs')
  const zip = / (74\d{3})(?:-?(\d{4}))?$/.exec(line)
  if (!zip) throw Error('Missing situs ZIP')
  const text = line.slice(0, zip.index)
  // The assessor prints a single line. Only split an explicit locality, without
  // guessing the city from the county name, owner mailing address or ZIP.
  const city =
    / (TULSA|BROKEN ARROW|SAND SPRINGS|BIXBY|JENKS|GLENPOOL|OWASSO|SPERRY|SKIATOOK|SAPULPA|CATOOSA|COWETA|COLLINSVILLE|LEONARD|MOUNDS|KIEFER|LOTSEE|LIBERTY)$/.exec(
      text,
    )
  if (!city) throw Error('Missing or ambiguous situs city')
  return {
    ...street(text.slice(0, city.index)),
    city_name: city[1],
    county_name: 'Tulsa',
    state_code: 'OK',
    country_code: 'US',
    postal_code: zip[1],
    plus_four_postal_code: zip[2] || null,
  }
}
function street(line) {
  const unit = / (?:# *|(?:UNIT|STE|APT|SUITE) )([A-Z0-9]+(?:-[A-Z0-9]+)?)$/.exec(line)
  const parts = (unit ? line.slice(0, unit.index) : line).split(' ')
  const street_number = parts.shift(),
    dir = /^(?:N|S|E|W|NE|NW|SE|SW)$/
  const pre = dir.test(parts[0]) ? parts.shift() : null
  const post = dir.test(parts.at(-1)) ? parts.pop() : null
  const suffix = {
    AV: 'Ave',
    AVE: 'Ave',
    ST: 'St',
    RD: 'Rd',
    DR: 'Dr',
    PL: 'Pl',
    PKWY: 'Pkwy',
    CT: 'Ct',
    CIR: 'Cir',
    BLVD: 'Blvd',
    HWY: 'Hwy',
    EXPY: 'Expy',
    LN: 'Ln',
    TER: 'Ter',
    TR: 'Trl',
    TRL: 'Trl',
    WAY: 'Way',
    SQ: 'Sq',
    PLZ: 'Plz',
  }[parts.pop()]
  const name = parts.join(' ')
  if (
    bad.test(line) ||
    !suffix ||
    !/^[1-9]\d*[A-Z]?$/.test(street_number) ||
    !(/^[1-9]\d*(?:ST|ND|RD|TH)?$/.test(name) || /^[A-Z][A-Z '-]*$/.test(name)) ||
    parts.some((x) => dir.test(x)) ||
    /\b(?:APT|STE|UNIT|SUITE|BLDG|LOT|BOX|AND|OR)\b/.test(name) ||
    /^0+$/.test(unit?.[1])
  )
    throw Error('Ambiguous property street or unit')
  return {
    street_number,
    street_name: name,
    street_pre_directional_text: pre,
    street_post_directional_text: post,
    street_suffix_type: suffix,
    unit_identifier: unit?.[1] || null,
    route_number: null,
  }
}
function verify($, account) {
  const header = $('#modernPropertyInfo h5').filter((_, el) => /^R\d/.test(tidy($(el).text())))
  const cell = field($, 'Situs Address'),
    line = tidy(cell.text())
  const id = tidy(field($, 'Parcel ID').text())
  if (
    header.length !== 1 ||
    tidy(header.text()) !== account ||
    !/^\d{5}-\d{2}-\d{2}-\d{5}$/.test(id) ||
    'R' + id.replace(/-/g, '') !== account ||
    cell.find('br').length ||
    tidy(header.next('h6').text()) !== line ||
    tidy($('title').text()) !== 'Tulsa County Assessor - ' + line
  )
    throw Error('Conflicting account, parcel or situs')
  return { pin: id.replace(/-/g, ''), address: situs(line.toUpperCase()) }
}
async function acquireParcel({ input, params, tools, ...extra }) {
  const id = input?.parcel_id
  if (
    typeof id !== 'string' ||
    !/^R?(?:\d{14}|\d{5}-\d{2}-\d{2}-\d{5})$/.test(id) ||
    !/[1-9]/.test(id) ||
    Object.keys(input).length !== 1 ||
    Object.keys(params || {}).length ||
    Object.keys(extra).length
  )
    throw Error('Expected only a Tulsa real parcel_id')
  const account = 'R' + id.replace(/[R-]/g, '')
  const response = await tools.http.request({
    method: 'GET',
    url,
    multiValueQueryString: { accountNo: [account] },
  })
  if (response.status !== 200) throw Error('Assessor HTTP ' + response.status)
  verify(tools.cheerio.load(response.text()), account)
  await tools.capture.save('property', response)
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
