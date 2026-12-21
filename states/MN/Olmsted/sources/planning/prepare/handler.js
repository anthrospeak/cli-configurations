// Olmsted County GIS planning records. DATE_OPENED is the listing date.
// A status date establishes issuance only while the status is Issued.
const url =
  'https://services7.arcgis.com/tC18nF87RnYBtzwI/arcgis/rest/services/Olmsted_County_Permits_Planner_Map_View/FeatureServer/0/query';
const fields =
  'RECORD_ID,DATE_OPENED,RECORD_TYPE_GP,RECORD_TYPE,RECORD_STATUS,DATE_STATUS,PARCEL,ADDRESS'.split(
    ',',
  );
const day = (s) =>
  typeof s === 'string' &&
  /^\d{4}-\d\d-\d\d$/.test(s) &&
  Number.isFinite(Date.parse(s)) &&
  new Date(s).toISOString().slice(0, 10) === s;
const validId = (id) =>
  typeof id === 'string' && /^O\d{2}-\d{4}[A-Z]{2,4}$/.test(id);
function request(id) {
  return {
    url,
    method: 'GET',
    multiValueQueryString: {
      where: [`RECORD_ID='${id}'`],
      outFields: [fields.join(',')],
      returnGeometry: ['false'],
      resultRecordCount: ['2'],
      f: ['json'],
    },
  };
}
const types = {
  'Commercial Building (Addition)': ['BuildingAddition', 'Addition'],
  'Commercial Building (New Building)': ['CommercialConstruction', 'New'],
  'Commercial Building (Alteration)': ['GeneralBuilding', 'Alteration'],
  'Residential Building (Addition)': ['BuildingAddition', 'Addition'],
  'Residential Building (New)': ['ResidentialConstruction', 'New'],
  'Residential Building (Alteration: Remodel, Re-Roof, Re-Siding)': [
    'GeneralBuilding',
    'Alteration',
  ],
  'Residential Building (Deck)': ['GeneralBuilding', null],
  'Demo Permit - Residential': ['Demolition', 'Remove'],
  'Manufactured Home': ['MobileHomeRV', null],
  'Manufactured Home (Park)': ['MobileHomeRV', null],
  'Well Construction': ['WellPermit', 'New'],
  'Well Sealing': ['WellPermit', null],
  'Well Monitoring': ['WellPermit', null],
  'Well Dewatering': ['WellPermit', null],
  'Residential Plumbing/Mechanical': [null, null],
  'Commercial Plumbing/Mechanical': [null, null],
  'Septic Treatment System Permit': [null, null],
};
function eligible(a) {
  return (
    a?.RECORD_TYPE_GP === 'Building' &&
    validId(a.RECORD_ID) &&
    Object.hasOwn(types, a.RECORD_TYPE) &&
    ['Issued', 'Finaled', 'Closed'].includes(a.RECORD_STATUS) &&
    typeof a.PARCEL === 'string' &&
    /^(?!0{12})\d{12}$/.test(a.PARCEL) &&
    typeof a.ADDRESS === 'string' &&
    a.ADDRESS.trim() !== '' &&
    day(a.DATE_OPENED) &&
    day(a.DATE_STATUS) &&
    a.DATE_STATUS >= a.DATE_OPENED
  );
}
function exact(d, id) {
  const a = d?.features?.[0]?.attributes;
  return (
    !d?.error &&
    !d?.exceededTransferLimit &&
    Array.isArray(d?.features) &&
    d.features.length === 1 &&
    a?.RECORD_ID === id &&
    eligible(a) &&
    Object.keys(a).length === fields.length &&
    fields.every((k) => Object.hasOwn(a, k))
  );
}
export async function list({ from, to, params, tools }) {
  if (!day(from) || !day(to) || from > to || Object.keys(params ?? {}).length)
    throw Error('EXPECTED_DATES_ONLY');
  const seen = new Map();
  let total = 0;
  for (;;) {
    const response = await tools.http.request({
      url,
      method: 'GET',
      multiValueQueryString: {
        where: [
          `DATE_OPENED >= DATE '${from}' AND DATE_OPENED <= DATE '${to}'`,
        ],
        outFields: [fields.join(',')],
        returnGeometry: ['false'],
        orderByFields: ['DATE_OPENED,RECORD_ID,OBJECTID'],
        resultOffset: [String(total)],
        resultRecordCount: ['500'],
        f: ['json'],
      },
    });
    if (response.status !== 200) throw Error('PLANNING_LIST_HTTP');
    const d = response.json();
    if (
      d?.error ||
      !Array.isArray(d?.features) ||
      (!d.features.length && d.exceededTransferLimit)
    )
      throw Error('INCOMPLETE_LIST');
    for (const { attributes: a } of d.features) {
      if (!day(a?.DATE_OPENED) || a.DATE_OPENED < from || a.DATE_OPENED > to)
        throw Error('INVALID_LIST_DATE');
      total++;
      // A single permit may cover multiple parcels. Never choose one of them.
      if (seen.has(a.RECORD_ID) || !eligible(a)) seen.set(a.RECORD_ID, null);
      else seen.set(a.RECORD_ID, a);
    }
    if (!d.exceededTransferLimit) break;
  }
  const rows = Array.from(seen.values()).filter(Boolean);
  return {
    rows,
    portal_total: total,
    listed_count: rows.length,
    truncated: false,
    gaps:
      total === rows.length
        ? []
        : [
            total -
              rows.length +
              ' nonqualifying or ambiguous planning records',
          ],
  };
}
export async function fetch({ input, params, tools }) {
  if (
    Object.keys(params ?? {}).length ||
    !eligible(input) ||
    Object.keys(input).length !== fields.length ||
    !fields.every((k) => Object.hasOwn(input, k))
  )
    throw Error('INVALID_LIST_ROW');
  const response = await tools.http.request(request(input.RECORD_ID));
  if (response.status !== 200) throw Error('PLANNING_DETAIL_HTTP');
  const d = response.json();
  if (
    !exact(d, input.RECORD_ID) ||
    fields.some((k) => input[k] !== d.features[0].attributes[k])
  )
    throw Error('AMBIGUOUS_OR_CHANGED_RECORD');
  await tools.capture.save('permit', response);
}
