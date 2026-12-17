// National Default Servicing's notices repeat the collateral APN in both
// the heading and property description. The issue includes unrelated notices.
function issue(url) {
  if (
    !/^https:\/\/sbcsentinel\.com\/20\d{2}\/(?:0[1-9]|1[012])\/[a-z0-9-]*legal[a-z0-9-]*\/$/.test(
      url,
    )
  )
    throw Error('Expected a Sentinel legal notices issue URL')
  return url
}
function record(row) {
  const instrument = String(row.instrument_number ?? row.request_identifier ?? '').replace(
    /^(\d{4})-(\d{7})$/,
    '$1$2',
  )
  const apn = row.parcel_id ?? row.parcel?.parcel_identifier
  if (!/^\d{11}$/.test(instrument) || typeof apn !== 'string' || !/^\d{9}(?:0000)?$/.test(apn))
    throw Error('Expected a recording number and a San Bernardino APN')
  return {
    notice_url: issue(row.notice_url),
    instrument_number: instrument,
    parcel_id: apn.slice(0, 9),
  }
}

async function readIssue(url, tools) {
  const response = await tools.http.get(issue(url))
  if (response.status !== 200) throw Error('Sentinel HTTP ' + response.status)
  const $ = tools.cheerio.load(response.text())
  const text = $('body').text().replace(/\s+/g, ' ')
  const rows = []
  for (const block of text.split(/(?=A\.P\.N\. \d{4}-\d{3}-\d{2}-0-000 NOTICE OF TRUSTEE)/i)) {
    const head =
      /^A\.P\.N\. (\d{4}-\d{3}-\d{2}-0-000) NOTICE OF TRUSTEE['’]S SALE\. YOU ARE IN DEFAULT UNDER A DEED OF TRUST DATED /i.exec(
        block,
      )
    if (!head) continue
    const entry = block.split(/The undersigned Trustee disclaims/i)[0]
    const stamp =
      /Duly Appointed Trustee: National Default Servicing Corporation Recorded \d{2}\/\d{2}\/\d{4} as Instrument No\. (\d{4}-\d{7}) \(or Book, Page\) of the Official Records of San Bernardino County, CA\./i.exec(
        entry,
      )
    const tail =
      /Street Address or other common designation of real property: .{1,130}? A\.P\.N\.: (\d{4}-\d{3}-\d{2}-0-000)\s*$/i.exec(
        entry,
      )
    if (!stamp || tail?.[1] !== head[1]) continue
    rows.push(
      record({
        notice_url: url,
        instrument_number: stamp[1],
        parcel_id: head[1].replace(/-/g, ''),
      }),
    )
  }
  return { response, rows }
}

export async function list({ params, tools }) {
  if (Array.isArray(params.rows)) return params.rows.map(record)
  return (await readIssue(params.notice_url, tools)).rows
}

const parcels =
  'https://services.arcgis.com/aA3snZwJfFkVyDuP/arcgis/rest/services/Internal_SB_County_Parcels_ForPublicView/FeatureServer/0/query'

export async function fetch({ input, tools }) {
  const { parcel_id: id, instrument_number, notice_url } = record(input)
  const notice = await readIssue(notice_url, tools)
  if (
    notice.rows.filter((row) => row.parcel_id === id && row.instrument_number === instrument_number)
      .length !== 1
  )
    throw Error('Expected a unique deed and APN in this issue')
  await tools.capture.save('deed-' + instrument_number + '-' + id, notice.response)
  const response = await tools.http.get(
    parcels +
      '?where=' +
      encodeURIComponent("APN='" + id + "'") +
      '&outFields=*&returnGeometry=false&returnCentroid=true&outSR=4326&f=json',
  )
  if (response.status !== 200) throw Error('Parcel lookup HTTP ' + response.status)
  const { features, exceededTransferLimit } = response.json()
  if (exceededTransferLimit || features?.length !== 1 || features[0].attributes.APN !== id) {
    throw Error('Expected one matching county parcel')
  }
  await tools.capture.save('parcel', response)
}
