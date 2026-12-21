import * as cheerio from 'cheerio'

const endpoint = 'https://johnsoncad.com/wp-json/wp/v2/pages/8151'
const query = id => ({ parcel: [id], _fields: ['content.rendered'] })
const valid = id => typeof id === 'string' && /^\d{3}\.\d{4}\.\d{5}$/.test(id)

// The public property-search shortcode emits a stylesheet before WordPress's JSON.
// Preserve the entire reply and parse only the rendered record in its envelope.
function detail(body, id) {
  if (!valid(id) || /\b(?:nonce|sessionid|access_token|password|authorization)\b/i.test(body))
    throw invalidSourceRecord;
  const html = JSON.parse(body.replace(/^\s*<style>[^<]*<\/style>\s*/, '')).content.rendered
  const ids = [...html.matchAll(/class="cadps-parcel-id">Property ID: (\d+)</g)]
  const geo = [...html.matchAll(/<th>Geographic ID<\/th><td>([^<]*)<\/td>/g)]
  if (ids.length !== 1 || ids[0][1] !== id.replaceAll('.', '') || geo.length !== 1 ||
      geo[0][1] !== id || !html.includes('class="is-current" href="https://johnsoncad.com/property-search/?parcel=' + id + '">Current<'))
    throw invalidSourceRecord;
  return html
}

