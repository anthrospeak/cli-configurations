const layer =
  'https://services2.arcgis.com/x5zvhhxfUuRDntRe/arcgis/rest/services/Parcels/FeatureServer/0/query'
const clean = (value) =>
  String(value ?? '')
    .trim()
    .replace(/\s+/g, ' ')
function where(id) {
  if (
    typeof id !== 'string' ||
    !/^[A-Z0-9]{3} [A-Z0-9]{3} [A-Z0-9]{2} [A-Z0-9]{4} [A-Z0-9]{4} [A-Z0-9]{4}$/.test(id)
  )
    throw Error('Expected formatted Hernando parcel number as text')
  return "PARCEL_NUMBER='" + id + "' AND CONFIDENTIAL='N'"
}
function parcel(data, id) {
  if (data.error || data.exceededTransferLimit || data.features?.length !== 1)
    throw Error('Expected one public parcel')
  const a = data.features[0].attributes
  if (a.PARCEL_NUMBER !== id || a.STCOFIPS !== '12053' || a.CONFIDENTIAL !== 'N')
    throw Error('Parcel or county mismatch')
  const line = ['HOUSENO', 'PREDIR', 'STREET', 'STRTYPE', 'SUFFDIR']
    .map((k) => clean(a['SITUS_' + k]))
    .filter(Boolean)
    .join(' ')
  if (
    !(a.SITUS_HOUSENO > 0) ||
    !clean(a.SITUS_STREET) ||
    !clean(a.SITUS_CITY) ||
    !/^\d{5}$/.test(clean(a.SITUS_ZIP5)) ||
    clean(a.SITUS_SECTYPE) ||
    clean(a.SITUS_SECLOC) ||
    clean(a.SITUS_ADDRESS) !== line
  )
    throw Error('Incomplete, conflicting or multi-unit situs')
  return a
}
const fields =
  'PARCEL_NUMBER,STCOFIPS,CONFIDENTIAL,SITUS_ADDRESS,SITUS_HOUSENO,SITUS_PREDIR,SITUS_STREET,SITUS_STRTYPE,SITUS_SUFFDIR,SITUS_SECTYPE,SITUS_SECLOC,SITUS_CITY,SITUS_ZIP5,SITUS_ZIP4,LEGAL1,LEGAL2,LEGAL3,LEGAL4,BLOCK,LOT,SECTION,TOWNSHIP,RANGE,CER_DOR_CODE,CER_RESID_UNITS,STRUCT1_ACT_YEAR,CER_ROLL_YEAR,CER_AD_VAL_TAXES,CER_ASSESSED_CNTY,CER_ASSESSED_MUNI,CER_ASSESSED_SCHL,CER_ASSESSED_SWFW,CER_BLDG_VALUE,CER_EXEM_CODES,CER_EXEMPT_CNTY,CER_EXEMPT_MUNI,CER_EXEMPT_SWFW,CER_EXEMPT_SCHL,CER_FEAT_VALUE,CER_JUST_VALUE,CER_LAND_VALUE,CER_NAD_TAX1_AMT,CER_NAD_TAX1_DSC,CER_NAD_TAX2_AMT,CER_NAD_TAX2_DSC,CER_NAD_TAX3_AMT,CER_NAD_TAX3_DSC,CER_NAD_TAX4_AMT,CER_NAD_TAX4_DSC,CER_NAD_TAX5_AMT,CER_NAD_TAX5_DSC,CER_NAD_TAX6_AMT,CER_NAD_TAX6_DSC,CER_TAXABLE_MUNI,CER_TAXABLE_CNTY,CER_TAXABLE_SWFW,CER_TAXABLE_SCHL,TAX_YEAR1,TAXES_YEAR1,TAX_YEAR2,TAXES_YEAR2,TAX_YEAR3,TAXES_YEAR3,TAX_YEAR4,TAXES_YEAR4'
export async function fetch({ input, tools }) {
  const id =
    input.parcel_id ?? input.parcel?.parcel_identifier ?? input.source_identifier ?? input.request_identifier
  const condition = where(id)
  for (const key of [input.parcel_id, input.parcel?.parcel_identifier, input.source_identifier])
    if (key != null && key !== id) throw Error('Conflicting parcel identifiers')
  const reply = await tools.http.request({
    method: 'GET',
    url: layer,
    multiValueQueryString: {
      where: [condition],
      outFields: [fields],
      returnGeometry: ['false'],
      f: ['json'],
    },
  })
  if (reply.status !== 200) throw Error('Public parcel HTTP ' + reply.status)
  const row = parcel(reply.json(), id)
  const expected = input.address ?? input.normalized_address
  if (expected) {
    for (const [key, column] of Object.entries({
      street_number: 'HOUSENO',
      street_name: 'STREET',
      street_suffix_type: 'STRTYPE',
      street_pre_directional_text: 'PREDIR',
      street_post_directional_text: 'SUFFDIR',
      city_name: 'CITY',
      postal_code: 'ZIP5',
      unit_identifier: 'SECLOC',
    })) {
      if (clean(expected[key]) && clean(expected[key]).toUpperCase() !== clean(row['SITUS_' + column]))
        throw Error('Seed address mismatch')
    }
    if (
      (expected.state_code && expected.state_code !== 'FL') ||
      (expected.county_name && !/^Hernando(?: County)?$/i.test(expected.county_name))
    )
      throw Error('Seed jurisdiction mismatch')
  }
  await tools.capture.save('source', reply)
}
