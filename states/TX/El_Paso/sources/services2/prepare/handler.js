const endpoint = 'https://services2.arcgis.com/fKvlzLJczghwPYHS/ArcGIS/rest/services/ElPasoCADWebService/FeatureServer/0/query'
// The appraisal layer publishes both a property number and a geographic account ID.
const geographic = id => typeof id === 'string' && /^[A-Z][A-Z0-9]{14}$/.test(id)
const validId = id => typeof id === 'string' && (/^[1-9]\d{0,9}$/.test(id) || geographic(id))
const text = value => (value ?? '').trim().replace(/\s+/g, ' ')
const upper = value => text(value).toUpperCase()

function query(id) {
  return {
    where: [geographic(id) ? "geo_id='" + id + "'" : 'prop_id=' + id], outFields: ['*'], returnGeometry: ['true'],
    returnCentroid: ['true'], outSR: ['4326'], f: ['json'],
  }
}

function parcel(data, id) {
  const a = data.features?.[0]?.attributes
  if (!validId(id) || data.error || data.exceededTransferLimit || !Array.isArray(data.features) ||
      !data.features.length || !Number.isSafeInteger(a?.prop_id) ||
      a.prop_id < 1 || String(a.prop_id) !== a.prop_id_text || upper(a.county) !== 'G01' ||
      !geographic(a.geo_id) || (geographic(id) ? a.geo_id : a.prop_id_text) !== id)
    throw Error('Expected one El Paso CAD parcel matching both identifiers')
  // Disjoint polygons may repeat one parcel. Never choose one conflicting record.
  const seen = new Set()
  const metadata = /^(?:created_date|last_edited_date|ObjectID_1|CreationDate|Creator|EditDate|Editor|Shape__Area|Shape__Length)$/
  for (const { attributes: part } of data.features) {
    if (!Number.isSafeInteger(part?.ObjectID_1) || seen.has(part.ObjectID_1) ||
        [...Object.keys(a), ...Object.keys(part)].some(k => !metadata.test(k) && a[k] !== part[k]))
      throw Error('Duplicate feature or conflicting parcel parts')
    seen.add(part.ObjectID_1)
  }
  return a
}

