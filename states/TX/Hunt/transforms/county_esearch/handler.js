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
  const parts = raw.split(' ')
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
      tags.some(m => (condo || /\d/.test(m[1])) && m[1] !== fields.unit_identifier))
    throw Error('Missing or conflicting legal unit')
  if (!/^7[5-9]\d{3}$/.test(zip)) throw Error('Invalid property ZIP')
  return { ...fields, county_name: 'Hunt', country_code: 'US', state_code: 'TX', city_name: city,
    postal_code: zip, plus_four_postal_code: plus || null }
}

function describe(id, legal) {
  const condo = /\bCONDO(?:S|MINIUMS?)?\b/.test(legal)
  const property = { parcel_identifier: id, property_legal_description_text: legal || null,
    property_type: condo ? 'Unit' : 'LandParcel' }
  if (condo) property.ownership_estate_type = 'Condominium'
  const plat = /^S\d+ (.+?) (?:BLK|BLOCK|LOT) /.exec(legal)
  if (plat) property.subdivision = plat[1]
  return property
}

function location(legal) {
  const single = label => {
    const tags = [...legal.matchAll(new RegExp('\\b(?:' + label + ') ([A-Z0-9-]+)\\b', 'g'))]
    return tags.length === 1 ? tags[0][1] : null
  }
  const parts = /\bLOT (.+?) ACRES? /.exec(legal)
  return { section: single('SEC|SECTION'), block: single('BLK|BLOCK'), lot: parts?.[1] || single('LOT'), township: null, range: null }
}
const endpoint = 'https://esearch.hctax.info/Property/View/'

