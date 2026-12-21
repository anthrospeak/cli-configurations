// These county reports have text layers. Read their exact digits, including
// cents and APN zeros. QuickJS has no zlib. Decode only the bounded Flate
// streams used by these reports, failing closed on other PDF layouts.
function inflate(bytes) {
  if ((bytes[0] & 15) !== 8 || bytes[0] > 120 || bytes[1] & 32 || (bytes[0] * 256 + bytes[1]) % 31)
    throw Error('Unsupported report compression')
  let bit = 16
  function bits(count) {
    const i = bit >> 3
    const n = (bytes[i] | (bytes[i + 1] << 8) | (bytes[i + 2] << 16)) >>> (bit & 7)
    bit += count
    if (bit > (bytes.length - 4) * 8) throw Error('Truncated report stream')
    return n & ((1 << count) - 1)
  }
  // Canonical Huffman codes, grouped by bit length (RFC 1951).
  function decoder(lengths) {
    const codes = []
    let next = 0
    for (let width = 1; width <= 15; width++) {
      next <<= 1
      codes[width] = []
      lengths.forEach((length, symbol) => {
        if (length === width) codes[width][next++] = symbol
      })
    }
    return () => {
      let code = 0
      for (let width = 1; width <= 15; width++) {
        code = code * 2 + bits(1)
        if (codes[width][code] !== undefined) return codes[width][code]
      }
      throw Error('Invalid compressed code')
    }
  }
  function tables(type) {
    if (type === 1)
      return [
        decoder(
          Array.from({ length: 288 }, (_, i) => (i < 144 ? 8 : i < 256 ? 9 : i < 280 ? 7 : 8)),
        ),
        decoder(Array(32).fill(5)),
      ]
    if (type !== 2) throw Error('Unsupported compression block')
    const literals = bits(5) + 257,
      distances = bits(5) + 1,
      count = bits(4) + 4
    const order = [16, 17, 18, 0, 8, 7, 9, 6, 10, 5, 11, 4, 12, 3, 13, 2, 14, 1, 15]
    const sizes = Array(19).fill(0)
    for (let i = 0; i < count; i++) sizes[order[i]] = bits(3)
    const read = decoder(sizes)
    const lengths = []
    while (lengths.length < literals + distances) {
      const symbol = read()
      if (symbol < 16) lengths.push(symbol)
      else {
        const repeat = symbol === 16 ? bits(2) + 3 : symbol === 17 ? bits(3) + 3 : bits(7) + 11
        const value = symbol === 16 ? lengths[lengths.length - 1] : 0
        for (let n = 0; n < repeat; n++) lengths.push(value)
      }
    }
    return [decoder(lengths.slice(0, literals)), decoder(lengths.slice(literals))]
  }

  const bases = [
    3, 4, 5, 6, 7, 8, 9, 10, 11, 13, 15, 17, 19, 23, 27, 31, 35, 43, 51, 59, 67, 83, 99, 115, 131,
    163, 195, 227, 258,
  ]
  const output = []
  let last
  do {
    last = bits(1)
    const [literal, distance] = tables(bits(2))
    for (;;) {
      if (output.length > 1048576) throw Error('Report page too large')
      const code = literal()
      if (code === 256) break
      if (code < 256) {
        output.push(code)
        continue
      }
      if (code > 285) throw Error('Invalid match length')
      const index = code - 257
      const length = bases[index] + bits(index === 28 ? 0 : Math.max(0, (index >> 2) - 1))
      const d = distance(),
        extra = (d >> 1) - 1
      const offset = d < 4 ? d + 1 : ((2 + (d & 1)) << extra) + 1 + bits(extra)
      if (offset > output.length || d >= 30) throw Error('Invalid match offset')
      for (let j = 0; j < length; j++) output.push(output[output.length - offset])
    }
  } while (!last)
  let a = 1,
    b = 0
  for (const v of output) {
    a = (a + v) % 65521
    b = (b + a) % 65521
  }
  const checksum = bytes.slice(-4).reduce((n, v) => n * 256 + v, 0)
  if (checksum !== b * 65536 + a) throw Error('Bad report checksum')
  return binaryString(output)
}

function binaryString(bytes) {
  let text = ''
  for (let i = 0; i < bytes.length; i += 4096)
    text += String.fromCharCode(...bytes.slice(i, i + 4096))
  return text
}

