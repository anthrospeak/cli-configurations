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
  const line = ['HOUSENO', 'PREDIR', 'STREET', 'STRTYPE', 'SUFFDIR', 'SECTYPE', 'SECLOC']
    .map((k) => clean(a['SITUS_' + k]))
    .filter(Boolean)
    .join(' ')
  const placeholder =
    /^(?:N\/?A|UNK(?:NOWN)?|UNAVAILABLE|UNNAMED|NONE|NULL|TBD|NOT (?:AVAILABLE|ASSIGNED)|NO (?:ADDRESS|SITUS|NAME|STREET)(?: ASSIGNED)?|UNASSIGNED|VACANT|PRIVATE|REDACTED|CONFIDENTIAL|EXEMPT|WITHHELD|X+|0+)$/i
  const unit = clean(a.SITUS_SECLOC)
  const unitType = clean(a.SITUS_SECTYPE)
  if (
    !Number.isSafeInteger(a.SITUS_HOUSENO) ||
    a.SITUS_HOUSENO <= 0 ||
    [a.SITUS_STREET, a.SITUS_CITY].some(
      (v) => typeof v !== 'string' || !/[A-Z]/i.test(v) || placeholder.test(clean(v)),
    ) ||
    /\b(?:APT|UNIT|STE|SUITE)\b|#/.test(a.SITUS_STREET) ||
    !/^[A-Z .'-]+$/i.test(clean(a.SITUS_CITY)) ||
    !/^3[2-4]\d{3}$/.test(clean(a.SITUS_ZIP5)) ||
    (clean(a.SITUS_ZIP4) && !/^\d{4}$/.test(clean(a.SITUS_ZIP4))) ||
    ((unit || unitType) &&
      (!/^(APT|UNIT|STE|#)$/.test(unitType) || !/^[A-Z0-9-]+$/.test(unit) || placeholder.test(unit))) ||
    clean(a.SITUS_ADDRESS) !== line
  )
    throw Error('Incomplete, conflicting or placeholder situs')
  return a
}
const fields =
  'PARCEL_NUMBER,STCOFIPS,CONFIDENTIAL,SITUS_ADDRESS,SITUS_HOUSENO,SITUS_PREDIR,SITUS_STREET,SITUS_STRTYPE,SITUS_SUFFDIR,SITUS_SECTYPE,SITUS_SECLOC,SITUS_CITY,SITUS_ZIP5,SITUS_ZIP4,LEGAL1,LEGAL2,LEGAL3,LEGAL4,BLOCK,LOT,SECTION,TOWNSHIP,RANGE,CER_DOR_CODE,CER_RESID_UNITS,STRUCT1_ACT_YEAR,CER_ROLL_YEAR,OWNER_NAME,OWNER_NAME2,LAND_ACRES,LAND_SQFT,MAIL_ADDR1,MAIL_ADDR2,MAIL_ADDR3,MAIL_ADDR4,MAIL_CNTRY_CODE,MAIL_CITY,MAIL_POSTALCODE,MAIL_STATE,MAIL_VALID_FLAG,STRUCTURE_COUNT,STRUCT1_BASE_SQFT,STRUCT1_AUX_SQFT,CER_STRU_SQFT,LSALE_DATE,LSALE_ORBOOK,LSALE_ORPAGE,LSALE_PRICE,LSALE_QUALCD,LSALE_VORICD,CER_AD_VAL_TAXES,CER_ASSESSED_CNTY,CER_ASSESSED_MUNI,CER_ASSESSED_SCHL,CER_ASSESSED_SWFW,CER_BLDG_VALUE,CER_EXEM_CODES,CER_EXEMPT_CNTY,CER_EXEMPT_MUNI,CER_EXEMPT_SWFW,CER_EXEMPT_SCHL,CER_FEAT_VALUE,CER_JUST_VALUE,CER_LAND_VALUE,CER_NAD_TAX1_AMT,CER_NAD_TAX1_DSC,CER_NAD_TAX2_AMT,CER_NAD_TAX2_DSC,CER_NAD_TAX3_AMT,CER_NAD_TAX3_DSC,CER_NAD_TAX4_AMT,CER_NAD_TAX4_DSC,CER_NAD_TAX5_AMT,CER_NAD_TAX5_DSC,CER_NAD_TAX6_AMT,CER_NAD_TAX6_DSC,CER_TAXABLE_MUNI,CER_TAXABLE_CNTY,CER_TAXABLE_SWFW,CER_TAXABLE_SCHL,TAX_YEAR1,TAXES_YEAR1,TAX_YEAR2,TAXES_YEAR2,TAX_YEAR3,TAXES_YEAR3,TAX_YEAR4,TAXES_YEAR4'
async function acquireParcel({ input, params, tools }) {
  if (
    !input ||
    Object.keys(input).length !== 1 ||
    !Object.hasOwn(input, 'parcel_id') ||
    Object.keys(params ?? {}).length
  )
    throw Error('Expected only parcel_id')
  const id = input.parcel_id
  const condition = where(id)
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
  parcel(reply.json(), id)
  await tools.capture.save('source', reply)
}

// Direct CSV selectors remain strings, including padding and leading zeroes.
export async function fetch(context) {
  const row = context.input
  const keys = row && typeof row === 'object' && !Array.isArray(row) ? Object.keys(row) : []
  if (keys.length !== 1 || !['request_identifier', 'parcel_id'].includes(keys[0]) ||
      typeof row[keys[0]] !== 'string' || !row[keys[0]].trim()) {
    throw Error('INVALID_PARCEL_SELECTOR')
  }
  return acquireParcel({ ...context, input: { parcel_id: row[keys[0]] } })
}
