const layers = { sales: 'Parcel_sales/MapServer/1' };
const fields =
  'parcel_number,document_number,date_of_sale,sale_type,house_number,house_number_suffix,prefix_directional,street_name,street_suffix,post_directional,address_city,state,zip_code,zip_plus_four,legal,subdivision,year_built';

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
      orderByFields: ['date_of_sale ASC,document_number ASC'],
      f: ['json'],
    },
  };
}
function exact(name, data, id) {
  if (!valid(id) || data?.error || data?.exceededTransferLimit || !Array.isArray(data?.features))
    return false;
  return data.features.every((f) => {
    const a = f?.attributes;
    return (
      a?.parcel_number === id && Object.keys(a).sort().join() === fields.split(',').sort().join()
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
function documents(data) {
  const docs = new Set();
  for (const { attributes: a } of data.features) {
    const doc = a.document_number;
    if (typeof doc !== 'string' || !/^[A-Za-z0-9-]+$/.test(doc) || docs.has(doc)) return null;
    docs.add(doc);
  }
  return docs;
}

// Keep the original capture and request unchanged for each record.
export async function assemble({ sources, tools, emit }) {
  const seen = new Set();
  for (const input of sources.transfers) {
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
      const docs = documents(data);
      if (!docs) throw Error('INVALID_DOCUMENT');
      if (!docs.size) records.push([id, c]);
      for (const doc of docs) records.push([id + '_' + doc, c]);
    }
    for (const [key, c] of records)
      await emit({
        record_key: key,
        parcel: { parcel_identifier: id },
        captures: [{ from: c, name: c.name }],
      });
  }
}
