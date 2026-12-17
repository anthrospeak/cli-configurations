import * as cheerio from 'cheerio'

const tidy = s => s.replace(/\s+/g, ' ').trim()
const numeric = s => {
  const value = (s || '').replace(/[$,]/g, '')
  return /^-?\d+(?:\.\d+)?$/.test(value) ? Number(value) : null
}
const blanks = names => Object.fromEntries(names.split(' ').map(k => [k, null]))

function addressOf(raw) {
  const line = tidy(raw).toUpperCase()
  const match = /^(\d+[A-Z]?) (?:([NS][EW]?|[EW]) )?(.+?) (DR|BLVD|LN|ST|RD|CT|WAY|CIR|TRL|PKWY|PL|AVE|TER|PASS|LOOP|PARK|CV|XING|RUN|SQ|BND|PT|PATH|GROVE|VW|GLN|TRCE|HWY|WALK|COVE|BAY|FALLS|RIDGE|CRK)(?: ([NS][EW]?|[EW]))?(?: (?:#|APT |UNIT |STE )([A-Z0-9-]+))?, ([A-Z '-]+), TX (\d{5})(?:-(\d{4}))?$/.exec(line)
  if (!match || /\b(?:APT|UNIT|STE)\b|#/.test(match[3])) throw Error('Unhandled Fort Bend situs or unit')
  const [, number, pre, street, suffix, post, unit, city, zip, plus] = match
  const abbr = ({ GROVE: 'GRV', COVE: 'CV', FALLS: 'FLS', RIDGE: 'RDG' })[suffix] || suffix
  return {
    country_code: 'US', state_code: 'TX', county_name: 'Fort Bend', city_name: city,
    street_number: number, street_name: street, street_pre_directional_text: pre || null,
    street_post_directional_text: post || null, street_suffix_type: abbr[0] + abbr.slice(1).toLowerCase(),
    postal_code: zip, plus_four_postal_code: plus || null, unit_identifier: unit || null, route_number: null,
  }
}

export async function handler({ input, readCapture, readCaptureBytes, ocr, writeJson, writeRelationship }) {
  const $ = cheerio.load(await readCapture('appraisal'))
  const field = key => tidy($('[id$="_View_td' + key + '"]').text())
  const cells = row => $(row).children('td').toArray().map(td => tidy($(td).text()))
  const rows = key => $('[id$="_View_' + key + '"] tr').toArray().map(cells).filter(r => r.length)
  const id = field('PropertyID')
  const url = 'https://esearch.fbcad.org/Property-Detail/PropertyQuickRefID/' + id
  const request = input.captures.captures.find(c => c.name === 'appraisal').request
  if (!/^R\d+$/.test(id) || request.url !== url) throw Error('CAD request and returned parcel disagree')
  const link = (type, from, to) => writeRelationship({ type, from, to, name: 'relationship_' + from + '_' + to })
  async function source(capture, name, req) {
    await writeJson(name, req)
    const doc = input.capture_documents?.[capture]
    if (doc) await link('source_http_request_has_source_document', name, doc)
  }
  await source('appraisal', 'source_http_request', request)
  async function entity(type, value, name = type, ref = 'source_http_request') {
    await writeJson(name, value)
    await link(type + '_has_source_http_request', name, ref)
    return name
  }
  const situs = addressOf(field('PropertyAddress'))
  await entity('normalized_address', situs)
  const legal = field('GILegalDescription')
  const lot = legal.match(/\bLOT\s+([\w-]+)/i)?.[1] || null
  const block = legal.match(/\bBLOCK\s+([\w-]+)/i)?.[1] || null
  const segments = []
  $('[id^=tblSegments] td.segmentTableColumn1').each((_, td) => {
    const row = $(td).parent()
    const [record, type, year, area] = cells(row)
    const info = {}
    row.next('.detailsRow').find('.segmentDetailFieldLabel').each((_, label) => {
      info[tidy($(label).text()).split(' (')[0]] = tidy($(label).next().text())
    })
    segments.push({ record, type, year: numeric(year), area: numeric(area), info,
      building: 1 + Number($(td).closest('[id^=tblSegments]').attr('id').slice(11)) })
  })
  const main = segments.find(s => s.type === 'Main Area')
  const state = tidy($('.improvementTable').first().text())
  const town = /Townhome/i.test(main?.info.Class || '')
  const single = /A1\s*-\s*Residential Single Family Houses/i.test(state)
  const prop = {
    parcel_identifier: id, property_legal_description_text: legal,
    property_type: town ? 'Townhouse' : single ? 'SingleFamily' : main ? 'Building' : 'LandParcel',
    property_structure_built_year: main?.year || null,
    subdivision: /,\s*BLOCK\b/i.test(legal) ? legal.split(/,\s*BLOCK\b/i)[0] : null,
  }
  if (main) prop.build_status = 'Improved'
  if (single || town || /Residential/.test(field('GIPropertyType'))) prop.property_usage_type = 'Residential'
  if (town) prop.structure_form = 'TownhouseRowhouse'
  await entity('property', prop)
  await link('property_has_address', 'property', 'normalized_address')
  // A subdivision section is not a Public Land Survey System section.
  await entity('location', { lot, block, range: null, section: null, township: null })
  await link('property_has_location', 'property', 'location')
  await entity('file', { original_url: url, name: 'Fort Bend CAD property detail ' + id })
  await link('property_has_file', 'property', 'file')
  // Roll values are assessments. There are no levy or payment amounts here.
  const year = Number(field('VITitle').slice(0, 4))
  const values = [
    [String(year), field('VITotalImprovementMV'), field('VITotalLandMV'), field('VITotalMV'),
      '', field('VIAgUse'), '', '', field('VITotalAppraisedValue'), field('VIHomesteadCapLoss'), '', field('VITotalAssessedValueRP')],
    ...rows('tblValueHistoryDataRP'),
  ]
  const districts = rows('divEntitiesAndExemptionsData').map(([label, code, exemption, taxable]) => {
    const [key, ...parts] = label.split(/-\s+/)
    const name = parts.join('- ')
    const category = key === 'G01' ? 'County' : /\bC?ISD\b/.test(name) ? 'Independent School District'
      : /\bMUD\b/.test(name) ? 'Utility District' : /^City of /.test(name) ? 'Municipal'
      : /College/.test(name) ? 'Community College District' : 'Special District'
    return { key, name, category, code, exemption: numeric(exemption), taxable: numeric(taxable) }
  }).filter(d => d.name && d.key !== 'CAD')
  for (const row of values) {
    if (!/^\d{4}$/.test(row[0]) || row.length !== 12 || numeric(row[3]) == null) throw Error('Incomplete valuation row')
    const item = { tax_year: Number(row[0]), property_building_amount: numeric(row[1]),
      monthly_tax_amount: null, period_start_date: null, period_end_date: null }
    for (const [k, index] of Object.entries({
      property_land_amount: 2, property_market_value_amount: 3, agricultural_valuation_amount: 5,
      homestead_cap_loss_amount: 9, property_assessed_value_amount: 11,
    })) {
      const n = numeric(row[index])
      if (n != null) item[k] = Math.abs(n)
    }
    if (item.tax_year === year) {
      for (const [name, category] of Object.entries({
        county: 'County', school: 'Independent School District', city: 'Municipal', college: 'Community College District',
      })) {
        const subset = districts.filter(d => d.category === category)
        if (subset.length === 1 && subset[0].taxable != null) item[name + '_taxable_value_amount'] = subset[0].taxable
      }
    }
    const key = await entity('tax', item, 'tax_' + row[0])
    await link('property_has_tax', 'property', key)
    await link('tax_has_file', key, 'file')
  }
  for (const [i, d] of districts.entries()) {
    const exemption = { tax_year: year }
    if (d.taxable != null) exemption.taxable_value_amount = d.taxable
    if (d.exemption != null) exemption.exemption_value = d.exemption
    if (d.code === 'HS') exemption.exemption_type = 'Homestead'
    const authority = await entity('tax_authority', {
      authority_account_identifier: d.key, authority_name: d.name, authority_category: d.category,
    }, 'tax_authority_' + (i + 1))
    // Tax has one authority and one exemption edge. Use county general for
    // those edges. County has the full jurisdiction-to-value relationships.
    if (d.category === 'County') {
      await link('property_has_tax_authority', 'property', authority)
      await link('tax_has_authority', 'tax_' + year, authority)
    }
    if (d.exemption != null) {
      const relief = await entity('tax_exemption', exemption, 'tax_exemption_' + (i + 1))
      if (d.category === 'County') await link('tax_has_exemptions', 'tax_' + year, relief)
    }
  }
}
