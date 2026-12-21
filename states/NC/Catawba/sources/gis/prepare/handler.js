const tables = ["parcel_report_view", "cama_rc", "sales_history", "deed_history", "cama_res", "cama_com"]
const endpoint = 'https://gis.catawbacountync.gov/_ws/v2/ws_ims_attribute_query.php'
const valid = id => typeof id === 'string' && /^(?!0+$)\d{12}(?:\d{4})?$/.test(id)
const clean = s => String(s ?? '').trim().replace(/\s+/g, ' ').toUpperCase()
const placeholder = /\b(?:UNK|UNKNOWN|NONE|NULL|VACANT|UNASSIGNED|TBD|UNNAMED|UNDEFINED|MULTIPLE|NO ADDRESS|NOT ASSIGNED|NOT AVAILABLE|NO SITUS|TEST|NA|AND|OR|PO BOX|P O BOX)\b/
function site(p, a) {
  const street = clean(p.bldg_no) + ' ' + clean(p.street_name)
  const address = clean(a.prop_address)
  if (!address.startsWith(street + ' ') || placeholder.test(address)) throw Error('Conflicting situs')
  const parts = /^([1-9]\d*[A-Z]?) (?:(N|S|E|W|NE|NW|SE|SW) )?([A-Z0-9 '-]+) (ST|AVE|RD|DR|BLVD|CT|CIR|PKWY|TER|WAY|LN|PL|TRL|LOOP|PATH|XING|CV|PT|SQ|RUN|WALK|EXT|TRCE|HWY)(?: (N|S|E|W|NE|NW|SE|SW))?(?: (?:UNIT |APT |STE |SUITE |#) *([A-Z0-9-]+))?$/.exec(street)
  const place = /^(?:(?:UNIT |APT |STE |SUITE |#) *([A-Z0-9-]+) )?([A-Z][A-Z '-]*) NC (\d{5})(?:-(\d{4}))?$/.exec(address.slice(street.length + 1))
  if (!parts || !place || !/[A-Z]/.test(parts[3]) || /\b(?:UNIT|APT|STE|SUITE)\b/.test(parts[3] + ' ' + place[2]) ||
      /^(?:00000|99999)$/.test(place[3]) || (clean(p.pinc_zip) && clean(p.pinc_zip) !== place[3]))
    throw Error('Ambiguous property address or ZIP')
  const units = new Set([parts[6], place[1], clean(p.unit_no).replace(/^(?:UNIT |APT |STE |SUITE |#) */, '')].filter(Boolean))
  const unit = [...units][0] || null
  if (units.size > 1 || (unit && (placeholder.test(unit) || !/^(?!0+$)[A-Z0-9]+(?:-[A-Z0-9]+)*$/.test(unit))))
    throw Error('Conflicting unit')
  return {street_number:parts[1], street_name:parts[3], street_pre_directional_text:parts[2] || null,
    street_suffix_type:parts[4][0] + parts[4].slice(1).toLowerCase(), street_post_directional_text:parts[5] || null,
    city_name:place[2], state_code:'NC', county_name:'Catawba', country_code:'US', route_number:null,
    postal_code:place[3], plus_four_postal_code:place[4] || null, unit_identifier:unit}
}
function query(table,id) {
  return {table:['bitek_' + table], fields:['*'], where:["where pinc = '" + id + "'"]}
}
function verify(rows, id) {
  if (!valid(id) || rows.parcel_report_view.length !== 1 || rows.cama_rc.length !== 1)
    throw Error('Expected one Catawba parcel and assessment')
  const p = rows.parcel_report_view[0], a = rows.cama_rc[0]
  if (!/^[1-9]\d*$/.test(p.account) || p.account !== a.lrk || !/^20\d{2}$/.test(a.tax_year))
    throw Error('Missing or conflicting appraisal identity')
  for (const table of tables) {
    const records = rows[table]
    if (!Array.isArray(records) || records.some(r => r.pinc !== id || ('lrk' in r && r.lrk !== a.lrk) ||
        ('tax_year' in r && r.tax_year !== a.tax_year))) throw Error('Unexpected ' + table + ' record')
  }
  for (const field of ['bldg_value','land_value','total_value']) {
    if (!/^\d+$/.test(a[field]) || p[field] !== a[field]) throw Error('Conflicting assessment')
  }
  if (clean(p.zoning) !== clean(a.zoning)) throw Error('Conflicting zoning')
  return {p, a, address:site(p,a)}
}

async function acquireParcel({input, params, tools}) {
  if (Object.keys(params ?? {}).length || Object.keys(input ?? {}).join() !== 'parcel_id' || !valid(input.parcel_id))
    throw Error('Only parcel_id as a string is supported')
  const id = input.parcel_id
  const rows = {}
  for (const table of tables) {
    const response = await tools.http.request({url:endpoint, method:'GET', multiValueQueryString:query(table,id)})
    if (response.status !== 200) throw Error('Catawba GIS HTTP ' + response.status)
    rows[table] = response.json()
    if (!Array.isArray(rows[table]) || rows[table].some(r => r.pinc !== id) ||
        (table === 'parcel_report_view' && rows[table].length !== 1)) throw Error('Missing or mismatched parcel')
    await tools.capture.save(table.replaceAll('_',''), response)
  }
  verify(rows,id)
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
