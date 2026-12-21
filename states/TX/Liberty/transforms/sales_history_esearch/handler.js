import * as cheerio from 'cheerio'

const validId = id => typeof id === 'string' && /^[1-9]\d{0,9}$/.test(id)
const text = v => (v ?? '').replace(/\s+/g, ' ').trim()
const upper = v => text(v).toUpperCase()
const missing = /\b(?:UNKNOWN|UNK|NONE|NULL|UNASSIGNED|UNNAMED|UNAVAILABLE|UNDISCLOSED|UNDETERMINED|INVALID|VACANT|PENDING|TBD|REDACTED|CONFIDENTIAL|N A|NA|NO (?:STREET|SITUS|ADDRESS|NAME)|NOT (?:ASSIGNED|APPLICABLE|AVAILABLE))\b|^X+$/
function street(line) {
  const match = /^([1-9]\d*[A-Z]?) (.+?)(?: (?:#\s*|(?:APT|UNIT|SUITE|STE)[ -]#?\s*)([A-Z0-9]+(?:-[A-Z0-9]+)*))?$/.exec(line)
  if (!match) throw Error('Expected a numbered street')
  const [, number, raw, tagged] = match
  let unit = tagged
  const parts = raw.replace(/ FRWY$/, ' FWY').split(' ')
  const dir = /^(?:N|S|W|E|NE|NW|SE|SW)$/
  const pre = parts.length > 1 && dir.test(parts[0]) ? parts.shift() : null
  const post = parts.length > 1 && dir.test(parts.at(-1)) ? parts.pop() : null
  const type = /^(?:ST|LN|RD|AVE|DR|CT|BLVD|HWY|EXPY|FWY|PKWY|PL|TER|CIR|TRL|CV|TRCE|WAY|LOOP|PASS|BND|PT|SQ|XING|WALK|RUN|PATH|VW|CRK)$/
  // CAD sometimes places a single unit letter directly after the street type.
  if (parts.length >= 3 && type.test(parts.at(-2)) && /^[A-Z]$/.test(parts.at(-1))) {
    if (unit || post) throw invalidSourceRecord;
    unit = parts.pop()
  }
  if (parts.length > 1 && parts.at(-1) === 'STREET') parts[parts.length - 1] = 'ST'
  if (parts.length > 1 && parts.at(-1) === 'DRIVE') parts[parts.length - 1] = 'DR'
  const suffix = parts.length > 1 && type.test(parts.at(-1)) ? parts.pop() : null
  const name = parts.join(' ')
  if (!/^[A-Z0-9][A-Z0-9 .'-]*$/.test(name) || !/[A-Z]/.test(name) ||
      /\b(?:APT|SUITE|UNIT|STE|BLDG|BUILDING|LOT|TRLR|P\.?O\.? BOX)\b/.test(name) ||
      /\b(?:N|S|W|E|NE|NW|SE|SW)\b/.test(name) || missing.test(name) || missing.test(unit || '') || /^0+$/.test(unit) ||
      /\b(?:ST|DR|LN|RD|BLVD|CT|EXPY|FWY) \d/.test(name))
    throw invalidSourceRecord;
  const route = /^(?:FM|CR|SH|HWY|COUNTY ROAD|PRIVATE ROAD|STATE HIGHWAY) ?(\d+[A-Z]?)$/.exec(name)
  return { street_number: number, street_name: name, street_pre_directional_text: pre,
    street_post_directional_text: post, street_suffix_type: suffix ? suffix[0] + suffix.slice(1).toLowerCase() : null,
    unit_identifier: unit || null, route_number: route?.[1] || null }
}

function site(line, city, zip, plus, legal) {
  const fields = street(line)
  const condo = /\bCONDO(?:S|MINIUMS?)?\b/.test(legal)
  const tags = [...legal.matchAll(/\b(?:UNIT|SUITE|APT|BLDG|BUILDING) #?([A-Z0-9-]+)/g)]
  if ((condo && !fields.unit_identifier) ||
      tags.some(m => (condo || /\d/.test(m[1])) && m[1] !== fields.unit_identifier))
    throw Error('Missing or conflicting legal unit')
  if (zip && !/^77\d{3}$/.test(zip)) throw Error('Invalid property ZIP')
  return { ...fields, county_name: 'Liberty', country_code: 'US', state_code: 'TX', city_name: city,
    postal_code: zip || null, plus_four_postal_code: plus || null }
}

function describe(id, legal) {
  const condo = /\bCONDO(?:S|MINIUMS?)?\b/.test(legal)
  const property = { parcel_identifier: id, property_legal_description_text: legal || null,
    property_type: condo ? 'Unit' : 'LandParcel' }
  if (condo) property.ownership_estate_type = 'Condominium'
  const plat = /^([A-Z][A-Z0-9 .'&-]+), (?:SEC [0-9A-Z]+, )?(?:BLOCK|LOT) /.exec(legal)
  if (plat) property.subdivision = plat[1]
  return property
}

function location(legal) {
  const single = label => {
    const tags = [...legal.matchAll(new RegExp('\\b(?:' + label + ') ([A-Z0-9-]+)\\b', 'g'))]
    return tags.length === 1 ? tags[0][1] : null
  }
  const parts = /, LOT (.+?)(?:, (?:SEC|TRACT|ACRES?) |$)/.exec(legal)
  return { section: null, block: single('BLK|BLOCK'), lot: parts?.[1] || null, township: null, range: null }
}
const endpoint = 'https://esearch.libertycad.com/Property/View/'

function appraisal($, html, id) {
  if (!validId(id) || /__RequestVerificationToken|access_token|auth_token|sessionid=|client_secret|recaptchaToken=[\w-]+|<input[^>]*(?:csrf|token|password)/i.test(html))
    throw invalidSourceRecord;
  const headings = [...html.matchAll(/<h3>\s*Property ID: (\d+) For Year (\d{4})\s*<\/h3>/gi)]
  if (headings.length !== 1 || headings[0][1] !== id) throw invalidSourceRecord;
  const year = Number(headings[0][2])
  if (!/Liberty CAD Property Search/i.test($('title').text()) ||
      [...html.matchAll(/Property ID:\s*(\d+)/gi)].some(m => m[1] !== id))
    throw invalidSourceRecord;
  const cells = name => $('tr').toArray().filter(tr => text($(tr).children('th').first().text()) === name)
  function field(name, multiline = false) {
    const rows = cells(name + ':')
    if (rows.length !== 1) throw invalidSourceRecord;
    const cell = $(rows[0]).children('td').first()
    if (multiline) {
      cell.find('br').replaceWith('\n')
      return cell.text().trim().split(/\r?\n/).map(upper).filter(Boolean)
    }
    return text(cell.text())
  }
  if (field('Property ID') !== id || field('Type') !== 'R' ||
      [...html.matchAll(/data-url="\/Property\/View\/(\d+)\?/gi)].some(m => m[1] !== id))
    throw invalidSourceRecord;
  for (const [, key, value] of html.matchAll(/(?:var|const) (propId|propertyId|propYear|fileYr) = '?(\d+)'?;/g)) {
    if (value !== (/Yr|Year/.test(key) ? String(year) : id)) throw invalidSourceRecord;
  }
  const legal = upper(field('Legal Description'))
  const lines = field('Situs Address', true)
  const place = /^([A-Z][A-Z '-]*), TX(?: (\d{5})(?:-(\d{4}))?)?$/.exec(lines[1])
  if (lines.length !== 2 || !place || missing.test(place[1])) throw Error('Missing or ambiguous property situs')
  const address = site(lines[0], place[1], place[2], place[3], legal)
  // Compare only the repeated situs strings already in this document.
  // These links are never followed and supply no additional fields.
  for (const anchor of $('a[href]').toArray()) {
    const query = /^https?:\/\/(?:maps\.google\.com\/maps\?q=|bing\.com\/maps\/default\.aspx\?where1=)(.*)$/i.exec($(anchor).attr('href'))
    if (query && upper(query[1]).replace(/ +,/g, ',') !== lines.join(', ') + ', LIBERTY COUNTY, TX')
      throw invalidSourceRecord;
  }
  const condos = $('td strong').toArray().filter(label => text($(label).text()) === 'Condo:')
  if (condos.length > 1 || (condos.length && text($(condos[0]).parent().text()) !== 'Condo:' && !address.unit_identifier))
    throw invalidSourceRecord;
  return { field, address, legal, year }
}

function table($, header) {
  const candidates = $('table').toArray().map(t => $(t).find('tr').toArray().map(
    r => $(r).children('th, td').toArray().map(c => text($(c).text()))
  )).filter(rows => rows[0]?.join('|') === header)
  if (candidates.length !== 1) throw Error('Missing or ambiguous CAD table ' + header)
  const [titles, ...rows] = candidates[0]
  if (rows.some(r => r.length !== titles.length)) throw invalidSourceRecord;
  return rows
}

async function mapPreparedRecord({ input, readCapture, writeJson, writeRelationship }) {
  const captures = input.captures.captures
  if (captures.length !== 1 || captures[0].name !== 'appraisal') throw invalidSourceRecord;
  const request = captures[0].request
  const id = request.url.split('/').at(-1)
  const query = request.multiValueQueryString
  if (request.method !== 'GET' || request.url !== endpoint + id || Object.keys(query || {}).join() !== 'year' ||
      !Array.isArray(query.year) || query.year.length !== 1) throw invalidSourceRecord;
  const html = await readCapture('appraisal')
  const $ = cheerio.load(html)
  const { field, address, legal, year } = appraisal($, html, id)
  if (query.year[0] !== String(year) || input.captures.sourceUrl !== request.url + '?year=' + year) throw invalidSourceRecord;
  const link = (type, from, to) => writeRelationship({ type, from, to, name: 'rel_' + from + '_' + to })
  async function emit(type, value, name = type) {
    await writeJson(name, value)
    await link(type + '_has_source_http_request', name, 'source_http_request')
    return name
  }
  await writeJson('source_http_request', request)
  await link('source_http_request_has_source_document', 'source_http_request', input.capture_documents.appraisal)
  const property = describe(id, legal)
  const labels = $('td strong').toArray().filter(label => text($(label).text()) === 'Zoning:')
  if (labels.length > 1) throw Error('Ambiguous zoning')
  const zoning = labels.length ? text($(labels[0]).parent().text()).replace(/^Zoning:\s*/, '') : ''
  if (zoning && !missing.test(upper(zoning)) && zoning !== 'N/A') property.zoning = zoning
  await emit('property', property)
  await emit('normalized_address', address)
  await link('property_has_address', 'property', 'normalized_address')
  await emit('file', { name: 'Liberty CAD property detail ' + id, original_url: input.captures.sourceUrl })
  await link('property_has_file', 'property', 'file')
  const loc = location(legal)
  // Required even when no legal block or lot is reported.
  await emit('location', loc)
  await link('property_has_location', 'property', 'location')

  const deeds = table($, 'Deed Date|Type|Description|Grantor|Grantee|Volume|Page|Number')
  const transfers = []
  for (const row of deeds) {
    const [date, code, description, grantor, grantee] = row
    const warranty = /^(?:GWVL|SWVL|WDVL)$/.test(code) &&
      /^(?:(?:GENERAL|SPECIAL) )?WARRANTY W\/ ?VENDOR'S LIEN$/.test(description)
    // A deed history also lists affidavits, liens and corrections.
    if (!date || (!warranty && !/\bDEED\b/i.test(description)) || (grantor && grantor === grantee) ||
        /DEED OF TRUST|RELEASE|EASEMENT|CORRECTION|PLAT|MORTGAGE/i.test(description)) continue
    const m = /^(\d{1,2})\/(\d{1,2})\/(\d{4})$/.exec(date)
    if (!m) throw Error('Unexpected deed date')
    const iso = m[3] + '-' + m[1].padStart(2, '0') + '-' + m[2].padStart(2, '0')
    if (iso <= '1900-01-01' || Date.parse(iso) > Date.now() || new Date(iso).toISOString().slice(0, 10) !== iso)
      throw invalidSourceRecord;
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
  // Other consumers use these captures from the same unchanged source archive.
  const other = new Set(["buildings","districts"])
  const captures = archive.captures.filter(capture => !other.has(capture.name))
  if (!captures.length) return context.reject('MISSING_REQUIRED_CAPTURE')
  const input = { ...context.input, captures: { ...archive, captures } }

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
