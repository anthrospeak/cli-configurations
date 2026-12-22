const url =
  'https://maps8.stlouis-mo.gov/arcgis/rest/services/ASSESSOR/Assessor_Public_Parcels/MapServer/11/query'
const field = 'ParcelId'
const clean = (value) =>
  String(value ?? '')
    .trim()
    .replace(/\s+/g, ' ')
    .toUpperCase()
function one(data) {
  if (
    data.error ||
    data.exceededTransferLimit ||
    data.features?.length !== 1 ||
    !data.features[0]?.attributes
  )
    throw invalidSourceRecord;
  return data.features[0].attributes
}
function checkId(id) {
  if (typeof id !== 'string' || !/^\d{11}$/.test(id) || /^0+$/.test(id))
    throw invalidSourceRecord;
  return id
}

function query(id) {
  return {
    where: [field + "='" + checkId(id) + "'"],
    outFields: ['*'],
    returnGeometry: ['true'],
    outSR: ['4326'],
    f: ['json'],
  }
}
function select(data, id) {
  const a = one(data)
  if (a[field] !== checkId(id) || !clean(a.SITEADDR))
    throw invalidSourceRecord;
  return a
}

function saleDate(a) {
  if (!a.ResSaleDate) return null
  if (!Number.isSafeInteger(a.ResSaleDate) || a.ResSaleDate % 86400000 !== 0)
    throw Error('Invalid residential sale date')
  const iso = new Date(a.ResSaleDate).toISOString().slice(0, 10)
  if (iso <= '1901-01-01' || (a.LastDate && a.ResSaleDate > a.LastDate))
    throw Error('Unsupported sale date')
  return iso
}
function reference(a) {
  return (
    a.RecDailyDate === a.ResSaleDate &&
    /^\d+$/.test(a.RecBookNum) &&
    Number(a.RecBookNum) > 0 &&
    Number.isSafeInteger(a.RecPageNum) &&
    a.RecPageNum > 0
  )
}
function allocation(a) {
  const date = saleDate(a)
  if (!date || !a.ResSalePrice || a.ResSalePrice <= 1) return null
  if (!Number.isFinite(a.ResSalePrice)) throw Error('Invalid consideration')
  const parts = [
    "(ResSaleDate = DATE '" +
      date +
      "' AND ResSalePrice=" +
      a.ResSalePrice +
      ')',
  ]
  if (reference(a))
    parts.push(
      "(RecBookNum='" + a.RecBookNum + "' AND RecPageNum=" + a.RecPageNum + ')',
    )
  if (
    a.RecDailyDate === a.ResSaleDate &&
    Number.isSafeInteger(a.RecDailyNum) &&
    a.RecDailyNum > 0
  )
    parts.push(
      "(RecDailyDate = DATE '" +
        date +
        "' AND RecDailyNum=" +
        a.RecDailyNum +
        ')',
    )
  return { where: [parts.join(' OR ')], returnCountOnly: ['true'], f: ['json'] }
}
function count(data) {
  if (
    data.error ||
    data.exceededTransferLimit ||
    !Number.isSafeInteger(data.count) ||
    data.count < 1
  )
    throw Error('Invalid sale allocation count')
  return data.count
}

