import * as cheerio from 'cheerio'

const validId = id => typeof id === 'string' && /^[1-9]\d{0,9}$/.test(id)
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
  const type = /^(?:ST|LN|RD|AVE|DR|CT|BLVD|HWY|EXPY|FWY|PKWY|PL|PLZ|TER|CIR|TRL|CV|TRCE|WAY|LOOP|PASS|BND|PT|SQ|XING|WALK|RUN|PATH|VW|CRK)$/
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

// A subdivision unit preceding a block and lot identifies the plat.
// A condo's unit must appear independently in its situs.
function unitEvidence(legal, unit) {
  const condo = /\bCONDO(?:S|MINIUMS?)?\b/.test(legal)
  const description = condo ? legal : legal.replace(/\bUNIT [A-Z0-9-]+ (?=(?:BLK|BLOCK|BK) [A-Z0-9-]+ (?:LOT|LT) )/, '')
  const tags = [...description.matchAll(/\b(?:UNIT|SUITE|APT|BLDG|BUILDING) #?([A-Z0-9-]+)/g)]
  if ((condo && !unit) || tags.some(m => m[1] !== unit || /^(?:BLDG|BUILDING) /.test(m[0])))
    throw invalidSourceRecord;
}

function site(line, city, zip, plus, legal) {
  const bare = / (ST|RD|DR|AVE|BLVD|LN|CT|CIR|PKWY) ([A-Z0-9-]+)$/.exec(line)
  if (bare && /\bCONDO(?:S|MINIUMS?)?\b/.test(legal) && /\bUNIT #?([A-Z0-9-]+)/.exec(legal)?.[1] === bare[2])
    line = line.slice(0, -bare[2].length) + '#' + bare[2]
  else if (bare && /\d/.test(bare[2])) throw Error('Ambiguous bare secondary address')
  const fields = street(line)
  unitEvidence(legal, fields.unit_identifier)
  if (!/^78\d{3}$/.test(zip)) throw Error('Invalid property ZIP')
  return { ...fields, county_name: 'Nueces', country_code: 'US', state_code: 'TX', city_name: city,
    postal_code: zip, plus_four_postal_code: plus || null }
}

function describe(id, legal) {
  const condo = /\bCONDO(?:S|MINIUMS?)?\b/.test(legal)
  const property = { parcel_identifier: id, property_legal_description_text: legal || null,
    property_type: condo ? 'Unit' : 'LandParcel' }
  if (condo) property.ownership_estate_type = 'Condominium'
  const plat = /^([A-Z][A-Z0-9 .'&-]+?) (?:BLK|BLOCK|BK|LOT|LT|UNIT) [A-Z0-9-]+(?: |$)/.exec(legal)
  if (plat && !/\b(?:ACRES?|TRACT|PT OF|UNDIV)\b/.test(plat[1])) property.subdivision = plat[1]
  return property
}

function location(legal) {
  const single = label => {
    const tags = [...legal.matchAll(new RegExp('\\b(?:' + label + ') ([A-Z0-9-]+)\\b', 'g'))]
    return tags.length === 1 ? tags[0][1] : null
  }
  return { section: null, block: single('BLK|BLOCK|BK'), lot: single('LOT|LT'), township: null, range: null }
}
const endpoint = 'https://esearch.nuecescad.net/Property/View/'

function appraisal($, html, id) {
  if (!validId(id) || /__RequestVerificationToken|access_token|auth_token|sessionid=|client_secret|recaptchaToken=[\w-]+|<input[^>]*(?:csrf|token|password)/i.test(html))
    throw invalidSourceRecord;
  const headings = [...html.matchAll(/<h3>\s*Property ID: (\d+) For Year (\d{4})\s*<\/h3>/gi)]
  if (headings.length !== 1 || headings[0][1] !== id) throw invalidSourceRecord;
  const year = Number(headings[0][2])
  if (year < 1900 || year > new Date().getUTCFullYear() + 1 ||
      [...html.matchAll(/(?:var|const) (?:propId|propertyId) = '([^']*)'/g)].some(m => m[1] !== id) ||
      [...html.matchAll(/(?:var|const) (?:propYear|fileYr) = '?(\d+)/g)].some(m => +m[1] !== year) ||
      [...html.matchAll(/Property ID: (\d+)/g)].some(m => m[1] !== id))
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
  const lines = field('Situs Address', true)
  const place = /^([A-Z][A-Z '-]*), TX (\d{5})(?:-(\d{4}))?$/.exec(lines[1])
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

async function mapPreparedRecord({ input, readCapture, writeJson, writeRelationship }) {
  const captures = input.captures.captures
  if (captures.length !== 2 || captures[0].name !== 'appraisal' || captures[1].name !== 'building') throw invalidSourceRecord;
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
  const zoning = $('td').toArray().map(c => text($(c).text())).filter(s => /^Zoning:/.test(s))
  if (zoning.length > 1) throw Error('Conflicting zoning')
  const zone = zoning[0]?.slice(7).trim()
  if (zone && !missing.test(upper(zone))) property.zoning = zone
  const panel = captures[1].request
  const controls = [...html.matchAll(/propertyView\.getImprovements\('(True|False)','([A-Z])'\)/g)]
  const query = panel.multiValueQueryString
  const expected = { propertyId: id, year: String(year), hideValue: controls[0]?.[1], valueMethod: controls[0]?.[2] }
  if (controls.length !== 1 || panel.method !== 'GET' || panel.url !== 'https://esearch.nuecescad.net/Property/GetImprovements' ||
      Object.keys(query).length !== 4 || Object.entries(expected).some(([k, v]) =>
        !Array.isArray(query[k]) || query[k].length !== 1 || query[k][0] !== v))
    throw Error('Building request does not match the property page')
  const fragment = await readCapture('building')
  const b = cheerio.load(fragment)
  if (!fragment.includes('Property Improvement - Building') || /<script|<input|token=|sessionid/i.test(fragment) ||
      b('table').length !== b('.panel-table-info').length) throw Error('Unexpected building section')
  const ref = 'source_http_request_building'
  await writeJson(ref, panel)
  await link('source_http_request_has_source_document', ref, input.capture_documents.building)
  const livingAreas = []
  const years = new Set()
  const uses = new Set()
  for (const info of b('.panel-table-info').toArray()) {
    const summary = text(b(info).text())
    const area = /Living Area: ([\d,.]+) sqft/.exec(summary)
    const living = area && Number(area[1].replaceAll(',', ''))
    const rows = b(info).next('table').find('tr').toArray().map(r =>
      b(r).children('th,td').toArray().map(c => upper(b(c).text())))
    if (rows.shift()?.join('|') !== 'TYPE|DESCRIPTION|CLASS CD|YEAR BUILT|SQFT' || rows.some(row => row.length !== 5))
      throw invalidSourceRecord;
    for (const [, desc, , stamp, sqft] of rows) {
      const built = /^(?:18|19|20)\d\d$/.test(stamp) && +stamp <= year ? +stamp : null
      const size = Number(sqft.replaceAll(',', ''))
      if (!Number.isFinite(size) || size < 0) throw Error('Invalid component area')
      if (desc === 'MAIN AREA' && built) years.add(built)
    }
    if (living > 0) livingAreas.push(living)
    const use = /Type: (RESIDENTIAL|COMMERCIAL|INDUSTRIAL)\b/.exec(summary)?.[1]
    if (use) uses.add(use[0] + use.slice(1).toLowerCase())
  }
  // The CAD labels living area directly. A component's finish status is
  // not reported, so the required layout booleans cannot be populated.
  if (livingAreas.length === 1) property.livable_floor_area = String(livingAreas[0])
  if (years.size === 1 && uses.has('Residential')) property.property_structure_built_year = [...years][0]
  if (uses.size === 1) property.property_usage_type = [...uses][0]
  await emit('property', property)
  if (livingAreas.length || years.size || uses.size) await link('property_has_source_http_request', 'property', ref)
  await emit('normalized_address', address)
  await link('property_has_address', 'property', 'normalized_address')
  await emit('file', { name: 'Nueces CAD property detail ' + id, original_url: request.url })
  await link('property_has_file', 'property', 'file')
  const loc = location(legal)
  // Required even when no legal block or lot is reported.
  await emit('location', loc)
  await link('property_has_location', 'property', 'location')

  const money = v => {
    if (!/^\$(?:\d+|\d{1,3}(?:,\d{3})+)(?:\.\d{2})?(?: \([+=-]\))?$/.test(v)) throw Error('Unexpected CAD value')
    return Number(v.split(' ')[0].slice(1).replace(/,/g, ''))
  }
  const history = table($, 'Year|Improvements|Land Market|Ag Valuation|Appraised|HS Cap Loss|Assessed')
  const seen = new Set()
  for (const [stamp, ...amounts] of history) {
    if (!/^(?:19|20)\d\d$/.test(stamp) || +stamp > year || seen.has(stamp)) throw invalidSourceRecord;
    seen.add(stamp)
    if (amounts.every(v => v === 'N/A')) continue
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
    const tax = await emit('tax', { tax_year: Number(stamp), property_building_amount: building,
      property_land_amount: land, agricultural_valuation_amount: ag, property_market_value_amount: market,
      homestead_cap_loss_amount: cap, property_assessed_value_amount: assessed,
      monthly_tax_amount: null, period_start_date: null, period_end_date: null }, 'tax_' + stamp)
    await link('property_has_tax', 'property', tax)
  }

  const deeds = table($, 'Deed Date|Type|Description|Grantor|Grantee|Volume|Page|Number')
  const transfers = []
  for (const row of deeds) {
    const [date, code, description, grantor, grantee] = row
    // A deed history row can describe a non-conveyance. Require a deed
    // or explicit distinct parties on a dated ownership-history entry.
    if (!date || !grantee || missing.test(upper(grantee)) || grantor === grantee ||
        /DEED OF TRUST|LIEN|RELEASE|EASEMENT|CORRECTION|PLAT|MORTGAGE/i.test(description)) continue
    if (!/\bDEED\b/i.test(description) && !(grantor && ['CONV', 'AFF', 'UNKN', 'WDV', 'GWD', 'SWD', 'W-D', 'S-D', 'TXD'].includes(code))) continue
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
  const landRows = table($, 'Type|Description|Acreage|Sqft|Eff Front|Eff Depth|Market Value|Prod. Value')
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
    const sqft = total(3)
    const acres = total(2)
    if (acres || sqft) {
      await emit('lot', { lot_size_acre: acres || undefined, lot_area_sqft: sqft ? Math.round(sqft) : null,
        lot_type: (sqft ? sqft > 10890 : acres > 0.25) ? 'GreaterThanOneQuarterAcre' : 'LessThanOrEqualToOneQuarterAcre',
        lot_width_feet: null, lot_length_feet: null, landscaping_features: null, view: null, fencing_type: null,
        fence_height: null, fence_length: null, driveway_material: null, driveway_condition: null, lot_condition_issues: null })
      await link('property_has_lot', 'property', 'lot')
    }
  }
  // Keep joint, estate and ambiguous file-as strings intact in evidence.
  const parties = new Map()
  async function party(raw) {
    const label = upper(raw)
    // An ampersand between initials can be part of one entity's name.
    const business = /^[A-Z0-9 .,'-]+ (?:LLC|INC|CORP|LLP|LP|LTD|LIMITED PARTNERSHIP)\.?$/.test(label.replace(/\b([A-Z]) & ([A-Z])\b/, '$1 $2'))
    if (!label || missing.test(label) || (!business && label.includes('&')) || /\b(?:ET AL|ETAL|ETUX|ESTATE|TRUST|AND|HEIRS|TRUSTEE|JR|SR|III|II)\b/.test(label))
      return null
    if (parties.has(label)) return parties.get(label)
    const person = /^([A-Z][A-Z'-]+),? ([A-Z][A-Z'-]+)(?: ([A-Z]))?$/.exec(label)
    const title = v => v.toLowerCase().replace(/(^|[-'])[a-z]/g, s => s.toUpperCase())
    let type, value
    if (business) {
      type = 'company'
      value = { name: raw, sunbiz_document_number: null }
    } else if (person && !/\b(?:INC|CORP|LLC|LP|LTD|HOMES|BANK|REALTY|COMPANY|ASSOCIATES|INVESTMENTS|HOLDINGS|PARTNERSHIP)\b/.test(label)) {
      type = 'person'
      value = { last_name: title(person[1]), first_name: title(person[2]), middle_name: person[3] || null,
        prefix_name: null, suffix_name: null, birth_date: null, us_citizenship_status: null, veteran_status: null }
    } else return null
    const name = await emit(type, value, type + '_' + parties.size)
    parties.set(label, { type, name })
    return parties.get(label)
  }
  const owner = await party(field('Name'))
  if (owner) {
    await link(owner.type + '_has_property', owner.name, 'property')
    const mail = field('Mailing Address', true)
    if (mail.length === 3 && /^ATTN[.: ]/.test(mail[0])) mail.shift()
    if (mail.length === 3 && /^(?:UNIT|STE|APT|SUITE) #?[A-Z0-9-]+$/.test(mail[1]))
      mail.splice(0, 2, mail[0] + ' ' + mail[1])
    const place = /^([A-Z][A-Z '-]*), ([A-Z]{2}) (\d{5})(?:-(\d{4}))?$/.exec(mail[1])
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
    // Never promote Page or Volume to instrument number. Some references
    // repeat on different deed types and cannot identify a unique instrument.
    const unique = number && deeds.filter(d => d[7] === number).length === 1
    const deed = { deed_type: kinds.find(v => upper(v) === upper(description)) ||
      ({ 'SPCL W/DEED': 'Special Warranty Deed', 'SHERIFFS DEED': "Sheriff's Deed",
        'W/D & V/LN': 'Warranty Deed', 'GENERAL WARRANTY DEED': 'Warranty Deed' })[upper(description)],
      instrument_number: unique ? reference(number) : undefined,
      volume: volume !== number || unique ? reference(volume) : undefined,
      page: page !== number || unique ? reference(page) : undefined }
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
