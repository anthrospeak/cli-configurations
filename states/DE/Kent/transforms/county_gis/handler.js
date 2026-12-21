const url = 'https://gis.kentcountyde.gov/server/rest/services/Parcels/Parcels/FeatureServer/0/query'
const parcel = /^[0-9]-\d{2}-\d{5}-\d{2}-\d{4}-\d{5}$/
function record(data) {
  const f = data.features?.[0],
    a = f?.attributes
  if (
    data.error ||
    data.exceededTransferLimit ||
    data.features?.length !== 1 ||
    !parcel.test(a?.Name) ||
    !/[1-9]/.test(a.Name) ||
    a.CAMA !== a.Name.replace(/-/g, '').slice(0, 17) ||
    typeof a.LOCATION !== 'string'
  )
    throw invalidSourceRecord;
  return a
}
function query(id) {
  if (!parcel.test(id)) throw invalidSourceRecord;
  return {
    where: ["Name='" + id + "'"],
    outFields: ['*'],
    returnGeometry: ['true'],
    outSR: ['4326'],
    f: ['json'],
  }
}
const clean = (s) =>
  String(s ?? '')
    .trim()
    .replace(/\s+/g, ' ')
    .toUpperCase()
const unknown =
  /\b(?:UNK|UNKNOWN|INVALID|UNSPECIFIED|UNLISTED|NOT PROVIDED|TO BE DETERMINED|NOT KNOWN|UNAVAILABLE|UNASSIGNED|UNNAMED|UNDETERMINED|UNADDRESSED|UNDEFINED|NOT (?:AVAILABLE|APPLICABLE|ASSIGNED)|NO (?:STREET|ADDRESS|NAME)|WITHHELD|REDACTED|VARIOUS|MULTIPLE|PENDING|TBD|TBA|NOT FOUND|MISSING|RESTRICTED|ADDRESS UNKNOWN|NONE|NULL|VACANT|TEST|N\/?A|P\.?\s*O\.? BOX)\b/
const suffixes =
  'Rd St Cir Dr Ln Ct Ave Pike Way Blvd Pl Pkwy Ter Sq Aly Hwy Trl Path Run Xing Walk Loop Mews Rdg Bnd Plz Pt Row Grn Vw Cv Ctr Gln Park Ext Tpke Hts Lndg'.split(
    ' ',
  )
