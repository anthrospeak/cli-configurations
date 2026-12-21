const base = 'https://www.manateepao.gov/wp-content/themes/frontier-child/models/pao-model-'

export async function fetch({ input, params, tools }) {
  if (
    Object.keys(params ?? {}).length ||
    !input ||
    Object.keys(input).join() !== 'parcel_id' ||
    typeof input.parcel_id !== 'string' ||
    !/^\d{5,12}$/.test(input.parcel_id) ||
    /^0+$/.test(input.parcel_id)
  ) {
    throw Error('Expected only a Manatee parcel_id as text')
  }
  const parid = input.parcel_id
  const owner = await tools.http.request({
    method: 'POST',
    url: base + 'owner.php',
    headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body:
      'data=' +
      encodeURIComponent(JSON.stringify({ parid, ownerType: '', parcel_type: 'real_property' })),
  })
  if (owner.status !== 200) throw Error('Appraiser HTTP ' + owner.status)
  const $ = tools.cheerio.load(owner.text())
  const id = $('.row.no-gutters').first().children().eq(1).children('b').text().trim()
  if (id !== parid) throw Error('Appraiser parcel mismatch')
  await tools.capture.save('owner', owner)
  for (const name of ['sales', 'land', 'buildings', 'features']) {
    const response = await tools.http.request({
      method: 'GET',
      url: base + name + '.php',
      multiValueQueryString: { parid: [parid] },
    })
    if (response.status !== 200) throw Error(name + ' HTTP ' + response.status)
    const data = response.json()
    if (!Array.isArray(data.rows) || !Array.isArray(data.cols))
      throw Error('Missing appraiser table ' + name)
    await tools.capture.save(name, response)
  }
}