const clean = s => (s ?? '').trim().replace(/\s+/g, ' ').toUpperCase()
function address(line, city) {
  const match = /^([1-9]\d*[A-Z]?) (?:([NS][EW]?|[EW]) )?([A-Z0-9][A-Z0-9 .'-]*?)(?: (RD|DR|ST|LN|CT|TRL|AVE|BLVD|CIR|PL|CV|WAY|HWY|PKWY|LOOP|TER|PASS|WALK|RUN|BND|VW|TRCE|PATH|XING))?(?: ([NS][EW]?|[EW]))?(?: (?:# ?|UNIT #?|APT #?|STE #?|SUITE #?)([A-Z0-9]+(?:-[A-Z0-9]+)*))?$/.exec(line)
  const bad = /\b(?:NONE|NA|N A|NULL|TBD|TBA|UNKNOWN|UNK|UNASSIGNED|UNNAMED|UNAVAILABLE|UNDEFINED|INVALID|PLACEHOLDER|PENDING|REDACTED|CONFIDENTIAL|VACANT|NO (?:ADDRESS|SITUS|NAME|STREET)|NOT (?:AVAILABLE|ASSIGNED|APPLICABLE)|TEST|X+)\b/
  if (!match || bad.test(line) || (city && (!/^[A-Z][A-Z '-]+$/.test(city) || bad.test(city))) ||
      !/[A-Z]/.test(match[3]) || /\b(?:APT|STE|UNIT|BLDG|BUILDING|SUITE|LOT|[NS][EW]?|[EW]|P\.?O\.? BOX)\b/.test(match[3]) ||
      /^0+$/.test(match[6])) throw invalidSourceRecord;
  const [, number, pre, street, suffix, post, unit] = match
  const route = /^(?:COUNTY ROAD|CR|FM|SH|HWY|STATE HIGHWAY) ([1-9]\d*[A-Z]?)$/.exec(street)
  if (!suffix && !route) throw Error('Ambiguous street format')
  return { country_code: 'US', state_code: 'TX', county_name: 'Johnson', city_name: city || null,
    postal_code: null, plus_four_postal_code: null, street_number: number, street_name: street,
    street_pre_directional_text: pre || null, street_post_directional_text: post || null,
    street_suffix_type: suffix ? suffix[0] + suffix.slice(1).toLowerCase() : null,
    route_number: route?.[1] || null, unit_identifier: unit || null }
}

async function mapPreparedRecord({ input, readCapture, writeJson, writeRelationship }) {
  const captures = input.captures.captures
  if (captures.length !== 1 || captures[0].name !== 'appraisal') throw invalidSourceRecord;
  const request = captures[0].request
  const q = request.multiValueQueryString
  const id = q?.parcel?.[0]
  if (request.url !== endpoint || request.method !== 'GET' || Object.keys(q).length !== 2 ||
      Object.entries(query(id)).some(([k,v]) => !Array.isArray(q[k]) || q[k].length !== 1 || q[k][0] !== v[0]))
    throw invalidSourceRecord;
  const $ = cheerio.load(detail(await readCapture('appraisal'), id))
  const text = e => $(e).text().trim().replace(/\s+/g, ' ')
  function rows(table) {
    if (table.length !== 1) throw Error('Missing or duplicate CAD table')
    return table.find('tr').toArray().map(tr => $(tr).find('td,th').toArray().map(text))
  }
  function section(label) {
    const heading = $('h2,h3').toArray().filter(h => text(h) === label)
    if (!heading.length) return []
    if (heading.length !== 1) throw Error('Duplicate ' + label)
    return rows($(heading[0]).next('table'))
  }
  function fields(pairs) {
    if (pairs.some(r => r.length !== 2) || new Set(pairs.map(r => r[0])).size !== pairs.length)
      throw Error('Duplicate or malformed CAD attributes')
    return Object.fromEntries(pairs)
  }
  if (!$('td').toArray().some(td => clean(text(td)) === 'JOHNSON COUNTY'))
    throw invalidSourceRecord;
  const a = fields(rows($('.cadps-detail-table').first()))
  const legal = clean(a['Legal Description'])
  const parts = clean(a['Situs Address']).split(/\s*,\s*/)
  if (parts.length !== 2 || !parts[1] || !legal || legal === '—' || a['Geographic ID'] !== id ||
      $('.cadps-detail').length !== 1 || $('th').toArray().filter(h => text(h) === 'Situs Address').length !== 1)
    throw invalidSourceRecord;
  const site = address(...parts)
  const unit = site.unit_identifier
  if ((/\bCONDO(?:S|MINIUMS?)?\b/.test(legal) && !unit) ||
      [...legal.matchAll(/\b(?:APT|UNIT|SUITE|BLDG|BUILDING) #?([A-Z0-9-]+)/g)].some(m => m[1] !== unit))
    throw invalidSourceRecord;
  const use = clean(a['Property Use'])
  const single = /\bSINGLE FAMILY$/.test(use)
  const duplex = /\bDUPLEXES$/.test(use)
  const year = a['Year Built']
  const area = /^([\d,]+) sqft$/.exec(a['Heated Building Area'])?.[1]?.replaceAll(',', '')
  const prop = { parcel_identifier: id, property_legal_description_text: legal, property_type: 'LandParcel' }
  if (/^\d{4}$/.test(year) && +year >= 1700 && +year <= new Date().getUTCFullYear())
    prop.property_structure_built_year = +year
  if (/\bINDUSTRIAL$/.test(use)) prop.property_usage_type = 'Industrial'
  if (/\bCOMMERCIAL$/.test(use)) prop.property_usage_type = 'Commercial'
  if (/\bRESI, VACANT INVENTORY$/.test(use)) prop.build_status = 'VacantLand'
  if (/\b(?:RESIDENTIAL|RESI)\b/.test(use)) prop.property_usage_type = 'Residential'
  if (prop.property_structure_built_year && +area > 0) {
    prop.build_status = 'Improved'
    if (+area >= 10) prop.area_under_air = area
  }
  if ((single || duplex) && +area > 0) {
    prop.number_of_units = duplex ? 2 : 1
    if (duplex) prop.structure_form = 'Duplex'
  } else if (/\bUNDEVELOPED$/.test(use) && area === '0') prop.build_status = 'VacantLand'
  const plat = /^LOT (.+?) BLK ([A-Z0-9-]+) (.+)$/.exec(legal)
  if (plat) {
    const subdivision = plat[3].replace(/ \d{3}\.\d{4}\.\d{5}$/, '')
    const parts = clean(a['Subdivision / Block / Lot'])
    if (parts && parts !== '—' && parts !== [subdivision, plat[2], plat[1]].join(' '))
      throw Error('Conflicting subdivision, lot or block')
    if (!/\b(?:UNIT|BLK|LOT|ACRES?|TRACT)\b/.test(subdivision)) prop.subdivision = subdivision
  }
  const link = (type, from, to) => writeRelationship({ type, from, to, name: 'rel_' + from + '_' + to })
  async function emit(type, value, name = type) {
    await writeJson(name, value)
    await link(type + '_has_source_http_request', name, 'source_http_request')
    return name
  }
  await writeJson('source_http_request', request)
  await link('source_http_request_has_source_document', 'source_http_request', input.capture_documents.appraisal)
  await emit('property', prop)
  await emit('normalized_address', site)
  await link('property_has_address', 'property', 'normalized_address')
  // The required location link can carry nulls for unplatted survey tracts.
  await emit('location', { lot: plat?.[1] || null, block: plat?.[2] || null, township: null, range: null, section: null })
  await link('property_has_location', 'property', 'location')
  await emit('file', { name: 'Johnson CAD property detail ' + id, original_url: input.captures.sourceUrl })
  await link('property_has_file', 'property', 'file')

  await emit('parcel', { parcel_identifier: id })
  await link('property_has_parcel', 'property', 'parcel')
  const [columns, ...land] = section('Property Land')
  if (columns && columns.join('|') !== 'Type|Description|Acreage|Front|Depth|Market Value')
    throw Error('Unexpected land columns')
  if (land.length) {
    const [, , , front, depth] = land.length === 1 ? land[0] : []
    const acreage = land.every(r => /^\d+(\.\d+)?$/.test(r[2]) && +r[2] > 0)
      ? land.reduce((n, r) => n + Number(r[2]), 0).toFixed(6) : ''
    const dimension = v => Number.isInteger(+v) && +v > 0 ? +v : null
    const acres = /^\d+(\.\d+)?$/.test(acreage) && +acreage > 0 ? +acreage : null
    if (acres || dimension(front) || dimension(depth)) {
      await emit('lot', { lot_size_acre: acres, lot_area_sqft: acres ? Math.round(acres * 43560) : null,
        lot_type: !acres ? null : acres > 0.25 ? 'GreaterThanOneQuarterAcre' : 'LessThanOrEqualToOneQuarterAcre',
        lot_length_feet: dimension(front), lot_width_feet: dimension(depth), landscaping_features: null,
        view: null, fencing_type: null, fence_height: null, fence_length: null, driveway_material: null,
        driveway_condition: null, lot_condition_issues: null })
      await link('property_has_lot', 'property', 'lot')
    }
  }
  // Only a single unambiguous current owner can receive a mailing address.
  const owners = $('.cadps-detail h2')
  const owner = owners.length === 1 ? clean(owners.text()) : ''
  const title = s => s.toLowerCase().replace(/(^|['-])[a-z]/g, m => m.toUpperCase())
  const person = /^([A-Z][A-Z'-]+) ([A-Z][A-Z'-]+)$/.exec(owner)
  const names = owner.split(/;\s*/)
  if (names.length > 1) {
    for (const [i, name] of [...new Set(names)].entries()) {
      if (!/^[A-Z0-9 .,'-]+ (?:LLC|INC|CORP|LTD|LP|LLP)\.?$/.test(name) ||
          /\b(?:AND|ET AL|TRUST|C\/O|DBA)\b/.test(name)) continue
      const company = await emit('company', { name, sunbiz_document_number: null }, 'company_' + i)
      await link('company_has_property', company, 'property')
    }
  }
  let party
  if (/^[A-Z0-9 .,'-]+ (?:LLC|INC|CORP|LTD|LP|LLP)\.?$/.test(owner) && !/\b(?:AND|ET AL|TRUST)\b/.test(owner))
    party = await emit('company', { name: owner, sunbiz_document_number: null })
  else if (person && !/\b(?:UNKNOWN|REDACTED|CONFIDENTIAL|ESTATE|TRUST|ETAL|JR|SR|HOLDINGS|CHURCH|FAMILY|PROPERTIES|BANK|COMPANY|INVESTMENTS|PARTNERS)\b/.test(owner))
    party = await emit('person', { first_name: title(person[2]), last_name: title(person[1]), middle_name: null,
      prefix_name: null, suffix_name: null, veteran_status: null, us_citizenship_status: null, birth_date: null })
  if (party) {
    await link(party + '_has_property', party, 'property')
    const mail = /^(.+?) *, *([A-Z '-]+) TX (\d{5})(?:-?(\d{4}))?$/.exec(clean(a['Mailing Address']))
    if (mail && !/^(00000|99999)$/.test(mail[3])) {
      let parsed
      try { parsed = address(mail[1], mail[2]) } catch { /* Unsupported mailing format. */ }
      if (parsed) {
        delete parsed.county_name
        parsed.postal_code = mail[3]
        parsed.plus_four_postal_code = mail[4] && mail[4] !== '0000' ? mail[4] : null
        await emit('normalized_address', parsed, 'normalized_address_mail')
        await link(party + '_has_mailing_address', party, 'normalized_address_mail')
      }
    }
  }

  const money = s => {
    if (!/^\$(?:\d{1,3}(?:,\d{3})*|\d+)\.\d\d$/.test(s)) throw Error('Invalid CAD amount')
    return Number(s.slice(1).replaceAll(',', ''))
  }
  const [header, ...roll] = section('Property Roll Value History')
  if (header || !/Certified \d{4} values are not available/.test(text($('.cadps-detail')))) {
    if (header?.join('|') !== 'Year|Improvements|Land Market|Ag Valuation|Appraised|HS Cap Loss|Assessed' ||
        !roll.length || new Set(roll.map(r => r[0])).size !== roll.length)
      throw invalidSourceRecord;
    const current = fields(section('Property Values'))
    const [titles, ...entities] = section('Property Taxing Jurisdiction')
    if (titles?.join('|') !== 'Jurisdiction|Taxable Value|Estimated Tax' ||
        entities.pop()?.[0] !== 'Total Estimated Tax' || !entities.length ||
        new Set(entities.map(r => r[0])).size !== entities.length)
      throw invalidSourceRecord;
    const districts = entities.map(([name, amount]) => {
      const category = name === 'JOHNSON COUNTY' ? 'County' : / ISD$/.test(name) ? 'Independent School District' :
        /^CITY OF /.test(name) ? 'Municipal' : / COLLEGE /.test(name) ? 'Community College District' :
        / ESD#/.test(name) ? 'Special District' : null
      return { name, category, value: amount === 'N/A' ? null : money(amount) }
    })
    if (!districts.some(d => d.category === 'County')) throw invalidSourceRecord;
    const latest = Math.max(...roll.map(r => Number(r[0])))
    const menu = $('.cadps-year-menu a').toArray().map(text).filter(s => /^\d{4}$/.test(s))
    for (const [year, ...amounts] of roll) {
      if (!/^\d{4}$/.test(year) || +year < 1900 || +year > new Date().getUTCFullYear() + 1 || amounts.length !== 6)
        throw invalidSourceRecord;
      const [building, land, ag, appraised, cap, assessed] = amounts.map(money)
      const tax = { tax_year: +year, property_building_amount: building, property_land_amount: land,
        agricultural_valuation_amount: ag, homestead_cap_loss_amount: cap, property_assessed_value_amount: assessed,
        monthly_tax_amount: null, period_start_date: null, period_end_date: null }
      // The undated live panel can differ from the dated roll. Never merge
      // conflicting figures or treat the incomplete estimates as a tax bill.
      const aligned = current['Building Value'] !== 'N/A' && +year === latest && +year === Math.max(...menu.map(Number)) &&
        building === money(current['Building Value']) + money(current['Extra Feature Value']) &&
        land === money(current['Land Value']) && appraised === money(current['Appraised Value']) &&
        assessed === money(current['Assessed (Taxable) Value']) && cap === money(current['Homestead Cap Loss'])
      if (aligned) {
        tax.property_market_value_amount = money(current['Market Value'])
        tax.property_taxable_value_amount = assessed
        for (const [key, type] of Object.entries({ county: 'County', school: 'Independent School District',
          city: 'Municipal', special_district: 'Special District', college: 'Community College District' })) {
          const matching = districts.filter(d => d.category === type)
          if (matching.length === 1 && matching[0].value != null) tax[key + '_taxable_value_amount'] = matching[0].value
        }
      }
      const key = await emit('tax', tax, 'tax_' + year)
      await link('property_has_tax', 'property', key)

      if (aligned) {
        for (const [i, d] of districts.entries()) {
          const jurisdiction = await emit('tax_jurisdiction', { jurisdiction_name: d.name,
            jurisdiction_type: d.category }, 'tax_jurisdiction_' + i)
          await link('tax_has_tax_jurisdiction', key, jurisdiction)
          if (d.value == null) continue
          const amount = await emit('tax_exemption', { tax_year: +year,
            taxable_value_amount: d.value }, 'tax_exemption_' + i)
          await link('tax_jurisdiction_has_tax_exemption', jurisdiction, amount)
        }
      }
    }
  }

  const [labels, ...deeds] = section('Property Deed History')
  if (labels && labels.join('|') !== 'Date|Type|Volume|Page|Number') throw invalidSourceRecord;
  const types = { 'WARRANTY': 'Warranty Deed', 'WARRANTY D': 'Warranty Deed', 'WARRANTY DEED': 'Warranty Deed',
    'SPECIAL WA': 'Special Warranty Deed', 'SPECIAL WARRANTY DEED': 'Special Warranty Deed',
    'QUITCLAIM DEED': 'Quitclaim Deed', 'GIFT DEED': 'Gift Deed', 'TAX DEED': 'Tax Deed' }
  const sales = new Map()
  const refs = new Set()
  for (const row of deeds) {
    if (row.length !== 5) throw invalidSourceRecord;
    const [date, type, volume, page, instrument] = row
    if (/^(?:PLAT|SLIDE)\b/i.test(instrument) || !Object.hasOwn(types, type) || date === '1900-01-01') continue
    if (!/^\d{4}-\d\d-\d\d$/.test(date) || date <= '1900-01-01' ||
        Date.parse(date) > Date.now() || new Date(date).toISOString().slice(0,10) !== date)
      throw invalidSourceRecord;
    const ref = s => /^[A-Z0-9/-]+$/.test(s) && /[1-9]/.test(s) ? s : undefined
    const deed = { deed_type: types[type], instrument_number: ref(instrument), volume: ref(volume), page: ref(page) }
    if (deed.instrument_number && refs.has(deed.instrument_number)) throw invalidSourceRecord;
    if (deed.instrument_number) refs.add(deed.instrument_number)
    if (!sales.has(date)) sales.set(date, [])
    sales.get(date).push(deed)
  }

  let i = 0
  for (const date of [...sales.keys()].sort().reverse()) {
    const sale = await emit('sales_history', { ownership_transfer_date: date }, 'sales_history_' + ++i)
    await link('property_has_sales_history', 'property', sale)
    for (const [j, deed] of sales.get(date).entries()) {
      const name = await emit('deed', deed, 'deed_' + i + '_' + j)
      await link('sales_history_has_deed', sale, name)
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
