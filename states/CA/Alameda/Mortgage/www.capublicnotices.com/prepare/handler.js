const root = 'https://services5.arcgis.com/ROBnTHSNjoZ2Wm1P/arcgis/rest/services/'
const parcels = root + 'Parcels/FeatureServer/0/query'
const notices = 'https://www.capublicnotices.com/getitems.cfm'
// The publisher indexes the book letter separately from the three book digits.
// Some notices omit a zero subparcel. Require the entire APN in the notice itself.
function keyword(id) {
  const [, book, letter, page, lot, sub] = /^(\d+)([A-Z]?)-(\d+)-(\d+)(?:-(\d+))?$/.exec(id)
  return (
    book.padStart(3, '0') +
    letter +
    '-' +
    page.padStart(4, '0') +
    '-' +
    lot.padStart(3, '0') +
    (sub ? '-' + sub.padStart(2, '0') : '')
  )
}
function rows(data) {
  if (data.ERROR || !Array.isArray(data.DATA?.DATA) || !data.DATA.DATA.length)
    throw Error('Missing trustee notices')
  const fields = data.DATA.COLUMNS.split(',')
  return data.DATA.DATA.map((values) =>
    Object.fromEntries(fields.map((key, i) => [key, values[i]])),
  )
}

export async function fetch({ input, tools }) {
  const id =
    input.parcel_id ??
    input.parcel?.parcel_identifier ??
    input.source_identifier ??
    input.request_identifier
  if (
    typeof id !== 'string' ||
    !/^\d{1,3}[A-Z]?-\d{1,4}-\d{1,3}(?:-\d{1,2})?$/.test(id) ||
    (input.parcel && input.parcel.parcel_identifier !== id)
  )
    throw Error('Expected one Alameda print APN as text')
  async function query(name, url, key, extra = {}, fields = '*') {
    const response = await tools.http.request({
      url,
      method: 'GET',
      multiValueQueryString: {
        where: [key + "='" + id + "'"],
        outFields: [fields],
        returnGeometry: ['false'],
        f: ['json'],
        ...extra,
      },
    })
    if (response.status !== 200) throw Error(name + ' HTTP ' + response.status)
    const data = response.json()
    if (
      data.error ||
      data.exceededTransferLimit ||
      !Array.isArray(data.features) ||
      data.features.some((f) => f.attributes[key]?.trim() !== id)
    )
      throw Error('Incomplete or mismatched ' + name)
    if (name === 'parcel' && data.features.length !== 1) throw Error('Expected one county parcel')
    await tools.capture.save(name, response)
    return data.features[0]?.attributes
  }
  const row = await query('parcel', parcels, 'APN', {})

  let count = 0
  for (let page = 1; page <= 20; page++) {
    const reply = await tools.http.request({
      method: 'GET',
      url: notices,
      multiValueQueryString: {
        keyword: [keyword(row.APN)],
        stype: ['ads'],
        page: [String(page)],
        minDate: [''],
      },
    })
    if (reply.status !== 200) throw Error('Public notices HTTP ' + reply.status)
    const batch = rows(reply.json())
    count += batch.length
    await tools.capture.save('notices' + page, reply)
    if (count === batch[0].TOTALRECORDS) return
  }
  throw Error('Too many notices for one parcel')
}
