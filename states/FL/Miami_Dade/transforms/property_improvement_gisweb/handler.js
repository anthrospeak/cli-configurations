const clean = (value) =>
  String(value ?? '')
    .trim()
    .replace(/\s+/g, ' ')
    .toUpperCase()
const directions = /^(?:N|S|E|W|NE|NW|SE|SW)$/
const suffixes = {
  ST: 'St',
  STREET: 'St',
  AVE: 'Ave',
  AV: 'Ave',
  AVENUE: 'Ave',
  RD: 'Rd',
  ROAD: 'Rd',
  BLVD: 'Blvd',
  DR: 'Dr',
  TER: 'Ter',
  LN: 'Ln',
  CT: 'Ct',
  CIR: 'Cir',
  WAY: 'Way',
  PL: 'Pl',
  TRL: 'Trl',
  PKWY: 'Pkwy',
  HWY: 'Hwy',
  SQ: 'Sq',
  CSWY: 'Cswy',
  PATH: 'Path',
  LOOP: 'Loop',
}
function address(number, pre, name, suffix, post, unit, city, zip) {
  if (
    !/^[1-9]\d*[A-Z]?$/.test(number) ||
    !name ||
    !/[A-Z1-9]/.test(name) ||
    /\b(?:UNKNOWN|UNK|NO SITE|NO SITUS|NO STREET|TO BE ASSIGNED|VACANT|UNASSIGNED|UNAVAILABLE|UNDETERMINED|TBD|NONE|NULL|ADDRESS|UNNAMED|UNDESIGNATED|N\/A|WITHHELD|EXEMPT|REDACTED|NOT ASSIGNED)\b|^0+$|[#,]/.test(
      name,
    ) ||
    name.split(' ').some((w) => directions.test(w)) ||
    (pre && !directions.test(pre)) ||
    (post && !directions.test(post)) ||
    (suffix && !Object.hasOwn(suffixes, suffix)) ||
    (unit && (!/^[A-Z0-9][A-Z0-9./-]*$/.test(unit) || /^(?:0+|UNKNOWN|NONE|N\/A|TBD|NULL)$/.test(unit)))
  )
    throw invalidSourceRecord;
  return {
    street_number: number,
    street_pre_directional_text: pre || null,
    street_name: name,
    street_suffix_type: suffixes[suffix] ?? null,
    street_post_directional_text: post || null,
    unit_identifier: unit || null,
    route_number: null,
    city_name: city || null,
    state_code: 'FL',
    country_code: 'US',
    county_name: 'Miami Dade',
    postal_code: zip?.[1] || null,
    plus_four_postal_code: zip?.[2] && zip[2] !== '0000' ? zip[2] : null,
  }
}

const endpoint = 'https://gisweb.miamidade.gov/arcgis/rest/services/MD_LandInformation/MapServer/1/query'
function validDay(value) {
  return (
    typeof value === 'string' &&
    /^\d{4}-\d\d-\d\d$/.test(value) &&
    Number.isFinite(Date.parse(value)) &&
    new Date(value).toISOString().slice(0, 10) === value
  )
}
function permitRows(data) {
  if (data.error || !Array.isArray(data.features)) throw invalidSourceRecord;
  return data.features.map(({ attributes: a }) => {
    if (!Number.isSafeInteger(a?.ID) || a.ID <= 0 || !Number.isSafeInteger(a.ISSUDATE))
      throw invalidSourceRecord;
    return {
      request_identifier: String(a.ID),
      issue_date: new Date(a.ISSUDATE).toISOString().slice(0, 10),
    }
  })
}
function verify(data, id, date) {
  const rows = permitRows(data)
  if (
    data.exceededTransferLimit ||
    rows.length !== 1 ||
    rows[0].request_identifier !== id ||
    rows[0].issue_date !== date
  )
    throw invalidSourceRecord;
  return data.features[0].attributes
}

