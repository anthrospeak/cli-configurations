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

// The misspelling "owerId" is the parameter used by the CAD detail page.
const jurisdictions = 'https://esearch.libertycad.com/Property/GetTaxes'
function districtQuery(html, id, year, field) {
  const matches = [...html.matchAll(/propertyView\.getTaxJurisdiction\('(True|False)', '(\d+)'\)/g)]
  if (matches.length > 1) throw Error('Ambiguous jurisdiction panel')
  if (!matches.length || matches[0][1] !== 'False') return null
  if (matches[0][2] !== field('Owner ID')) throw invalidSourceRecord;
  return { propertyId: [id], hideValue: ['False'], year: [String(year)], owerId: [matches[0][2]] }
}

async function mapPreparedRecord({ input, readCapture, writeJson, writeRelationship }) {
  const captures = input.captures.captures
  if (captures[0]?.name !== 'appraisal') throw invalidSourceRecord;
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

  const money = v => {
    if (!/^\$(?:\d+|\d{1,3}(?:,\d{3})+)(?:\.\d{2})?(?: \([+=-]\))?$/.test(v)) throw Error('Unexpected CAD value')
    return Number(v.split(' ')[0].slice(1).replace(/,/g, ''))
  }
  const taxable = {}
  const districts = districtQuery(html, id, year, field)
  if (captures.length !== 1 + (districts ? 1 : 0)) throw invalidSourceRecord;
  if (districts) {
    const { name, request: req } = captures.at(-1)
    const q = req.multiValueQueryString
    if (name !== 'districts' || req.url !== jurisdictions || req.method !== 'GET' || Object.keys(q).length !== 4 ||
        Object.keys(districts).some(k => !Array.isArray(q[k]) || q[k].length !== 1 || q[k][0] !== districts[k][0]))
      throw Error('Conflicting jurisdiction request')
    const panel = cheerio.load(await readCapture(name))
    if (upper(panel('.panel-table-info').text()) !== 'OWNER: ' + upper(field('Name')))
      throw Error('Jurisdiction owner mismatch')
    const source = 'source_http_request_districts'
    await writeJson(source, req)
    await link('source_http_request_has_source_document', source, input.capture_documents.districts)
    const rows = table(panel, 'Entity|Description|Tax Rate|Market Value|Taxable Value|Estimated Tax|Freeze Ceiling')
    const codes = new Set()
    let totalRate = 0
    for (const [code, label, rate, value, amount] of rows) {
      if (!/^\d+\.\d{6}$/.test(rate)) throw Error('Unexpected district rate')
      totalRate += Number(rate)
      if (!code || !label || (code === 'GLI' && label !== 'LIBERTY COUNTY') || codes.has(code) || money(value) !== money(field('Market Value')))
        throw invalidSourceRecord;
      codes.add(code)
      const [category, kind] = label === 'LIBERTY COUNTY' ? ['County', 'county']
        : / ISD$/.test(label) ? ['Independent School District', 'school']
        : /^CITY OF /.test(label) ? ['Municipal', 'city']
        : /^WATER DISTRICT/.test(label) ? ['Water District', 'special_district']
        : /^HOSPITAL DISTRICT/.test(label) ? ['Hospital District', 'hospital']
        : /^NAVIGATION[- ]/.test(label) ? ['Special District', 'special_district']
        : /\bESD\b|EMERGENCY SERVICES/.test(label) ? ['Special District', null] : [null, null]
      if (kind) {
        const key = kind + '_taxable_value_amount'
        if (Object.hasOwn(taxable, key)) throw Error('Multiple authorities for ' + kind)
        taxable[key] = money(amount)
      }
      // Both Tax authority links are singular. County retains all districts.
      if (code !== 'GLI') continue
      const key = 'tax_authority'
      await writeJson(key, { authority_name: label, authority_category: category, authority_account_identifier: code })
      await link('tax_authority_has_source_http_request', key, source)
      await link('property_has_tax_authority', 'property', key)
    }
    if (!codes.has('GLI')) throw Error('Missing county jurisdiction')
    const printed = /Total Tax Rate: (\d+\.\d{6})/.exec(text(panel.root().text()))
    if (!printed || Math.abs(Number(printed[1]) - totalRate) > 0.000001) throw Error('Conflicting tax rates')
    // Rates are dollars per $100. The schema uses dollars per $1,000.
    taxable.millage_rate = Number((totalRate * 10).toFixed(5))
  }
  const history = table($, 'Year|Improvements|Land Market|Ag Valuation|Appraised|HS Cap Loss|Assessed')
  const seen = new Set()
  for (const [stamp, ...amounts] of history) {
    if (!/^(?:19|20)\d\d$/.test(stamp) || +stamp > year || seen.has(stamp)) throw invalidSourceRecord;
    seen.add(stamp)
    const [building, land, ag, appraised, cap, assessed] = amounts.map(money)
    const current = Number(stamp) === year
    // Improvements and land are the market components. The Appraised
    // column can reflect a productivity valuation. Assessed is separate.
    const market = building + land
    if (current && (market !== money(field('Market Value')) || assessed !== money(field('Assessed Value')) ||
        cap !== money(field('HS Cap Loss')) || appraised !== money(field('Appraised Value')) ||
        building !== money(field('Improvement Homesite Value')) + money(field('Improvement Non-Homesite Value')) ||
        land !== money(field('Land Homesite Value')) + money(field('Land Non-Homesite Value')) + money(field('Agricultural Market Valuation'))))
      throw Error('Conflicting current and historical CAD amounts')
    const tax = await emit('tax', { tax_year: Number(stamp), ...(current ? taxable : {}), property_building_amount: building,
      property_land_amount: land, agricultural_valuation_amount: ag, property_market_value_amount: market,
      homestead_cap_loss_amount: cap, property_assessed_value_amount: assessed,
      monthly_tax_amount: null, period_start_date: null, period_end_date: null }, 'tax_' + stamp)
    await link('property_has_tax', 'property', tax)
    if (current && districts) {
      await link('tax_has_source_http_request', tax, 'source_http_request_districts')
      await link('tax_has_authority', tax, 'tax_authority')
    }
    await link('tax_has_file', tax, 'file')
    if (current) {
      const printed = field('Exemptions').split('For privacy')[0]
      // Use only exemption codes explicitly printed on the selected roll.
      for (const [pattern, type] of [[/\bHS\b/, 'Homestead'], [/\b(?:DVHS|DV[1-4]S?|DP)\b/, 'Wid/Vet/Dis']]) {
        if (!pattern.test(printed)) continue
        const key = type === 'Homestead' ? 'tax_exemption_hs' : 'tax_exemption_dis'
        await emit('tax_exemption', { tax_year: year, exemption_type: type }, key)
        // Tax allows one direct exemption link. Additional codes retain their year and source.
        if (type === 'Homestead' || !/\bHS\b/.test(printed)) await link('tax_has_exemptions', tax, key)
      }
    }
  }
  if (!seen.has(String(year))) throw invalidSourceRecord;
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
  // Other consumers use these captures from the same unchanged source archive.
  const other = new Set(["buildings"])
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
    if (error === invalidSourceRecord) return context.reject('INVALID_SOURCE_EVIDENCE')
    throw error
  }
  for (const [method, args] of pending) await context[method](...args)
}
