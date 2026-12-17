function clean(value) {
  return String(value ?? '')
    .trim()
    .replace(/\s+/g, ' ')
    .toUpperCase()
}
function address(line, mail = false) {
  if (!clean(line)) throw Error('No situs available')
  const m =
    /^(\d+[A-Z]?) (?:([NS][EW]?|[EW]) )?([A-Z0-9 .'-]+?) ([A-Z]+)(?: ([NS][EW]?|[EW]))?(?: ((?:APT|UNIT|STE|PMB|#) ?[A-Z0-9-]+))?, ([A-Z '-]+) ([A-Z]{2}) (\d{5})(?:-(\d{4}))?$/.exec(
      clean(line),
    )
  const suffixes =
    'Ave Blvd Bnd Br Cir Ct Cv Dr Fwy Grn Hwy Ln Loop Park Pass Path Pkwy Pl Pt Rd Rdg Run Sq St Ter Trce Trl Way Xing'.split(
      ' ',
    )
  const suffix = suffixes.find((x) => x.toUpperCase() === m?.[4])
  if (!m || !suffix || /\b(?:APT|UNIT|STE|PMB|[NS][EW]?|[EW])\b/.test(m[3]) || (!mail && m[8] !== 'TX'))
    throw Error('Ambiguous address')
  return {
    country_code: 'US',
    ...(!mail && { county_name: 'Montgomery' }),
    state_code: m[8],
    street_number: m[1],
    street_pre_directional_text: m[2] || null,
    street_name: m[3],
    street_suffix_type: suffix,
    street_post_directional_text: m[5] || null,
    unit_identifier: m[6] || null,
    city_name: m[7],
    postal_code: m[9],
    plus_four_postal_code: m[10] || null,
    route_number: null,
  }
}
function person(first, middle, last, suffix) {
  const title = (x) => x.toLowerCase().replace(/\b[a-z]/g, (c) => c.toUpperCase())
  return {
    first_name: title(first),
    middle_name: middle ? title(middle) : null,
    last_name: title(last),
    suffix_name: { JR: 'Jr.', SR: 'Sr.' }[suffix] || suffix || null,
    prefix_name: null,
    birth_date: null,
    us_citizenship_status: null,
    veteran_status: null,
  }
}
function parties(label) {
  const name = clean(label).replace(/\s+ET AL\.?$/, '')
  if (/\b(LLC|LTD|LP|INC|CORP|BANK|CORPORATION)\.?$/.test(name))
    return [['company', { name, sunbiz_document_number: null }]]
  const found = []
  // The roll normally uses surname, given names. Do not supply an omitted surname.
  for (const part of name.split(/\s*&\s*|, (?=[A-Z'-]+, )/)) {
    const m = /^([A-Z'-]+), ([A-Z'-]+)(?: ([A-Z '-]+?))?(?: (JR|SR|II|III|IV))?$/.exec(part)
    if (!m) continue
    found.push(['person', person(m[2], m[3], m[1], m[4])])
  }
  return found
}

export async function handler({ input, readCapture, writeJson, writeRelationship }) {
  const captures = input.captures.captures
  const requests = Object.create(null)
  const refs = Object.create(null)
  let sequence = 0
  const link = (type, from, to) =>
    writeRelationship({ name: 'relationship_' + ++sequence, type, from, to })
  for (const entry of captures) {
    const { name, request } = entry
    if (requests[name]) throw Error('Duplicate capture')
    requests[name] = request
    const ref = 'source_http_request_' + sequence
    await writeJson(ref, request)
    const doc = input.capture_documents?.[name]
    if (!doc) throw Error('Use --embed-captures')
    await link('source_http_request_has_source_document', ref, doc)
    refs[name] = ref
  }
  const source = (type, key, cap) => link(type + '_has_source_http_request', key, refs[cap])
  async function emit(type, key, record, ...sources) {
    await writeJson(key, record)
    for (const cap of sources) await source(type, key, cap)
  }
  const layer = JSON.parse(await readCapture('gis'))
  const f = layer.features?.[0]?.attributes
  const id = String(f?.pid)
  if (
    layer.features?.length !== 1 ||
    layer.exceededTransferLimit ||
    !/^\d+$/.test(id) ||
    String(f.PIN) !== id ||
    requests.gis.multiValueQueryString.where[0] !== 'pid=' + id ||
    requests.gis.url !==
      'https://services1.arcgis.com/PRoAPGnMSUqvTrzq/arcgis/rest/services/Tax_Parcel_view/FeatureServer/0/query'
  )
    throw Error('Invalid or mismatched GIS parcel')
  const situs = address(f.situs)
  const { results: roll, totalProperty } = JSON.parse(await readCapture('roll'))
  if (totalProperty?.propertyCount !== roll?.length) throw Error('Incomplete property roll')
  if (
    requests.roll.url !== 'https://prod-container.trueprodigyapi.com/public/property/search' ||
    requests.roll.json.pid.value !== id ||
    !roll.length ||
    roll.some(
      (x) => String(x.pid) !== id || x.webSuppression || x.confidential || !/^\d{4}$/.test(x.pYear),
    )
  )
    throw Error('Inconsistent roll')
  const owners = roll.filter((x) => Number(x.pYear) === Number(f.pYear))
  if (!owners.length) throw Error('GIS year missing from MCAD')
  const current = owners[0]
  // A reused property ID must not import another parcel's history.
  // Earlier rolls may omit the subdivision index prefix that MCAD now displays.
  const platText = (v) => clean(v).replace(/^S\d+ - /, '')
  if (
    roll.some(
      (x) =>
        x.geoID !== current.geoID ||
        platText(x.legalDescription) !== platText(current.legalDescription) ||
        (x.fullSitus && clean(x.fullSitus) !== clean(current.fullSitus)),
    )
  )
    throw Error('Historical parcel or situs changed')
  for (const x of owners) {
    if (
      x.state !== 'TX' ||
      clean(x.city) !== situs.city_name ||
      String(x.zip) !== [situs.postal_code, situs.plus_four_postal_code].filter(Boolean).join('-') ||
      clean(x.streetPrefix) !== clean(situs.street_pre_directional_text) ||
      !x.primarySitus ||
      x.inactive ||
      clean(x.fullSitus).replace(/,/g, '') !== clean(f.situs).replace(/,/g, '') ||
      clean(x.legalDescription) !== clean(f.legalDescription) ||
      clean(x.lot) !== clean(f.Lot) ||
      clean(x.block) !== clean(f.Block) ||
      x.geoID !== current.geoID ||
      x.streetNum !== situs.street_number ||
      clean(x.streetName) !== situs.street_name ||
      clean(x.streetSuffix) !== clean(situs.street_suffix_type) ||
      clean(x.streetSecondary) !== clean(situs.unit_identifier) ||
      x.condoUnit ||
      x.mhSpaceNum
    )
      throw Error('MCAD and GIS parcel details disagree')
  }
  const residential = f.stateCd === 'A1'
  const built =
    Number.isInteger(f.imprvActualYearBuilt) &&
    f.imprvActualYearBuilt >= 1700 &&
    f.imprvActualYearBuilt <= Number(f.pYear)
  const property = {
    parcel_identifier: id,
    property_type: residential ? 'SingleFamily' : 'LandParcel',
    property_legal_description_text: f.legalDescription || null,
  }
  if (residential) property.property_usage_type = 'Residential'
  if (built) {
    property.property_structure_built_year = f.imprvActualYearBuilt
    property.build_status = 'Improved'
  }
  const subdivision = f.legalDescription?.match(/^(?:S\d+ - )?([^,]+),\s*(?:BLOCK|LOT)\b/i)
  if (subdivision) property.subdivision = subdivision[1]
  await emit('property', 'property', property, 'gis', 'roll')
  await emit('normalized_address', 'normalized_address', situs, 'gis', 'roll')
  await emit('parcel', 'parcel', { parcel_identifier: id }, 'gis')
  const location = {
    lot: current.lot || null,
    block: current.block || null,
    range: null,
    township: null,
    section: null,
  }
  if (Number(current.latitude) > 0 && Number(current.longitude) < 0) {
    location.latitude = Number(current.latitude)
    location.longitude = Number(current.longitude)
  }
  await emit('location', 'location', location, 'roll')
  await link('property_has_location', 'property', 'location')
  await link('property_has_address', 'property', 'normalized_address')
  // MCAD main improvement area is not a breakdown of heated or conditioned space.
  // A1 denotes single family residential. Treat a built, assessed main dwelling
  // as a finished interior building for the required layout flags, not a room count.
  if (residential && built && f.imprvMainArea > 0) {
    const layout = {
      flooring_material_type: null,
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
      is_exterior: false,
      is_finished: true,
      built_year: f.imprvActualYearBuilt,
      size_square_feet: f.imprvMainArea,
    }
    await emit('layout', 'layout', layout, 'gis')
    await link('property_has_layout', 'property', 'layout')
  }
  await link('property_has_parcel', 'property', 'parcel')
  if (f.Shape__Area >= 1) {
    // County GIS uses State Plane feet. This is mapped area, not surveyed acreage.
    await emit(
      'lot',
      'lot',
      {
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
        lot_area_sqft: Math.round(f.Shape__Area),
        lot_size_acre: f.Shape__Area / 43560,
        lot_type:
          f.Shape__Area > 10890 ? 'GreaterThanOneQuarterAcre' : 'LessThanOrEqualToOneQuarterAcre',
      },
      'gis',
    )
    await link('property_has_lot', 'property', 'lot')
  }
  const identities = new Map()
  async function partyKey(type, data, cap) {
    const key = JSON.stringify(data)
    if (!identities.has(key)) {
      const ref = type + '_' + (identities.size + 1)
      await writeJson(ref, data)
      identities.set(key, { ref, sources: new Set() })
    }
    const { ref, sources } = identities.get(key)
    if (!sources.has(cap)) {
      await source(type, ref, cap)
      sources.add(cap)
    }
    return ref
  }
  for (const [i, x] of owners.entries()) {
    let mailing
    if (x.addrState === 'TX' && x.addrDeliveryLine && x.addrZip) {
      try {
        mailing = address(
          [x.addrDeliveryLine, x.addrUnitDesignator].filter(Boolean).join(' ') +
            ', ' +
            x.addrCity +
            ' ' +
            x.addrState +
            ' ' +
            x.addrZip,
          true,
        )
      } catch {
        /* Leave ambiguous mailing lines unmapped. */
      }
    }
    const people = parties(x.name)
    // Only the current roll carries a present ownership relationship.
    if (owners.length === 1 && f.ownerName && clean(f.ownerName) !== clean(x.name))
      throw Error('GIS and MCAD owner mismatch')
    if (mailing && people.length)
      await emit('normalized_address', 'normalized_address_mail_' + i, mailing, 'roll')
    for (const [type, data] of people) {
      const key = await partyKey(type, data, 'roll')
      await link(type + '_has_property', key, 'property')
      if (mailing) await link(type + '_has_mailing_address', key, 'normalized_address_mail_' + i)
    }
  }
  // The roll can repeat parcel values once per owner. Never add them together.
  const assessments = new Map()
  for (const x of roll) {
    if (!x.valueReady) continue
    const year = Number(x.pYear)
    const tax = {
      tax_year: year,
      property_land_amount: x.landValue,
      property_building_amount: x.improvementValue,
      property_assessed_value_amount: x.appraisedValue,
      property_market_value_amount: x.marketValue,
      monthly_tax_amount: null,
      period_start_date: null,
      period_end_date: null,
    }
    if (![x.landValue, x.improvementValue, x.appraisedValue, x.marketValue].every(Number.isFinite))
      throw Error('Incomplete roll values')
    if (assessments.has(year) && JSON.stringify(assessments.get(year)) !== JSON.stringify(tax))
      throw Error('Conflicting owner valuations')
    assessments.set(year, tax)
  }
  if (!assessments.size) throw Error('No published assessments')
  for (const [year, tax] of assessments) {
    const key = 'tax_' + year
    await emit('tax', key, tax, 'roll')
    await link('property_has_tax', 'property', key)
  }
  if (
    requests.deeds.url !==
    'https://prod-container.trueprodigyapi.com/public/property/' + id + '/deeds'
  )
    throw Error('Deed parcel mismatch')
  const deeds = JSON.parse(await readCapture('deeds')).results
  const days = new Map()
  for (const row of deeds) {
    const day = row.deedDt?.split(' ')[0]
    if (!/^\d{4}-\d\d-\d\d$/.test(day) || new Date(day).toISOString().slice(0, 10) !== day)
      throw Error('Missing or invalid transfer date')
    if (!days.has(day)) days.set(day, [])
    days.get(day).push(row)
  }
  const dates = [...days.keys()].sort().reverse()
  for (const [index, day] of dates.entries()) {
    const sale = 'sales_history_' + (index + 1)
    await emit('sales_history', sale, { ownership_transfer_date: day }, 'deeds')
    await link('property_has_sales_history', 'property', sale)
    const linked = new Set()
    for (const row of days.get(day)) {
      const deed = {}
      const kind = {
        WD: 'Warranty Deed',
        GWD: 'Warranty Deed',
        WDV: 'Warranty Deed',
        SWD: 'Special Warranty Deed',
        STD: "Trustee's Deed",
        CSD: 'Correction Deed',
        QCD: 'Quitclaim Deed',
      }[row.deedType]
      if (kind) deed.deed_type = kind
      for (const [src, field] of [
        ['instrumentNum', 'instrument_number'],
        ['book', 'book'],
        ['page', 'page'],
        ['volume', 'volume'],
      ]) {
        if (row[src]) deed[field] = String(row[src])
      }
      if (deed.instrument_number || (deed.book && deed.page)) {
        const key = 'deed_' + row.deedID
        await emit('deed', key, deed, 'deeds')
        await link('sales_history_has_deed', sale, key)
      }
      for (const label of [row.buyer, row.seller]) {
        for (const [type, data] of parties(label)) {
          const key = await partyKey(type, data, 'deeds')
          if (!linked.has(key)) await link('sales_history_has_' + type, sale, key)
          linked.add(key)
        }
      }
    }
  }
}