const direction = /^(?:N|S|E|W|NE|NW|SE|SW)$/
function address(line, city = null, postal = null, state = 'DE') {
  // Some records print the unit between house number and street.
  const text = clean(line).replace(/^(\d+[A-Z]?) (APT|UNIT|STE|SUITE) ([A-Z0-9-]+) (.+)$/, '$1 $4 $2 $3')
  const m = /^(.+?)(?:,? (?:APT |UNIT |SUITE |STE |# *)([A-Z0-9]+(?:-[A-Z0-9]+)*))?$/.exec(text)
  if (!m || unknown.test(text) || /^0+$/.test(m[2])) throw Error('Missing or placeholder street or unit')
  const words = m[1].split(' '),
    number = words.shift()
  const post = words.length > 2 && direction.test(words.at(-1)) ? words.pop() : null
  const raw = words.pop()
  const suffix =
    suffixes.find((s) => s.toUpperCase() === raw) ??
    {
      DRIVE: 'Dr',
      ROAD: 'Rd',
      STREET: 'St',
      AVENUE: 'Ave',
      COURT: 'Ct',
      LANE: 'Ln',
      HIGHWAY: 'Hwy',
      BOULEVARD: 'Blvd',
    }[raw]
  const pre = words.length > 1 && direction.test(words[0]) ? words.shift() : null
  const zip = /^([0-9][0-9][0-9]\d\d)(?:-(\d{4})?)?$/.exec(postal)
  if (
    !/^\d+[A-Z]?$/.test(number) ||
    !/[1-9]/.test(number) ||
    !suffix ||
    !words.length ||
    words.some(
      (w) =>
        /\b(?:N|S|E|W|NE|NW|SE|SW)\b/.test(w) ||
        !/^[-A-Z0-9']+$/.test(w) ||
        /^(?:APT|STE|SUITE|BLDG|UNIT|LOT)$/.test(w),
    ) ||
    !/[A-Z]/.test(words.join('')) ||
    words.some((w) => /^0+$/.test(w)) ||
    (city !== null && (!/^[A-Z][A-Z '-]+$/.test(city) || unknown.test(city))) ||
    (postal !== null && (!zip || /^(00000|99999)$/.test(zip[1])))
  )
    throw invalidSourceRecord;
  return {
    country_code: 'US',
    state_code: state,
    county_name: 'Kent',
    city_name: city,
    postal_code: zip?.[1] ?? null,
    plus_four_postal_code: zip?.[2] ?? null,
    street_number: number,
    street_pre_directional_text: pre,
    street_name: words.join(' '),
    street_suffix_type: suffix,
    street_post_directional_text: post,
    unit_identifier: m[2] ?? null,
    route_number: null,
  }
}

async function mapPreparedRecord({ input, readCapture, writeJson, writeRelationship }) {
  const captures = input.captures.captures,
    req = captures[0]?.request
  if (
    captures.length !== 1 ||
    captures[0].name !== 'record' ||
    req?.method !== 'GET' ||
    req.url !== url ||
    req.body != null
  )
    throw invalidSourceRecord;
  function verify(q) {
    const actual = req.multiValueQueryString
    if (
      !actual ||
      Object.keys(actual).length !== Object.keys(q).length ||
      Object.keys(q).some((k) => JSON.stringify(q[k]) !== JSON.stringify(actual[k]))
    )
      throw Error('Conflicting record selector')
  }
  const link = (type, from, to) =>
    writeRelationship({ type, from, to, name: 'relationship_' + type + '_' + from + '_' + to })
  const source = 'source_http_request_record'
  await writeJson(source, req)
  if (input.capture_documents?.record)
    await link('source_http_request_has_source_document', source, input.capture_documents.record)
  async function entity(type, value, name = type) {
    await writeJson(name, value)
    await link(type + '_has_source_http_request', name, source)
  }
  const value = (s) => (clean(s) && !unknown.test(clean(s)) && !/^0+$/.test(clean(s)) ? clean(s) : null)

  const data = JSON.parse(await readCapture('record')),
    a = record(data),
    f = data.features[0]
  verify(query(a.Name))
  const site = address(a.LOCATION)
  const property = {
    parcel_identifier: a.Name,
    property_type: 'LandParcel',
    property_legal_description_text: null,
  }
  if (a.PropertyUse === 'Single Family Dwelling') {
    property.property_type = 'SingleFamily'
    property.property_usage_type = 'Residential'
    property.build_status = 'Improved'
  }
  if (a.PropertyUse === 'Residential - Vacant Land') {
    property.build_status = 'VacantLand'
    property.property_usage_type = 'Residential'
  }
  if (a.YearBuilt > 0) {
    if (!Number.isInteger(a.YearBuilt) || a.YearBuilt < 1600 || property.build_status === 'VacantLand')
      throw Error('Conflicting building year')
    property.property_structure_built_year = a.YearBuilt
  }
  if (value(a.Description) && /SUBD(?:IVISION)?/i.test(a.Description))
    property.subdivision = value(a.Description)
  await entity('property', property)
  await entity('parcel', { parcel_identifier: a.Name })
  await link('property_has_parcel', 'property', 'parcel')
  await entity('normalized_address', site)
  await link('property_has_address', 'property', 'normalized_address')
  await entity('location', {
    lot: value(a.Lot_Number),
    block: null,
    township: null,
    range: null,
    section: null,
  })
  await link('property_has_location', 'property', 'location')

  const acres = typeof a.DEEDACREAGE === 'number' && a.DEEDACREAGE > 0 ? a.DEEDACREAGE : null
  if (acres) {
    await entity('lot', {
      lot_size_acre: acres,
      lot_type: !acres
        ? null
        : acres > 0.25
          ? 'GreaterThanOneQuarterAcre'
          : 'LessThanOrEqualToOneQuarterAcre',
      lot_area_sqft: null,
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
  const rings = f.geometry?.rings
  // A single polygon cannot encode holes or multiple disjoint parts.
  if (rings?.length === 1) {
    const ring = rings[0]
    if (
      data.spatialReference?.wkid !== 4326 ||
      ring.length < 4 ||
      JSON.stringify(ring[0]) !== JSON.stringify(ring.at(-1)) ||
      ring.some(
        ([x, y]) =>
          !Number.isFinite(x) || !Number.isFinite(y) || x <= -76 || x >= -75 || y < 38.7 || y > 40,
      )
    )
      throw invalidSourceRecord;
    await entity('geometry', { polygon: ring.map(([longitude, latitude]) => ({ longitude, latitude })) })
    await link('parcel_has_geometry', 'parcel', 'geometry')
  }
  async function addOwner(a, idx) {
    const owner = value(a.ownerName)
    if (!owner) return
    const personKey = 'person_' + idx,
      companyKey = 'company_' + idx
    let kind
    if (/\b(?:LLC|INC|LP|LLP|CORP|CORPORATION|LTD)\.?$/.test(owner) && !owner.includes(' & ')) {
      kind = 'company'
      await entity(kind, { name: owner, sunbiz_document_number: null }, companyKey)
    } else {
      // Kent prints surname first. A second partial name does not supply a surname.
      const first = owner.split(' & ')[0].replace(/ TTEE$/, '')
      const person =
        /^([A-Z]{2,}) ([A-Z]{2,})(?: ((?!JR\b|SR\b|III?\b|IV\b)[A-Z]+))?(?: (JR|SR|II|III|IV))?$/.exec(
          first,
        )
      if (
        !person ||
        /\b(?:TRUST|TRUSTEE|TTEE|ESTATE|ET|AL|LLC|CORP|INC|COUNTY|CITY|STATE|CHURCH|ASSOCIATION|BANK|HOLDINGS|PROPERTIES|GROUP|COMPANY|SCHOOL|DISTRICT|AUTHORITY|OF|LAND|DEVELOPMENT|FAMILY|FOUNDATION|HOA|PARTNERSHIP|INVESTMENTS|REALTY)\b/.test(
          first,
        )
      )
        return
      const title = (s) => (s ? s[0] + s.slice(1).toLowerCase() : null)
      kind = 'person'
      await entity(
        kind,
        {
          last_name: title(person[1]),
          first_name: title(person[2]),
          middle_name: title(person[3]),
          suffix_name: { JR: 'Jr.', SR: 'Sr.' }[person[4]] ?? person[4] ?? null,
          prefix_name: null,
          birth_date: null,
          us_citizenship_status: null,
          veteran_status: null,
        },
        personKey,
      )
    }
    const key = kind + '_' + idx
    await link(kind + '_has_property', key, 'property')
    // Mailing records are independent of the property address.
    const line = clean(a.OWNADDR),
      other = clean(a.OWNADDR2)
    // A firm on the first line can be followed by its numeric delivery address.
    const street = !other
      ? line
      : /\b(?:LLP|LLC|INC|CORP)\b/.test(line) && /^\d+ /.test(other)
        ? other
        : null
    if (
      street &&
      a.OWNCITY &&
      a.OWNZIP &&
      /^[A-Z]{2}$/.test(clean(a.OWNSTATE)) &&
      (!a.OWNCOUNTRY || /^(US|USA|UNITED STATES)$/.test(clean(a.OWNCOUNTRY)))
    ) {
      let mail
      try {
        mail = address(street, clean(a.OWNCITY), clean(a.OWNZIP), clean(a.OWNSTATE))
      } catch {
        return
      }
      let name = 'normalized_address'
      if (JSON.stringify(mail) !== JSON.stringify(site)) {
        delete mail.county_name
        name = 'normalized_address_owner_' + idx
        await entity('normalized_address', mail, name)
      }
      await link(kind + '_has_mailing_address', key, name)
    }
  }

  for (const [idx, name] of [...new Set([a.OWNERNAME, a.SECONDARYOWNER].filter(Boolean))].entries()) {
    await addOwner(
      {
        ownerName: name,
        OWNADDR: a.MAILINGADDRESS,
        OWNADDR2: a.MAILINGADDRESS2,
        OWNCITY: a.OWNERCITY,
        OWNSTATE: a.OWNERSTATE,
        OWNZIP: a.OWNERZIP,
      },
      idx,
    )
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
