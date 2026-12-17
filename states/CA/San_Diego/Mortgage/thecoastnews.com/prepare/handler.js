// One paragraph must identify one deed, one parcel and one collateral site.
// A repeated auction venue or an assignment elsewhere in the issue is insufficient.
function notices(html) {
  const rows = []
  for (const section of html.matchAll(/<p\b[^>]*>([\s\S]*?)<\/p>/gi)) {
    const text = section[1]
      .replace(/<[^>]+>/g, '')
      .replace(/&nbsp;/gi, ' ')
      .replace(/&#8217;/g, "'")
      .replace(/\s+/g, ' ')
      .trim()
    if (
      text.match(/NOTICE OF TRUSTEE['’]S SALE/gi)?.length !== 1 ||
      /loan modification|assignment of deed of trust/i.test(text)
    )
      continue
    const trust =
      /YOU ARE IN DEFAULT UNDER A DEED OF TRUST,? DATED (\d{1,2}\/\d{1,2}\/\d{4})/i.exec(text)
    const parcels = new Set(text.match(/\b\d{3}-\d{3}-\d{2}-\d{2}\b/g) || [])
    const apn =
      /(?:A\.?P\.?N\.?|Assessor['’]s Parcel No\.?)\s*#?\s*:?\s*(\d{3}-\d{3}-\d{2}-\d{2})\b/i.exec(
        text,
      )?.[1]
    if (
      !trust ||
      parcels.size !== 1 ||
      !parcels.has(apn) ||
      text.match(/\b\d{4}-\d{7}\b/g)?.length !== 1
    )
      continue
    const record =
      /\bRecorded:?(?: on)? (\d{1,2}\/\d{1,2}\/\d{4}),? as Instrument No\.? (\d{4}-\d{7})(?: in book , page| \(or Book, Page\))? of (?:the )?Official Records (?:in the office of the (?:County )?Recorder )?of San Diego County\b/i.exec(
        text,
      )
    if (
      !record ||
      !/(?:Deed of Trust|Trustor(?:\(s\))?\s*:[^;]{1,260}) $/i.test(text.slice(0, record.index))
    )
      continue
    const sites = Array.from(
      text.matchAll(
        /(?:purported to be|purported property address is|other common designation of real property): (\d+ [A-Z0-9 #.,'-]{3,110}?, (?:CA|CALIFORNIA) \d{5})\b/gi,
      ),
    )
    if (sites.length !== 1) continue
    const iso = (value) => {
      const [m, d, y] = value.split('/')
      const s = y + '-' + m.padStart(2, '0') + '-' + d.padStart(2, '0')
      return Number.isFinite(Date.parse(s)) && new Date(s).toISOString().slice(0, 10) === s
        ? s
        : null
    }
    const date = iso(record[1]),
      signed = iso(trust[1]),
      id = record[2]
    if (
      !date ||
      !signed ||
      signed > date ||
      date.slice(0, 4) !== id.slice(0, 4) ||
      Date.parse(date) > Date.now()
    )
      continue
    rows.push({ id, apn: apn.replace(/-/g, ''), date, site: sites[0][1], text })
  }
  return rows
}

const endpoint = 'https://thecoastnews.com/wp-json/wp/v2/posts'
const issuePattern = /^legal-notices-[a-z]+-\d{1,2}-\d{4}$/
export async function list({ from, to, tools }) {
  // Filter on the publisher's local WordPress publication date.
  if (Date.parse(to) - Date.parse(from) > 31 * 86400000)
    throw Error('List at most 32 days at a time')
  const response = await tools.http.request({
    method: 'GET',
    url: endpoint,
    multiValueQueryString: {
      search: ['legal notices'],
      after: [new Date(Date.parse(from) - 1000).toISOString().slice(0, 19)],
      before: [new Date(Date.parse(to) + 86400000).toISOString().slice(0, 19)],
      orderby: ['date'],
      order: ['asc'],
      per_page: ['100'],
      _fields: ['date,slug,content.rendered'],
    },
  })
  if (response.status !== 200) throw Error('Publisher HTTP ' + response.status)
  const posts = response.json()
  if (!Array.isArray(posts) || posts.length >= 100)
    throw Error('Incomplete publisher search, narrow range')
  const rows = [],
    seen = new Set()
  for (const post of posts) {
    if (
      !issuePattern.test(post.slug) ||
      post.date.slice(0, 10) < from ||
      post.date.slice(0, 10) > to
    )
      continue
    const candidates = notices(post.content.rendered)
    for (const item of candidates) {
      if (
        item.date > post.date.slice(0, 10) ||
        seen.has(item.id) ||
        candidates.filter((r) => r.id === item.id).length !== 1
      )
        continue
      rows.push({ request_identifier: item.id, issue: post.slug })
      seen.add(item.id)
    }
  }
  return rows
}
export async function fetch({ input, tools }) {
  const { issue, request_identifier: id } = input
  if (Object.keys(input).length !== 2 || !issuePattern.test(issue) || !/^\d{4}-\d{7}$/.test(id))
    throw Error('Expected issue and recording identifier only')
  const response = await tools.http.request({
    method: 'GET',
    url: endpoint,
    multiValueQueryString: { slug: [issue], _fields: ['id,link,date,content.rendered'] },
  })
  if (response.status !== 200) throw Error('Publisher HTTP ' + response.status)
  const posts = response.json()
  if (posts.length !== 1 || posts[0].link !== 'https://thecoastnews.com/' + issue + '/')
    throw Error('Publication mismatch')
  const found = notices(posts[0].content.rendered).filter((r) => r.id === id)
  if (found.length !== 1 || found[0].date > posts[0].date.slice(0, 10))
    throw Error('Expected a single recorded deed in this issue')
  await tools.capture.save('notice-' + id, response)
  await captureParcel(tools, found[0].apn)
}

async function captureParcel(tools, apn) {
  const reply = await tools.http.request({
    method: 'GET',
    url: 'https://geo.sandag.org/server/rest/services/Hosted/Parcels/FeatureServer/0/query',
    multiValueQueryString: {
      where: [`apn='${apn}'`],
      outFields: ['*'],
      returnGeometry: ['false'],
      returnCentroid: ['true'],
      outSR: ['4326'],
      f: ['json'],
    },
  })
  if (reply.status !== 200) throw Error('SANDAG HTTP ' + reply.status)
  const data = reply.json()
  if (
    data.exceededTransferLimit ||
    data.features?.length !== 1 ||
    data.features[0].attributes.apn !== apn
  ) {
    throw Error('Expected one matching SANDAG parcel')
  }
  await tools.capture.save('parcel', reply)
}
