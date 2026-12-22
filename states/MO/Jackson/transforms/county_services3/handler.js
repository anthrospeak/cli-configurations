const url =
  'https://services3.arcgis.com/4LOAHoFXfea6Y3Et/arcgis/rest/services/Parcel_Information/FeatureServer/1/query'
const where = (id) => "PARID='" + id + "'"
function check(data, id) {
  if (
    data.error ||
    data.exceededTransferLimit ||
    !Array.isArray(data.features) ||
    data.features.length !== 1
  )
    throw invalidSourceRecord;
  const a = data.features[0].attributes
  if (
    !a ||
    a.PARID !== id ||
    a.parcel_id !== id ||
    a.Name?.replaceAll('-', '') !== id
  )
    throw invalidSourceRecord;
  if (
    a.CloakedParcel !== 0 ||
    a.HIDENAME !== 'N' ||
    a.RetiredByRecord ||
    a.RetiredRecord ||
    a.IsSeed
  )
    throw Error('Restricted or inactive parcel')
  if (!a.PARCEL_ADDRESS?.trim()) throw Error('No property address')
  return a
}

const clean = (s) =>
  String(s ?? '')
    .trim()
    .replace(/\s+/g, ' ')
    .toUpperCase()
const suffixes =
  'AVE BLVD ST RD TER PL LN DR CT CIR WAY TRL PKWY EXPY HWY SQ PT PASS LOOP TRFY FWY ROW WALK XING HLS VW CV PK PLZ PATH RUN HTS RDG'
    .split(' ')
    .filter((s) => s !== 'PK')
