// H-GAC's permitted on-site sewage facility point layer. Permit numbers are
// local to the issuing agent. Bind the row ID, permit number and date together.
const endpoint = 'https://services1.arcgis.com/Z6SBWLWGRRejblAA/arcgis/rest/services/SAB_and_OSSFs_WFL1/FeatureServer/3/query'
const scope = "County='LIBERTY'"
const text = v => (v ?? '').trim().replace(/\s+/g, ' ').toUpperCase()

function issueDate(value) {
  const m = typeof value === 'string' && /^(\d{1,2})\/(\d{1,2})\/(\d{4})$/.exec(value)
  if (!m) throw Error('Expected a full permit date')
  const iso = m[3] + '-' + m[1].padStart(2, '0') + '-' + m[2].padStart(2, '0')
  if (!(iso > '1900-01-01' && Date.parse(iso) <= Date.now() && new Date(iso).toISOString().slice(0, 10) === iso))
    throw invalidSourceRecord;
  return iso
}

function key(row) {
  const id = row.OBJECTID
  const number = row.Permit_Number
  const date = issueDate(row.Permit_Date)
  if (row.County !== 'LIBERTY' || text(row.Authorized_Agent) !== 'LIBERTY COUNTY' || !Number.isSafeInteger(id) || id < 1 ||
      typeof number !== 'string' || !/^[A-Z0-9][A-Z0-9 ./-]*$/i.test(number) || !/[1-9]/.test(number) ||
      (text(row.Permit_Year) && text(row.Permit_Year) !== date.slice(0, 4)))
    throw invalidSourceRecord;
  return { object_id: String(id), permit_number: number, permit_date: row.Permit_Date }
}

function query(id) {
  return { where: [scope + ' AND OBJECTID=' + id], outFields: ['*'], returnGeometry: ['true'], outSR: ['4326'], f: ['json'] }
}

function records(data) {
  if (data.error || !Array.isArray(data.features) || data.exceededTransferLimit)
    throw invalidSourceRecord;
  return data.features.map(f => f.attributes)
}

