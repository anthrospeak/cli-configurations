const base = 'https://rockdale.onlinegovt.com/case_status/'
const validDate = s => typeof s === 'string' && /^\d{4}-\d\d-\d\d$/.test(s) &&
  Number.isFinite(Date.parse(s)) && new Date(s).toISOString().slice(0, 10) === s
const validPermit = n => typeof n === 'string' && /^\d\d-\d{6}$/.test(n)
const validId = id => typeof id === 'string' && /^[1-9]\d*$/.test(id)
const clean = v => String(v ?? '').trim().replace(/\s+/g, ' ')

function date(value) {
  const day = clean(value).replace(/^(\d\d)\/(\d\d)\/(\d{4})$/, '$3-$1-$2')
  if (!validDate(day)) throw Error('Invalid permit date')
  return day
}

function identity(row) {
  if (!Array.isArray(row) || row.length !== 15 || !validId(row[14]) ||
      !validPermit(row[3]) || row[10] !== 'Issued' || date(row[8]) < date(row[7]))
    throw invalidSourceRecord;
  return { id: row[14], permit_number: row[3], date: date(row[7]) }
}

function readPermit(data, html, load) {
  if (Number(data.iTotalDisplayRecords) !== 1 || data.aaData?.length !== 1)
    throw Error('Expected one Rockdale permit')
  const row = data.aaData[0], key = identity(row)
  const $ = load(html)
  function field(label) {
    const cells = $('td.info_label').filter((i, el) => clean($(el).text()) === label + ' :')
    const value = cells.next('td')
    if (cells.length !== 1 || value.length !== 1 || value.hasClass('info_label'))
      throw Error('Missing or duplicate ' + label)
    return clean(value.text())
  }
  const parcel = field('APN#'), address = field('Location'), work = field('Description of Work')
  if (field('Permit Number') !== key.permit_number || field('Status') !== row[10] ||
      date(field('Date of Application')) !== key.date || date(field('Issued Date')) !== date(row[8]) ||
      !/^[0-9A-Z]{10}$/.test(parcel) || /^0+$/.test(parcel) || parcel !== row[1] ||
      !address || address !== clean(row[0]) || address !== clean(row[5]) ||
      work !== clean(row[6]) || !/^\d+(?:\.\d{1,2})?$/.test(row[9]))
    throw invalidSourceRecord;
  return { ...key, address, parcel, work, issued: date(row[8]), fee: Number(row[9]) }
}

import * as cheerio from 'cheerio'

