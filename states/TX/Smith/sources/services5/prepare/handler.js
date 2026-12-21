const endpoint = 'https://services5.arcgis.com/KgTmADyzXWOLUPKd/arcgis/rest/services/Parcels/FeatureServer/0/query'
const text = v => String(v ?? '').trim().replace(/\s+/g, ' ')
const upper = v => text(v).toUpperCase()
const key = id => typeof id !== 'string' ? null : /^R(?!0+$)\d{6,8}$/.test(id) ? 'PIN' :
  /^PID-[1-9]\d{0,7}$/.test(id) ? 'PARCELID' : /^[1-9]\d{17}$/.test(id) ? 'ACCOUNT' : null
function query(id) {
  return {
    where: [key(id) + "='" + id + "'"], outFields: ['*'], returnGeometry: ['true'],
    returnCentroid: ['true'], outSR: ['4326'], f: ['json'],
  }
}
function parcel(data, id) {
  const a = data.features?.[0]?.attributes
  if (!key(id) || data.error || data.exceededTransferLimit || !Array.isArray(data.features) ||
      data.features.length !== 1 || a?.[key(id)] !== id || key(a.PIN) !== 'PIN' ||
      key(a.PARCELID) !== 'PARCELID' || key(a.ACCOUNT) !== 'ACCOUNT')
    throw Error('Expected one Smith parcel with consistent identifiers')
  return a
}
function situs(a) {
  const name = upper(a.STREET), suffix = upper(a.SUFFIX), city = upper(a.POSTAL_CITY)
  const pre = upper(a.PRE_DIR), post = upper(a.POST_DIR), zip = text(a.ZIPCODE)
  const street = [pre, name, suffix, post].filter(Boolean).join(' ')
  const number = String(a.NUMBER) + upper(a.ADDRNUMSUF)
  const absent = /\b(?:UNK|UNKNOWN|NONE|NA|N A|TBD|T B D|VACANT|UNASSIGNED|UNAVAILABLE|UNNAMED|TEST|VARIOUS|MULTIPLE|PENDING|MISSING|NULL|REDACTED|CONFIDENTIAL|NO (?:ADDRESS|NAME|STREET)|NOT (?:AVAILABLE|ASSIGNED|APPLICABLE)|X+)\b/
  if (!Number.isSafeInteger(a.NUMBER) || !/^[1-9]\d{0,5}[A-Z]?$/.test(number) || /^9{5}/.test(number) ||
      !/^[A-Z0-9][A-Z0-9 '.-]*$/.test(name) || !/[A-Z]/.test(name) || absent.test(name) || absent.test(city) ||
      /\b(?:SUITE|APT|UNIT|STE|BLDG|LOT|BOX|AND)\b/.test(name) ||
      [pre,post].some(d => d && !/^(?:[NS][EW]?|[EW])$/.test(d)) ||
      (suffix && !/^[A-Z]{2,5}$/.test(suffix)) || (city && !/^[A-Z][A-Z '-]+$/.test(city)) ||
      (zip && !/^75\d{3}$/.test(zip)) || upper(a.FULLNAME) !== street ||
      ![number + ' ' + street, ...(pre ? [number + street] : [])].includes(upper(a.ADDRESS)))
    throw Error('Invalid or conflicting Smith situs')
  return { country_code: 'US', state_code: 'TX', county_name: 'Smith', city_name: city || null,
    postal_code: zip || null, plus_four_postal_code: null, street_number: number, street_name: name,
    street_suffix_type: suffix ? suffix[0] + suffix.slice(1).toLowerCase() : null,
    street_pre_directional_text: pre || null, street_post_directional_text: post || null, unit_identifier: null,
    route_number: /^(?:FM|CR|SH|HWY|COUNTY ROAD) (\d+[A-Z]?)$/.exec(name)?.[1] || null }
}

async function acquireParcel({ input, params, tools }) {
  if (!input || Array.isArray(input) || Object.keys(input).join() !== 'parcel_id' ||
      !key(input.parcel_id) || Object.keys(params || {}).length) throw Error('Expected only a Smith parcel_id string')
  const reply = await tools.http.request({ method: 'GET', url: endpoint, multiValueQueryString: query(input.parcel_id) })
  if (reply.status !== 200) throw Error('Smith GIS HTTP ' + reply.status)
  situs(parcel(reply.json(), input.parcel_id))
  await tools.capture.save('parcel', reply)
}

// Direct CSV selectors remain strings, including padding and leading zeroes.
export async function fetch(context) {
  const row = context.input
  const keys = row && typeof row === 'object' && !Array.isArray(row) ? Object.keys(row) : []
  if (keys.length !== 1 || !['request_identifier', 'parcel_id'].includes(keys[0]) ||
      typeof row[keys[0]] !== 'string' || !row[keys[0]].trim()) {
    throw Error('INVALID_PARCEL_SELECTOR')
  }
  return acquireParcel({ ...context, input: { parcel_id: row[keys[0]] } })
}
