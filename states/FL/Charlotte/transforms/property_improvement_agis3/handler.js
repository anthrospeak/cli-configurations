const clean = (v) =>
  String(v ?? '')
    .replace(/\s+/g, ' ')
    .trim()
const upper = (v) => clean(v).toUpperCase()
const unknown =
  /\b(?:TBD|TBA|UNKNOWN|UNK|UNASSIGNED|UNNAMED|NONE|NULL|N A|NA|NO ADDRESS|NO NAME|NOT ASSIGNED|NOT AVAILABLE|NOT PROVIDED|NO STREET|NO LOCATION|NO SITUS|UNAVAILABLE|UNDISCLOSED|UNDETERMINED|UNLISTED|EXEMPT|WITHHELD|CONFIDENTIAL|REDACTED|RESTRICTED|VACANT|MULTIPLE|PO BOX|PRIVATE|PENDING|TEST|INVALID|X{2,})\b/
function address(line, locality) {
  const city = upper(locality).match(/^([A-Z][A-Z '-]+) (33[89]\d\d|342\d\d)(?:-(\d{4}))?$/)
  const street = upper(line)
    .replace(/\./g, '')
    .match(
      /^([1-9]\d*[A-Z]?) (?:(N|S|E|W|NE|NW|SE|SW) )?([A-Z0-9 '-]+?) (ST|RD|DR|LN|AVE?|TRL|CT|PL|WAY|CIR|TER|BLVD|PKWY|LOOP|RUN|CV|PT|PASS|XING|TRCE|BND|WALK|HWY|PATH|GLN|LNDG|SQ|PLZ|ROW)(?: (N|S|E|W|NE|NW|SE|SW))?(?: (?:- )?(?:APT |UNIT |STE |SUITE |# ?)([A-Z0-9]+(?:-[A-Z0-9]+)*))?$/,
    )
  if (
    !city ||
    !street ||
    unknown.test(upper(line + ' ' + locality)) ||
    /\b(?:UNIT|BLDG|APT|STE|SUITE|OR|AND|N|S|E|W|NE|NW|SE|SW)\b/.test(street[3]) ||
    !/[A-Z]/.test(street[3]) ||
    /^0+$/.test(street[6] || '')
  )
    throw invalidSourceRecord;
  const suffix = street[4] === 'AV' ? 'AVE' : street[4]
  return {
    street_number: street[1],
    street_pre_directional_text: street[2] || null,
    street_name: street[3],
    street_suffix_type: suffix[0] + suffix.slice(1).toLowerCase(),
    street_post_directional_text: street[5] || null,
    unit_identifier: street[6] || null,
    route_number: null,
    city_name: city[1],
    postal_code: city[2],
    plus_four_postal_code: city[3] || null,
    state_code: 'FL',
    county_name: 'Charlotte',
    country_code: 'US',
  }
}
const url =
  'https://agis3.charlottecountyfl.gov/arcgis/rest/services/Internal/CCGIS_ComDev_Internal/MapServer/159/query'
function filter(id) {
  if (typeof id !== 'string' || !/^20\d{9}$/.test(id))
    throw invalidSourceRecord;
  return "RECORD_ID='" + id + "'"
}
function rows(data) {
  if (data.error || data.exceededTransferLimit || !Array.isArray(data.features))
    throw invalidSourceRecord;
  return data.features.map((f) => f.attributes)
}
function issued(r) {
  return (
    r.AGENCY_ID === 'BOCC' &&
    /^(Residential|Commercial) /.test(r.RECORD_TYPE) &&
    ['Permit Issued', 'Permit Issued - In Review', 'C of O Issued', 'Closed'].includes(
      r.RECORD_STATUS,
    )
  )
}
function day(ms) {
  if (!Number.isSafeInteger(ms) || ms < Date.UTC(2000, 0, 1))
    throw invalidSourceRecord;
  return new Date(ms).toISOString().slice(0, 10)
}
function permit(data, id) {
  const records = rows(data)
  if (records.length !== 1 || records[0].RECORD_ID !== id || !issued(records[0]))
    throw invalidSourceRecord;
  const r = records[0]
  const site = address(r.STANDARD, clean(r.POSTOFFICE) + ' ' + clean(r.ZIPCODE))
  const street = [r.PREDIR, r.NAME, r.TYPE, r.SUFDIR].map(upper).filter(Boolean).join(' ')
  const unit = upper(r.UNIT)
  if (
    !Number.isSafeInteger(r.NUMBER) ||
    String(r.NUMBER) !== site.street_number ||
    upper(r.STREET) !== street ||
    upper(r.NAME) !== site.street_name ||
    upper(r.PREDIR) !== (site.street_pre_directional_text || '') ||
    upper(r.SUFDIR) !== (site.street_post_directional_text || '') ||
    upper(r.TYPE).replace(/^AV$/, 'AVE') !== upper(site.street_suffix_type) ||
    unit !== (site.unit_identifier || '') ||
    clean(r.BUILDING) ||
    clean(r.PRETYPE) ||
    clean(r.HIGHWAY) ||
    (clean(r.ADDR_FULL_LINE_) && upper(r.ADDR_FULL_LINE_) !== upper(r.STANDARD))
  )
    throw invalidSourceRecord;
  const account = clean(r.ACCOUNT)
  if (account && (typeof r.ACCOUNT !== 'string' || !/^(?!0+$)\d{12}$/.test(account)))
    throw Error('Invalid permit account')
  const opened = day(r.DATE_OPENED)
  const statusDate = r.DATE_STATUS == null ? undefined : day(r.DATE_STATUS)
  if (statusDate && statusDate < opened) throw Error('Inconsistent permit dates')
  return { r, site, account, opened, statusDate }
}
async function mapPreparedRecord({ input, readCapture, writeJson, writeRelationship }) {
  const captures = input.captures.captures
  const request = captures[0]?.request
  const id = input.captures.request_identifier
  const q = request?.multiValueQueryString
  if (
    captures.length !== 1 ||
    captures[0].name !== 'permit' ||
    request?.method !== 'GET' ||
    request.url !== url ||
    Object.keys(q || {}).length !== 4 ||
    Object.entries({ where: filter(id), outFields: '*', returnGeometry: 'false', f: 'json' }).some(
      ([k, v]) => !Array.isArray(q[k]) || q[k].length !== 1 || q[k][0] !== v,
    )
  )
    throw invalidSourceRecord;
  const { r, site, account, opened, statusDate } = permit(
    JSON.parse(await readCapture('permit')),
    id,
  )
  const link = (type, from, to) =>
    writeRelationship({ type, from, to, name: 'rel_' + from + '_' + to })
  const emit = async (type, fields) => {
    await writeJson(type, fields)
    await link(type + '_has_source_http_request', type, 'source_http_request')
  }
  await writeJson('source_http_request', request)
  await link(
    'source_http_request_has_source_document',
    'source_http_request',
    input.capture_documents.permit,
  )
  await emit('normalized_address', site)
  const description = upper(r.DESCRIPTION)
  const describedUnit = description.match(/^(?:UNIT|SUITE|STE|APT) #?([A-Z0-9-]+)\s*[:,-]/)?.[1]
  if (describedUnit && describedUnit !== site.unit_identifier)
    throw invalidSourceRecord;
  const license = clean(r.LICENSE_NBR)
  const company = clean(r.BUSINESS_NAME)
  const owner = /^(?:OWNER BUILDER|OWNER-BUILDER)$/.test(upper(company))
  const closed = r.RECORD_STATUS === 'Closed',
    certificate = r.RECORD_STATUS === 'C of O Issued'
  // DATE_STATUS is the date of the current status only. A certificate is
  // neither an inspection date nor an explicit date of construction completion.
  await emit('property_improvement', {
    permit_number: id,
    application_received_date: opened,
    permit_issue_date: r.RECORD_STATUS === 'Permit Issued' ? statusDate : undefined,
    permit_close_date: closed ? statusDate : undefined,
    improvement_status: certificate ? 'Completed' : closed ? null : 'Permitted',
    completion_date: null,
    improvement_type: /Mobile Home/.test(r.RECORD_TYPE)
      ? 'MobileHomeRV'
      : /^Residential /.test(r.RECORD_TYPE)
        ? 'ResidentialConstruction'
        : 'CommercialConstruction',
    improvement_action:
      r.RECORD_TYPE === 'Commercial Build out'
        ? 'Alteration'
        : /\bNEW (?:CONSTRUCTION|BUILD|HOME|RESIDENTIAL|SFR|SFD|SFA|SINGLE[- ]FAMILY)\b/.test(
              description,
            )
          ? 'New'
          : /\b(?:REMODEL|ALTERATION)\b/.test(description)
            ? 'Alteration'
            : undefined,
    contractor_type: owner
      ? 'DIY'
      : /^CGC\d+$/.test(license)
        ? 'GeneralContractor'
        : /^(CBC|CRC)\d+$/.test(license)
          ? 'Builder'
          : null,
    is_owner_builder: owner ? true : undefined,
    private_provider_inspections: /PRIVATE PROVIDER (?:FOR )?INSPECTIONS/.test(description)
      ? true
      : undefined,
    private_provider_plan_review: /PRIVATE PROVIDER (?:FOR )?PLAN REVIEW/.test(description)
      ? true
      : undefined,
  })
  await link('property_improvement_has_address', 'property_improvement', 'normalized_address')
  if (account) {
    await emit('parcel', { parcel_identifier: account })
    await link('parcel_has_property_improvement', 'parcel', 'property_improvement')
  }
  if (company && !owner && !unknown.test(upper(company))) {
    await emit('company', { name: company, sunbiz_document_number: null })
    await link('property_improvement_has_contractor', 'property_improvement', 'company')
    if (license && !unknown.test(upper(license)) && !/^0+$/.test(license)) {
      await emit('license', { license_identifier: license })
      await link('contractor_has_license', 'company', 'license')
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
