import * as cheerio from 'cheerio'

const tidy = s => s.replace(/\s+/g, ' ').trim()
const numeric = s => {
  const value = (s || '').replace(/[$,]/g, '')
  return /^-?\d+(?:\.\d+)?$/.test(value) ? Number(value) : null
}

function addressOf(raw) {
  const line = tidy(raw).toUpperCase()
  const match = /^(\d+[A-Z]?) (?:([NS][EW]?|[EW]) )?([A-Z0-9][A-Z0-9 .'-]*?) (DR|BLVD|LN|ST|RD|CT|WAY|CIR|TRL|PKWY|PL|AVE|TER|PASS|LOOP|PARK|CV|XING|RUN|SQ|BND|PT|PATH|GROVE|VW|GLN|TRCE|HWY|WALK|COVE|BAY|FALLS|RIDGE|CRK)(?: ([NS][EW]?|[EW]))?(?: (?:# ?|APT |UNIT |STE |SUITE )([A-Z0-9-]+))?, ([A-Z '-]+), TX (\d{5})(?:-(\d{4}))?$/.exec(line)
  if (!match || /\b(?:APT|UNIT|STE|SUITE)\b|#/.test(match[3])) throw invalidSourceRecord;
  const [, number, pre, street, suffix, post, unit, city, zip, plus] = match
  const placeholder = /\b(?:UNKNOWN|UNASSIGNED|UNAVAILABLE|UNNAMED|UNDISCLOSED|UNDETERMINED|INVALID|NONE|NULL|TBD|PENDING|VACANT|CONFIDENTIAL|REDACTED|PRIVATE ADDRESS|NO (?:SITUS|ADDRESS)|NOT (?:AVAILABLE|ASSIGNED|APPLICABLE))\b|^X+$/
  if (!parseInt(number, 10) || !/[A-Z]/.test(street) || !/^[A-Z]/.test(city) ||
      [street, city, unit || ''].some(value => placeholder.test(value)) || /^(00000|99999)$/.test(zip))
    throw invalidSourceRecord;
  const abbr = ({ GROVE: 'GRV', COVE: 'CV', FALLS: 'FLS', RIDGE: 'RDG' })[suffix] || suffix
  return {
    country_code: 'US', state_code: 'TX', county_name: 'Fort Bend', city_name: city,
    street_number: number, street_name: street, street_pre_directional_text: pre || null,
    street_post_directional_text: post || null, street_suffix_type: abbr[0] + abbr.slice(1).toLowerCase(),
    postal_code: zip, plus_four_postal_code: plus || null, unit_identifier: unit || null, route_number: null,
  }
}

async function mapPreparedRecord({ input, readCapture, writeJson, writeRelationship }) {
  const html = await readCapture('appraisal')
  const $ = cheerio.load(html)
  const field = key => {
    const cell = $('[id$="_View_td' + key + '"]')
    if (cell.length > 1) throw Error('Ambiguous CAD field ' + key)
    return tidy(cell.text())
  }
  const cells = row => $(row).children('td').toArray().map(td => tidy($(td).text()))
  const rows = key => $('[id$="_View_' + key + '"] tr').toArray().map(cells).filter(r => r.length)
  const id = field('PropertyID')
  // The payment controls repeat the same parcel and situs in inline
  // JavaScript. Check for conflicts without executing the page.
  for (const [, value] of html.matchAll(/(?:PropertyQuickRefID:|"data-quickRefID",)\s*"([^"]*)"/g)) {
    if (value !== id) throw invalidSourceRecord;
  }
  for (const [, value] of html.matchAll(/(?:SitusAddress:|"data-situsAddress",)\s*"([^"]*)"/g)) {
    if (tidy(value).toUpperCase() !== field('PropertyAddress').toUpperCase())
      throw Error('Conflicting situs on appraisal page')
  }
  const url = 'https://esearch.fbcad.org/Property-Detail/PropertyQuickRefID/' + id
  const captures = input.captures.captures
  if (captures.length !== 1 || captures[0].name !== 'appraisal') throw invalidSourceRecord;
  const request = captures[0].request
  if (!/^R\d+$/.test(id) || request.method !== 'GET' || request.url !== url) throw invalidSourceRecord;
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
  if (!legal) throw Error('Missing CAD legal description')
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
  const mains = segments.filter(s => s.type === 'Main Area')
  if (mains.length > 1 || $('.improvementTable').length > 1)
    throw Error('Multiple CAD buildings need individual assessment')
  const main = mains[0]
  const state = tidy($('.improvementTable').first().text())
  const town = /Townhome/i.test(main?.info.Class || '')
  const single = /A1\s*-\s*Residential Single Family Houses/i.test(state)
  if (!main && !single && !town && !/vacant|land only/i.test(field('GIPropertyType')))
    throw Error('Insufficient evidence for CAD property type')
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
  if (!year || ['GITitle', 'EETitle'].some(key => field(key).slice(0, 4) !== String(year)) ||
      numeric(field('PropertyValueHeader')) !== numeric(field('VITotalAssessedValueRP')))
    throw invalidSourceRecord;
  // CAD opens the next roll year before it has values: the header and every value cell read "N/A".
  // Such a year is not an assessment. Publish the earlier years from the history table only.
  const unpublished = ['PropertyValueHeader', 'VITotalImprovementMV', 'VITotalLandMV', 'VITotalMV', 'VIAgUse',
    'VITotalAppraisedValue', 'VIHomesteadCapLoss', 'VITotalAssessedValueRP'].every(key => field(key) === 'N/A')
  const values = [
    ...unpublished ? [] : [[String(year), field('VITotalImprovementMV'), field('VITotalLandMV'), field('VITotalMV'),
      '', field('VIAgUse'), '', '', field('VITotalAppraisedValue'), field('VIHomesteadCapLoss'), '', field('VITotalAssessedValueRP')]],
    ...rows('tblValueHistoryDataRP'),
  ]
  const districts = rows('divEntitiesAndExemptionsData').map(([label, code, exemption, taxable]) => {
    const [key, ...parts] = label.split(/-\s+/)
    const name = parts.join('- ')
    const category = key === 'G01' ? 'County' : /\bC?ISD\b/.test(name) ? 'Independent School District'
      : /\bMUD\b/.test(name) ? 'Utility District' : /^City of /.test(name) ? 'Municipal'
      : /College/.test(name) ? 'Community College District' : /Hospital/.test(name) ? 'Hospital District' : 'Special District'
    return { key, name, category, code, exemption: numeric(exemption), taxable: numeric(taxable) }
  }).filter(d => d.name && d.key !== 'CAD')
  if (new Set(districts.map(d => d.key)).size !== districts.length ||
      new Set(values.map(row => row[0])).size !== values.length)
    throw invalidSourceRecord;
  if (!values.length) throw invalidSourceRecord;
  if (unpublished && (values.some(row => Number(row[0]) >= year) ||
      districts.some(d => d.exemption != null || d.taxable != null)))
    throw invalidSourceRecord;
  for (const row of values) {
    if (!/^\d{4}$/.test(row[0]) || row.length !== 12 || [1, 2, 3, 11].some(i => numeric(row[i]) == null || numeric(row[i]) < 0)) throw invalidSourceRecord;
    if (numeric(row[1]) + numeric(row[2]) !== numeric(row[3]))
      throw invalidSourceRecord;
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
        hospital: 'Hospital District', special_district: 'Special District',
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
      if (!unpublished) await link('tax_has_authority', 'tax_' + year, authority)
    }
    if (d.exemption != null) {
      const relief = await entity('tax_exemption', exemption, 'tax_exemption_' + (i + 1))
      if (d.category === 'County') await link('tax_has_exemptions', 'tax_' + year, relief)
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
