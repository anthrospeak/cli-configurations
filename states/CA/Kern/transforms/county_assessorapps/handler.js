import * as cheerio from 'cheerio'
const suffixes = {
  ALY: 'Aly',
  AV: 'Ave',
  AVE: 'Ave',
  AVENUE: 'Ave',
  BL: 'Blvd',
  BLVD: 'Blvd',
  BOULEVARD: 'Blvd',
  CI: 'Cir',
  CIR: 'Cir',
  CIRCLE: 'Cir',
  CT: 'Ct',
  COURT: 'Ct',
  DR: 'Dr',
  DRIVE: 'Dr',
  HWY: 'Hwy',
  HY: 'Hwy',
  HIGHWAY: 'Hwy',
  LN: 'Ln',
  LANE: 'Ln',
  PKWY: 'Pkwy',
  PK: 'Pkwy',
  PL: 'Pl',
  PLACE: 'Pl',
  RD: 'Rd',
  ROAD: 'Rd',
  ST: 'St',
  STREET: 'St',
  TER: 'Ter',
  TR: 'Trl',
  TRL: 'Trl',
  TRAIL: 'Trl',
  WAY: 'Way',
  WY: 'Way',
  LOOP: 'Loop',
}
function site(line) {
  const m =
    /^([1-9]\d{0,5}[A-Z]?(?: 1\/2)?) (?:(N|S|W|E|NE|SE|NW|SW) )?([A-Z0-9.' -]+?) (ALY|AV|AVE|AVENUE|BL|BLVD|BOULEVARD|CI|CIR|CIRCLE|CT|COURT|DR|DRIVE|HWY|HY|HIGHWAY|LN|LANE|PKWY|PK|PL|PLACE|RD|ROAD|ST|STREET|TER|TR|TRL|TRAIL|WAY|WY|LOOP)(?: (N|S|W|E|NE|SE|NW|SW))?(?: (?:UNIT |STE |SUITE |APT |SPC |# ?)([A-Z0-9-]+))?(,? )([A-Z][A-Z' -]*?)$/.exec(
      line,
    )
  const bad =
    /^(?:0+|X+|[-]+|N A|NA|NO CITY ASSIGNED)$|\b(?:TBD|NULL|UNKNOWN|UNK|NONE|VACANT|UNNAMED|UNASSIGNED|CONFIDENTIAL|REDACTED|WITHHELD|NO (?:SITE|ADDRESS|SITUS|STREET|CITY|LOCATION)|PENDING|TBA|NOT ASSIGNED|BOX|UNIT|APT|STE|SUITE|SPC|LOT|BLDG|SPACE)\b/
  if (
    !m ||
    /^9{5,}$/.test(m[1]) ||
    !suffixes[m[4]] ||
    !/[A-Z]/.test(m[3]) ||
    [m[3], m[6], m[8]].some((v) => v && bad.test(v)) ||
    m[3].split(' ').some((w) => suffixes[w] || /^(?:N|S|W|E|NE|SE|NW|SW)$/.test(w)) ||
    /^(?:[A-Z]|[NESW]{2}) /.test(m[8]) ||
    (m[6] && !/^[A-Z0-9]+(?:-[A-Z0-9]+)*$/.test(m[6])) ||
    /^(?:[A-Z]|[A-Z]+ (?:ST|AVE|RD|BLVD|DR|LN))$/.test(m[8])
  )
    throw Error('Missing or ambiguous Kern site or unit')
  return {
    street_number: m[1],
    street_pre_directional_text: m[2] || null,
    street_name: m[3],
    street_suffix_type: suffixes[m[4]],
    street_post_directional_text: m[5] || null,
    unit_identifier: m[6] || null,
    route_number: null,
    city_name: m[8],
    state_code: 'CA',
    county_name: 'Kern',
    country_code: 'US',
    postal_code: null,
    plus_four_postal_code: null,
  }
}

