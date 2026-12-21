const url =
  'https://gis.cccounty.us/arcgis/rest/services/CCMAP/Assessment_Parcels_ArcPro/MapServer/0/query'
function parcel(data, id) {
  if (
    data.error ||
    data.exceededTransferLimit ||
    !Array.isArray(data.features) ||
    data.features.length !== 1
  )
    throw invalidSourceRecord;
  const row = data.features[0].attributes
  if (row?.APN !== id || row.parcel_dashes !== id.match(/.../g).join('-'))
    throw invalidSourceRecord;
  return data.features[0]
}
const clean = (v) =>
  String(v ?? '')
    .trim()
    .replace(/\s+/g, ' ')
    .toUpperCase()
const missing =
  /^(?:[0 -]+|UNK(?:NOWN)?|N\/?A|NULL|NONE|NOT (?:AVAILABLE|APPLICABLE|ASSIGNED)|NO (?:ADDRESS|SITUS|STREET)|UNASSIGNED|UNNAMED|VACANT|TBD|VARIOUS|UNDISCLOSED|REDACTED|WITHHELD|NOT PROVIDED|NO SITE ADDRESS)$/
function address(number, name, suffix, unit, city, zip, plus) {
  if (
    !/^[1-9]\d*(?:-\d+| [13]\/[24]|[A-Z])?$/.test(number) ||
    !/[A-Z]/.test(name) ||
    missing.test(name) ||
    /^(?:P\.?\s*O\.? BOX|POST OFFICE BOX|GENERAL DELIVERY)\b|#|\b(?:UNIT|APT|STE|SUITE)\b/.test(
      name,
    ) ||
    !/^[A-Z][A-Z '-]+$/.test(city) ||
    missing.test(city) ||
    (unit && (missing.test(unit) || !/^[A-Z0-9]+(?:-[A-Z0-9]+)*$/.test(unit))) ||
    (zip && !/^9[0-5]\d{3}$/.test(zip)) ||
    (plus && (!zip || !/^\d{4}$/.test(plus)))
  )
    throw invalidSourceRecord;
  const words = name.split(' ')
  const pre = words.length > 1 && /^(?:N|E|S|W|NE|NW|SE|SW)$/.test(words[0]) ? words.shift() : null
  return {
    street_number: number,
    street_name: words.join(' '),
    street_suffix_type: suffix ? suffix[0] + suffix.slice(1).toLowerCase() : null,
    street_pre_directional_text: pre,
    street_post_directional_text: null,
    unit_identifier: unit || null,
    city_name: city,
    county_name: 'Contra Costa',
    state_code: 'CA',
    postal_code: zip || null,
    plus_four_postal_code: plus && plus !== '0000' ? plus : null,
    country_code: 'US',
    route_number: null,
  }
}
function situs(r) {
  const number = clean(r.S_STR_NBR),
    name = clean(r.S_STR_NM),
    suffix = clean(r.S_STR_SUF),
    unit = clean(r.S_APT_NBR),
    city = clean(r.s_city)
  const legalUnit = /\bU(?:NIT )?(\d+)\b/.exec(clean(r.DESC_))?.[1]
  if (legalUnit && (!unit || legalUnit.replace(/^0+/, '') !== unit.replace(/^0+/, '')))
    throw invalidSourceRecord;
  const line = [number, name, suffix, unit].filter(Boolean).join(' ')
  if (clean(r.full_address_search) !== line || clean(r.full_address_display) !== line + ', ' + city)
    throw Error('Inconsistent published situs or unit')
  // CCMAP displays just the starting house number. A second full number in S_FRAC denotes a range.
  const extra = clean(r.S_FRAC)
  let num = number
  if (extra) {
    if (/^[13]\/[24]$/.test(extra)) num += ' ' + extra
    else if (/^\d{2,}$/.test(extra) && +extra > +number) num += '-' + extra
    else throw Error('Ambiguous secondary house number')
  }
  return address(num, name, suffix, unit, city, clean(r.S_ZIP), clean(r.S_ZIP_EXT))
}

