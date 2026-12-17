// This layer is keyed by the assessor parcel, with no transaction-date index.
function parcelId(row) {
  const value = row.parcel_id ?? row.request_identifier
  if (
    Object.keys(row).length !== 1 ||
    typeof value !== 'string' ||
    !/^\d{3}-?\d{2}-?\d{3}[A-Z0-9]$/i.test(value)
  )
    throw Error('Expected one direct Pima parcel identifier')
  return value.replace(/-/g, '').toUpperCase()
}

const service = 'https://gisdata.pima.gov/arcgis1/rest/services/GISOpenData/LandRecords/MapServer'

async function query(tools, layer, where, fields, spatial = {}) {
  const response = await tools.http.request({
    method: 'GET',
    url: service + '/' + layer + '/query',
    multiValueQueryString: {
      where: [where],
      outFields: [fields],
      returnGeometry: ['false'],
      f: ['json'],
      ...spatial,
    },
  })
  if (response.status !== 200) throw Error('Pima GIS HTTP ' + response.status)
  const data = response.json()
  if (data.error || data.exceededTransferLimit || !data.features?.length) {
    throw Error('No complete matching records in Pima GIS layer ' + layer)
  }
  return { response, rows: data.features.map((feature) => feature.attributes) }
}

async function captureAddress(id, tools) {
  const response = await tools.http.request({
    method: 'GET',
    url: 'https://gisdata.pima.gov/arcgis1/rest/services/GISOpenData/Addresses/MapServer/3/query',
    multiValueQueryString: {
      where: [`PARCEL='${id}'`],
      outFields: [
        'PARCEL,ADR_PRIM,ADDRESS,STREET_NO,STREET_DIR,AD_STREET,AD_SUFFIX,SUFFIX_DIR,ZIPCODE,ZIPCITY,LAT,LON',
      ],
      returnGeometry: ['false'],
      f: ['json'],
    },
  })
  if (response.status !== 200) throw Error('Pima addresses HTTP ' + response.status)
  const data = response.json()
  if (
    data.error ||
    data.exceededTransferLimit ||
    !data.features?.length ||
    data.features.some((f) => f.attributes.PARCEL !== id)
  )
    throw Error('No matching parcel address')
  await tools.capture.save('addresses', response)
}

// The Assessor's ownership record contains a deed sequence or legacy docket/page.
// RECORDDATE is the recording date, not the date the parcel geometry changed.
function transfer(row) {
  const raw = row.RECORDDATE?.trim()
  if (!/^\d{8}$/.test(raw)) throw Error('Missing deed date')
  const day = raw.slice(0, 4) + '-' + raw.slice(4, 6) + '-' + raw.slice(6)
  const date = new Date(day)
  if (!Number.isFinite(date.getTime()) || date.toISOString().slice(0, 10) !== day)
    throw Error('Invalid deed date')
  const docket = row.DOCKET?.trim()
  if (/^\d{11}$/.test(String(row.SEQ_NUM_D))) {
    // Legacy sequences do not consistently encode a calendar day of year.
    if (!String(row.SEQ_NUM_D).startsWith(raw.slice(0, 4)))
      throw Error('Deed sequence and recording year disagree')
    return { day, reference: 'sequence ' + row.SEQ_NUM_D }
  }
  if (/^[1-9]\d*$/.test(docket) && Number.isInteger(row.PAGE) && row.PAGE > 0)
    return { day, reference: 'docket ' + docket + ', page ' + row.PAGE }
  throw Error('Missing Pima deed reference')
}

export async function fetch({ input, tools }) {
  const id = parcelId(input)
  const deed = await query(
    tools,
    12,
    `PARCEL='${id}'`,
    'PARCEL,ADDRESS_OL,SEQ_NUM_D,RECORDDATE,DOCKET,PAGE',
  )
  if (deed.rows.length !== 1 || deed.rows[0].PARCEL !== id) throw Error('Parcel mismatch')
  transfer(deed.rows[0])
  await captureAddress(id, tools)
  await tools.capture.save('ownership', deed.response)
}
