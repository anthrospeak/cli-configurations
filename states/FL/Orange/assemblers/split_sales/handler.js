const url =
  'https://vgispublic.ocpafl.org/server/rest/services/DynamicForJs/SALES/MapServer/2/query';
const fields =
  'OBJECTID,PARCEL,INSTR_NUM,SALES_ID,SALE_DATE,SALE_AMT,SYEAR,DEED_CODE,DEED_DESCERITION,VAC_IMPR_CODE,SALE_TYPE,BLDG_NUM,SITUS,ZIP_CODE,ZIP_CITY';
const key = /^\d{6}[A-Z0-9]{9}$/;

export async function assemble({ sources, params, tools, emit }) {
  const archives = sources.sales_pages;
  const pages = archives?.[0]?.captures;
  if (archives?.length !== 1 || !pages || pages.length < 3) throw Error('Missing sales pages');
  const ids = params?.verification_ids;
  if (
    Object.keys(params || {}).some((k) => k !== 'verification_ids') ||
    (ids !== undefined &&
      (!Array.isArray(ids) ||
        !ids.length ||
        ids.length > 25 ||
        new Set(ids).size !== ids.length ||
        ids.some((id) => typeof id !== 'string' || !key.test(id))))
  )
    throw Error('Invalid verification_ids');
  const where = pages[0].request?.multiValueQueryString?.where?.[0];
  const cutoff = where?.match(
    /^SALE_DATE >= DATE '2022-01-01' AND SALE_DATE < DATE '(\d{4}-\d\d-\d\d)'/,
  )?.[1];
  if (
    !cutoff ||
    new Date(cutoff).toISOString().slice(0, 10) !== cutoff ||
    where !==
      "SALE_DATE >= DATE '2022-01-01' AND SALE_DATE < DATE '" +
        cutoff +
        "'" +
        (ids ? " AND PARCEL IN ('" + ids.join("','") + "')" : '')
  )
    throw Error('Wrong sales selection');
  function read(page, name, options) {
    const q = page.request?.multiValueQueryString;
    const expected = { ...options, returnGeometry: 'false', f: 'json' };
    if (
      page.name !== name ||
      page.request?.url !== url ||
      page.request.method !== 'GET' ||
      Object.keys(q || {}).length !== Object.keys(expected).length ||
      Object.entries(expected).some(
        ([k, v]) => !Array.isArray(q[k]) || q[k].length !== 1 || q[k][0] !== v,
      )
    )
      throw Error('Unrelated or incomplete sales request');
    const data = JSON.parse(tools.readText(page));
    if (data.error) throw Error('OCPA error');
    return data;
  }
  const count = { where, returnCountOnly: 'true' };
  const expected = read(pages[0], 'start', count).count;
  if (
    !Number.isSafeInteger(expected) ||
    expected < 1 ||
    read(pages[pages.length - 1], 'end', count).count !== expected
  )
    throw Error('Changed sales count');
  const store = tools.createSpillStore({ buckets: ids ? 4 : 128 });
  const instruments = new Map(),
    seen = new Set();
  let last = 0,
    emitted = 0;
  try {
    for (let i = 1; i < pages.length - 1; i++) {
      const data = read(pages[i], 'page-' + String(i).padStart(6, '0'), {
        where: where + (last ? ' AND OBJECTID > ' + last : ''),
        outFields: fields,
        orderByFields: 'OBJECTID ASC',
        resultRecordCount: '1000',
      });
      if (
        !Array.isArray(data.features) ||
        !data.features.length ||
        data.features.length > 1000 ||
        (data.exceededTransferLimit === true) !== i < pages.length - 2
      )
        throw Error('Truncated sales pages');
      for (const [row, { attributes: r }] of data.features.entries()) {
        if (
          !Number.isSafeInteger(r.OBJECTID) ||
          r.OBJECTID <= last ||
          !Number.isSafeInteger(r.SALES_ID) ||
          seen.has(r.SALES_ID) ||
          typeof r.PARCEL !== 'string' ||
          (ids && !ids.includes(r.PARCEL)) ||
          Object.keys(r).some((k) => !fields.split(',').includes(k))
        )
          throw Error('Invalid or duplicate sale row');
        last = r.OBJECTID;
        seen.add(r.SALES_ID);
        instruments.set(r.INSTR_NUM, (instruments.get(r.INSTR_NUM) || 0) + 1);
        if (key.test(r.PARCEL)) store.put(r.PARCEL, { r, i, row });
      }
    }
    if (seen.size !== expected) throw Error('Missing sales rows');
    for (let b = 0; b < store.bucketCount; b++) {
      const groups = new Map();
      for (const { key: id, value } of store.readBucket(b)) {
        if (!groups.has(id)) groups.set(id, []);
        groups.get(id).push(value);
      }
      for (const [id, group] of groups) {
        group.sort((a, b) => b.r.SALE_DATE - a.r.SALE_DATE);
        const site = group[0].r;
        // Drop the entire parcel if even one in-scope sale lacks clear allocation.
        if (
          site.SALE_TYPE !== 'SINGLE FAMILY RESIDENTIAL' ||
          site.VAC_IMPR_CODE !== 'I' ||
          !/^[1-9]\d*[A-Z]? /.test(site.SITUS) ||
          !site.ZIP_CITY ||
          site.ZIP_CITY === 'UNINCORPORATED' ||
          group.some(
            ({ r }) =>
              instruments.get(r.INSTR_NUM) !== 1 ||
              !(
                (r.DEED_CODE === 'SW' && r.DEED_DESCERITION === 'SPECIAL WARRANTY DEED') ||
                (r.DEED_CODE === 'WD' && r.DEED_DESCERITION === 'WARRANTY DEED')
              ),
          )
        )
          continue;
        await emit({
          record_key: id,
          parcel: { parcel_identifier: id },
          captures: group.map(({ r, i, row }, n) => ({
            name: 'sale-' + n,
            type: 'json',
            json: r,
            provenance: { from: pages[i], row },
          })),
        });
        emitted++;
      }
    }
    console.log(JSON.stringify({ rows: seen.size, emitted }));
  } finally {
    store.close();
  }
}
