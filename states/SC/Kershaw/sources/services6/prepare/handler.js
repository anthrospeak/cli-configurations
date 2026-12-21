// Kershaw County GIS Department, public 2025 Permits, layer 0.
// Issue_Date is an ArcGIS DateOnly field. No local timezone conversion.
const url =
  'https://services6.arcgis.com/kyYrMHheB5jkAnFA/arcgis/rest/services/2025_Permits/FeatureServer/0/query';
function date(x) {
  if (
    typeof x !== 'string' ||
    !/^2025-\d\d-\d\d$/.test(x) ||
    !Number.isFinite(Date.parse(x)) ||
    new Date(x).toISOString().slice(0, 10) !== x
  )
    throw Error('Expected 2025 issue date');
  return x;
}
const kinds = {
  'Accessory Structure': ['GeneralBuilding'],
  'Accessory Structure - Flood': ['GeneralBuilding'],
  'Single Family Residence': ['ResidentialConstruction'],
  'Residential Addition': ['BuildingAddition', 'Addition'],
  'Residential Swimming Pool': ['PoolSpaInstallation'],
  'Exterior Renovation (Roof/Window/Door/Siding)': [
    'ExteriorOpeningsAndFinishes',
    'Alteration',
  ],
  'Alteration/Renovation': ['GeneralBuilding', 'Alteration'],
  'Commercial Alteration/Renovation': ['CommercialConstruction', 'Alteration'],
  'Foundation Repair': ['GeneralBuilding', 'Repair'],
  'Residential Electrical': ['Electrical'],
  'Commercial Electrical': ['Electrical'],
  'Residential Plumbing': ['Plumbing'],
  'Commercial Plumbing': ['Plumbing'],
  'Residential Mechanical': ['MechanicalHVAC'],
  'Commercial Mechanical': ['MechanicalHVAC'],
  'Manufactured Home': ['MobileHomeRV'],
  'Manufactured Home Moving': ['StructureMove'],
  'Manufactured Home Demolition': ['Demolition', 'Remove'],
  Dock: ['DockAndShore'],
};
function key(a) {
  if (
    !Number.isSafeInteger(a.ObjectId) ||
    a.ObjectId < 1 ||
    !Number.isSafeInteger(a.Permit__) ||
    !/^202[45]\d{5}$/.test(String(a.Permit__))
  )
    throw Error('Invalid permit identifiers');
  return {
    issued: date(a.Issue_Date),
    object_id: String(a.ObjectId),
    permit_number: String(a.Permit__),
  };
}
function filter(row) {
  if (
    !row ||
    Object.keys(row).sort().join() !== 'issued,object_id,permit_number' ||
    typeof row.object_id !== 'string' ||
    !/^[1-9]\d{0,8}$/.test(row.object_id) ||
    typeof row.permit_number !== 'string' ||
    !/^202[45]\d{5}$/.test(row.permit_number)
  )
    throw Error('Expected unchanged permit list row');
  return (
    'ObjectId = ' +
    row.object_id +
    ' AND Permit__ = ' +
    row.permit_number +
    " AND Issue_Date = DATE '" +
    date(row.issued) +
    "'"
  );
}
const query = (where, fields = '*') => ({
  where: [where],
  outFields: [fields],
  returnGeometry: ['false'],
  orderByFields: ['ObjectId'],
  f: ['json'],
});
function features(data) {
  if (data.error || data.exceededTransferLimit || !Array.isArray(data.features))
    throw Error('Invalid or incomplete permit response. Narrow date range.');
  return data.features.map((f) => f.attributes);
}
function detail(data, where) {
  const rows = features(data);
  if (
    rows.length !== 1 ||
    filter(key(rows[0])) !== where ||
    !Object.hasOwn(kinds, rows[0].Report_Code)
  )
    throw Error('Missing, unsupported or conflicting permit');
  return rows[0];
}
async function get(tools, params) {
  const r = await tools.http.request({
    method: 'GET',
    url,
    multiValueQueryString: params,
  });
  if (r.status !== 200) throw Error('Permit HTTP ' + r.status);
  return r;
}
export async function list({ from, to, params, tools }) {
  if (Object.keys(params ?? {}).length || date(from) > date(to))
    throw Error('Expected issue dates only, in order');
  const where =
    "Issue_Date >= DATE '" + from + "' AND Issue_Date <= DATE '" + to + "'";
  const r = await get(
    tools,
    query(where, 'Issue_Date,Permit__,ObjectId,Report_Code'),
  );
  const result = [],
    ids = new Set();
  for (const a of features(r.json())) {
    if (date(a.Issue_Date) < from || a.Issue_Date > to || ids.has(a.ObjectId))
      throw Error('Duplicate or out-of-range record');
    ids.add(a.ObjectId);
    if (Object.hasOwn(kinds, a.Report_Code)) result.push(key(a));
  }
  return result;
}
export async function fetch({ input, params, tools }) {
  if (Object.keys(params ?? {}).length)
    throw Error('Unexpected permit parameters');
  const where = filter(input);
  const r = await get(tools, query(where));
  detail(r.json(), where);
  await tools.capture.save('permit', r);
}
