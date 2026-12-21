import * as cheerio from 'cheerio'
const allowed = /^(result|summary|values|taxes|transfer\d+|owner\d+|detail\d+)$/
const clean = (s) =>
  String(s ?? '')
    .replace(/[\s�]+/g, ' ')
    .trim()
function check(value, msg) {
  if (!value) throw Error(msg)
}
function money(s) {
  check(/^\$?(?:\d+|\d{1,3}(?:,\d{3})+)(?:\.\d{1,2})?$/.test(s), 'Invalid amount')
  const n = Number(s.replace(/[$,]/g, ''))
  check(Number.isFinite(n) && n < 1e12, 'Out-of-range amount')
  return n
}
function day(s) {
  const m = /^(\d{1,2})\/(\d{1,2})\/((?:18|19|20)\d{2})$/.exec(s)
  check(m, 'Missing transfer date')
  const iso = m[3] + '-' + m[1].padStart(2, '0') + '-' + m[2].padStart(2, '0')
  check(
    new Date(iso).toISOString().slice(0, 10) === iso && iso !== '1899-12-30' && iso !== '1900-01-01',
    'Invalid sale date',
  )
  return iso
}
function address(line, town, zip, state = 'CO', county = 'Elbert') {
  const street = clean(line).toUpperCase(),
    city = clean(town).toUpperCase()
  const m =
    /^([1-9]\d*[A-Z]?) (?:(N|S|E|W|NW|SW|NE|SE) )?([A-Z0-9][A-Z0-9 '.-]*?) (ST|AVE|RD|DR|PL|CIR|WAY|LN|CT|BLVD|PKWY|TRL|LOOP|TER|PT|HWY|SQ)(?: (N|S|E|W|NW|SW|NE|SE))?(?: (?:APT |UNIT |STE |# ?)([A-Z0-9-]+))?$/.exec(
      street,
    )
  check(
    m &&
      !/\b(?:ST|AVE|RD|DR|LN|CT|WAY|BLVD|TRL|PL) \d/.test(m[3]) &&
      /[A-Z]/.test(m[3]) &&
      /^[A-Z][A-Z '-]+$/.test(city) &&
      /^[A-Z]{2}$/.test(state) &&
      !/\b(?:TBD|UNKNOWN|UNNAMED|NONE|NULL|VACANT|UNASSIGNED|NOT ASSIGNED|NO ADDRESS|NO SITUS|UNDETERMINED|UNSPECIFIED|UNLOCATED|NOT APPLICABLE|PENDING|UNAVAILABLE|NA|N A|NOT AVAILABLE|UNDEFINED|NO LOCATION|UNINCORPORATED|LOT|UNIT|BOX|STE|APT|SUITE|SPACE)\b/.test(
        [m[3], city, m[6]].join(' '),
      ) &&
      (!zip || /^(?!00000)\d{5}(?:-\d{4})?$/.test(zip)),
    'Missing or ambiguous property address',
  )
  return {
    country_code: 'US',
    state_code: state,
    county_name: county || undefined,
    city_name: city,
    street_number: m[1],
    street_pre_directional_text: m[2] || null,
    street_name: m[3],
    street_suffix_type: m[4][0] + m[4].slice(1).toLowerCase(),
    street_post_directional_text: m[5] || null,
    unit_identifier: m[6] || null,
    route_number: null,
    postal_code: zip?.slice(0, 5) || null,
    plus_four_postal_code: zip?.slice(6) || null,
  }
}
function propertyOf(id, legal, zoning) {
  check(legal, 'Missing legal description')
  const property = {
    parcel_identifier: id,
    property_type: 'LandParcel',
    property_legal_description_text: legal,
  }
  if (zoning) property.zoning = zoning
  const sub = /Subdivision:\s*(.+?)(?=\s+(?:Lot|Block|Unit|Tract):|$)/i.exec(legal)
  if (sub) property.subdivision = sub[1]
  const location = {}
  for (const key of ['lot', 'block', 'township', 'range', 'section']) {
    const match = new RegExp('\\b' + key + ':\\s*([0-9A-Z.-]+?)(?=Subdivision:|\\s|$)', 'i').exec(legal)
    location[key] = match?.[1] || null
  }
  return { property, location }
}
function lotOf(acres) {
  check(Number.isFinite(acres) && acres > 0, 'Invalid acreage')
  return {
    lot_size_acre: acres,
    lot_type: acres > 0.25 ? 'GreaterThanOneQuarterAcre' : 'LessThanOrEqualToOneQuarterAcre',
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
  }
}
function grouped(s) {
  return /multiple|multi[- ]?(?:parcel|lot|account)|bulk|assemblage|lots?\s+\w+\s*(?:and|&|,|\/)|\d+\s+(?:parcels|lots|accounts)|includes? (?:other|additional)|part of|combined|package|\b(?:multiple|several)\s+(?:properties|tracts)|\b(?:lots|parcels|tracts)\b|multi[- ]?property/i.test(
    s,
  )
}
async function mapPreparedRecord({ input, readCaptureBytes, writeJson, writeRelationship }) {
  const requests = {},
    pages = {}
  let seq = 0
  const link = (type, from, to) => writeRelationship({ name: 'rel_' + ++seq, type, from, to })
  async function entity(name, data, keys) {
    await writeJson(name, data)
    for (const k of new Set(keys)) {
      check(requests[k], 'Missing evidence ' + k)
      await link(
        name.replace(/_\d+$/, '') + '_has_source_http_request',
        name,
        'source_http_request_' + k,
      )
    }
  }
  function verify(id) {
    for (const value of [
      input.parcel_id,
      input.parcel?.parcel_identifier,
      input.captures.request_identifier,
    ])
      check(value == null || value === id, 'Conflicting parcel identifier')
  }
  for (const { name: k, request: r } of input.captures.captures) {
    check(!requests[k] && allowed.test(k), 'Unexpected capture')
    requests[k] = r
    const bytes = readCaptureBytes(k)
    let body = ''
    for (let i = 0; i < bytes.length; i += 4096) body += String.fromCharCode(...bytes.slice(i, i + 4096))
    check(
      !/jsessionid|csrf|[?&]key=|access_token|AIza|password|sessionid|api_key/i.test(body),
      'Unexpected credentials',
    )
    pages[k] = cheerio.load(body)
    const key = 'source_http_request_' + k
    await writeJson(key, r)
    await link('source_http_request_has_source_document', key, input.capture_documents[k])
  }
  const parties = new Map()
  function party(raw, key, role) {
    const name = clean(raw)
    if (
      !name ||
      /(&|\b(?:TRUST|TTEE|BENEF|AKA|TRUSTEES?|ESTATE|ET AL|LIFE EST|ET UX|AND|DECEASED|UNKNOWN|NONE|PUBLIC TRUSTEE|C\/O)\b)/.test(
        name,
      )
    )
      return
    const company = /\b(?:LLC|INC|LTD|COMPANY|CORP|CORPORATION|BANK NA|BANK|L\.L\.C)\.?$/.test(name)
    const kind = company ? 'company' : 'person'
    const parts = name.replace(/\.$/, '').split(' ')
    const suffix = { JR: 'Jr.', SR: 'Sr.', II: 'II', III: 'III', IV: 'IV' }[parts.at(-1)]
    if (suffix) parts.pop()
    if (
      !company &&
      (parts.length < 2 ||
        parts.length > 3 ||
        parts.some((x) => !/^[A-Z]+(?:[-'][A-Z]+)*$/.test(x)) ||
        /\b(?:BANK|MORTGAGE|MTG|PARTNERS|ASSOCIATION|FEDERAL|SERVICES|HOLDINGS|TR|LLP|LIVING|HOMES|BUILDERS|PROPERTIES|INVESTMENTS|LP|COUNTY)\b/.test(
          name,
        ))
    )
      return
    const title = (s) => s?.toLowerCase().replace(/\b[a-z]/g, (c) => c.toUpperCase()) || null
    const data = company
      ? { name, sunbiz_document_number: null }
      : {
          last_name: title(parts[0]),
          first_name: title(parts[1]),
          middle_name: title(parts[2]),
          suffix_name: suffix || null,
          prefix_name: null,
          birth_date: null,
          us_citizenship_status: null,
          veteran_status: null,
        }
    if (!parties.has(name)) parties.set(name, { kind, data, roles: new Set(), keys: new Set() })
    const p = parties.get(name)
    p.keys.add(key)
    p.roles.add(role)
    return p
  }
  function mailing(line, city, zip, state) {
    if (!/^[A-Z]{2}$/.test(state) || !zip || !city || !line) return
    try {
      return address(line, city, zip, state, null)
    } catch {
      return
    }
  }
  async function emitParties() {
    let index = 0
    for (const { kind, data, keys, roles, mail } of parties.values()) {
      const key = kind + '_' + ++index
      await entity(key, data, keys)
      for (const role of roles) {
        if (role === 'property') await link(kind + '_has_property', key, 'property')
        else await link('sales_history_has_' + kind, role, key)
      }
      if (mail) {
        const mk = 'normalized_address_' + index
        await entity(mk, mail.data, [mail.key])
        await link(kind + '_has_mailing_address', key, mk)
      }
    }
  }
  const base = 'https://services.elbertcounty-co.gov/assessor/taxweb/'
  const q = requests.result
  const id = /^AllTypes=ALL&docTypeTotal=8&ParcelNumberID=([1-9]\d{9})$/.exec(q?.body)?.[1]
  verify(id)
  const $ = pages.result,
    p = pages.summary
  const text = (node) => clean(node.text())
  check(
    id &&
      p &&
      q.method === 'POST' &&
      q.url === base + 'results.jsp' &&
      text($('body')).includes('ParcelNumberID = ' + id + ' Showing 1 result on 1 page'),
    'Wrong parcel search',
  )
  const found = $('a[href^="account.jsp?accountNum="]'),
    account = text(found.first())
  const path = 'account.jsp?accountNum=' + account
  check(
    /^R\d+$/.test(account) &&
      found.toArray().every((e) => $(e).attr('href') === path) &&
      text(found.find('font b')) === id &&
      text(p('#middle h1')) === 'Account: ' + account,
    'Conflicting parcel or account',
  )
  const summary = {}
  p('table.accountSummary strong').each((_, e) => {
    const k = text(p(e))
    if (!k) return
    check(!Object.hasOwn(summary, k), 'Duplicate summary field')
    summary[k] = text(p(e).parent().clone().children().remove().end())
  })
  check(
    summary['Parcel Number'] === id && summary['Situs Address'] && summary.City,
    'Incomplete summary',
  )
  const resultCell = found.find('td').eq(2).clone()
  resultCell.find('br').replaceWith('|')
  const [street, locality, ...extra] = text(resultCell).split('|').map(clean)
  const zip = locality?.slice(summary.City.length).trim()
  check(
    !summary.Unit &&
      !summary['Unit Number'] &&
      (!summary.ZipCode || summary.ZipCode === zip) &&
      (!summary['Zip Code'] || summary['Zip Code'] === zip) &&
      street === summary['Situs Address'] &&
      locality?.startsWith(summary.City) &&
      !extra.length,
    'Situs conflict',
  )
  const addr = address(street, summary.City, zip)
  const legal = summary['Legal Summary']
  const { property, location } = propertyOf(id, legal, summary.Zoning)
  const menu = p('#left a.null')
    .toArray()
    .map((a) => ({
      url: p(a).attr('href'),
      label: text(p(a)),
      section: text(p(a).prevAll('b').first()),
    }))
  const expected = { summary: { url: path, label: 'Account Summary' } }
  function requireList(prefix, items) {
    for (const [i, item] of items.entries()) expected[prefix + i] = item
  }
  expected.values = menu.find((a) => a.label === 'Assessment History')
  expected.taxes = menu.find((a) => a.label === 'Tax History')
  const transfers = menu.filter((a) => a.section === 'Transfers')
  requireList('transfer', transfers)
  const details = menu.filter((a) => a.section === 'Account Detail'),
    owners = menu.filter((a) => a.label === 'Owner Information')
  requireList('detail', details)
  requireList('owner', owners)

  check(Object.keys(requests).length === 1 + Object.keys(expected).length, 'Incomplete account evidence')
  for (const [k, item] of Object.entries(expected)) {
    const r = requests[k],
      params = r?.multiValueQueryString,
      doc = params?.doc?.[0],
      s = pages[k]
    check(
      item &&
        r?.method === 'GET' &&
        r.url === base + 'account.jsp' &&
        params?.accountNum?.length === 1 &&
        params.accountNum[0] === account &&
        text(s('#middle h1')).split(' ')[1] === account,
      'Account detail mismatch ' + k,
    )
    if (k === 'summary') check(Object.keys(params).length === 1, 'Wrong summary')
    else
      check(
        Object.keys(params).length === 2 &&
          params.doc.length === 1 &&
          /^[A-Za-z0-9.]+$/.test(doc) &&
          item.url === path + '&doc=' + doc &&
          s('#left a.null[href="' + item.url + '"]').length === 1,
        'Wrong account document ' + k,
      )
  }
  function fields(doc) {
    const out = {}
    doc('.iDoc .fieldLabel').each((_, e) => {
      const k = text(doc(e)),
        v = text(doc(e).nextAll('.field').first())
      if (!k || !v) return
      check(!out[k] || out[k] === v, 'Ambiguous field ' + k)
      out[k] = v
    })
    return out
  }
  function rows(doc, selector) {
    return doc(selector)
      .toArray()
      .map((tr) =>
        doc(tr)
          .children('td,th')
          .toArray()
          .map((td) => text(doc(td))),
      )
  }
  let files = 0
  async function file(k, title) {
    const key = 'file_' + ++files
    await entity(key, { name: title, original_url: base + expected[k].url }, [k])
    await link('property_has_file', 'property', key)
    return key
  }
  const keys = ['summary']
  await entity('normalized_address', addr, ['result', 'summary'])
  await entity('location', location, keys)
  await entity('parcel', { parcel_identifier: id }, ['result', 'summary'])

  const byType = {}
  for (const [i, d] of details.entries()) {
    const k = 'detail' + i
    check(
      text(pages[k]('#middle h1')) === 'Account: ' + account + ' ' + d.label,
      'Wrong inventory page ' + k,
    )

    if (!['Land', 'Residential', 'Extra Feature', 'Extra Feature Outbuilding'].includes(d.label))
      throw invalidSourceRecord;
    if (d.label.startsWith('Extra Feature')) continue
    check(!byType[d.label], 'Multiple ' + d.label + ' records')
    byType[d.label] = k
    keys.push(k)
  }
  const landKey = byType.Land,
    homeKey = byType.Residential
  check(landKey && homeKey, 'Expected residential inventory and land')
  const land = fields(pages[landKey]),
    home = fields(pages[homeKey])
  for (const row of [land, home]) {
    check(!row.Subdivision || row.Subdivision === property.subdivision, 'Subdivision conflict')
  }
  function matrix(key, heading) {
    const doc = pages[key],
      table = doc('table.sortableDataTable').filter(
        (_, e) => text(doc(e).find('th').first()) === heading,
      )
    check(table.length === 1, 'Missing or duplicate inventory table ' + heading)
    return rows(doc, table.find('tr')).slice(1)
  }
  const landAreas = matrix(landKey, 'Acres'),
    homeAreas = matrix(homeKey, 'Acres')
  const totals = rows(p, p('table.accountSummary caption').parent().find('tr'))
  const l = totals.find((r) => r[0] === 'Land'),
    h = totals.find((r) => r[0] === 'Improvements')
  check(
    landAreas.length === 1 &&
      homeAreas.length === 1 &&
      l &&
      h &&
      totals[0].slice(-3).join() === 'Acres,SQFT,Units' &&
      Number(l[6]) === Number(landAreas[0][0]),
    'Area conflict',
  )
  const lot = lotOf(Number(l[6]))
  if (land.View === 'FRONT RANGE' || land.View === 'MOUNTAIN') lot.view = 'MountainView'
  if (Number(l[7]) > 0 && Number.isInteger(Number(l[7]))) lot.lot_area_sqft = Number(l[7])
  await entity('lot', lot, ['summary', landKey])

  check(
    (!land['Current Use'] || land['Current Use'] === 'RESIDENTIAL') &&
      matrix(landKey, 'Abstract Code')[0][0] === 'SINGLE FAM.RES.-LAND' &&
      matrix(homeKey, 'Abstract Code')[0][0] === 'SINGLE FAM.RES-IMPROVEMTS',
    'Unsupported residential use',
  )
  property.property_usage_type = 'Residential'
  check(
    !home['Manufactured Home'] || ['NO', 'MODULAR'].includes(home['Manufactured Home']),
    'Unsupported building type',
  )
  property.property_type = home['Manufactured Home'] === 'MODULAR' ? 'Modular' : 'SingleFamily'
  for (const [field, key] of [
    ['Year Built', 'property_structure_built_year'],
    ['Effective Year Built', 'property_effective_built_year'],
  ]) {
    if (!home[field]) continue
    check(/^(?:18|19|20)\d{2}$/.test(home[field]), 'Invalid building year')
    property[key] = Number(home[field])
  }
  if (property.property_structure_built_year) property.build_status = 'Improved'
  if (Number(h[7]) > 0 && Number.isInteger(Number(h[7]))) property.total_area = String(Number(h[7]))
  await entity('property', property, keys)
  await link('property_has_parcel', 'property', 'parcel')
  await link('property_has_lot', 'property', 'lot')
  for (const [i, d] of details.entries()) await file('detail' + i, 'Elbert ' + d.label + ' ' + account)
  const structure = {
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
  }
  const extras = details
    .map((d, i) => (d.label === 'Extra Feature' ? fields(pages['detail' + i])['Xfob Code'] : null))
    .filter(Boolean)
  if (
    extras.length === details.length - 2 &&
    extras.every((code) => /^(UTILITY BLDG|EQUIPMENT BUILDING) - /.test(code))
  )
    structure.number_of_buildings = 1 + extras.length
  if (home.Design === 'RANCH') structure.architectural_style_type = 'Ranch'
  if (home['Interior Wall'] === 'DRYWALL') structure.interior_wall_surface_material_primary = 'Drywall'
  if (home.Structure === 'WDFRAME') structure.primary_framing_material = 'Wood Frame'
  if (home['Basement Walkout'] === 'YES') structure.foundation_type = 'Basement with Walkout'
  const exterior = matrix(homeKey, 'Exterior Wall').sort((a, b) => Number(b[1]) - Number(a[1]))
  const materials = { WOODLAP: 'Wood Siding', 'BRK.VNR': 'Brick', STUCCO: 'Stucco' }
  for (const i of [0, 1]) {
    const code = exterior[i]?.[0]
    if (i === 0 && materials[code]) structure.exterior_wall_material_primary = materials[code]
    if (i === 1 && code === 'BRK.VNR' && Number(exterior[i][1]) < 50)
      structure.exterior_wall_material_secondary = 'Brick Accent'
  }
  if (matrix(homeKey, 'Roof Cover')[0]?.[0] === 'CMPSHNG') structure.roof_material_type = 'Composition'
  structure.roof_design_type = { GABLE: 'Gable', HIP: 'Hip', FLAT: 'Flat' }[home['Roof Design']] || null
  await entity(
    'structure',
    structure,
    structure.number_of_buildings ? details.map((_, i) => 'detail' + i) : [homeKey],
  )
  await link('property_has_structure', 'property', 'structure')
  const utility = {
    cooling_system_type: null,
    heating_system_type: null,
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
  for (const k of ['Septics', 'Wells'])
    check(!land[k] || !home[k] || land[k] === home[k], 'Inconsistent ' + k)
  if ((home.Septics || land.Septics) === 'ONE') utility.sewer_type = 'Septic'
  if ((home.Wells || land.Wells) === 'ONE') utility.water_source_type = 'Well'
  if (home.Cooling === 'CEILFAN') utility.cooling_system_type = 'CeilingFans'
  if (home.Cooling === 'CENTRAL') utility.cooling_system_type = 'CentralAir'
  if (home['Heating Fuel'] === 'PROPANE') utility.heating_fuel_type = 'Propane'
  if (home['Heating Fuel'] === 'NATGAS') utility.heating_fuel_type = 'NaturalGas'
  if (matrix(homeKey, 'Heating Type')[0]?.[0] === 'FORCAIR' && utility.heating_fuel_type)
    utility.heating_system_type = 'GasFurnace'
  await entity('utility', utility, [landKey, homeKey])
  await link('property_has_utility', 'property', 'utility')
  // Only individually counted habitable rooms. No assumption about garage or basement finish.
  let room = 0
  for (const [label, type] of [
    ['Bedrooms', 'Bedroom'],
    ['Baths Full', 'Full Bathroom'],
    ['Baths 3 Qtr', 'Three-Quarter Bathroom'],
    ['Half Baths', 'Half Bathroom / Powder Room'],
  ]) {
    const n = Number(home[label] || 0)
    check(Number.isInteger(n) && n >= 0 && n <= 50, 'Invalid room count')
    for (let i = 1; i <= n; i++) {
      const space = {
        space_type: null,
        space_type_index: null,
        flooring_material_type: null,
        size_square_feet: null,
        has_windows: null,
        window_design_type: null,
        window_material_type: null,
        window_treatment_type: null,
        is_finished: null,
        furnished: null,
        paint_condition: null,
        flooring_wear: null,
        clutter_level: null,
        visible_damage: null,
        countertop_material: null,
        cabinet_style: null,
        fixture_finish_quality: null,
        design_style: null,
        natural_light_quality: null,
        decor_elements: null,
        pool_type: null,
        pool_equipment: null,
        spa_type: null,
        safety_features: null,
        view_type: null,
        lighting_features: null,
        condition_issues: null,
        is_exterior: null,
        pool_condition: null,
        pool_surface_type: null,
        pool_water_quality: null,
      }
      Object.assign(space, {
        space_type: type,
        space_type_index: String(i),
        is_exterior: false,
        is_finished: true,
      })
      const key = 'layout_' + ++room
      await entity(key, space, [homeKey])
      await link('property_has_layout', 'property', key)
    }
  }
  const ownerNames = []
  for (const [i, item] of owners.entries()) {
    const key = 'owner' + i,
      owner = fields(pages[key])
    check(
      text(pages[key]('#middle h1')) === 'Account: ' + account + ' Ownership Information' &&
        owner['Owner Name'],
      'Missing owner',
    )
    ownerNames.push(owner['Owner Name'])
    const person = party(owner['Owner Name'], key, 'property')
    const lines = [owner.Address1, owner.Address2].filter(Boolean)
    if (!person || lines.length !== 1 || (owner.Country && owner.Country !== 'US')) continue
    const mail = mailing(lines[0], owner.City, owner.Zip, owner.State)
    if (mail) person.mail = { data: mail, key }
  }
  check(ownerNames.join(', ') === text(found.find('td').eq(1).find('b')), 'Owner list conflict')

  await link('property_has_address', 'property', 'normalized_address')
  await link('property_has_location', 'property', 'location')
  check(
    expected.values.url.endsWith('&doc=AccountValue') && expected.taxes.url.endsWith('&doc=TaxDocument'),
    'Wrong tax documents',
  )
  const [head, ...roll] = rows(pages.values, '.iDoc table.tableHtmlLayout > tbody > tr')
  const years = head.slice(1)
  check(
    head[0] === 'Type' && years.length && new Set(years).size === years.length && roll.length === 10,
    'Invalid value history',
  )
  const [header, ...charges] = rows(pages.taxes, '.iDoc table tr')
  const summaryTaxes = p('table.accountSummary table').filter(
    (_, e) => text(p(e).find('th')) === 'Tax YearTaxes',
  )
  check(
    header.join('|') === 'Tax Year|Taxes' &&
      charges.length &&
      summaryTaxes.length === 1 &&
      JSON.stringify(rows(p, summaryTaxes.find('tr'))) === JSON.stringify([header, ...charges]),
    'Tax summary conflict',
  )
  const current = text(p('table.accountSummary caption'))
  const mills =
    /Mill Levy Total\s*:\s*([\d.]+) Mill Levy School\s*:\s*([\d.]+) Mill Levy Non-School\s*:\s*([\d.]+)/.exec(
      current,
    )
  check(
    mills && Math.abs(Number(mills[1]) - Number(mills[2]) - Number(mills[3])) < 0.0001,
    'Millage conflict',
  )
  const actual =
    /Actual \((\d{4})\)\s*(\$[\d,]+)\s*School Assessed\s*(\$[\d,]+)\s*Primary Assessed\s*(\$[\d,]+)/.exec(
      text(p('.accountSummary')).replace(/\s+/g, ' '),
    )
  check(actual && years[0] === actual[1], 'Invalid current assessment')
  const assessed = new Map()
  for (const [i, year] of years.entries()) {
    check(/^(?:19|20)\d{2}$/.test(year), 'Invalid year')
    function amount(label) {
      const matches = roll.filter((r) => r[0] === label)
      check(matches.length === 1 && matches[0].length === head.length, 'Missing assessment ' + label)
      return money(matches[0][i + 1])
    }
    const market = amount('Total School Actual Value'),
      primary = amount('Total Non-School Assessed Value')
    const building = amount('Improvements'),
      land = amount('Land'),
      school = amount('Total School Assessed Value')
    check(
      market === building + land && amount('Total Non-School Actual Value') <= market,
      'Market value mismatch',
    )
    for (const part of ['School', 'Non-School'])
      check(
        amount('Improvements Assessed ' + part) + amount('Land Assessed ' + part) ===
          amount('Total ' + part + ' Assessed Value'),
        'Assessed components disagree',
      )
    const tax = {
      tax_year: Number(year),
      property_land_amount: land,
      property_building_amount: building,
      property_market_value_amount: market,
      property_assessed_value_amount: primary,
      monthly_tax_amount: null,
      period_start_date: null,
      period_end_date: null,
    }
    // Before the split rates the source repeats market value in the school column.
    if (school !== market) tax.school_taxable_value_amount = school
    if (!i) {
      check(
        money(actual[2]) === market && money(actual[3]) === school && money(actual[4]) === primary,
        'Current assessment mismatch',
      )
      tax.millage_rate = Number(mills[1])
    }
    assessed.set(year, tax)
  }
  const seenYears = new Set()
  for (const [label, amount] of charges) {
    const year = label.replace(/^\*\s*/, '')
    check(assessed.has(year) && !seenYears.has(year), 'Unknown or duplicate tax year')
    seenYears.add(year)
    const n = money(amount)
    // A starred figure is an estimate, not an annual charge.
    if (!label.startsWith('*')) assessed.get(year).yearly_tax_amount = n
  }
  await file('values', 'Elbert assessment history ' + account)
  await file('taxes', 'Elbert tax history ' + account)
  for (const [year, tax] of assessed) {
    const k = 'tax_' + year
    const refs = ['values']
    if (tax.millage_rate != null) refs.push('summary')
    if (tax.yearly_tax_amount != null) refs.push('taxes')
    await entity(k, tax, refs)
    await link('property_has_tax', 'property', k)
  }
  // The assessor also lists notices, affidavits and future interests under Transfers.
  // Preserve those pages, but do not assert present ownership changed on their dates.
  const deedTypes = {
    'JT WARRANTY DEED': 'Joint Tenancy Deed',
    'WARRANTY DEED': 'Warranty Deed',
    'SPECIAL WARRANTY DEED': 'Special Warranty Deed',
    'QUIT CLAIM DEED': 'Quitclaim Deed',
    'QUITCLAIM DEED': 'Quitclaim Deed',
    'PUBLIC TRUSTEES CONFIRMATION DEED': "Trustee's Deed",
    'BARGAIN AND SALE DEED': 'Bargain and Sale Deed',
    'PERSONAL REPRESENTATIVE DEED': 'Personal Representative Deed',
    'PERSONAL REPRESENTATIVES DEED': 'Personal Representative Deed',
    'TRUSTEES DEED': "Trustee's Deed",
  }
  const table = p('table.accountSummary table').filter(
    (_, e) => text(p(e).find('tr').first().find('b')) === 'Sale DateSale PriceDoc Description',
  )
  const transferRows = table.find('tr').slice(1).toArray()
  check(
    table.length === 1 && transfers.length && transfers.length === transferRows.length,
    'Missing transfer rows',
  )
  const sales = [],
    numbers = new Set()
  // The document menu is ordered by reception, the overview by sale date.
  for (const tr of transferRows) {
    const href = p(tr).find('a').first().attr('href')
    const i = transfers.findIndex((a) => a.url === href)
    check(i >= 0, 'Unlinked transfer')
    const key = 'transfer' + i,
      page = pages[key],
      f = fields(page),
      item = transfers[i]
    const cells = p(tr).children('td')
    const [date, price, type] = cells.toArray().map((td) => text(p(td)))
    const no = f['Reception Number']
    check(
      cells.length === 3 &&
        no &&
        /^[A-Z0-9-]+$/.test(no) &&
        no === item.label &&
        !numbers.has(no) &&
        p(tr).find('a').length >= 2 &&
        p(tr)
          .find('a')
          .toArray()
          .every((a) => p(a).attr('href') === item.url) &&
        text(page('#middle h1')) === 'Account: ' + account + ' ' + type &&
        f['Sale Date'] === date &&
        money(price || '0') === money(f['Sale Price'] || '0'),
      'Inconsistent transfer ' + i,
    )
    numbers.add(no)
    const instrument = await file(key, 'Elbert ' + type + ' ' + no)
    const ids = (f['Parcel Number'] || '').split(/[,;\s]+/),
      accounts = (f['Account Number'] || '').split(/[,;\s]+/)
    check(ids.includes(id) && accounts.includes(account), 'Transfer parcel or account mismatch ' + no)
    // JTQ2 has a priced transfer, grantor and grantee, but no expanded deed type.
    if (!Object.hasOwn(deedTypes, type) && type !== 'JTQ2') {
      check(
        /^(?:State?ment Of Authority|NED|NOTICE OF ELECTION.*|CERTIFICATE OF PURCHASE|SUPPLEMENTAL AFFIDAVIT|BENEFICI?ARY DEED|.*DEATH CERTIFICATE.*|AFFIDAVIT.*|RELEASE.*|DEED OF TRUST|.*LIEN.*)$/.test(
          type,
        ),
        'Review transfer type ' + type,
      )
      continue
    }
    const sale = { ownership_transfer_date: day(date) }
    if (
      price &&
      money(price) > 0 &&
      ids.length === 1 &&
      accounts.length === 1 &&
      !grouped(legal + ' ' + (f.Remarks || ''))
    )
      sale.purchase_price_amount = money(price)
    sales.push({ sale, key, no, f, type, instrument, page })
  }
  check(sales.length, 'No supported title transfers')
  sales.sort(
    (a, b) =>
      b.sale.ownership_transfer_date.localeCompare(a.sale.ownership_transfer_date) ||
      b.no.localeCompare(a.no),
  )
  for (const [i, { sale, key, no, f, type, instrument, page }] of sales.entries()) {
    const name = 'sales_history_' + (i + 1)
    await entity(name, sale, ['summary', key])
    await link('property_has_sales_history', 'property', name)
    const deed = { instrument_number: no }
    if (deedTypes[type]) deed.deed_type = deedTypes[type]
    if (f.Book) deed.book = f.Book
    if (f.Page) deed.page = f.Page
    const dk = 'deed_' + (i + 1)
    await entity(dk, deed, [key])
    await link('sales_history_has_deed', name, dk)
    await link('deed_has_file', dk, instrument)
    for (const label of ['Grantor', 'Grantee']) {
      const table = page('table.sortableDataTable').filter((_, e) => text(page(e).find('th')) === label)
      for (const cell of table.find('td').toArray()) party(text(page(cell)), key, name)
    }
  }
  await emitParties()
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