const url = 'https://assessorapps.kerncounty.com/PropertySearch/Parcels/PropertyDetails.aspx'
const valid = (id) => typeof id === 'string' && /^(?!00000000)\d{8}$/.test(id)
function profile($, id) {
  const rows = []
  $('tr').each((_, tr) => {
    const cells = $(tr)
      .children('td')
      .toArray()
      .map((td) => $(td).text().trim().replace(/\s+/g, ' '))
    if (cells.length) rows.push(cells)
  })
  function one(label, optional = false) {
    const matches = rows.filter((r) => r[0] === label)
    if (!matches.length && optional) return []
    if (matches.length !== 1) throw Error('Missing or duplicate Kern ' + label)
    return matches[0]
  }
  const apn = one('Parcel Num.')[1]?.split(' ')[0]
  const map = $('a[href*="DocViewAssessorMaps.aspx?apn="]'),
    gis = $('a[href*="ParcelSearchByApn"]')
  const [, atn, label, status] = one('ATN')
  if (
    !/^\d{3}-\d{3}-\d{2}-\d$/.test(apn) ||
    !/^\d{3}-\d{3}-\d{2}-\d{2}-\d$/.test(atn) ||
    [apn, atn].some((v) => v.replace(/-/g, '').slice(0, 8) !== id) ||
    status !== 'Active' ||
    label !== 'Status' ||
    map.length !== 1 ||
    gis.length !== 1 ||
    !gis.attr('href').endsWith('&APN=' + id) ||
    map.attr('href') !== '../DocViewPages/DocViewAssessorMaps.aspx?apn=' + id
  )
    throw invalidSourceRecord;
  const addr = one('Site Addr.')
  if (addr.length !== 2) throw Error('Expected a single situs')
  const address = site(addr[1].toUpperCase())
  return { rows, one, address, apn, atn, id }
}

function transfers({ one, rows }) {
  const header = one('Document Number', true)
  if (!header.length) return []
  if (header.join('|') !== 'Document Number|Document Type|Date Recorded')
    throw invalidSourceRecord;
  const start = rows.indexOf(header) + 1,
    end = rows.indexOf(one('Property Characteristics'))
  if (end <= start) throw Error('Missing recorded documents')
  const seen = new Set(),
    result = []
  for (const row of rows.slice(start, end)) {
    const [instrument, type, date] = row
    if (
      row.length !== 3 ||
      !type ||
      !/^\d+$/.test(instrument) ||
      /^0+$/.test(instrument) ||
      seen.has(instrument)
    )
      throw invalidSourceRecord;
    seen.add(instrument)
    const special = {
      'Deed - Quitclaim': 'Quitclaim Deed',
      'Trustee/Foreclosure Deed Upon': "Trustee's Deed",
      'Deed - Grant': 'Grant Deed',
      'Deed - Interspousal Transfer': 'Interspousal Transfer Deed',
    }[type]
    if (type !== 'Deed' && !special) continue
    const parts = /^(\d\d)\/(\d\d)\/((?:18|19|20)\d\d)$/.exec(date)
    if (!parts) throw Error('Missing recording date')
    const iso = [parts[3], parts[1], parts[2]].join('-')
    if (
      !Number.isFinite(Date.parse(iso)) ||
      new Date(iso).toISOString().slice(0, 10) !== iso ||
      Date.parse(iso) > Date.now() ||
      ['1899-12-30', '1900-01-01'].includes(iso)
    )
      throw invalidSourceRecord;
    const deed = { instrument_number: instrument }
    if (special) deed.deed_type = special
    result.push({ deed, type, sale: { ownership_transfer_date: iso } })
  }
  return result.sort((a, b) =>
    b.sale.ownership_transfer_date.localeCompare(a.sale.ownership_transfer_date),
  )
}

