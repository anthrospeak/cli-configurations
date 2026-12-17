import { load } from 'cheerio'
const tidy = (s) =>
  String(s ?? '')
    .replace(/\s+/g, ' ')
    .trim()
const upper = (s) => tidy(s).toUpperCase()
function street(line) {
  const tokens = upper(line).replace(/\./g, '').split(' ')
  const street_number = tokens.shift()
  if (
    !/^\d+[A-Z]?$/.test(street_number) ||
    !tokens.length ||
    /\b(APT|STE|UNIT|SUITE)\b|#/.test(upper(line))
  )
    throw Error('Expected an unambiguous street without a unit')
  const dir = (s) => /^(N|S|E|W|NE|NW|SE|SW)$/.test(s)
  const post = dir(tokens[tokens.length - 1]) ? tokens.pop() : null
  const suffixes = {
    STREET: 'ST',
    ROAD: 'RD',
    PLACE: 'PL',
    DRIVE: 'DR',
    TRACE: 'TRCE',
    CIRCLE: 'CIR',
    AVENUE: 'AVE',
    COURT: 'CT',
    LANE: 'LN',
    BOULEVARD: 'BLVD',
    TRAIL: 'TRL',
    PARKWAY: 'PKWY',
    HIGHWAY: 'HWY',
    TERRACE: 'TER',
  }
  const last = tokens[tokens.length - 1]
  const suffix = suffixes[last] || last
  const hasSuffix =
    tokens.length > 1 &&
    /^(ST|RD|PL|DR|TRCE|CIR|AVE|CT|LN|BLVD|TRL|PKWY|HWY|TER|WAY|PT|CV|XING|PASS|RDG|PLZ|WALK|PATH|RUN|SQ|BND|GLN|LOOP|VW|HL|CRK|GRV|MNR|MDW|VLY|PARK|HTS|LNDG|SPGS|LK)$/.test(
      suffix,
    )
  if (hasSuffix) tokens.pop()
  const pre = tokens.length > 1 && dir(tokens[0]) ? tokens.shift() : null
  if (!tokens.length || tokens.some(dir)) throw Error('Ambiguous street direction')
  return {
    street_number,
    street_name: tokens.join(' '),
    street_pre_directional_text: pre,
    street_post_directional_text: post,
    street_suffix_type: hasSuffix ? suffix[0] + suffix.slice(1).toLowerCase() : null,
  }
}

function date(s) {
  const v = tidy(s)
  if (!v) return null
  const numeric = /^(\d{1,2})\/(\d{1,2})\/(\d{4})$/.exec(v)
  const raw = numeric
    ? numeric[3] + '-' + numeric[1].padStart(2, '0') + '-' + numeric[2].padStart(2, '0')
    : v
  if (!/^\d{4}-\d\d-\d\d$/.test(raw) || new Date(raw).toISOString().slice(0, 10) !== raw)
    throw Error('Invalid date')
  return raw
}

async function context({ input, readCapture, writeJson, writeRelationship }) {
  const captures = input.captures.captures
  const req = (n) => captures.find((c) => c.name === n).request
  const data = JSON.parse(await readCapture('gis'))
  const feature = data.features?.[0]
  const row = feature?.attributes
  const id = row?.parcelid
  if (
    !id ||
    data.features.length !== 1 ||
    data.exceededTransferLimit ||
    req('gis').multiValueQueryString.where[0] !== "parcelid='" + id + "'" ||
    (input.parcel && input.parcel.parcel_identifier !== id) ||
    upper(row.siteaddres) !== upper(row.streetno + ' ' + row.streetname) ||
    !row.sitecity ||
    !/^\d{5}$/.test(row.sitezip5)
  )
    throw Error('Conflicting or incomplete Clayton parcel')
  const link = (type, from, to) =>
    writeRelationship({ type, from, to, name: 'rel_' + from + '_to_' + to })
  const source = (n) => 'source_http_request_' + n.replace(/-/g, '_')
  for (const { name, request } of captures) {
    await writeJson(source(name), request)
    const doc = input.capture_documents?.[name]
    if (doc) await link('source_http_request_has_source_document', source(name), doc)
  }
  async function emit(type, name, fields, ...sources) {
    await writeJson(name, fields)
    for (const n of sources) await link(type + '_has_source_http_request', name, source(n))
  }
  const address = {
    ...street(row.siteaddres),
    city_name: upper(row.sitecity),
    postal_code: row.sitezip5,
    plus_four_postal_code: null,
    state_code: 'GA',
    country_code: 'US',
    county_name: 'Clayton',
    route_number: null,
    unit_identifier: null,
  }
  await emit('normalized_address', 'normalized_address', address, 'gis')
  return { emit, link, row, feature, id, req, address, captures }
}

