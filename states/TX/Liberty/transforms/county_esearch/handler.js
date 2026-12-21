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

// The CAD detail itself supplies both the year and the display flags.
// Never request hidden values or use the component table as a permit.
function buildingQuery(html, id, year, field) {
  const display = [...html.matchAll(/propertyView\.getImprovements\('(True|False)','([A-Z])'\)/g)]
  if (display.length > 1) throw Error('Duplicate improvement panel')
  if (!display.length || display[0][1] !== 'False') return null
  if (['Improvement Homesite Value', 'Improvement Non-Homesite Value'].every(k => /^\$0(?: |$)/.test(field(k)))) return null
  return { propertyId: [id], year: [String(year)], hideValue: [display[0][1]], valueMethod: [display[0][2]] }
}
const buildings = 'https://esearch.libertycad.com/Property/GetImprovements'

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
  const money = v => {
    if (!/^\$(?:\d+|\d{1,3}(?:,\d{3})+)(?:\.\d{2})?(?: \([+=-]\))?$/.test(v)) throw Error('Unexpected CAD value')
    return Number(v.split(' ')[0].slice(1).replace(/,/g, ''))
  }
  const garages = []
  const expected = buildingQuery(html, id, year, field)
  let verifiedBuilding = false
  if (expected) {
    const { name, request: req } = captures[1]
    const q = req.multiValueQueryString
    if (name !== 'buildings' || req.method !== 'GET' || req.url !== buildings ||
        Object.keys(q).length !== 4 || Object.keys(expected).some(key =>
          !Array.isArray(q[key]) || q[key].length !== 1 || q[key][0] !== expected[key][0]))
      throw Error('Wrong CAD building request')
    const b = cheerio.load(await readCapture(name))
    let total = 0
    const homes = []
    for (const panel of b('.panel-table-info').toArray()) {
      const line = text(b(panel).text())
      const amount = /Value: (\$[\d,.]+)$/.exec(line)
      const area = /Living Area: ([\d,.]+) sqft/.exec(line)
      if (!amount || !area) throw invalidSourceRecord;
      total += money(amount[1])
      const sqft = Number(area[1].replace(/,/g, ''))
      if (!Number.isFinite(sqft)) throw Error('Unknown living area')
      if (!sqft) continue
      const rows = b(panel).next('table').find('tr').toArray().map(tr =>
        b(tr).children('th, td').toArray().map(td => text(b(td).text())))
      if (rows[0]?.join('|') !== 'Type|Description|Class CD|Year Built|SQFT') throw invalidSourceRecord;
      for (const [, description, , built, size] of rows) {
        if (description.startsWith('ATTACHED GARAGE - FINISHED INTERIOR') && /^[1-9]\d*$/.test(size))
          garages.push({ size_square_feet: +size, built_year: /^(?:18|19|20)\d\d$/.test(built) && +built <= year ? +built : null })
      }
      const mobile = /Type: MOBILE HOME /i.test(line)
      const main = rows.filter(r => mobile ? r[0] === 'LVM' || r[1] === 'STANDARD M HOME' : r[1] === 'MAIN AREA' || r[1] === 'LIVING AREA' || r[0] === 'LA')
      const partial = /Description: RESIDENTIAL-\d{1,2}% COMPLETE\b/i.test(line)
      homes.push({ sqft, mobile, partial, residential: /Type: RESIDENTIAL /i.test(line),
        built: new Set(main.map(row => row[3])).size === 1 ? main[0][3] : null })
    }
    // This same-service fragment does not repeat an ID. Require the exact
    // page request above and reconcile all component values with this roll.
    if (!total) throw Error('Empty building details')
    verifiedBuilding = total === money(field('Improvement Homesite Value')) + money(field('Improvement Non-Homesite Value'))
    // A separate cost panel may disagree with the actual appraisal.
    // Keep both documents, but emit no building facts from an unverified panel.
    if (!verifiedBuilding) {
      homes.length = 0
      garages.length = 0
    }
    if (homes.length && homes.every(home => home.residential || home.mobile || home.partial)) {
      property.property_usage_type = 'Residential'
      // A partial home and an existing home can occupy the same site.
      // Do not assign either structure's status, year or size to the whole.
      if (homes.every(home => !home.partial)) property.build_status = 'Improved'
      if (homes.every(home => home.partial)) property.build_status = 'UnderConstruction'
    }
    if (homes.length === 1 && !homes[0].partial && (homes[0].residential || homes[0].mobile)) {
      const { sqft, built } = homes[0]
      if (homes[0].mobile) property.property_type = 'ManufacturedHome'
      property.livable_floor_area = String(sqft)
      if (/^(?:18|19|20)\d\d$/.test(built) && +built <= year) property.property_structure_built_year = +built
    }
    await writeJson('source_http_request_buildings', req)
    await link('source_http_request_has_source_document', 'source_http_request_buildings', input.capture_documents.buildings)
  }
  await emit('property', property)
  if (verifiedBuilding) await link('property_has_source_http_request', 'property', 'source_http_request_buildings')
  for (const [index, garage] of garages.entries()) {
    const key = 'layout_garage_' + index
    await writeJson(key, {
      space_type: 'Attached Garage', space_type_index: String(index + 1), ...garage,
      is_finished: true, is_exterior: false,
      flooring_material_type: null, has_windows: null, window_design_type: null,
      window_material_type: null, window_treatment_type: null, furnished: null,
      paint_condition: null, flooring_wear: null, clutter_level: null,
      visible_damage: null, countertop_material: null, cabinet_style: null,
      fixture_finish_quality: null, design_style: null, natural_light_quality: null,
      decor_elements: null, pool_type: null, pool_equipment: null,
      spa_type: null, safety_features: null, view_type: null,
      lighting_features: null, condition_issues: null, pool_condition: null,
      pool_surface_type: null, pool_water_quality: null,
    })
    await link('layout_has_source_http_request', key, 'source_http_request_buildings')
    await link('property_has_layout', 'property', key)
  }
  await emit('normalized_address', address)
  await link('property_has_address', 'property', 'normalized_address')
  await emit('file', { name: 'Liberty CAD property detail ' + id, original_url: input.captures.sourceUrl })
  await link('property_has_file', 'property', 'file')
  const loc = location(legal)
  // Required even when no legal block or lot is reported.
  await emit('location', loc)
  await link('property_has_location', 'property', 'location')

  const districtKeys = []
  const taxable = {}
  const districts = districtQuery(html, id, year, field)
  if (captures.length !== (expected ? 2 : 1) + (districts ? 1 : 0)) throw invalidSourceRecord;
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
      const key = 'tax_jurisdiction_' + codes.size
      await writeJson(key, { jurisdiction_name: label, jurisdiction_type: category })
      await link('tax_jurisdiction_has_source_http_request', key, source)
      districtKeys.push(key)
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
    if (amounts.every(value => value === 'N/A') && +stamp !== year) continue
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
      for (const key of districtKeys) await link('tax_has_tax_jurisdiction', tax, key)
    }
  }

  if (!seen.has(String(year))) throw invalidSourceRecord;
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
  await emit('parcel', { parcel_identifier: id })
  await link('property_has_parcel', 'property', 'parcel')

  // Land components are additive on the parcel. Do not treat a condo's
  // shared site as the lot of a particular apartment.
  const landRows = !html.includes('Eff Front') ? [] : table($, 'Type|Description|Acreage|Sqft|Eff Front|Eff Depth|Market Value|Prod. Value')
  const measure = raw => {
    if (!raw) return null
    if (!/^(?:\d+|\d{1,3}(?:,\d{3})+)(?:\.\d+)?$/.test(raw)) throw Error('Invalid land measure')
    return Number(raw.replace(/,/g, ''))
  }
  if (landRows.length && property.property_type !== 'Unit') {
    const total = index => {
      const values = landRows.map(row => measure(row[index]))
      return values.every(v => v != null) ? Number(values.reduce((sum, n) => sum + n, 0).toFixed(6)) : null
    }
    // Schema length runs parallel to the street. Only a single land
    // row gives usable effective dimensions. Retain fractions in evidence.
    const dimension = index => landRows.length === 1 && Math.round(measure(landRows[0][index])) || null
    const sqft = total(3)
    const reported = total(2)
    const legalArea = /, ACRES? (\d*\.?\d+)(?:,|$)/.exec(legal)
    const acres = legalArea ? Number(legalArea[1]) : reported
    if (reported && legalArea && Math.abs(acres - reported) > 0.005 * landRows.length + 0.000001)
      throw Error('Conflicting legal and tabulated acreage')
    if (acres || sqft) {
      await emit('lot', { lot_size_acre: acres || undefined, lot_area_sqft: sqft ? Math.round(sqft) : null,
        lot_type: (sqft ? sqft > 10890 : acres > 0.25) ? 'GreaterThanOneQuarterAcre' : 'LessThanOrEqualToOneQuarterAcre',
        lot_width_feet: dimension(5),
        lot_length_feet: dimension(4), landscaping_features: null, view: null, fencing_type: null,
        fence_height: null, fence_length: null, driveway_material: null, driveway_condition: null, lot_condition_issues: null })
      await link('property_has_lot', 'property', 'lot')
    }
  }
  // Keep joint, estate and ambiguous file-as strings intact in evidence.
  const parties = new Map()
  async function party(raw) {
    const label = upper(raw)
    if (!label || missing.test(label) || /\b(?:ET AL|ETAL|ETVIR|ETUX|ESTATE|TRUST|HEIRS|TRUSTEE)\b/.test(label))
      return null
    const suffix = / (JR|SR|II|III|IV)\.?$/.exec(label)?.[1]
    const person = /^([A-Z][A-Z'-]+),? ([A-Z][A-Z'-]+)(?: ([A-Z][A-Z'-]*)\.?)?$/.exec(suffix ? label.slice(0, label.lastIndexOf(' ')) : label)
    const title = v => v.toLowerCase().replace(/(^|[-'])[a-z]/g, s => s.toUpperCase())
    let type, value
    if (!/\bDBA\b/.test(label) && /^[A-Z0-9 .,&'-]+ (?:LLC(?: SERIES \d+)?|INC|CORP|LLP|LP|LTD|LIMITED PARTNERSHIP)\.?$/.test(label)) {
      type = 'company'
      value = { name: raw, sunbiz_document_number: null }
    } else if (person && !/\b(?:AND|INC|CORP|LLC|LP|LTD|HOMES|BANK|SECRETARY|DEPARTMENT|AFFAIRS|REALTY|COMPANY|ASSOCIATES|INVESTMENTS|HOLDINGS|PARTNERSHIP)\b/.test(label)) {
      type = 'person'
      value = { last_name: title(person[1]), first_name: title(person[2]), middle_name: person[3] ? title(person[3]) : null,
        prefix_name: null, suffix_name: ({ JR: 'Jr.', SR: 'Sr.' })[suffix] || suffix || null, birth_date: null, us_citizenship_status: null, veteran_status: null }
    } else return null
    const canonical = JSON.stringify(value)
    if (parties.has(canonical)) return parties.get(canonical)
    const name = await emit(type, value, type + '_' + parties.size)
    parties.set(canonical, { type, name })
    return parties.get(canonical)
  }
  const owner = await party(field('Name'))
  if (owner) {
    await link(owner.type + '_has_property', owner.name, 'property')
    const mail = field('Mailing Address', true)
    const place = /^([A-Z][A-Z '-]*),? ([A-Z]{2}) (\d{5})(?:-(\d{4}))?$/.exec(mail[1])
    if (mail.length === 2 && place && !missing.test(place[1]) && !/^(00000|99999)$/.test(place[3])) {
      let line
      try { line = street(mail[0]) } catch { /* PO box or other unrepresentable label */ }
      if (line) {
        await emit('normalized_address', { ...line, city_name: place[1], state_code: place[2], country_code: 'US',
          postal_code: place[3], plus_four_postal_code: place[4] || null }, 'normalized_address_mail')
        await link(owner.type + '_has_mailing_address', owner.name, 'normalized_address_mail')
      }
    }
  }
  const kinds = ['Warranty Deed', 'Special Warranty Deed', 'Quitclaim Deed', 'Grant Deed', 'Gift Deed',
    'Transfer on Death Deed', "Trustee's Deed", "Sheriff's Deed", 'Tax Deed', 'Life Estate Deed']
  const reference = s => /^[A-Z0-9-]+$/i.test(s) && /[1-9]/.test(s) ? s : undefined
  for (const [index, { iso, row }] of transfers.entries()) {
    const sale = await emit('sales_history', { ownership_transfer_date: iso }, 'sales_history_' + index)
    await link('property_has_sales_history', 'property', sale)
    const [, , description, grantor, grantee, volume, page, number] = row
    // Preserve the printed references even when several entries share an instrument.
    const generic = upper(description).replace(/ (?:W\/ ?VENDOR(?:'S)? LIEN|WITH VENDOR'S LIEN|RESERVING LIFE ESTATE)$/, '')
      .replace(/^(?:GENERAL )?WARRANTY(?: DEED)?$/, 'WARRANTY DEED')
      .replace(/^SPECIAL WARRANTY$/, 'SPECIAL WARRANTY DEED').replace(/^(?:SUBSTITUTE )?TRUSTEES DEED$/, "TRUSTEE'S DEED")
    const deed = { deed_type: kinds.find(v => upper(v) === generic),
      instrument_number: reference(number),
      volume: reference(volume),
      page: reference(page) }
    if (Object.values(deed).some(Boolean)) {
      const doc = await emit('deed', deed, 'deed_' + index)
      await link('sales_history_has_deed', sale, doc)
      await link('deed_has_file', doc, 'file')
    }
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
