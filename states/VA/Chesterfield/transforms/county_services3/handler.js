// Chesterfield County GIS, ParcelsEnriched. GPIN is not always unique.
// Name is the text representation of the 15-digit TaxID.
const url =
  'https://services3.arcgis.com/TsynfzBSE6sXfoLq/arcgis/rest/services/Cadastral_ProdA/FeatureServer/3/query'
const valid = (id) =>
  typeof id === 'string' && /^[1-9]\d{9}(?:\d{5})?$/.test(id)
const query = (id) => ({
  where: [(id.length === 10 ? 'GPIN' : 'Name') + "='" + id + "'"],
  outFields: ['*'],
  returnGeometry: ['true'],
  outSR: ['4326'],
  f: ['json'],
})
const clean = (v) => v?.trim().toUpperCase().replace(/\s+/g, ' ') || ''
const invalid =
  /\b(?:TEST|MISSING|NO SITUS|NO SITE|T B D|UNADDRESSED|NOT PROVIDED|NOT KNOWN|NOT APPLICABLE|UNDETERMINED|UNLOCATED|NOT SET|N A|NA|UNKNOWN|UNK|REDACTED|VACANT|UNNAMED|NONE|NO NAME|NO STREET|NO ADDRESS|NULL|UNAVAILABLE|NOT AVAILABLE|UNDEFINED|UNASSIGNED|NOT ASSIGNED|TBD|TBA|MULTIPLE|VARIOUS|PENDING|PO BOX|P O BOX|X+)\b/
