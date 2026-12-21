import { load } from 'cheerio'
const origin = 'https://ci-wentzville-mo.smartgovcommunity.com'
const landing = origin + '/PermittingPublic/PermitLandingPagePublic/Index/'
const clean = (s) =>
  String(s ?? '')
    .trim()
    .replace(/\s+/g, ' ')
const guid = /^[a-f\d]{8}-(?:[a-f\d]{4}-){3}[a-f\d]{12}$/
const parseDay = (value) => {
  const match = /^(\d{1,2})\/(\d{1,2})\/(\d{4})$/.exec(clean(value))
  if (!match) throw Error('Invalid portal date')
  const day =
    match[3] + '-' + match[1].padStart(2, '0') + '-' + match[2].padStart(2, '0')
  if (new Date(day).toISOString().slice(0, 10) !== day)
    throw invalidSourceRecord;
  return day
}
const validID = (id) =>
  typeof id === 'string' &&
  /^[1-9]-[A-Z0-9]{4}-[A-Z0-9]{4}-[A-Z0-9]{2}-[A-Z0-9]{4}\.\d{7}$/.test(id)
const upper = (v) => clean(v).toUpperCase()
function address(line, zip, city, unit = null) {
  const match =
    /^([1-9]\d*[A-Z]?) (?:(N|S|E|W|NE|NW|SE|SW) )?([A-Z0-9 '-]+) (RD|AVE|LN|ST|DR|CT|TRL|BLVD|WAY|PKWY|PL|CIR|RUN|PASS|XING|RDG|CV|PATH|TER|SQ|PT|WALK|LOOP|TRCE|PARK|HL|GRV|GLN)(?: (N|S|E|W|NE|NW|SE|SW))?(?: (?:UNIT |APT |STE |SUITE |#) *([A-Z0-9-]+))?$/.exec(
      upper(line),
    )
  if (
    !match ||
    !/^[A-Z0-9]/.test(match[3]) ||
    /\b(UNK|UNKNOWN|NONE|UNASSIGNED|NULL|TBD|VACANT|TEST|NA|NOT ASSIGNED|NO ADDRESS|UNNAMED|ADDRESS PENDING|N|S|E|W|NE|NW|SE|SW|APT|UNIT|STE|SUITE)\b/.test(
      match[3],
    ) ||
    !/^\d{5}(?:-\d{4})?$/.test(zip) ||
    /^00000/.test(zip)
  )
    throw invalidSourceRecord;
  const [, number, pre, name, suffix, post, printed] = match
  if (unit && printed && unit !== printed) throw invalidSourceRecord;
  unit = unit || printed || null
  if (
    unit &&
    (!/^[A-Z0-9]+(?:-[A-Z0-9]+)*$/.test(unit) ||
      /^(0+|NONE|TBD|UNK|NULL|NA|UNKNOWN)$/.test(unit))
  )
    throw invalidSourceRecord;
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
    county_name: 'St. Charles',
    state_code: 'MO',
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
    throw invalidSourceRecord;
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
    !/^Wentzville, MO 63385(?:-\d{4})?$/i.test(city)
  )
    throw invalidSourceRecord;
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
  if (!/^\d{6,10}$/.test(number) || !type || !status)
    throw Error('Incomplete permit header')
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
async function writer(ctx, request, title) {
  const { input, writeJson, writeRelationship } = ctx
  const link = (type, from, to) =>
    writeRelationship({ type, from, to, name: 'rel_' + from + '_' + to })
  async function emit(type, value, name = type) {
    await writeJson(name, value)
    await link(type + '_has_source_http_request', name, 'source_http_request')
    return name
  }
  const attach = async (type, value, name = type) => {
    await emit(type, value, name)
    await link(
      'property_has_' + (type === 'normalized_address' ? 'address' : type),
      'property',
      name,
    )
  }
  await writeJson('source_http_request', request)
  await link(
    'source_http_request_has_source_document',
    'source_http_request',
    input.capture_documents.source,
  )
  await emit('file', {
    name: title,
    original_url: input.captures.sourceUrl.replaceAll('*', '%2A'),
  })
  return { link, emit, attach }
}
async function mapPreparedRecord(ctx) {
  const { input, readCapture } = ctx
  const caps = input.captures.captures,
    request = caps[0]?.request
  const a = readPermit(load(await readCapture('source')))
  if (
    caps.length !== 1 ||
    caps[0].name !== 'source' ||
    request?.method !== 'GET' ||
    request.url !== landing + a.id ||
    Object.keys(request.multiValueQueryString ?? {}).length
  )
    throw invalidSourceRecord;
  const types = {
    'Residential Fence': ['Fencing'],
    'Commercial Fence': ['Fencing'],
    'Residential Attached Structures': ['ResidentialConstruction'],
    'Residential Accessory Bldg (Detached Structures)': [
      'ResidentialConstruction',
    ],
    'New Residential Building': ['ResidentialConstruction', 'New'],
    'New Commercial Building': ['CommercialConstruction', 'New'],
    'Residential Hot Tub': ['PoolSpaInstallation'],
    'Residential Swimming Pool': ['PoolSpaInstallation'],
    'Residential Finished Basement': ['ResidentialConstruction', 'Alteration'],
    'Residential Interior Remodels': ['ResidentialConstruction', 'Alteration'],
    'Residential Foundation Repair': ['ResidentialConstruction', 'Repair'],
    'Deck, Porch, Patio Cover': ['GeneralBuilding'],
    'Commercial Addition': ['BuildingAddition', 'Addition'],
    'Commercial Demolition': ['Demolition', 'Remove'],
    'Res Demolition': ['Demolition', 'Remove'],
    'Commercial Solar Array': ['Solar'],
    'Residential Solar Array': ['Solar'],
  }
  if (!Object.hasOwn(types, a.type))
    throw Error('Unsupported or ambiguous improvement type')
  const [kind, action] = types[a.type]
  const status = /^Permit Issued\b/.test(a.status) ? 'Permitted' : null
  if (!status && !(a.status === 'Closed' && a.closed))
    throw Error('Unrecognized permit status')
  const { emit, link } = await writer(
    ctx,
    request,
    'City of Wentzville — ' + a.type + ' ' + a.number,
  )
  await emit('property_improvement', {
    permit_number: a.number,
    application_received_date: a.submitted,
    permit_issue_date: a.issued,
    permit_close_date: a.closed,
    improvement_status: status,
    improvement_type: kind,
    improvement_action: action || null,
    completion_date: null,
    contractor_type: null,
  })
  await emit('normalized_address', a.site)
  await emit('parcel', { parcel_identifier: a.pin })
  await link(
    'parcel_has_property_improvement',
    'parcel',
    'property_improvement',
  )
  await link(
    'property_improvement_has_address',
    'property_improvement',
    'normalized_address',
  )
  await link('property_improvement_has_file', 'property_improvement', 'file')
}

const invalidSourceRecord = Symbol("invalidSourceRecord")


export async function handler(context) {
  const archive = context.input?.captures
  if (!Array.isArray(archive?.captures)) return context.block('UNSUPPORTED_CAPTURE_FORMAT')
  if (!archive.captures.length) return context.reject('MISSING_CAPTURE')
  if (archive.captures.some(c => !c?.name || !c.request) ||
      new Set(archive.captures.map(c => c.name)).size !== archive.captures.length) {
    return context.reject('INVALID_CAPTURE_METADATA')
  }
  const input = context.input

  // Validate the complete record before any host writes. Host failures propagate.
  const pending = []
  try {
    await mapPreparedRecord({
      ...context, input,
      writeJson: (...args) => { pending.push(['writeJson', args]) },
      writeRelationship: (...args) => { pending.push(['writeRelationship', args]) },
    })
  } catch (error) {
    if (error === invalidSourceRecord) return context.reject('INVALID_SOURCE_EVIDENCE')
    throw error
  }
  for (const [method, args] of pending) await context[method](...args)
}