async function mapPreparedRecord({ input, readCapture, writeJson, writeRelationship }) {
  const capture = 'permit'

  const captures = input.captures.captures
  if (captures.length !== 1 || captures[0].name !== capture || captures[0].request.url !== endpoint)
    throw invalidSourceRecord;
  const request = captures[0].request,
    query = request.multiValueQueryString
  const source = 'source_http_request'
  const link = (type, from, to) => writeRelationship({ type, from, to, name: 'rel_' + from + '_' + to })
  async function emit(type, value, key = type) {
    await writeJson(key, value)
    await link(type + '_has_source_http_request', key, source)
  }
  await writeJson(source, request)
  await link('source_http_request_has_source_document', source, input.capture_documents[capture])

  const id = input.captures.request_identifier
  if (
    !/^[1-9]\d{0,14}$/.test(id) ||
    query.where?.length !== 1 ||
    query.where[0] !== 'ID=' + id ||
    query.outFields?.join() !== '*'
  )
    throw invalidSourceRecord;
  const data = JSON.parse(await readCapture(capture))
  const day = permitRows(data)[0]?.issue_date
  if (!validDay(day)) throw Error('Missing permit issue date')
  const a = verify(data, id, day)
  const tokens = clean(a.ADDRESS).split(' ')
  const num = tokens.shift(),
    pre = directions.test(tokens[0]) ? tokens.shift() : ''
  const post = directions.test(tokens.at(-1)) ? tokens.pop() : ''
  const suffix = tokens.length > 1 && Object.hasOwn(suffixes, tokens.at(-1)) ? tokens.pop() : ''
  const unit = clean(a.UNIT)
  if (
    tokens.some(
      (w, i) =>
        (i < tokens.length - 1 && Object.hasOwn(suffixes, w)) ||
        /^(?:UNIT|APT|STE|SUITE|BLDG|FLOOR|LOT)$/.test(w),
    ) ||
    (a.ISCONDO === 'Y' && !unit)
  )
    throw invalidSourceRecord;
  // The permit layer has no situs city or postal code.
  await emit('normalized_address', address(num, pre, tokens.join(' '), suffix, post, unit))
  const desc = clean(a.DESC1),
    type = clean(a.TYPE)
  const category = /SOLAR PHOTOVOLTAIC/.test(desc)
    ? 'Solar'
    : /FIRE (?:ALARM|SPRINKLER)/.test(desc)
      ? 'FireProtectionSystem'
      : /^(WINDOWS|DOORS|EXTERIOR OPENINGS)/.test(desc)
        ? 'ExteriorOpeningsAndFinishes'
        : /AWNING|SHUTTER/.test(desc)
          ? 'ShutterAwning'
          : /ROOF|SHINGLE/.test(desc)
            ? 'Roofing'
            : /LAWN SPRINKLER/.test(desc)
              ? 'LandscapeIrrigation'
              : /DEMOLITION/.test(desc)
                ? 'Demolition'
                : /FENCE/.test(desc)
                  ? 'Fencing'
                  : /A\/C|HEATING|VENTILATION|COOLING/.test(desc)
                    ? 'MechanicalHVAC'
                    : {
                        ELEC: 'Electrical',
                        PLUM: 'Plumbing',
                        FIRE: 'FireProtectionSystem',
                        BLDG: 'GeneralBuilding',
                      }[type]
  if (!category) throw Error('Unsupported permit category')
  const status = clean(a.BPSTATUS)
  const co = clean(a.BLDCMPDT)
  const complete =
    co && co !== '00000000' ? co.slice(0, 4) + '-' + co.slice(4, 6) + '-' + co.slice(6) : null
  if (complete && (!validDay(complete) || complete < day)) throw Error('Invalid CO/CC date')
  const license = clean(a.CONTRNUM)
  const name = clean(a.CONTRNAME)
    .split(/\s+D\/?B\/?A[: ]/)[0]
    .replace(/\.$/, '')
  const business = /\b(?:INC|LLC|CORP|CORPORATION|INCORPORATED|LTD|LLP|LP)$/.test(name)
  const classified = business && /^(?:CGC|EC|CAC|CFC|CCC|FPC)\d+$/.test(license)
  await emit('property_improvement', {
    permit_number: id,
    permit_issue_date: day,
    improvement_type: category,
    improvement_status: status === 'F' ? 'Completed' : status === 'A' ? 'Permitted' : null,
    improvement_action: /^REPLACE(?:MENT)?\b/.test(clean(a.FFRMLINE)) ? 'Replacement' : undefined,
    completion_date: complete,
    contractor_type: classified
      ? license.startsWith('CGC')
        ? 'GeneralContractor'
        : 'Specialist'
      : null,
  })
  await link('property_improvement_has_address', 'property_improvement', 'normalized_address')
  const folio = clean(a.FOLIO)
  if (folio && !/^0+$/.test(folio)) {
    if (!/^\d{13}$/.test(folio)) throw Error('Invalid permit folio')
    await emit('parcel', { parcel_identifier: folio })
    await link('parcel_has_property_improvement', 'parcel', 'property_improvement')
  }
  if (business) {
    await emit('company', { name, sunbiz_document_number: null })
    await link('property_improvement_has_contractor', 'property_improvement', 'company')
    if (classified) {
      await emit('license', { license_identifier: license })
      await link('contractor_has_license', 'company', 'license')
    }
  }
  await emit('file', {
    name: 'Miami-Dade County Building Permit ' + id,
    original_url: endpoint + '?where=ID%3D' + id + '&outFields=%2A&returnGeometry=false&f=json',
  })
  await link('property_improvement_has_file', 'property_improvement', 'file')

  // This field reports the most recent inspection. It does not identify a final inspection or outcome.
  const last = clean(a.LSTINSDT)
  if (last && last !== '00000000') {
    const date = last.slice(0, 4) + '-' + last.slice(4, 6) + '-' + last.slice(6)
    if (!validDay(date) || date < day) throw invalidSourceRecord;
    await emit('inspection', { permit_number: id, completed_date: date })
    await link('property_improvement_has_inspection', 'property_improvement', 'inspection')
    await link('inspection_has_file', 'inspection', 'file')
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