// The assessor uses literal text cells in one Flate stream per page.
// Reject template changes, incomplete pages or unrecognized text operators.
function reportCells(bytes) {
  const pdf = binaryString(bytes)
  const contents = Array.from(pdf.matchAll(/\/Contents\s+(\d+) 0 R/g), m => m[1])
  if (!pdf.startsWith('%PDF-') || !/%%EOF\s*$/.test(pdf) || !contents.length ||
      contents.length !== new Set(contents).size || contents.length !== (pdf.match(/\/Type\s*\/Page\b/g) || []).length ||
      contents.length !== Number(/\/Count\s+(\d+)/.exec(pdf)?.[1])) throw Error('Incomplete property report')
  const cells = []
  for (const id of contents) {
    const header = new RegExp('\\n' + id + ' 0 obj\\s*<<\\s*/Length (\\d+) 0 R\\s*/Filter /FlateDecode >>\\s*stream\\r?\\n').exec(pdf)
    if (!header) throw Error('Unsupported property report page')
    const start = header.index + header[0].length
    const length = Number(new RegExp('\\n' + header[1] + ' 0 obj\\s+(\\d+)\\s+endobj').exec(pdf)?.[1])
    if (!length || !/^\s*endstream/.test(pdf.slice(start + length, start + length + 20))) throw Error('Bad page length')
    const stream = inflate(bytes.slice(start, start + length))
    const strings = Array.from(stream.matchAll(/\(((?:[^()\\]|\\.)*)\) Tj/g))
    // The sole hexadecimal glyph in this template is a nonbreaking space.
    if (!strings.length || strings.length + (stream.match(/<0003>Tj/g) || []).length !== (stream.match(/\bBT\b/g) || []).length)
      throw Error('Incomplete property text layer')
    for (const [, s] of strings) {
      if (/\\(?![()\\]|[0-7]{3})/.test(s)) throw Error('Unexpected PDF escape')
      const text = s.replace(/\\([()\\]|[0-7]{3})/g, (_, v) => v.length === 1 ? v : String.fromCharCode(parseInt(v, 8))).trim()
      if (text) cells.push(text)
    }
  }
  return cells
}
function address(line, town = null) {
  const invalid = /\b(?:UNKNOWN|UNASSIGNED|UNAVAILABLE|UNNAMED|NONE|NULL|TBD|TBA|N\/A|NO ADDRESS|NO SITUS|NO STREET|NOT ASSIGNED|NOT PROVIDED|UNSPECIFIED|VACANT|PLACEHOLDER|DUMMY|INVALID|PENDING|NOT ASSIGNED|NOT APPLICABLE|UNDEVELOPED|NO NAME|NON SITUS|REDACTED|CONFIDENTIAL|N A|NOT AVAILABLE|UNK|NA|UNDETERMINED|PRIVATE ROAD|PO BOX)\b|^X+$/
  const street = String(line ?? '').trim().toUpperCase().replace(/\s+/g, ' ')
  if (invalid.test(street) || (town !== null && (!/^[A-Z][A-Z '-]*$/.test(town) || invalid.test(town))))
    throw invalidSourceRecord;
  const unit = /(?:,? +)(?:#\s*|(?:APT|UNIT|STE|SUITE|SPACE|SPC) #?)([A-Z0-9]+(?:-[A-Z0-9]+)*)$/.exec(street)
  const building = / (?:BLDG|BUILDING) ([A-Z0-9-]+)$/.exec(street)
  const secondary = unit || building
  const parts = (secondary ? street.slice(0, secondary.index) : street).split(' ')
  const number = parts.shift()
  const dir = /^(?:[NS][EW]?|[EW])$/
  const pre = parts.length > 1 && dir.test(parts[0]) ? parts.shift() : null
  const post = parts.length > 1 && dir.test(parts.at(-1)) ? parts.pop() : null
  const suffixes = 'Rd Dr Ave St Way Ct Cir Ln Ter Trl Pl Blvd Pkwy Loop Hwy Aly Plz Pass Run Path Sq'.split(' ')
  const suffix = suffixes.find(x => x.toUpperCase() === parts.at(-1))
  if (suffix) parts.pop()
  const name = parts.join(' ')
  const route = /^(?:STATE )?(?:HIGHWAY|HWY|ROUTE) (\d+[A-Z]?)$/.exec(name)
  if (!/^[1-9]\d*[A-Z]?$/.test(number) || !/^[A-Z0-9][A-Z0-9 '-]*$/.test(name) ||
      !/[A-Z]/.test(name) || parts.some(s => dir.test(s)) || invalid.test(name) ||
      /\b(?:APT|UNIT|STE|SUITE|SPC|SPACE|BLDG|FLOOR|LOT|BOX|APARTMENT|BUILDING|TRLR)\b/.test(name) ||
      (!route && (!suffix || /\b(?:RD|ST|DR|AVE|LN|CT) \d/.test(name))) ||
      (secondary && (/^0+$/.test(secondary[1]) || invalid.test(secondary[1]))))
    throw invalidSourceRecord;
  return { street_number: number, street_pre_directional_text: pre, street_name: name,
    street_suffix_type: suffix ?? null, street_post_directional_text: post,
    unit_identifier: building ? building[0].trim() : unit?.[1] ?? null, route_number: route?.[1] ?? null,
    city_name: town, postal_code: null, plus_four_postal_code: null,
    county_name: 'El Dorado', state_code: 'CA', country_code: 'US' }
}
function field(cells, label) {
  const i = cells.indexOf(label)
  if (i < 0) return null
  if (cells.lastIndexOf(label) !== i) throw Error('Duplicate ' + label)
  const value = cells[i + 1]
  return value && !value.endsWith(':') ? value : null
}

function report(cells, mainframe) {
  const apn = mainframe.slice(1)
  const legacy = [apn.slice(0,3), apn.slice(3,6), apn.slice(6,8), apn.slice(8)].join('-')
  if (!cells.includes('Historical Property Information') || !cells.includes('Office of the Assessor') ||
      field(cells, 'Parcel Number:') !== legacy || field(cells, 'APN Status:') !== '00, Active' ||
      cells.some((s, i) => /for:$/.test(s) && cells[i + 1] !== legacy))
    throw invalidSourceRecord;
  if (cells.indexOf('Parcel Number:') !== cells.indexOf('Property Address:') + 2)
    throw invalidSourceRecord;
  return address(field(cells, 'Property Address:'))
}

async function mapPreparedRecord({ input, readCapture, readCaptureBytes, writeJson, writeRelationship }) {
  const captures = input.captures.captures
  const request = name => captures.find(c => c.name === name)?.request
  const lookup = request('assessment'), pdf = request('history')
  const api = 'https://portal.edcgov.us/api/parcel/routes/v2/'
  const record = JSON.parse(await readCapture('assessment'))
  const match = /^https:\/\/common1\.mptsweb\.com\/mbap\/eldorado\/asr\/asrmain\/(\d{9})000$/.exec(record.PropInfoLink)
  if (!match || /^0+$/.test(match[1]) || record.ErrorMessage || record.NullInfo || record.ResultsList ||
      typeof record.MainframeApnSecured !== 'string' || !/^2\d{11}$/.test(record.MainframeApnSecured) ||
      captures.length !== 2 || lookup?.method !== 'GET' || lookup.url !== api + 'assessmentnumber' ||
      JSON.stringify(lookup.multiValueQueryString) !== JSON.stringify({ searchValue: [match[1] + '000'] }) ||
      pdf?.method !== 'POST' || pdf.url !== api + 'getreport' || Object.keys(pdf.multiValueQueryString || {}).length ||
      Object.keys(record).length !== Object.keys(pdf.json || {}).length ||
      Object.keys(record).some(k => JSON.stringify(record[k]) !== JSON.stringify(pdf.json[k])))
    throw invalidSourceRecord;
  const id = match[1]
  const cells = reportCells(await readCaptureBytes('history'))
  // The secured reports use an eight-digit map reference in the old
  // parcel number. Do not accept a report for a different map or parcel.
  const legacyMap = record.MainframeApnSecured.slice(1, 9)
  if (id.slice(0,6) !== legacyMap.slice(0,6) || id.slice(6) !== '0' + legacyMap.slice(6))
    throw invalidSourceRecord;
  const site = report(cells, record.MainframeApnSecured)
  const link = (type, from, to) => writeRelationship({ type, from, to, name: 'rel_' + from + '_' + to })
  for (const { name, request } of captures) {
    const key = 'source_http_request_' + name
    await writeJson(key, request)
    await link('source_http_request_has_source_document', key, input.capture_documents[name])
  }
  async function entity(type, data, key = type) {
    await writeJson(key, data)
    await link(type + '_has_source_http_request', key, 'source_http_request_history')
  }
  const ref = field(cells, 'Reference:')
  const property = { parcel_identifier: id, property_type: 'LandParcel', property_legal_description_text: ref }
  const subdivision = field(cells, 'Subdivision Tract Name:')
  if (subdivision) property.subdivision = subdivision
  else {
    const mapNames = new Set(cells.map(s => /^(.+): [A-Z]-\d+[A-Z-]*$/.exec(s)?.[1]).filter(Boolean))
    if (mapNames.size === 1 && cells.includes('Subdivision Maps:')) property.subdivision = [...mapNames][0]
  }
  const use = field(cells, 'Primary Use**:') || ''
  if (/\b(?:RES|RESIDENTIAL)\b/.test(use)) property.property_usage_type = 'Residential'
  if (/^\d+, OFFICES$/.test(use)) property.property_usage_type = 'OfficeBuilding'
  if (/\bVACANT\b/.test(use)) property.build_status = 'VacantLand'
  else if (/\bIMPROVED\b/.test(use)) property.build_status = 'Improved'
  const first = cells.indexOf('Property Characteristic')
  const chars = first < 0 ? [] : cells.slice(first, cells.indexOf('Parcel Split Background for:'))
  // Measurements are split into separate numeric and unit text runs.
  function measure(label, unit) {
    const value = field(chars, label)
    if (!value) return null
    if (!/^\d+(?:\.\d+)?$/.test(value) || chars[chars.indexOf(label) + 2] !== unit)
      throw invalidSourceRecord;
    return Number(value) || null
  }
  if (!property.build_status && field(chars, 'Construction Type') &&
      measure('Approximate Area of Improvements', 'sqft')) property.build_status = 'Improved'
  for (const [label, key] of [['Year Built','property_structure_built_year'], ['Effective Year Built','property_effective_built_year'], ['Total Units','number_of_units']]) {
    const value = field(chars, label)
    if ((key === 'number_of_units' ? /^[1-9]\d*$/ : /^(?:18|19|20)\d\d$/).test(value)) property[key] = Number(value)
  }
  await entity('property', property)
  await link('property_has_source_http_request', 'property', 'source_http_request_assessment')
  await entity('normalized_address', site)
  await link('property_has_address', 'property', 'normalized_address')
  const lot = /(?:^| )L(?:OT)? ([A-Z0-9]+(?:&[A-Z0-9]+)*)(?: |$)/.exec(ref)
  const block = /(?:^| )B(?:LK|LOCK)? ([A-Z0-9]+)(?: |$)/.exec(ref)
  const section = /^SEC (\d{1,2})\b/.exec(ref)
  await entity('location', { lot: lot?.[1] ?? null, block: block?.[1] ?? null,
    section: section?.[1] ?? null, range: null, township: null })
  await link('property_has_location', 'property', 'location')
  await entity('file', { name: 'El Dorado historical property information ' + id + '.pdf', file_format: 'pdf', original_url: pdf.url })
  await link('property_has_file', 'property', 'file')
  await entity('parcel', { parcel_identifier: id })
  await link('property_has_parcel', 'property', 'parcel')
  await link('parcel_has_source_http_request', 'parcel', 'source_http_request_assessment')
  const depth = measure('Lot Depth', 'ft'), width = measure('Lot Width', 'ft')
  const acres = measure('Acreage', 'ac')
  const waterfront = field(chars, 'Waterfornt') === 'Y' || field(chars, 'Waterfront') === 'Y'
  if (acres || depth || width || waterfront) {
    await entity('lot', {
      lot_size_acre: acres, lot_area_sqft: acres ? Math.round(acres * 43560) : null,
      lot_type: !acres ? null : acres > 0.25 ? 'GreaterThanOneQuarterAcre' : 'LessThanOrEqualToOneQuarterAcre',
      lot_length_feet: depth, lot_width_feet: width, landscaping_features: null,
      view: waterfront ? 'Waterfront' : null, fencing_type: null, fence_height: null,
      fence_length: null, driveway_material: null, driveway_condition: null, lot_condition_issues: null,
    })
    await link('property_has_lot', 'property', 'lot')
  }
  const frame = field(chars, 'Construction Type')
  const stories = field(chars, 'Stories')
  if (frame || stories) {
    const structure = {
      architectural_style_type: null, attachment_type: null, exterior_wall_material_primary: null,
      exterior_wall_material_secondary: null, exterior_wall_condition: null, exterior_wall_insulation_type: null,
      flooring_material_primary: null, flooring_material_secondary: null, subfloor_material: null,
      flooring_condition: null, interior_wall_structure_material: null, interior_wall_surface_material_primary: null,
      interior_wall_surface_material_secondary: null, interior_wall_finish_primary: null, interior_wall_finish_secondary: null,
      interior_wall_condition: null, roof_covering_material: null, roof_underlayment_type: null,
      roof_structure_material: null, roof_design_type: null, roof_condition: null,
      roof_age_years: null, gutters_material: null, gutters_condition: null,
      roof_material_type: null, foundation_type: null, foundation_material: null,
      foundation_waterproofing: null, foundation_condition: null, ceiling_structure_material: null,
      ceiling_surface_material: null, ceiling_insulation_type: null, ceiling_height_average: null,
      ceiling_condition: null, exterior_door_material: null, interior_door_material: null,
      window_frame_material: null, window_glazing_type: null, window_operation_type: null,
      window_screen_material: null, primary_framing_material: null, secondary_framing_material: null,
      structural_damage_indicators: null,
    }
    if (['Wood Frame','Steel Frame','Concrete Block','Masonry'].includes(frame)) structure.primary_framing_material = frame
    if (/^[1-9]\d*(?:\.\d+)?$/.test(stories)) structure.number_of_stories = Number(stories)
    if (structure.primary_framing_material || structure.number_of_stories) {
      await entity('structure', structure)
      await link('property_has_structure', 'property', 'structure')
    }
  }
  const water = { 'Public Water Service': 'Public', 'Private Well': 'Well' }[field(chars, 'Water Source')]
  // public_utility_type is singular. Preserve the separate water source
  // and the first explicit availability flag without inferring sewer type.
  const service = [['Sewer Service', 'SewerAvailable'], ['Natural Gas Service', 'NaturalGasAvailable'],
    ['Underground Utilities', 'UndergroundUtilities']].find(([label]) => field(chars, label) === 'Y')?.[1]
  if (water || service) {
    const utility = {
      cooling_system_type: null, heating_system_type: null, public_utility_type: null,
      sewer_type: null, water_source_type: null, plumbing_system_type: null,
      plumbing_system_type_other_description: null, electrical_panel_capacity: null, electrical_wiring_type: null,
      hvac_condensing_unit_present: null, electrical_wiring_type_other_description: null, solar_panel_type: null,
      solar_panel_type_other_description: null, smart_home_features: null, smart_home_features_other_description: null,
      hvac_unit_condition: null, hvac_unit_issues: null,
    }
    utility.water_source_type = water ?? null
    utility.public_utility_type = service ?? null
    await entity('utility', utility)
    await link('property_has_utility', 'property', 'utility')
  }
  const events = cells.slice(cells.indexOf('Event List for:'), cells.indexOf('Property Characteristics for:'))
  const values = new Map()
  const money = s => {
    if (!/^\$(?:0|[1-9]\d{0,2}(?:,\d{3})*)$/.test(s)) throw Error('Invalid assessment value')
    return Number(s.slice(1).replace(/,/g, ''))
  }
  // Only annual roll values can be assigned to a year without treating
  // supplemental events or replaced bills as annual assessments.
  for (const [i, v] of events.entries()) {
    if (v !== 'Annual Roll') continue
    const row = events.slice(i + 1)
    const next = row.findIndex((s, k) => /^\d{4}$/.test(s) && /^\d+\/\d+\/\d{4}$/.test(row[k + 1]))
    const data = next < 0 ? row : row.slice(0, next)
    const year = Number(events[i - 3])
    if (!/^(Active|Supplemental Roll)$/.test(events[i - 1]) ||
        !/^\d+\/\d+\/\d{4}$/.test(events[i - 2]) || !(year >= 1900 && year <= 2100) ||
        data[1] !== 'Roll' || values.has(year)) throw invalidSourceRecord;
    const amounts = data.filter(s => s.startsWith('$'))
    if (amounts.length > 1 || (!amounts.length && !data.includes('No Bill'))) throw invalidSourceRecord;
    values.set(year, amounts.length ? money(amounts[0]) : null)
  }
  const fiscal = /^(\d{4}) - (\d{4}) Taxable Property Values for:$/.exec(cells[0])
  const year = Number(fiscal?.[2])
  if (!values.size || year !== Number(fiscal?.[1]) + 1 || year !== Math.max(...values.keys()))
    throw invalidSourceRecord;
  const amount = label => money(field(cells, label))
  const land = amount('Land Total'), building = amount('Improvement Total')
  const total = amount('Total Roll'), exempt = amount('(Exemptions Total)'), net = amount('Net Roll')
  if (land + building + amount('Personal property Total') !== total || total - exempt !== net ||
      ![land + building, total].includes(values.get(year))) throw invalidSourceRecord;
  for (const [tax_year, assessed] of values) {
    const key = 'tax_' + tax_year
    const tax = { tax_year, property_building_amount: null, monthly_tax_amount: null,
      period_start_date: null, period_end_date: null }
    if (assessed !== null) tax.property_assessed_value_amount = assessed
    if (tax_year === year) Object.assign(tax, { property_land_amount: land,
      property_building_amount: building, property_assessed_value_amount: total,
      property_exemption_amount: exempt, property_taxable_value_amount: net })
    await entity('tax', tax, key)
    await link('property_has_tax', 'property', key)
    // District labels describe the snapshot. Do not backfill older rolls.
    const district = field(cells, 'School District:')
    if (tax_year === year && district) {
      await entity('tax_jurisdiction', { jurisdiction_name: district, jurisdiction_type: 'School District' })
      await link('tax_has_tax_jurisdiction', key, 'tax_jurisdiction')
    }
  }
  const records = []
  const owner = cells.indexOf('Owner Change History for:')
  if (owner < 0) throw Error('Missing ownership history')
  const history = cells.slice(owner)
  for (const [i, value] of history.entries()) {
    if (value !== 'Recorded Document:') continue
    const end = history.indexOf('Recorded Document:', i + 1)
    const row = history.slice(i, end < 0 ? undefined : end)
    if (!row.includes('Effective Owner Change Date:')) throw invalidSourceRecord;
    const effective = field(row, 'Effective Owner Change Date:')
    if (!effective || /^Preliminary Change/.test(effective)) continue
    const m = /^(\d{1,2})\/(\d{1,2})\/(\d{4}),?$/.exec(effective)
    if (!m) throw Error('Unrecognized effective owner change date')
    const date = m[3] + '-' + m[1].padStart(2,'0') + '-' + m[2].padStart(2,'0')
    if (new Date(date).toISOString().slice(0,10) !== date || date < '1800' || ['1899-12-30','1900-01-01'].includes(date))
      throw invalidSourceRecord;
    const instrument = field(row, 'Recorded Document:')
    const book = /^(\d+)-(\d+)$/.exec(field(row, "Recorder's Book and Page:"))
    if (instrument && !/^\d{4}-\d+$/.test(instrument)) throw invalidSourceRecord;
    if (records.some(r => r.date !== date && ((instrument && instrument === r.instrument) ||
        (book && book[0] === r.book?.[0])))) throw invalidSourceRecord;
    records.push({ date, instrument, book })
  }
  records.sort((a,b) => b.date.localeCompare(a.date))
  for (const [i, sale] of records.entries()) {
    const key = 'sales_history_' + i
    await entity('sales_history', { ownership_transfer_date: sale.date }, key)
    await link('property_has_sales_history', 'property', key)
    if (sale.instrument || sale.book) {
      const deed = 'deed_' + i
      const data = sale.instrument ? { instrument_number: sale.instrument } : {}
      if (sale.book) Object.assign(data, { book: sale.book[1], page: sale.book[2] })
      await entity('deed', data, deed)
      await link('sales_history_has_deed', key, deed)
      await link('deed_has_file', deed, 'file')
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