function parcel(data, id) {
  if (
    !valid(id) ||
    data.error ||
    data.exceededTransferLimit ||
    !Array.isArray(data.features) ||
    data.features.length !== 1
  )
    throw invalidSourceRecord;
  const r = data.features[0].attributes
  if (
    !Number.isSafeInteger(r.OBJECTID) ||
    !Number.isSafeInteger(r.TaxID) ||
    String(r.TaxID) !== r.Name ||
    !/^[1-9]\d{14}$/.test(r.Name) ||
    r.GPIN !== r.Name.slice(0, 10) ||
    id !== (id.length === 10 ? r.GPIN : r.Name)
  )
    throw invalidSourceRecord;
  const number = String(r.HouseNum),
    street = clean(r.StreetName),
    suffix = clean(r.StreetType),
    dir = clean(r.StreetDir)
  const line = clean(r.Address)
  const unit = line.match(
    / (?:UNIT |APT |STE |SUITE |# ?)([A-Z0-9]+(?:-[A-Z0-9]+)?)$/,
  )
  const base = unit ? line.slice(0, unit.index) : line
  const before = [number, dir, street, suffix].filter(Boolean).join(' ')
  const after = [number, street, suffix, dir].filter(Boolean).join(' ')
  const zips = [clean(r.Zip), clean(r.ZipZip)].filter(Boolean)
  if (
    !/^[1-9]\d{0,5}$/.test(number) ||
    /^9{5,}$/.test(number) ||
    !/[A-Z]/.test(street) ||
    !/^[A-Z0-9][A-Z0-9 '-]*$/.test(street) ||
    invalid.test(line) ||
    /\b(?:UNIT|APT|STE|SUITE|BLDG|LOT|N|S|E|W|NW|NE|SW|SE)\b/.test(street) ||
    !suffix ||
    (dir && !/^(?:[NS][EW]?|[EW])$/.test(dir)) ||
    (base !== before && base !== after) ||
    new Set(zips).size !== 1 ||
    !/^23(?:1(?:12|13|14|20)|2(?:24|25|34|35|36|37)|8(?:03|31|32|34|36|38))$/.test(
      zips[0],
    ) ||
    (unit && /^(?:0+|UNIT|APT|STE|SUITE)$/.test(unit[1])) ||
    (!unit &&
      (/CONDO/.test(clean(r.ParcelType) + ' ' + clean(r.SubdivisionName)) ||
        !r.Name.endsWith('00000')))
  )
    throw invalidSourceRecord;
  const type =
    'Rds Blvd Lk Pike Ky Vw Curv Psge Ldg Mt Un Mdw Via Cor Kys Vl Pr Cv Isle Lgt Hbr Btm Hl Mews Hls Pnes Lgts Strm Hwy Trwy Skwy Is Est Vws Ave Exts Cvs Row Rte Fall Gtwy Wls Clb Frk Cpe Fwy Knls Rdg Jct Rst Spgs Cir Crst Expy Smt Trfy Cors Land Uns Jcts Ways Trl Way Trlr Aly Spg Pkwy Cmn Dr Grns Oval Cirs Pt Shls Vly Hts Clf Flt Mall Frds Cyn Lndg Mdws Rd Xrds Ter Prt Radl Grvs Rdgs Inlt Trak Byu Vlgs Ctr Ml Cts Arc Bnd Riv Flds Mtwy Msn Shrs Rue Crse Cres Anx Drs Sts Holw Vlg Prts Sta Fld Xrd Wall Tpke Ft Bg Knl Plz St Cswy Bgs Rnch Frks Ln Mtn Ctrs Orch Iss Brks Br Fls Trce Park Gdns Rpds Shl Lf Rpd Lcks Gln Pl Path Vis Lks Run Frg Brg Sqs Xing Pln Glns Blfs Plns Dl Clfs Ext Pass Gdn Brk Grn Mnr Cp Pne Spur Opas Upas Tunl Sq Lck Ests Shr Dm Mls Wl Mnrs Stra Frgs Frst Flts Ct Mtns Frd Nck Ramp Vlys Pts Bch Loop Byp Cmns Fry Walk Hbrs Dv Hvn Blf Grv Crk'
      .split(' ')
      .find((s) => s.toUpperCase() === suffix)
  if (!type) throw Error('Unsupported street suffix')
  return {
    r,
    site: {
      street_number: number,
      street_name: street,
      street_suffix_type: type,
      street_pre_directional_text: (base === before && dir) || null,
      street_post_directional_text: (base === after && dir) || null,
      unit_identifier: unit?.[1] || null,
      county_name: 'Chesterfield',
      city_name: null,
      state_code: 'VA',
      country_code: 'US',
      postal_code: zips[0],
      plus_four_postal_code: null,
      route_number: null,
    },
  }
}

async function mapPreparedRecord({
  input,
  readCapture,
  writeRelationship,
  writeJson,
}) {
  const [c, ...more] = input.captures.captures,
    req = c?.request,
    q = req?.multiValueQueryString
  const id = q?.where?.[0]?.match(/^(?:Name|GPIN)='(\d+)'$/)?.[1]
  if (
    !valid(id) ||
    more.length ||
    c.name !== 'parcel' ||
    req.method !== 'GET' ||
    req.url !== url ||
    req.body != null ||
    c.type !== 'json' ||
    c.path !== 'captures/parcel.json' ||
    Object.keys(req).length !== 3 ||
    Object.keys(q).length !== Object.keys(query(id)).length ||
    Object.entries(query(id)).some(
      ([k, [v]]) => !Array.isArray(q[k]) || q[k].length !== 1 || q[k][0] !== v,
    ) ||
    [input.captures.request_identifier, input.parcel?.parcel_identifier].some(
      (x) => x != null && x !== id,
    )
  )
    throw invalidSourceRecord;
  const data = JSON.parse(await readCapture(c.name))
  const { r, site } = parcel(data, id)
  const link = (type, from, to) =>
    writeRelationship({ name: 'rel_' + from + '_' + to, type, from, to })
  const source = 'source_http_request'
  await writeJson(source, req)
  await link(
    'source_http_request_has_source_document',
    source,
    input.capture_documents.parcel,
  )
  async function emit(type, value, rel = type, key = type) {
    await writeJson(key, value)
    await link(type + '_has_source_http_request', key, source)
    if (rel) await link('property_has_' + rel, 'property', key)
    return key
  }
  const original_url =
    url +
    '?' +
    Object.entries(q)
      .map(
        ([k, [v]]) =>
          k +
          '=' +
          encodeURIComponent(v).replace(/'/g, '%27').replace(/\*/g, '%2A'),
      )
      .join('&')
  const parcel_identifier = r.Name
  const prop = {
    parcel_identifier,
    property_type: 'LandParcel',
    property_legal_description_text: null,
  }
  const sub = clean(r.SubdivisionName)
  if (sub && sub !== 'ACREAGE PARCEL' && !invalid.test(sub))
    prop.subdivision = sub
  if (
    [r.FinishedArea, r.YearBuilt].some(
      (x) => x != null && (!Number.isSafeInteger(x) || x < 0),
    )
  )
    throw Error('Invalid building data')
  if (r.YearBuilt > 0) {
    if (
      r.YearBuilt < 1600 ||
      r.YearBuilt > 2100 ||
      (r.AssessmentYear != null && r.YearBuilt > r.AssessmentYear + 1)
    )
      throw Error('Invalid construction year')
    prop.property_structure_built_year = r.YearBuilt
    if (r.FinishedArea > 0) prop.build_status = 'Improved'
  }
  if (r.FinishedArea > 0) {
    if (!Number.isSafeInteger(r.FinishedArea) || r.FinishedArea < 10)
      throw Error('Invalid finished area')
    prop.livable_floor_area = String(r.FinishedArea)
    if (r.Bedrooms > 0 && r.FullBath > 0)
      prop.property_usage_type = 'Residential'
  }
  await emit('property', prop, null)
  await emit('normalized_address', site, 'address')
  const lot = clean(r.Lot),
    mapped = clean(r.LotNum),
    block = clean(r.Block)
  if (lot && mapped && lot.replace(/^0+/, '') !== mapped.replace(/^0+/, ''))
    throw invalidSourceRecord;
  await emit('location', {
    lot: lot || mapped || null,
    block: block && !/^0+$/.test(block) ? block : null,
    section: null,
    township: null,
    range: null,
  })
  await emit('file', {
    name: 'Chesterfield County ParcelsEnriched ' + parcel_identifier + '.json',
    original_url,
  })

  await emit('parcel', { parcel_identifier })
  const rings = data.features[0].geometry?.rings
  if (
    data.spatialReference?.wkid !== 4326 ||
    !Array.isArray(rings) ||
    !rings.length
  )
    throw invalidSourceRecord;
  for (const ring of rings) {
    if (
      ring.length < 4 ||
      ring.some(
        ([x, y]) =>
          !Number.isFinite(x) ||
          !Number.isFinite(y) ||
          x < -77.9 ||
          x > -77.2 ||
          y < 37.15 ||
          y > 37.6,
      ) ||
      ring[0].join() !== ring.at(-1).join()
    )
      throw invalidSourceRecord;
  }
  // The target polygon has no representation for holes or multiple rings.
  if (rings.length === 1) {
    await emit(
      'geometry',
      {
        polygon: rings[0].map(([longitude, latitude]) => ({
          latitude,
          longitude,
        })),
      },
      null,
    )
    await link('parcel_has_geometry', 'parcel', 'geometry')
  }
  const owner = clean(r.OwnerName)
  if (
    /^[A-Z0-9][A-Z0-9 .'-]+ (?:LLC|INC\.?|CORP\.?|LTD\.?)$/.test(owner) &&
    !invalid.test(owner) &&
    !/\b(?:AND|TRUST|ET AL|DBA|C O)\b/.test(owner)
  ) {
    await emit('company', { name: owner, sunbiz_document_number: null }, null)
    await link('company_has_property', 'company', 'property')
  }
  if (r.DeededAcres > 0) {
    if (!Number.isFinite(r.DeededAcres)) throw Error('Invalid acreage')
    const area = {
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
    area.lot_size_acre = r.DeededAcres
    area.lot_area_sqft = Math.round(r.DeededAcres * 43560)
    area.lot_type =
      r.DeededAcres > 0.25
        ? 'GreaterThanOneQuarterAcre'
        : 'LessThanOrEqualToOneQuarterAcre'
    await emit('lot', area)
  }
  // No published domain legend for abbreviated materials and utility codes.
  if (r.Stories > 0 || r.FinishedArea > 0) {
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
    if (Number.isFinite(r.Stories) && r.Stories > 0)
      structure.number_of_stories = r.Stories
    if (r.FinishBasementArea != null && /^\d+$/.test(r.FinishBasementArea))
      structure.finished_basement_area = Number(r.FinishBasementArea)
    if (
      Number.isSafeInteger(r.UnfinishBasementArea) &&
      r.UnfinishBasementArea >= 0
    )
      structure.unfinished_basement_area = r.UnfinishBasementArea
    if (structure.finished_basement_area > r.FinishedArea)
      throw Error('Conflicting basement area')
    await emit('structure', structure)
    // Use only the explicit finished area. Room counts don't indicate finish.
    if (r.FinishedArea > 0) {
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
        space_type: 'Living Area',
        space_type_index: '1',
        size_square_feet: r.FinishedArea,
        is_finished: true,
        is_exterior: false,
      })
      await emit('layout', space)
      await link('layout_has_structure', 'layout', 'structure')
    }
  }
  if (r.AssessmentYear != null) {
    const {
      AssessmentYear: year,
      ImprovementValue: building,
      LandUseValue: use,
      FairMarketValue: fair,
      TotalAssessment: total,
    } = r
    // FairMarketValue is the land component. Under land use valuation
    // the assessment uses LandUseValue instead. Check the roll arithmetic.
    const land = use > 0 ? use : fair
    if (
      !Number.isInteger(year) ||
      year < 1900 ||
      year > 2100 ||
      !Number.isSafeInteger(total) ||
      total <= 0 ||
      [fair, use, building].some(
        (x) => x != null && (!Number.isSafeInteger(x) || x < 0),
      ) ||
      land == null ||
      building == null ||
      land + building !== total
    )
      throw invalidSourceRecord;
    const tax = {
      tax_year: year,
      property_assessed_value_amount: total,
      property_building_amount: building,
      property_land_amount: land,
      monthly_tax_amount: null,
      period_start_date: null,
      period_end_date: null,
    }
    await emit('tax', tax)
  }
  if (r.SaleDate) {
    const date = r.SaleDate?.match(/^(\d{4}-\d\d-\d\d) 00:00:00$/)?.[1]
    if (
      !date ||
      date <= '1900-01-01' ||
      date === '1970-01-01' ||
      date > '2100-01-01' ||
      new Date(date).toISOString().slice(0, 10) !== date ||
      (r.SalePrice != null &&
        (!Number.isSafeInteger(r.SalePrice) || r.SalePrice < 0))
    )
      throw invalidSourceRecord;
    const sale = { ownership_transfer_date: date }
    // NumberLots belongs to the sale. No allocation is given on multi-lot deeds.
    if (r.NumberLots === 1 && r.SalePrice > 0)
      sale.purchase_price_amount = r.SalePrice
    await emit('sales_history', sale)

    const book = clean(r.DeedBook),
      page = clean(r.Page)
    const reference = {}
    if (book && !/^0+$/.test(book)) reference.book = book
    if (page && !/^0+$/.test(page)) reference.page = page
    if (Object.keys(reference).length) {
      await emit('deed', reference, null)
      await link('sales_history_has_deed', 'sales_history', 'deed')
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
