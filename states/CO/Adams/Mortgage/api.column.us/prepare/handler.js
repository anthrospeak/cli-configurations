// Adams County Assessor GIS (CC BY 4.0). PARCELNB is the 13-character key,
// distinct from PIN and from the R-prefixed treasurer account.
const root = 'https://services3.arcgis.com/4PNQOtAivErR7nbT/ArcGIS/rest/services/';
export async function fetch({ input, tools }) {
  const id =
    input.parcel_id ??
    input.parcel?.parcel_identifier ??
    input.source_identifier ??
    input.request_identifier;
  if (
    typeof id !== 'string' ||
    !/^[A-Z0-9]{13}$/.test(id) ||
    (input.parcel && input.parcel.parcel_identifier !== id) ||
    (input.county && input.county !== 'Adams') ||
    (input.source_identifier != null && input.source_identifier !== id)
  )
    throw Error('Expected one Adams County parcel number as text');
  async function gis(layer) {
    const key = layer === 'Building_Permits_Eye_On_Adams' ? 'Parcel_' : 'PARCELNB';
    const geometry = layer === 'Parcels' || layer === 'Addresses';
    const r = await tools.http.request({
      url: root + layer + '/FeatureServer/0/query',
      method: 'GET',
      multiValueQueryString: {
        where: [key + "='" + id + "'"],
        outFields: ['*'],
        returnGeometry: [String(geometry)],
        ...(geometry ? { outSR: ['4326'] } : {}),
        f: ['json'],
      },
    });
    if (r.status !== 200) throw Error(layer + ' HTTP ' + r.status);
    const data = r.json();
    if (data.error || data.exceededTransferLimit || !Array.isArray(data.features))
      throw Error('Incomplete ' + layer);
    const rows = data.features.map((f) => f.attributes);
    if (rows.some((a) => (a[key] ?? a.parcelnb) !== id)) throw Error('Parcel mismatch in ' + layer);
    if (geometry && rows.length !== 1) throw Error('Expected a single parcel and situs');
    await tools.capture.save(layer.toLowerCase().replace(/_/g, '-'), r);
    return rows;
  }
  const [parcel] = await gis('Parcels');
  const [site] = await gis('Addresses');
  if (
    !site.Acct_Nb ||
    site.Unit?.trim() ||
    site.MH_Space?.trim() ||
    parcel.STREETALP?.trim() ||
    site.ADDR_FULL?.trim() !== parcel.CONCATADDR1?.trim() ||
    site.PIN !== parcel.PIN
  )
    throw Error('Unmatched or ambiguous situs');

  const instrument =
    input.instrument_number ?? (input.request_identifier !== id ? input.request_identifier : null);
  if (
    instrument != null &&
    (typeof instrument !== 'string' || !/^(?:\d{13}|[A-Z]\d{6,9})$/.test(instrument))
  )
    throw Error('Invalid Adams reception');
  if (input.trustee_number != null && !/^A\d{9}$/.test(input.trustee_number))
    throw Error('Invalid trustee number');
  const search =
    instrument || input.trustee_number || [parcel.STREETNO, parcel.STREETNAME].join(' ');
  const r = await tools.http.request({
    url: 'https://api.column.us/v1/column/default/search/public-notices',
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      search,
      allFilters: [
        { newspapername: ['Northglenn-Thornton Sentinel'] },
        { noticetype: ['Foreclosure Sale'] },
      ],
      noneFilters: [],
      sort: [{ publishedtimestamp: 'desc' }],
      pageSize: 25,
      isDemo: false,
    }),
  });
  if (r.status !== 200) throw Error('Public notices HTTP ' + r.status);
  const data = r.json();
  if (!data.success || !data.results?.length || data.page.total_results !== data.results.length)
    throw Error('No notices or incomplete search. Specify the deed reception.');
  if (input.trustee_number && !data.results.every((x) => x.text.includes(input.trustee_number)))
    throw Error('Conflicting trustee numbers');
  await tools.capture.save('notices', r);
}
