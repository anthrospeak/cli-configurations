const clean = (v) =>
  String(v ?? '')
    .trim()
    .replace(/\s+/g, ' ')
const upper = (v) => clean(v).toUpperCase()
function address(line, extra, city, postal, state = 'FL') {
  const road = upper(line).match(
    /^([1-9]\d*) (?:(N|S|E|W|NE|NW|SE|SW) )?(COUNTY|STATE|US) (RD|HWY) (\d+[A-Z]?)$/,
  )
  const m =
    road ||
    upper(line)
      .replace(/\./g, '')
      .match(
        /^([1-9]\d*[A-Z]?) (?:(N|S|E|W|NE|NW|SE|SW) )?([A-Z0-9 '-]+?) (ST|RD|DR|LN|AVE?|TRL|CT|PL|WAY|CIR|TER|BLVD|PKWY|PARK|RDG|HTS|CRES|VW|LOOP|RUN|CV|PT|PASS|XING|TRCE|BND|WALK|HWY|PATH|GLN|LNDG|SQ|PLZ|ROW)(?: (N|S|E|W|NE|NW|SE|SW))?(?: (?:APT |UNIT |STE |SUITE |# ?)([A-Z0-9]+(?:-[A-Z0-9]+)*))?$/,
      )
  const unit = upper(extra).match(/^(?:APT |UNIT |STE |SUITE |# ?)([A-Z0-9]+(?:-[A-Z0-9]+)*)$/)?.[1]
  const placeholder =
    /\b(?:N\/?A|UNK(?:NOWN)?|TBD|UNAVAILABLE|UNASSIGNED|UNNAMED|NONE|NULL|REDACTED|PRIVATE|MISSING|NOT APPLICABLE|TBA|CONFIDENTIAL|EXEMPT|WITHHELD|VACANT|NO ADDRESS|NOT ASSIGNED|NO SITUS|X{2,})\b/
  if (
    !m ||
    /^(?:0+|NONE|NA|TBD|UNKNOWN|BLDG|APT|UNIT|SUITE|STE)$/.test(m[6] || unit || '') ||
    /\b(?:BLK|BLOCK|OFF|OR|AND|UNDEFINED|NO ADDRESS|PO BOX|MULTIPLE|UNDETERMINED|UNASSIGNED|NOT AVAILABLE|ADDRESS PENDING|NO NAME|NO STREET|NOT KNOWN|NO SITUS|MASKED|INVALID|NO LOCATION|NOT PROVIDED|PENDING|TO BE DETERMINED|UNDEVELOPED|RESTRICTED|NOT DISCLOSED|NOT LISTED|NO RECORD|UNDISCLOSED|UNLISTED)\b/.test(
      upper([line, extra, city].join(' ')),
    ) ||
    /^(?:ADDRESS|UNKNOWN STREET|NO SITE|NA|TBA|MISSING|TO BE ASSIGNED|NO CITY|TEST|NOT APPLICABLE|NONAME)$/.test(
      m[3],
    ) ||
    /^(?:NA|TBA|NO CITY|NO NAME|TEST|NOT APPLICABLE|MISSING)$/.test(upper(city)) ||
    / (?:ST|RD|DR|AVE|CT|LN|WAY|BLVD|PL) [0-9]+ /.test(m[3] + ' ') ||
    !/[A-Z]/.test(m[3]) ||
    /\b(?:N|E|W|S|NW|NE|SW|SE)\b/.test(m[3]) ||
    /\b(?:UNIT|APT|STE|SUITE)\b/.test(m[3]) ||
    !/^([A-Z][A-Z '-]+)$/.test(upper(city)) ||
    /^(?:NOT AVAILABLE|NOT PROVIDED|MASKED|INVALID|UNDETERMINED)$/.test(upper(city)) ||
    placeholder.test(upper([line, extra, city].join(' '))) ||
    !(state === 'FL' ? /^3[2-4]\d{3}$/ : /^(?!00000)\d{5}$/).test(clean(postal)) ||
    (clean(extra) && !unit)
  )
    throw invalidSourceRecord;
  if (m[6] && unit && m[6] !== unit) throw invalidSourceRecord;
  const suffix = m[4] === 'AV' ? 'AVE' : m[4]
  return {
    street_number: m[1],
    street_pre_directional_text: m[2] || null,
    street_name: m[3],
    street_suffix_type: suffix[0] + suffix.slice(1).toLowerCase(),
    street_post_directional_text: road ? null : m[5] || null,
    unit_identifier: m[6] || unit || null,
    route_number: road ? road[5] : null,
    city_name: upper(city),
    postal_code: clean(postal),
    plus_four_postal_code: null,
    state_code: state,
    country_code: 'US',
  }
}

const service = 'https://parcelview.srcpa.gov/'
function parcel(data, id) {
  const p = data.parcelInformation
  if (
    typeof id !== 'string' ||
    !/^\d{2}-\d[NS]-\d\d-[A-Z0-9]{4}-[A-Z0-9]{5}-[A-Z0-9]{4}$/.test(id) ||
    data.empty !== false ||
    data.parcelStatus !== false ||
    data.parentWebsite !== 'https://srcpa.gov' ||
    p?.number !== id ||
    p.sectionTownshipRange !== id.slice(0, 8)
  )
    throw invalidSourceRecord;
  const m = upper(p.situs).match(/^([^,]+), ([^,]+), (325\d\d)(?:-(\d{4}))?$/)
  if (!m) throw Error('Missing unambiguous situs')
  const site = {
    ...address(m[1], '', m[2], m[3]),
    county_name: 'Santa Rosa',
    plus_four_postal_code: m[4] || null,
  }
  const legal = upper(p.legalDescription)
  const condo =
    data.condoInfo ||
    /\(0004\d\d\)/.test(p.propertyUsage) ||
    /CONDOMINIUM|\bCONDO\b/.test(upper(p.propertyUsage))
  const unit = legal.match(/^(?:CONDO(?:MINIUM)? )?UNIT (?:NO\.? )?#?([A-Z0-9-]+)\b/)?.[1]
  if (
    condo &&
    [...legal.matchAll(/\bUNIT (?:NO\.? )?#?([A-Z0-9-]+)\b/g)].some(
      (m) => m[1] !== site.unit_identifier,
    )
  )
    throw invalidSourceRecord;
  if ((condo && !site.unit_identifier) || (unit && unit !== site.unit_identifier))
    throw invalidSourceRecord;
  return site
}
async function mapPreparedRecord({ input, readCapture, writeJson, writeRelationship }) {
  const cap = input.captures,
    req = cap.captures[0]?.request,
    q = req?.multiValueQueryString
  const data = JSON.parse(await readCapture('parcel')),
    p = data.parcelInformation,
    id = p?.number
  const site = parcel(data, id)
  if (
    (cap.request_identifier != null && cap.request_identifier !== id) ||
    cap.captures.length !== 1 ||
    cap.captures[0].name !== 'parcel' ||
    Object.keys(req || {})
      .sort()
      .join() !== 'method,multiValueQueryString,url' ||
    req.url !== service.slice(0, -1) ||
    req.method !== 'GET' ||
    Object.keys(q || {}).length !== 2 ||
    JSON.stringify(q.parcel) !== JSON.stringify([id]) ||
    JSON.stringify(q._data) !== '["routes/_index"]' ||
    cap.sourceUrl !== service + '?parcel=' + id + '&_data=routes%2F_index'
  )
    throw invalidSourceRecord;
  const link = (type, from, to) =>
    writeRelationship({ type, from, to, name: 'rel_' + from + '_to_' + to })
  const emit = async (type, value, name = type) => {
    await writeJson(name, value)
    await link(type + '_has_source_http_request', name, 'source_http_request')
  }
  await writeJson('source_http_request', req)
  await link(
    'source_http_request_has_source_document',
    'source_http_request',
    input.capture_documents.parcel,
  )
  await emit('normalized_address', site)
  const buildings = data.buildings.units,
    b = buildings.length === 1 ? buildings[0] : null
  const legal = clean(p.legalDescription) || null
  const use = upper(p.propertyUsage),
    code = use.match(/\(0(\d{3})\d\d\)$/)?.[1]
  const types = {
    '000': 'VacantLand',
    '001': 'SingleFamily',
    '002': 'MobileHome',
    '003': 'MultipleFamily',
    '004': 'Condominium',
    '005': 'Cooperative',
    '006': 'Retirement',
    '007': 'MiscellaneousResidential',
    '008': 'MultipleFamily',
    '009': 'ResidentialCommonElementsAreas',
  }
  const type = /^TOWNHOUSE/.test(use) ? 'Townhouse' : types[code] || 'LandParcel'
  const yr = (n) => (Number.isInteger(n) && n >= 1700 && n <= 2100 ? n : undefined)
  const units = b?.units > 0 && Number.isInteger(b.units) ? b.units : undefined
  const area = (n) => (Number.isInteger(n) && n >= 10 ? String(n) : undefined)
  const zones = [...new Set(data.zonings.map((z) => clean(z.code)).filter(Boolean))]
  await emit('property', {
    parcel_identifier: id,
    property_type: type,
    property_legal_description_text: legal,
    property_usage_type: types[code]
      ? 'Residential'
      : /^0[123]/.test(code)
        ? 'Commercial'
        : /^04/.test(code)
          ? 'Industrial'
          : /^0[56]/.test(code)
            ? 'Agricultural'
            : undefined,
    subdivision: clean(p.subdivision?.description) || undefined,
    zoning: zones.join(', ') || undefined,
    property_structure_built_year: yr(b?.yearBuilt.actual),
    property_effective_built_year: yr(b?.yearBuilt.effective),
    structure_form:
      type === 'MobileHome' ? 'MobileHome' : type === 'Townhouse' ? 'TownhouseRowhouse' : undefined,
    ownership_estate_type:
      code === '004' ? 'Condominium' : code === '005' ? 'Cooperative' : undefined,
    number_of_units: units,
    number_of_units_type: [undefined, 'One', 'Two', 'Three', 'Four'][units],
    build_status: buildings.length ? 'Improved' : /^VACANT/.test(use) ? 'VacantLand' : undefined,
    total_area: area(b?.squareFeet.actual),
    area_under_air: area(b?.squareFeet.heated),
  })
  await link('property_has_address', 'property', 'normalized_address')
  const [section, township, range] = p.sectionTownshipRange.split('-')
  const platted =
    legal &&
    !/\b(?:COM|COMM|THN|THENCE|LOTS|PORTION)\b|\bLOT .+\bLOT (?:\d|[A-Z]\b)|\bLOT \w+ (?:AND|&|TO) \d/.test(
      legal,
    ) &&
    legal.match(/\bLOT ([A-Z0-9-]+)(?: (?:BLK|BLOCK) ([A-Z0-9-]+))?\b/)
  await emit('location', {
    section,
    township,
    range,
    lot: platted?.[1] || null,
    block: platted?.[2] || null,
  })
  await link('property_has_location', 'property', 'location')
  await emit('file', {
    name: 'Santa Rosa County Property Appraiser ' + id,
    original_url: cap.sourceUrl,
  })
  await link('property_has_file', 'property', 'file')
  const people = new Map()
  function parties(raw) {
    const text = upper(raw).replace(/(?: ET AL| &)$/, '')
    if (/^[A-Z ]+ BANK (?:FA|NA)$/.test(text)) return [{ name: text, sunbiz_document_number: null }]
    if (
      !text ||
      /\b(?:TRUST(?:EE|EES)?|TR|ET AL|ESTATE|DECEASED|HEIRS|EST|SECRETARY|COURT|CLERK|CUSTODIAN|HOUSING AUTHORITY|BANK|GOVERNMENT|UNKNOWN|CONFIDENTIAL|REDACTED|RESERVED|UNAVAILABLE|COUNTY|DEPARTMENT|HABITAT|FAMILY|FOUNDATION|ASSOCIATION|SCHOOL|CHURCH)\b|[*/]|[&]$/.test(
        text,
      )
    )
      return []
    if (/\b(?:LLC|INC|CORP|CORPORATION|LTD|LLP|LP)\.?$/.test(text))
      return [{ name: text, sunbiz_document_number: null }]
    if (
      /\b(?:LLC|INC|CORP|CORPORATION|LTD|LP|COMPANY|HOLDINGS|CO|PROPERTIES|HOMES|BUILDERS|SERVICES|MORTGAGE|CONSTRUCTION|REALTY|CAPITAL|AND|ENTERPRISES)\b/.test(
        text,
      )
    )
      return []
    const proper = (s) => (s ? s.toLowerCase().replace(/\b[a-z]/g, (c) => c.toUpperCase()) : null)
    const result = []
    for (const piece of text.split(' & ')) {
      const m = piece.match(/^([A-Z'-]{2,}) ([A-Z'-]{2,})(?: ([A-Z'-]+))?(?: (JR|SR|II|III|IV))?$/)
      if (
        !m ||
        /^(?:UNKNOWN|NONE|TEST|NOMINEE|TRUSTEES|UNASSIGNED|FEDERAL|SECRETARY|AMERICA|CITY|ENTITY|FLORIDA)$/.test(
          m[1],
        )
      )
        continue
      if (/^(JR|SR|II|III|IV)$/.test(m[3]) && !m[4]) {
        m[4] = m[3]
        m[3] = null
      }
      result.push({
        first_name: proper(m[2]),
        last_name: proper(m[1]),
        middle_name: proper(m[3]),
        suffix_name: { JR: 'Jr.', SR: 'Sr.' }[m[4]] || m[4] || null,
        prefix_name: null,
        birth_date: null,
        us_citizenship_status: null,
        veteran_status: null,
      })
    }
    return result
  }
  async function personOrCompany(party) {
    const key = JSON.stringify(party)
    if (!people.has(key)) {
      const kind = party.name ? 'company' : 'person',
        name = kind + '_' + people.size
      await emit(kind, party, name)
      people.set(key, { kind, name })
    }
    return people.get(key)
  }
  const owner = data.ownerInformation
  const names = parties([owner?.name, owner?.additionalName].filter(Boolean).join(' '))
  let mailing
  if (
    names.length &&
    /^[A-Z]{2}$/.test(owner.state) &&
    (!owner.country || /^US(A)?$/.test(owner.country))
  ) {
    try {
      mailing = address(owner.address1, owner.address2, owner.city, owner.zip5, owner.state)
    } catch {
      /* Unparsed mail stays in the record. */
    }
    if (mailing) {
      if (/^\d{4}$/.test(owner.zip4) && owner.zip4 !== '0000')
        mailing.plus_four_postal_code = owner.zip4
      await emit('normalized_address', mailing, 'normalized_address_mail')
    }
  }
  for (const party of names) {
    const { name, kind } = await personOrCompany(party)
    await link(kind + '_has_property', name, 'property')
    if (mailing) await link(kind + '_has_mailing_address', name, 'normalized_address_mail')
  }
  await emit('parcel', { parcel_identifier: id })
  await link('property_has_parcel', 'property', 'parcel')
  const seg = data.land.segments.length === 1 ? data.land.segments[0] : null
  const feet = (n) => (Number.isInteger(n) && n > 0 ? n : null)
  if (p.acreage > 0 || seg?.frontage > 0 || seg?.depthAmount > 0) {
    const lot = {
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
    }
    lot.lot_size_acre = p.acreage > 0 ? p.acreage : null
    lot.lot_area_sqft = p.acreage > 0 ? feet(Math.round(p.acreage * 43560)) : null
    lot.lot_length_feet = feet(seg?.frontage)
    lot.lot_width_feet = feet(seg?.depthAmount)
    await emit('lot', lot)
    await link('property_has_lot', 'property', 'lot')
  }
  if (buildings.length) {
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
    structure.number_of_buildings = new Set(buildings.map((x) => x.buildingKey)).size
    if (b?.stories > 0) structure.number_of_stories = b.stories
    function component(label, map, index = 0) {
      const rows = data.buildings.components
        .filter(
          (x) =>
            x.buildingKey === b?.buildingKey &&
            upper(x.category.description) === label &&
            x.percentage > 0,
        )
        .sort((a, b) => b.percentage - a.percentage)
      if (
        !rows[index] ||
        rows.filter((r) => r.percentage === rows[index].percentage).length > 1 ||
        rows.reduce((a, r) => a + r.percentage, 0) !== 100
      )
        return null
      return map[upper(rows[index].description)] || null
    }
    for (const [i, rank] of ['primary', 'secondary'].entries()) {
      if (i === 0)
        structure[rank + '_framing_material'] = component(
          'FRAME',
          {
            'WOOD FRAME': 'Wood Frame',
            'STEEL FRAME': 'Steel Frame',
            MASONRY: 'Masonry',
            'CONCRETE BLOCK': 'Concrete Block',
          },
          i,
        )
      if (i === 0)
        structure['exterior_wall_material_' + rank] = component(
          'EXTERIOR WALL',
          {
            BRICK: 'Brick',
            'VINYL SIDING': 'Vinyl Siding',
            'WOOD SIDING': 'Wood Siding',
            'HARDI-PLANK': 'Fiber Cement Siding',
            STUCCO: 'Stucco',
            'CONCRETE BLOCK': 'Concrete Block',
          },
          i,
        )
      if (i === 0)
        structure['interior_wall_surface_material_' + rank] = component(
          'INTERIOR WALL',
          { DRYWALL: 'Drywall', PLASTER: 'Plaster', 'WOOD PANELING': 'Wood Paneling' },
          i,
        )
      structure['flooring_material_' + rank] = component(
        'FLOOR',
        {
          CARPET: 'Carpet',
          'LVP-LUXURY VINYL PLANK': 'Luxury Vinyl Plank',
          LAMINATE: 'Laminate',
          'CERAMIC TILE': 'Ceramic Tile',
        },
        i,
      )
    }
    structure.roof_material_type = component('ROOF COVER', {
      'METAL OVER DECKING': 'Metal',
      METAL: 'Metal',
      'ASPHALT SHINGLE': 'Shingle',
      'TIMBERLINE SHINGLE': 'Shingle',
      TILE: 'Tile',
    })
    structure.roof_design_type = component('ROOF STRUCTURE', {
      GABLE: 'Gable',
      HIP: 'Hip',
      FLAT: 'Flat',
      MANSARD: 'Mansard',
    })
    structure.foundation_type = component('FOUNDATION', {
      'SLAB ON GRADE': 'Slab on Grade',
      'CRAWL SPACE': 'Crawl Space',
    })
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
    utility.cooling_system_type = component('AIR CONDITIONING', {
      CENTRAL: 'CentralAir',
      WINDOW: 'WindowAirConditioner',
    })
    utility.heating_system_type = component('HEATING', {
      'HEAT PUMP': 'HeatPump',
      CENTRAL: 'Central',
      BASEBOARD: 'Baseboard',
    })
    if (b?.plumbing > 0 && Number.isInteger(b.plumbing)) utility.plumbing_fixture_count = b.plumbing
    // Read enclosed sketch paths, returning to the parent origin after each nested path.
    // Each slash-delimited direction pair is a single diagonal. Use only reconciled areas.
    function areas(traverse) {
      const stack = [],
        result = []
      for (const t of traverse
        .replace(/\s/g, '')
        .match(/[A-Z0-9]{3}\d{4}=|PTR=|\/[NS]\d+[EW]\d+\/|[NESW]\d+|./g) || []) {
        if (t.endsWith('=')) {
          const a = {
            code: t.slice(0, 3),
            built: yr(Number(t.slice(3, 7))),
            x: 0,
            y: 0,
            sum: 0,
            ok: true,
          }
          stack.push(a)
          result.push(a)
          continue
        }
        const a = stack.at(-1)
        if (!a) continue
        if (t === '$') {
          stack.pop()
          if (a.ok && !a.x && !a.y) a.area = feet(Math.abs(a.sum))
          continue
        }
        if (t === '/') continue
        const diag = t.match(/^\/([NS])(\d+)([EW])(\d+)\/$/)
        if (diag) {
          const dx = (diag[3] === 'W' ? -1 : 1) * Number(diag[4]),
            dy = (diag[1] === 'S' ? 1 : -1) * Number(diag[2])
          a.sum += (a.x + dx / 2) * dy
          a.x += dx
          a.y += dy
          continue
        }
        if (!/^[NESW]\d+$/.test(t)) {
          a.ok = false
          continue
        }
        const distance = Number(t.slice(1))
        if (t[0] === 'W' || t[0] === 'E') a.x += t[0] === 'W' ? -distance : distance
        else {
          const dy = t[0] === 'N' ? distance : -distance
          a.sum += dy * a.x
          a.y += dy
        }
      }
      return result
    }
    let index = 0
    for (const building of buildings) {
      const sketch = data.traverses.filter(
        (s) => s.taxYear === data.trimYear && s.buildingUnitKey === building.uniqueKey,
      )
      if (sketch.length !== 1) continue
      const parts = areas(sketch[0].traverse).filter((x) => x.code !== 'PTR')
      const codes = new Map(
        data.subareaCodes
          .filter((x) => x.modelKey === building.model.uniqueKey)
          .map((x) => [x.code, x]),
      )
      const total = parts.reduce((sum, x) => sum + (x.area || 0), 0)
      if (total !== building.squareFeet.actual || parts.some((x) => !x.area))
        for (const x of parts) x.area = null
      for (const part of parts) {
        const label = upper(codes.get(part.code)?.description)
        if (b && label === 'FIN UP STORY' && part.area)
          structure.finished_upper_story_area =
            (structure.finished_upper_story_area || 0) + part.area
        const space =
          {
            'FIN SCN PORCH': 'Screened Porch',
            'FIN OPEN PORCH': 'Open Porch',
            'FIN DECK': 'Deck',
            'FIN UP STORY': 'Floor',
            'PORCH OPEN UNFIN 1': 'Open Porch',
          }[label] || (/^GARAGE FIN DET\d+$/.test(label) ? 'Detached Garage' : null)
        if (!space) continue
        const layout = {
          space_type: null,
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
        }
        layout.space_type = space
        layout.space_type_index = String(++index)
        layout.size_square_feet = part.area ?? null
        layout.built_year = part.built
        layout.is_finished = !label.includes('UNFIN')
        layout.is_exterior = !['Floor', 'Detached Garage'].includes(space)
        const name = 'layout_' + index
        await emit('layout', layout, name)
        await link('property_has_layout', 'property', name)
      }
    }
    await emit('structure', structure)
    for (let i = 1; i <= index; i++) await link('layout_has_structure', 'layout_' + i, 'structure')
    await link('property_has_structure', 'property', 'structure')
    if (Object.values(utility).some((x) => x != null)) {
      await emit('utility', utility)
      await link('property_has_utility', 'property', 'utility')
    }
  }
  for (const [i, permit] of data.permits.entries()) {
    const name = 'property_improvement_' + i,
      number = clean(permit.permitNumber)
    if (!number || !permit.dateIssued) continue
    await emit(
      'property_improvement',
      {
        permit_number: number,
        permit_issue_date: permit.dateIssued.slice(0, 10),
        improvement_type:
          { 'RES STRUCT': 'ResidentialConstruction', POOL: 'PoolSpaInstallation', ROOF: 'Roofing' }[
            upper(permit.description)
          ] || null,
        improvement_status: null,
        contractor_type: null,
        completion_date: null,
      },
      name,
    )
    await link('property_has_property_improvement', 'property', name)
  }
  const years = new Map(),
    keys = new Set()
  for (const v of data.valuation.values) {
    const label = clean(v.valueType.description)
    if (!Number.isSafeInteger(v.parcelKey) || v.parcelKey <= 0)
      throw Error('Missing assessment parcel key')
    keys.add(v.parcelKey)
    if (
      !Number.isInteger(v.taxYear) ||
      v.taxYear < 1900 ||
      v.taxYear > 2100 ||
      !Number.isFinite(v.amount)
    )
      throw invalidSourceRecord;
    if (!years.has(v.taxYear)) years.set(v.taxYear, new Map())
    const row = years.get(v.taxYear)
    if (row.has(label) && row.get(label) !== v.amount) throw invalidSourceRecord;
    row.set(label, v.amount)
  }
  if (!years.size || keys.size !== 1) throw invalidSourceRecord;
  if (
    data.zonings.some(
      (z) => z.uniqueKey && !String(z.uniqueKey).startsWith(String([...keys][0]) + '-'),
    )
  )
    throw Error('Assessment and zoning refer to different parcels')
  const mill = p.millage
  for (const [year, row] of years) {
    const current = year === data.trimYear
    const assessed = row.get('Co. Assessed Value'),
      taxable =
        row.get('Co. Taxable Value') ?? (row.get('Exempt Value') === assessed ? 0 : undefined),
      market = row.get('Just (Market) Value'),
      exempt = row.get('Exempt Value')
    if (
      !(assessed >= 0 && taxable >= 0 && market >= 0 && taxable <= assessed) ||
      (exempt != null && exempt !== assessed - taxable)
    )
      throw Error('Incomplete or inconsistent county values')
    for (const label of [
      'Building Value',
      'Land Value',
      'Exempt Value',
      'School Taxable',
      'City Taxable',
    ])
      if (row.get(label) < 0) throw invalidSourceRecord;
    if (row.get('School Taxable') > row.get('School Assessed'))
      throw invalidSourceRecord;
    const value = row.get('Building Value')
    const costs =
      current &&
      b &&
      b.value === value &&
      b.replacementCost.newLessDepr === value &&
      b.replacementCost.new > 0
        ? b.replacementCost
        : null
    const tax = 'tax_' + year
    await emit(
      'tax',
      {
        tax_year: year,
        monthly_tax_amount: null,
        period_start_date: null,
        period_end_date: null,
        property_building_amount: value ?? null,
        property_land_amount: row.get('Land Value'),
        property_assessed_value_amount: assessed,
        property_market_value_amount: market,
        property_taxable_value_amount: taxable,
        county_taxable_value_amount: taxable,
        city_taxable_value_amount: row.get('City Taxable'),
        school_taxable_value_amount: row.get('School Taxable'),
        property_exemption_amount: exempt ?? assessed - taxable,
        building_replacement_cost_amount: costs?.new,
        building_depreciated_value_amount: costs?.newLessDepr,
        homestead_cap_loss_amount:
          assessed > 0 && row.get('Homestead Assessed') === assessed && market >= assessed
            ? market - assessed
            : undefined,
        millage_rate:
          mill?.year === year && mill.certified === true && mill.rate > 0
            ? Number((mill.rate * 1000).toFixed(6))
            : undefined,
      },
      tax,
    )
    await link('property_has_tax', 'property', tax)
    const exemptions = current
      ? p.exemptions
          .map((x) => upper(x.description))
          .map(
            (s) =>
              ({
                'HOMESTEAD EXEMPTION': 'Homestead',
                'AFORDABLE HOUSING': 'Affordable Housing',
                'AFFORDABLE HOUSING': 'Affordable Housing',
              })[s],
          )
          .filter(Boolean)
      : []
    const benefit = (type) => ({
      exemption_type: type,
      tax_year: year,
      ...(p.exemptions.length === 1 && exempt > 0 ? { exemption_value: exempt } : {}),
    })

    if (current && clean(p.taxDistrict?.description)) {
      await emit('tax_jurisdiction', { jurisdiction_name: clean(p.taxDistrict.description) })
      await link('tax_has_tax_jurisdiction', tax, 'tax_jurisdiction')
      for (const [i, label] of exemptions.entries()) {
        const name = 'tax_exemption_' + i
        await emit('tax_exemption', benefit(label), name)
        await link('tax_jurisdiction_has_tax_exemption', 'tax_jurisdiction', name)
      }
    }
  }
  const sales = [],
    seen = new Set()
  for (const { multiParcel, record: r } of data.sales) {
    const date = r.date?.slice(0, 10) || null
    if (
      r.date !== null &&
      (!date ||
        !/^\d{4}-\d\d-\d\d$/.test(date) ||
        date <= '1900-01-01' ||
        new Date(date).toISOString().slice(0, 10) !== date)
    )
      throw invalidSourceRecord;
    if (r.price != null && (!Number.isFinite(r.price) || r.price < 0))
      throw invalidSourceRecord;
    const price = multiParcel === false && r.price > 0 ? r.price : undefined
    if (!date && !price) continue
    const book = clean(r.book),
      page = clean(r.page)
    const recorded =
      /^\d+$/.test(book) && Number(book) > 0 && /^\d+$/.test(page) && Number(page) > 0
    if (recorded && seen.has(book + '/' + page)) throw Error('Duplicate or conflicting transfer')
    if (recorded) seen.add(book + '/' + page)
    sales.push({ date, price, book, page, recorded, r })
  }
  sales.sort((a, b) => (b.date || '').localeCompare(a.date || ''))

  for (const [i, s] of sales.entries()) {
    const name = 'sales_history_' + i
    await emit(
      'sales_history',
      { ownership_transfer_date: s.date, purchase_price_amount: s.price },
      name,
    )
    await link('property_has_sales_history', 'property', name)
    const type = { WD: 'Warranty Deed', SW: 'Special Warranty Deed', QC: 'Quitclaim Deed' }[
      s.r.instrument
    ]
    if (s.recorded || type) {
      const deed = 'deed_' + i
      await emit(
        'deed',
        { deed_type: type, ...(s.recorded ? { book: s.book, page: s.page } : {}) },
        deed,
      )
      await link('sales_history_has_deed', name, deed)
      await link('deed_has_file', deed, 'file')
    }
    const partiesLinked = new Set()
    for (const field of ['grantor', 'grantee']) {
      for (const party of parties(s.r[field])) {
        const target = await personOrCompany(party)
        if (!partiesLinked.has(target.name))
          await link('sales_history_has_' + target.kind, name, target.name)
        partiesLinked.add(target.name)
      }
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
