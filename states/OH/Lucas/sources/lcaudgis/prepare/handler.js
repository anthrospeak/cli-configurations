const clean = s => String(s ?? '').trim().replace(/\s+/g, ' ')
function address(street, locality) {
  const line = clean(street).toUpperCase()
  const city = /^([A-Z][A-Z .'-]*) OH (\d{5})(?:[- ](\d{4}))?$/.exec(clean(locality).toUpperCase())
  const match = /^([1-9]\d*[A-Z]?) ([A-Z0-9 .'-]+?)(?: (?:APT |UNIT |SUITE |STE |# ?)([A-Z0-9-]+))?$/.exec(line)
  if (!city || !/^4[3-5]\d{3}$/.test(city[2]) || !match ||
      /\b(?:NO ADDRESS|NO NAME|NO SITUS|UNASSIGNED|UNAVAILABLE|NOT ASSIGNED|NOT AVAILABLE|TBD|UNKNOWN|UNK|NONE|UNNAMED|UNDETERMINED|PENDING|NULL|NA|VACANT|MULTIPLE|VARIOUS|TEST|ADDRESS|PO BOX|SITUS)\b/.test(line + ' ' + city[1]) ||
      (match[3] && (!/^[A-Z0-9]+(?:-[A-Z0-9]+)*$/.test(match[3]) || /^0+$/.test(match[3]))))
    throw Error('Missing or invalid Lucas property address')
  const words = match[2].split(' ')
  const dir = /^(N|E|S|W|NE|NW|SE|SW)$/
  const post = dir.test(words.at(-1)) ? words.pop() : null
  const suffixes = 'Ave Blvd Cir Ct Dr Hwy Ln Pkwy Pl Rd Sq St Ter Trl Way Aly Loop Cv Pt Plz Row Walk Park Pass Run Path Bnd Ext Mews Hts Pike Ctr'.split(' ')
  const suffix = words.at(-1) === 'CENTER' ? 'Ctr' : suffixes.find(s => s.toUpperCase() === words.at(-1))
  if (!suffix) throw Error('Unrecognized street suffix or unit')
  words.pop()
  const pre = dir.test(words[0]) ? words.shift() : null
  if (!words.length || words.some(w => !/[A-Z]/.test(w) || dir.test(w) ||
      /^(AND|OR|APT|UNIT|SUITE|STE|BLDG|LOT|RM|FLOOR)$/.test(w)))
    throw Error('Ambiguous street or unit')
  return {
    street_number: match[1], street_name: words.join(' '), street_suffix_type: suffix,
    street_pre_directional_text: pre, street_post_directional_text: post,
    unit_identifier: match[3] || null, route_number: null, city_name: city[1],
    state_code: 'OH', county_name: 'Lucas', country_code: 'US',
    postal_code: city[2], plus_four_postal_code: city[3] || null
  }
}
const url = 'https://lcaudgis.co.lucas.oh.us/gisaudserver/rest/services/TylerProduction/Auditor_GIS_Layers/MapServer/5/query'
function query(pin) {
  return {where: ["PARID='" + pin + "'"], outFields: ['*'], returnGeometry: ['false'], f: ['json']}
}
function parcel(data, pin) {
  const row = data.features?.[0]?.attributes
  if (data.error || data.exceededTransferLimit || data.features?.length !== 1 ||
      typeof pin !== 'string' || !/^\d{7}$/.test(pin) || row?.PARID !== pin ||
      row.JUR !== '048' || row.ROLLTYPE !== 'RP_OH' || row.ALT_ID !== row.ASSESSOR_NUM)
    throw Error('Incomplete or conflicting Lucas parcel')
  const parts = clean(row.PROPERTY_ADDRESS).split(',')
  if (parts.length !== 2) throw Error('Ambiguous parcel address')
  return {row, site: address(...parts)}
}
async function acquireParcel({input, params, tools}) {
  const pin = input?.parcel_id
  if (Object.keys(params || {}).length || Object.keys(input || {}).join() !== 'parcel_id' ||
      typeof pin !== 'string' || !/^\d{7}$/.test(pin)) throw Error('Expected only parcel_id')
  const response = await tools.http.request({url, method: 'GET', multiValueQueryString: query(pin)})
  if (response.status !== 200) throw Error('Lucas GIS HTTP ' + response.status)
  parcel(response.json(), pin)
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