const direction = /^(?:[NS][EW]?|[EW])$/
const placeholder = /\b(?:UNKNOWN|N A|NA|NONE GIVEN|UNDEFINED|NOT FOUND|UNK|UNASSIGNED|UNAVAILABLE|UNNAMED|UNDETERMINED|UNDEVELOPED|UNDISCLOSED|UNADDRESSED|INVALID|NONE|NULL|TBD|TBA|VACANT|PENDING|REDACTED|CONFIDENTIAL|NO (?:NAME|SITUS|STREET|ADDRESS|LOCATION|NUMBER)|ADDRESS NOT FOUND|NOT KNOWN|NOT PROVIDED|VARIOUS|UNLISTED|NOT (?:ASSIGNED|AVAILABLE|APPLICABLE))\b|^X+(?: |$)/
const suffixes = {
  STREET: 'St', ROAD: 'Rd', LANE: 'Ln', DRIVE: 'Dr', AVENUE: 'Ave', BOULEVARD: 'Blvd',
  TERRACE: 'Ter', TRAIL: 'Trl', PARKWAY: 'Pkwy', COURT: 'Ct', CIRCLE: 'Cir', PLACE: 'Pl',
  COVE: 'Cv', CROSSING: 'Xing', HIGHWAY: 'Hwy', FREEWAY: 'Fwy',
}
function streetParts(number, pre, raw) {
  const unit = / (?:# *|(?:APT|UNIT|STE|SUITE) #? *)([A-Z0-9]+(?:-[A-Z0-9]+)*)$/.exec(raw)
  const words = (unit ? raw.slice(0, unit.index) : raw).split(' ')
  if (!pre && direction.test(words[0])) pre = words.shift()
  const post = direction.test(words.at(-1)) ? words.pop() : null
  const last = words.at(-1)
  let suffix = null
  if (words.length > 1) {
    suffix = suffixes[last] || (/^(?:RD|DR|LN|AVE|ST|BLVD|CT|TER|HWY|FWY|TRL|CIR|CV|PKWY|WAY|PL|LOOP|XING|RUN|TRCE|BND|WALK|PATH|PASS|SQ|VW|PT|GLN|CRK)$/.test(last)
      ? last[0] + last.slice(1).toLowerCase() : null)
    if (suffix) words.pop()
  }
  const street = words.join(' ')
  if (!/^[1-9]\d*[A-Z]?$/.test(number) || (pre && !direction.test(pre)) ||
      !/^[A-Z0-9][A-Z0-9 .'-]*$/.test(street) || !/[A-Z]/.test(street) || /^(?:[0-9]+|N[ .-]?A|T\.?B\.?D\.?)$/.test(street) ||
      /\b(?:[NS][EW]?|[EW]|UNIT|APT|APARTMENT|SUITE|STE|BLDG|BUILDING|LOT|P\.?O\.? BOX)\b/.test(street) ||
      placeholder.test(street) || /^(?:STREET|ROAD|ADDRESS|ST|RD|XX+|TBD)$/.test(street) ||
      / \d+$/.test(street) && !/^(?:FM|SH|HWY|CR|COUNTY ROAD|STATE HIGHWAY) /.test(street) || (unit && (placeholder.test(unit[1]) || /^0+$/.test(unit[1]))))
    throw Error('Missing, placeholder or ambiguous address')
  return { street_number: number, street_pre_directional_text: pre || null, street_name: street,
    street_suffix_type: suffix, street_post_directional_text: post, unit_identifier: unit?.[1] || null,
    route_number: /^(?:FM|SH|HWY|CR|COUNTY ROAD|STATE HIGHWAY) ?(\d+[A-Z]?)$/.exec(street)?.[1] || null }
}

// Parse only situs fields. The separate addr_* and zip fields belong to the owner.
function situs(a) {
  const city = upper(a.situs_city)
  const zip = /^(\d{5})(?:-?(\d{4}))?$/.exec(text(a.situs_zip))
  const street = upper(a.situs_street)
  const tail = upper(a.situs_street_sufix)
  const parts = /^(?:(ST|RD|DR|LN|CT|CV|AVE|BLVD|TRL|WAY|HWY|LOOP|PL|PKWY|CIR|TER|[NS][EW]?|[EW])(?: |$))?(?:(?:# *|(?:UNIT|STE|APT|SUITE) )?([A-Z0-9-]+))?$/.exec(tail)
  if (!street || !parts || (parts[1] && !direction.test(parts[1]) && / (?:ST|RD|DR|LN|CT|CV|AVE|BLVD|TRL|WAY|HWY|LOOP|PL|PKWY|CIR|TER)$/.test(street)) || (parts[2] && !/\d|#|\b(?:UNIT|STE|APT|SUITE)\b/.test(tail)) ||
      upper(a.situs_state) !== 'TX' || (city && !/^[A-Z][A-Z '-]+$/.test(city)) || placeholder.test(city) ||
      (text(a.situs_zip) && (!zip || /^(00000|99999)$/.test(zip[1]))))
    throw Error('Missing or ambiguous El Paso CAD situs')
  const raw = street + (parts[1] ? ' ' + parts[1] : '') + (parts[2] ? ' #' + parts[2] : '')
  const address = streetParts(upper(a.situs_num), upper(a.situs_street_prefx), raw)
  const legal = [a.legal_desc, a.legal_desc2, a.legal_desc3].map(upper).join(' ')
  const tags = [...legal.matchAll(/\b(?:SUITE|APT|APARTMENT|UNIT)\s+#?([A-Z0-9-]+)/g)]
  if (tags.some(m => m[1] !== address.unit_identifier)) throw Error('Missing or conflicting legal unit')
  if (/\bCONDO(?:S|MINIUMS?)?\b/.test(legal)) {
    if (!address.unit_identifier) throw Error('Missing condo unit')
  }
  return { ...address, country_code: 'US', state_code: upper(a.situs_state), county_name: 'El Paso',
    city_name: city || null, postal_code: zip?.[1] || null, plus_four_postal_code: zip?.[2] || null }
}

async function acquireParcel({ input, params, tools }) {
  if (!input || Array.isArray(input) || Object.keys(input).length !== 1 ||
      !Object.hasOwn(input, 'parcel_id') || !validId(input.parcel_id) || Object.keys(params || {}).length)
    throw Error('Expected only an El Paso CAD parcel_id string')
  const reply = await tools.http.request({ method: 'GET', url: endpoint, multiValueQueryString: query(input.parcel_id) })
  if (reply.status !== 200) throw Error('El Paso CAD HTTP ' + reply.status)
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