function characteristics({ id, one, rows }) {
  const legal = one('Legal', true)[1]
  const property = {
    parcel_identifier: id,
    property_type: 'LandParcel',
    property_legal_description_text: legal && !/^(-+|N\/A|UNKNOWN)$/i.test(legal) ? legal : null,
  }
  const tract = /^TRACT \d+\b/.exec(legal)
  if (tract) property.subdivision = tract[0]
  const use = one('Use Code', true)[1] || ''
  const zone = /\bON ([A-Z0-9-]+) ZONED LAND$/.exec(use)
  if (zone) property.zoning = zone[1]
  const location = { township: null, range: null, section: null, block: null }
  for (const name of ['section', 'township', 'range', 'block', 'lot']) {
    const value = new RegExp('\\b' + name + ' ([A-Z0-9-]+)\\b', 'i').exec(legal)?.[1]
    if (value) location[name] = value
  }
  // A unit heading in the characteristics table is not part of the site address.
  const units = rows.filter((r) => /^Unit \d+$/.test(r[0]))
  const single =
    units.length === 1 &&
    units[0][0] === 'Unit 1' &&
    one('Design', true)[1] === 'Single Family Residence'
  if (single) {
    Object.assign(property, {
      property_type: 'Building',
      property_usage_type: 'Residential',
      number_of_units: 1,
      build_status: 'Improved',
    })
    const year = one('Year Built', true)[1]
    if (/^(18|19|20)\d\d$/.test(year) && Number(year) <= new Date().getUTCFullYear())
      property.property_structure_built_year = Number(year)
    const area = one('Sq. Ft.', true)[1]
    if (
      /^[1-9]\d+$/.test(area) &&
      area === one('First Floor', true)[1] &&
      !one('Second Floor', true).length
    )
      property.livable_floor_area = area
  }
  return { property, location, single }
}
async function mapPreparedRecord({ input, readCapture, writeJson, writeRelationship }) {
  const captures = input.captures.captures,
    req = captures[0]?.request,
    q = req?.multiValueQueryString,
    id = q?.srctext?.[0]
  if (
    !valid(id) ||
    captures.length !== 1 ||
    captures[0].name !== 'details' ||
    req.url !== url ||
    req.method !== 'GET' ||
    Object.keys(q).length !== 2 ||
    q.srctext.length !== 1 ||
    q.srctype?.length !== 1 ||
    q.srctype[0] !== 'apn' ||
    [input.parcel_id, input.parcel?.parcel_identifier, input.captures.request_identifier].some(
      (v) => v != null && v !== id,
    )
  )
    throw invalidSourceRecord;
  const record = profile(cheerio.load(await readCapture('details')), id)
  const { one, rows, address, atn, apn } = record
  const { property, location, single } = characteristics(record)
  const original_url = url + '?srctext=' + id + '&srctype=apn'
  const link = (type, from, to) =>
    writeRelationship({ type, from, to, name: 'rel_' + from + '_to_' + to })
  async function emit(name, value, parent = 'property', relation = parent + '_has_' + name) {
    await writeJson(name, value)
    await link(name.replace(/_\d+$/, '') + '_has_source_http_request', name, 'source_http_request')
    if (parent && name !== 'property') await link(relation, parent, name)
  }
  await writeJson('source_http_request', req)
  await link(
    'source_http_request_has_source_document',
    'source_http_request',
    input.capture_documents.details,
  )
  await emit('property', property)
  await emit('normalized_address', address, 'property', 'property_has_address')
  await emit('location', location)

  await emit('parcel', { parcel_identifier: id })
  const acres = one('Acres', true)[1]
  if (/^\d+(?:\.\d+)?$/.test(acres) && Number(acres) > 0)
    await emit('lot', {
      lot_size_acre: Number(acres),
      lot_area_sqft: Math.round(Number(acres) * 43560),
      lot_type:
        Number(acres) > 0.25 ? 'GreaterThanOneQuarterAcre' : 'LessThanOrEqualToOneQuarterAcre',
      lot_length_feet: null,
      lot_width_feet: null,
      landscaping_features: null,
      view: null,
      fencing_type: null,
      fence_height: null,
      fence_length: null,
      driveway_material: null,
      driveway_condition: null,
      lot_condition_issues: null,
    })
  if (single) {
    const solar = one('Has Solar System', true)[1],
      climate = one('A-C/Heating', true)[1] || ''
    const heat = /Central Heat/i.test(climate) ? 'Central' : null
    const cool = /Central (?:Air|Refrigeration)/i.test(climate) ? 'CentralAir' : null
    if (heat || cool || ['Yes', 'No'].includes(solar)) {
      const utility = {
        cooling_system_type: cool,
        heating_system_type: heat,
        public_utility_type: null,
        sewer_type: null,
        water_source_type: null,
        plumbing_system_type: null,
        plumbing_system_type_other_description: null,
        electrical_panel_capacity: null,
        electrical_wiring_type: null,
        hvac_condensing_unit_present: null,
        electrical_wiring_type_other_description: null,
        solar_panel_type: null,
        solar_panel_type_other_description: null,
        smart_home_features: null,
        smart_home_features_other_description: null,
        hvac_unit_condition: null,
        hvac_unit_issues: null,
      }
      if (['Yes', 'No'].includes(solar)) utility.solar_panel_present = solar === 'Yes'
      await emit('utility', utility)
    }
  }
  await emit('file', { name: 'Kern assessor profile ' + apn + ' ATN ' + atn, original_url })
  for (const [index, { sale, deed }] of transfers(record).entries()) {
    const suffix = index ? '_' + (index + 1) : ''
    await emit('sales_history' + suffix, sale, 'property', 'property_has_sales_history')
    await emit('deed' + suffix, deed, 'sales_history' + suffix, 'sales_history_has_deed')
    await link('deed_has_file', 'deed' + suffix, 'file')
  }
  if (rows.some((r) => /^Current tax roll values/.test(r[0]))) {
    const heading = rows.filter((r) => /^Current tax roll values/.test(r[0]))
    const period = /bills due in December (\d{4}) and April (\d{4})$/.exec(heading[0]?.[0])
    if (heading.length !== 1 || !period || Number(period[1]) + 1 !== Number(period[2]))
      throw Error('Missing or conflicting Kern roll year')
    const tax_year = Number(period[1])
    function money(value) {
      if (!/^\$(?:\d+|\d{1,3}(?:,\d{3})+)(?:\.\d{2})?$/.test(value))
        throw Error('Invalid Kern amount')
      return Math.round(Number(value.slice(1).replace(/,/g, '')) * 100)
    }
    const amount = (label) => money(one(label)[1])
    const land = amount('Land Value'),
      built = amount('Improvement Value') + amount('Other Improvements'),
      exemption = amount('Less Exemption Value'),
      net = amount('Net Total Taxable Value')
    const total = rows.filter((r) => r[0] === 'Total' && r.length === 2)
    if (
      total.length !== 1 ||
      money(total[0][1]) !==
        land + built + amount('Personal Property Value') + amount('Mineral Value') ||
      net + exemption !== money(total[0][1])
    )
      throw invalidSourceRecord;
    const tax = {
      tax_year,
      property_land_amount: land / 100,
      property_building_amount: built / 100,
      property_assessed_value_amount: (net + exemption) / 100,
      property_exemption_amount: exemption / 100,
      property_taxable_value_amount: net / 100,
      county_taxable_value_amount: net / 100,
      period_start_date: null,
      period_end_date: null,
      monthly_tax_amount: null,
    }
    const bill = one('Lien Date Bill', true)
    if (bill.length) {
      const start = rows.indexOf(bill)
      const [header, values, rates, charges, due, first, second, sum] = rows.slice(
        start + 1,
        start + 9,
      )
      if (
        !bill[1]?.startsWith(period[1].slice(2) + '-') ||
        header[0] !== 'Net Billed Value' ||
        money(values[0]) !== net ||
        values[2] !== '1 Year' ||
        !one('Tax Rate Area')[1].startsWith(values[1] + ' ') ||
        rates.join('|') !==
          'General Amount|Special Amount|Special Assessments|General Rate|Special Rate' ||
        !charges.slice(3).every((v) => /^\d+\.\d+$/.test(v)) ||
        charges.length !== 5 ||
        due[2] !== 'Amount' ||
        first[0] !== '1st Installment' ||
        second[0] !== '2nd Installment' ||
        sum[0] !== 'Total' ||
        !first[1].endsWith('/' + period[1]) ||
        !second[1].endsWith('/' + period[2]) ||
        money(first[2]) + money(second[2]) !== money(sum[2]) ||
        charges.slice(0, 3).reduce((s, v) => s + money(v), 0) !== money(sum[2])
      )
        throw invalidSourceRecord;
      tax.yearly_tax_amount = money(sum[2]) / 100
      // Percent of taxable value to mills. Flat assessments stay in the annual total.
      for (let i = 0; i < 2; i++) {
        // The authority rounds monetary line items separately.
        if (Math.abs(money(charges[i]) - (net * Number(charges[i + 3])) / 100) > 1)
          throw Error('Tax rate and billed amount conflict')
      }
      tax.millage_rate = Number(((Number(charges[3]) + Number(charges[4])) * 10).toFixed(6))
    }
    await emit('tax', tax)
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
