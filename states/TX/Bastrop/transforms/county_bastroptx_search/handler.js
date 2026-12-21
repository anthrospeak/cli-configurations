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

  const money = raw => {
    if (raw === 'N/A') return undefined
    if (!/^\$(?:\d+|\d{1,3}(?:,\d{3})+)(?:\.\d\d)?$/.test(raw)) throw Error('Malformed valuation')
    return Number(raw.slice(1).replace(/,/g, ''))
  }
  const grid = $('section.value-summary table')
  const years = grid.find('thead th').toArray().slice(1).map(c => text($(c).text()))
  const labels = ['Building Value', 'Land Market Value', 'Land Ag Value', 'Appraised', 'Cap Loss', 'Assessed Value']
  const series = grid.find('tbody tr').toArray()
  if (grid.length !== 1 || years[0] !== String(year) || new Set(years).size !== years.length ||
      years.some(v => !/^(19|20)\d\d$/.test(v) || +v > year) || series.length !== labels.length)
    throw invalidSourceRecord;
  const amounts = labels.map(label => {
    const rows = series.filter(r => text($(r).children('th').text()) === label)
    if (rows.length !== 1 || $(rows[0]).children('td').length !== years.length)
      throw invalidSourceRecord;
    return $(rows[0]).children('td').toArray().map(c => money(text($(c).text())))
  })
  if (text($('section.juris h3').text()) !== year + ' Property Taxing Jurisdictions')
    throw invalidSourceRecord;
  const districtRows = table($, 'section.juris', 'Entity|Description|Market Value|Taxable Value|Tax Rate')
  const districts = districtRows.filter(r => !r.includes('TOTALS')).map(([code, name, market, taxable, raw]) => {
    const category = code === 'G01' ? 'County' : / ISD$/.test(name) ? 'Independent School District' :
      /^CITY OF /.test(name) ? 'Municipal' : /EMERGENCY|^ESD/.test(name) ? 'Special District' :
      /COMMUNITY COLLEGE/.test(name) ? 'Community College District' : null
    if (!name || !code || !/^(?:\d+(?:\.\d+)?|N\/A)$/.test(raw)) throw Error('Invalid jurisdiction')
    return { code, name, category, market: money(market), taxable: money(taxable),
      rate: raw === 'N/A' ? undefined : Number(raw) }
  })
  if (new Set(districts.map(d => d.code)).size !== districts.length) throw Error('Conflicting authorities')
  for (const [i, stamp] of years.entries()) {
    const [building, land, ag, appraised, cap, assessed] = amounts.map(row => row[i])
    // The district's appraised column includes market land, not agricultural use value.
    const market = building != null && land != null ? building + land : undefined
    if (market != null && appraised != null && Math.abs(market - appraised) > 0.01)
      throw Error('Appraised value differs from market components')
    const value = { tax_year: +stamp, property_building_amount: building ?? null, property_land_amount: land,
      agricultural_valuation_amount: ag, property_market_value_amount: market, homestead_cap_loss_amount: cap,
      property_assessed_value_amount: assessed, monthly_tax_amount: null, period_start_date: null, period_end_date: null }
    if (+stamp === year) {
      for (const [prefix, type] of Object.entries({ county: 'County', school: 'Independent School District',
        special_district: 'Special District', city: 'Municipal', college: 'Community College District' })) {
        const matches = districts.filter(d => d.category === type)
        if (matches.length === 1) value[prefix + '_taxable_value_amount'] = matches[0].taxable
      }
      if (districts.some(d => d.market != null && market != null && d.market !== market))
        throw Error('Conflicting market value')
    }
    if (amounts.every(row => row[i] == null) && !(+stamp === year && districts.some(d => d.rate != null || d.taxable != null)))
      throw invalidSourceRecord;
    const key = await emit('tax', value, 'tax_' + stamp)
    await link('property_has_tax', 'property', key)
  }
  for (const [i, d] of districts.entries()) {
    const district = await emit('tax_jurisdiction', { jurisdiction_name: d.name, jurisdiction_type: d.category },
      'tax_jurisdiction_' + i)
    await link('tax_has_tax_jurisdiction', 'tax_' + year, district)
    if (d.rate != null || d.taxable != null) {
      const value = await emit('tax_exemption', { tax_year: year, tax_rate: d.rate, taxable_value_amount: d.taxable },
        'tax_exemption_' + i)
      await link('tax_jurisdiction_has_tax_exemption', district, value)
    }
  }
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
  await emit('parcel', { parcel_identifier: id })
  await link('property_has_parcel', 'property', 'parcel')
  const acres = field('Acreage', true).replace(/,/g, '')
  if (property.property_type !== 'Unit' && /^\d+(?:\.\d+)?$/.test(acres) && +acres > 0) {
    await emit('lot', { lot_size_acre: +acres, lot_area_sqft: Math.round(+acres * 43560),
      lot_type: +acres > 0.25 ? 'GreaterThanOneQuarterAcre' : 'LessThanOrEqualToOneQuarterAcre',
      lot_width_feet: null, lot_length_feet: null, landscaping_features: null, view: null, fencing_type: null,
      fence_height: null, fence_length: null, driveway_material: null, driveway_condition: null, lot_condition_issues: null })
    await link('property_has_lot', 'property', 'lot')
  }
  // Keep joint, estate and ambiguous file-as strings intact in evidence.
  const parties = new Map()
  async function party(raw) {
    const label = upper(raw)
    if (!label || missing.test(label) || /&|\b(?:ET AL|ETAL|ETUX|ESTATE|TRUST|AND|HEIRS|TRUSTEE|JR|SR|III|II)\b/.test(label))
      return null
    if (parties.has(label)) return parties.get(label)
    const person = /^([A-Z][A-Z'-]+), ([A-Z][A-Z'-]+)(?: ([A-Z][A-Z'-]*))?$/.exec(label)
    const title = v => v.toLowerCase().replace(/(^|[-'])[a-z]/g, s => s.toUpperCase())
    let type, value
    if (/^[A-Z0-9 .,'-]+ (?:LLC|INC|CORP|LLP|LP|LTD|LIMITED PARTNERSHIP)\.?$/.test(label)) {
      type = 'company'
      value = { name: raw, sunbiz_document_number: null }
    } else if (person && !/\b(?:INC|CORP|LLC|LP|LTD|HOMES|BANK|REALTY|COMPANY|ASSOCIATES|INVESTMENTS|HOLDINGS|PARTNERSHIP)\b/.test(label)) {
      type = 'person'
      value = { last_name: title(person[1]), first_name: title(person[2]), middle_name: person[3] ? title(person[3]) : null,
        prefix_name: null, suffix_name: null, birth_date: null, us_citizenship_status: null, veteran_status: null }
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
    const place = /^([A-Z][A-Z '-]*), ([A-Z]{2}) (\d{5})(?:-(\d{4}))?$/.exec(lines[1])
    if (lines.length === 2 && place && !missing.test(place[1]) && !/^(00000|99999)$/.test(place[3])) {
      let line
      try { line = street(lines[0]) } catch { continue }
      const address = await emit('normalized_address', { ...line, city_name: place[1], state_code: place[2],
        country_code: 'US', postal_code: place[3], plus_four_postal_code: place[4] || null }, 'normalized_address_mail_' + i)
      await link(owner.type + '_has_mailing_address', owner.name, address)
    }
  }
  // Preserve references even when no deed date is printed. Do not
  // manufacture an ownership transfer to attach an undated deed.
  const kinds = ['Warranty Deed', 'Special Warranty Deed', 'Quitclaim Deed', 'Grant Deed', 'Gift Deed',
    'Transfer on Death Deed', "Trustee's Deed", "Sheriff's Deed", 'Tax Deed', 'Life Estate Deed']
  const reference = s => /^[A-Z0-9-]+$/i.test(s) && /[1-9]/.test(s) ? s : undefined
  const entries = [...transfers, ...deeds.filter(row => !row[0] && /\bDEED\b/i.test(row[2]) &&
    !/DEED OF TRUST|RELEASE|EASEMENT|MORTGAGE/i.test(row[2])).map(row => ({ row }))]
  for (const [index, { iso, row }] of entries.entries()) {
    const sale = iso && await emit('sales_history', { ownership_transfer_date: iso }, 'sales_history_' + index)
    if (sale) await link('property_has_sales_history', 'property', sale)
    const [, , description, grantor, grantee, volume, page, number] = row
    // Never promote Page or Volume to instrument number. Some references
    // repeat on different deed types and cannot identify a unique instrument.
    const unique = number && deeds.filter(d => d[7] === number).length === 1
    const deed = { deed_type: kinds.find(v => upper(v) === upper(description)) ||
        (/^WARRANTY DEED WITH VENDOR'S LIEN$/i.test(description) ? 'Warranty Deed' : undefined),
      instrument_number: unique ? reference(number) : undefined,
      volume: volume !== number || unique ? reference(volume) : undefined,
      page: page !== number || unique ? reference(page) : undefined }
    if (Object.values(deed).some(Boolean)) {
      const doc = await emit('deed', deed, 'deed_' + index)
      if (sale) await link('sales_history_has_deed', sale, doc)
      await link('deed_has_file', doc, 'file')
    }
    if (!sale) continue
    for (const raw of new Set([grantor, grantee])) {
      const participant = await party(raw)
      if (participant) await link('sales_history_has_' + participant.type, sale, participant.name)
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
