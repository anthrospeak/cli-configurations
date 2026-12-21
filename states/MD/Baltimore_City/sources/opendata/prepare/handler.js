const url = 'https://opendata.maryland.gov/resource/3x3p-xk2v.json'
const key = 'account_id_mdp_field_acctid'
// County, ward, section, five-character block (including its suffix space), lot.
function checkReference(link, id) {
  if (!link) return
  const parts = ['County', 'Ward', 'Section', 'Block', 'Lot'].map((key, i) => {
    const fields = link.split(/[?&]/).filter((v) => v.startsWith(key + '='))
    if (fields.length !== 1) throw Error('Missing or duplicate SDAT reference component')
    const value = decodeURIComponent(fields[0].slice(key.length + 1).replaceAll('+', ' '))
    if (value.length !== [2, 2, 2, 5, 3][i]) throw Error('Invalid SDAT reference width')
    return value
  })
  if (parts.join('') !== id) throw Error('Conflicting SDAT reference')
}
function checkBlock(id, section, block, lot) {
  const norm = (v) =>
    String(v ?? '')
      .trim()
      .replace(/^0+(?=.)/, '')
  if (
    norm(section) !== norm(id.slice(4, 6)) ||
    norm(block) !== norm(id.slice(6, 11)) ||
    norm(lot) !== norm(id.slice(11))
  )
    throw Error('Section, block or lot conflicts with account')
}
const valid = (id) => typeof id === 'string' && /^03\d{8}[ A-Z0-9][A-Z0-9]{3}$/.test(id)

function account(rows, id) {
  if (!valid(id) || !Array.isArray(rows) || rows.length !== 1)
    throw Error('Expected one Baltimore City SDAT account')
  const row = rows[0]
  if (!row || typeof row !== 'object') throw Error('Invalid account record')
  if (
    row[key] !== id ||
    row.jurisdiction_code_mdp_field_jurscode !== 'BACI' ||
    row.county_name_mdp_field_cntyname !== 'Baltimore City' ||
    row.record_key_county_code_sdat_field_1 !== '03' ||
    row.record_key_district_ward_sdat_field_2 !== id.slice(2, 4) ||
    row.record_key_account_number_sdat_field_3 !== id.slice(4) ||
    row.record_deletion_date_yyyy_mm_dd_sdat_field_398 !== '0000.00.00'
  )
    throw Error('Conflicting or deleted SDAT account')
  checkBlock(
    id,
    row.section_mdp_field_section_sdat_field_39,
    row.block_mdp_field_block_sdat_field_40,
    row.lot_mdp_field_lot_sdat_field_41,
  )
  checkReference(row.real_property_search_link?.url, id)
  const finder = row.finder_online_link?.url
  if (finder && !finder.includes('ACCTID%3D%27' + encodeURIComponent(id) + '%27'))
    throw Error('Conflicting mapping account')
  return row
}

async function acquireParcel({ input, params, tools }) {
  if (
    !input ||
    Array.isArray(input) ||
    Object.keys(input).join() !== 'parcel_id' ||
    !valid(input.parcel_id) ||
    Object.keys(params ?? {}).length
  )
    throw Error('Only a Baltimore City parcel_id string is accepted')
  const reply = await tools.http.request({
    url,
    method: 'GET',
    multiValueQueryString: { [key]: [input.parcel_id] },
  })
  if (reply.status !== 200) throw Error('SDAT HTTP ' + reply.status)
  account(reply.json(), input.parcel_id)
  await tools.capture.save('assessment', reply)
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