function address(row) {
  // Earlier Liberty submittals put the entire road in Street_Number_Sfx.
  // Require both printed labels to corroborate this layout.
  const extra = text(row.Street_Number_Sfx)
  const shifted = !text(row.Street_Name) && /^(?:CR|FM|HWY|COUNTY ROAD) \d+[A-Z]?$/.test(extra)
  if (shifted && (!text(row.Full_Address) || !text(row.Full_Address_Unit_Number))) throw invalidSourceRecord;
  const number = text(row.Street_Number) + (shifted ? '' : extra)
  const direction = value => {
    const d = text(value).replace(/\.$/, '')
    return ({ NORTH: 'N', SOUTH: 'S', EAST: 'E', WEST: 'W' })[d] || d
  }
  const pre = direction(row.Street_Pfx)
  const post = direction(row.Street_Sfx)
  const raw = shifted ? extra : text(row.Street_Name)
  const kind = text(row.Street_Type)
  const city = text(row.City)
  const state = text(row.State)
  const zip = text(row.Zip_Code)
  // Some vintages repeat the five-digit ZIP in the extension column.
  const plus = text(row.Zip_Plus4) === zip ? '' : text(row.Zip_Plus4)
  const unitText = text(row.Unit_Num)
  const unit = unitText.replace(/^(?:#\s*|(?:APT|STE|SUITE|UNIT) #?)/, '')
  const types = /(?:^| )(RD|ST|AVE|TRCE|LN|CIR|BLVD|TRL|DR|HWY|CT|PL|WAY|LOOP|PKWY|CV|TER|BND)$/
  const embedded = types.exec(raw)
  const street = embedded ? raw.slice(0, embedded.index) : raw
  const suffix = kind || embedded?.[1]
  const placeholder = /\b(?:NONE|TBD|UNK|NA|N A|UNKNOWN|UNDISCLOSED|UNASSIGNED|UNNAMED|UNAVAILABLE|PENDING|INVALID|NULL|VACANT|REDACTED|CONFIDENTIAL|NO (?:ADDRESS|SITUS|NAME)|NOT (?:AVAILABLE|APPLICABLE|ASSIGNED))\b|^X+$/
  if (!/^[1-9]\d*[A-Z]?$/.test(number) || !/^[A-Z0-9][A-Z0-9 .'-]*$/.test(street) || !/[A-Z]/.test(street) ||
      /\b(?:[NS][EW]?|[EW]|UNIT|STE|SUITE|APT|BLDG|LOT|P\.?O\.? BOX)\b/.test(street) ||
      [city, street, unit].some(v => placeholder.test(v)) ||
      [pre, post].some(v => v && !/^(?:[NS][EW]?|[EW])$/.test(v)) ||
      (kind && (!types.test(kind) || kind.includes(' ') || (embedded && kind !== embedded[1]))) ||
      (unitText && (!/^[A-Z0-9]+(?:-[A-Z0-9]+)*$/.test(unit) || /^0+$/.test(unit))) ||
      !/^[A-Z][A-Z '-]*$/.test(city) || !/^(?:TX|TEXAS)$/.test(state) ||
      (zip && !/^7\d{4}$/.test(zip)) || (plus && (!zip || !/^\d{4}$/.test(plus))))
    throw invalidSourceRecord;
  // The source prints Unit_Num after the house number in the second label.
  // Check both published labels, including street, city and any ZIP.
  const normalize = s => text(s.replace(/,/g, ' ').replace(/\b(N|E|S|W|RD)\.(?= |$)/gi, '$1').replace(/\bTEXAS\b/gi, 'TX'))
  for (const [field, tag] of [['Full_Address', ''], ['Full_Address_Unit_Number', unitText]]) {
    const label = normalize(text(row[field]))
    const line = text([number, tag, pre, raw, post, kind].join(' '))
    const full = line + ' ' + city + ' TX'
    const formats = [line, full]
    if (zip) formats.push(full + ' ' + zip)
    if (plus) formats.push(full + ' ' + zip + '-' + plus)
    if (label && !formats.includes(label)) throw Error('Conflicting OSSF site label or unit')
  }
  const route = /^(?:RD|CR|COUNTY ROAD|FM|SH|STATE HIGHWAY|HWY) (\d+[A-Z]?)(?: |$)/.exec(street)
  return { country_code: 'US', state_code: 'TX', county_name: 'Liberty', city_name: city,
    street_number: number, street_pre_directional_text: pre || null, street_name: street,
    street_suffix_type: suffix ? suffix[0] + suffix.slice(1).toLowerCase() : null,
    street_post_directional_text: post || null, route_number: route?.[1] || null,
    unit_identifier: unit || null, postal_code: zip || null, plus_four_postal_code: plus || null }
}

function permit(data) {
  const rows = records(data)
  if (rows.length !== 1) throw invalidSourceRecord;
  const row = rows[0]
  return { row, selector: key(row), site: address(row) }
}

async function mapPreparedRecord({ input, readCapture, writeJson, writeRelationship }) {
  const captures = input.captures.captures
  if (captures.length !== 1 || captures[0].name !== 'permit') throw invalidSourceRecord;
  const request = captures[0].request
  const { row, selector, site } = permit(JSON.parse(await readCapture('permit')))
  const q = request.multiValueQueryString
  const expected = query(selector.object_id)
  if (request.method !== 'GET' || request.url !== endpoint || Object.keys(q).length !== Object.keys(expected).length ||
      Object.entries(expected).some(([k, v]) => !Array.isArray(q[k]) || q[k].length !== 1 || q[k][0] !== v[0]))
    throw Error('Permit and request disagree')
  const url = endpoint + '?where=County%3D%27LIBERTY%27+AND+OBJECTID%3D' + selector.object_id +
    '&outFields=*&returnGeometry=true&outSR=4326&f=json'
  if (input.captures.sourceUrl !== url) throw invalidSourceRecord;
  const link = (type, from, to) => writeRelationship({ type, from, to, name: 'rel_' + from + '_' + to })
  async function emit(name, value) {
    await writeJson(name, value)
    await link(name + '_has_source_http_request', name, 'source_http_request')
  }
  await writeJson('source_http_request', request)
  await link('source_http_request_has_source_document', 'source_http_request', input.capture_documents.permit)
  await emit('property_improvement', {
    permit_number: row.Permit_Number, permit_issue_date: issueDate(row.Permit_Date),
    improvement_type: 'Plumbing', improvement_status: 'Permitted',
    improvement_action: null, completion_date: null, contractor_type: null,
  })
  await emit('normalized_address', site)
  await link('property_improvement_has_address', 'property_improvement', 'normalized_address')
  // Describe the permitted sewage system. No connection or installation
  // date follows from issuance. System subtypes remain in the capture.
  if (/\b(?:AEROBIC|SEPTIC)\b/.test(text(row.System_Type))) {
    await emit('utility', {
      sewer_type: 'Septic', water_source_type: null, public_utility_type: null,
      cooling_system_type: null, heating_system_type: null, plumbing_system_type: null,
      plumbing_system_type_other_description: null, electrical_panel_capacity: null,
      electrical_wiring_type: null, electrical_wiring_type_other_description: null,
      hvac_condensing_unit_present: null, hvac_unit_condition: null, hvac_unit_issues: null,
      solar_panel_type: null, solar_panel_type_other_description: null, smart_home_features: null,
      smart_home_features_other_description: null,
    })
    await link('property_improvement_has_utility', 'property_improvement', 'utility')
  }
  await emit('file', { name: 'H-GAC OSSF permit ' + row.Permit_Number,
    original_url: input.captures.sourceUrl.replaceAll('*', '%2A') })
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
