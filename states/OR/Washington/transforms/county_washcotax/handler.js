import * as cheerio from 'cheerio'
const base =
  'https://washcotax.co.washington.or.us/Property-Detail/PropertyQuickRefID/'
const urlFor = (id) => base + id + '/PartyQuickRefID'
const tidy = (s) => s.replace(/\s+/g, ' ').trim()
const account = /^R[1-9]\d{4,7}$/
function readPage($, id) {
  const field = (k) => {
    const cell = $('[id$="_WashingtonGuestView_td' + k + '"]')
    if (cell.length !== 1) throw Error('Missing or repeated ' + k)
    return tidy(cell.text())
  }
  if (
    !account.test(id) ||
    field('PropertyID') !== id ||
    $('form#Form').attr('action') !==
      urlFor(id).slice(base.indexOf('/Property-Detail'))
  )
    throw invalidSourceRecord;
  const map = field('GIMapNumber')
  if (
    !/^[0-9][NS][0-9][0-9A-Z]{9}$/.test(map) ||
    field('GIPropertyStatus') !== 'A Active'
  )
    throw Error('Missing map or inactive account')
  const scripts = $('script').text()
  for (const [, v] of scripts.matchAll(/var propnum\s*=\s*"([^"]*)"/g))
    if (v !== id) throw invalidSourceRecord;
  for (const [, v] of scripts.matchAll(
    /replace\(\/\{MapNumber\}\/g,\s*"([^"]*)"/g,
  ))
    if (v !== map) throw Error('Conflicting map')
  if ($('#addressGrid tbody tr').length || tidy($('#addressGrid tbody').text()))
    throw Error('Multiple property addresses')
  const address = field('PropertyAddress').toUpperCase()
  const m =
    /^([1-9]\d*[A-Z]?) (?:(N|S|E|W|NE|NW|SE|SW) )?([A-Z0-9][A-Z0-9 '-]*?) (AVE|BLVD|CIR|CT|DR|HWY|LN|LOOP|PL|PKWY|RD|ST|TER|TRL|WAY)(?: (N|S|E|W|NE|NW|SE|SW))?(?:,? (?:# ?|UNIT |APT |STE |SUITE )([A-Z0-9-]+))?, ([A-Z '-]+), OR (97\d{3})(?:-(\d{4}))?$/.exec(
      address,
    )
  if (
    !m ||
    !/[A-Z]/.test(m[3]) ||
    !/[A-Z]/.test(m[7]) ||
    /^9{5,}$/.test(m[1]) ||
    /\b(UNKNOWN|UNK|NA|NOT AVAILABLE|NOT APPLICABLE|NO SITUS|PENDING|INVALID|UNDETERMINED|NULL|TBD|NOT ASSIGNED|NONE|UNNAMED|NO ADDRESS|REDACTED|WITHHELD|UNASSIGNED|UNAVAILABLE|VACANT|PO BOX|P O BOX|APT|UNIT|SUITE|STE|CONFIDENTIAL|XXX+)\b/.test(
      [m[3], m[6], m[7]].join(' '),
    ) ||
    /^[-0]+$/.test(m[6])
  )
    throw invalidSourceRecord;
  const [
    ,
    street_number,
    pre,
    street_name,
    suffix,
    post,
    unit,
    city,
    postal_code,
    plus,
  ] = m
  const situs = {
    street_number,
    street_name,
    street_pre_directional_text: pre || null,
    street_suffix_type: suffix[0] + suffix.slice(1).toLowerCase(),
    street_post_directional_text: post || null,
    unit_identifier: unit || null,
    city_name: city === 'UNINCORPORATED' ? null : city,
    state_code: 'OR',
    postal_code,
    plus_four_postal_code: plus || null,
    route_number: null,
    country_code: 'US',
    county_name: 'Washington',
  }
  return { field, situs, map }
}
async function mapPreparedRecord({
  input,
  readCapture,
  writeJson,
  writeRelationship,
}) {
  const captures = input.captures.captures
  if (captures.length !== 1 || captures[0].name !== 'assessment')
    throw invalidSourceRecord;
  const req = captures[0].request
  const id = req.url.split('/').at(-2)
  if (
    req.method !== 'GET' ||
    req.url !== urlFor(id) ||
    Object.keys(req.multiValueQueryString || {}).length
  )
    throw invalidSourceRecord;
  const $ = cheerio.load(await readCapture('assessment'))
  const { field, situs, map } = readPage($, id)
  const link = (type, from, to) =>
    writeRelationship({
      type,
      from,
      to,
      name: 'relationship_' + from + '_' + to,
    })
  await writeJson('source_http_request', req)
  if (input.capture_documents?.assessment)
    await link(
      'source_http_request_has_source_document',
      'source_http_request',
      input.capture_documents.assessment,
    )
  async function entity(type, data, key = type) {
    await writeJson(key, data)
    await link(type + '_has_source_http_request', key, 'source_http_request')
    return key
  }
  await entity('normalized_address', situs)
  const cells = (row) =>
    $(row)
      .children('td')
      .toArray()
      .map((td) =>
        tidy($(td).clone().find('.specAsmtModal').remove().end().text()),
      )
  const rows = (selector) =>
    $(selector)
      .toArray()
      .map(cells)
      .filter((r) => r.length)
  const table = (key) => rows('[id$="_WashingtonGuestView_' + key + '"] tr')
  function amount(v) {
    if (!v || v === '-') return null
    if (!/^\$?(?:\d+|\d{1,3}(?:,\d{3})+)(?:\.\d{1,2})?$/.test(v))
      throw Error('Malformed amount ' + v)
    return Number(v.replace(/[$,]/g, ''))
  }
  const expectColumns = (selector, columns) => {
    const actual = $(selector + ' tr.tableHeaders')
      .first()
      .children('th')
      .toArray()
      .map((th) => tidy($(th).text()))
    if (actual.join('|') !== columns)
      throw Error('Unexpected report columns for ' + selector)
  }
  const legal = field('GILegalDescription')
  if (!legal || legal === '-') throw Error('No legal description')
  const improvements = []
  $('.improvementTable').each((_, el) => {
    const i = Number($(el).attr('id').replace('tblImprovementTable', ''))
    const [, , type] = rows('#tblImprovementTable' + i + ' tr')[1]
    const parts = rows('#tblSegments' + i + ' tr')
    for (const [, label, built] of parts) {
      const year = amount(built)
      if (
        year !== null &&
        (!Number.isInteger(year) ||
          year < 1600 ||
          year > new Date().getUTCFullYear() + 1)
      )
        throw invalidSourceRecord;
      improvements.push({ i: i + 1, label, year, type })
    }
  })
  const mains = improvements.filter((x) => / - Main Home$/.test(x.label))
  if (mains.length > 1) throw Error('Multiple principal buildings')
  const home = mains[0]
  const use = field('GIPropertyUse')
  const prop = {
    parcel_identifier: id,
    property_legal_description_text: legal,
    property_type:
      home?.type === 'Manufactured Home'
        ? 'ManufacturedHome'
        : home?.type === 'Single-Family Residence'
          ? 'SingleFamily'
          : home
            ? 'Building'
            : 'LandParcel',
  }
  if (home?.type === 'Manufactured Home')
    prop.structure_form = 'ManufacturedHousing'
  if (home?.type === 'Town House') {
    prop.property_type = 'Townhouse'
    prop.structure_form = 'TownhouseRowhouse'
  }
  if (home?.year) prop.property_structure_built_year = home.year
  if (home || /\bIMPROVED\b/.test(use)) prop.build_status = 'Improved'
  if (/\bFARMLAND\b/.test(use)) prop.property_usage_type = 'Agricultural'
  else if (/\bRESIDENTIAL\b/.test(use) || home)
    prop.property_usage_type = 'Residential'
  else if (/\bCOMMERCIAL\b/.test(use)) prop.property_usage_type = 'Commercial'
  else if (/\bINDUSTRIAL\b/.test(use)) prop.property_usage_type = 'Industrial'
  const subdivision = legal.match(/^([^,]+), (?:LOT|BLOCK) /)?.[1]
  if (subdivision && !/PARTITION PLAT/i.test(subdivision))
    prop.subdivision = subdivision
  const loc = {
    lot: legal.match(/\bLOT ((?:PT )?[\w-]+)(?:,|$)/)?.[1] || null,
    block: legal.match(/\bBLOCK ([\w-]+)(?:,|$)/)?.[1] || null,
    section: null,
    township: null,
    range: null,
  }
  await entity('property', prop)
  await link('property_has_address', 'property', 'normalized_address')
  await entity('location', loc)
  await link('property_has_location', 'property', 'location')
  await entity('file', {
    original_url: req.url,
    name: 'Washington County assessment ' + id + ' (map ' + map + ')',
  })
  await link('property_has_file', 'property', 'file')
  expectColumns(
    '[id$="_tblValueHistoryDataRP"]',
    'YEAR|IMPROVEMENTS|LAND|RMV|SPECIAL USE|ASSESSED VALUE',
  )
  expectColumns(
    '#tblBillsData',
    'TAXYEAR|AD VALOREM|SPECIAL ASMT|TOTAL BILLED|LEVY BALANCE|INTEREST OWING|DATE PAID|TOTAL OWED',
  )
  const byYear = new Map()
  function taxFor(y) {
    if (!/^\d{4}$/.test(y) || Number(y) < 1800) throw Error('Invalid tax year')
    if (!byYear.has(y))
      byYear.set(y, {
        tax_year: Number(y),
        property_building_amount: null,
        monthly_tax_amount: null,
        period_start_date: null,
        period_end_date: null,
      })
    return byYear.get(y)
  }
  for (const row of table('tblValueHistoryDataRP')) {
    const [y, b, l, market, , assessed] = row
    const item = taxFor(y)
    if (
      row.length !== 6 ||
      item.property_market_value_amount != null ||
      [b, l, market, assessed].some((v) => amount(v) == null) ||
      amount(b) + amount(l) !== amount(market)
    )
      throw invalidSourceRecord;
    Object.assign(item, {
      property_building_amount: amount(b),
      property_land_amount: amount(l),
      property_market_value_amount: amount(market),
      property_assessed_value_amount: amount(assessed),
    })
  }
  const headline = tidy($('[id$="_thTotalAssessedValueTitle"]').text()).match(
    /^(\d{4}) Real Market Value$/,
  )
  if (
    !headline ||
    byYear.get(headline[1])?.property_market_value_amount !==
      amount(field('TotalAssessedValue'))
  )
    throw invalidSourceRecord;
  // Pre-2013 summaries show a billed total but zeroes in both component columns.
  const bills = rows('#tblBillsData tr.billsTaxYearRow')
  if (!bills.length) throw Error('Missing annual tax bills')
  for (const row of bills) {
    const [year, base, special, total] = row
    const tax = taxFor(year)
    if (
      row.length !== 8 ||
      tax.yearly_tax_amount != null ||
      amount(total) == null ||
      amount(base) == null ||
      ((Number(year) > 2012 || amount(base) || amount(special)) &&
        Math.abs(amount(base) + (amount(special) ?? 0) - amount(total)) > 0.005)
    )
      throw invalidSourceRecord;
    tax.yearly_tax_amount = amount(total)
  }
  const rateYear = field('GIRateLabel').match(
    /^(\d{4}) Certified Tax Rate$/,
  )?.[1]
  if (rateYear && byYear.has(rateYear) && /^\d+(\.\d+)?$/.test(field('GIRate')))
    byYear.get(rateYear).millage_rate = Number(field('GIRate'))
  for (const [year, tax] of byYear) {
    const key = await entity('tax', tax, 'tax_' + year)
    await link('property_has_tax', 'property', key)
  }
  expectColumns(
    '[id$="_tblSalesHistoryData"]',
    'SALE DATE|SELLER|BUYER|INST #|SALE PRICE|INST TYPE',
  )
  const transfers = []
  const instruments = new Set()
  // An account grouping can carry a combined consideration without an allocation to this parcel.
  const grouped = ['GroupedProperties', 'PropGroupID', 'LinkedProperties'].some(
    (k) => !['', '-'].includes(field(k)),
  )
  for (const r of table('tblSalesHistoryData')) {
    const [date, seller, buyer, instrument, price] = r
    if (r.length !== 6) throw Error('Malformed sales row')
    let iso = null
    if (date && date !== '-') {
      const d = /^(\d\d?)\/(\d\d?)\/(\d{4})$/.exec(date)
      if (!d || Number(d[3]) < 1800) throw Error('Malformed sale date')
      iso = d[3] + '-' + d[1].padStart(2, '0') + '-' + d[2].padStart(2, '0')
      if (
        new Date(iso).toISOString().slice(0, 10) !== iso ||
        iso === '1899-12-30'
      )
        throw invalidSourceRecord;
    }
    const doc = instrument && instrument !== '-' ? instrument : null
    if (doc && instruments.has(doc)) throw Error('Repeated instrument')
    if (doc) instruments.add(doc)
    const data = { ownership_transfer_date: iso }
    const paid = amount(price)
    if (
      paid != null &&
      !grouped &&
      !/\b(?:MULTIPLE|MULTI.?PARCEL|PACKAGE)\b/i.test(r.join(' '))
    )
      data.purchase_price_amount = paid
    transfers.push({ data, seller, buyer, doc })
  }
  transfers.sort((a, b) =>
    (b.data.ownership_transfer_date || '').localeCompare(
      a.data.ownership_transfer_date || '',
    ),
  )
  await entity('parcel', { parcel_identifier: id })
  await link('property_has_parcel', 'property', 'parcel')
  const acreage = legal.match(/\bACRES (\d+(?:\.\d+)?)/)?.[1]
  const total = table('tblLandSegmentsData')
    .find((r) => r[0] === 'TOTALS')?.[2]
    ?.match(/^([\d.]+) acres$/i)?.[1]
  // The segment table sometimes covers only part of the legal acreage. Do not resolve discrepancies by choosing either figure.
  if (
    total &&
    Number(total) > 0 &&
    (!acreage || Number(acreage) === Number(total))
  ) {
    await entity('lot', {
      lot_type: null,
      lot_length_feet: null,
      lot_width_feet: null,
      lot_area_sqft: null,
      landscaping_features: null,
      view: null,
      fencing_type: null,
      fence_height: null,
      fence_length: null,
      driveway_material: null,
      driveway_condition: null,
      lot_condition_issues: null,
      lot_size_acre: Number(total),
    })
    await link('property_has_lot', 'property', 'lot')
  }
  const buildings = improvements.filter((s) =>
    / - (?:Main Home|Farm Implement Shed|Farm Implement Building|Farm Utility Shelter)$/.test(
      s.label,
    ),
  )
  if (
    buildings.length &&
    new Set(buildings.map((b) => b.i)).size === buildings.length &&
    improvements.every(
      (s) => buildings.includes(s) || / - Yard Improvements$/.test(s.label),
    )
  ) {
    await entity('structure', {
      architectural_style_type: null,
      attachment_type: null,
      exterior_wall_material_primary: null,
      exterior_wall_material_secondary: null,
      exterior_wall_condition: null,
      exterior_wall_insulation_type: null,
      flooring_material_primary: null,
      flooring_material_secondary: null,
      subfloor_material: null,
      flooring_condition: null,
      interior_wall_structure_material: null,
      interior_wall_surface_material_primary: null,
      interior_wall_surface_material_secondary: null,
      interior_wall_finish_primary: null,
      interior_wall_finish_secondary: null,
      interior_wall_condition: null,
      roof_covering_material: null,
      roof_underlayment_type: null,
      roof_structure_material: null,
      roof_design_type: null,
      roof_condition: null,
      roof_age_years: null,
      gutters_material: null,
      gutters_condition: null,
      roof_material_type: null,
      foundation_type: null,
      foundation_material: null,
      foundation_waterproofing: null,
      foundation_condition: null,
      ceiling_structure_material: null,
      ceiling_surface_material: null,
      ceiling_insulation_type: null,
      ceiling_height_average: null,
      ceiling_condition: null,
      exterior_door_material: null,
      interior_door_material: null,
      window_frame_material: null,
      window_glazing_type: null,
      window_operation_type: null,
      window_screen_material: null,
      primary_framing_material: null,
      secondary_framing_material: null,
      structural_damage_indicators: null,
      number_of_buildings: buildings.length,
    })
    await link('property_has_structure', 'property', 'structure')
  }
  const names = new Map()
  const title = (s) =>
    s.toLowerCase().replace(/(^|[-' ])[a-z]/g, (c) => c.toUpperCase())
  async function parties(raw) {
    if (
      !raw ||
      /\b(?:TRS|TRUST|TRUSTEE|ESTATE|ET AL|HEIRS|FAMILY TRUST|TRUSTEES)\b/.test(
        raw,
      )
    )
      return []
    const ids = []
    for (const part of raw.split(/ (?:&|AND) /)) {
      if (names.has(part)) {
        ids.push(names.get(part))
        continue
      }
      const seq = names.size + 1
      let key
      if (
        /\b(?:INC|LLC|CORP|COMPANY|LTD|LLP|LP)\.?$/.test(part) &&
        !raw.includes(' & ') &&
        !raw.includes(' AND ')
      ) {
        key = await entity(
          'company',
          { name: part, sunbiz_document_number: null },
          'company_' + seq,
        )
      } else {
        const m =
          /^([A-Z]+(?:[-'][A-Z]+)*), ([A-Z]+(?:[-'][A-Z]+)*)(?: ((?!JR$|SR$|II$|III$)[A-Z]+))?(?: (JR|SR|II|III))?$/.exec(
            part,
          )
        if (!m) continue
        key = await entity(
          'person',
          {
            first_name: title(m[2]),
            last_name: title(m[1]),
            middle_name: m[3] ? title(m[3]) : null,
            suffix_name: ['JR', 'SR'].includes(m[4])
              ? title(m[4]) + '.'
              : m[4] || null,
            prefix_name: null,
            birth_date: null,
            us_citizenship_status: null,
            veteran_status: null,
          },
          'person_' + seq,
        )
      }
      names.set(part, key)
      ids.push(key)
    }
    return ids
  }
  const owners = await parties(field('OIOwnerName'))
  const street = field('PropertyAddress').split(',')[0]
  const mailing = field('OIMailingAddress')
  const cityZip =
    mailing.startsWith(street + ' ') && !situs.unit_identifier
      ? mailing
          .slice(street.length + 1)
          .match(/^([A-Z '-]+), OR (97\d{3})(?:-(\d{4}))?$/)
      : null
  if (
    owners.length &&
    cityZip &&
    !/UNKNOWN|UNINCORPORATED|UNASSIGNED|NONE|NULL|REDACTED/.test(cityZip[1])
  ) {
    const mail = {
      ...situs,
      city_name: cityZip[1],
      postal_code: cityZip[2],
      plus_four_postal_code: cityZip[3] || null,
    }
    delete mail.county_name
    await entity('normalized_address', mail, 'normalized_address_mailing')
    for (const owner of owners)
      await link(
        owner.split('_')[0] + '_has_mailing_address',
        owner,
        'normalized_address_mailing',
      )
  }
  for (const owner of owners)
    await link(owner.split('_')[0] + '_has_property', owner, 'property')
  for (const [i, { data, doc, buyer, seller }] of transfers.entries()) {
    if (
      !doc &&
      !data.ownership_transfer_date &&
      data.purchase_price_amount == null
    )
      continue
    const sale = await entity('sales_history', data, 'sales_history_' + (i + 1))
    await link('property_has_sales_history', 'property', sale)
    if (doc) {
      const deed = await entity(
        'deed',
        { instrument_number: doc },
        'deed_' + (i + 1),
      )
      await link('sales_history_has_deed', sale, deed)
      await link('deed_has_file', deed, 'file')
    }
    for (const who of new Set([
      ...(await parties(buyer)),
      ...(await parties(seller)),
    ]))
      await link('sales_history_has_' + who.split('_')[0], sale, who)
  }
  // Districts appear under General Information. Attach only to that printed year when a corresponding tax row exists.
  const infoYear = field('GITitle').slice(0, 4)
  if (byYear.has(infoYear)) {
    for (const [code, name] of rows('#divTaxingUnits tr')) {
      if (!/^\d+$/.test(code) || !name) continue
      const type =
        {
          CNTY: 'County',
          SCH: 'School District',
          FIRE: 'Fire District',
          COLL: 'Community College District',
          CITY: 'Municipal',
        }[name.split('-')[0]] || null
      const key = await entity(
        'tax_jurisdiction',
        { jurisdiction_name: name, jurisdiction_type: type },
        'tax_jurisdiction_' + code,
      )
      await link('tax_has_tax_jurisdiction', 'tax_' + infoYear, key)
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
