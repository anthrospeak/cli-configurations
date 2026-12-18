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
    returnGeometry: ['false'],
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
export async function fetch({ input, params, tools }) {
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
}
