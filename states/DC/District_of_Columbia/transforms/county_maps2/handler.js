const service =
  'https://maps2.dcgis.dc.gov/dcgis/rest/services/DCGIS_DATA/Property_and_Land_WebMercator/FeatureServer/'
const ssl = /^[A-Z0-9 ]{8}\d{4}$/
function parcel(body, id, allowEmpty = false) {
  if (
    !ssl.test(id) ||
    !/[1-9]/.test(id) ||
    body.error ||
    body.exceededTransferLimit ||
    !Array.isArray(body.features) ||
    body.features.length > 1
  )
    throw invalidSourceRecord;
  if (!body.features.length && allowEmpty) return null
  const row = body.features[0]?.attributes
  if (
    !row ||
    row.SSL !== id ||
    !Number.isSafeInteger(row.OBJECTID) ||
    row.OBJECTID <= 0 ||
    (row.DELCODE && row.DELCODE !== 'N')
  )
    throw invalidSourceRecord;
  return row
}

// Follow only this feature's own relationship in the District's Property and Land service.
function children(body, root) {
  const groups = body.relatedRecordGroups
  if (body.error || body.exceededTransferLimit || !Array.isArray(groups) || groups.length > 1)
    throw Error('Invalid related page')
  if (!groups.length) return []
  const group = groups[0]
  if (
    group.objectId !== root.OBJECTID ||
    group.exceededTransferLimit ||
    !Array.isArray(group.relatedRecords)
  )
    throw Error('Wrong or incomplete feature relationship')
  const ids = new Set()
  for (const { attributes: a } of group.relatedRecords) {
    if (
      a.SSL !== root.SSL ||
      !Number.isSafeInteger(a.OBJECTID) ||
      a.OBJECTID <= 0 ||
      ids.has(a.OBJECTID)
    )
      throw Error('Conflicting related lot or row ID')
    ids.add(a.OBJECTID)
  }
  return group.relatedRecords
}

const text = (x) =>
  String(x ?? '')
    .trim()
    .toUpperCase()
    .replace(/\s+/g, ' ')
const streetTypes =
  'St Ave Rd Ct Pl Ter Dr Cir Blvd Ln Pkwy Way Aly Mews Sq Trl Hwy Row Walk Plz'.split(' ')
