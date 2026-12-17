// The seed is WCAD PropertyID. The public card and tax collector use a
// separate quick reference number, never the numeric ID prefixed with R.
export async function fetch({ input, params, tools }) {
  const ids = [input.parcel_id, input.parcel?.parcel_identifier, input.property_seed?.parcel_id,
    input.source_identifier, input.request_identifier].filter(x => x != null).map(x => String(x).trim())
  const id = ids[0]
  if (!/^\d+$/.test(id) || ids.some(candidate => candidate !== id)) throw Error('Expected one WCAD PropertyID')
  const url = 'https://services1.arcgis.com/Xff0bbfp6vwIWmlU/arcgis/rest/services/WCAD_Tax_Parcels/FeatureServer/0/query' +
    '?where=PropertyID%3D%27' + id + '%27&outFields=PropertyID,PARCELID,SITEADDRESS,UNIT,USEDSCRP,CNVYNAME,InstrumentNumber&returnGeometry=false&returnCentroid=true&outSR=4326&f=json'
  const gis = await tools.http.get(url)
  if (gis.status !== 200) throw Error('WCAD GIS HTTP ' + gis.status)
  const data = gis.json()
  const a = data.features?.[0]?.attributes
  if (data.exceededTransferLimit || data.features?.length !== 1 || a.PropertyID !== id ||
      !/^R\d+$/.test(a.PARCELID) || !a.SITEADDRESS || a.UNIT) throw Error('Missing or ambiguous WCAD parcel')
  await tools.capture.save('gis', gis)
  const card = await tools.http.get('https://search.wcad.org/Property-Detail/PropertyQuickRefID/' + a.PARCELID)
  await saveCard('card', card, a.PARCELID, tools)
  // The clerk indexes by month and file, not parcel. Require explicit public
  // notices and confirm each expected instrument and its collateral during OCR.
  const notices = input.notices ?? params?.notices
  if (!Array.isArray(notices) || !notices.length) throw Error('Supply notices with URL and expected instrument')
  const seen = new Set()
  for (const { url, instrument } of notices) {
    if (!/^https:\/\/apps\.wilco\.org\/countyclerk\/trustee_sales\/[A-Za-z]+\/\d{2}-\d{2}-\d{4}_File_\d+\.pdf$/i.test(url) ||
        !/^\d{10}$/.test(instrument) || seen.has(instrument)) throw Error('Invalid or duplicate trustee notice')
    seen.add(instrument)
    const pdf = await tools.http.get(url)
    if (pdf.status !== 200 || !pdf.encoded.startsWith('JVBER')) throw Error('Expected clerk PDF, HTTP ' + pdf.status)
    await tools.capture.save('notice-' + instrument, pdf)
  }
}

// Preserve static public tables, excluding form state, payment controls and scripts.
async function saveCard(name, response, quickRef, tools) {
  if (response.status !== 200) throw Error(name + ' HTTP ' + response.status)
  const html = response.text()
  if (!html.includes('_View_tdPropertyID"') || !html.includes('>' + quickRef + '</td>')) throw Error('Missing property card')
  const publicHtml = html.replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi, '')
    .replace(/<input\b[^>]*>/gi, '').replace(/\son\w+="[^"]*"/gi, '')
  await tools.capture.save(name, { ...response, encoded: encodeCapture(publicHtml) })
}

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
