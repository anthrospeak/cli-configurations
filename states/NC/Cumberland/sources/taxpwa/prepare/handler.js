const base = 'https://taxpwa.co.cumberland.nc.us/camapwa/'
const header = '#ctl00_PageHeader1_'
const content = '#ctl00_ContentPlaceHolder1_'
const clean = (s) =>
  String(s ?? '')
    .trim()
    .replace(/\s+/g, ' ')
    .toUpperCase()
const pin = /^\d{4}-\d{2}-\d{4}$/
function one($, selector) {
  const match = $(selector)
  if (match.length !== 1) throw Error('Missing or duplicate ' + selector)
  return match
}
function situs(line) {
  const m =
    /^([1-9]\d{0,6}[A-Z]?) (?:(N|S|E|W|NE|NW|SE|SW) )?([A-Z0-9][A-Z0-9' -]*) (ST|DR|RD|AVE|LN|CT|CIR|BLVD|PL|WAY|TRL|HWY|PKWY|TER|LOOP|RUN|PT|PATH)(?: (N|S|E|W|NE|NW|SE|SW))?(?: (?:APT |UNIT |STE |#)([A-Z0-9-]+))?$/.exec(
      line,
    )
  if (
    !m ||
    !/[A-Z]/.test(m[3]) ||
    /\b(UNKNOWN|UNK|UNASSIGNED|UNNAMED|VACANT|NONE|NULL|N A|NA|NO ADDRESS|NO SITUS|NO SITE|NO NAME|NO STREET|NOT ASSIGNED|NOT AVAILABLE|NOT PROVIDED|NOT APPLICABLE|UNAVAILABLE|UNDETERMINED|UNDEVELOPED|TAX PARCEL|UNADDRESSED|TEMPORARY|UNDESIGNATED|TO BE DETERMINED|VARIOUS|UNDEFINED|TBD|TBA|PENDING|MULTIPLE|ADDRESS|UNIT|APT|STE|SUITE|LOT|BLOCK)\b/.test(
      m[3],
    ) ||
    /^(?:[A-Z]|\d+) /.test(m[3]) ||
    /\b\d+\b/.test(m[3]) ||
    (m[6] && /^(?:0+|NA|UNKNOWN|NONE|NULL|TBD|UNASSIGNED|-+)$/.test(m[6]))
  )
    throw Error('Missing or ambiguous Cumberland location')
  return {
    street_number: m[1],
    street_pre_directional_text: m[2] || null,
    street_name: m[3],
    street_suffix_type: m[4][0] + m[4].slice(1).toLowerCase(),
    street_post_directional_text: m[5] || null,
    unit_identifier: m[6] || null,
    route_number: null,
    city_name: null,
    county_name: 'Cumberland',
    state_code: 'NC',
    country_code: 'US',
    postal_code: null,
    plus_four_postal_code: null,
  }
}
function identify($, id, name, prior) {
  const field = (k) => clean(one($, header + k).text())
  const pk = one($, header + 'hdnParcelPk').attr('value')
  const site = field('LocationAddressLabelInfo')
  const legal = field('PropertyDescriptionLabelInfo')
  const year = field('TaxYear')
  const owner = field('DetailsView1')
  const reid = field('ReidLabelInfo')
  const titles = {
    parcel: 'PROPERTY SUMMARY',
    building: 'BUILDING SUMMARY',
    deeds: 'OWNERSHIP HISTORY',
    land: 'LAND SUMMARY',
  }
  if (
    !pin.test(id) ||
    field('PinLabelInfo') !== id ||
    !/^[1-9]\d*$/.test(pk) ||
    reid !== id.replace(/-/g, '') + '000' ||
    !/^20\d\d$/.test(year) ||
    field('PageTitleLabel') !== titles[name] ||
    !legal ||
    !site ||
    !owner ||
    (prior &&
      (prior.pk !== pk ||
        prior.year !== year ||
        prior.site !== site ||
        prior.legal !== legal ||
        prior.owner !== owner))
  )
    throw Error('Conflicting or incomplete parcel identity on ' + name)
  const address = situs(site)
  if (
    name === 'building' &&
    (clean(one($, content + 'DetailsView1').text()) !== site ||
      clean(one($, content + 'TotalBldgCard').text()) !== '1')
  )
    throw Error('Building card or address conflict')
  return { pk, site, legal, year, owner, address }
}
function paths($, pk) {
  const pages = {
    building: ['Buildings', 'BuildingDetails.aspx?PARCELPK=' + pk + '&BldgCardNum=1&SectionNum=1'],
    land: ['Land', 'LandDetails.aspx?PARCELPK=' + pk],
    deeds: ['Deeds', 'DeedDetails.aspx?PARCELPK=' + pk],
  }
  for (const [name, [tab, path]] of Object.entries(pages)) {
    if (one($, header + tab + 'HyperLink').attr('href') !== path)
      throw Error('Unverified ' + name + ' link')
  }
  return Object.entries(pages).map(([name, [, path]]) => [name, path])
}
async function acquireParcel({ input, tools, params }) {
  const id = input?.parcel_id
  if (
    typeof id !== 'string' ||
    !pin.test(id) ||
    Object.keys(input).length !== 1 ||
    !Object.hasOwn(input, 'parcel_id') ||
    Object.keys(params || {}).length
  )
    throw Error('Expected only a Cumberland parcel_id')
  let record
  const queue = [['parcel', 'PropertySummary.aspx?PIN=' + id.replace(/-/g, '')]]
  for (const [name, path] of queue) {
    const response = await tools.http.request({ method: 'GET', url: base + path })
    if (response.status !== 200) throw Error('Cumberland ' + name + ' HTTP ' + response.status)
    const $ = tools.cheerio.load(response.text())
    const info = identify($, id, name, record)
    if (!record) {
      record = info
      queue.push(...paths($, info.pk))
    }
    await tools.capture.save(name, response)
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