function site(location, work) {
  const text = location.toUpperCase()
  const parts = /^([1-9]\d*[A-Z]?) (.+) (CONYERS|STOCKBRIDGE|COVINGTON|LITHONIA|MCDONOUGH|OXFORD|LOGANVILLE|SNELLVILLE), GA(?: (3\d{4})(?:-(\d{4}))?)?$/.exec(text)
  if (!parts || /\b(?:UNKNOWN|UNAVAILABLE|UNASSIGNED|UNADDRESSED|UNNAMED|UNDEFINED|TBD|UNK|NA|NULL|NONE|VACANT|VARIOUS|MULTIPLE|NO ADDRESS|NOT ASSIGNED|NOT AVAILABLE|NO SITUS|PO BOX|P O BOX)\b/.test(text))
    throw invalidSourceRecord;
  const unit = / (?:APT |UNIT |STE |SUITE |# ?)([A-Z0-9][A-Z0-9-]*)$/.exec(parts[2])
  const road = unit ? parts[2].slice(0, unit.index) : parts[2]
  if (!/^[A-Z0-9 .'-]+$/.test(road) || /\b(?:APT|UNIT|SUITE|STE|LOT|BLDG|BUILDING)\b| \d+$/.test(road))
    throw invalidSourceRecord;
  for (const m of work.toUpperCase().matchAll(/\b(?:APT|UNIT|SUITE|STE) #?([A-Z]|\d+[A-Z]?)\b/g))
    if (m[1] !== unit?.[1]) throw invalidSourceRecord;
  const words = road.replace(/\./g, '').split(' ')
  const direction = /^(N|S|E|W|NE|NW|SE|SW)$/
  const post = direction.test(words.at(-1)) && words.length > 2 ? words.pop() : null
  const pre = direction.test(words[0]) && words.length > 2 ? words.shift() : null
  const long = { DRIVE: 'Dr', ROAD: 'Rd', CIRCLE: 'Cir', STREET: 'St', LANE: 'Ln',
    PARKWAY: 'Pkwy', TRAIL: 'Trl', BOULEVARD: 'Blvd', COURT: 'Ct', AVENUE: 'Ave' }
  const end = words.at(-1)
  const suffix = words.length > 1 && (long[end] ||
    'Rd St Cir Blvd Way Ct Dr Pkwy Hwy Trl Ln Ave Cv Pl Loop Walk Pt Ter Pass Trce Run Path Rdg'.split(' ')
      .find(s => s.toUpperCase() === end))
  if (suffix) words.pop()
  if (!/[A-Z]/.test(words.join(' '))) throw Error('Missing street name')
  return {
    street_number: parts[1], street_name: words.join(' '), street_pre_directional_text: pre,
    street_post_directional_text: post, street_suffix_type: suffix || null,
    unit_identifier: unit?.[1] || null, route_number: null,
    city_name: parts[3], state_code: 'GA', county_name: 'Rockdale', country_code: 'US',
    postal_code: parts[4] || null, plus_four_postal_code: parts[5] || null,
  }
}

function scope(work) {
  const fields = { improvement_type: null }
  if (/\bwater heater\b/i.test(work)) fields.improvement_type = 'Plumbing'
  else if (/\b(coil and condenser|heat pump|HVAC)\b/i.test(work)) fields.improvement_type = 'MechanicalHVAC'
  else if (/\b(weather ?head|reconnection of power|meter base|electrical panel)\b/i.test(work))
    fields.improvement_type = 'Electrical'
  else if (/\bsolar panel/i.test(work)) fields.improvement_type = 'Solar'
  else if (/^finish basement\b/i.test(work)) {
    fields.improvement_type = 'GeneralBuilding'
    fields.improvement_action = 'Alteration'
  } else if (/\bsingle family home\b/i.test(work)) fields.improvement_type = 'ResidentialConstruction'
  if (/^replac(?:e|ing|ement)\b/i.test(work)) fields.improvement_action = 'Replacement'
  else if (/^repair\b/i.test(work)) fields.improvement_action = 'Repair'
  return fields
}

async function mapPreparedRecord({ input, readCaptureBytes, writeJson, writeRelationship }) {
  const captures = input.captures.captures
  const grid = captures.find(c => c.name === 'grid')?.request
  const detail = captures.find(c => c.name === 'detail')?.request
  const permit = readPermit(JSON.parse(readCaptureBytes('grid').toString()),
    readCaptureBytes('detail').toString(), cheerio.load)
  const filter = grid?.multiValueQueryString?.user_data
  if (captures.length !== 2 || grid?.method !== 'GET' || detail?.method !== 'GET' ||
      ![base + 'data', base + 'data/'].includes(grid.url) || filter?.length !== 1 ||
      filter[0] !== 'section=permits&permit_no=' + permit.permit_number ||
      detail.url !== base + 'viewcase/permits/' + permit.id + '/case_status')
    throw invalidSourceRecord;
  const address = site(permit.address, permit.work)
  const link = (type, from, to) =>
    writeRelationship({ type, from, to, name: 'relationship_' + from + '_' + to })
  for (const c of captures) {
    const req = 'source_http_request_' + c.name
    await writeJson(req, c.request)
    const doc = input.capture_documents?.[c.name]
    if (doc) await link('source_http_request_has_source_document', req, doc)
  }
  async function entity(type, fields) {
    await writeJson(type, fields)
    for (const c of captures)
      await link(type + '_has_source_http_request', type, 'source_http_request_' + c.name)
  }
  await entity('property_improvement', {
    ...scope(permit.work), permit_number: permit.permit_number,
    application_received_date: permit.date, permit_issue_date: permit.issued,
    fee: permit.fee, improvement_status: 'Permitted', completion_date: null, contractor_type: null,
  })
  await entity('normalized_address', address)
  await entity('parcel', { parcel_identifier: permit.parcel })
  await entity('property', {
    parcel_identifier: permit.parcel, property_type: 'LandParcel', property_legal_description_text: null,
  })
  await link('property_improvement_has_address', 'property_improvement', 'normalized_address')
  await link('parcel_has_property_improvement', 'parcel', 'property_improvement')
  await link('property_has_property_improvement', 'property', 'property_improvement')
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
