// County of Chester, PA, Parcels (CC BY-NC-SA 3.0).
// https://www.arcgis.com/home/item.html?id=743f6f125f1e41589c0c9841d65a0ade
const url =
  'https://services.arcgis.com/G4S1dGvn7PIgYd6Y/arcgis/rest/services/Parcels_owners/FeatureServer/0/query'
const clean = (v) =>
  String(v ?? '')
    .trim()
    .replace(/\s+/g, ' ')
const upper = (v) => clean(v).toUpperCase()
function query(id) {
  if (typeof id !== 'string' || id.length > 15 || !/^\d{1,2}-[0-9A-Z]+(?:[.-][0-9A-Z]+)+$/.test(id))
    throw invalidSourceRecord;
  return {
    where: ["UPI='" + id + "'"],
    outFields: ['*'],
    returnGeometry: ['true'],
    returnCentroid: ['true'],
    outSR: ['4326'],
    f: ['json'],
  }
}
function parcel(data) {
  if (
    data.error ||
    data.exceededTransferLimit ||
    !Array.isArray(data.features) ||
    data.features.length !== 1
  )
    throw invalidSourceRecord;
  const feature = data.features[0],
    r = feature.attributes
  if (
    !r ||
    typeof r.UPI !== 'string' ||
    Number(r.UPI.split('-')[0]) !== r.MUNI ||
    !r.MUNI ||
    r.POLY_PER_PARCEL > 1 ||
    ![1000, 1011, 1033].includes(r.CODE)
  )
    throw Error('Ambiguous parcel or district')
  if (
    r.AD_ROLE !== 1 ||
    !Number.isSafeInteger(r.ST_NUM) ||
    r.ST_NUM < 1 ||
    !upper(r.ST_NAME) ||
    !upper(r.LOC_ADDRESS)
  )
    throw Error('Missing primary situs')
  return feature
}

function transfer(r) {
  // The published date is the recording of the latest deed, not a closing date.
  const t = r.DEED_REC_DATE
  if (t == null || t === 0) return null
  if (!Number.isSafeInteger(t) || t < Date.UTC(1901, 0, 1) || t > Date.now())
    throw invalidSourceRecord;
  const date = new Date(t).toISOString().slice(0, 10)
  const book = clean(r.BOOK),
    page = clean(r.PAGE)
  for (const k of ['BOOK', 'PAGE'])
    if (clean(r[k]) && (typeof r[k] !== 'string' || !/^[A-Z0-9.-]+$/i.test(clean(r[k]))))
      throw Error('Invalid deed reference')
  const price = r.LAST_SALE_PRICE
  if (price != null && (!Number.isSafeInteger(price) || price < 0))
    throw invalidSourceRecord;
  // Check only the same deed reference on this layer. Do not fetch other owners.
  const countQuery =
    price > 0 && book && page && !/^0+$/.test(book) && !/^0+$/.test(page)
      ? {
          where: ["BOOK='" + book + "' AND PAGE='" + page + "'"],
          returnCountOnly: ['true'],
          f: ['json'],
        }
      : null
  return { date, book, page, countQuery }
}
function single(data) {
  if (
    data.error ||
    data.exceededTransferLimit ||
    !Number.isSafeInteger(data.count) ||
    data.count < 1
  )
    throw Error('Invalid deed count')
  return data.count === 1
}

