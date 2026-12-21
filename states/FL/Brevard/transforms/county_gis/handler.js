const url =
  'https://gis.brevardfl.gov/gissrv/rest/services/Base_Map/Parcel_New_WKID2881/MapServer/5/query'
const query = (id) => ({
  returnGeometry: ['false'],
  outFields: ['*'],
  f: ['json'],
  where: ["PARCEL_ID='" + id + "'"],
})

const text = (value) =>
  String(value ?? '')
    .trim()
    .replace(/\s+/g, ' ')
function parcelId(value) {
  if (
    typeof value !== 'string' ||
    !/^\d{2}[ A-Z]?\d{4}-[A-Z0-9]+(?:-[A-Z0-9.*]+)+$/i.test(value.trim())
  )
    throw Error('Expected Brevard parcel ID as text')
  return value.trim().toUpperCase()
}
function required(value) {
  const v = text(value)
  if (
    !v ||
    /^(?:0+|N\/?A|NONE|NULL|UNKNOWN|UNASSIGNED|UNAVAILABLE|VACANT|NO (?:SITUS|ADDRESS)|NOT AVAILABLE|TBD|ADDRESS PENDING|REDACTED|EXEMPT|CONFIDENTIAL|[-*]+)$/i.test(
      v,
    )
  )
    throw invalidSourceRecord;
  return v
}
function record(data, id) {
  if (data.error || data.exceededTransferLimit || data.features?.length !== 1)
    throw invalidSourceRecord;
  const row = data.features[0].attributes
  if (text(row.PARCEL_ID) !== id) throw invalidSourceRecord;

  if (
    !/^\d{7}$/.test(text(row.TaxAcct)) ||
    row.TaxAcct !== row.PROPERTY_ID ||
    [row.Name, row.OWNER_PARCEL_ID].some((v) => text(v) && text(v) !== id) ||
    (row.OWNER_RENUMBER && row.OWNER_RENUMBER !== row.TaxAcct)
  )
    throw invalidSourceRecord;
  const number = required(row.STREET_NUMBER),
    street = required(row.STREET_NAME),
    city = required(row.CITY),
    zip = required(row.ZIP_CODE)
  if (
    !/^[1-9]\d*[A-Z]?$/.test(number) ||
    !/^3[234]\d{3}$/.test(zip) ||
    !/[a-z]/i.test(city) ||
    (text(row.STATE) && text(row.STATE) !== 'FL') ||
    (text(row.STREET_DIRECTION_PREFIX) &&
      !/^(?:[NS][EW]?|[EW])$/.test(text(row.STREET_DIRECTION_PREFIX))) ||
    /#|\b(?:APT|UNIT|STE)\b/.test(street)
  )
    throw invalidSourceRecord;
  const unit = text(row.CONDO_NUMBER)
  if (row.CONDONUMBER && Number(unit) !== row.CONDONUMBER)
    throw invalidSourceRecord;
  if (unit) required(unit)
  return row
}

