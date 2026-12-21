const service =
  'https://services5.arcgis.com/v2WhhBBaFU3T6oWm/arcgis/rest/services/';
const pinOK = (s) =>
  typeof s === 'string' && /^11-\d{2}-\d{4}-\d{4}-\d{2}-\d$/.test(s);
function query(path, where, fields, options = {}) {
  return {
    url: service + path + '/query',
    method: 'GET',
    multiValueQueryString: {
      where: [where],
      outFields: [fields],
      returnGeometry: ['false'],
      resultRecordCount: ['2'],
      f: ['json'],
      ...options,
    },
  };
}
function one(data, fields) {
  if (
    data?.error ||
    data?.exceededTransferLimit ||
    !Array.isArray(data?.features) ||
    data.features.length !== 1
  )
    return null;
  const a = data.features[0]?.attributes;
  return a && Object.keys(a).sort().join() === fields.split(',').sort().join()
    ? a
    : null;
}
const parcelFields =
  'PIN,Propaddrnu,propaddrdi,propstre_1,propStre_2,Full_Address,propcity,propstate,propzip,propclass,Acres';
function parcelRequest(pin) {
  return query(
    'Berrien_County_Parcels_2024/FeatureServer/1',
    "PIN='" + pin + "'",
    parcelFields,
    { returnGeometry: ['true'], returnCentroid: ['true'], outSR: ['4326'] },
  );
}
// Two township layers of the BCBIT fiber map. The countywide copy overlaps
// Watervliet. A route permit can be associated with more than one PIN.
const townships = ['hagar', 'watervliet'];
const fiberFields = 'PIN,PermitNumber,DatePermitIssued';
const layer = (town) => town + '_twp_permits_20230419/FeatureServer/0';
function validDay(s) {
  return (
    typeof s === 'string' &&
    /^\d{4}-\d\d-\d\d$/.test(s) &&
    Number.isFinite(Date.parse(s)) &&
    new Date(s).toISOString().slice(0, 10) === s
  );
}
function fiberKey(town, a) {
  if (
    !townships.includes(town) ||
    !pinOK(a?.PIN) ||
    typeof a.PermitNumber !== 'string' ||
    !/^U-\d{4}-\d+$/.test(a.PermitNumber) ||
    !Number.isSafeInteger(a.DatePermitIssued) ||
    a.DatePermitIssued % 86400000 !== 0 ||
    a.DatePermitIssued <= 0 ||
    a.DatePermitIssued > Date.now()
  )
    return null;
  return [
    town,
    a.PIN,
    a.PermitNumber,
    new Date(a.DatePermitIssued).toISOString().slice(0, 10),
  ].join('_');
}
function fiberRequest(key) {
  if (typeof key !== 'string') return null;
  const [town, pin, num, day] = key.split('_');
  if (
    !validDay(day) ||
    fiberKey(town, {
      PIN: pin,
      PermitNumber: num,
      DatePermitIssued: Date.parse(day),
    }) !== key
  )
    return null;
  return query(
    layer(town),
    "PIN='" +
      pin +
      "' AND PermitNumber='" +
      num +
      "' AND DatePermitIssued = DATE '" +
      day +
      "'",
    fiberFields,
  );
}
function same(actual, expected) {
  const q = actual?.multiValueQueryString,
    fields = expected?.multiValueQueryString;
  return (
    !!fields &&
    actual?.method === 'GET' &&
    actual.url === expected.url &&
    Object.keys(actual).length === 3 &&
    !!q &&
    Object.keys(q).length === Object.keys(fields).length &&
    Object.keys(fields).every(
      (k) =>
        Array.isArray(q[k]) && q[k].length === 1 && q[k][0] === fields[k][0],
    )
  );
}
// Join only supplied captures. Reject duplicate or unmatched keys. One
// association per archive keeps the permit's address edge unambiguous.
export async function assemble({ sources, tools, emit }) {
  const parcels = new Map(),
    jobs = new Map();
  for (const input of sources.parcels) {
    const [c] = input.captures;
    const pin = one(JSON.parse(tools.readText(c)), parcelFields)?.PIN;
    if (
      input.captures.length !== 1 ||
      c.name !== 'parcels' ||
      input.key !== pin ||
      !pinOK(pin) ||
      !same(c.request, parcelRequest(pin)) ||
      (input.request_identifier != null && input.request_identifier !== pin) ||
      (input.parcel != null && input.parcel.parcel_identifier !== pin) ||
      parcels.has(pin)
    )
      throw Error('INVALID_PARCEL');
    parcels.set(pin, c);
  }
  for (const input of sources.fiber) {
    const [c] = input.captures,
      key = input.request_identifier;
    const a = one(JSON.parse(tools.readText(c)), fiberFields);
    if (
      input.captures.length !== 1 ||
      c.name !== 'fiber' ||
      input.key !== key ||
      !same(c.request, fiberRequest(key)) ||
      fiberKey(key.split('_')[0], a) !== key ||
      !parcels.has(a.PIN) ||
      jobs.has(key) ||
      (input.parcel != null && input.parcel.parcel_identifier !== a.PIN)
    )
      throw Error('INVALID_OR_UNMATCHED_PERMIT');
    jobs.set(key, { pin: a.PIN, c });
  }
  for (const [key, { pin, c }] of jobs) {
    await emit({
      record_key: key,
      parcel: { parcel_identifier: pin },
      captures: [
        { from: parcels.get(pin), name: 'parcels' },
        { from: c, name: 'fiber' },
      ],
    });
  }
}
