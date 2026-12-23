// Los Angeles County Assessor, https://www.arcgis.com/home/item.html?id=0d3ac33a76e1495bb7fc522a8085729c
const LAYER = 'https://services.arcgis.com/RmCCgQtiZLDCtblq/arcgis/rest/services/Assessor%20Parcel%20Data%20Roll%202026/FeatureServer/0';
const FIELDS = 'SitusZIP,AIN,RollYear,AssessorID,UseType,UseCodeDescChar1,UseCodeDescChar2,YearBuilt,SQFTmain,Units,Roll_LandValue,Roll_ImpValue,Roll_totLandImp,Roll_HomeOwnersExemp,Roll_RealEstateExemp,Roll_FixtureValue,Roll_FixtureExemp,Roll_PersPropValue,Roll_PersPropExemp,Roll_TotalValue,Roll_TotalExemption,netTaxableValue,ParcelBoundaryDescription,SitusHouseNo,SitusFraction,SitusDirection,SitusStreet,SitusUnit,SitusCity,SitusZIP5,rowID,CENTER_LAT,CENTER_LON,OBJECTID';
const PAGE = 8000;

function selection(ids) {
  if (ids === undefined) return "RollYear='2026'";
  if (!Array.isArray(ids) || !ids.length || ids.length > 100 || new Set(ids).size !== ids.length ||
      ids.some(id => typeof id !== 'string' || !/^\d{10}$/.test(id))) throw Error('Invalid verification AINs');
  return "RollYear='2026' AND AIN IN ('" + ids.join("','") + "')";
}

function pageQuery(base, last) {
  return { where: last ? base + ' AND OBJECTID > ' + last : base, outFields: FIELDS,
    returnGeometry: 'false', orderByFields: 'OBJECTID ASC', resultType: 'standard', resultRecordCount: String(PAGE) };
}

export async function fetch({ input, params, tools }) {
  if (input?.request_identifier !== 'roll_2026' || Object.keys(input).some(k => !['request_identifier', 'run'].includes(k)) ||
      ('run' in input && (typeof input.run !== 'string' || !/^bulk-[a-f0-9]{40}$/.test(input.run))) ||
      Object.keys(params ?? {}).some(k => k !== 'verification_ids')) throw Error('Invalid roll selector');
  // The table also contains a second set of rows with no roll year.
  const where = selection(params?.verification_ids);
  async function get(name, query) {
    const multiValueQueryString = { f: ['json'] };
    for (const [k, v] of Object.entries(query)) multiValueQueryString[k] = [v];
    const response = await tools.http.request({ method: 'GET', url: name ? LAYER + '/query' : LAYER, multiValueQueryString });
    if (response.status !== 200) throw Error('Assessor roll HTTP ' + response.status);
    const data = response.json();
    if (!data || data.error) throw Error('Assessor roll query failed');
    if (name) await tools.capture.save(name, response);
    return data;
  }
  const revision = (await get(null, {})).editingInfo?.lastEditDate;
  if (!Number.isSafeInteger(revision)) throw Error('Missing roll revision');
  const { count } = await get('count', { where, returnCountOnly: 'true' });
  if (count !== (params?.verification_ids?.length ?? 2428433)) throw Error('Incomplete or changed 2026 roll');
  let last = 0, rows = 0;
  for (let i = 1; rows < count; i++) {
    const page = await get('page-' + String(i).padStart(4, '0'), pageQuery(where, last));
    if (!Array.isArray(page.features) || !page.features.length || page.features.length > PAGE)
      throw Error('Invalid roll page');
    for (const { attributes: a } of page.features) {
      if (a?.RollYear !== '2026' || !Number.isSafeInteger(a.OBJECTID) || a.OBJECTID <= last)
        throw Error('Unordered or mismatched roll page');
      last = a.OBJECTID;
    }
    rows += page.features.length;
    if (rows > count || (rows === count && page.exceededTransferLimit)) throw Error('Roll count mismatch');
  }
  if ((await get(null, {})).editingInfo?.lastEditDate !== revision) throw Error('Roll changed during download');
}
