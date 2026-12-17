// Search only within one trustee notice. Require the same APN in the
// heading and collateral clause, not the location of the auction.
function deeds(post, cheerio) {
  if (!/^https:\/\/sbcsentinel\.com\/20\d\d\/\d\d\/[a-z0-9-]*legal[a-z0-9-]*\/$/.test(post.link))
    return []
  const $ = cheerio.load(post.content.rendered.replace(/<br\b[^>]*>/gi, ' '))
  const text = $('body').text().replace(/\s+/g, ' ')
  const records = []
  const sections = text.split(/NOTICE OF TRUSTEE['’]S SALE/i)
  for (let i = 1; i < sections.length; i++) {
    const section = sections[i].split(/The undersigned Trustee disclaims/i)
    if (section.length < 2) continue
    const entry = section[0]
    const head =
      /^.{0,140}?A\.P\.N\. (\d{4}-\d{3}-\d{2}-0-000) YOU ARE IN DEFAULT UNDER A DEED OF TRUST DATED /i.exec(
        entry,
      )
    const apn =
      head?.[1] ??
      (/^\. YOU ARE IN DEFAULT UNDER A DEED OF TRUST DATED /i.test(entry)
        ? /A\.P\.N\. (\d{4}-\d{3}-\d{2}-0-000) $/i.exec(sections[i - 1])?.[1]
        : null)
    if (!apn || (entry.match(/Duly Appointed Trustee:/gi) ?? []).length !== 1) continue
    const stamp =
      /Duly Appointed Trustee: National Default Servicing Corporation Recorded (\d{2})\/(\d{2})\/(\d{4}) as Instrument No\. (\d{4}-\d{7}) \(or Book, Page\) of the Official Records of San Bernardino County, (?:CA|California)\./i.exec(
        entry,
      )
    const tail =
      /Street Address or other common designation of real property: (.{1,130}?) A\.P\.N\.: (\d{4}-\d{3}-\d{2}-0-000)\s*$/i.exec(
        entry,
      )
    if (!stamp || tail?.[2] !== apn || !stamp[4].startsWith(stamp[3])) continue
    const signed = /DEED OF TRUST DATED (\d{1,2})\/(\d{1,2})\/(\d{4})\b/i.exec(entry)
    if (!signed) continue
    const deedDate = signed[3] + '-' + signed[1].padStart(2, '0') + '-' + signed[2].padStart(2, '0')
    const date = stamp[3] + '-' + stamp[1] + '-' + stamp[2]
    if (
      !Number.isFinite(Date.parse(deedDate)) ||
      !new Date(deedDate).toISOString().startsWith(deedDate) ||
      deedDate > date ||
      !Number.isFinite(Date.parse(date)) ||
      !new Date(date).toISOString().startsWith(date) ||
      !/^\d{4}-\d\d-\d\dT/.test(post.date) ||
      date > post.date.slice(0, 10)
    )
      continue
    records.push({
      instrument: stamp[4].replace('-', ''),
      apn: apn.replace(/-/g, '').slice(0, 9),
      date,
      address: tail[1],
    })
  }
  return records
}
const parcels =
  'https://services.arcgis.com/aA3snZwJfFkVyDuP/arcgis/rest/services/Internal_SB_County_Parcels_ForPublicView/FeatureServer/0/query'
const posts = 'https://sbcsentinel.com/wp-json/wp/v2/posts'
const fields = '_fields=id,date,link,content'

// Dates are Sentinel publication dates. Keep the newest appearance of
// each recording. Fetch reopens the post and discovers the APN itself.
export async function list({ from, to, params, tools }) {
  if (Object.keys(params ?? {}).length) throw Error('Use publication dates only')
  const day = 86400000
  const previous = new Date(Date.parse(from) - day).toISOString().slice(0, 10)
  const next = new Date(Date.parse(to) + day).toISOString().slice(0, 10)
  const rows = new Map()
  const gaps = []
  for (let page = 1; page <= 10; page++) {
    const response = await tools.http.get(
      posts +
        '?search=National%20Default%20Servicing&after=' +
        previous +
        'T23:59:59&before=' +
        next +
        'T00:00:00&per_page=10&page=' +
        page +
        '&' +
        fields,
    )
    if (response.status !== 200) throw Error('Sentinel index HTTP ' + response.status)
    const results = response.json()
    if (!Array.isArray(results)) throw Error('Missing Sentinel index')
    for (const post of results) {
      if (
        !Number.isSafeInteger(post.id) ||
        post.date.slice(0, 10) < from ||
        post.date.slice(0, 10) > to
      )
        throw Error('Invalid Sentinel publication')
      const found = deeds(post, tools.cheerio)
      if (!found.length) gaps.push('No supported notice in post ' + post.id)
      for (const { instrument } of found) {
        if (found.filter((d) => d.instrument === instrument).length !== 1) {
          gaps.push('Repeated instrument in post ' + post.id)
          continue
        }
        if (!rows.has(instrument))
          rows.set(instrument, { request_identifier: post.id + ':' + instrument })
      }
    }
    if (results.length < 10 || page >= Number(response.headers['x-wp-totalpages']))
      return { rows: [...rows.values()], gaps }
  }
  throw Error('Narrow publication date range')
}

export async function fetch({ input, params, tools }) {
  const id = /^([1-9]\d{0,9}):(\d{11})$/.exec(input.request_identifier)
  if (
    typeof input.request_identifier !== 'string' ||
    !id ||
    Object.keys(input).length !== 1 ||
    Object.keys(params ?? {}).length
  )
    throw Error('Expected a Sentinel list identifier only')
  const notice = await tools.http.get(posts + '/' + id[1] + '?' + fields)
  if (notice.status !== 200) throw Error('Sentinel HTTP ' + notice.status)
  const post = notice.json()
  const found = deeds(post, tools.cheerio).filter((d) => d.instrument === id[2])
  if (post.id !== Number(id[1]) || found.length !== 1) throw Error('Missing or ambiguous deed')
  const { instrument, apn } = found[0]
  await tools.capture.save('deed-' + instrument, notice)
  const response = await tools.http.get(
    parcels +
      '?where=' +
      encodeURIComponent("APN='" + apn + "'") +
      '&outFields=*&returnGeometry=false&returnCentroid=true&outSR=4326&f=json',
  )
  if (response.status !== 200) throw Error('Parcel lookup HTTP ' + response.status)
  const { features, exceededTransferLimit } = response.json()
  if (exceededTransferLimit || features?.length !== 1 || features[0].attributes.APN !== apn) {
    throw Error('Expected one matching county parcel')
  }
  await tools.capture.save('parcel', response)
}
