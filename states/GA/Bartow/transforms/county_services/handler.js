// Bartow County GIS, May 2023 Existing Land Use snapshot (CurrentLandUse).
const url =
  'https://services.arcgis.com/0tQ9yX5b2VG5RHei/arcgis/rest/services/ExistingLandUse/FeatureServer/1/query'
const clean = (v) =>
  String(v ?? '')
    .trim()
    .replace(/\s+/g, ' ')
    .toUpperCase()
const valid = (id) =>
  typeof id === 'string' && /^[A-Z0-9]{4,6}-[A-Z0-9]{4,5}-[A-Z0-9]{3,6}$/.test(id) && !/^[0-]+$/.test(id)
const placeholder =
  /\b(?:TBD|TBA|T\.B\.D|UNKNOWN|UNK|UNNAMED|UNDEFINED|UNDISCLOSED|UNDETERMINED|UNASSIGNED|UNAVAILABLE|UNADDRESSED|UNLISTED|VACANT|NULL|NONE|MULTIPLE|VARIOUS|PENDING|NA|N A|NO NAME|NO STREET|NO ADDRESS|NOT (?:APPLICABLE|ASSIGNED|AVAILABLE|PROVIDED|DISCLOSED|KNOWN)|X+|NONAME|REDACTED)\b/