function address(raw, unit) {
  const full = text(raw).replace(/, */g, ' ')
  const m =
    /^([1-9]\d*[A-Z]?) ([A-Z0-9 .'-]+) ([A-Z]+) (NE|NW|SE|SW)(?: (?:(?:#|UNIT |APT |STE |SUITE )\s*)?([A-Z0-9-]+))? (WASHINGTON) (DC) (\d{5})(?:-(\d{4}))?$/.exec(
      full,
    )
  if (
    !m ||
    /^(00000|99999)$/.test(m[8]) ||
    !/[A-Z]/.test(m[2]) ||
    /\b(?:UNKNOWN|UNASSIGNED|UNNAMED|TBD|UNDEFINED|NOT AVAILABLE|NOT ASSIGNED|NONE|NULL|VACANT|NO NAME|NO ADDRESS|N A|UNIT|APT|STE|PO BOX|NW|NE|SE|SW)\b/.test(
      m[2],
    )
  )
    throw invalidSourceRecord;
  const suffix = streetTypes.find((x) => x.toUpperCase() === m[3])
  if (!suffix) throw Error('Unknown street suffix')
  if (unit && m[5] && unit !== m[5]) throw invalidSourceRecord;
  const key = unit || m[5] || null
  if (!unit && m[5] && !/\d/.test(m[5]) && !/(?:#|UNIT |APT |STE |SUITE )/.test(full))
    throw invalidSourceRecord;
  if (
    key &&
    (!/^[A-Z0-9][A-Z0-9-]*$/.test(key) ||
      /^(?:0+|N-A|NONE|NA|NULL|TBD|UNKNOWN|UNIT|APT|STE|SUITE|BLDG|NW|NE|SE|SW)$/.test(key))
  )
    throw invalidSourceRecord;
  // The address schema cannot represent a standalone cardinal as a street name.
  const name = m[2]
  if (/\b[NSEW]\b/.test(name)) throw Error('Unsupported cardinal in street name')
  return {
    street_number: m[1],
    street_name: name,
    street_suffix_type: suffix,
    street_post_directional_text: m[4],
    street_pre_directional_text: null,
    unit_identifier: key,
    city_name: m[6],
    state_code: m[7],
    postal_code: m[8],
    plus_four_postal_code: m[9] || null,
    route_number: null,
    country_code: 'US',
    county_name: 'District of Columbia',
  }
}

function output({ input, writeJson, writeRelationship, readCapture }) {
  const link = (type, from, to) =>
    writeRelationship({ name: 'rel_' + type + '_' + from + '_' + to, type, from, to })
  const captures = new Map(input.captures.captures.map((c) => [c.name, c.request]))
  const source = (name) => 'source_http_request_' + name
  async function read(name, path) {
    const req = captures.get(name)
    if (
      !req ||
      req.url !== service + path ||
      req.method !== 'GET' ||
      !input.capture_documents?.[name]
    )
      throw Error('Missing or unexpected DC capture')
    const q = req.multiValueQueryString
    if (Object.values(q).some((v) => v.length !== 1) || q.f[0] !== 'json')
      throw Error('Malformed query')
    captures.delete(name)
    await writeJson(source(name), req)
    await link(
      'source_http_request_has_source_document',
      source(name),
      input.capture_documents[name],
    )
    return { q, body: JSON.parse(await readCapture(name)), req }
  }
  async function emit(type, value, page, name = type) {
    await writeJson(name, value)
    await link(type + '_has_source_http_request', name, source(page))
    return name
  }
  function done() {
    if (
      captures.size ||
      new Set(input.captures.captures.map((c) => c.name)).size !== input.captures.captures.length
    )
      throw invalidSourceRecord;
  }
  async function file(page, name) {
    const req = input.captures.captures.find((c) => c.name === page).request
    const original_url =
      req.url +
      '?' +
      Object.entries(req.multiValueQueryString)
        .map(
          ([k, v]) =>
            k +
            '=' +
            encodeURIComponent(v[0])
              .replace(/'/g, '%27')
              .replace(/\*/g, '%2A')
              .replace(/\(/g, '%28')
              .replace(/\)/g, '%29'),
        )
        .join('&')
    return emit('file', { name, original_url }, page, 'file_' + page)
  }
  return { link, emit, read, done, file }
}

async function lot(out, page, layer, optional = false) {
  const { body, q } = await out.read(page, layer + '/query')
  const m = /^SSL='([A-Z0-9 ]{8}\d{4})'$/.exec(q.where[0])
  if (!m || q.outFields[0] !== '*') throw Error('Invalid DC selector')
  return { id: m[1], row: parcel(body, m[1], optional) }
}
function premise(r) {
  const a = address(r.PREMISEADD, text(r.UNITNUMBER))
  if (
    (r.LOWNUMBER && text(r.LOWNUMBER) !== a.street_number) ||
    (r.STREETNAME && text(r.STREETNAME) !== text(a.street_name + ' ' + a.street_suffix_type)) ||
    (r.QDRNTNAME && text(r.QDRNTNAME) !== a.street_post_directional_text) ||
    (r.QUADRANT && text(r.QUADRANT) !== a.street_post_directional_text) ||
    (/CONDOMINIUM/.test(text(r.PROPTYPE)) && !a.unit_identifier)
  )
    throw Error('Conflicting parcel address or missing condo unit')
  return a
}
function property(r, a) {
  const kind = text(r.PROPTYPE)
  const p = {
    parcel_identifier: r.SSL,
    property_type: a.unit_identifier ? 'Unit' : 'LandParcel',
    property_legal_description_text: null,
  }
  if (kind.startsWith('RESIDENTIAL-')) p.property_usage_type = 'Residential'
  if (kind.startsWith('STORE-')) p.property_usage_type = 'RetailStore'
  if (kind.startsWith('OFFICE-')) p.property_usage_type = 'OfficeBuilding'
  if (kind.startsWith('HOTEL-')) p.property_usage_type = 'Hotel'
  if (kind.includes('CONDOMINIUM')) p.ownership_estate_type = 'Condominium'
  if (kind.startsWith('VACANT-TRUE')) p.build_status = 'VacantLand'
  else if (r.PHASEBUILD > 0 && /^(RESIDENTIAL-|STORE-|OFFICE-|HOTEL-)/.test(kind))
    p.build_status = 'Improved'
  const forms = {
    DET: 'SingleFamilyDetached',
    SEM: 'SingleFamilySemiDetached',
    ROW: 'TownhouseRowhouse',
  }
  const form = /^RESIDENTIAL-SINGLE FAMILY \((DET|SEM|ROW)/.exec(kind)
  if (form) p.structure_form = forms[form[1]]
  const units = /^RESIDENTIAL-(?:FLATS|CONVERSION) \(([1-9]\d*) UNIT/.exec(kind)
  if (units) {
    p.number_of_units = Number(units[1])
    p.number_of_units_type = [null, 'One', 'Two', 'Three', 'Four'][p.number_of_units] ?? null
  }
  return p
}
async function site(out, r, page) {
  const a = premise(r)
  if (
    !r.LOT ||
    r.SSL.slice(-4) !== r.LOT ||
    text(r.SQUARE) !== r.SSL.slice(0, 4).trim() ||
    text(r.SUFFIX) !== r.SSL.slice(4, 8).trim()
  )
    throw invalidSourceRecord;
  await out.emit('property', property(r, a), page)
  await out.emit('normalized_address', a, page)
  await out.link('property_has_address', 'property', 'normalized_address')
  const block = /^\d{4}$/.test(r.SQUARE) ? r.SQUARE + text(r.SUFFIX) : null
  await out.emit(
    'location',
    { township: null, range: null, section: null, block, lot: r.LOT },
    page,
  )
  await out.link('property_has_location', 'property', 'location')
}

async function taxes(out, r, file) {
  if (!/^\d{4}$/.test(r.CY1YEAR) || r.CY1YEAR !== r.CY2YEAR || Number(r.CY1YEAR) < 1900)
    throw Error('Missing or conflicting tax year')
  const current = Number(r.CY1YEAR)
  const valid = (n) => Number.isFinite(n) && n >= 0
  for (let i = 0; i <= 10; i++) {
    const y = i ? r['PY' + i + 'YEAR'] : r.CY1YEAR
    if (!y && !r['PY' + i + 'TAX']) continue
    if (String(current - i) !== y) throw Error('Inconsistent prior tax year')
    const tax = {
      tax_year: Number(y),
      property_building_amount: null,
      period_start_date: null,
      period_end_date: null,
      monthly_tax_amount: null,
    }
    const annual = i ? r['PY' + i + 'TAX'] : r.ANNUALTAX
    if (valid(annual)) tax.yearly_tax_amount = annual
    else if (annual != null) throw Error('Invalid annual tax')
    else if (!i && valid(r.CY1TAX) && valid(r.CY2TAX))
      tax.yearly_tax_amount = Math.round((r.CY1TAX + r.CY2TAX) * 100) / 100
    if (i <= 1) {
      const land = i ? r.OLDLAND : r.PHASELAND,
        building = i ? r.OLDIMPR : r.PHASEBUILD,
        total = i ? r.OLDTOTAL : r.ASSESSMENT
      if (
        valid(land) &&
        valid(building) &&
        valid(total) &&
        Math.abs(land + building - total) > 0.01
      )
        throw Error('Conflicting assessment total')
      if (valid(land)) tax.property_land_amount = land
      if (valid(building)) tax.property_building_amount = building
      if (valid(total)) tax.property_assessed_value_amount = total
    }
    // District class rates are per $100. Mixed-class shares are not a single rate.
    if (!i && valid(r.TAXRATE) && r.TAXRATE > 0 && !r.MIXEDUSE && !r.MIX1TXTYPE && !r.MIX2TXTYPE)
      tax.millage_rate = Number((10 * r.TAXRATE).toFixed(6))
    if (i > 1 && annual == null) continue
    const key = await out.emit('tax', tax, 'roll', 'tax_' + y)
    await out.link('property_has_tax', 'property', key)
    if (file) await out.link('tax_has_file', key, file)
  }
}

function transfer(date, amount, multiple, market) {
  if (date == null || date === -2208970800000) return null
  if (!Number.isSafeInteger(date) || date === 0) throw invalidSourceRecord;
  const d = new Date(date).toISOString().slice(0, 10)
  if (d === '1900-01-01' || d === '1899-12-30') return null
  const sale = { ownership_transfer_date: d }
  if (amount != null && (!Number.isFinite(amount) || amount < 0))
    throw invalidSourceRecord;
  if (!multiple && amount > 0) sale.purchase_price_amount = amount
  if (!multiple && market) sale.sale_type = 'TypicallyMotivated'
  return sale
}

async function owners(out, r) {
  const title = (s) => s.toLowerCase().replace(/\b[a-z]/g, (c) => c.toUpperCase())
  let i = 0
  for (const name of new Set([text(r.OWNERNAME), text(r.OWNNAME2)])) {
    if (!name || /\b(?:TRUSTEE|ET AL|C\/O|ATTN)\b|[;&/]/.test(name)) continue
    const match = /^([A-Z'-]+), ([A-Z'-]+)(?: ([A-Z][A-Z ]*))?$/.exec(name)
    let key
    if (/\b(?:LLC|L\.L\.C\.?|LP|LLP|INC\.?|LTD\.?|CORPORATION|ASSOCIATION|CORP\.?)$/.test(name)) {
      key = await out.emit(
        'company',
        { name, sunbiz_document_number: null },
        'roll',
        'company_' + ++i,
      )
      await out.link('company_has_property', key, 'property')
    } else if (match && !/\b(?:JR|SR|II|III|IV|TRUST|THE|AND)\b/.test(name)) {
      key = await out.emit(
        'person',
        {
          first_name: title(match[2]),
          middle_name: match[3] ? title(match[3]) : null,
          last_name: title(match[1]),
          birth_date: null,
          prefix_name: null,
          suffix_name: null,
          us_citizenship_status: null,
          veteran_status: null,
        },
        'roll',
        'person_' + ++i,
      )
      await out.link('person_has_property', key, 'property')
    }
  }
}
async function boundary(out, r) {
  const { body, q } = await out.read('boundary', '53/queryRelatedRecords')
  if (
    q.objectIds[0] !== String(r.OBJECTID) ||
    q.relationshipId[0] !== '13' ||
    q.outSR[0] !== '4326'
  )
    throw Error('Incorrect boundary selector')
  const rows = children(body, r)
  // The geometry schema describes one simple ring, never substitute a common footprint for a unit.
  if (rows.length !== 1 || rows[0].geometry?.rings?.length !== 1) return
  const ring = rows[0].geometry.rings[0]
  if (
    body.spatialReference?.wkid !== 4326 ||
    ring.length < 4 ||
    JSON.stringify(ring[0]) !== JSON.stringify(ring.at(-1))
  )
    throw invalidSourceRecord;
  const polygon = ring.map(([longitude, latitude]) => {
    if (
      !Number.isFinite(latitude) ||
      !Number.isFinite(longitude) ||
      latitude < 38 ||
      latitude > 40 ||
      longitude < -78 ||
      longitude > -76
    )
      throw invalidSourceRecord;
    return { latitude, longitude }
  })
  await out.emit('geometry', { polygon }, 'boundary')
  await out.link('parcel_has_geometry', 'parcel', 'geometry')
}
async function mapPreparedRecord(ctx) {
  const out = output(ctx)
  const { row: r } = await lot(out, 'roll', 53)
  await site(out, r, 'roll')
  await out.emit('parcel', { parcel_identifier: r.SSL }, 'roll')
  await out.link('property_has_parcel', 'property', 'parcel')
  await out.link(
    'property_has_file',
    'property',
    await out.file('roll', 'DC assessment roll ' + r.SSL),
  )
  if (!r.UNITNUMBER) await boundary(out, r)
  if (Number.isSafeInteger(r.LANDAREA) && r.LANDAREA > 0) {
    await out.emit(
      'lot',
      {
        lot_area_sqft: r.LANDAREA,
        lot_size_acre: r.LANDAREA / 43560,
        lot_type:
          r.LANDAREA > 10890 ? 'GreaterThanOneQuarterAcre' : 'LessThanOrEqualToOneQuarterAcre',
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
      },
      'roll',
    )
    await out.link('property_has_lot', 'property', 'lot')
  }
  const attachment_type = {
    SingleFamilyDetached: 'Detached',
    SingleFamilySemiDetached: 'SemiDetached',
  }[property(r, premise(r)).structure_form]
  if (attachment_type) {
    await out.emit(
      'structure',
      {
        attachment_type,
        architectural_style_type: null,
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
      },
      'roll',
    )
    await out.link('property_has_structure', 'property', 'structure')
  }
  await owners(out, r)
  await taxes(out, r)
  const exemption = { 1: 'Homestead', 2: 'Senior' }[r.HSTDCODE]
  if (exemption) {
    await out.emit('tax_jurisdiction', { jurisdiction_name: 'District of Columbia' }, 'roll')
    await out.emit(
      'tax_exemption',
      { exemption_type: exemption, tax_year: Number(r.CY1YEAR) },
      'roll',
    )
    await out.link('tax_has_tax_jurisdiction', 'tax_' + r.CY1YEAR, 'tax_jurisdiction')
    await out.link('tax_jurisdiction_has_tax_exemption', 'tax_jurisdiction', 'tax_exemption')
  }
  const multiple =
    !['IMPROVED', 'VACANT', 'VACANT LAND'].includes(text(r.SALETYPE)) ||
    /MULTI|ASSEMBL|PACKAGE|BULK|PORTFOLIO/.test(text(r.ACCEPTCODE))
  const sale = transfer(r.SALEDATE, r.SALEPRICE, multiple, text(r.ACCEPTCODE) === 'MARKET SALE')
  if (sale) {
    await out.emit('sales_history', sale, 'roll')
    await out.link('property_has_sales_history', 'property', 'sales_history')
    if (
      typeof r.INST_NO === 'string' &&
      /^[A-Z0-9-]+$/i.test(r.INST_NO) &&
      /[1-9]/.test(r.INST_NO) &&
      r.DEEDDATE === r.SALEDATE
    ) {
      await out.emit('deed', { instrument_number: r.INST_NO }, 'roll')
      await out.link('sales_history_has_deed', 'sales_history', 'deed')
    }
  }
  out.done()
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