function address(line, zip = null, city = null, state = 'MO', mail = false) {
  const bad =
    /\b(?:UNKNOWN|NOT KNOWN|UNIDENTIFIED|UNDETERMINED|ADDRESS NOT FOUND|UNASSIGNED|UNNAMED|UNAVAILABLE|TBA|TBD|NONE|NULL|UNK|UNKN|NA|VACANT|TEST|NOT AVAILABLE|NOT ASSIGNED|NO ADDRESS|NO SITUS|UNADDRESSED|PENDING|PLACEHOLDER)\b/
  const s = clean(line)
  const m =
    /^([1-9]\d*[A-Z]?) (?:(N|S|E|W|NE|NW|SE|SW) )?([A-Z0-9][A-Z0-9' -]*?) (ST|AV|AVE|PL|BLVD|DR|LN|CT|CIR|RD|HWY|WAY|TER|PLZ|PKWY|SQ|TRL|WALK|ALY)(?: (N|S|E|W|NE|NW|SE|SW))?(?: (?:UNIT |APT |STE |SUITE |#)([A-Z0-9-]+))?$/.exec(
      s,
    ) ||
    (mail && /^([1-9]\d*[A-Z]?) (?:(N|S|E|W) )?([A-Z]{4,})$/.exec(s))
  if (
    !m ||
    bad.test(s) ||
    /\b(?:APT|UNITS?|STE|SUITE|LOT|BLDG)\b/.test(m[3]) ||
    /^0+$/.test(m[3]) ||
    (m[6] && (!/^[A-Z0-9]/.test(m[6]) || /^0+$/.test(m[6])))
  )
    throw invalidSourceRecord;
  const z = clean(zip)
  if (z && !(mail ? /^(?!00000)\d{5}(-\d{4})?$/ : /^631\d{2}$/).test(z))
    throw Error('Invalid ZIP')
  if (
    mail &&
    (!/^[A-Z][A-Z .'-]+$/.test(city) ||
      bad.test(city) ||
      !/^[A-Z]{2}$/.test(state) ||
      !z)
  )
    throw Error('Invalid mailing locality')
  return {
    street_number: m[1],
    street_pre_directional_text: m[2] || null,
    street_name: m[3],
    street_suffix_type: !m[4]
      ? null
      : m[4] === 'AV'
        ? 'Ave'
        : m[4][0] + m[4].slice(1).toLowerCase(),
    street_post_directional_text: m[5] || null,
    unit_identifier: m[6] || null,
    city_name: city,
    state_code: state,
    postal_code: z.slice(0, 5) || null,
    plus_four_postal_code: z.slice(6) || null,
    country_code: 'US',
    route_number: null,
    ...(mail ? {} : { county_name: 'St. Louis city' }),
  }
}

function output({ input, writeJson, writeRelationship, readCapture }) {
  const link = (type, from, to) =>
    writeRelationship({ name: 'rel_' + from + '_' + to, type, from, to })
  const emit = async (type, value, name = type) => {
    await writeJson(name, value)
    await link(
      type + '_has_source_http_request',
      name,
      'source_http_request_source',
    )
  }
  const attach = async (type, value) => {
    await emit(type, value)
    await link(
      'property_has_' + (type === 'normalized_address' ? 'address' : type),
      'property',
      type,
    )
  }
  const evidence = async (key, q, title) => {
    const caps = input.captures.captures.filter((c) => c.name === key),
      r = caps[0]?.request,
      actual = r?.multiValueQueryString ?? {}
    if (
      caps.length !== 1 ||
      r.method !== 'GET' ||
      r.url !== url ||
      Object.keys(actual).length !== Object.keys(q).length ||
      Object.keys(q).some(
        (k) => JSON.stringify(actual[k]) !== JSON.stringify(q[k]),
      )
    )
      throw Error('Unexpected request for ' + key)
    const src = 'source_http_request_' + key
    await writeJson(src, r)
    await link(
      'source_http_request_has_source_document',
      src,
      input.capture_documents[key],
    )
    const original_url =
      url +
      '?' +
      Object.entries(q)
        .map(
          ([k, [v]]) =>
            k +
            '=' +
            encodeURIComponent(v)
              .replaceAll("'", '%27')
              .replaceAll('*', '%2A')
              .replaceAll('(', '%28')
              .replaceAll(')', '%29'),
        )
        .join('&')
    await writeJson('file_' + key, { name: title, original_url })
    await link('file_has_source_http_request', 'file_' + key, src)
    return JSON.parse(await readCapture(key))
  }
  return { emit, attach, link, evidence }
}

function details(a) {
  const raw = clean(a.SITEADDR)
  const street = clean(
    [a.LowAddrNum, a.StPreDir, a.StName, a.StType, a.StSufDir].join(' '),
  )
  if (
    !Number.isSafeInteger(a.LowAddrNum) ||
    a.LowAddrNum < 1 ||
    !clean(a.StName) ||
    !clean(a.StType) ||
    (a.HighAddrNum && a.HighAddrNum !== a.LowAddrNum) ||
    clean(a.LowAddrSuf) ||
    clean(a.HighAddrSuf) ||
    (clean(a.Location) && clean(a.Location) !== raw)
  )
    throw invalidSourceRecord;
  const unit = clean(a.StdUnitNum).replace(/^(?:UNIT |APT |#)/, '')
  const legal = clean(
    [a.LegalDesc1, a.LegalDesc2, a.LegalDesc3, a.LegalDesc4, a.LegalDesc5].join(
      ' ',
    ),
  )
  const alt = clean(a.LRMSUnitNum).replace(/^(?:UNIT |APT |#)/, '')
  const legalUnits = [...legal.matchAll(/\bUNIT +#?([A-Z0-9-]+)\b/g)]
  if (
    (alt && alt !== unit) ||
    (a.Condominium && !unit) ||
    (/\bUNITS?\b/.test(legal) &&
      (!unit ||
        legalUnits.length !== 1 ||
        legalUnits[0][1] !== unit ||
        /\bUNITS\b|\bUNIT +#?[A-Z0-9-]+ (?:&|AND|THRU|TO) /.test(legal)))
  )
    throw invalidSourceRecord;
  // A bare compass point can also repeat a street directional.
  if (
    unit &&
    [clean(a.StPreDir), clean(a.StSufDir)].includes(unit) &&
    !alt &&
    !legalUnits.length
  )
    throw invalidSourceRecord;
  if (
    ![
      street,
      ...(unit
        ? [' ', ' #', ' UNIT ', ' APT ', ' STE '].map((s) => street + s + unit)
        : []),
    ].includes(raw)
  )
    throw invalidSourceRecord;
  const site = address(
    street + (unit ? ' #' + unit : ''),
    a.ZIP === 0 ? null : a.ZIP,
  )
  if (
    site.street_name !== clean(a.StName) ||
    (site.street_pre_directional_text || '') !== clean(a.StPreDir) ||
    (site.street_post_directional_text || '') !== clean(a.StSufDir)
  )
    throw invalidSourceRecord;
  const prop = {
    property_type: unit ? 'Unit' : 'LandParcel',
    parcel_identifier: a.ParcelId,
    property_legal_description_text: legal || null,
  }
  if (clean(a.Zoning)) prop.zoning = clean(a.Zoning)
  if (Number.isSafeInteger(a.NbrOfUnits) && a.NbrOfUnits > 0)
    prop.number_of_units = a.NbrOfUnits
  if ([1110, 1114, 1120].includes(a.AsrLandUse1))
    prop.property_usage_type = 'Residential'
  if (
    a.FirstYearBuilt === a.LastYearBuilt &&
    Number.isInteger(a.FirstYearBuilt) &&
    a.FirstYearBuilt > 1700 &&
    a.FirstYearBuilt < 2100 &&
    !a.VacantLot
  )
    prop.property_structure_built_year = a.FirstYearBuilt
  const sub = clean(a.LegalDesc3).match(/^([A-Z0-9.' -]+? ADDN)(?: LOT|$)/)
  if (sub) prop.subdivision = sub[1]
  const lot =
    clean(a.LegalDesc4).match(/^LOT (.+?)(?: BOUND .*)?$/)?.[1] ||
    clean(a.LegalDesc3).match(/ ADDN LOT (.+)$/)?.[1] ||
    null
  const loc = {
    block: a.CityBlock > 0 ? String(a.CityBlock) : null,
    lot,
    section: null,
    township: null,
    range: null,
  }
  return { site, prop, loc }
}

function taxes(a) {
  const amounts = [
    'AsdLand',
    'AsdImprove',
    'AsdTotal',
    'BillLand',
    'BillImprove',
    'BillTotal',
    'BillTaxAmt',
  ]
  if (
    !Number.isInteger(a.BillYear) ||
    a.BillYear < 1901 ||
    a.BillYear > 2100 ||
    amounts.some((k) => !Number.isFinite(a[k]) || a[k] < 0) ||
    a.AsdLand + a.AsdImprove !== a.AsdTotal ||
    a.BillLand + a.BillImprove !== a.BillTotal ||
    (!a.BillTotal && !a.AsdTotal && !a.BillTaxAmt)
  )
    throw Error('Missing or conflicting assessment')
  const tax = {
    tax_year: a.BillYear,
    property_land_amount: a.AsdLand,
    property_building_amount: a.AsdImprove,
    property_assessed_value_amount: a.AsdTotal,
    property_taxable_value_amount: a.BillTotal,
    yearly_tax_amount: a.BillTaxAmt,
    monthly_tax_amount: null,
    period_start_date: null,
    period_end_date: null,
  }
  const market = ['AprLand', 'AprResImprove', 'AprComImprove', 'AprAgrImprove']
  if (
    !a.IsAbatedProperty &&
    !a.AprExemptLand &&
    !a.AprExemptImprove &&
    market.every((k) => Number.isFinite(a[k]) && a[k] >= 0) &&
    a.AprLand === a.AprResLand + a.AprComLand + a.AprAgrLand &&
    market.some((k) => a[k] > 0)
  )
    tax.property_market_value_amount = market.reduce((t, k) => t + a[k], 0)
  return tax
}

async function boundary(data, { emit, link }, loc) {
  const { geometry, centroid } = data.features[0]
  function point(x, y) {
    if (
      data.spatialReference?.wkid !== 4326 ||
      !Number.isFinite(x) ||
      !Number.isFinite(y) ||
      x <= -90.34 ||
      x >= -90.15 ||
      y <= 38.51 ||
      y >= 38.8
    )
      throw Error('Unexpected city parcel coordinates')
    return { longitude: x, latitude: y }
  }
  const center = centroid ? point(centroid.x, centroid.y) : {}
  Object.assign(loc, center)
  if (geometry?.rings?.length === 1) {
    const polygon = geometry.rings[0].map((p) => point(...p))
    if (
      polygon.length < 4 ||
      JSON.stringify(polygon[0]) !== JSON.stringify(polygon.at(-1))
    )
      throw Error('Invalid city parcel ring')
    await emit('geometry', { polygon, ...center })
    await link('parcel_has_geometry', 'parcel', 'geometry')
  }
}
function lot(sqft, frontage, dimensions) {
  const size = sqft / 43560
  const depth = clean(dimensions).match(/ X (\d+) ?FT$/)
  return {
    lot_type:
      size > 0.25
        ? 'GreaterThanOneQuarterAcre'
        : 'LessThanOrEqualToOneQuarterAcre',
    lot_size_acre: size,
    lot_area_sqft: sqft,
    lot_length_feet:
      Number.isInteger(frontage) && frontage > 0 ? frontage : null,
    lot_width_feet: depth ? Number(depth[1]) : null,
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

async function owners(a, { emit, link }) {
  const name = clean(a.OwnerName)
  if (
    !name ||
    clean(a.OwnerName2) ||
    /\b(?:TRUST|TRUSTEE|ESTATE|ET AL|UNKNOWN|C\/O)\b/.test(name)
  )
    return
  const parties = []
  if (!name.includes(' & ') && /\b(?:LLC|INC|CORP|LTD|LP|LLP)\.?$/.test(name))
    parties.push(['company', { name, sunbiz_document_number: null }])
  else {
    const title = (s) => (s ? s[0] + s.slice(1).toLowerCase() : null)
    const parts = name.split(' & ')
    for (const part of parts) {
      const m =
        /^([A-Z]{2,}), ([A-Z]{2,})(?: ([A-Z]+?))?(?: (JR|SR|II|III|IV))?$/.exec(
          part,
        )
      if (!m) continue
      const suffix = m[4] || (/^(JR|SR|II|III|IV)$/.test(m[3]) ? m[3] : null)
      parties.push([
        'person',
        {
          last_name: title(m[1]),
          first_name: title(m[2]),
          middle_name: m[3] === suffix ? null : title(m[3]),
          suffix_name: { JR: 'Jr.', SR: 'Sr.' }[suffix] || suffix,
          prefix_name: null,
          birth_date: null,
          veteran_status: null,
          us_citizenship_status: null,
        },
      ])
    }
  }
  if (!parties.length) return
  let mail
  try {
    mail = address(
      a.OwnerAddr,
      a.OwnerZIP,
      clean(a.OwnerCity),
      clean(a.OwnerState),
      true,
    )
  } catch {
    /* Leave partial or non-street mailing information in the capture. */
  }
  if (mail) await emit('normalized_address', mail, 'normalized_address_mail')
  for (const [i, [type, value]] of parties.entries()) {
    const key = type + '_' + i
    await emit(type, value, key)
    await link(type + '_has_property', key, 'property')
    if (mail)
      await link(type + '_has_mailing_address', key, 'normalized_address_mail')
  }
}

async function mapPreparedRecord(ctx) {
  const out = output(ctx),
    { emit, attach, link, evidence } = out
  const where = ctx.input.captures.captures.find((c) => c.name === 'source')
    ?.request?.multiValueQueryString?.where?.[0]
  const id = new RegExp('^' + field + "='([0-9]{11})'$").exec(where)?.[1]
  const data = await evidence(
    'source',
    query(id),
    'City of St. Louis assessor parcel',
  )
  const a = select(data, id)
  const { site, prop, loc } = details(a)

  await emit('property', prop)
  await attach('normalized_address', site)
  await link('property_has_file', 'property', 'file_source')

  await attach('parcel', { parcel_identifier: id })
  await boundary(data, out, loc)

  if (
    !site.unit_identifier &&
    !a.Condominium &&
    Number.isSafeInteger(a.SQFT) &&
    a.SQFT > 0
  )
    await attach('lot', lot(a.SQFT, a.Frontage, a.LegalDesc2))
  await owners(a, out)
  if (
    [a.NbrOfBldgsRes, a.NbrOfBldgsCom].every(
      (n) => Number.isSafeInteger(n) && n >= 0,
    ) &&
    a.NbrOfBldgsRes + a.NbrOfBldgsCom > 0
  ) {
    const structure = Object.fromEntries(
      [
        'architectural_style_type',
        'attachment_type',
        'exterior_wall_material_primary',
        'exterior_wall_material_secondary',
        'exterior_wall_condition',
        'exterior_wall_insulation_type',
        'flooring_material_primary',
        'flooring_material_secondary',
        'subfloor_material',
        'flooring_condition',
        'interior_wall_structure_material',
        'interior_wall_surface_material_primary',
        'interior_wall_surface_material_secondary',
        'interior_wall_finish_primary',
        'interior_wall_finish_secondary',
        'interior_wall_condition',
        'roof_covering_material',
        'roof_underlayment_type',
        'roof_structure_material',
        'roof_design_type',
        'roof_condition',
        'roof_age_years',
        'gutters_material',
        'gutters_condition',
        'roof_material_type',
        'foundation_type',
        'foundation_material',
        'foundation_waterproofing',
        'foundation_condition',
        'ceiling_structure_material',
        'ceiling_surface_material',
        'ceiling_insulation_type',
        'ceiling_height_average',
        'ceiling_condition',
        'exterior_door_material',
        'interior_door_material',
        'window_frame_material',
        'window_glazing_type',
        'window_operation_type',
        'window_screen_material',
        'primary_framing_material',
        'secondary_framing_material',
        'structural_damage_indicators',
      ].map((k) => [k, null]),
    )
    structure.number_of_buildings = a.NbrOfBldgsRes + a.NbrOfBldgsCom
    await attach('structure', structure)
  }
  if (Object.values(loc).some((v) => v != null)) await attach('location', loc)
  if (a.BillYear) await attach('tax', taxes(a))
  const date = saleDate(a)
  const q = allocation(a)
  if (ctx.input.captures.captures.length !== (q ? 2 : 1))
    throw invalidSourceRecord;
  if (date) {
    const sale = { ownership_transfer_date: date }
    if (q) {
      const n = count(
        await evidence(
          'allocation',
          q,
          'City of St. Louis parcel count for reported consideration and recording',
        ),
      )
      if (n === 1 && !a.NbrOfSubAccts && !a.NbrOfCondos)
        sale.purchase_price_amount = a.ResSalePrice
      await link('property_has_file', 'property', 'file_allocation')
    }
    await attach('sales_history', sale)
    if (q)
      await link(
        'sales_history_has_source_http_request',
        'sales_history',
        'source_http_request_allocation',
      )
    if (reference(a)) {
      await emit('deed', { book: a.RecBookNum, page: String(a.RecPageNum) })
      await link('sales_history_has_deed', 'sales_history', 'deed')
      await link('deed_has_file', 'deed', 'file_source')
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
