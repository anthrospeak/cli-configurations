const clean = s => String(s ?? '').trim().replace(/\s+/g, ' ')
function address(street, locality) {
  const line = clean(street).toUpperCase()
  const city = /^([A-Z][A-Z .'-]*) OH (\d{5})(?:[- ](\d{4}))?$/.exec(clean(locality).toUpperCase())
  const match = /^([1-9]\d*[A-Z]?) ([A-Z0-9 .'-]+?)(?: (?:APT |UNIT |SUITE |STE |# ?)([A-Z0-9-]+))?$/.exec(line)
  if (!city || !/^4[3-5]\d{3}$/.test(city[2]) || !match ||
      /\b(?:NO ADDRESS|NO NAME|NO SITUS|UNASSIGNED|UNAVAILABLE|NOT ASSIGNED|NOT AVAILABLE|TBD|UNKNOWN|UNK|NONE|UNNAMED|UNDETERMINED|PENDING|NULL|NA|VACANT|MULTIPLE|VARIOUS|TEST|ADDRESS|PO BOX|SITUS)\b/.test(line + ' ' + city[1]) ||
      (match[3] && (!/^[A-Z0-9]+(?:-[A-Z0-9]+)*$/.test(match[3]) || /^0+$/.test(match[3]))))
    throw invalidSourceRecord;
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
    throw invalidSourceRecord;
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
    throw invalidSourceRecord;
  const parts = clean(row.PROPERTY_ADDRESS).split(',')
  if (parts.length !== 2) throw Error('Ambiguous parcel address')
  return {row, site: address(...parts)}
}
async function mapPreparedRecord({input, readCapture, writeJson, writeRelationship}) {
  const [capture] = input.captures.captures
  const request = capture?.request
  const data = JSON.parse(await readCapture('source'))
  const pin = data.features?.[0]?.attributes?.PARID
  const {row, site} = parcel(data, pin)
  const q = request?.multiValueQueryString
  if (input.captures.captures.length !== 1 || capture.name !== 'source' || request.url !== url ||
      request.method !== 'GET' || Object.keys(q).length !== 4 ||
      Object.entries(query(pin)).some(([k,v]) => q[k]?.length !== 1 || q[k][0] !== v[0]))
    throw invalidSourceRecord;
  const link = (type, from, to) => writeRelationship({type, from, to, name: 'rel_' + from + '_' + to})
  async function emit(type, facts, relation = type) {
    await writeJson(type, facts)
    await link(type + '_has_source_http_request', type, 'source_http_request')
    if (type !== 'property') await link('property_has_' + relation, 'property', type)
  }
  await writeJson('source_http_request', request)
  await link('source_http_request_has_source_document', 'source_http_request', input.capture_documents.source)
  await emit('property', {
    parcel_identifier: pin, property_type: 'LandParcel',
    property_usage_type: {C:'Commercial', I:'Industrial', R:'Residential', A:'Agricultural'}[row.CLASS],
    property_legal_description_text: clean(row.LEGAL_DESCRIPTION) || null,
    zoning: clean(row.ZONING) || undefined
  })
  const owner = clean(row.OWNER)
  if (/\b(?:LLC|LTD|INC|CORP|CORPORATION|COMPANY|ASSOCIATION)\.?$/.test(owner) &&
      !/\b(?:ET AL|TRUSTEE|AND OTHERS|C\/O)\b/.test(owner)) {
    await writeJson('company', {name:owner, sunbiz_document_number:null})
    await link('company_has_source_http_request', 'company', 'source_http_request')
    await link('company_has_property', 'company', 'property')
  }
  await emit('parcel', {parcel_identifier: pin})
  await emit('normalized_address', site, 'address')
  // Assessor block/lot components describe the index, not the recorded plat.
  const legal = clean(row.LEGAL_DESCRIPTION)
  const lot = /\bLOT (\d+[A-Z]?(?: \d+\/\d+)?)\b/.exec(legal)?.[1]
  await emit('location', {township:null, range:null, section:null, block:null,
    lot: lot && !/\bLOTS\b|\bLOT .*\bLOT |\bLOT \d+ (?:TO|AND|&)/.test(legal) ? lot : null})
  const area = row['Shape.STArea()']
  const acres = row.ACREAGE > 0 ? row.ACREAGE : row.ACREAGE_CALC
  if (acres > 0 && Number.isFinite(acres)) {
    // The Auditor layer is in feet. Use GIS area only with GIS acreage.
    const sqft = row.ACREAGE === 0 && area >= 1 && Math.abs(area / 43560 - acres) < 0.00051 ? Math.round(area) : null
    await emit('lot', {
      lot_type: (sqft ? sqft > 10890 : acres > 0.25) ? 'GreaterThanOneQuarterAcre' : 'LessThanOrEqualToOneQuarterAcre',
      lot_size_acre: acres, lot_area_sqft: sqft, lot_length_feet:null, lot_width_feet:null,
      landscaping_features:null, view:null, fencing_type:null, fence_height:null, fence_length:null,
      driveway_material:null, driveway_condition:null, lot_condition_issues:null
    })
  }
  await emit('file', {name:'Lucas County Auditor GIS parcel ' + pin,
    original_url:input.captures.sourceUrl.replaceAll('*','%2A')})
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
