const text = v => String(v ?? '').trim().replace(/\s+/g, ' ')
const clean = v => text(v).toUpperCase()

function situs(line, city, zip, legal) {
  const m = /^([1-9]\d*[A-Z]?) (?:([NS][EW]?|[EW]) )?([A-Z0-9][A-Z0-9 .'-]*?)(?: (?:#\s*|(?:APT|UNIT|STE|SUITE) #?)([A-Z0-9]+(?:-[A-Z0-9]+)*))?$/.exec(clean(line))
  if (!m) throw Error('Expected a numbered property street')
  const [, number, pre, raw, unit] = m
  const suffix = / (ST|RD|DR|LN|AVE|BLVD|PL|TRL|CT|CV|WAY|CIR|TER|PKWY|LOOP|HWY|EXPY)$/.exec(raw)
  const name = suffix ? raw.slice(0, suffix.index) : raw
  const route = /^(?:FM|CR|PR|PRIVATE ROAD|SH|(?:BUS )?HWY|STATE HIGHWAY|COUNTY ROAD) (\d+[A-Z]?)$/.exec(name)
  const postal = /^(7[5-9]\d{3})(?:-?(\d{4}))?$/.exec(zip)
  const invalid = /\b(?:NULL|UNLOCATED|NOT PROVIDED|NOT KNOWN|MULTIPLE|VARIOUS|MISSING|N[ .-]?A|T[ .-]?B[ .-]?D|UNKNOWN|UNK|UNNAMED|UNASSIGNED|TBD|INVALID|UNAVAILABLE|NONE|PENDING|UNDETERMINED|UNADDRESSED|CONFIDENTIAL|REDACTED|PLACEHOLDER|VACANT|TEST|NO (?:ADDRESS|SITUS|NAME|STREET)|NOT (?:ASSIGNED|APPLICABLE|AVAILABLE))\b|^X+$/
  if ([name, city, unit || ''].some(x => invalid.test(x)) || /^0+$/.test(unit) ||
      /^9{5,}/.test(number) || !/[A-Z]/.test(name) || (!route && /\b(?:[NS][EW]?|[EW]|APARTMENT|APT|UNIT|STE|SUITE|BLDG|BUILDING|LOT|PMB|P\.?O\.? BOX|ST|RD|DR|LN|AVE|CT|BLVD)\b/.test(name)) ||
      (city && !/^[A-Z][A-Z '-]+$/.test(city)) || (zip && !postal))
    throw invalidSourceRecord;
  if ((/\bCONDO(?:S|MINIUMS?)?\b/.test(legal) && !unit) ||
      [...legal.matchAll(/\b(?:APT|UNIT|SUITE) #?([A-Z0-9-]+)/g)].some(x => x[1] !== unit))
    throw invalidSourceRecord;
  return {
    country_code: 'US', county_name: 'Wise', state_code: 'TX', city_name: city || null,
    postal_code: postal?.[1] || null, plus_four_postal_code: postal?.[2] || null,
    street_number: number, street_pre_directional_text: pre || null, street_name: name,
    street_suffix_type: suffix ? suffix[1][0] + suffix[1].slice(1).toLowerCase() : null,
    street_post_directional_text: null, route_number: route?.[1] || null, unit_identifier: unit || null,
  }
}


// The Decatur archive supplies submittal dates, not issue or completion dates.
const endpoint = 'https://services1.arcgis.com/PLOR6Lqgjdua9pO5/arcgis/rest/services/Building_Permits_NEW/FeatureServer/1/query'
const kinds = {
  'Mechanical - Residential': 'MechanicalHVAC', 'Mechanical - Commercial': 'MechanicalHVAC',
  'Plumbing - Residential': 'Plumbing', 'Plumbing - Commercial': 'Plumbing',
  'Electrical - Residential': 'Electrical', 'Electrical - Commercial': 'Electrical',
  'Pool - Commercial': 'PoolSpaInstallation', 'Pool - Residential': 'PoolSpaInstallation',
  'Residential - Solar': 'Solar', Roofing: 'Roofing', Fence: 'Fencing', Demolition: 'Demolition',
  'Residential - New': 'ResidentialConstruction', 'Commercial - New Build': 'CommercialConstruction',
  'Residential - Add-On/Remodel': 'ResidentialConstruction',
  'Commercial - Add-On/Remodel': 'CommercialConstruction',
  'Commercial - New Finish Out': 'CommercialConstruction',
  'Residential - Accessory Structure': 'ResidentialConstruction',
  'Commercial - Accessory Structure': 'CommercialConstruction',
  'Retaining Wall': 'GeneralBuilding',
}
function submitted(value) {
  const m = /^(\d\d)-(\d\d)-(\d\d), (?:[1-9]|1[012]):[0-5]\d[ap]m$/.exec(value)
  if (!m) throw Error('Missing permit submission')
  const day = '20' + m[3] + '-' + m[1] + '-' + m[2]
  if (new Date(day).toISOString().slice(0,10) !== day || day > '2025-12-29')
    throw invalidSourceRecord;
  return day
}
function selector(row) {
  if (!Number.isSafeInteger(row.OBJECTID) || row.OBJECTID <= 0 || row.Status !== 'Issued' ||
      !Object.hasOwn(kinds, row.Record_Type) ||
      !/^[A-Z]+-\d{2}-\d+$/.test(row.Record__) ||
      row.Record__.split('-')[1] !== submitted(row.Submittal_Date).slice(2,4))
    throw invalidSourceRecord;
  return { object_id: String(row.OBJECTID), permit_number: row.Record__, submitted: row.Submittal_Date }
}
function rows(data) {
  if (data.error || data.exceededTransferLimit || !Array.isArray(data.features))
    throw invalidSourceRecord;
  return data.features.map(x => x.attributes)
}
function query(id) {
  return { where: ['OBJECTID=' + id], outFields: ['*'], returnGeometry: ['false'], f: ['json'] }
}
function detail(data) {
  const [row,...extra] = rows(data)
  if (!row || extra.length) throw invalidSourceRecord;
  const key = selector(row)
  const m = /^(.+), DECATUR TX (76234)(?:-(\d{4}))?$/.exec(clean(row.Address))
  if (!m || (row.Parcel && !/^[A-Z0-9]{5}\.[A-Z0-9]{4}\.[A-Z0-9]{2}$/.test(row.Parcel)) ||
      !/^https:\/\/app\.govwell\.com\/record\/[a-f0-9-]{36}$/i.test(row.Record_URL))
    throw invalidSourceRecord;
  const site = situs(m[1], 'DECATUR', m[2] + (m[3] ? '-' + m[3] : ''), '')
  if (!site.street_suffix_type && !site.route_number) throw invalidSourceRecord;
  return { row, key, site }
}

async function mapPreparedRecord({ input, readCapture, writeJson, writeRelationship }) {
  const [capture, ...extra] = input.captures.captures
  if (extra.length || capture?.name !== 'permit' || !input.capture_documents?.permit)
    throw invalidSourceRecord;
  const { row, key, site } = detail(JSON.parse(await readCapture('permit')))
  const r = capture.request
  const expected = query(key.object_id)
  const q = r.multiValueQueryString
  if (r.method !== 'GET' || r.url !== endpoint || Object.keys(q).length !== Object.keys(expected).length ||
      Object.entries(expected).some(([k,v]) => !Array.isArray(q[k]) || q[k].length !== 1 || q[k][0] !== v[0]) ||
      input.captures.sourceUrl !== endpoint + '?where=OBJECTID%3D' + key.object_id + '&outFields=*&returnGeometry=false&f=json')
    throw invalidSourceRecord;
  const link = (type, from, to) => writeRelationship({ name: 'rel_' + from + '_' + to, type, from, to })
  async function emit(name, value) {
    await writeJson(name, value)
    await link(name + '_has_source_http_request', name, 'source_http_request')
  }
  await writeJson('source_http_request', r)
  await link('source_http_request_has_source_document', 'source_http_request', input.capture_documents.permit)
  const action = { 'Residential - New': 'New', 'Commercial - New Build': 'New', Demolition: 'Remove' }
  await emit('property_improvement', {
    permit_number: row.Record__, application_received_date: submitted(row.Submittal_Date),
    improvement_type: kinds[row.Record_Type], improvement_status: 'Permitted',
    improvement_action: action[row.Record_Type] || null, completion_date: null, contractor_type: null,
  })
  await emit('normalized_address', site)
  await link('property_improvement_has_address', 'property_improvement', 'normalized_address')
  if (row.Parcel) {
    await emit('parcel', { parcel_identifier: row.Parcel })
    await link('parcel_has_property_improvement', 'parcel', 'property_improvement')
  }
  await emit('file', { name: 'Decatur permit ' + row.Record__, original_url: row.Record_URL })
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
