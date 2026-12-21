import * as cheerio from 'cheerio'

const endpoint = 'https://smithcad-search.gsacorp.io/parcel/'
const validId = id => typeof id === 'string' && /^[1-9]\d{17}$/.test(id)
const text = v => (v ?? '').replace(/\s+/g, ' ').trim()
const upper = v => text(v).toUpperCase()
const missing = /\b(?:MISSING|T B D|TBA|TEST|MULTIPLE|VARIOUS|NONAME|UNADDRESSED|UNKNOWN|UNK|NONE|NULL|UNASSIGNED|UNNAMED|UNAVAILABLE|UNDISCLOSED|UNDETERMINED|INVALID|VACANT|PENDING|TBD|REDACTED|CONFIDENTIAL|N A|NA|NO (?:STREET|SITUS|ADDRESS|NAME)|NOT (?:ASSIGNED|APPLICABLE|AVAILABLE))\b|^X+$/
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
  if (/^9{5,}/.test(number) || !/^[A-Z0-9][A-Z0-9 .'-]*$/.test(name) || !/[A-Z]/.test(name) ||
      /\b(?:APT|SUITE|UNIT|STE|BLDG|BUILDING|LOT|TRLR|P\.?O\.? BOX)\b/.test(name) ||
      /\b(?:N|S|W|E|NE|NW|SE|SW)\b/.test(name) || missing.test(name) || missing.test(unit || '') || /^0+$/.test(unit) ||
      /\b(?:ST|DR|LN|RD|BLVD|CT|EXPY|FWY) \d/.test(name))
    throw invalidSourceRecord;
  const route = /^(?:FM|CR|SH|HWY|COUNTY ROAD|STATE HIGHWAY) ?(\d+[A-Z]?)$/.exec(name)
  return { street_number: number, street_name: name, street_pre_directional_text: pre,
    street_post_directional_text: post, street_suffix_type: suffix ? suffix[0] + suffix.slice(1).toLowerCase() : null,
    unit_identifier: unit || null, route_number: route?.[1] || null }
}


