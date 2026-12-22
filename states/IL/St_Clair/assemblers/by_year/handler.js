const layers = {
  roll2022: 'Historical_parcels_222324/MapServer/2',
  roll2023: 'Historical_parcels_222324/MapServer/1',
  roll2024: 'Historical_parcels_222324/MapServer/0',
};
const fields =
  'parcel_number,parcelid,sitenum,sitepref,sitename,sitetype,sitesuff,siteunit,sitecity,sitest,sitezip,siteadr1,siteadr2,legal1,legal2,legal3,legal4,subdiv,paryear,landval,bldgval,farmhome,farmland,farmdwel,farmbldg,totamt';

const valid = (id) => typeof id === 'string' && /^(?!0{11}$)\d{11}$/.test(id);
function request(name, id) {
  return {
    method: 'GET',
    url:
      'https://arcgispublicmap.co.st-clair.il.us/server/rest/services/' + layers[name] + '/query',
    multiValueQueryString: {
      where: ["parcel_number='" + id + "'"],
      outFields: [fields],
      returnGeometry: ['true'],
      outSR: ['4326'],
      resultRecordCount: ['2'],
      f: ['json'],
    },
  };
}
function exact(name, data, id) {
  if (
    !valid(id) ||
    data?.error ||
    data?.exceededTransferLimit ||
    !Array.isArray(data?.features) ||
    data.features.length > 1
  )
    return false;
  return data.features.every((f) => {
    const a = f?.attributes;
    return (
      a?.parcel_number === id &&
      Object.keys(a).sort().join() === fields.split(',').sort().join() &&
      a.parcelid === id.replace(/^(..)(..)(.)(...)(...)$/, '$1-$2.$3-$4-$5') &&
      name === 'roll' + a.paryear
    );
  });
}
function sameRequest(actual, expected) {
  if (!expected?.multiValueQueryString) return false;
  const q = actual?.multiValueQueryString,
    fields = expected.multiValueQueryString;
  return (
    actual?.method === 'GET' &&
    actual.url === expected.url &&
    actual.body == null &&
    actual.json == null &&
    actual.headers == null &&
    q &&
    Object.keys(q).length === Object.keys(fields).length &&
    Object.keys(fields).every(
      (k) => Array.isArray(q[k]) && q[k].length === 1 && q[k][0] === fields[k][0],
    )
  );
}

function pin(c) {
  return /^parcel_number='(\d{11})'$/.exec(c?.request?.multiValueQueryString?.where?.[0])?.[1];
}

// Keep the original capture and request unchanged for each record.
export async function assemble({ sources, tools, emit }) {
  const seen = new Set();
  for (const input of sources.rolls) {
    const id = input.request_identifier ?? pin(input.captures[0]);
    if (
      !valid(id) ||
      seen.has(id) ||
      (input.parcel != null && input.parcel.parcel_identifier !== id) ||
      input.captures.length !== Object.keys(layers).length
    )
      throw Error('INVALID_PIN');
    seen.add(id);
    const records = [];
    for (const name of Object.keys(layers)) {
      const c = input.captures.find((x) => x.name === name);
      if (!c || !sameRequest(c.request, request(name, id))) throw Error('INVALID_REQUEST');
      const data = JSON.parse(tools.readText(c));
      if (!exact(name, data, id)) throw Error('INVALID_LAYER');
      records.push([id + '_' + name.slice(4), c]);
    }
    for (const [key, c] of records)
      await emit({
        record_key: key,
        parcel: { parcel_identifier: id },
        captures: [{ from: c, name: c.name }],
      });
  }
}