async function mapPreparedRecord({ input, readCapture, writeJson, writeRelationship }) {
  const captures = input.captures.captures
  if (captures.length !== 1 || captures[0].name !== 'parcel')
    throw invalidSourceRecord;
  const req = captures[0].request
  const data = JSON.parse(await readCapture('parcel'))
  const id = parcelId(data.features?.[0]?.attributes?.PARCEL_ID)
  const row = record(data, id)
  const fields = query(id),
    values = req.multiValueQueryString
  if (
    req.url !== url ||
    req.method !== 'GET' ||
    Object.keys(values).length !== Object.keys(fields).length ||
    Object.keys(fields).some((k) => values[k]?.length !== 1 || values[k][0] !== fields[k][0])
  )
    throw Error('Wrong parcel capture request')
  const link = (type, from, to) =>
    writeRelationship({ type, from, to, name: 'rel_' + from + '_to_' + to + '_' + type })
  const source = 'source_http_request_parcel'
  await writeJson(source, req)
  await link('source_http_request_has_source_document', source, input.capture_documents.parcel)
  async function emit(name, data) {
    await writeJson(name, data)
    await link(name.replace(/_\d+$/, '') + '_has_source_http_request', name, source)
  }
  function streetType(type) {
    const word = text(type)
    const full = {
      DRIVE: 'DR',
      STREET: 'ST',
      AVENUE: 'AVE',
      ROAD: 'RD',
      BOULEVARD: 'BLVD',
      COURT: 'CT',
      CIRCLE: 'CIR',
      LANE: 'LN',
      PLACE: 'PL',
      TERRACE: 'TER',
      PARKWAY: 'PKWY',
      TRAIL: 'TRL',
      HIGHWAY: 'HWY',
    }
    const abbr = full[word] || word
    return abbr ? abbr[0] + abbr.slice(1).toLowerCase() : null
  }

  const card = row
  const address = {
    street_number: text(card.STREET_NUMBER),
    street_pre_directional_text: text(card.STREET_DIRECTION_PREFIX) || null,
    street_name: text(card.STREET_NAME),
    street_suffix_type: streetType(card.STREET_TYPE),
    street_post_directional_text: null,
    unit_identifier: text(card.CONDO_NUMBER) || null,
    city_name: text(card.CITY),
    postal_code: text(card.ZIP_CODE),
    county_name: 'Brevard',
    state_code: 'FL',
    country_code: 'US',
    plus_four_postal_code: null,
    route_number: null,
  }
  await emit('normalized_address', address)
  await emit('property', {
    parcel_identifier: id,
    property_type: 'LandParcel',
    property_legal_description_text: text(card.LEGAL_DESC) || null,
    subdivision: text(card.SUBDIVISION_NAME) || undefined,
    property_usage_type: card.USE_CODE === '0110' ? 'Residential' : undefined,
    build_status: card.LIV_AREA > 0 ? 'Improved' : undefined,
  })
  await link('property_has_address', 'property', 'normalized_address')
  await emit('location', {
    township: text(card.TOWNSHIP) || null,
    range: text(card.RANGE) || null,
    section: text(card.SECTION) || null,
    block: text(card.BLOCK) === '*' ? null : text(card.BLOCK) || null,
    lot: text(card.LOT) || null,
  })
  await link('property_has_location', 'property', 'location')
  await emit('file', {
    name: 'Brevard County parcel',
    original_url: input.captures.sourceUrl.replaceAll('*', '%2A'),
  })
  await link('property_has_file', 'property', 'file')
  await emit('parcel', { parcel_identifier: id })
  await link('property_has_parcel', 'property', 'parcel')
  // The parcel layer reports component values without a roll year.
  if ([card.LAND_VALUE, card.BLDG_VALUE].every((v) => Number.isFinite(v) && v >= 0)) {
    await emit('tax', {
      tax_year: null,
      property_land_amount: card.LAND_VALUE,
      property_building_amount: card.BLDG_VALUE,
      monthly_tax_amount: null,
      period_start_date: null,
      period_end_date: null,
    })
    await link('property_has_tax', 'property', 'tax')
    if (card.HOMESTEAD_VALUE > 0 || card.OTHER_EXEMPTION_VALUE > 0) {
      await emit('tax_jurisdiction', {
        jurisdiction_name: 'Brevard County',
        jurisdiction_type: 'County',
      })
      await link('tax_has_tax_jurisdiction', 'tax', 'tax_jurisdiction')
      for (const [index, value] of [card.HOMESTEAD_VALUE, card.OTHER_EXEMPTION_VALUE].entries()) {
        if (!Number.isFinite(value) || value <= 0) continue
        const name = 'tax_exemption_' + index
        await emit(name, {
          tax_year: null,
          exemption_type: index === 0 ? 'Homestead' : null,
          exemption_value: value,
        })
        await link('tax_jurisdiction_has_tax_exemption', 'tax_jurisdiction', name)
      }
    }
  }
  if (Number.isFinite(card.ACRES) && card.ACRES > 0) {
    await emit('lot', {
      lot_area_sqft: null,
      lot_size_acre: card.ACRES || undefined,
      lot_type: card.ACRES > 0.25 ? 'GreaterThanOneQuarterAcre' : 'LessThanOrEqualToOneQuarterAcre',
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
    await link('property_has_lot', 'property', 'lot')
  }
  const owners = [...new Set([card.OWNER_NAME1, card.OWNER_NAME2].map(text).filter(Boolean))]
  const proper = (s) => s.toLowerCase().replace(/\b[a-z]/g, (c) => c.toUpperCase())
  let mail = false
  for (const [i, owner] of owners.entries()) {
    const org = /\b(LLC|INC|CORP|TRUST|LP|ASSOCIATION|COMPANY)\b/.test(owner)
    const type = org ? 'company' : 'person'
    const name = type + '_' + i
    if (org) await emit(name, { name: owner, sunbiz_document_number: null })
    else {
      const person = /^([A-Z][A-Z '-]*), ([A-Z][A-Z'-]*)(?: ([A-Z][A-Z '.-]*))?$/.exec(owner)
      if (!person) continue
      await emit(name, {
        last_name: proper(person[1]),
        first_name: proper(person[2]),
        middle_name: person[3] ? proper(person[3]) : null,
        birth_date: null,
        prefix_name: null,
        suffix_name: null,
        us_citizenship_status: null,
        veteran_status: null,
      })
    }
    await link(type + '_has_property', name, 'property')
    const street = text(card.OWNER_STREET_NAME)
    const parts = street.match(/^(\d+) (?:(N|W|S|E|NE|NW|SE|SW) )?(.+) ([A-Z]{2,4})$/)
    if (
      !parts ||
      !text(card.OWNER_CITY) ||
      (text(card.OWNER_ADDRESS2) && !/^C\/O [A-Z .'-]+$/.test(text(card.OWNER_ADDRESS2))) ||
      card.OWNER_STATE !== 'FL' ||
      !/^\d{5}$/.test(card.OWNER_ZIP5)
    )
      continue
    const same =
      !address.unit_identifier &&
      street ===
        [card.STREET_NUMBER, card.STREET_DIRECTION_PREFIX, card.STREET_NAME, card.STREET_TYPE]
          .map(text)
          .filter(Boolean)
          .join(' ') &&
      text(card.OWNER_CITY) === address.city_name &&
      card.OWNER_ZIP5 === address.postal_code
    const zip4 = /^\d{4}$/.test(card.OWNER_ZIP4) ? card.OWNER_ZIP4 : null
    if (same && !zip4) {
      await link(type + '_has_mailing_address', name, 'normalized_address')
      continue
    }
    if (!mail) {
      const mailing = {
        ...address,
        unit_identifier: null,
        street_number: parts[1],
        street_pre_directional_text: parts[2] || null,
        street_name: parts[3],
        street_suffix_type: streetType(parts[4]),
        street_post_directional_text: null,
        city_name: text(card.OWNER_CITY),
        postal_code: card.OWNER_ZIP5,
        plus_four_postal_code: zip4,
      }
      if (!same) delete mailing.county_name
      await emit('normalized_address_1', mailing)
      mail = true
    }
    await link(type + '_has_mailing_address', name, 'normalized_address_1')
  }
  if (card.USE_CODE === '0110' && Number.isInteger(card.LIV_AREA) && card.LIV_AREA > 0) {
    // Only the measured living space, not the condition of the entire structure.
    await emit('layout', {
      space_type: 'Building',
      space_type_index: '1',
      livable_area_sq_ft: card.LIV_AREA,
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
    })
    await link('property_has_layout', 'property', 'layout')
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