function appraisal($, html, id) {
  if (!validId(id) || /csrf|access_token|sessionid=|client_secret|captcha|<input[^>]*(?:token|password)/i.test(html))
    throw invalidSourceRecord;
  const detail = $('section.parcel-info .parcel-detail')
  const printed = id.replace(/^(\d)(\d{5})(\d{4})(\d{2})(\d{6})$/, '$1.$2.$3.$4.$5')
  function field(label, optional = false) {
    const rows = detail.find('tr').toArray().filter(r => text($(r).children('th').text()) === label)
    if (!rows.length && optional) return ''
    if (rows.length !== 1 || $(rows[0]).children('td').length !== 1) throw invalidSourceRecord;
    const cell = $(rows[0]).children('td').clone()
    cell.find('br').replaceWith('\n')
    return label === 'Location' ? cell.text().trim().split(/\r?\n/).map(upper).filter(Boolean) : text(cell.text())
  }
  const lines = field('Location')
  if (detail.length !== 1 || field('Parcel ID') !== printed || !/^R\d{6,}$/.test(field('PIN')) ||
      text($('h1.title-heading').text()) !== 'Parcel ' + printed ||
      upper($('title').text()) !== lines[0] + ' - ' + printed + ' - SMITH COUNTY APPRAISAL DISTRICT' ||
      $('a.map-link').first().attr('href') !== '/map/#' + id ||
      $('section.notices a').toArray().some(a => $(a).attr('href') !== '/notices/' + text($(a).text()) + '/' + id))
    throw invalidSourceRecord;
  const legalSection = detail.find('section.legal').clone()
  if (legalSection.length !== 1 || text(legalSection.find('h2').text()) !== 'Legal Description')
    throw Error('Missing or conflicting legal section')
  legalSection.find('h2').remove()
  legalSection.find('br').replaceWith(' ')
  const legal = text(legalSection.text())
  const place = /^(?:([A-Z][A-Z '-]+), )?TX(?: (75\d{3})(?:-?(\d{4}))?)?$/.exec(lines[1])
  if (lines.length !== 2 || !place || missing.test(place[1])) throw Error('Missing or ambiguous situs')
  const address = { ...street(lines[0]), county_name: 'Smith', country_code: 'US', state_code: 'TX',
    city_name: place[1] || null, postal_code: place[2] || null, plus_four_postal_code: place[3] || null }
  const units = [...upper(legal).matchAll(/\b(?:UNIT|SUITE|APT|BLDG|BUILDING) #?([A-Z0-9-]+)/g)]
  if ((/\bCONDO(?:S|MINIUMS?)?\b/.test(upper(legal + ' ' + field('Use Code'))) && !address.unit_identifier) ||
      units.some(m => m[1] !== address.unit_identifier)) throw invalidSourceRecord;
  return { field, address, legal }
}

function table($, selector, header) {
  const section = $(selector)
  const grid = section.find('table')
  if (section.length !== 1) throw Error('Missing or duplicate ' + selector)
  if (!grid.length && / None$/.test(text(section.text()))) return []
  if (grid.length !== 1 || grid.find('thead th').toArray().map(c => text($(c).text())).join('|') !== header)
    throw Error('Unexpected columns for ' + selector)
  return grid.find('tbody tr').toArray().map(r => {
    $(r).find('br').replaceWith(' '); const cells = $(r).children('td').toArray().map(c => text($(c).text()))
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
  const { field, address, legal } = appraisal($, html, id)
  const link = (type, from, to) => writeRelationship({ type, from, to, name: 'rel_' + from + '_' + to })
  async function emit(type, value, name = type) {
    await writeJson(name, value)
    await link(type + '_has_source_http_request', name, 'source_http_request')
    return name
  }
  await writeJson('source_http_request', request)
  await link('source_http_request_has_source_document', 'source_http_request', input.capture_documents.appraisal)
  const use = upper(field('Use Code'))
  const single = /: SINGLE FAMILY RESIDENCE$/.test(use)
  const property = { parcel_identifier: id, property_legal_description_text: legal || null,
    property_type: single ? 'SingleFamily' : /CONDO/.test(use) ? 'Unit' : 'LandParcel' }
  if (single || /RESIDENTIAL LOTS|CONDO/.test(use)) property.property_usage_type = 'Residential'
  const subdivision = field('Subdivision', true).replace(/^S\d+ - /, '')
  if (subdivision && !missing.test(upper(subdivision))) property.subdivision = subdivision
  const buildings = table($, 'section.buildings', 'Type|Description|Class CD|Year Built|SQFT')
  const homes = buildings.filter(r => r[0] === 'RESIDENCE')
  if (buildings.length && buildings.every(r => /^(?:MULTI-USE OFFICE|OFFICES)$/.test(r[0]))) {
    property.property_usage_type = 'OfficeBuilding'
    property.build_status = 'Improved'
    if (buildings.length === 1) property.property_type = 'Building'
  }
  if (homes.length === 1) {
    const [, , , year, area] = homes[0]
    if (/^\d{4}$/.test(year) && +year > 1600 && +year <= new Date().getUTCFullYear() + 1)
      property.property_structure_built_year = +year
    const main = $('section.value-summary tbody tr').toArray().filter(r => text($(r).children('th').text()) === 'Main Area Sq Ft')
    const current = text($(main[0]).children('td').first().text()).replaceAll(',', '')
    if (single && /^[1-9]\d*$/.test(current) && +current >= +area) property.livable_floor_area = current
    property.build_status = 'Improved'
  }
  const pair = /^([A-Z0-9-]*)\/([A-Z0-9-]*)$/.exec(upper(field('Block/Lot', true)))
  const loc = { block: pair?.[1] || null, lot: pair?.[2] || null, section: null, range: null, township: null }
  for (const [, k, value] of upper(legal).matchAll(/\b(BLOCK|LOT) ([A-Z0-9-]+)\b/g)) {
    if (loc[k.toLowerCase()] && loc[k.toLowerCase()] !== value) throw Error('Conflicting legal ' + k)
    loc[k.toLowerCase()] = value
  }
  await emit('property', property)
  await emit('normalized_address', address)
  await link('property_has_address', 'property', 'normalized_address')
  await emit('file', { name: 'Smith CAD property detail ' + id, original_url: request.url })
  await link('property_has_file', 'property', 'file')
  await emit('location', loc)
  await link('property_has_location', 'property', 'location')

  // The jurisdiction heading may point to a future roll. Only the column labels date the values.
  const grid = $('section.value-summary table'), rates = $('section.juris table')
  const cells = nodes => nodes.toArray().map(c => text($(c).text()))
  const years = cells(grid.find('thead th')).slice(1)
  if (grid.length !== 1 || rates.length !== 1 || !years.length ||
      years.some((v, i) => !/^20\d\d$/.test(v) || +v > new Date().getUTCFullYear()+1 || (i && +v >= +years[i-1])) ||
      cells(rates.find('thead th')).join('|') !== ['Jurisdiction', ...years].join('|'))
    throw invalidSourceRecord;
  function money(raw) {
    if (!/^\$(?:\d+|\d{1,3}(?:,\d{3})+)(?:\.\d\d)?$/.test(raw)) throw Error('Invalid CAD amount')
    return Number(raw.slice(1).replaceAll(',', ''))
  }
  const series = ['Total Building Value', 'Total Land Value', 'Total Property Value', 'Special Use Appraisal',
    'Cap Loss', 'Net Assessed Value'].map(label => {
      const rows = grid.find('tbody tr').toArray().filter(r => text($(r).children('th').text()) === label)
      const data = cells($(rows[0]).children('td'))
      if (rows.length !== 1 || data.length !== years.length) throw invalidSourceRecord;
      return data.map(money)
    })
  const rows = rates.find('tbody tr').toArray().map(row => $(row).children('td').toArray())
  const totals = rows.pop()
  if (!rows.length || text($(totals[0]).text()) !== 'TOTAL CALCULATED TAX AMOUNT' ||
      totals.length !== years.length + 1) throw invalidSourceRecord;
  const districts = rows.map(([head, ...data]) => {
    const name = text($(head).find('div').eq(1).text())
    const [key, category] = name === 'SMITH COUNTY' ? ['county','County'] :
      /^CITY OF /.test(name) ? ['city','Municipal'] : / ISD$/.test(name) ? ['school','Independent School District'] :
      /COLLEGE/.test(name) ? ['college','Community College District'] :
      /EMERGENCY|\bESD/.test(name) ? ['special_district','Special District'] : [null, null]
    if (!name || data.length !== years.length || text($(head).find('div').eq(2).text()) !== 'Tax ValueTax RateTax')
      throw invalidSourceRecord;
    const amounts = data.map(cell => {
      const node = $(cell).clone()
      node.find('br').replaceWith('|')
      const parts = text(node.text()).split('|').map(text)
      if (parts.length !== 3 || !/^\d*\.\d+$/.test(parts[1])) throw Error('Missing district amount or rate')
      return { taxable: money(parts[0]), rate: +parts[1], charge: money(parts[2]) }
    })
    return { name, key, category, amounts }
  })
  if (new Set(districts.map(d => d.name)).size !== districts.length || !districts.some(d => d.key === 'county'))
    throw invalidSourceRecord;
  const homestead = /\bHS: Homestead\b/.test(field('Exemptions', true))
  for (const [i, stamp] of years.entries()) {
    const [building, land, market, special, cap, assessed] = series.map(s => s[i])
    const total = money(text($(totals[i+1]).text()))
    if (building + land !== market || (!special && Math.abs(market - cap - assessed) > 1) ||
        Math.abs(districts.reduce((sum, d) => sum + d.amounts[i].charge, 0) - total) > 0.005)
      throw Error('Conflicting values or district totals for ' + stamp)
    const value = { tax_year: +stamp, property_building_amount: building, property_land_amount: land,
      property_market_value_amount: market, property_assessed_value_amount: assessed,
      yearly_tax_amount: total, monthly_tax_amount: null, period_start_date: null, period_end_date: null,
      millage_rate: Math.round(districts.reduce((sum,d) => sum + d.amounts[i].rate, 0) * 1e6) / 1e5 }
    // Cap Loss can also refer to a non-homestead limitation.
    if (i === 0 && homestead) value.homestead_cap_loss_amount = cap
    for (const d of districts) {
      if (d.key && districts.filter(a => a.key === d.key).length === 1)
        value[d.key + '_taxable_value_amount'] = d.amounts[i].taxable
    }
    const key = await emit('tax', value, 'tax_' + stamp)
    await link('property_has_tax', 'property', key)
  }
  for (const [j, d] of districts.entries()) {
    const district = await emit('tax_jurisdiction', { jurisdiction_name: d.name, jurisdiction_type: d.category },
      'tax_jurisdiction_' + j)
    for (const [i, year] of years.entries()) {
      await link('tax_has_tax_jurisdiction', 'tax_' + year, district)
      const { taxable, rate } = d.amounts[i]
      const info = await emit('tax_exemption', { tax_year: +year, tax_rate: rate, taxable_value_amount: taxable },
        'tax_exemption_' + j + '_' + year)
      await link('tax_jurisdiction_has_tax_exemption', district, info)
    }
  }

  await emit('parcel', { parcel_identifier: id })
  await link('property_has_parcel', 'property', 'parcel')
  const acres = field('Acreage', true).replaceAll(',', '')
  const lines = table($, 'section.land', 'Code|Description|Zone|Front|Depth|Units|Unit Type|Acreage')
  if (property.property_type !== 'Unit' && /^\d+(?:\.\d+)?$/.test(acres) && +acres > 0) {
    const line = lines.length === 1 && lines[0][6] === 'S' ? lines[0] : null
    const area = line?.[5].replaceAll(',', '')
    const feet = n => /^\d+(?:\.\d+)?$/.test(n) && Number.isSafeInteger(+n) && +n > 0 ? +n : null
    await emit('lot', { lot_size_acre: +acres, lot_area_sqft: /^[1-9]\d*$/.test(area) ? +area : Math.round(+acres * 43560),
      lot_type: +acres > 0.25 ? 'GreaterThanOneQuarterAcre' : 'LessThanOrEqualToOneQuarterAcre',
      lot_length_feet: feet(line?.[3]), lot_width_feet: feet(line?.[4]), landscaping_features: null, view: null,
      fencing_type: null, fence_height: null, fence_length: null, driveway_material: null, driveway_condition: null,
      lot_condition_issues: null })
    await link('property_has_lot', 'property', 'lot')
  }

  const documents = table($, 'section.sale', 'Instrument /Official Record|Date|Type|Ownership')
  const summary = field('Transfer Date', true), reference = field('Instrument Number', true)
  if (summary && !documents.some(([ref, date]) => date === summary && (!reference || ref === reference)))
    throw invalidSourceRecord;
  const transfers = []
  for (const [instrument, date, label, parties] of documents) {
    if ((!/\bDEED\b/.test(label) && label !== 'CONVEYANCE') || /DEED OF TRUST|CORRECTION|MORTGAGE|RELEASE|EASEMENT|CONTRACT FOR DEED/.test(label))
      continue
    const m = /^(\d\d)\/(\d\d)\/(\d{4})$/.exec(date)
    const iso = m && m[3] + '-' + m[1] + '-' + m[2]
    if (date && (!iso || iso <= '1900-01-01' || !Number.isFinite(Date.parse(iso)) ||
        new Date(iso).toISOString().slice(0, 10) !== iso || Date.parse(iso) > Date.now()))
      throw invalidSourceRecord;
    const actors = parties.split(/(?:Grantor|Grantee): */).map(text).filter(Boolean)
    transfers.push({ instrument, iso, label, actors })
  }
  transfers.sort((a,b) => (b.iso || '').localeCompare(a.iso || ''))
  // Keep joint, estate and ambiguous file-as strings intact in evidence.
  const parties = new Map()
  async function party(raw) {
    const label = upper(raw)
    if (!label || missing.test(label) || (/&/.test(label) && !/^[A-Z] & [A-Z] [A-Z ]+ LLC$/.test(label)) || /\b(?:ET AL|ETAL|ETUX|ESTATE|TRUST|AND|HEIRS|TRUSTEE|III|II)\b/.test(label))
      return null
    if (parties.has(label)) return parties.get(label)
    const person = /^([A-Z][A-Z'-]+),? ([A-Z][A-Z'-]+)(?: ((?!JR$|SR$)[A-Z][A-Z\x27-]*))?(?: (JR|SR))?$/.exec(label)
    const title = v => v.toLowerCase().replace(/(^|[-'])[a-z]/g, s => s.toUpperCase())
    let type, value
    if (/^[A-Z0-9 &.,'-]+ (?:LLC|INC|CORP|COMPANY|LLP|LP|LTD|LIMITED PARTNERSHIP)\.?$/.test(label)) {
      type = 'company'
      value = { name: raw, sunbiz_document_number: null }
    } else if (person && !/\b(?:SECRETARY|AFFAIRS|LIFE|RENTALS|CITY|INC|CORP|LLC|LP|LTD|HOMES|BANK|REALTY|COMPANY|ASSOCIATES|INVESTMENTS|HOLDINGS|PARTNERSHIP)\b/.test(label)) {
      type = 'person'
      value = { last_name: title(person[1]), first_name: title(person[2]), middle_name: person[3] ? title(person[3]) : null,
        prefix_name: null, suffix_name: person[4] ? title(person[4]) + '.' : null, birth_date: null, us_citizenship_status: null, veteran_status: null }
    } else return null
    const name = await emit(type, value, type + '_' + parties.size)
    parties.set(label, { type, name })
    return parties.get(label)
  }
  for (const [i, el] of $('.ownership > div').toArray().entries()) {
    const mail = $(el).children('p')
    if (mail.length > 1) continue
    // GSA can append an Agent heading and the representative's name
    // after the mailing paragraph. Only the leading owner line is a party.
    const first = $(el).contents().toArray().find(node => node.type !== 'text' || text(node.data))
    if (first?.type !== 'text') continue
    const owner = await party(text(first.data))
    if (!owner) continue
    await link(owner.type + '_has_property', owner.name, 'property')
    mail.find('br').replaceWith('\n')
    const lines = mail.text().split('\n').map(upper).filter(Boolean)
    const place = /^([A-Z][A-Z '-]*), ([A-Z]{2}) (\d{5})(?:-?(\d{4}))?$/.exec(lines[1])
    if (lines.length === 2 && place && !missing.test(place[1]) && !/^(00000|99999)$/.test(place[3])) {
      let line
      try { line = street(lines[0]) } catch { continue }
      const address = await emit('normalized_address', { ...line, city_name: place[1], state_code: place[2],
        country_code: 'US', postal_code: place[3], plus_four_postal_code: place[4] && place[4] !== '0000' ? place[4] : null }, 'normalized_address_mail_' + i)
      await link(owner.type + '_has_mailing_address', owner.name, address)
    }
  }
  // Corrections are independently documented, without asserting a new transfer.
  for (const [i, [ref, , kind]] of documents.entries()) {
    if (kind !== 'CORRECTION DEED' || !/^[A-Z0-9 -]+$/.test(ref) || !/[1-9]/.test(ref)) continue
    const doc = await emit('deed', { deed_type: 'Correction Deed', instrument_number: ref }, 'deed_correction_' + i)
    await link('deed_has_file', doc, 'file')
  }
  for (const [i, { iso, instrument, label, actors }] of transfers.entries()) {
    const sale = iso && await emit('sales_history', { ownership_transfer_date: iso }, 'sales_history_' + i)
    if (sale) await link('property_has_sales_history', 'property', sale)
    const kind = /^SPECIAL WARRANTY DEED/.test(label) ? 'Special Warranty Deed' :
      /^WARRANTY DEED/.test(label) ? 'Warranty Deed' : /TRUSTEE.?S DEED/.test(label) ? "Trustee's Deed" :
      /QUIT ?CLAIM DEED/.test(label) ? 'Quitclaim Deed' : label === 'GIFT DEED' ? 'Gift Deed' : undefined
    // Keep the full labeled instrument string, including any prefix and leading zeros.
    const number = /^[A-Z0-9 -]+$/.test(instrument) && /[1-9]/.test(instrument) ? instrument : undefined
    if (number || kind) {
      const doc = await emit('deed', { deed_type: kind, instrument_number: number }, 'deed_' + i)
      await link('deed_has_file', doc, 'file')
      if (sale) await link('sales_history_has_deed', sale, doc)
    }
    if (sale) for (const raw of new Set(actors)) {
      const actor = await party(raw)
      if (actor) await link('sales_history_has_' + actor.type, sale, actor.name)
    }
  }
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