function appraisal($, html, id) {
  if (!validId(id) || /__RequestVerificationToken|access_token|auth_token|sessionid=|client_secret|recaptchaToken=[\w-]+|<input[^>]*(?:csrf|token|password)/i.test(html))
    throw invalidSourceRecord;
  const headings = [...html.matchAll(/<h3>\s*Property ID: (\d+) For Year (\d{4})\s*<\/h3>/gi)]
  if (headings.length !== 1 || headings[0][1] !== id) throw invalidSourceRecord;
  const year = Number(headings[0][2])
  if (!/Hunt Tax Property Search/i.test($('title').text()) ||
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
  const legal = upper(field('Legal Description'))
  if ([...html.matchAll(/data-property-id="(\d+)"/gi)].some(m => m[1] !== id) ||
      [...html.matchAll(/(?:var|const) (propId|propertyId|propYear) = '?(\d+)'?;/g)].some(m => m[2] !== (m[1] === 'propYear' ? String(year) : id)))
    throw invalidSourceRecord;
  const lines = field('Situs Address', true)
  const place = /^([A-Z][A-Z '-]*), (?:TX )?(\d{5})(?:-(\d{4}))?$/.exec(lines[1])
  if (lines.length !== 2 || !place || missing.test(place[1])) throw Error('Missing or ambiguous property situs')
  const address = site(lines[0], place[1], place[2], place[3], legal)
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


// The public detail view calls GetTaxes with the printed year and
// its own 'owerId' routing value (spelling as published).
const districts = 'https://esearch.hctax.info/Property/GetTaxes'
function panelQuery(html, id, year) {
  const tags = [...html.matchAll(/propertyView\.getTaxJurisdiction\('(True|False)', '(\d+)'\)/g)]
  if (tags.length !== 1 || tags[0][1] !== 'False') throw Error('Unavailable public tax details')
  return { propertyId: [id], hideValue: ['False'], year: [String(year)], owerId: [tags[0][2]] }
}

async function mapPreparedRecord({ input, readCapture, writeJson, writeRelationship }) {
  const captures = input.captures.captures
  if (captures.length !== 2 || captures[0].name !== 'appraisal') throw invalidSourceRecord;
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
  const property = describe(id, legal)
  const labels = $('td strong').toArray().filter(label => text($(label).text()) === 'Zoning:')
  if (labels.length > 1) throw Error('Ambiguous zoning')
  const zoning = labels.length ? text($(labels[0]).parent().text()).replace(/^Zoning:\s*/, '') : ''
  if (zoning && !missing.test(upper(zoning)) && zoning !== 'N/A') property.zoning = zoning
  await emit('property', property)
  await emit('normalized_address', address)
  await link('property_has_address', 'property', 'normalized_address')
  await emit('file', { name: 'Hunt Tax property detail ' + id, original_url: request.url })
  await link('property_has_file', 'property', 'file')
  const loc = location(legal)
  // Required even when no legal block or lot is reported.
  await emit('location', loc)
  await link('property_has_location', 'property', 'location')

  const money = v => {
    if (!/^\$(?:\d+|\d{1,3}(?:,\d{3})+)(?:\.\d{2})?(?: \([+=-]\))?$/.test(v)) throw Error('Unexpected CAD value')
    return Number(v.split(' ')[0].slice(1).replace(/,/g, ''))
  }
  // The billing table predates the valuation history. Keep each printed
  // annual base tax, never the outstanding balance or a payment total.
  const bills = new Map()
  const amountsByYear = new Map()
  const jurisdictions = new Map()
  const billing = table($, 'Year|Taxing Jurisdiction|Taxable Value|Base Tax|Base Taxes Paid|Base Tax Due|Discount/Penalty & Interest|Attorney Fees|Amount Due')
  for (const [stamp, label, taxable, base] of billing) {
    const total = /^(\d{4}) Total:$/.exec(label)
    if (total) {
      const y = total[1]
      if (!jurisdictions.get(y)?.has('HUNT COUNTY') || bills.has(y) ||
          Math.abs(amountsByYear.get(y) - money(base)) > 0.005) throw invalidSourceRecord;
      bills.set(y, { yearly_tax_amount: money(base) })
      continue
    }
    if (!/^(?:19|20)\d\d$/.test(stamp) || +stamp > year || !label || bills.has(stamp))
      throw invalidSourceRecord;
    if (!jurisdictions.has(stamp)) jurisdictions.set(stamp, new Map())
    const rows = jurisdictions.get(stamp)
    if (rows.has(label)) throw invalidSourceRecord;
    rows.set(label, money(taxable))
    amountsByYear.set(stamp, (amountsByYear.get(stamp) || 0) + money(base))
  }
  if (!bills.size || bills.size !== jurisdictions.size) throw Error('Incomplete tax totals')
  for (const [stamp, rows] of jurisdictions) {
    const amounts = bills.get(stamp)
    for (const [label, amount] of rows) {
      const kind = label === 'HUNT COUNTY' ? 'county'
        : label === 'HUNT MEMORIAL HD' ? 'hospital'
        : / ISD$/.test(label) ? 'school'
        : /, CITY OF$/.test(label) ? 'city'
        : / COLLEGE$/.test(label) ? 'college' : null
      if (!kind) continue
      const field = kind + '_taxable_value_amount'
      if (Object.hasOwn(amounts, field)) throw Error('Ambiguous district value')
      amounts[field] = amount
    }
  }
  const query = panelQuery(html, id, year)
  const { name, request: req } = captures[1]
  const params = req.multiValueQueryString
  if (name !== 'districts' || req.url !== districts || req.method !== 'GET' || !params ||
      Object.keys(params).length !== 4 || Object.keys(query).some(k =>
        !Array.isArray(params[k]) || params[k].length !== 1 || params[k][0] !== query[k][0]))
    throw Error('Conflicting Hunt jurisdiction request')
  const panel = cheerio.load(await readCapture(name))
  const ownerName = upper(field('Name'))
  if (!ownerName || upper(panel('.panel-table-info').text()) !== 'OWNER: ' + ownerName)
    throw Error('Jurisdiction owner mismatch')
  const source = 'source_http_request_districts'
  await writeJson(source, req)
  await link('source_http_request_has_source_document', source, input.capture_documents.districts)
  const rows = table(panel, 'Entity|Description|Tax Rate|Market Value|Taxable Value|Estimated Tax|Freeze Ceiling')
  const values = jurisdictions.get(String(year))
  const codes = new Set()
  const labelsSeen = new Set()
  let rateSum = 0
  for (const [code, label, rate, market, taxable] of rows) {
    if (!code || codes.has(code) || labelsSeen.has(label) || (code === 'GHT') !== (label === 'HUNT COUNTY') ||
        !/^\d+\.\d{6}$/.test(rate) || money(market) !== money(field('Market Value')) ||
        values?.get(label) !== money(taxable)) throw invalidSourceRecord;
    codes.add(code)
    labelsSeen.add(label)
    rateSum += Number(rate)
  }
  const totalRate = /^Total Tax Rate: (\d+\.\d{6})$/.exec(text(panel('.panel-footer').first().text()))
  if (!totalRate || !codes.has('GHT') || codes.size !== values.size || Math.abs(Number(totalRate[1]) - rateSum) > 1e-7)
    throw Error('Incomplete district set or inconsistent total rate')
  // Convert the published rate per $100 to mills. Estimates in the
  // district panel are separate from the billed base tax above.
  bills.get(String(year)).millage_rate = Number((rateSum * 10).toFixed(5))
  const districtKeys = []
  for (const [, label] of rows) {
    const category = label === 'HUNT COUNTY' ? 'County' : /, CITY OF$/.test(label) ? 'Municipal'
      : / ISD$/.test(label) ? 'Independent School District'
      : label === 'HUNT MEMORIAL HD' ? 'Hospital District' : null
    const key = 'tax_jurisdiction_' + districtKeys.length
    await writeJson(key, { jurisdiction_name: label, jurisdiction_type: category })
    await link('tax_jurisdiction_has_source_http_request', key, source)
    districtKeys.push(key)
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
    const tax = await emit('tax', { tax_year: Number(stamp), ...bills.get(stamp), property_building_amount: building,
      property_land_amount: land, agricultural_valuation_amount: ag, property_market_value_amount: market,
      homestead_cap_loss_amount: cap, property_assessed_value_amount: assessed,
      monthly_tax_amount: null, period_start_date: null, period_end_date: null }, 'tax_' + stamp)
    await link('property_has_tax', 'property', tax)
    if (current) await link('tax_has_source_http_request', tax, source)
    if (current) for (const key of districtKeys) await link('tax_has_tax_jurisdiction', tax, key)
  }
  for (const [stamp, amounts] of bills) {
    if (seen.has(stamp)) continue
    const tax = await emit('tax', { tax_year: Number(stamp), ...amounts, property_building_amount: null,
      monthly_tax_amount: null, period_start_date: null, period_end_date: null }, 'tax_' + stamp)
    await link('property_has_tax', 'property', tax)
  }
  if (!seen.has(String(year))) throw invalidSourceRecord;
  await emit('parcel', { parcel_identifier: id })
  await link('property_has_parcel', 'property', 'parcel')
  const acres = /\bACRES? (\d*\.?\d+)$/.exec(legal)?.[1]
  if (acres && Number(acres) > 0 && property.property_type !== 'Unit') {
    await emit('lot', { lot_size_acre: Number(acres), lot_area_sqft: Math.round(Number(acres) * 43560),
      lot_type: Number(acres) > 0.25 ? 'GreaterThanOneQuarterAcre' : 'LessThanOrEqualToOneQuarterAcre',
      lot_width_feet: null, lot_length_feet: null, landscaping_features: null, view: null, fencing_type: null,
      fence_height: null, fence_length: null, driveway_material: null, driveway_condition: null, lot_condition_issues: null })
    await link('property_has_lot', 'property', 'lot')
  }
  function person(first, middle, last, suffix) {
    const title = (x) => x.toLowerCase().replace(/\b[a-z]/g, (c) => c.toUpperCase())
    return {
      first_name: title(first),
      middle_name: middle ? title(middle) : null,
      last_name: title(last),
      suffix_name: { JR: 'Jr.', SR: 'Sr.' }[suffix] || suffix || null,
      prefix_name: null,
      birth_date: null,
      us_citizenship_status: null,
      veteran_status: null,
    }
  }
  function parties(label) {
    const name = upper(label).replace(/\s+ET AL\.?$/, '')
    if (!name || /\b(?:UNKNOWN|CONFIDENTIAL|REDACTED|ESTATE OF|TRUSTEE|TRUST)\b/.test(name)) return []
    if ((/\b(LLC|LTD|L P|LP|INC|CORP|BANK|CORPORATION)\.?$/.test(name) || /^BANK OF [A-Z ]+$/.test(name)) &&
        !/[&]|\bAND\b/.test(name))
      return [['company', { name, sunbiz_document_number: null }]]
    // Hunt CAD files by surname first. A second given name alone does not establish a surname.
    const first = name.split(/\s*&\s*|\s+AND\b/)[0]
    if (
      /\b(?:HOMES?|ISD|BANK|BUILDERS|GROUP|PROPERTIES|HOLDINGS|COMPANY|CO|LLC|INC|INVESTMENTS|REALTY|PARTNERS|ASSOCIATION|SCHOOL|CHURCH|DISTRICT|CITY OF|ESTATE)\b/.test(
        first,
      )
    )
      return []
    const m = /^([A-Z'-]+),? ([A-Z'-]+)(?: ([A-Z'-]+))?(?: (JR|SR|II|III|IV))?$/.exec(first)
    if (!m) return []
    const suffix = m[4] || (/^(JR|SR|II|III|IV)$/.test(m[3]) ? m[3] : null)
    return [['person', person(m[2], suffix === m[3] ? null : m[3], m[1], suffix)]]
  }

  for (const [party, value] of parties(ownerName)) {
    await emit(party, value)
    await link(party + '_has_property', party, 'property')
    const mail = field('Mailing Address', true)
    const place = /^([A-Z][A-Z '-]*),? ([A-Z]{2}) (\d{5})(?:-(\d{4}))?$/.exec(mail[1])
    if (mail.length === 2 && place && !missing.test(place[1]) && !/^(00000|99999)$/.test(place[3])) {
      let line
      try { line = street(mail[0]) } catch { /* Unrepresentable owner mailing address */ }
      if (line) {
        await emit('normalized_address', { ...line, city_name: place[1], state_code: place[2], country_code: 'US',
          postal_code: place[3], plus_four_postal_code: place[4] || null }, 'normalized_address_mail')
        await link(party + '_has_mailing_address', party, 'normalized_address_mail')
      }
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
