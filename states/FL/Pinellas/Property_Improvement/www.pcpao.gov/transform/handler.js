import { load } from 'cheerio'

function parcelIdentity(html, $, request) {
  const matches = [...html.matchAll(/\bvar\s+g_strap\s*=\s*["'](\d{6}[A-Z0-9]{12})["']/g)]
  const strap = matches[0]?.[1]
  const query = request?.multiValueQueryString?.s
  if (matches.length !== 1 || request?.url !== 'https://www.pcpao.gov/property-details' ||
      request.method !== 'GET' || query?.length !== 1 || strap !== query[0]) {
    throw Error('Pinellas STRAP does not match request')
  }
  const local = strap.replace(/^(..)(..)(..)(.....)(...)(....)$/, '$3-$2-$1-$4-$5-$6')
  if ($('[id="pacel_no"]').length !== 1 || $('#pacel_no').text().trim() !== local) {
    throw Error('Missing or conflicting displayed parcel number')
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
      (fields.length === 2 && !/^[A-Z0-9][A-Z0-9 .-]*$/.test(unit))) throw Error('Missing or ambiguous Pinellas situs')
  const parts = street.split(' ')
  const number = /^[1-9]\d*[A-Z]?$/.test(parts[0]) ? parts.shift() : null
  const direction = /^(?:N|S|E|W|NE|NW|SE|SW)$/
  const post = parts.length > 1 && direction.test(parts[parts.length - 1]) ? parts.pop() : null
  const pre = parts.length > 1 && direction.test(parts[0]) ? parts.shift() : null
  const suffix = parts.length > 1 && suffixes.find(s => s.toUpperCase() === parts[parts.length - 1])
  if (suffix) parts.pop()
  if (!number || !parts.length || !/[A-Z]/.test(parts.join(' ')) ||
      /^(?:UNKNOWN|UNASSIGNED|NONE|VACANT|NO ADDRESS|NO SITE ADDRESS|N A|TBD)$/.test(parts.join(' ')) ||
      (parts.length === 1 && suffixes.some(s => s.toUpperCase() === parts[0]))) throw Error('Missing property street or number')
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
  if (table.length !== 1 || actual.join('|') !== headers) throw Error('Unexpected columns in ' + id)
  return table.find('tbody tr').toArray().map(row =>
    $(row).children('td').toArray().map(cell => $(cell).text().trim())
  ).filter(row => row.length === actual.length)
}

function calendarDate(year, month, day) {
  const iso = [year, String(month).padStart(2,'0'), String(day).padStart(2,'0')].join('-')
  if (!/^(?:18|19|20)\d\d-/.test(iso) || !Number.isFinite(Date.parse(iso)) ||
      new Date(iso).toISOString().slice(0,10) !== iso) throw Error('Invalid calendar date')
  return iso
}

export async function handler({ input, readCapture, writeJson, writeRelationship }) {
  const html = await readCapture('property-detail')
  const request = input.captures.captures.find(c => c.name === 'property-detail')?.request
  const $ = load(html)
  const strap = parcelIdentity(html, $, request)
  const address = situs($)
  const parcel_identifier = strap.replace(/^(.{2})(.{2})(.{2})(.{5})(.{3})(.{4})$/, '$1 $2 $3 $4 $5 $6')
  const use = $('#property_use').text().trim()
  const units = $('#tlu').text().trim().replace(/,/g, '')
  const years = [...new Set($('#Yrb').text().split('|').map(value => value.trim()))]
  const buildings = $('#tbs').text().trim().replace(/,/g, '')
  if (!use || !/^\d+$/.test(buildings)) throw Error('Missing property use or building count')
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

  const types = [
    [/^FIRESPRINK/, 'FireProtectionSystem'], [/^BUILDING MOVE$/, 'StructureMove'],
    [/^ASPHALT$/, 'SiteDevelopment'], [/^(?:NEW IMPROVEMENT|CARPORT|GAZEBO)$/, 'GeneralBuilding'],
    [/\bELECTRIC(?:AL)?\b/, 'Electrical'], [/\b(?:DOCK|SEAWALL)\b/, 'DockAndShore'],
    [/\b(?:WINDOW|DOOR)S?\b/, 'ExteriorOpeningsAndFinishes'], [/\b(?:RE-?)?ROOF(?:ING)?\b/, 'Roofing'],
    [/^(?:HEAT|AIR CONDITION|HVAC|MECHANICAL)/, 'MechanicalHVAC'], [/\bPLUMB(?:ING)?\b/, 'Plumbing'],
    [/^(?:NEW POOL|POOL INSTALLATION)$/, 'PoolSpaInstallation'], [/FENCE/, 'Fencing'],
    [/DEMOLITION/, 'Demolition'], [/SOLAR/, 'Solar'], [/^ADDITION$/, 'BuildingAddition']
  ]
  const permits = new Map()
  for (const [number, description, date] of tableRows($, 'tblPermit', 'Permit Number|Description|Issue Date|Estimated Value')) {
    const match = /^(\d{1,2})\/(\d{1,2})\/(\d{4})$/.exec(date)
    if (!/[1-9]/.test(number) || !match) continue
    const key = JSON.stringify([number, description, date])
    if (permits.has(key)) continue
    permits.set(key, {
      improvement_action: description === 'NEW IMPROVEMENT' ? 'New' : description === 'DEMOLITION' ? 'Remove' : null,
      permit_number: number,
      permit_issue_date: calendarDate(match[3], match[1], match[2]),
      improvement_type: types.find(([re]) => re.test(description.toUpperCase()))?.[1] ?? null,
      improvement_status: null, completion_date: null, contractor_type: null
    })
  }
  if (!permits.size) throw Error('No issued building permits found')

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
  await writeJson('parcel', { parcel_identifier })
  await writeJson('file', {
    name: 'Pinellas County Property Appraiser property details',
    original_url: request.url + '?s=' + strap
  })
  for (const name of ['parcel', 'file']) {
    await writeRelationship({ type: name + '_has_source_http_request', name: name + '_source', from: name, to: 'source_http_request' })
  }
  let index = 0
  for (const permit of permits.values()) {
    const name = 'property_improvement_' + (++index)
    await writeEntity('property_improvement', name, permit)
    if (index === 1) await writeRelationship({ type: 'parcel_has_property_improvement', name: 'parcel_' + name, from: 'parcel', to: name })
    await writeRelationship({ type: 'property_improvement_has_file', name: name + '_file', from: name, to: 'file' })
  }
  // The schema permits a single address link. All issued permits share this property.
  await writeRelationship({
    type: 'property_improvement_has_address', name: 'permit_address',
    from: 'property_improvement_1', to: 'normalized_address'
  })
}
