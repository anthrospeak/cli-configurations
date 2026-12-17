function parcelId(row) {
  const id = String(
    row.parcel_id ?? row.request_identifier ?? row.parcel?.parcel_identifier ?? '',
  ).trim()
  if (!/^\d{3}-?\d{3}-?\d{3}$/.test(id)) throw Error('Expected a nine-digit Riverside APN')
  return id.replace(/-/g, '')
}

const endpoint = 'https://corstat.coronaca.gov/resource/2agx-camz.json'

// A seed batch selects parcels. Without a batch, enumerate all linkable
// permits issued during the inclusive calendar range.
export async function list({ from, to, params, tools }) {
  const seeds = params?.rows ?? params?.parcel_ids?.map((parcel_id) => ({ parcel_id }))
  if (seeds) return seeds.map((row) => ({ parcel_id: parcelId(row), permit_no: row.permit_no }))
  const end = new Date(to + 'T00:00:00Z')
  end.setUTCDate(end.getUTCDate() + 1)
  const where = "issued >= '" + from + "T00:00:00' AND issued < '" + end.toISOString().slice(0, 19) + "'"
  const rows = []
  let offset = 0
  for (;;) {
    const url =
      endpoint +
      '?$select=site_apn,permit_no&$where=' +
      encodeURIComponent(where) +
      '&$order=issued,permit_no,:id&$limit=1000&$offset=' +
      offset
    const response = await tools.http.get(url)
    if (response.status !== 200) throw Error('Corona list HTTP ' + response.status)
    const page = response.json()
    for (const row of page) {
      if (/^\d{9}$/.test(row.site_apn) && /^[A-Za-z0-9-]+$/.test(row.permit_no ?? ''))
        rows.push({ parcel_id: row.site_apn, permit_no: row.permit_no })
    }
    offset += page.length
    if (page.length < 1000) break
  }
  const gaps =
    offset === rows.length ? [] : [offset - rows.length + ' permits lacking a usable APN or number']
  return { rows, listed_count: rows.length, portal_total: offset, gaps }
}

// Match the permit parcel to the RCA's
// structured situs fields by exact APN, without requesting mailing information.
async function siteAddress(id, tools) {
  const url =
    'https://gis.conserveriverside.com/arcgis/rest/services/PublicServices/Parcel_Info_Public/FeatureServer/0/query' +
    '?f=json&where=apn%3D%27' +
    id +
    '%27&returnGeometry=false' +
    '&outFields=apn,street_number,street_predirection,street_name,street_type,street_suffix,unit_number,zip_code,city'
  const response = await tools.http.get(url)
  if (response.status !== 200) throw Error('Parcel service HTTP ' + response.status)
  const { features, exceededTransferLimit } = response.json()
  if (exceededTransferLimit || features?.length !== 1 || features[0].attributes.apn !== id)
    throw Error('Expected one matching parcel situs')
  await tools.capture.save('situs', response)
}

// Each group represents one issued City of Corona permit. Optionally select a
// specific permit for the APN, otherwise use the latest issue date and number.
export async function fetch({ input, tools }) {
  const id = parcelId(input)
  const permit = input.permit_no
  if (permit != null && !/^[A-Za-z0-9-]+$/.test(permit)) throw Error('Invalid Corona permit number')
  const where =
    "site_apn='" + id + "' AND issued IS NOT NULL" + (permit ? " AND permit_no='" + permit + "'" : '')
  const url =
    endpoint +
    '?$where=' +
    encodeURIComponent(where) +
    '&$select=permit_no,applied,issued,permittype,permitsubtype,status,site_apn' +
    '&$order=issued%20DESC,permit_no%20DESC&$limit=1'
  const response = await tools.http.get(url)
  if (response.status !== 200) throw Error('Corona CorStat HTTP ' + response.status)
  const rows = response.json()
  if (
    rows.length !== 1 ||
    rows[0].site_apn !== id ||
    !rows[0].permit_no ||
    (permit && rows[0].permit_no !== permit)
  )
    throw Error('No matching issued Corona permit')
  await tools.capture.save('permit', response)
  await siteAddress(id, tools)
}
