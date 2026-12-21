import { load } from 'cheerio'
const base = 'https://taxpwa.co.cumberland.nc.us/camapwa/'
const header = '#ctl00_PageHeader1_'
const content = '#ctl00_ContentPlaceHolder1_'
const clean = (s) =>
  String(s ?? '')
    .trim()
    .replace(/\s+/g, ' ')
    .toUpperCase()
const pin = /^\d{4}-\d{2}-\d{4}$/
function one($, selector) {
  const match = $(selector)
  if (match.length !== 1) throw Error('Missing or duplicate ' + selector)
  return match
}
function situs(line) {
  const m =
    /^([1-9]\d{0,6}[A-Z]?) (?:(N|S|E|W|NE|NW|SE|SW) )?([A-Z0-9][A-Z0-9' -]*) (ST|DR|RD|AVE|LN|CT|CIR|BLVD|PL|WAY|TRL|HWY|PKWY|TER|LOOP|RUN|PT|PATH)(?: (N|S|E|W|NE|NW|SE|SW))?(?: (?:APT |UNIT |STE |#)([A-Z0-9-]+))?$/.exec(
      line,
    )
  if (
    !m ||
    !/[A-Z]/.test(m[3]) ||
    /\b(UNKNOWN|UNK|UNASSIGNED|UNNAMED|VACANT|NONE|NULL|N A|NA|NO ADDRESS|NO SITUS|NO SITE|NO NAME|NO STREET|NOT ASSIGNED|NOT AVAILABLE|NOT PROVIDED|NOT APPLICABLE|UNAVAILABLE|UNDETERMINED|UNDEVELOPED|TAX PARCEL|UNADDRESSED|TEMPORARY|UNDESIGNATED|TO BE DETERMINED|VARIOUS|UNDEFINED|TBD|TBA|PENDING|MULTIPLE|ADDRESS|UNIT|APT|STE|SUITE|LOT|BLOCK)\b/.test(
      m[3],
    ) ||
    /^(?:[A-Z]|\d+) /.test(m[3]) ||
    /\b\d+\b/.test(m[3]) ||
    (m[6] && /^(?:0+|NA|UNKNOWN|NONE|NULL|TBD|UNASSIGNED|-+)$/.test(m[6]))
  )
    throw invalidSourceRecord;
  return {
    street_number: m[1],
    street_pre_directional_text: m[2] || null,
    street_name: m[3],
    street_suffix_type: m[4][0] + m[4].slice(1).toLowerCase(),
    street_post_directional_text: m[5] || null,
    unit_identifier: m[6] || null,
    route_number: null,
    city_name: null,
    county_name: 'Cumberland',
    state_code: 'NC',
    country_code: 'US',
    postal_code: null,
    plus_four_postal_code: null,
  }
}
function identify($, id, name, prior) {
  const field = (k) => clean(one($, header + k).text())
  const pk = one($, header + 'hdnParcelPk').attr('value')
  const site = field('LocationAddressLabelInfo')
  const legal = field('PropertyDescriptionLabelInfo')
  const year = field('TaxYear')
  const owner = field('DetailsView1')
  const reid = field('ReidLabelInfo')
  const titles = {
    parcel: 'PROPERTY SUMMARY',
    building: 'BUILDING SUMMARY',
    deeds: 'OWNERSHIP HISTORY',
    land: 'LAND SUMMARY',
  }
  if (
    !pin.test(id) ||
    field('PinLabelInfo') !== id ||
    !/^[1-9]\d*$/.test(pk) ||
    reid !== id.replace(/-/g, '') + '000' ||
    !/^20\d\d$/.test(year) ||
    field('PageTitleLabel') !== titles[name] ||
    !legal ||
    !site ||
    !owner ||
    (prior &&
      (prior.pk !== pk ||
        prior.year !== year ||
        prior.site !== site ||
        prior.legal !== legal ||
        prior.owner !== owner))
  )
    throw invalidSourceRecord;
  const address = situs(site)
  if (
    name === 'building' &&
    (clean(one($, content + 'DetailsView1').text()) !== site ||
      clean(one($, content + 'TotalBldgCard').text()) !== '1')
  )
    throw invalidSourceRecord;
  return { pk, site, legal, year, owner, address }
}
function paths($, pk) {
  const pages = {
    building: ['Buildings', 'BuildingDetails.aspx?PARCELPK=' + pk + '&BldgCardNum=1&SectionNum=1'],
  }
  for (const [name, [tab, path]] of Object.entries(pages)) {
    if (one($, header + tab + 'HyperLink').attr('href') !== path)
      throw Error('Unverified ' + name + ' link')
  }
  return Object.entries(pages).map(([name, [, path]]) => [name, path])
}
const value = ($, key) => clean(one($, content + key).text())
function number(text) {
  if (!/^\$?(?:\d+|\d{1,3}(?:,\d{3})+)(?:\.\d+)?$/.test(text))
    throw Error('Invalid numeric evidence: ' + text)
  return Number(text.replace(/[$,]/g, ''))
}
async function context({ input, readCapture, writeJson, writeRelationship }) {
  const caps = input.captures.captures
  const pages = {}
  let seq = 0
  const link = (type, from, to) => writeRelationship({ type, from, to, name: 'rel_' + ++seq })
  const source = (name) => 'source_http_request_' + name
  const evidence = (type, name, page) => link(type + '_has_source_http_request', name, source(page))
  async function put(type, data, page = 'parcel', name = type) {
    await writeJson(name, data)
    await evidence(type, name, page)
    return name
  }
  const $ = load(await readCapture('parcel'))
  const id = clean(one($, header + 'PinLabelInfo').text())
  const info = identify($, id, 'parcel')
  const expected = [['parcel', 'PropertySummary.aspx?PIN=' + id.replace(/-/g, '')], ...paths($, info.pk)]
  if (
    caps.length !== expected.length ||
    [input.captures.request_identifier, input.parcel?.parcel_identifier].some(
      (v) => v != null && v !== id,
    )
  )
    throw invalidSourceRecord;
  for (const [name, path] of expected) {
    const [url, query] = path.split('?')
    const req = caps.find((c) => c.name === name)?.request
    const parts = query.split('&')
    const params = req?.multiValueQueryString
    if (
      req?.method !== 'GET' ||
      req.url !== base + url ||
      !params ||
      Object.keys(params).length !== parts.length ||
      parts.some((pair) => {
        const [k, v] = pair.split('=')
        return !Array.isArray(params[k]) || params[k].length !== 1 || params[k][0] !== v
      })
    )
      throw Error('Unexpected parcel request ' + name)
    const doc = name === 'parcel' ? $ : load(await readCapture(name))
    identify(doc, id, name, info)
    pages[name] = doc
    await writeJson(source(name), req)
    await link('source_http_request_has_source_document', source(name), input.capture_documents[name])
    await put(
      'file',
      {
        name: 'Cumberland County ' + clean(one(doc, header + 'PageTitleLabel').text()) + ' ' + id,
        original_url: base + path,
      },
      name,
      'file_' + name,
    )
  }
  // The administrative City field identifies the municipality. The postal locality
  // in the owner's mailing block is not part of Location Address.
  const admin = (i) => value($, 'DetailsView5_Label' + i)
  const city = admin(3)
  if (city && !/^(NONE|COUNTY|UNINCORPORATED|N\/A|UNKNOWN)$/.test(city))
    info.address.municipality_name = city
  await put('normalized_address', info.address)

  const { legal } = info
  const block = /(?:^| )BL:([A-Z0-9-]+)/.exec(legal)?.[1] || null
  const lot = /(?:^| )LO:([A-Z0-9-]+)/.exec(legal)?.[1] || null
  if (lot || block) {
    await put('location', { lot, block, township: null, section: null, range: null })
  }
  const buildings = number(value($, 'DetailsView7_totalBldgsLbl'))
  const property = {
    parcel_identifier: id,
    property_legal_description_text: legal,
    property_type: buildings ? 'Building' : 'LandParcel',
  }
  if (/^R\d+-RES$/.test(admin(6))) property.property_usage_type = 'Residential'
  const subdivision = /^([^:]+) LO:/.exec(legal)?.[1]
  if (subdivision) property.subdivision = subdivision
  const units = number(value($, 'DetailsView7_Label100'))
  if (units > 0) property.number_of_units = units
  async function saveProperty() {
    await put('property', property)
    await link('property_has_address', 'property', 'normalized_address')
    if (lot || block) await link('property_has_location', 'property', 'location')
    for (const name of Object.keys(pages)) await link('property_has_file', 'property', 'file_' + name)
  }
  return { $, pages, admin, info, id, buildings, property, link, evidence, put, saveProperty }
}

function building(ctx) {
  const {
    $,
    pages: { building: b },
    property,
    info,
  } = ctx
  const field = (i) => value(b, 'DetailsView3_Label' + i)
  const total = (k) => number(value($, 'DetailsView8_' + k))
  // Several spans in this table share the same HTML id. Use the printed row labels.
  function amount(label) {
    const matches = one(b, content + 'DetailsView7')
      .find('tr')
      .toArray()
      .filter((row) => clean(b(row).children('td').first().text()) === label)
    if (matches.length !== 1) throw Error('Invalid building field ' + label)
    return number(b(matches[0]).children('td').last().text().trim())
  }
  const year = number(value(b, 'DetailsView4_Label1'))
  const effective = number(value(b, 'DetailsView5_Label1'))
  const size = number(field(3))
  const assessed = number(value(b, 'lblTotalValueAssessed'))
  const land = number(value(b, 'lblLandValueAssessed'))
  const building = amount('BUILDING VALUE')
  const misc = value($, 'DetailsView8_TotalOutBldgValueAssessed')
  if (
    ctx.buildings !== 1 ||
    !/^R\d+-/.test(field(1)) ||
    field(1) !== value(b, 'DetailsView2') ||
    amount('PERCENTAGE COMPLETE') !== 100 ||
    !size ||
    size !== number(value($, 'DetailsView7_Label4')) ||
    ![year, effective].every((v) => Number.isInteger(v) && v > 1753 && v <= Number(info.year) + 1) ||
    building !== total('TotalBldgValueAssessed') ||
    building + (misc ? number(misc) : 0) !== amount('TOTAL IMPROVEMENT VALUE') ||
    land !== total('TotalLandValueAssessed') ||
    assessed !==
      number(clean(one($, '[id^="ctl00_ContentPlaceHolder1_DetailsView8_TotalAppraisedValue"]').text()))
  )
    throw invalidSourceRecord;
  property.property_structure_built_year = year
  property.property_effective_built_year = effective
  property.build_status = 'Improved'
  if (field(1) === 'R1-SINGLE-FAMILY-RES' && !property.number_of_units) property.number_of_units = 1
  if (field(1) === 'R5-TOWNHOUSE') property.structure_form = 'TownhouseRowhouse'
  const tax = {
    tax_year: Number(info.year),
    property_assessed_value_amount: assessed,
    property_land_amount: land,
    property_building_amount: building,
    property_taxable_value_amount: number(value($, 'DetailsView10_txtTotalPropValue')),
    building_depreciated_value_amount: amount('TOTAL DEPRECIATED VALUE'),
    building_replacement_cost_amount: amount('TOTAL ADJUSTED REPLACEMENT COST NEW'),
    monthly_tax_amount: null,
    period_start_date: null,
    period_end_date: null,
  }
  return { field, size, year, tax }
}
async function assessment(ctx, tax) {
  const { put, link, evidence, property } = ctx
  await ctx.saveProperty()
  await evidence('property', 'property', 'building')
  await put('tax', tax)
  await evidence('tax', 'tax', 'building')
  await link('property_has_tax', 'property', 'tax')
}

async function mapPreparedRecord(helpers) {
  const ctx = await context(helpers)
  const { tax } = building(ctx)
  await assessment(ctx, tax)
  const { put, link } = ctx
  for (const page of ['parcel', 'building']) await link('tax_has_file', 'tax', 'file_' + page)
  await put('tax_authority', {
    authority_name: 'Cumberland County',
    authority_category: 'County',
    authority_account_identifier: null,
  })
  await link('property_has_tax_authority', 'property', 'tax_authority')
  await link('tax_has_authority', 'tax', 'tax_authority')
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
  // Other consumers use these captures from the same unchanged source archive.
  const other = new Set(["deeds","land"])
  const captures = archive.captures.filter(capture => !other.has(capture.name))
  if (!captures.length) return context.reject('MISSING_REQUIRED_CAPTURE')
  const input = { ...context.input, captures: { ...archive, captures } }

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
