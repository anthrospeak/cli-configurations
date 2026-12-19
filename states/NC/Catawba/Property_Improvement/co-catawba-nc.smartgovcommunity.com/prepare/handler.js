const origin = 'https://co-catawba-nc.smartgovcommunity.com'
const search = origin + '/ApplicationPublic/ApplicationSearchAdvanced'
const landing = origin + '/PermittingPublic/PermitLandingPagePublic/Index/'
const clean = (s) =>
  String(s ?? '')
    .trim()
    .replace(/\s+/g, ' ')
const guid = /^[a-f\d]{8}-(?:[a-f\d]{4}-){3}[a-f\d]{12}$/
const types = {
  'Residential New Single Family Permit':['ResidentialConstruction','New'],
  'Residential Duplex or Townhouse Permit':['ResidentialConstruction'],
  'Residential Accessory Structure Permit':['ResidentialConstruction'],
  'Residential Alteration Permit':['ResidentialConstruction','Alteration'],
  'Residential Addition Permit':['BuildingAddition','Addition'],
  'Commercial Alteration Permit':['CommercialConstruction','Alteration'],
  'Commercial New Construction Permit':['CommercialConstruction','New'],
  'Residential Pool or Spa Permit':['PoolSpaInstallation'],
  'Mechanical/HVAC Permit':['MechanicalHVAC'],
  'Ventilation Permit':['MechanicalHVAC'],
  'Electrical Permit':['Electrical'], 'Plumbing Permit':['Plumbing'],
  'Gas Piping Permit':['GasInstallation'], 'Demolition Permit':['Demolition','Remove'],
  'Well Permit':['WellPermit']
}
const parseDay = (value) => {
  const match = /^(\d{1,2})\/(\d{1,2})\/(\d{4})$/.exec(clean(value))
  if (!match) throw Error('Invalid portal date')
  const day =
    match[3] + '-' + match[1].padStart(2, '0') + '-' + match[2].padStart(2, '0')
  if (new Date(day).toISOString().slice(0, 10) !== day)
    throw Error('Invalid calendar date')
  return day
}
function validateRow(row) {
  if (
    !row ||
    Object.keys(row).sort().join() !== 'id,issued,number,place,street,type' ||
    !Object.values(row).every((v) => typeof v === 'string' && v === clean(v)) ||
    !guid.test(row.id) ||
    !/^[A-Z0-9-]+$/.test(row.number) ||
    !/^\d{4}-\d\d-\d\d$/.test(row.issued) ||
    new Date(row.issued).toISOString().slice(0, 10) !== row.issued ||
    !Object.hasOwn(types,row.type)
  )
    throw Error('Expected one unchanged Catawba search result')
}
// The public form posts a random event marker around the client timestamp.
// Use only for the search. Capture the anonymous, directly addressable permit.
function marker() {
  const letter = () => String.fromCharCode(97 + Math.floor(Math.random() * 26))
  const text = letter() + Math.floor(Date.now() / 1000) * 1000 + letter()
  const n = Math.floor(Math.random() * 10)
  return text.slice(0, n) + letter() + letter() + letter() + text.slice(n)
}
export async function list({ from, to, params, tools }) {
  if (
    Object.keys(params ?? {}).length ||
    ![from, to].every(
      (day) =>
        typeof day === 'string' &&
        /^\d{4}-\d\d-\d\d$/.test(day) &&
        new Date(day).toISOString().slice(0, 10) === day,
    ) ||
    to < from
  )
    throw Error('Expected issue dates only')
  let scanned = 0
  const rows = [],
    seen = new Set()
  for (let t = Date.parse(from); t <= Date.parse(to); t += 86400000) {
    const day = new Date(t).toISOString().slice(0, 10)
    const date = day.slice(5, 7) + '/' + day.slice(8) + '/' + day.slice(0, 4)
    const page = await tools.http.get(search)
    if (page.status !== 200) throw Error('Advanced search unavailable')
    const conv = tools.cheerio
      .load(page.text())('input[name="_conv"]')
      .attr('value')
    if (!/^\d+$/.test(conv)) throw Error('Missing search form')
    const body =
      '_conv=' +
      conv +
      '&Module=Permitting&IssuedOn=' +
      encodeURIComponent(date + ' To ' + date)
    const submit = (action, extra, headers) =>
      tools.http.request({
        method: 'POST',
        url: search + '/' + action,
        headers: {
          'Content-Type': 'application/x-www-form-urlencoded',
          ...headers,
        },
        body: body + extra,
      })
    const check = await submit('ValidateFormEntries', '', {
      'X-Requested-With': 'XMLHttpRequest',
    })
    if (check.status !== 200 || check.json().status !== 'success')
      throw Error('Issue date rejected')
    const result = await submit(
      'Search',
      '&__submitFormValidator__=' + marker(),
    )
    if (result.status !== 200) throw Error('Search failed: ' + result.status)
    let expected,
      count = 0
    for (let index = 0; ; index++) {
      const res =
        index === 0
          ? result
          : await submit(
              'SearchPage',
              '&_applicationSearchPage=' +
                index +
                '&ILS-Ajax=Y&__submitFormValidator__=' +
                marker(),
              { 'X-Requested-With': 'XMLHttpRequest' },
            )
      if (res.status !== 200) throw Error('Portal pagination failed')
      const $ = tools.cheerio.load(res.text()),
        scope = index ? $.root() : $('#search-results')
      if (
        !index &&
        !scope.find('.search-result-item').length &&
        /^No results found\b/i.test(clean(scope.text()))
      )
        break
      const label = clean(scope.find('.muted').text())
      const total = /^(?:Page (\d+) of )?(\d+) results?$/i.exec(label)
      const items = scope.find('.search-result-item')
      if (
        !total ||
        Number(total[1] || 1) !== index + 1 ||
        (index && Number(total[2]) !== expected)
      )
        throw Error('Missing or changed result count')
      expected = Number(total[2])
      if (
        count + items.length > expected ||
        (!items.length && count < expected)
      )
        throw Error('Incomplete day')
      count += items.length
      scanned += items.length
      for (const item of items.toArray()) {
        const a = $(item).find('.search-result-title a'),
          cells = $(item).find('.row > .col-lg-3')
        const cell = (i, j) => clean(cells.eq(i).find('div').eq(j).text())
        const row = {
          id: /Detail\/([0-9a-f-]+)/.exec(a.attr('onclick'))?.[1],
          number: clean(a.text()),
          type: cell(0, 0),
          street: cell(1, 0),
          place: cell(1, 1),
          issued: day,
        }
        if (!Object.hasOwn(types,row.type)) continue
        validateRow(row)
        if (seen.has(row.id)) throw Error('Duplicate permit result')
        seen.add(row.id)
        rows.push(row)
      }
      if (count === expected) break
      if (!scope.find('[onclick*="gotoPage(' + (index + 1) + ')"]').length)
        throw Error('Missing next page')
    }
  }
  return { rows, portal_total: scanned, listed_count: rows.length }
}
const validID = id => /^(?!0+$)\d{12}(?:\d{4})?$/.test(id)
const upper = (v) => clean(v).toUpperCase()
function address(line, zip, city, unit = null) {
  const match =
    /^([1-9]\d*[A-Z]?) (?:(N|S|E|W|NE|NW|SE|SW) )?([A-Z0-9 '-]+) (RD|AVE|LN|ST|DR|CT|TRL|BLVD|WAY|PKWY|PL|CIR|RUN|PASS|XING|RDG|CV|PATH|TER|SQ|PT|WALK|LOOP|TRCE|PARK|HL|GRV|GLN)(?: (N|S|E|W|NE|NW|SE|SW))?(?: (?:UNIT |APT |STE |SUITE |#) *([A-Z0-9-]+))?$/.exec(
      upper(line),
    )
  if (
    !match ||
    !/^[A-Z0-9]/.test(match[3]) ||
    /\b(UNK|UNKNOWN|NONE|UNASSIGNED|NULL|TBD|VACANT|TEST|NA|NOT ASSIGNED|NO ADDRESS|UNNAMED|AND|OR|PO BOX|MULTIPLE|ADDRESS PENDING|N|S|E|W|NE|NW|SE|SW|APT|UNIT|STE|SUITE)\b/.test(
      match[3],
    ) ||
    !/^\d{5}(?:-\d{4})?$/.test(zip) ||
    /^00000/.test(zip)
  )
    throw Error('Missing or ambiguous street or ZIP')
  const [, number, pre, name, suffix, post, printed] = match
  if (unit && printed && unit !== printed) throw Error('Conflicting unit')
  unit = unit || printed || null
  if (
    unit &&
    (!/^[A-Z0-9]+(?:-[A-Z0-9]+)*$/.test(unit) ||
      /^(0+|NONE|TBD|UNK|NULL|NA|UNKNOWN)$/.test(unit))
  )
    throw Error('Invalid unit')
  return {
    street_number: number,
    street_pre_directional_text: pre || null,
    street_post_directional_text: post || null,
    street_name: name,
    street_suffix_type: suffix[0] + suffix.slice(1).toLowerCase(),
    unit_identifier: unit,
    route_number: null,
    postal_code: zip.slice(0, 5),
    plus_four_postal_code: zip.slice(6) || null,
    city_name: city,
    county_name: 'Catawba',
    state_code: 'NC',
    country_code: 'US',
  }
}
function readPermit($) {
  function one(selector) {
    const el = $(selector)
    if (el.length !== 1) throw Error('Expected one ' + selector)
    return clean(el.text())
  }
  const id = $('input#Id').attr('value')
  if (
    !guid.test(id) ||
    $('input#Id').length !== 1 ||
    $('input[name="_conv"]').attr('value') !== '1'
  )
    throw Error('Expected anonymous permit page')
  const loc = $('.project-section-field-label').filter(
    (i, x) => clean($(x).text()) === 'Location',
  )
  const row = loc.closest('tr').next('tr'),
    next = row.next('tr')
  const street = clean(row.children('td').first().text())
  const city = clean(next.children('td').first().text())
  const parcel = next.find('a[aria-label^="parcel "]'),
    pin = clean(parcel.text())
  if (
    loc.length !== 1 ||
    clean(row.children('td').eq(1).text()) !== 'Parcel' ||
    parcel.length !== 1 ||
    !validID(pin) ||
    parcel.attr('aria-label') !== 'parcel ' + pin ||
    !/^[A-Z][A-Z '-]*, NC 28[0-9]{3}(?:-\d{4})?$/i.test(city)
  )
    throw Error('Incomplete, conflicting or out-of-scope property location')
  const primary = $('#section_ParcelsSection_panel tbody tr')
  if (primary.length !== 1 || clean(primary.find('td a').first().text()) !== pin ||
      upper(primary.children('td').eq(2).text()) !== upper(street+' '+city) ||
      /\b(?:UNKNOWN|UNASSIGNED|TBD|NULL|NONE|UNK|NA)\b/.test(upper(city)))
    throw Error('Conflicting primary parcel or address')
  const field = (label) => {
    const cells = $('.project-section-field-label').filter(
      (i, x) => clean($(x).text()) === label,
    )
    if (
      cells.length !== 1 ||
      !cells.next().hasClass('project-section-field-value')
    )
      throw Error('Missing ' + label)
    const v = clean(cells.next().text())
    return v === '- -' ? null : parseDay(v)
  }
  const submitted = field('Submitted'),
    issued = field('Issued'),
    closed = field('Closed')
  if (
    !issued ||
    (submitted && submitted > issued) ||
    (closed && closed < issued)
  )
    throw Error('Missing or inconsistent issue date')
  const type = one('.case-header-title'),
    number = one('[aria-label="Record number"] > span')
  const status = one('.case-header-status-badge')
  if (!/^[A-Z0-9-]+$/.test(number) || !type || !status)
    throw Error('Incomplete permit header')
  if (!Object.hasOwn(types,type)) throw Error('Unsupported permit type')
  const place = city.slice(0, city.lastIndexOf(' '))
  return {
    id,
    type,
    number,
    street,
    place,
    issued,
    closed,
    submitted,
    status,
    pin,
    site: address(street, city.split(' ').pop(), upper(place.split(',')[0])),
  }
}
export async function fetch({ input, params, tools }) {
  if (Object.keys(params ?? {}).length) throw Error('No parameters allowed')
  validateRow(input)
  const response = await tools.http.get(landing + input.id)
  if (response.status !== 200) throw Error('Missing permit detail')
  const permit = readPermit(tools.cheerio.load(response.text()))
  for (const key of Object.keys(input))
    if (permit[key] !== input[key])
      throw Error('Search and permit disagree on ' + key)
  await tools.capture.save('source', response)
}
