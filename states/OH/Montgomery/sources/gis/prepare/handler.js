const clean = value => String(value ?? '').replace(/\s+/g, ' ').trim()
const pinPattern = /^[A-Z]\d{2} \d{5} \d{4}$/
const invalid = /\b(?:UNKNOWN|UNK|UNNAMED|NO NAME|NONAME|NONE|NULL|ADDRESS|SITUS|UNAVAILABLE|NOT ASSIGNED|UNASSIGNED|VACANT|UNDETERMINED|VARIOUS|MULTIPLE|TBD|EXEMPT|WITHHELD|REDACTED|NO SITE|N\/?A|TEST|P O BOX|PO BOX|PENDING)\b/
const directions = /^(?:N|E|S|W|NE|NW|SE|SW)$/
const suffixes = 'Ave Blvd Cir Ct Dr Hwy Ln Pl Pkwy Rd Sq St Ter Trl Way Aly Loop Cv Pt Plz Row Walk Park Pass Run Path Bnd Ext Mews Hts Pike'.split(' ')
function address(value) {
  const line = clean(value).toUpperCase()
  const m = /^([1-9]\d*[A-Z]?) ([A-Z0-9' -]+?)(?: (?:APT |UNIT |SUITE |STE |# ?)([A-Z0-9-]+))?$/.exec(line)
  if (!m || invalid.test(line) || /^0+$|^-|-$/.test(m[3] || '') || /^9{5,}$/.test(m[1]))
    throw Error('Missing or placeholder property address')
  const words = m[2].split(' ')
  const post = directions.test(words.at(-1)) ? words.pop() : null
  const suffix = suffixes.find(s => s.toUpperCase() === words.at(-1))
  if (!suffix) throw Error('Unknown street suffix or unit')
  words.pop()
  const pre = directions.test(words[0]) ? words.shift() : null
  if (!words.length || words.some(s => directions.test(s) || !/[A-Z]/.test(s) ||
      /^(?:AND|OR|APT|UNIT|STE|SUITE|BLDG|LOT)$/.test(s))) throw Error('Ambiguous street')
  return {
    street_number: m[1], street_name: words.join(' '), street_suffix_type: suffix,
    street_pre_directional_text: pre, street_post_directional_text: post,
    unit_identifier: m[3] || null, route_number: null, city_name: null,
    postal_code: null, plus_four_postal_code: null,
    county_name: 'Montgomery', state_code: 'OH', country_code: 'US'
  }
}
const url = 'https://gis.mcohio.org/server/rest/services/VantagePoints/AUDGIS_B1/MapServer/7/query'
const where = pin => "SDE.mc_parcel_polygon.TAXPINNO='" + pin + "'"
function record(data, pin) {
  const attrs = data.features?.[0]?.attributes
  if (!pinPattern.test(pin) || data.error || data.exceededTransferLimit || data.features?.length !== 1 ||
      attrs?.['SDE.mc_parcel_polygon.TAXPINNO'] !== pin || attrs['SDE.WEB_CAMA.PARID'] !== pin)
    throw Error('Expected exactly one parcel with matching CAMA record')
  const a = Object.fromEntries(Object.entries(attrs).map(([k,v]) => [k.split('.').pop(), clean(v)]))
  const site = address(a.PARLOC)
  const street = [a.LOC_NBR,a.LOC_DIR,a.LOC_STREET,a.LOC_SUFFIX].filter(Boolean).join(' ')
  if (street !== a.PARLOC || a.LOC_FADDRESS && a.LOC_FADDRESS !== street ||
      a.K_PID && a.K_PID !== pin || a.ADDR_CNT && a.ADDR_CNT !== '1' ||
      a.LOC_STATE && a.LOC_STATE !== 'OH' || a.LOC_CITY && (invalid.test(a.LOC_CITY) || !/^[A-Z '-]+$/.test(a.LOC_CITY)) ||
      a.LOC_ZIP && !/^45\d{3}$/.test(a.LOC_ZIP) || a.LOC_ZIP4 && (!a.LOC_ZIP || !/^\d{4}$/.test(a.LOC_ZIP4)))
    throw Error('Conflicting GIS parcel or situs')
  site.postal_code = a.LOC_ZIP || null
  site.plus_four_postal_code = a.LOC_ZIP4 || null
  site.city_name = a.LOC_CITY || null
  return {a, site}
}

async function acquireParcel({input, params, tools}) {
  const pin = input?.parcel_id
  if (typeof pin !== 'string' || !pinPattern.test(pin) || Object.keys(input).join() !== 'parcel_id' ||
      Object.keys(params || {}).length) throw Error('Expected only parcel_id')
  const response = await tools.http.request({
    url, method: 'GET', multiValueQueryString: {
      where: [where(pin)], outFields: ['*'], returnGeometry: ['false'], f: ['json']
    }
  })
  if (response.status !== 200) throw Error('GIS HTTP ' + response.status)
  record(response.json(), pin)
  await tools.capture.save('source', response)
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