function number(value) {
  const text = tidy(value).replace(/[$,]/g, '')
  if (!text) return null
  if (!/^-?\d*(?:\.\d+)?$/.test(text) || !Number.isFinite(Number(text)))
    throw Error('Invalid county number')
  return Number(text)
}
async function cards(ctx) {
  const c = await context(ctx)
  const { id, req, row, emit, link } = c
  const tables = {}
  let year
  for (const { name: key } of c.captures) {
    const name = key.replace(/-/g, '_')
    if (name === 'gis') continue
    const q = req(key).multiValueQueryString
    const $ = load(await ctx.readCapture(key))
    if (
      q.mode[0] !== name ||
      q.pin[0] !== id ||
      $('#hdXPin').attr('value') !== id ||
      tidy($('h1 td.DataletHeaderTop').first().text()) !== 'PARID: ' + id ||
      upper($('h1 td.DataletHeaderBottom').last().text()) !== upper(row.siteaddres) ||
      upper($('input[name="hdMode"]').attr('value')) !== upper(name)
    )
      throw Error('Wrong parcel, street or card mode for ' + name)
    const cardYear = number($('#hdXTaxYr').attr('value'))
    if (!cardYear || (year && year !== cardYear)) throw Error('Mismatched tax years')
    year = cardYear
    if (!$('div[id^="datalet_div"]').length && !/-- No Data --/.test($('.holder').text()))
      throw Error('Missing parcel tables')
    $('div[id^="datalet_div"]').each((_, div) => {
      const key = $(div).attr('name')
      const rows = []
      $(div)
        .find('table[id] tr')
        .each((_, tr) => {
          const cells = $(tr)
            .children('td')
            .toArray()
            .map((td) => tidy($(td).text()))
          if (cells.some(Boolean)) rows.push(cells)
        })
      if (tables[key]) throw Error('Ambiguous data section ' + key)
      tables[key] = rows
    })
  }
  const fields = (k) => Object.fromEntries(tables[k] || [])
  const rows = (k) => (tables[k] || []).slice(1).filter((a) => !/^Total:?$/i.test(a[0]))
  return { ...c, fields, rows, year }
}

