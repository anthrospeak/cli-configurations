import * as cheerio from 'cheerio'

const tidy = s => s.replace(/\s+/g, ' ').trim()
const numeric = s => {
  const value = (s || '').replace(/[$,]/g, '')
  return /^-?\d+(?:\.\d+)?$/.test(value) ? Number(value) : null
}
const blanks = names => Object.fromEntries(names.split(' ').map(k => [k, null]))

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
  // The instrument column also contains plat slides. Do not create sales from
  // those or from rows lacking a transfer date and any reported sale price.
  const transfers = []
  const instruments = new Set()
  for (const [date, seller, buyer, instrument, volumePage] of rows('tblSalesHistoryData')) {
    if (!date || date === '-' || /^slide\b/i.test(instrument)) continue
    const parts = /^(\d{1,2})\/(\d{1,2})\/(\d{4})$/.exec(date)
    if (!parts) throw Error('Unexpected CAD deed date')
    const iso = parts[3] + '-' + parts[1].padStart(2, '0') + '-' + parts[2].padStart(2, '0')
    if (new Date(iso).toISOString().slice(0, 10) !== iso) throw invalidSourceRecord;
    if (instrument && instrument !== '-') {
      if (instruments.has(instrument)) throw invalidSourceRecord;
      instruments.add(instrument)
    }
    transfers.push({ iso, seller, buyer, instrument, volumePage })
  }
  transfers.sort((a, b) => b.iso.localeCompare(a.iso))
  const parties = new Map()
  const title = word => word.toLowerCase().replace(/(^|[ '-])[a-z]/g, s => s.toUpperCase())
  async function identify(raw) {
    const name = tidy(raw.replace(/\s+ET\s*AL\.?$/i, ''))
    if (parties.has(name)) return parties.get(name)
    const ids = []
    if (/\b(?:LLC|LTD|INC|CORP|LP|LLP|COMPANY|BANK|ASSOCIATION)\b/i.test(name)) {
      ids.push(await entity('company', { name, sunbiz_document_number: null }, 'company_' + (parties.size + 1)))
    } else if (/^[a-z'-]+,? [a-z'-]+(?: [a-z'-]+)?(?: & [a-z'-]+(?: [a-z'-]+)?)?$/i.test(name) && !/\b(TRUST|ESTATE|AND|HEIRS|TRUSTEE)\b/i.test(name)) {
      const [last, ...other] = name.replace(',', '').split(' ')
      for (const part of other.join(' ').split(' & ')) {
        const [first, middle] = part.split(' ')
        ids.push(await entity('person', {
          first_name: title(first), last_name: title(last), middle_name: middle ? title(middle) : null,
          birth_date: null, prefix_name: null, suffix_name: null, veteran_status: null, us_citizenship_status: null,
        }, 'person_' + (parties.size + 1) + '_' + (ids.length + 1)))
      }
    }
    parties.set(name, ids)
    return ids
  }
  const owners = await identify(field('OIOwnerName'))
  const mailing = field('OIMailingAddress')
  const street = field('PropertyAddress').split(',')[0]
  if (owners.length && mailing.startsWith(street + ' ') && mailing.replace(/-\d{4}$/, '') === field('PropertyAddress').replace(', ', ' ')) {
    const mail = addressOf(street + ', ' + mailing.slice(street.length + 1))
    await entity('normalized_address', mail, 'normalized_address_mailing')
    for (const owner of owners) await link(owner.split('_')[0] + '_has_mailing_address', owner, 'normalized_address_mailing')
  }
  for (const [i, row] of transfers.entries()) {
    const sale = await entity('sales_history', { ownership_transfer_date: row.iso }, 'sales_history_' + (i + 1))
    await link('property_has_sales_history', 'property', sale)
    const deed = {}
    if (row.instrument && row.instrument !== '-') deed.instrument_number = row.instrument
    if (/^\d+\/\d+$/.test(row.volumePage)) [deed.volume, deed.page] = row.volumePage.split('/')
    if (Object.keys(deed).length) {
      const key = await entity('deed', deed, 'deed_' + (i + 1))
      await link('sales_history_has_deed', sale, key)
      await link('deed_has_file', key, 'file')
    }
    // Lexicon relationships do not encode grantor vs grantee.
    for (const party of new Set([...await identify(row.buyer), ...await identify(row.seller)]))
      await link('sales_history_has_' + party.split('_')[0], sale, party)
  }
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
  }
  // Districts are listed for the page's roll year. Without that year's assessment they have nothing to attach to.
  for (const [i, d] of (unpublished ? [] : districts).entries()) {
    const exemption = { tax_year: year }
    if (d.taxable != null) exemption.taxable_value_amount = d.taxable
    if (d.exemption != null) exemption.exemption_value = d.exemption
    if (d.code === 'HS') exemption.exemption_type = 'Homestead'
    const jurisdiction = await entity('tax_jurisdiction', {
      jurisdiction_name: d.name, jurisdiction_type: d.category,
    }, 'tax_jurisdiction_' + (i + 1))
    await link('tax_has_tax_jurisdiction', 'tax_' + year, jurisdiction)
    if (d.exemption != null || d.taxable != null) {
      const relief = await entity('tax_exemption', exemption, 'tax_exemption_' + (i + 1))
      await link('tax_jurisdiction_has_tax_exemption', jurisdiction, relief)
    }
  }
  if (!main?.area || !main.year || !single) throw invalidSourceRecord;
  await entity('parcel', { parcel_identifier: id })

  // CAD records construction segments. "No Value Opening" represents a
  // void, not a floor. Never include garage/porch area in the main area.
  const layouts = []
  async function layout(type, building, area, year, living, exterior) {
    const n = layouts.length + 1
    const data = {
      ...blanks('space_type space_type_index flooring_material_type size_square_feet has_windows window_design_type window_material_type window_treatment_type is_finished furnished paint_condition flooring_wear clutter_level visible_damage countertop_material cabinet_style fixture_finish_quality design_style natural_light_quality decor_elements pool_type pool_equipment spa_type safety_features view_type lighting_features condition_issues is_exterior pool_condition pool_surface_type pool_water_quality'), space_type: type, space_type_index: String(n), building_number: building,
      built_year: year, size_square_feet: area, is_exterior: exterior, is_finished: living,
    }
    layouts.push(await entity('layout', data, 'layout_' + n))
  }
  const types = {
    'Main Area': 'First Floor', 'Main Area 2nd Story': 'Second Floor', 'Additional MA': 'Living Area',
    'Main Area 3rd Story': 'Third Floor', 'Open Porch': 'Open Porch',
    'Patio concrete slab': 'Patio', 'Carport': 'Carport', 'Attached Carport RMS': 'Attached Carport',
    'Wood Deck': 'Deck', 'Screen Porch': 'Screened Porch',
  }
  const header = cells($('.improvementTable').first().find('tr').last()[0])
  const total = numeric(header[4]?.split(' ')[0])
  const mainParts = segments.filter(s => /^(?:Main Area|Additional MA)/.test(s.type))
  if (!total || mainParts.some(s => !s.area) || mainParts.reduce((sum, s) => sum + s.area, 0) !== total)
    throw invalidSourceRecord;
  await layout('Building', main.building, total, main.year, true, false)
  for (const s of segments) {
    const type = types[s.type]
    if (s.type === 'No Value Opening') continue
    // Layout requires a boolean finish status. A garage, storage room or
    // enclosed porch can be finished or unfinished. CAD gives no such flag.
    if (['Attached Garage', 'Detached Garage', 'Residential Storage', 'Enclosed Porch'].includes(s.type)) continue
    if (!type || !s.year || !s.area) {
      // Living area must be complete. Other segments (pools, spas, storage, generators, wells...) are
      // omitted when CAD doesn't say enough: a spa's "area" is a count, a pool may be indoors, and
      // some have no year or size. The living area was reconciled with CAD's own total above.
      if (mainParts.includes(s)) throw invalidSourceRecord;
      continue
    }
    const exterior = /Porch|Patio|Carport|Deck/.test(type)
    await layout(type, s.building, s.area, s.year, !exterior, exterior)
    const baths = (s.info.Baths || '').split(',').map(x => numeric(x.trim()))
    const rooms = ['Bedroom', 'Full Bathroom', 'Half Bathroom / Powder Room', 'Three-Quarter Bathroom']
    for (const [index, count] of [numeric(s.info.Bedrooms), ...baths].entries()) {
      if (!Number.isInteger(count) || count < 1 || count > 100) continue
      for (let n = 0; n < count; n++) await layout(rooms[index], s.building, null, null, true, false)
    }
  }
  const structure = { ...blanks('architectural_style_type attachment_type exterior_wall_material_primary exterior_wall_material_secondary exterior_wall_condition exterior_wall_insulation_type flooring_material_primary flooring_material_secondary subfloor_material flooring_condition interior_wall_structure_material interior_wall_surface_material_primary interior_wall_surface_material_secondary interior_wall_finish_primary interior_wall_finish_secondary interior_wall_condition roof_covering_material roof_underlayment_type roof_structure_material roof_design_type roof_condition roof_age_years gutters_material gutters_condition roof_material_type foundation_type foundation_material foundation_waterproofing foundation_condition ceiling_structure_material ceiling_surface_material ceiling_insulation_type ceiling_height_average ceiling_condition exterior_door_material interior_door_material window_frame_material window_glazing_type window_operation_type window_screen_material primary_framing_material secondary_framing_material structural_damage_indicators'), finished_base_area: main.area }
  const stories = main.info.Class?.match(/(\d+(?:\.\d+)?) Story/i)?.[1]
  if (stories) structure.number_of_stories = Number(stories)
  if (main.info.Foundation === 'CS (Concrete Slab)') structure.foundation_type = 'Slab on Grade'
  if (main.info['Ext. Finish'] === 'BV') structure.exterior_wall_material_primary = 'Brick'
  const upper = segments.filter(s => s.building === main.building && /^Main Area [23]/.test(s.type))
  if (upper.length && upper.every(s => s.area)) structure.finished_upper_story_area = upper.reduce((n, s) => n + s.area, 0)
  await entity('structure', structure)
  const central = main.info['Heat and AC'] === 'CHA'
  if (central) await entity('utility', {
    ...blanks('cooling_system_type heating_system_type public_utility_type sewer_type water_source_type plumbing_system_type plumbing_system_type_other_description electrical_panel_capacity electrical_wiring_type hvac_condensing_unit_present electrical_wiring_type_other_description solar_panel_type solar_panel_type_other_description smart_home_features smart_home_features_other_description hvac_unit_condition hvac_unit_issues'), heating_system_type: 'Central', cooling_system_type: 'CentralAir',
  })
  await link('property_has_parcel', 'property', 'parcel')
  await link('property_has_structure', 'property', 'structure')
  if (central) await link('property_has_utility', 'property', 'utility')
  for (const name of layouts) {
    await link('property_has_layout', 'property', name)
    if (name !== layouts[0]) await link('layout_has_layout', layouts[0], name)
  }
  await link('layout_has_structure', layouts[0], 'structure')
  if (central) await link('layout_has_utility', layouts[0], 'utility')
  const land = rows('tblLandSegmentsData').find(r => r[0] === 'TOTALS')?.[6]
  const size = land?.match(/^([\d,]+) Sq\. ft \/ ([\d.]+) acres$/i)
  if (size) {
    const acres = numeric(size[2])
    await entity('lot', {
      ...blanks('lot_type lot_length_feet lot_width_feet lot_area_sqft landscaping_features view fencing_type fence_height fence_length driveway_material driveway_condition lot_condition_issues'), lot_area_sqft: numeric(size[1]), lot_size_acre: acres,
      lot_type: acres <= 0.25 ? 'LessThanOrEqualToOneQuarterAcre' : 'GreaterThanOneQuarterAcre',
    })
    await link('property_has_lot', 'property', 'lot')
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
