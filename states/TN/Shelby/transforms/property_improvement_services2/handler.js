// City of Memphis Open Data, DPD Building Permits (issued permits).
const url =
  'https://services2.arcgis.com/saWmpKJIUAjyyNVc/arcgis/rest/services/DPD_Building_Permits/FeatureServer/0/query'
const oid = 'ObjectId'
const clean = (x) =>
  String(x ?? '')
    .trim()
    .toUpperCase()
    .replace(/\s+/g, ' ')
const invalid =
  /\b(?:REDACTED|UNASSIGNED|UNAVAILABLE|UNADDRESSED|UNNAMED|UNKNOWN|T B D|T\.B\.D|TEST|MISSING|NOT PROVIDED|ADDRESS|NO SITE|NOT KNOWN|NO STREET|UNLOCATED|NOT APPLICABLE|NOT SET|UNLISTED|N\.A|UNDETERMINED|UNDEFINED|UNK|VACANT|NO NAME|NOT ASSIGNED|NOT AVAILABLE|NO ADDRESS|TBD|UNDEVELOPED|NOT LISTED|TBA|NONE|N A|NA|NULL|MULTIPLE|VARIOUS|PENDING|NONAME|X+)\b/
const direction = /^(?:N|S|E|W|NE|NW|SE|SW)$/
const types =
  'Ave Blf Blvd Bnd Cir Crst Ct Cv Dr Fls Gln Grv Holw Hwy Knl Ln Lndg Loop Park Pike Pass Path Pkwy Pl Pt Rd Rdg Run Spur Sq St Ter Trce Trl Vis Vw Walk Way Xing'.split(
    ' ',
  )
const suffix = (s) =>
  ({
    COVE: 'Cv',
    ROAD: 'Rd',
    DRIVE: 'Dr',
    LANE: 'Ln',
    STREET: 'St',
    TRAIL: 'Trl',
    TRACE: 'Trce',
    COURT: 'Ct',
    CIRCLE: 'Cir',
    PARKWAY: 'Pkwy',
    AVENUE: 'Ave',
    HIGHWAY: 'Hwy',
    PLACE: 'Pl',
    BOULEVARD: 'Blvd',
  })[s] || types.find((t) => t.toUpperCase() === s)
