// Scott County GIS parcels. Field definitions: gis.co.scott.mn.us/common/files/OpenDataParcelFields.pdf
const url =
  'https://services.arcgis.com/DqIh9WAsIZcPlBEF/arcgis/rest/services/Parcels/FeatureServer/0/query';
const clean = (v) =>
  String(v ?? '')
    .replace(/\s+/g, ' ')
    .trim();
const upper = (v) => clean(v).toUpperCase();
const placeholder =
  /\b(?:UNKNOWN|NONE|NULL|UNASSIGNED|TBD|UNNAMED|UNAVAILABLE|VARIOUS|MULTIPLE|UNADDRESSED|VACANT|NOT ASSIGNED|NO ADDRESS|NO SITUS|NO VALUE|N A|NA|UNK|PENDING|TBA|BOX|LOT|TRACT)\b/;
function query(id) {
  if (typeof id !== 'string' || !/^(?!0{9})\d{9}$/.test(id))
    throw Error('Expected a 9-digit Scott PIN');
  return {
    where: [`PID='${id}'`],
    outFields: ['*'],
    returnGeometry: ['true'],
    outSR: ['4326'],
    f: ['json'],
  };
}
function parcel(data) {
  if (data.error || data.exceededTransferLimit || data.features?.length !== 1)
    throw Error('Expected one complete parcel');
  const feature = data.features[0],
    r = feature.attributes;

  if (
    r.RollType !== 'Real' ||
    typeof r.PID !== 'string' ||
    !r.PID.startsWith(String(r.TCV).padStart(2, '0'))
  )
    throw Error('Conflicting parcel or roll');
  if (
    !Number.isSafeInteger(r.PropertyHouseNo) ||
    r.PropertyHouseNo < 1 ||
    !upper(r.PropertyAddress1).startsWith(r.PropertyHouseNo + ' ') ||
    placeholder.test(upper(r.PropertyAddress1))
  )
    throw Error('Missing property address');
  if (upper(r.PropertyAddress) !== upper([r.PropertyAddress1, r.PropertyAddress2].join(' ')))
    throw Error('Conflicting address lines');
  if (
    /\b(?:UNT|UNIT|CONDO|CONDOMINIUM|CIC)\b/.test(
      upper([r.Legal1, r.Legal2, r.Lot, r.PlatName].join(' ')),
    ) &&
    !/\s(?:APT|UNIT|STE|SUITE|#)\s*[A-Z0-9-]+$/.test(upper(r.PropertyAddress1))
  )
    throw Error('Unit parcel without a situs unit');
  return feature;
}

function saleDate(r) {
  const value = clean(r.LastSaleDate);
  if (!value || ['01/01/1900', '12/30/1899', '01/01/0001'].includes(value)) return null;
  const m = /^(\d{2})\/(\d{2})\/(\d{4})$/.exec(value);
  if (!m || Number(m[3]) < 1901 || Number(m[3]) > r.TaxYear + 1) throw Error('Invalid sale date');
  const iso = m[3] + '-' + m[1] + '-' + m[2];
  if (new Date(iso).toISOString().slice(0, 10) !== iso) throw Error('Invalid sale date');
  return iso;
}
function checkPrice(r) {
  if (!saleDate(r) || r.LastSalePrice == null || r.LastSalePrice === 0) return null;
  if (!Number.isSafeInteger(r.LastSalePrice) || r.LastSalePrice < 0)
    throw Error('Invalid sale amount');
  // The same consideration can be recorded against multiple parcels.
  return {
    where: [`LastSaleDate='${r.LastSaleDate}' AND LastSalePrice=${r.LastSalePrice}`],
    returnCountOnly: ['true'],
    f: ['json'],
  };
}
function unique(data) {
  if (
    data.error ||
    data.exceededTransferLimit ||
    !Number.isSafeInteger(data.count) ||
    data.count < 1
  )
    throw Error('Invalid sale count');
  return data.count === 1;
}
async function acquireParcel({ input, params, tools }) {
  if (
    !input ||
    Array.isArray(input) ||
    Object.keys(input).length !== 1 ||
    !Object.hasOwn(input, 'parcel_id') ||
    Object.keys(params || {}).length
  )
    throw Error('Expected parcel_id alone');
  async function get(multiValueQueryString) {
    const response = await tools.http.request({ url, method: 'GET', multiValueQueryString });
    if (response.status !== 200) throw Error('Scott GIS HTTP ' + response.status);
    return response;
  }
  const result = await get(query(input.parcel_id));
  const { attributes: r } = parcel(result.json());
  if (r.PID !== input.parcel_id) throw Error('Unexpected PIN');

  await tools.capture.save('parcel', result);
  const priceQuery = checkPrice(r);
  if (priceQuery) {
    const count = await get(priceQuery);
    unique(count.json());
    await tools.capture.save('consideration', count);
  }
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
