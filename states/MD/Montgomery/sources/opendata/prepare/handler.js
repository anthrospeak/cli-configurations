const url = 'https://opendata.maryland.gov/resource/kb22-is2w.json'
const key = 'account_id_mdp_field_acctid'
const valid = (id) => typeof id === 'string' && /^16\d{10}$/.test(id)

function account(rows, id) {
  if (!valid(id) || !Array.isArray(rows) || rows.length !== 1)
    throw Error('Expected one Montgomery SDAT account')
  const row = rows[0]
  if (!row || typeof row !== 'object') throw Error('Invalid account record')
  if (
    row[key] !== id ||
    row.jurisdiction_code_mdp_field_jurscode !== 'MONT' ||
    row.county_name_mdp_field_cntyname !== 'Montgomery' ||
    row.record_key_county_code_sdat_field_1 !== '16' ||
    row.record_key_district_ward_sdat_field_2 !== id.slice(2, 4) ||
    row.record_key_account_number_sdat_field_3 !== id.slice(4) ||
    row.record_deletion_date_yyyy_mm_dd_sdat_field_398 !== '0000.00.00'
  )
    throw Error('Conflicting or deleted SDAT account')
  const details = row.real_property_search_link?.url
  if (details) {
    const codes = ['County', 'District', 'AccountNumber'].map(
      (name) => new RegExp('[?&]' + name + '=(\\d+)(?:&|$)').exec(details)?.[1],
    )
    if (
      /[?&]subDiv=/i.test(details) ||
      codes.some((v, i) => v?.length !== [2, 2, 8][i]) ||
      codes.join('') !== id
    )
      throw Error('Conflicting SDAT details identifier')
  }
  const finder = row.finder_online_link?.url
  if (finder && !finder.includes('ACCTID%3D%27' + id + '%27'))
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
    throw Error('Only a 12-digit Montgomery parcel_id string is accepted')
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