function address(r) {
  const name = upper(r.ST_NAME),
    type = upper(r.ST_TYPE),
    dir = upper(r.DIR),
    suffix = upper(r.NUM_SUF),
    unit = upper(r.UNIT_N),
    kind = upper(r.UNIT)
  const types = {
    RD: 'Rd',
    ST: 'St',
    AV: 'Ave',
    LA: 'Ln',
    LN: 'Ln',
    DR: 'Dr',
    CT: 'Ct',
    CI: 'Cir',
    BL: 'Blvd',
    BV: 'Blvd',
    PL: 'Pl',
    TE: 'Ter',
    TR: 'Trl',
    WY: 'Way',
    SQ: 'Sq',
    HW: 'Hwy',
    PW: 'Pkwy',
    AL: 'Aly',
    RN: 'Run',
  }
  if (
    !/^[A-Z0-9][A-Z0-9 '.-]*$/.test(name) ||
    !/[A-Z]/.test(name) ||
    /\b(UNKNOWN|UNK|NONE|NULL|UNNAMED|TBD|TBA|N A|NA|UNASSIGNED|NO ADDRESS|NO STREET|NO NAME|VACANT|NOT ASSIGNED|NOT AVAILABLE|VARIOUS|MULTIPLE|LOT|BOX|APT|UNIT|STE|SUITE|BLDG|AND)\b/.test(
      name,
    ) ||
    (type && !Object.hasOwn(types, type))
  )
    throw invalidSourceRecord;
  if ((dir && !/^(N|S|E|W|NE|NW|SE|SW)$/.test(dir)) || (suffix && !/^([A-Z]|1\/2)$/.test(suffix)))
    throw Error('Invalid street prefix or number suffix')
  if (
    Boolean(unit) !== Boolean(kind) ||
    (unit &&
      (!/^(APT|UNIT|STE|SUIT|BLDG|LOT|#)$/.test(kind) ||
        !/^[A-Z0-9]+(?:-[A-Z0-9]+)*$/.test(unit) ||
        /^(0+|UNK|UNKNOWN|NULL|NONE|NA|TBD)$/.test(unit)))
  )
    throw invalidSourceRecord;
  const legal = upper([r.LEGAL1, r.LEGAL2].join(' '))
  if (
    !unit &&
    (/\b(CONDO|CONDOMINIUM|UNIT|APT|SUITE)\b/.test(legal) ||
      ['R-50', 'C-35', 'C-65', 'M-25'].includes(r.LUC))
  )
    throw invalidSourceRecord;
  for (const m of legal.matchAll(/\b(?:UNIT|APT|SUITE)\s+(?:NO\.?\s*)?#?([A-Z0-9-]+)\b/g))
    if (m[1] !== unit) throw invalidSourceRecord;
  const number = r.ST_NUM + (suffix === '1/2' ? ' ' : '') + suffix
  if (upper(r.LOC_ADDRESS) !== clean([number, dir, name, type, kind, unit].join(' ')))
    throw invalidSourceRecord;
  // ZIP1 and ADDR1–3 belong to owner mail. MUNI is a code, not a situs city.
  return {
    country_code: 'US',
    state_code: 'PA',
    county_name: 'Chester',
    city_name: null,
    postal_code: null,
    plus_four_postal_code: null,
    street_number: number,
    street_pre_directional_text: dir || null,
    street_name: name,
    street_suffix_type: types[type] || null,
    street_post_directional_text: null,
    unit_identifier: unit || null,
    route_number: null,
  }
}
function property(r) {
  const p = {
    parcel_identifier: r.UPI,
    property_type: 'LandParcel',
    property_legal_description_text: clean([r.LEGAL1, r.LEGAL2].join(' ')) || null,
  }
  const use =
    {
      'E-71': 'ForestParkRecreation',
      'E-10': 'Church',
      'E-11': 'MortuaryCemetery',
      'E-13': 'GovernmentProperty',
      'E-70': 'GovernmentProperty',
      'C-20': 'ServiceStation',
      'C-80': 'Warehouse',
      'C-95': 'PrivateSchool',
      'M-10': 'HeavyManufacturing',
      'M-20': 'LightManufacturing',
    }[r.LUC] ||
    {
      R: 'Residential',
      C: 'Commercial',
      F: 'Agricultural',
      I: 'Industrial',
      A: 'Residential',
      U: 'Utility',
    }[r.CLASS]
  if (use) p.property_usage_type = use
  if (clean(r.SUBDIV_NAME)) p.subdivision = clean(r.SUBDIV_NAME)
  if (r.PROP_ASSESS > 0) p.build_status = 'Improved'
  if (r.PROP_ASSESS === 0 && ['V-10', 'V-11'].includes(r.LUC)) p.build_status = 'VacantLand'
  if (r.LUC === 'R-10') p.property_type = 'SingleFamily'
  if (r.LUC === 'R-90' || r.LUC === 'R-40') p.property_type = 'Apartment'
  if (r.LUC === 'R-55') p.structure_form = 'TownhouseRowhouse'
  if (r.LUC === 'R-70') p.structure_form = 'MobileHome'
  return p
}

async function mapPreparedRecord({ input, readCapture, writeJson, writeRelationship }) {
  const caps = input.captures.captures
  let n = 0
  const link = (type, from, to) => writeRelationship({ type, from, to, name: 'rel_' + ++n })
  async function evidence(name, expected) {
    const req = caps.find((c) => c.name === name)?.request,
      q = req?.multiValueQueryString
    if (
      !q ||
      req.method !== 'GET' ||
      req.url !== url ||
      !input.capture_documents[name] ||
      Object.keys(q).length !== Object.keys(expected).length ||
      Object.keys(expected).some((k) => JSON.stringify(q[k]) !== JSON.stringify(expected[k]))
    )
      throw Error('Unexpected ' + name + ' request')
    const id = 'source_http_request_' + name
    await writeJson(id, req)
    await link('source_http_request_has_source_document', id, input.capture_documents[name])
  }
  async function add(type, value, id = type) {
    await writeJson(id, value)
    await link(type + '_has_source_http_request', id, 'source_http_request_parcel')
  }
  const data = JSON.parse(await readCapture('parcel'))
  const { attributes: r, centroid } = parcel(data)
  if (data.spatialReference?.wkid !== 4326) throw Error('Expected WGS84')
  const common = clean(r.PIN_COMMON)
  if (common && common !== r.UPI && common.replace(/-[EUT]$/, '') !== r.UPI)
    throw Error('Conflicting parcel identifiers')
  const q = query(r.UPI)
  await evidence('parcel', q)
  const site = address(r)
  await add('property', property(r))
  await add('normalized_address', site)
  await link('property_has_address', 'property', 'normalized_address')
  const { x: longitude, y: latitude } = centroid || {}
  if (
    !Number.isFinite(longitude) ||
    !Number.isFinite(latitude) ||
    !(longitude > -76.2 && longitude < -75.2 && latitude > 39.6 && latitude < 40.4)
  )
    throw invalidSourceRecord;
  const deedLot = /\bLOT\s+#?([0-9]+[A-Z]?)$/.exec(upper(r.LEGAL2))?.[1]
  if (deedLot && clean(r.LOT) && deedLot !== upper(r.LOT)) throw invalidSourceRecord;
  await add('location', {
    longitude,
    latitude,
    lot: clean(r.LOT) || deedLot || null,
    township: null,
    range: null,
    section: null,
    block: null,
  })
  await link('property_has_location', 'property', 'location')
  const params = Object.entries(q).map(
    ([k, [v]]) => k + '=' + encodeURIComponent(v).replace(/'/g, '%27').replace(/\*/g, '%2A'),
  )
  await add('file', {
    name: 'County of Chester Parcels ' + r.UPI + '.json',
    original_url: url + '?' + params.join('&'),
  })
  await link('property_has_file', 'property', 'file')

  const deed = transfer(r)
  if (caps.length !== (deed?.countQuery ? 2 : 1)) throw invalidSourceRecord;
  if (deed) {
    const sale = { ownership_transfer_date: deed.date }
    if (deed.countQuery) {
      await evidence('allocation', deed.countQuery)
      if (
        single(JSON.parse(await readCapture('allocation'))) &&
        !/\b(?:MULTI[ -]?PARCELS?|MULTIPLE PARCELS|OTHER PARCELS|WITH UPI|INCLUDES UPI|[2-9] PARCELS|TWO PARCELS|BUNDLE SALE|BULK SALE)\b/i.test(
          [r.LEGAL1, r.LEGAL2].join(' '),
        )
      )
        sale.purchase_price_amount = r.LAST_SALE_PRICE
    }
    await add('sales_history', sale)
    await link('property_has_sales_history', 'property', 'sales_history')
    if (deed.countQuery)
      await link(
        'sales_history_has_source_http_request',
        'sales_history',
        'source_http_request_allocation',
      )
    await link('sales_history_has_file', 'sales_history', 'file')
  } else throw Error('No recorded deed date')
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
