const layer =
  'https://services2.arcgis.com/x5zvhhxfUuRDntRe/arcgis/rest/services/Parcels/FeatureServer/0/query'
const clean = (value) =>
  String(value ?? '')
    .trim()
    .replace(/\s+/g, ' ')
function where(id) {
  if (
    typeof id !== 'string' ||
    !/^[A-Z0-9]{3} [A-Z0-9]{3} [A-Z0-9]{2} [A-Z0-9]{4} [A-Z0-9]{4} [A-Z0-9]{4}$/.test(id)
  )
    throw invalidSourceRecord;
  return "PARCEL_NUMBER='" + id + "' AND CONFIDENTIAL='N'"
}
function parcel(data, id) {
  if (data.error || data.exceededTransferLimit || data.features?.length !== 1)
    throw invalidSourceRecord;
  const a = data.features[0].attributes
  if (a.PARCEL_NUMBER !== id || a.STCOFIPS !== '12053' || a.CONFIDENTIAL !== 'N')
    throw invalidSourceRecord;
  const line = ['HOUSENO', 'PREDIR', 'STREET', 'STRTYPE', 'SUFFDIR', 'SECTYPE', 'SECLOC']
    .map((k) => clean(a['SITUS_' + k]))
    .filter(Boolean)
    .join(' ')
  const placeholder =
    /^(?:N\/?A|UNK(?:NOWN)?|UNAVAILABLE|UNNAMED|NONE|NULL|TBD|NOT (?:AVAILABLE|ASSIGNED)|NO (?:ADDRESS|SITUS|NAME|STREET)(?: ASSIGNED)?|UNASSIGNED|VACANT|PRIVATE|REDACTED|CONFIDENTIAL|EXEMPT|WITHHELD|X+|0+)$/i
  const unit = clean(a.SITUS_SECLOC)
  const unitType = clean(a.SITUS_SECTYPE)
  if (
    !Number.isSafeInteger(a.SITUS_HOUSENO) ||
    a.SITUS_HOUSENO <= 0 ||
    [a.SITUS_STREET, a.SITUS_CITY].some(
      (v) => typeof v !== 'string' || !/[A-Z]/i.test(v) || placeholder.test(clean(v)),
    ) ||
    /\b(?:APT|UNIT|STE|SUITE)\b|#/.test(a.SITUS_STREET) ||
    !/^[A-Z .'-]+$/i.test(clean(a.SITUS_CITY)) ||
    !/^3[2-4]\d{3}$/.test(clean(a.SITUS_ZIP5)) ||
    (clean(a.SITUS_ZIP4) && !/^\d{4}$/.test(clean(a.SITUS_ZIP4))) ||
    ((unit || unitType) &&
      (!/^(APT|UNIT|STE|#)$/.test(unitType) || !/^[A-Z0-9-]+$/.test(unit) || placeholder.test(unit))) ||
    clean(a.SITUS_ADDRESS) !== line
  )
    throw invalidSourceRecord;
  return a
}
async function mapPreparedRecord({ input, readCapture, writeJson, writeRelationship }) {
  const request = (name) => input.captures.captures.find((c) => c.name === name)?.request
  const data = JSON.parse(await readCapture('source'))
  const id = data.features?.[0]?.attributes?.PARCEL_NUMBER
  const query = request('source')
  if (
    input.captures.captures.length !== 1 ||
    query?.multiValueQueryString?.where?.length !== 1 ||
    query?.method !== 'GET' ||
    query.url !== layer ||
    query.multiValueQueryString?.where?.[0] !== where(id)
  )
    throw invalidSourceRecord;
  const a = parcel(data, id)
  const suffix = clean(a.SITUS_STRTYPE)
  const address = {
    street_number: String(a.SITUS_HOUSENO),
    street_name: clean(a.SITUS_STREET),
    street_suffix_type: suffix ? suffix[0] + suffix.slice(1).toLowerCase() : null,
    street_pre_directional_text: clean(a.SITUS_PREDIR) || null,
    street_post_directional_text: clean(a.SITUS_SUFFDIR) || null,
    city_name: clean(a.SITUS_CITY),
    postal_code: clean(a.SITUS_ZIP5),
    plus_four_postal_code: clean(a.SITUS_ZIP4) || null,
    county_name: 'Hernando',
    state_code: 'FL',
    country_code: 'US',
    unit_identifier: clean(a.SITUS_SECLOC) || null,
    route_number: null,
  }
  const link = (type, from, to) => writeRelationship({ type, from, to, name: 'rel_' + from + '_to_' + to })
  async function evidence(capture, name) {
    await writeJson(name, request(capture))
    await link('source_http_request_has_source_document', name, input.capture_documents[capture])
  }
  async function emit(type, value, name = type, source = 'source_http_request') {
    await writeJson(name, value)
    await link(type + '_has_source_http_request', name, source)
  }
  await evidence('source', 'source_http_request')
  await emit('normalized_address', address)
  const built =
    a.STRUCT1_ACT_YEAR > 1700 && a.STRUCT1_ACT_YEAR <= a.CER_ROLL_YEAR ? a.STRUCT1_ACT_YEAR : undefined
  const home = a.CER_DOR_CODE === 1
  const legal = [a.LEGAL1, a.LEGAL2, a.LEGAL3, a.LEGAL4].map(clean).filter(Boolean).join(' ')
  await emit('property', {
    parcel_identifier: id,
    property_type: 'LandParcel',
    property_legal_description_text: legal || null,
    subdivision: /\bUNIT \d+$/.test(clean(a.LEGAL1)) ? clean(a.LEGAL1) : undefined,
    property_usage_type: home ? 'Residential' : undefined,
    property_structure_built_year: built,
    number_of_units: a.CER_RESID_UNITS || undefined,
    build_status: built ? 'Improved' : undefined,
  })
  await link('property_has_address', 'property', 'normalized_address')
  await emit('location', {
    township: clean(a.TOWNSHIP) || null,
    range: clean(a.RANGE) || null,
    section: clean(a.SECTION) || null,
    block: clean(a.BLOCK) || null,
    lot: clean(a.LOT) || null,
  })
  await link('property_has_location', 'property', 'location')
  await emit('file', {
    name:
      a.LSALE_ORBOOK > 0 && a.LSALE_ORPAGE > 0
        ? 'Hernando County parcel record with sale in OR ' + a.LSALE_ORBOOK + '/' + a.LSALE_ORPAGE
        : 'Hernando County public parcel record',
    original_url: input.captures.sourceUrl,
  })
  await link('property_has_file', 'property', 'file')
  if (
    Number.isInteger(a.LSALE_DATE) &&
    a.LSALE_DATE !== 0 &&
    a.LSALE_DATE > Date.UTC(1900, 0, 1) &&
    a.LSALE_DATE % 86400000 === 0 &&
    a.LSALE_DATE <= Date.now()
  ) {
    await emit('sales_history', {
      ownership_transfer_date: new Date(a.LSALE_DATE).toISOString().slice(0, 10),
      purchase_price_amount: a.LSALE_PRICE > 0 ? a.LSALE_PRICE : undefined,
    })
    await link('property_has_sales_history', 'property', 'sales_history')
    await link('sales_history_has_file', 'sales_history', 'file')
  } else throw Error('No sale in public parcel view')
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
