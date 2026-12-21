import * as cheerio from 'cheerio'

const validId = id => typeof id === 'string' && /^\d{10}$/.test(id) && /[1-9]/.test(id)
const text = v => (v ?? '').replace(/\s+/g, ' ').trim()
const upper = v => text(v).toUpperCase()
const missing = /\b(?:UNKNOWN|UNK|NONE|NULL|UNASSIGNED|UNNAMED|UNAVAILABLE|UNDISCLOSED|UNDETERMINED|INVALID|VACANT|PENDING|TBD|REDACTED|CONFIDENTIAL|N A|NA|NO (?:STREET|SITUS|ADDRESS|NAME)|NOT (?:ASSIGNED|APPLICABLE|AVAILABLE))\b|^X+$/
function street(line) {
  const match = /^([1-9]\d*[A-Z]?) (.+?)(?: (?:#\s*|(?:APT|UNIT|SUITE|STE)[ -]#?\s*)([A-Z0-9]+(?:-[A-Z0-9]+)*))?$/.exec(line)
  if (!match) throw Error('Expected a numbered street')
  const [, number, raw, unit] = match
  const parts = raw.split(' ')
  const dir = /^(?:N|S|W|E|NE|NW|SE|SW)$/
  const pre = parts.length > 1 && dir.test(parts[0]) ? parts.shift() : null
  const post = parts.length > 1 && dir.test(parts.at(-1)) ? parts.pop() : null
  const type = /^(?:ST|LN|RD|AVE|DR|CT|BLVD|HWY|EXPY|FWY|PKWY|PL|TER|CIR|TRL|CV|TRCE|WAY|LOOP|PASS|BND|PT|SQ|XING|WALK|RUN|PATH|VW|CRK)$/
  const suffix = parts.length > 1 && type.test(parts.at(-1)) ? parts.pop() : null
  const name = parts.join(' ')
  if (!/^[A-Z0-9][A-Z0-9 .'-]*$/.test(name) || !/[A-Z]/.test(name) ||
      /\b(?:APT|SUITE|UNIT|STE|BLDG|BUILDING|LOT|TRLR|P\.?O\.? BOX)\b/.test(name) ||
      /\b(?:N|S|W|E|NE|NW|SE|SW)\b/.test(name) || missing.test(name) || missing.test(unit || '') || /^0+$/.test(unit) ||
      /\b(?:ST|DR|LN|RD|BLVD|CT|EXPY|FWY) \d/.test(name))
    throw invalidSourceRecord;
  const route = /^(?:FM|CR|SH|HWY|COUNTY ROAD|STATE HIGHWAY) ?(\d+[A-Z]?)$/.exec(name)
  return { street_number: number, street_name: name, street_pre_directional_text: pre,
    street_post_directional_text: post, street_suffix_type: suffix ? suffix[0] + suffix.slice(1).toLowerCase() : null,
    unit_identifier: unit || null, route_number: route?.[1] || null }
}

function site(line, city, zip, plus, legal) {
  const fields = street(line)
  const condo = /\bCONDO(?:S|MINIUMS?)?\b/.test(legal)
  const tags = [...legal.matchAll(/\b(?:UNIT|SUITE|APT|BLDG|BUILDING) #?([A-Z0-9-]+)/g)]
  if ((condo && !fields.unit_identifier) ||
      tags.some(m => m[1] !== fields.unit_identifier))
    throw Error('Missing or conflicting legal unit')
  if (!/^7\d{4}$/.test(zip)) throw Error('Invalid property ZIP')
  return { ...fields, county_name: 'Bastrop', country_code: 'US', state_code: 'TX', city_name: city,
    postal_code: zip, plus_four_postal_code: plus || null }
}

const endpoint = 'https://bastroptx-search.gsacorp.io/parcel/'

function appraisal($, html, id) {
  if (!validId(id) || /csrf|access_token|sessionid=|client_secret|captcha|<input[^>]*(?:token|password)/i.test(html))
    throw invalidSourceRecord;
  const detail = $('section.parcel-info .parcel-detail')
  function field(label, optional = false) {
    const rows = detail.find('tr').toArray().filter(r => text($(r).children('th').text()) === label)
    if (!rows.length && optional) return ''
    if (rows.length !== 1 || $(rows[0]).children('td').length !== 1) throw invalidSourceRecord;
    const cell = $(rows[0]).children('td')
    if (label !== 'Situs Address') return text(cell.text())
    cell.find('br').replaceWith('\n')
    return cell.text().trim().split(/\r?\n/).map(upper).filter(Boolean)
  }
  const active = $('a.active-yr-tab')
  const year = text(active.text())
  const title = upper($('title').text())
  const lines = field('Situs Address')
  if (detail.length !== 1 || field('Parcel ID') !== id || text($('h1.title-heading').text()) !== 'Parcel ' + id ||
      active.length !== 1 || !/^20\d\d$/.test(year) || +year > new Date().getUTCFullYear() + 1 ||
      active.attr('href') !== '/parcel/' + id + '/' + year ||
      title !== lines[0] + ' - ' + id + ' (' + year + ') - BASTROP CENTRAL APPRAISAL DISTRICT' ||
      $('a.map-link').attr('href') !== '/map/#' + id)
    throw invalidSourceRecord;
  const legalSection = detail.find('section.legal')
  if (legalSection.length !== 1 || text(legalSection.find('h2').text()) !== 'Legal Description')
    throw Error('Missing or conflicting legal section')
  legalSection.find('h2').remove()
  const legal = text(legalSection.text())
  const place = /^([A-Z][A-Z '-]+), TX (\d{5})(?:-(\d{4}))?$/.exec(lines[1])
  if (lines.length !== 2 || !place || missing.test(place[1])) throw Error('Missing or ambiguous situs')
  const address = site(lines[0], place[1], place[2], place[3], upper(legal))
  return { field, address, legal, year: Number(year) }
}

function location(legal) {
  const single = label => {
    const tags = [...legal.matchAll(new RegExp('\\b(?:' + label + ') ([A-Z0-9-]+)\\b', 'g'))]
    return tags.length === 1 ? tags[0][1] : null
  }
  return { section: null, block: single('BLK|BLOCK'), lot: single('LOT'), township: null, range: null }
}

function table($, selector, header) {
  const section = $(selector)
  const grid = section.find('table')
  if (section.length !== 1) throw Error('Missing or duplicate ' + selector)
  if (!grid.length && / None$/.test(text(section.text()))) return []
  if (grid.length !== 1 || grid.find('thead th').toArray().map(c => text($(c).text())).join('|') !== header)
    throw Error('Unexpected columns for ' + selector)
  return grid.find('tbody tr').toArray().map(r => {
    const cells = $(r).children('td').toArray().map(c => text($(c).text()))
    if (cells.length !== header.split('|').length) throw Error('Incomplete ' + selector)
    return cells
  })
}
async function mapPreparedRecord({ input, readCapture, writeJson, writeRelationship }) {
  const captures = input.captures.captures
  if (!input.capture_documents?.appraisal || captures.length !== 1 || captures[0].name !== 'appraisal') throw invalidSourceRecord;
  const request = captures[0].request
  const id = request.url.split('/').at(-1)
  if (request.method !== 'GET' || request.url !== endpoint + id || Object.keys(request.multiValueQueryString || {}).length)
    throw invalidSourceRecord;
  const html = await readCapture('appraisal')
  const $ = cheerio.load(html)
  const { field, address, legal, year } = appraisal($, html, id)
  const link = (type, from, to) => writeRelationship({ type, from, to, name: 'rel_' + from + '_' + to })
  async function emit(type, value, name = type) {
    await writeJson(name, value)
    await link(type + '_has_source_http_request', name, 'source_http_request')
    return name
  }
  await writeJson('source_http_request', request)
  await link('source_http_request_has_source_document', 'source_http_request', input.capture_documents.appraisal)
  const use = upper(field('Property Use'))
  const property = { parcel_identifier: id, property_legal_description_text: legal || null,
    property_type: /\bCONDO(?:S|MINIUMS?)?\b/i.test(legal) ? 'Unit' : 'LandParcel' }
  if (property.property_type === 'Unit') property.ownership_estate_type = 'Condominium'
  const subdivision = field('Subdivision', true)
  if (subdivision && !missing.test(upper(subdivision))) property.subdivision = subdivision
  if (/RANGELAND/.test(use)) property.property_usage_type = 'Rangeland'
  else if (/RESIDENTIAL|HOUSE|MOBILE HOME/.test(use)) property.property_usage_type = 'Residential'
  if (/MOBILE HOME/.test(use)) property.structure_form = 'MobileHome'
  const buildings = table($, 'section.buildings', 'Type|Description|Year Built|SQFT')
  const main = buildings.filter(r => r[1] === 'MAIN AREA' && /^(RESIDENTIAL|MOBILE HOME)$/.test(r[0]))
  if (main.length === 1 && /^\d{4}$/.test(main[0][2]) && +main[0][2] > 1600 && +main[0][2] <= year) {
    property.property_structure_built_year = +main[0][2]
    property.build_status = 'Improved'
  }
  await emit('property', property)
  await emit('normalized_address', address)
  await link('property_has_address', 'property', 'normalized_address')
  await emit('file', { name: 'Bastrop CAD property detail ' + id, original_url: request.url })
  await link('property_has_file', 'property', 'file')
  const loc = location(upper(legal))
  // Required even when no legal block or lot is reported.
  await emit('location', loc)
  await link('property_has_location', 'property', 'location')

  const deeds = table($, 'section.sale', 'Deed Date|Type|Description|Grantor|Grantee|Volume|Page|Number')
  const transfers = []
  for (const row of deeds) {
    const [iso, code, type, grantor, grantee] = row
    if (!iso) continue
    if (!/^\d{4}-\d\d-\d\d$/.test(iso) || iso <= '1900-01-01' || !Number.isFinite(Date.parse(iso)) ||
        Date.parse(iso) > Date.now() || new Date(iso).toISOString().slice(0, 10) !== iso)
      throw invalidSourceRecord;
    // Legacy CONV entries identify transfers by distinct grantor and grantee.
    if (!grantee || missing.test(upper(grantee)) || upper(grantor) === upper(grantee) ||
        /DEED OF TRUST|RELEASE|EASEMENT|CORRECTION|CONTRACT FOR DEED|MORTGAGE/i.test(type)) continue
    if (/\bDEED\b/i.test(type) || (code === 'CONV' && grantor && !missing.test(upper(grantor))))
      transfers.push({ iso, row })
  }
  transfers.sort((a, b) => b.iso.localeCompare(a.iso))
  if (!transfers.length) throw noPublishedTransfer;
  for (const [index, transfer] of transfers.entries()) {
    const sale = await emit('sales_history', { ownership_transfer_date: transfer.iso }, 'sales_history_' + index)
    // Singular links in Sales History. Every prior date also links directly to the captured source.
    if (!index) {
      await link('property_has_sales_history', 'property', sale)
      await link('sales_history_has_file', sale, 'file')
    }
  }
}

const invalidSourceRecord = Symbol("invalidSourceRecord")
const noPublishedTransfer = Symbol("noPublishedTransfer")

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
    if (error === noPublishedTransfer) return context.skip('NO_QUALIFYING_SALE')
    if (error === invalidSourceRecord) return context.reject('INVALID_SOURCE_EVIDENCE')
    throw error
  }
  for (const [method, args] of pending) await context[method](...args)
}
