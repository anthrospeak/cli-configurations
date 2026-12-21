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
  const homestead = /\bHomestead\b/i.test(field('Exemptions', true))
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
    await link('tax_has_file', key, 'file')
  }
  // The Tax group has a single authority edge. Keep all issuer records
  // source-linked, with the jurisdiction/rate pairs in the County graph.
  for (const [i, d] of districts.entries()) {
    const authority = await emit('tax_authority', { authority_account_identifier: d.code, authority_name: d.name,
      authority_category: d.category }, 'tax_authority_' + i)
    if (d.category === 'County') {
      await link('tax_has_authority', 'tax_' + year, authority)
      await link('property_has_tax_authority', 'property', authority)
    }
  }
  if (homestead) {
    await emit('tax_exemption', { tax_year: year, exemption_type: 'Homestead' })
    await link('tax_has_exemptions', 'tax_' + year, 'tax_exemption')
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