function unitOK(s) {
  return !s || (/^[A-Z0-9]+(?:-[A-Z0-9]+)*$/.test(s) && !/^0+$/.test(s) && !placeholder.test(s))
}
const parcelQuery = (id) => ({
  where: ["PARCELID='" + id + "'"],
  outFields: ['*'],
  outSR: ['4326'],
  returnGeometry: ['true'],
  f: ['json'],
})
function parcel(data, id) {
  if (
    !valid(id) ||
    data.error ||
    data.exceededTransferLimit ||
    !Array.isArray(data.features) ||
    !data.features.length ||
    data.spatialReference?.wkid !== 4326
  )
    throw invalidSourceRecord;
  const row = data.features[0],
    a = row.attributes,
    rings = row.geometry?.rings
  // Accessory rows may repeat an identical parcel. Do not merge conflicting building facts.
  for (const other of data.features) {
    if (
      other.attributes?.PARCELID !== id ||
      clean(other.attributes.PARCEL_NO) !== id ||
      (clean(other.attributes.PARCEL_NO_1) && clean(other.attributes.PARCEL_NO_1) !== id) ||
      !Number.isSafeInteger(other.attributes.REALKEY) ||
      other.attributes.REALKEY <= 0 ||
      (other.attributes.REALKEY_1 != null && other.attributes.REALKEY_1 !== other.attributes.REALKEY) ||
      other.attributes.STATUS !== 1 ||
      other.attributes.NO_RELEASE !== 0 ||
      !a ||
      JSON.stringify(other.geometry) !== JSON.stringify(row.geometry) ||
      Object.keys(a).some(
        (k) => !['OBJECTID', 'AccessoryArea'].includes(k) && a[k] !== other.attributes[k],
      )
    )
      throw invalidSourceRecord;
  }
  if (
    rings?.length !== 1 ||
    rings[0].length < 4 ||
    rings[0].some(
      ([x, y]) =>
        !(Number.isFinite(x) && Number.isFinite(y) && x > -85.2 && x < -84.5 && y > 34 && y < 34.5),
    ) ||
    rings[0][0].join() !== rings[0].at(-1).join()
  )
    throw invalidSourceRecord;
  const number = a.HOUSE_NO,
    street = clean(a.STREET_NAM),
    unit = clean(a.UNIT),
    zip = clean(a.Property_Zip)
  if (
    !Number.isInteger(number) ||
    number <= 0 ||
    !Object.hasOwn(a, 'UNIT') ||
    typeof a.STREET_NAM !== 'string' ||
    (a.UNIT != null && typeof a.UNIT !== 'string') ||
    !unitOK(unit) ||
    !/[A-Z]/.test(street) ||
    !/^[A-Z0-9][A-Z0-9 '.-]*$/.test(street) ||
    placeholder.test(street) ||
    /\b(?:APT|UNIT|SUITE|STE|LOT|BLDG|PO BOX|P O BOX|TRLR)\b/.test(street) ||
    (zip && !/^30\d{3}(?:\d{4})?$/.test(zip))
  )
    throw invalidSourceRecord;
  return { a, number, street, unit, zip, ring: rings[0] }
}

const direction = /^(?:N|S|E|W|NE|NW|SE|SW)$/
const suffixes =
  'Aly Ave Blvd Bnd Cir Ct Cv Dr Ext Gln Grv Hts Hwy Ln Loop Park Pass Path Pkwy Pl Pt Rd Rdg Run Sq St Ter Trce Trl Vw Walk Way Xing'.split(
    ' ',
  )
function address(number, street, unit, city, state, zip) {
  const parts = street.split(' ')
  const long = {
    ROAD: 'RD',
    DRIVE: 'DR',
    STREET: 'ST',
    AVENUE: 'AVE',
    LANE: 'LN',
    COURT: 'CT',
    CIRCLE: 'CIR',
    TRAIL: 'TRL',
    PLACE: 'PL',
    PARKWAY: 'PKWY',
    BOULEVARD: 'BLVD',
  }
  const pre = direction.test(parts[0]) && parts.length > 2 ? parts.shift() : null
  const post = direction.test(parts.at(-1)) && parts.length > 2 ? parts.pop() : null
  if (long[parts.at(-1)]) parts[parts.length - 1] = long[parts.at(-1)]
  const suffix = suffixes.find((s) => s.toUpperCase() === parts.at(-1))
  if (suffix) parts.pop()
  const name = parts.join(' ')
  if (
    !/^[1-9]\d*$/.test(number) ||
    !/[A-Z]/.test(name) ||
    !/^[A-Z0-9][A-Z0-9 '.-]*$/.test(name) ||
    // TR and CR are ambiguous in the parcel street field. Preserve them verbatim.
    (!suffix &&
      !/^[A-Z][A-Z '.-]+ (?:TR|CR)$/.test(name) &&
      !/^(?:OLD )?(?:STATE |US |GA )?HWY \d+[A-Z]?$/.test(name)) ||
    /\b(?:APT|STE|BLDG|SUITE|LOT|UNIT|FLOOR|TRLR|PO BOX|P O BOX|N|E|S|W|NE|NW|SE|SW)\b/.test(name) ||
    !unitOK(unit) ||
    placeholder.test([street, city].join(' ')) ||
    (city !== null && !/^[A-Z][A-Z '-]+$/.test(city)) ||
    !/^[A-Z]{2}$/.test(state) ||
    (zip && !/^\d{5}(?:\d{4})?$/.test(zip)) ||
    /^00000/.test(zip)
  )
    throw invalidSourceRecord;
  return {
    street_number: String(number),
    street_name: name,
    street_pre_directional_text: pre,
    street_post_directional_text: post,
    street_suffix_type: suffix || null,
    unit_identifier: unit || null,
    city_name: city,
    state_code: state,
    country_code: 'US',
    postal_code: zip.slice(0, 5) || null,
    plus_four_postal_code: zip.slice(5) || null,
    route_number: null,
  }
}
function owners(a) {
  const names = [a.Owner1, a.Owner2].map(clean).filter(Boolean)
  if (
    !names.length ||
    names.some(
      (s) =>
        placeholder.test(s) ||
        /\b(?:TRUST|TRUSTEE|HEIRS|ESTATE OF|ET AL|ETAL|ATTN|C\/O|LIFE ESTATE|AND)\b/.test(s),
    )
  )
    return []
  if (names.length === 1 && /\b(?:LLC|LLP|LP|INC|COMPANY|CORP|CORPORATION|LTD)\.?$/.test(names[0]))
    return [['company', { name: names[0], sunbiz_document_number: null }]]
  const parties = []
  const title = (s) => s.toLowerCase().replace(/(^|[-'])[a-z]/g, (x) => x.toUpperCase())
  for (const line of names) {
    // Bartow lists surnames first. Keep shared-surname shorthand out when the second name is ambiguous.
    if (
      /\b(?:TR|LLC|LTD|INC|CORP|ESTATE|CO|ASSOCIATION|AUTHORITY|COMPANY|CHURCH|BANK|COUNTY|CITY|LP)\b/.test(
        line,
      )
    )
      return []
    for (const fragment of line.split(' & ')) {
      const parts = fragment.replace(/\./g, '').split(' ')
      const end = /^(JR|SR|III|II|IV)$/.test(parts.at(-1)) ? parts.pop() : null
      if (
        parts.length < 2 ||
        parts.length > 3 ||
        parts[0].length < 2 ||
        parts.some((x) => !/^[A-Z]+(?:[-'][A-Z]+)*$/.test(x)) ||
        (line.includes(' & ') && parties.length && parts[0] !== clean(parties[0][1].last_name))
      )
        return []
      parties.push([
        'person',
        {
          last_name: title(parts[0]),
          first_name: title(parts[1]),
          middle_name: parts[2] ? title(parts[2]) : null,
          suffix_name: { JR: 'Jr.', SR: 'Sr.' }[end] || end,
          prefix_name: null,
          birth_date: null,
          us_citizenship_status: null,
          veteran_status: null,
        },
      ])
    }
  }
  return parties
}
function mail(a) {
  const lines = [a.Mailing_Address_1, a.Mailing_Address_2].map(clean).filter(Boolean)
  if (lines.length === 2 && /^(?:#|APT |UNIT |STE |SUITE ) *[A-Z0-9-]+$/.test(lines[1]))
    lines[0] += ' ' + lines.pop()
  if (!clean(a.Mailing_Zip) || lines.length !== 1) return null
  const m = /^([1-9]\d*) (.+?)(?: (?:#|STE |APT |UNIT |SUITE ) *([A-Z0-9-]+))?$/.exec(lines[0])
  if (!m) return null
  try {
    return address(
      m[1],
      m[2],
      m[3],
      clean(a.Mailing_City),
      clean(a.Mailing_State),
      clean(a.Mailing_Zip).replace(/^(\d{5})-(\d{4})$/, '$1$2'),
    )
  } catch {
    return null
  }
}
async function mapPreparedRecord({ input, readCaptureBytes, writeJson, writeRelationship }) {
  const captures = input.captures.captures
  const c = captures[0],
    req = c?.request,
    q = req?.multiValueQueryString
  const id = /^PARCELID='([A-Z0-9-]+)'$/.exec(q?.where?.[0])?.[1],
    query = parcelQuery(id)
  if (
    captures.length !== 1 ||
    c?.name !== 'parcel' ||
    req?.method !== 'GET' ||
    req.url !== url ||
    !q ||
    Object.keys(q).length !== Object.keys(query).length ||
    Object.keys(query).some((k) => !Array.isArray(q[k]) || q[k].length !== 1 || q[k][0] !== query[k][0])
  )
    throw invalidSourceRecord;
  const { a, number, street, unit, zip, ring } = parcel(
    JSON.parse(readCaptureBytes('parcel').toString()),
    id,
  )
  const link = (type, from, to) =>
    writeRelationship({ type, from, to, name: [type, from, to].join('_') })
  const source = 'source_http_request'
  await writeJson(source, req)
  if (input.capture_documents)
    await link('source_http_request_has_source_document', source, input.capture_documents.parcel)
  async function entity(type, fields, req = source, index = '') {
    const key = type + index
    await writeJson(key, fields)
    await link(type + '_has_source_http_request', key, req)
    return key
  }

  const addr = { ...address(number, street, unit, null, 'GA', zip), county_name: 'Bartow' }
  const use = clean(a.LandUse),
    occupancy = clean(a.OCCUPANCY)
  const type =
    {
      TOWNHOUSE: 'Townhouse',
      CONDOMINIUM: 'Condominium',
      'MOBILE HOME': 'MobileHome',
      'MANUFACTURED HOME (DOUBLE WIDE': 'ManufacturedHome',
      'DUPLEX-TRIPLEX': 'MultipleFamily',
      QUADPLEX: '4Units',
      'APARTMENT- FOUR-PLEX': '4Units',
      'APARTMENT- DUPLEX/TRIPLEX': 'MultipleFamily',
    }[occupancy] ||
    (/^SINGLE FAMILY( |$)/.test(occupancy)
      ? 'SingleFamily'
      : /^APARTMENT-/.test(occupancy)
        ? 'Apartment'
        : 'LandParcel')
  const prop = {
    parcel_identifier: a.PARCELID,
    property_type: type,
    property_legal_description_text: null,
    subdivision: a.Subdivision_Name?.trim() || null,
  }
  const form = {
    Townhouse: 'TownhouseRowhouse',
    MobileHome: 'MobileHome',
    ManufacturedHome: 'ManufacturedHousingMultiWide',
    '4Units': 'Quadplex',
  }[type]
  if (form) prop.structure_form = form
  if (use.endsWith('DENSITY RESIDENTIAL')) prop.property_usage_type = 'Residential'
  else if (['COMMERCIAL', 'AGRICULTURAL', 'INDUSTRIAL'].includes(use))
    prop.property_usage_type = use[0] + use.slice(1).toLowerCase()
  if (prop.subdivision && placeholder.test(clean(prop.subdivision))) prop.subdivision = null
  if (a.YearBuilt) {
    if (!Number.isInteger(a.YearBuilt) || a.YearBuilt < 1700 || a.YearBuilt > 2023)
      throw Error('Invalid year built')
    prop.property_structure_built_year = a.YearBuilt
  }

  if (
    prop.property_usage_type === 'Residential' &&
    /^R\d$/.test(clean(a.ImprvStrata)) &&
    Number.isSafeInteger(a.FinishedArea) &&
    a.FinishedArea >= 10
  )
    prop.livable_floor_area = String(a.FinishedArea)
  await entity('property', prop)
  await entity('parcel', { parcel_identifier: a.PARCELID })
  await link('property_has_parcel', 'property', 'parcel')

  await entity('normalized_address', addr)
  await link('property_has_address', 'property', 'normalized_address')
  // Compute the area centroid in the small parcel's local coordinate frame.
  const [x0, y0] = ring[0]
  let area = 0,
    x = 0,
    y = 0
  for (let i = 1; i < ring.length; i++) {
    const ax = ring[i - 1][0] - x0,
      ay = ring[i - 1][1] - y0,
      bx = ring[i][0] - x0,
      by = ring[i][1] - y0
    const w = ax * by - bx * ay
    area += w
    x += (ax + bx) * w
    y += (ay + by) * w
  }
  if (!area) throw invalidSourceRecord;
  await entity('location', {
    longitude: +(x0 + x / (3 * area)).toFixed(7),
    latitude: +(y0 + y / (3 * area)).toFixed(7),
    lot: null,
    block: null,
    section: null,
    township: null,
    range: null,
  })
  await link('property_has_location', 'property', 'location')
  await link(
    'parcel_has_geometry',
    'parcel',
    await entity('geometry', {
      polygon: ring.map(([longitude, latitude]) => ({ longitude, latitude })),
    }),
  )
  const acres = a.TOTALACRES
  if (Number.isFinite(acres) && acres > 0) {
    await entity('lot', {
      lot_size_acre: acres,
      lot_area_sqft: Math.round(acres * 43560),
      lot_type: acres > 0.25 ? 'GreaterThanOneQuarterAcre' : 'LessThanOrEqualToOneQuarterAcre',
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
  // This layer publishes undated fair market values, not a bill or net assessment.
  const amounts = [a.LandValue, a.BuildingValue, a.AccessoryValue, a.Total_Taxable_FMV]
  if (amounts.some((v) => v != null)) {
    if (amounts.some((v) => v != null && (!Number.isFinite(v) || v < 0)))
      throw Error('Invalid valuation')
    const tax = {
      tax_year: null,
      period_start_date: null,
      period_end_date: null,
      monthly_tax_amount: null,
      property_land_amount: a.LandValue ?? null,
      property_building_amount: a.BuildingValue ?? null,
    }
    if (a.Total_Taxable_FMV != null) tax.property_market_value_amount = a.Total_Taxable_FMV
    await entity('tax', tax)
    await link('property_has_tax', 'property', 'tax')
    const district = a.Tax_District_Desc?.trim()
    if (district && !placeholder.test(clean(district))) {
      await entity('tax_jurisdiction', {
        jurisdiction_name: district,
        jurisdiction_type:
          clean(district) === 'BARTOW COUNTY'
            ? 'County'
            : /^CITY OF /i.test(district)
              ? 'Municipal'
              : null,
      })
      await link('tax_has_tax_jurisdiction', 'tax', 'tax_jurisdiction')
    }
  }
  const people = owners(a),
    mailing = mail(a)
  const mailKey =
    people.length && mailing ? await entity('normalized_address', mailing, source, '_mail') : null
  for (const [i, [type, data]] of people.entries()) {
    const key = await entity(type, data, source, '_' + (i + 1))
    await link(type + '_has_property', key, 'property')
    if (mailKey) await link(type + '_has_mailing_address', key, mailKey)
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
