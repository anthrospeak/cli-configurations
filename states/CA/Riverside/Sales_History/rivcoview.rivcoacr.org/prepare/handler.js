function parcelId(row) {
  const id = String(
    row.parcel_id ?? row.request_identifier ?? row.parcel?.parcel_identifier ?? '',
  ).trim()
  if (!/^\d{3}-?\d{3}-?\d{3}$/.test(id)) throw Error('Expected a nine-digit Riverside APN')
  return id.replace(/-/g, '')
}

// These are parcel lookups. Supply a seed batch, independent of the date range.
export function list({ params }) {
  const rows = params?.rows ?? params?.parcel_ids?.map((parcel_id) => ({ parcel_id }))
  if (!Array.isArray(rows)) throw Error('Supply params.rows or params.parcel_ids')
  return rows.map((row) => ({ parcel_id: parcelId(row), sale_document: row.sale_document }))
}

// The assessor's single street line omits city and postal code. Join the RCA's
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

export async function fetch({ input, tools }) {
  const id = parcelId(input)
  const response = await tools.http.request({
    method: 'POST',
    url: 'https://rivcoview.rivcoacr.org/data/ajaxcalls/db/getData.php',
    headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body: 'qtype=assessment_info&field=mv_Location%3APIN&value=' + id,
  })
  if (response.status !== 200) throw Error('RivCoView HTTP ' + response.status)
  const rows = response.json()
  if (!Array.isArray(rows) || rows.length !== 1 || rows[0].Account !== id)
    throw Error('Expected a single RivCoView assessment matching the requested APN')
  // An optional DocNumber selects one historical transfer in the response.
  const doc = input.sale_document
  if (
    doc != null &&
    (!/^\d{4}-\d+$/.test(doc) || rows[0].sales?.filter((s) => s.DocNumber === doc).length !== 1)
  )
    throw Error('No unique sale matching the requested document')
  // The public JSON includes a Maps key and a Street View URL containing it.
  // Omit those two presentation fields before embedding the assessment.
  delete rows[0].key
  delete rows[0].strview
  const encoded = encodeCapture(JSON.stringify(rows))
  await tools.capture.save(doc ? 'assessment-' + doc : 'assessment', { ...response, encoded })
  await siteAddress(id, tools)
}

// CLI 2.7 accepts base64 capture bytes but only decodes base64 in Buffer.
function encodeCapture(text) {
  const bytes = Buffer.from(text)
  const alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/'
  let encoded = ''
  for (let i = 0; i < bytes.length; i += 3) {
    const block = (bytes[i] << 16) | (bytes[i + 1] << 8) | (bytes[i + 2] | 0)
    encoded += alphabet[block >>> 18] + alphabet[(block >>> 12) & 63]
    encoded += i + 1 < bytes.length ? alphabet[(block >>> 6) & 63] : '='
    encoded += i + 2 < bytes.length ? alphabet[block & 63] : '='
  }
  return encoded
}
