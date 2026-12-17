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
  // The instrument column also contains plat slides. Do not create sales from
  // those or from rows lacking a transfer date and any reported sale price.
  const transfers = []
  for (const [date, seller, buyer, instrument, volumePage] of rows('tblSalesHistoryData')) {
    if (!date || date === '-' || /^slide\b/i.test(instrument)) continue
    const parts = /^(\d{1,2})\/(\d{1,2})\/(\d{4})$/.exec(date)
    if (!parts) throw Error('Unexpected CAD deed date')
    const iso = parts[3] + '-' + parts[1].padStart(2, '0') + '-' + parts[2].padStart(2, '0')
    if (new Date(iso).toISOString().slice(0, 10) !== iso) throw Error('Invalid CAD deed date')
    transfers.push({ iso, seller, buyer, instrument, volumePage })
  }
  transfers.sort((a, b) => b.iso.localeCompare(a.iso))
  if (!transfers.length) throw Error('No dated Fort Bend ownership transfers')
  for (const [i, { iso }] of transfers.entries()) {
    const sale = await entity('sales_history', { ownership_transfer_date: iso }, 'sales_history_' + (i + 1))
    // These two Sales History relationships are singular. All prior dates
    // have their own source_http_request relationship in the same parcel.
    if (!i) {
      await link('property_has_sales_history', 'property', sale)
      await link('sales_history_has_file', sale, 'file')
    }
  }
}