function address(number, pre, name, type, post, unit, city, zip, state = 'TN') {
  if (
    !/^[1-9]\d{0,5}[A-Z]?$/.test(number) ||
    /^9{5,}/.test(number) ||
    !/[A-Z]/.test(name) ||
    !/^[A-Z0-9][A-Z0-9 '.-]*$/.test(name) ||
    [name, unit, city].some((x) => invalid.test(x.replaceAll('.', ''))) ||
    /\b(?:BOX|AND|P O BOX|PO BOX|PARCEL|LOT|APT|UNIT|SUITE|STE|BLDG|TRLR|N|E|S|W|NE|NW|SE|SW)\b/.test(
      name,
    ) ||
    /\b(?:RD|ST|LN|DR|AVE|CT|ROAD|LANE|DRIVE|STREET) \d/.test(name) ||
    (type && !suffix(type)) ||
    (type && suffix(name.split(' ').at(-1)) === suffix(type)) ||
    (!type && !/^(?:TN |US )?(?:HWY|HIGHWAY|ROUTE) \d+(?:-?[A-Z])?$/.test(name)) ||
    (pre && !direction.test(pre)) ||
    (post && !direction.test(post)) ||
    /^(?:UNIT|APT|SUITE|STE|LOT|BLDG)$/.test(unit) ||
    (unit && (!/^[A-Z0-9][A-Z0-9-]*$/.test(unit) || /^0+$/.test(unit))) ||
    (city && !/^[A-Z][A-Z '-]+$/.test(city)) ||
    !/^[A-Z]{2}$/.test(state) ||
    (zip && !/^\d{5}(-\d{4})?$/.test(zip))
  )
    throw invalidSourceRecord;
  return {
    street_number: number,
    street_name: name,
    street_pre_directional_text: pre || null,
    street_post_directional_text: post || null,
    street_suffix_type: suffix(type) || null,
    unit_identifier: unit || null,
    city_name: city || null,
    state_code: state,
    country_code: 'US',
    postal_code: zip?.slice(0, 5) || null,
    plus_four_postal_code: zip?.slice(6) || null,
    route_number: /^(?:TN |US )?(?:HWY|HIGHWAY|ROUTE) (\d+(?:-?[A-Z])?)$/.exec(name)?.[1] ?? null,
  }
}

function siteOf(a) {
  // The street sometimes repeats the separate unit. Check both before splitting the street.
  const line = clean(a.street).replace(/\.(?= |$)/g, '')
  const marker = /(?:^| )(?:UNIT |SUITE |STE |APT |# ?)([A-Z0-9]+(?:-[A-Z0-9]+)?)$/
  const inline = marker.exec(line)
  const separate = clean(a.unit)
  const unit = marker.exec(separate)?.[1] || separate
  if (inline && separate && inline[1] !== unit) throw invalidSourceRecord;
  if (separate && !/^(?:(?:UNIT |SUITE |STE |APT |# ?))?[A-Z0-9]+(?:-[A-Z0-9]+)?$/.test(separate))
    throw invalidSourceRecord;
  if (a.property_type === 'condo' && !unit && !inline) throw invalidSourceRecord;
  const words = line.replace(marker, '').split(' '),
    number = words.shift()
  const pre = direction.test(words[0]) && words.length > 2 ? words.shift() : ''
  const post = direction.test(words.at(-1)) && words.length > 2 ? words.pop() : ''
  const type = suffix(words.at(-1)) ? words.pop() : ''
  return {
    ...address(
      number,
      pre,
      words.join(' '),
      type,
      post,
      unit || inline?.[1] || '',
      clean(a.city),
      a.zip,
      a.state,
    ),
    county_name: 'Shelby',
  }
}

function date(ms) {
  if (
    !Number.isSafeInteger(ms) ||
    ms < Date.UTC(2021, 0, 1) ||
    ms >= Date.UTC(2100, 0, 1) ||
    ![0, 5, 6].includes((ms % 86400000) / 3600000)
  )
    throw invalidSourceRecord;
  return new Date(ms).toISOString().slice(0, 10)
}
function identity(a) {
  const { ObjectId, Record_ID, GlobalID, Issued_Date } = a
  if (
    !Number.isSafeInteger(ObjectId) ||
    ObjectId <= 0 ||
    typeof Record_ID !== 'string' ||
    !/^(?:RES|COM)-(?:NEW|ADD|ALT|ACC)-\d{2}-\d{6}$/.test(Record_ID) ||
    typeof GlobalID !== 'string' ||
    !/^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i.test(GlobalID)
  )
    throw Error('Invalid permit identifiers')
  date(Issued_Date)
  return { ObjectId: String(ObjectId), Record_ID, GlobalID, Issued_Date }
}
function validate(a) {
  const row = identity(a)
  if (
    row.Record_ID.split('-')[0] !== a.Sub_Type ||
    row.Record_ID.split('-')[1] !== a.Construction_Type ||
    a.State !== 'TN' ||
    typeof a.City !== 'string' ||
    !clean(a.City) ||
    typeof a.Address !== 'string' ||
    typeof a.ZIP_Code !== 'string' ||
    !/^38[01]\d\d$/.test(a.ZIP_Code) ||
    !Number.isFinite(a.Latitude) ||
    !Number.isFinite(a.Longitude) ||
    a.Latitude < 34.99 ||
    a.Latitude > 35.42 ||
    a.Longitude < -90.34 ||
    a.Longitude > -89.62
  )
    throw invalidSourceRecord;
  const site = siteOf({ street: a.Address, city: a.City, state: a.State, zip: a.ZIP_Code })
  return { a, row, site }
}
const query = (row) => ({
  where: ['ObjectId=' + row.ObjectId + " AND Record_ID='" + row.Record_ID + "'"],
  outFields: ['*'],
  returnGeometry: ['false'],
  f: ['json'],
})
function select(data) {
  if (
    data.error ||
    data.exceededTransferLimit ||
    data.objectIdFieldName !== oid ||
    !Array.isArray(data.features) ||
    data.features.length !== 1
  )
    throw invalidSourceRecord;
  return validate(data.features[0].attributes)
}
async function mapPreparedRecord({ input, readCapture, writeJson, writeRelationship }) {
  const [c, ...more] = input.captures.captures
  if (
    more.length ||
    !c?.name?.startsWith('permit-') ||
    c.type !== 'json' ||
    c.path !== 'captures/' + c.name + '.json' ||
    Object.keys(c.request ?? {}).length !== 3 ||
    c.request?.url !== url ||
    c.request.method !== 'GET' ||
    !input.capture_documents?.[c.name]
  )
    throw invalidSourceRecord;
  const { a, row, site } = select(JSON.parse(await readCapture(c.name)))
  if (c.name !== 'permit-' + row.GlobalID.toLowerCase() + '-' + row.Issued_Date)
    throw invalidSourceRecord;
  const q = query(row),
    actual = c.request.multiValueQueryString
  if (
    !actual ||
    Object.keys(actual).length !== Object.keys(q).length ||
    Object.keys(q).some((k) => JSON.stringify(q[k]) !== JSON.stringify(actual[k]))
  )
    throw Error('Permit request mismatch')

  const permit = {
    permit_number: a.Record_ID,
    permit_issue_date: date(a.Issued_Date),
    improvement_status: 'Permitted',
    improvement_type: a.Sub_Type === 'RES' ? 'ResidentialConstruction' : 'CommercialConstruction',
    improvement_action:
      { NEW: 'New', ADD: 'Addition', ALT: 'Alteration' }[a.Construction_Type] ?? null,
    completion_date: null,
    contractor_type: null,
  }
  // Valuation is not a fee. No parcel, contractor, final or completion date is published.
  const link = (type, from, to) =>
    writeRelationship({ name: [type, from, to].join('_'), type, from, to })
  async function emit(type, value) {
    await writeJson(type, value)
    await link(type + '_has_source_http_request', type, 'source_http_request')
  }
  await writeJson('source_http_request', c.request)
  await link(
    'source_http_request_has_source_document',
    'source_http_request',
    input.capture_documents[c.name],
  )
  await emit('property_improvement', permit)
  await emit('normalized_address', site)
  await link('property_improvement_has_address', 'property_improvement', 'normalized_address')
  const original_url =
    url +
    '?' +
    Object.entries(q)
      .map(
        ([k, v]) =>
          k + '=' + encodeURIComponent(v[0]).replaceAll("'", '%27').replaceAll('*', '%2A'),
      )
      .join('&')
  await emit('file', { name: 'Memphis DPD building permit ' + a.Record_ID, original_url })
  await link('property_improvement_has_file', 'property_improvement', 'file')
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
