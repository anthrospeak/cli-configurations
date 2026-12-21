// Bucks County GIS. Noncommercial use only. No resale.
// https://dataportal-bucksgis.opendata.arcgis.com/
const layers = {
  parcels: [
    'Parcels',
    'PARCEL_NUM',
    'PARCEL_NUM,ADDRESS,MUNICIPALITY,DEED_AREA,LAND_USE_CODE,LAND_VALUE,BUILDING_VALUE,TOTAL_VALUE',
  ],
  sites: [
    'Site_Address_Points',
    'ParcelID',
    'ParcelID,Country,State,County,Full_Addr,Add_Number,AddNum_Pre,AddNum_Suf,St_PreMod,St_PreDir,St_PreTyp,St_PreSep,St_Name,St_PosTyp,St_PosDir,St_PosMod,Unit,Building,Floor,Room,Seat,Addtl_Loc,Post_Comm,Post_Code,Post_Code4,Inc_Muni,Long,Lat,Effective,Expire',
  ],
};
function valid(id) {
  return (
    typeof id === 'string' &&
    /^(?!00-000-000$)\d{2}-\d{3}[A-Z]?-[0-9]{3}[A-Z0-9.-]{0,18}$/.test(id) &&
    !/[-.]$|[-.]{2}/.test(id)
  );
}
function request(name, id) {
  const [layer, key, fields] = layers[name];
  return {
    url:
      'https://services3.arcgis.com/SP47Tddf7RK32lBU/arcgis/rest/services/Bucks_County_' +
      layer +
      '/FeatureServer/0/query',
    method: 'GET',
    multiValueQueryString: {
      where: [key + "='" + id + "'"],
      outFields: [fields],
      returnGeometry: ['false'],
      resultRecordCount: ['2'],
      f: ['json'],
    },
  };
}
function exact(name, data, id) {
  const [, key, fields] = layers[name];
  const a = data?.features?.[0]?.attributes;
  return (
    !data?.error &&
    !data?.exceededTransferLimit &&
    Array.isArray(data?.features) &&
    data.features.length === 1 &&
    a?.[key] === id &&
    Object.keys(a).sort().join() === fields.split(',').sort().join()
  );
}
function matches(actual, expected) {
  const q = actual?.multiValueQueryString,
    ref = expected.multiValueQueryString;
  return (
    actual?.url === expected.url &&
    actual.method === 'GET' &&
    Object.keys(actual).length === 3 &&
    q &&
    Object.keys(q).length === Object.keys(ref).length &&
    Object.keys(ref).every(
      (k) => Array.isArray(q[k]) && q[k].length === 1 && q[k][0] === ref[k][0],
    )
  );
}
const clean = (s) =>
  typeof s === 'string' ? s.trim().replace(/\s+/g, ' ').toUpperCase() : '';
function agrees(p, s) {
  return (
    p.PARCEL_NUM === s.ParcelID &&
    !!clean(p.ADDRESS) &&
    clean(p.ADDRESS) === clean(s.Full_Addr) &&
    !!clean(p.MUNICIPALITY) &&
    clean(p.MUNICIPALITY) === clean(s.Inc_Muni)
  );
}
// Both layers are fetched independently. Reject ambiguous or unmatched sets
// before emitting any records. Never reconstruct one source's ID from another.
export async function assemble({ sources, tools, emit }) {
  function index(name) {
    const rows = new Map();
    for (const input of sources[name]) {
      const [c] = input.captures;
      const id =
        input.request_identifier ??
        /^(?:PARCEL_NUM|ParcelID)='([A-Z0-9.-]+)'$/.exec(
          c?.request?.multiValueQueryString?.where?.[0],
        )?.[1];
      if (
        !valid(id) ||
        input.captures.length !== 1 ||
        c?.name !== name ||
        !matches(c.request, request(name, id)) ||
        (input.parcel != null && input.parcel.parcel_identifier !== id) ||
        rows.has(id)
      )
        throw Error('INVALID_INPUT_KEY');
      const data = JSON.parse(tools.readText(c));
      if (!exact(name, data, id)) throw Error('INVALID_EVIDENCE');
      rows.set(id, { c, a: data.features[0].attributes });
    }
    return rows;
  }
  const parcels = index('parcels'),
    sites = index('sites');
  if (!parcels.size || parcels.size !== sites.size)
    throw Error('UNMATCHED_PARCELS');
  for (const [id, p] of parcels)
    if (!sites.has(id) || !agrees(p.a, sites.get(id).a))
      throw Error('PARCEL_SITE_CONFLICT');
  for (const [id, p] of parcels)
    await emit({
      record_key: id,
      parcel: { parcel_identifier: id },
      captures: [
        { from: p.c, name: 'parcels' },
        { from: sites.get(id).c, name: 'sites' },
      ],
    });
}