const direction = /^(N|NE|E|SE|S|SW|W|NW)$/
function address(line, city, state, zip, county = true) {
  const words = clean(line).replaceAll('.', '').split(' ')
  const number = words.shift(),
    pre = direction.test(words[0]) ? words.shift() : null
  let unit = null,
    post = null
  if (
    words.length > 2 &&
    !suffixes.includes(words.at(-1)) &&
    !direction.test(words.at(-1))
  ) {
    unit = words.pop().replace(/^#/, '')
    if (/^(UNIT|APT|STE|SUITE|#)$/.test(words.at(-1))) words.pop()
    if (!/^[A-Z0-9-]*\d[A-Z0-9-]*$/.test(unit) || /^0+$/.test(unit))
      throw invalidSourceRecord;
  }
  if (direction.test(words.at(-1))) post = words.pop()
  const suffix = words.pop(),
    street = words.join(' ')
  if (
    !/^[1-9]\d*[A-Z]?$/.test(number) ||
    !suffixes.includes(suffix) ||
    !/^[A-Z0-9 '-]+$/.test(street) ||
    words.some((w) => direction.test(w)) ||
    !/^[A-Z '-]+$/.test(city) ||
    !/^[A-Z]{2}$/.test(state) ||
    (county && state !== 'MO') ||
    !/^\d{5}(-\d{4})?$/.test(zip) ||
    /^00000/.test(zip) ||
    /\b(UNKNOWN|NONE|TBD|NOT ASSIGNED|NULL|UNASSIGNED|UNNAMED|UNK|VACANT|TEST|NO ADDRESS|ADDRESS PENDING|NA)\b/.test(
      [street, city, unit].join(' '),
    )
  )
    throw invalidSourceRecord;
  return {
    street_number: number,
    street_name: street,
    street_pre_directional_text: pre,
    street_post_directional_text: post,
    street_suffix_type: suffix[0] + suffix.slice(1).toLowerCase(),
    unit_identifier: unit,
    route_number: null,
    city_name: city,
    state_code: state,
    postal_code: zip.slice(0, 5),
    plus_four_postal_code: zip.slice(6) || null,
    ...(county ? { county_name: 'Jackson' } : {}),
    country_code: 'US',
  }
}

function writer({ input, writeJson, writeRelationship }, request) {
  const link = (type, from, to) =>
    writeRelationship({ type, from, to, name: 'rel_' + from + '_' + to })
  const emit = async (type, value, name = type) => {
    await writeJson(name, value)
    await link(type + '_has_source_http_request', name, 'source_http_request')
    return name
  }
  const evidence = async (title) => {
    await writeJson('source_http_request', request)
    await link(
      'source_http_request_has_source_document',
      'source_http_request',
      input.capture_documents.source,
    )
    await emit('file', {
      name: title,
      original_url: input.captures.sourceUrl.replaceAll('*', '%2A'),
    })
  }
  return { link, emit, evidence }
}

async function mapPreparedRecord(ctx) {
  const { input, readCapture } = ctx
  const request = input.captures.captures.find(
    (c) => c.name === 'source',
  )?.request
  const data = JSON.parse(await readCapture('source'))
  const id = data.features?.[0]?.attributes?.parcel_id
  const filter = request?.multiValueQueryString?.where
  if (
    request?.method !== 'GET' ||
    request.url !== url ||
    typeof id !== 'string' ||
    !/^\d{17}$/.test(id) ||
    filter?.length !== 1 ||
    filter[0] !== where(id)
  )
    throw invalidSourceRecord;
  const { link, emit, evidence } = writer(ctx, request)
  const attach = async (type, value, name = type) => {
    await emit(type, value, name)
    await link(
      'property_has_' + (type === 'normalized_address' ? 'address' : type),
      'property',
      name,
    )
  }

  const a = check(data, id)
  // Tyler separates street and city with two spaces for an empty unit, one for a printed unit.
  function parse(raw, county) {
    const parts =
      /^(.+?(?:\s(?:AVE|BLVD|ST|RD|TER|PL|LN|DR|CT|CIR|WAY|TRL|PKWY|EXPY|HWY|SQ|PT|PASS|LOOP|TRFY|FWY|ROW|WALK|XING|HLS|VW|CV|PLZ|PATH|RUN|HTS|RDG)))(?:\s+((?:(?:UNIT|APT|STE|SUITE) )?#?[A-Z0-9-]*\d[A-Z0-9-]*))?\s+([A-Z '-]+), ([A-Z]{2}) (\d{5}(?:-\d{4})?)$/.exec(
        clean(raw),
      )
    if (!parts) throw Error('Unrecognized Jackson address')
    return address(
      parts[1] + (parts[2] ? ' ' + parts[2] : ''),
      parts[3],
      parts[4],
      parts[5],
      county,
    )
  }
  const site = parse(a.PARCEL_ADDRESS, true)
  const legal = clean(a.LEGDESC) || null
  const units = [...String(legal).matchAll(/\bUNIT\s+#?([A-Z0-9-]+)/g)]
  if (
    (a.ParcelSubtype === 2 && !site.unit_identifier) ||
    units.some((m) => m[1] !== site.unit_identifier)
  )
    throw invalidSourceRecord;
  const use = clean(a.LUC_DESC)
  const condo = a.ParcelSubtype === 2 || use === 'SF CONDO'
  const vacant = use === 'VACANT RES LAND'
  const prop = {
    parcel_identifier: id,
    property_type: condo
      ? 'Condominium'
      : use === 'SF RESIDENCE'
        ? 'SingleFamily'
        : vacant
          ? 'VacantLand'
          : 'LandParcel',
    property_legal_description_text: legal,
  }
  if (condo) prop.ownership_estate_type = 'Condominium'
  if (['SF RESIDENCE', 'SF CONDO', 'VACANT RES LAND'].includes(use))
    prop.property_usage_type = 'Residential'
  if (a.RecordName?.trim()) prop.subdivision = a.RecordName.trim()
  const year = (s) =>
    /^(18|19|20)\d{2}$/.test(s) && +s <= new Date().getUTCFullYear() + 1
      ? +s
      : null
  if (year(a.YRBLT)) prop.property_structure_built_year = year(a.YRBLT)
  if (year(a.EFFYR)) prop.property_effective_built_year = year(a.EFFYR)
  if (vacant && a.YRBLT) throw Error('Conflicting building data')
  if (vacant) prop.build_status = 'VacantLand'
  else if (a.YRBLT) prop.build_status = 'Improved'
  if (!year(a.TAXYR)) throw invalidSourceRecord;
  const tax = {
    tax_year: a.TAXYR,
    property_building_amount: null,
    monthly_tax_amount: null,
    period_start_date: null,
    period_end_date: null,
  }
  for (const [source, field] of [
    ['ASDVAL', 'property_assessed_value_amount'],
    ['TAXVAL', 'property_taxable_value_amount'],
    ['MKTVAL', 'property_market_value_amount'],
  ]) {
    if (a[source] == null) continue
    if (!Number.isFinite(a[source]) || a[source] < 0)
      throw Error('Invalid ' + source)
    tax[field] = a[source]
  }
  if (Object.keys(tax).length === 5) throw invalidSourceRecord;
  await evidence('Jackson County Missouri parcel assessment')
  await emit('property', prop)
  await attach('normalized_address', site)
  await link('property_has_file', 'property', 'file')
  await attach('tax', tax)
  const block = /\b(?:BLK|BLOCK)\s+([A-Z0-9-]+)/.exec(legal)?.[1] || null
  const lots = [
    ...String(legal).matchAll(
      /\bLOTS?\s+([A-Z0-9-]+(?:\s*&\s*[A-Z0-9-]+)*)(?!\s*TO\b)\b/g,
    ),
  ]
  const location = {
    block,
    lot: lots.length === 1 ? lots[0][1] : null,
    section: null,
    range: null,
    township: null,
  }
  const point = data.features[0].centroid
  if (point) {
    if (
      !(point.x > -95 && point.x < -93 && point.y > 38 && point.y < 40) ||
      data.spatialReference?.wkid !== 4326
    )
      throw Error('Unexpected Jackson centroid')
    location.latitude = point.y
    location.longitude = point.x
  }
  await attach('location', location)

  await attach('parcel', { parcel_identifier: id })
  // The stated area unit domain is 1 = square feet, 2 = acres. Condo footprints are not land lots.
  if (!condo && (a.ACRES_1 > 0 || a.StatedArea > 0)) {
    const feet =
      a.StatedAreaUnit === 1 && a.StatedArea > 0 ? a.StatedArea : null
    const acres =
      a.ACRES_1 > 0 ? a.ACRES_1 : a.StatedAreaUnit === 2 ? a.StatedArea : null
    if (feet || acres)
      await attach('lot', {
        lot_type: (feet ? feet > 10890 : acres > 0.25)
          ? 'GreaterThanOneQuarterAcre'
          : 'LessThanOrEqualToOneQuarterAcre',
        lot_area_sqft: feet ? Math.round(feet) : null,
        lot_size_acre: acres,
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
  }
  // Comma-separated assessment columns represent parallel building lists.
  const columns = ['YRBLT', 'SFLA', 'RMBED', 'FULL_BATH', 'HALF_BATH'].map(
    (k) =>
      a[k] == null
        ? []
        : String(a[k])
            .split(',')
            .map((x) => x.trim()),
  )
  const count = Math.max(...columns.map((c) => c.length))
  if (count > 100 || columns.some((c) => c.length && c.length !== count))
    throw Error('Misaligned building columns')
  let serial = 0
  for (let n = 0; n < count; n++) {
    const [built, area, beds, full, half] = columns.map((c) => c[n])
    async function space(type, i, extra = {}) {
      const name = 'layout_' + ++serial
      await attach(
        'layout',
        {
          space_type: type,
          space_type_index: count > 1 ? n + 1 + '.' + i : String(i),
          is_finished: true,
          is_exterior: false,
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
          ...extra,
        },
        name,
      )
      return name
    }
    if (built && built !== '0' && !year(built))
      throw invalidSourceRecord;
    if (area && !/^\d+$/.test(area)) throw invalidSourceRecord;
    const level = {
      1: '1st Floor',
      2: '2nd Floor',
      3: '3rd Floor',
      4: '4th Floor',
    }[a.FloorDesignator]
    const parent =
      +area > 0
        ? await space('Living Area', 1, {
            built_year: year(built),
            livable_area_sq_ft: +area,
            ...(condo && level ? { floor_level: level } : {}),
          })
        : null
    for (const [type, value] of [
      ['Bedroom', beds],
      ['Full Bathroom', full],
      ['Half Bathroom / Powder Room', half],
    ]) {
      if (!value) continue
      if (!/^\d+$/.test(value) || +value > 100)
        throw Error('Invalid room count')
      for (let i = 1; i <= +value; i++) {
        const room = await space(type, i)
        if (parent) await link('layout_has_layout', parent, room)
      }
    }
  }
  const owner = clean(a.OWNER_NAMES).replace(/[, ]+$/, '')
  let ownerType, ownerName
  if (
    /\b(?:LLC|INC|CORP|LP|LTD|FOUNDATION|ASSOCIATION|TRUST COMPANY)\b/.test(
      owner,
    ) &&
    !owner.includes(',')
  ) {
    ownerType = 'company'
    ownerName = await emit('company', {
      name: owner,
      sunbiz_document_number: null,
    })
  } else {
    // Tyler prints surname first. Never expand a shared surname or a trust.
    const match =
      /^([A-Z]{2,}) ([A-Z]{2,})(?: ([A-Z]+))?(?: (SR|JR|II|III|IV))?$/.exec(
        owner,
      )
    const title = (s) => (s ? s[0] + s.slice(1).toLowerCase() : null)
    if (
      match &&
      !/\b(?:ESTATE|TRUST|TRUSTEE|BANK|LLP|ET AL|CITY|COUNTY|HOMES|PROPERTIES|INVESTMENTS|CHURCH|SCHOOL|COMPANY|UNKNOWN|LIVING|GROUP|AUTHORITY|HOLDINGS|PARTNERS|ENTERPRISES)\b/.test(
        owner,
      )
    ) {
      const suffix =
        match[4] || (/^(?:SR|JR|II|III|IV)$/.test(match[3]) ? match[3] : null)
      ownerType = 'person'
      ownerName = await emit('person', {
        last_name: title(match[1]),
        first_name: title(match[2]),
        middle_name: match[3] === suffix ? null : title(match[3]),
        suffix_name: { SR: 'Sr.', JR: 'Jr.' }[suffix] || suffix,
        prefix_name: null,
        birth_date: null,
        us_citizenship_status: null,
        veteran_status: null,
      })
    }
  }
  if (ownerName) {
    await link(ownerType + '_has_property', ownerName, 'property')
    let mail
    try {
      mail = parse(a.OWNER_ADDRESS, false)
    } catch {
      /* PO boxes and unparseable mail stay in the source. */
    }
    if (mail) {
      await emit('normalized_address', mail, 'normalized_address_mail')
      await link(
        ownerType + '_has_mailing_address',
        ownerName,
        'normalized_address_mail',
      )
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
