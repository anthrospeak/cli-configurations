async function parcel(input, tools) {
  const ids = [input.parcel_id, input.source_identifier, input.parcel?.parcel_identifier].filter(
    (x) => x != null,
  )
  const query =
    typeof input.multiValueQueryString === 'string'
      ? JSON.parse(input.multiValueQueryString)
      : input.multiValueQueryString
  if (query?.where) {
    const match =
      Array.isArray(query.where) &&
      query.where.length === 1 &&
      /^PARCELID\s*=\s*'(\d{16})'$/i.exec(query.where[0])
    if (!match) throw Error('Invalid BOE seed')
    ids.push(match[1])
  }
  if (!ids.length || /^\d{16}$/.test(input.request_identifier)) ids.push(input.request_identifier)
  if (ids.some((id) => typeof id !== 'string' || !/^\d{16}$/.test(id) || id !== ids[0]))
    throw Error('Expected one 16-digit Jefferson parcel ID as text')
  const id = ids[0]
  const reply = await tools.http.request({
    method: 'GET',
    url: 'https://jccgis.jccal.org/server/rest/services/BOE/JCParcelsWMS/MapServer/0/query',
    multiValueQueryString: {
      where: ["PARCELID='" + id + "'"],
      outFields: [
        'PARCELID,ParcelNo,ADDRAPT_PS,ADDR_APR,APARTMENT,Property_City,Property_State,ZIP,Legal_Desc,LegalRemarks,SUBDIV_NAME,OWNERNAME,Name2,PROP_MAIL,CITYMAIL,STATE_Mail,ZIP_MAIL,ACRES_APR,GIS_ACRES,RecordYear,AssdValue,BLDG_IND',
      ],
      returnGeometry: ['false'],
      f: ['json'],
    },
  })
  if (reply.status !== 200) throw Error('BOE HTTP ' + reply.status)
  const data = reply.json(),
    row = data.features?.[0]?.attributes
  if (
    data.exceededTransferLimit ||
    data.features?.length !== 1 ||
    row.PARCELID !== id ||
    row.ParcelNo.replace(/[ .]/g, '') !== id
  )
    throw Error('Missing or ambiguous Jefferson parcel')
  await tools.capture.save('gis', reply)
  return row.ParcelNo.trim()
}

async function assess(input, tools) {
  const parcelno = await parcel(input, tools)
  const expressUrl = 'https://jeffersonexpress.capturecama.com'
  async function get(method, name, params = {}) {
    const response = await tools.http.request({
      url: expressUrl + '/Get' + method,
      method: 'POST',
      json: {
        tenantUrl: 'https://eringcapture.jccal.org',
        expressUrl,
        reserved: '',
        parcelno,
        ...params,
      },
    })
    if (response.status !== 200) throw Error(method + ' HTTP ' + response.status)
    const rows = response.json()
    if (
      !Array.isArray(rows) ||
      rows.some((r) => (r.ParcelNo || r.ParcelNum || parcelno).trim() !== parcelno)
    )
      throw Error('Invalid ' + method + ' response')
    await tools.capture.save(name, response)
    return rows
  }
  const years = await get('ParcelSpecificSearchYears', 'years', { proptype: 'RP' })
  const recordyear = Math.max(...years.map((r) => r.RecordYear))
  if (!Number.isInteger(recordyear) || recordyear < 1900)
    throw Error('Missing parcel assessment year')
  const card = await get('ParcelDetail', 'current', { recordyear })
  if (card.length !== 1 || card[0].RecordYear !== recordyear)
    throw Error('Missing current assessment')
  return { get, recordyear, years, current: card[0] }
}

async function buildings(get, recordyear) {
  const rows = await get('BldgDetail', 'buildings', { recordyear })
  await get('MiscImpDetail', 'misc', { recordyear })
  for (const b of rows) {
    for (const method of ['Appendage', 'ConstUnits', 'ExtFeature']) {
      await get(method + 'Detail', method.toLowerCase() + '-' + b.BldgNo, {
        recordyear,
        bldgid: b.Id,
      })
    }
  }
}

export async function fetch({ input, tools }) {
  const { get, recordyear, current } = await assess(input, tools)
  if (current.ReceiptNo)
    await get('TaxDetail', 'charges-' + recordyear, { recordyear, receiptnum: current.ReceiptNo })
  await get('LandDetail', 'land', { recordyear })
  await get('DeedDetail', 'deeds')
  await buildings(get, recordyear)
}
