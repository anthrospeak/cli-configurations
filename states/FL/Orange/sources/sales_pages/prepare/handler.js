// OCPA All Sales. Fetch every row in scope so a parcel can span pages.
const url =
  'https://vgispublic.ocpafl.org/server/rest/services/DynamicForJs/SALES/MapServer/2/query';
const fields =
  'OBJECTID,PARCEL,INSTR_NUM,SALES_ID,SALE_DATE,SALE_AMT,SYEAR,DEED_CODE,DEED_DESCERITION,VAC_IMPR_CODE,SALE_TYPE,BLDG_NUM,SITUS,ZIP_CODE,ZIP_CITY';
export async function fetch({ input, params, tools }) {
  const ids = params?.verification_ids;
  const scheduled =
    input?.request_identifier === 'sales_pages' &&
    /^bulk-[a-f0-9]{40}$/.test(input.run) &&
    Object.keys(input).length === 2;
  if (
    (!scheduled && Object.keys(input || {}).length) ||
    Object.keys(params || {}).some((k) => k !== 'verification_ids') ||
    (ids !== undefined &&
      (!Array.isArray(ids) ||
        !ids.length ||
        ids.length > 25 ||
        new Set(ids).size !== ids.length ||
        ids.some((id) => typeof id !== 'string' || !/^\d{6}[A-Z0-9]{9}$/.test(id))))
  )
    throw Error('Expected empty or scheduled input and optional verification_ids');
  // Freeze the cutoff in every request. UTC-5 is conservative during daylight time.
  const day = new Date(Date.now() - 5 * 3600000).toISOString().slice(0, 10);
  const base =
    "SALE_DATE >= DATE '2022-01-01' AND SALE_DATE < DATE '" +
    day +
    "'" +
    (ids ? " AND PARCEL IN ('" + ids.join("','") + "')" : '');
  async function query(name, options) {
    const response = await tools.http.request({
      method: 'GET',
      url,
      multiValueQueryString: { ...options, returnGeometry: ['false'], f: ['json'] },
    });
    if (response.status !== 200) throw Error('OCPA HTTP ' + response.status);
    const data = response.json();
    if (data?.error) throw Error('OCPA ArcGIS error ' + data.error.code);
    await tools.capture.save(name, response);
    return data;
  }
  const count = { where: [base], returnCountOnly: ['true'] };
  const expected = (await query('start', count)).count;
  if (!Number.isSafeInteger(expected) || expected < 1) throw Error('Invalid count');
  let last = 0,
    total = 0;
  for (let page = 1; ; page++) {
    const data = await query('page-' + String(page).padStart(6, '0'), {
      where: [base + (last ? ' AND OBJECTID > ' + last : '')],
      outFields: [fields],
      orderByFields: ['OBJECTID ASC'],
      resultRecordCount: ['1000'],
    });
    if (!Array.isArray(data.features) || !data.features.length || data.features.length > 1000)
      throw Error('Invalid sales page');
    for (const { attributes: r } of data.features) {
      if (!Number.isSafeInteger(r.OBJECTID) || r.OBJECTID <= last) throw Error('Unordered page');
      last = r.OBJECTID;
    }
    total += data.features.length;
    if (total > expected || (data.exceededTransferLimit === true) !== total < expected)
      throw Error('Page count mismatch');
    if (total === expected) break;
  }
  if ((await query('end', count)).count !== expected) throw Error('OCPA count changed');
}