function currentDeed(r) {
  const raw = clean(r.C_DED_DT),
    display = clean(r.C_DED_DateStr)
  if ((!raw || /^0+$/.test(raw)) && !display) return null
  const m = /^((?:18|19|20)\d\d)(\d\d)(\d\d)$/.exec(raw)
  if (!m || display !== m[2] + '/' + m[3] + '/' + m[1]) throw Error('Conflicting deed dates')
  const date = m.slice(1).join('-')
  if (
    date < '1850-01-01' ||
    date === '1900-01-01' ||
    date === '1899-12-30' ||
    !Number.isFinite(Date.parse(date)) ||
    new Date(date).toISOString().slice(0, 10) !== date
  )
    throw invalidSourceRecord;
  const reference = clean(r.C_DED_NBR)
  if (reference && !/^\d{8}$/.test(reference)) throw Error('Unexpected deed reference')
  return { date, reference: /^0+$/.test(reference) ? '' : reference }
}
function propertyInfo(r) {
  const description = clean(r.DESC_)
  const value = {
    parcel_identifier: r.APN,
    property_type: 'LandParcel',
    property_legal_description_text:
      description && !missing.test(description) ? r.DESC_.trim() : null,
  }
  const subdivision =
    /^([A-Z0-9 .#'-]+?) (?:PR )?(?:LOTS?|LTS) \d/.exec(description)?.[1] ||
    /^(T\d+) L\d+ U\d+$/.exec(description)?.[1]
  if (subdivision) value.subdivision = subdivision
  const use = clean(r.Description)
  if (/^CONDOMINIUMS AND COOPERATIVES/.test(use) && clean(r.S_APT_NBR)) value.property_type = 'Unit'
  if (
    /^(SINGLE FAMILY|APARTMENTS|DUPLEX|TRIPLEX|FOURPLEX|COMBINATIONS \(E.G., SINGLE AND A DOUBLE)/.test(
      use,
    )
  )
    value.property_usage_type = 'Residential'
  if (/^COMMERCIAL STORES/.test(use)) value.property_usage_type = 'RetailStore'
  if (/^OFFICE BUILDINGS/.test(use)) value.property_usage_type = 'OfficeBuilding'
  if (/^(DUPLEX|TRIPLEX|FOURPLEX)$/.test(use))
    value.structure_form = use === 'FOURPLEX' ? 'Quadplex' : use[0] + use.slice(1).toLowerCase()
  const year = [r.YR_HS_BLT, r.YR_BUILT].map(clean).find((x) => /^(?:18|19|20)\d\d$/.test(x))
  if (year) value.property_structure_built_year = +year
  if (+r.TLA > 0 && Number.isInteger(+r.TLA)) value.livable_floor_area = String(+r.TLA)
  if (+r.BLDG_SQFT > 0 && Number.isInteger(+r.BLDG_SQFT)) value.total_area = String(+r.BLDG_SQFT)
  return value
}

async function mapPreparedRecord({ input, readCapture, writeJson, writeRelationship }) {
  const source = 'assessment'
  const captures = input.captures.captures
  if (captures.length !== 1 || captures[0].name !== source) throw invalidSourceRecord;
  const request = captures[0].request
  const q = request.multiValueQueryString
  if (request.url !== url || request.method !== 'GET') throw Error('Unexpected source')
  const link = (type, from, to) =>
    writeRelationship({ type, from, to, name: 'rel_' + from + '_to_' + to })
  async function entity(name, value, parent = 'property', relation = 'property_has_' + name) {
    await writeJson(name, value)
    await link(name + '_has_source_http_request', name, 'source_http_request')
    if (name !== 'property') await link(relation, parent, name)
  }
  async function property(value, site, location) {
    if (
      (input.parcel_id != null && input.parcel_id !== value.parcel_identifier) ||
      (input.parcel != null && input.parcel.parcel_identifier !== value.parcel_identifier)
    )
      throw invalidSourceRecord;
    await writeJson('source_http_request', request)
    await link(
      'source_http_request_has_source_document',
      'source_http_request',
      input.capture_documents[source],
    )
    await entity('property', value)
    await entity('normalized_address', site, 'property', 'property_has_address')
    await entity('location', {
      block: null,
      section: null,
      township: null,
      range: null,
      ...location,
    })
  }
  const id = /^APN='(\d{9})'$/.exec(q.where?.[0])?.[1]
  if (
    !id ||
    Object.keys(q).length !== 5 ||
    q.where.length !== 1 ||
    ['outFields', 'returnGeometry', 'outSR', 'f'].some(
      (key, i) => q[key]?.length !== 1 || q[key][0] !== ['*', 'true', '4326', 'json'][i],
    )
  )
    throw invalidSourceRecord;
  const data = JSON.parse(await readCapture(source))
  const { attributes: r, geometry } = parcel(data, id)
  const value = propertyInfo(r)
  const legal = clean(value.property_legal_description_text)
  const block = /\bBLK ([A-Z0-9]+)\b/.exec(legal)?.[1] || null
  const lot =
    /\b(?:LOTS?|LTS) (.+?)(?= BLK |$)/.exec(legal)?.[1] ||
    /^T\d+ L(\d+) U\d+$/.exec(legal)?.[1] ||
    null
  // The parcel viewer identifies this as the recording of the current
  // deed. It does not provide a contract date, consideration or sale type.
  const deed = currentDeed(r)
  await property(value, situs(r), { block, lot })
  if (deed) await entity('sales_history', { ownership_transfer_date: deed.date })
  if (deed?.reference)
    await entity(
      'deed',
      { instrument_number: deed.reference },
      'sales_history',
      'sales_history_has_deed',
    )
  await entity('parcel', { parcel_identifier: id })
  if (/^gis\.cccounty\.us\/HTML5\/assessorPDF\/[a-z0-9_-]+\.pdf$/i.test(r.assr_url))
    await entity('file', {
      name: 'Assessor parcel map ' + r.assr_url.split('/').pop(),
      original_url: 'https://' + r.assr_url,
      file_format: 'pdf',
    })
  if (data.spatialReference?.wkid !== 4326 || !geometry?.rings?.length)
    throw invalidSourceRecord;
  // A single polygon schema cannot represent holes or disjoint polygons faithfully.
  if (geometry.rings.length === 1) {
    const polygon = geometry.rings[0].map(([longitude, latitude]) => {
      if (
        !Number.isFinite(latitude) ||
        !Number.isFinite(longitude) ||
        latitude < 37 ||
        latitude > 39 ||
        longitude < -123 ||
        longitude > -121
      )
        throw invalidSourceRecord;
      return { longitude, latitude }
    })
    if (polygon.length < 4 || JSON.stringify(polygon[0]) !== JSON.stringify(polygon.at(-1)))
      throw Error('Invalid parcel ring')
    await entity('geometry', { polygon }, 'parcel', 'parcel_has_geometry')
  }
  const acres = +r.ACREAGE > 0 ? +r.ACREAGE : null
  // GR_LND_AR can carry acres on large properties. Require consistent units.
  const gross = +r.GR_LND_AR
  const feet =
    +r.TOT_AREA > 0
      ? +r.TOT_AREA
      : gross > 0 && (!acres ? gross > 100 : Math.abs(gross / 43560 - acres) < 0.01)
        ? gross
        : null
  if (feet || acres)
    await entity('lot', {
      lot_type: null,
      lot_length_feet: null,
      lot_width_feet: null,
      lot_area_sqft: Number.isInteger(feet) ? feet : null,
      lot_size_acre: acres,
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