// Only one residence card per parcel is supported. The datalet's permit
// amount is not a fee, and an assessor year is not a permit close date.
async function buildings(c) {
  const { id, emit, link, fields, rows, row } = c
  const home = fields('RESIDENTIAL')
  const permit = fields('PERMITS')
  const issued = rows('PERMITS_SUMMARY')
  const year = number(home['Year Built']),
    area = number(home['Living Area'])
  if (
    home['Card #'] !== '1' ||
    home['% Complete'] !== '100%' ||
    !(area > 0) ||
    !(year > 0 && year <= c.year) ||
    upper(row.landused) !== 'RESIDENTIAL 1 FAMILY'
  )
    throw Error('Expected a completed single-family dwelling')
  const detached = permit['Permit Type'] === 'SINGLE FAMILY DETACHED'
  const property = {
    parcel_identifier: id,
    property_type: 'SingleFamily',
    property_usage_type: 'Residential',
    property_legal_description_text: tidy(row.lot) || null,
    number_of_units: 1,
    build_status: 'Improved',
    property_structure_built_year: year,
    ...(detached ? { structure_form: 'SingleFamilyDetached' } : {}),
  }
  const sources = ['residential', ...(detached ? ['permits_summary'] : [])]
  await emit('property', 'property', property, 'gis', ...sources)
  await emit('parcel', 'parcel', { parcel_identifier: id }, 'gis')

  const records = []
  for (const [num, , when, status] of issued) {
    if (!num || records.some((r) => r.value.permit_number === num)) throw Error('Ambiguous permit')
    const detail = permit['Permit #'] === num ? permit : {}
    if (detail.Address && upper(detail.Address) !== upper(row.siteaddres))
      throw Error('Conflicting permit street')
    const type = upper(detail['Permit Type'])
    const closed = date(detail['Closed Date'])
    const original = type === 'SINGLE FAMILY DETACHED' && closed && Number(closed.slice(0, 4)) === year
    records.push({
      original,
      mode: 'permits_summary',
      value: {
        permit_number: num,
        permit_issue_date: date(when),
        permit_close_date: closed,
        improvement_status: /Closed Permit/i.test(status)
          ? 'Completed'
          : /Cancel/i.test(status)
            ? 'Cancelled'
            : null,
        improvement_type: original
          ? 'ResidentialConstruction'
          : /ROOF/.test(type)
            ? 'Roofing'
            : /POOL/.test(type)
              ? 'PoolSpaInstallation'
              : 'GeneralBuilding',
        ...(original ? { improvement_action: 'New' } : {}),
      },
    })
  }
  if (!records.some((r) => r.original))
    records.unshift({
      original: true,
      mode: 'residential',
      value: {
        improvement_type: 'ResidentialConstruction',
        improvement_status: 'Completed',
        improvement_action: 'New',
      },
    })
  for (const [, desc, , , , , when, , , size] of rows('OBY')) {
    const built = number(when)
    const kind = /RES POOL/.test(desc) ? 'PoolSpaInstallation' : 'GeneralBuilding'
    records.push({
      mode: 'oby',
      description: [desc, when, size && size + ' sq ft'].filter(Boolean).join(', '),
      value: {
        improvement_type: kind,
        improvement_status: built > 0 && built <= c.year ? 'Completed' : null,
      },
    })
  }
  if (records.filter((r) => r.original).length !== 1) throw Error('Ambiguous construction record')
  const main = 'property_improvement_' + records.findIndex((r) => r.original)
  for (const [index, { mode, value, description }] of records.entries()) {
    const name = 'property_improvement_' + index
    await emit(
      'property_improvement',
      name,
      { contractor_type: null, completion_date: null, ...value },
      mode,
    )
    await link('property_has_property_improvement', 'property', name)
    if (name === main) {
      await link('parcel_has_property_improvement', 'parcel', name)
      await link('property_improvement_has_address', name, 'normalized_address')
    }
    if (mode !== 'residential') {
      const label =
        mode === 'oby'
          ? 'assessor miscellaneous improvements, ' + description
          : 'permit ' + value.permit_number
      const file = 'file_' + index
      await emit(
        'file',
        file,
        {
          name: 'Clayton County ' + label,
          original_url:
            c.req(mode.replace(/_/g, '-')).url +
            '?mode=' +
            mode +
            '&UseSearch=no&pin=' +
            encodeURIComponent(id),
        },
        mode,
      )
      await link('property_improvement_has_file', name, file)
    }
  }
  const walls = home['Exterior Walls']?.split(' - ')[1]
  const foundation = home.Foundation?.split(' - ')[1]
  const structure = {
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
    architectural_style_type: upper(row.structype) === 'RANCH' ? 'Ranch' : null,
    attachment_type: detached ? 'Detached' : null,
    number_of_stories: number(home.Stories),
    foundation_type:
      {
        SLAB: 'Slab on Grade',
        'CRAWL SPACE': 'Crawl Space',
        'HALF BASEMENT': 'Partial Basement',
        'FULL BASEMENT': 'Full Basement',
      }[foundation] || null,
    exterior_wall_material_primary: /^BRICK/.test(walls) ? 'Brick' : null,
    // FRAME & BRICK / STONE gives no surface proportions or trim detail.
    exterior_wall_material_secondary: null,
    finished_basement_area: number(home['Finished Basement Area']),
    unfinished_basement_area: number(home['Unfinished Basement Area']),
  }
  await emit('structure', 'structure', structure, 'gis', ...sources)
  const layout = {
    flooring_material_type: null,
    size_square_feet: null,
    has_windows: null,
    window_design_type: null,
    window_material_type: null,
    window_treatment_type: null,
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
    pool_condition: null,
    pool_surface_type: null,
    pool_water_quality: null,
    space_type: 'Building',
    space_type_index: '1',
    building_number: 1,
    built_year: year,
    livable_area_sq_ft: area,
    is_finished: true,
    is_exterior: false,
  }
  await emit('layout', 'layout', layout, 'residential')
  await link('property_improvement_has_structure', main, 'structure')
  await link('property_improvement_has_layout', main, 'layout')
}
export async function handler(ctx) {
  await buildings(await cards(ctx))
}
