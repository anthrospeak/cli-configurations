import { load } from 'cheerio'

function parcelIdentity(html, $, request) {
  const matches = [...html.matchAll(/\bvar\s+g_strap\s*=\s*["'](\d{6}[A-Z0-9]{12})["']/g)]
  const strap = matches[0]?.[1]
  const query = request?.multiValueQueryString?.s
  if (matches.length !== 1 || request?.url !== 'https://www.pcpao.gov/property-details' ||
      request.method !== 'GET' || query?.length !== 1 || strap !== query[0]) {
    return null
  }
  const local = strap.replace(/^(..)(..)(..)(.....)(...)(....)$/, '$3-$2-$1-$4-$5-$6')
  if ($('[id="pacel_no"]').length !== 1 || $('#pacel_no').text().trim() !== local) {
    return null
  }
  return strap
}

const suffixes = ['Ave','Blvd','Cir','Ct','Dr','Hwy','Ln','Pkwy','Pl','Rd','St','Ter','Trl','Way']
function situs($) {
  const lines = ($('#site_address').html() || '').split(/<br\s*\/?>/i).map(s => s.trim().replace(/\s+/g,' ').toUpperCase())
  const city = lines[1]?.match(/^([A-Z][A-Z .'-]*),\s*FL\s+(\d{5})(?:-(\d{4}))?(?: \(UNINCORPORATED\))?$/)
  const fields = lines[0].split(/\s*#\s*/)
  const [street, unit] = fields
  if ($('[id="site_address"]').length !== 1 || lines.length !== 2 || !city || city[2] === '00000' ||
      !/^[A-Z0-9 .'-]+$/.test(street) || fields.length > 2 ||
      (fields.length === 2 && !/^[A-Z0-9][A-Z0-9 .-]*$/.test(unit))) return null
  const parts = street.split(' ')
  const number = /^[1-9]\d*[A-Z]?$/.test(parts[0]) ? parts.shift() : null
  const direction = /^(?:N|S|E|W|NE|NW|SE|SW)$/
  const post = parts.length > 1 && direction.test(parts[parts.length - 1]) ? parts.pop() : null
  const pre = parts.length > 1 && direction.test(parts[0]) ? parts.shift() : null
  const suffix = parts.length > 1 && suffixes.find(s => s.toUpperCase() === parts[parts.length - 1])
  if (suffix) parts.pop()
  if (!number || !parts.length || !/[A-Z]/.test(parts.join(' ')) ||
      /^(?:UNKNOWN|UNASSIGNED|NONE|VACANT|NO ADDRESS|NO SITE ADDRESS|N A|TBD)$/.test(parts.join(' ')) ||
      (parts.length === 1 && suffixes.some(s => s.toUpperCase() === parts[0]))) return null
  return {
    city_name: city[1], county_name: 'Pinellas', country_code: 'US', state_code: 'FL',
    postal_code: city[2], plus_four_postal_code: city[3] || null,
    street_number: number, street_name: parts.join(' '), street_suffix_type: suffix || null,
    street_pre_directional_text: pre, street_post_directional_text: post,
    unit_identifier: unit || null, route_number: null
  }
}

function tableRows($, id, headers) {
  const table = $('[id="' + id + '"]')
  if (!table.length) return []
  const actual = table.find('thead th').toArray().map(cell => $(cell).text().trim().replace(/\s+/g,' '))
  if (table.length !== 1 || actual.join('|') !== headers) return null
  const rows = table.find('tbody tr').toArray().map(row =>
    $(row).children('td').toArray().map(cell => $(cell).text().trim())
  )
  return rows.every(row => row.length === actual.length) ? rows : null
}
function amountOf(text) {
  return /^\$?(?:\d+|\d{1,3}(?:,\d{3})+)(?:\.\d{1,2})?$/.test(text) ? Number(text.replace(/[$,]/g,'')) : null
}

export async function handler({ input, readCapture, writeJson, writeRelationship, reject }) {
  const html = await readCapture('property-detail')
  const request = input.captures.captures.find(c => c.name === 'property-detail')?.request
  const $ = load(html)
  const strap = parcelIdentity(html, $, request)
  if (!strap) return reject('INVALID_PARCEL_IDENTITY')
  const address = situs($)
  if (!address) return reject('INVALID_PROPERTY_SITUS')
  const parcel_identifier = strap.replace(/^(.{2})(.{2})(.{2})(.{5})(.{3})(.{4})$/, '$1 $2 $3 $4 $5 $6')
  const use = $('#property_use').text().trim()
  const units = $('#tlu').text().trim().replace(/,/g, '')
  const years = [...new Set($('#Yrb').text().split('|').map(value => value.trim()))]
  const buildings = $('#tbs').text().trim().replace(/,/g, '')
  if (!use || !/^\d+$/.test(buildings)) return reject('INVALID_PROPERTY_DETAILS')
  const built = Number(buildings) > 0
  const condo = /^04\d{2}\b/.test(use) && /condominium/i.test(use)
  const property = {
    parcel_identifier,
    property_type: condo ? 'Unit' : built ? 'Building' : 'LandParcel',
    property_legal_description_text: $('#legal_full_desc').attr('value')?.trim() || $('#legal_desc').attr('value')?.trim() || null
  }
  if (condo) property.ownership_estate_type = 'Condominium'
  if (/^0[1-8]\d{2}\b/.test(use)) property.property_usage_type = 'Residential'
  if (built) property.build_status = 'Improved'
  if (/^[1-9]\d*$/.test(units)) property.number_of_units = Number(units)
  if (years.length === 1 && /^(18|19|20)\d{2}$/.test(years[0])) property.property_structure_built_year = Number(years[0])
  if (/^0310\b/.test(use) && Number(units) > 10) property.structure_form = 'MultiFamilyMoreThan10'
  if (/^1000\s+Vacant Commercial Land/i.test(use)) {
    property.property_usage_type = 'Commercial'
    if ($('#tbs').text().trim() === '0') property.build_status = 'VacantLand'
  }
  const subdivision = property.property_legal_description_text?.match(/^(.+) BLK \w+, LOT \w+\b/i)
  if (subdivision) property.subdivision = subdivision[1]

  // Current year omits the historical Homestead Exemption column.
  const assessments = new Map()
  const columns = 'Just/Market Value|Assessed Value/SOH Cap|County Taxable Value|School Taxable Value|Municipal Taxable Value'
  const history = tableRows($, 'tblValueHistory', 'Year|Homestead Exemption|' + columns)
  const current = tableRows($, 'tblLastYearValue', 'Year|' + columns)
  if (!history || !current) return reject('INVALID_ASSESSMENT_TABLE')
  for (const [year, ...amounts] of [...history.map(([year, , ...values]) => [year, ...values]), ...current]) {
    const values = amounts.map(amountOf)
    if (!/^(?:18|19|20)\d{2}$/.test(year) || values[2] == null) return reject('INVALID_ASSESSMENT')
    if (assessments.has(year) && JSON.stringify(assessments.get(year)) !== JSON.stringify(values)) {
      return reject('CONFLICTING_ASSESSMENTS')
    }
    assessments.set(year, values)
  }
  if (!assessments.size) return reject('MISSING_ASSESSMENTS')
  const fields = [
    'property_market_value_amount', 'property_assessed_value_amount',
    'county_taxable_value_amount', 'school_taxable_value_amount', 'city_taxable_value_amount'
  ]
  const rateYear = $('#tblTaxInformation th .tax_info_year').text().trim()
  const millage = $('#mr').text().trim()
  const landYear = $('#land_info_year').text().trim()
  const land = tableRows($, 'tblLandInformation', 'Property Use|Land Dimensions|Unit Value|Units|Method|Total Adjustments|Adjusted Value')
    ?.map(row => amountOf(row[6]))
  if (!land) return reject('INVALID_LAND_TABLE')

  await writeJson('source_http_request', request)
  async function writeEntity(type, name, entity) {
    await writeJson(name, entity)
    await writeRelationship({
      type: type + '_has_source_http_request', name: name + '_source',
      from: name, to: 'source_http_request'
    })
    if (type !== 'property') {
      await writeRelationship({
        type: 'property_has_' + type, name: 'property_has_' + name,
        from: 'property', to: name
      })
    }
  }
  await writeEntity('property', 'property', property)

  await writeJson('normalized_address', address)
  await writeRelationship({
    type: 'normalized_address_has_source_http_request', name: 'address_source',
    from: 'normalized_address', to: 'source_http_request'
  })
  await writeRelationship({
    type: 'property_has_address', name: 'property_address', from: 'property', to: 'normalized_address'
  })
  const [range, township, section] = parcel_identifier.split(' ')
  const plat = property.property_legal_description_text?.match(/\bBLK (\w+), LOT (\w+)\b/i)
  await writeEntity('location', 'location', {
    township: township + 'S', range: range + 'E', section,
    block: plat?.[1] || null, lot: plat?.[2] || null
  })
  await writeEntity('file', 'file', {
    name: 'Pinellas County Property Appraiser property details',
    original_url: request.url + '?s=' + strap
  })

  for (const [year, amounts] of assessments) {
    const tax = {
      tax_year: Number(year), property_building_amount: null, monthly_tax_amount: null,
      period_start_date: null, period_end_date: null
    }
    fields.forEach((field, i) => {
      if (amounts[i] != null) tax[field] = amounts[i]
    })
    tax.property_taxable_value_amount = tax.county_taxable_value_amount
    if (year === rateYear && /^\d+(?:\.\d+)?$/.test(millage)) tax.millage_rate = Number(millage)
    if (year === landYear && land.length && land.every(value => value != null)) {
      tax.property_land_amount = land.reduce((sum, value) => sum + value, 0)
    }
    await writeEntity('tax', 'tax_' + year, tax)
    await writeRelationship({
      type: 'tax_has_file', name: 'tax_file_' + year, from: 'tax_' + year, to: 'file'
    })
  }
}
