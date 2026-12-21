// Adams County Assessor GIS (CC BY 4.0). PARCELNB is the 13-character key,
// distinct from PIN and from the R-prefixed treasurer account.
const root = 'https://services3.arcgis.com/4PNQOtAivErR7nbT/ArcGIS/rest/services/';
async function acquireParcel({ input, tools, params = {} }) {
  if (
    Object.keys(params).length ||
    !input ||
    Object.keys(input).join() !== 'parcel_id' ||
    typeof input.parcel_id !== 'string' ||
    !/^[A-Z0-9]{13}$/.test(input.parcel_id)
  )
    throw Error('Expected only a 13-character Adams parcel_id as text');
  const id = input.parcel_id;
  async function gis(layer) {
    const key = 'PARCELNB';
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
    !/^R\d+$/.test(site.Acct_Nb) ||
    !/^[1-9]\d*$/.test(parcel.STREETNO?.trim()) ||
    !parcel.STREETNAME?.trim() ||
    parcel.PIN !== id.slice(1) ||
    site.Unit?.trim() ||
    site.MH_Space?.trim() ||
    parcel.STREETALP?.trim() ||
    site.ADDR_FULL?.trim() !== parcel.CONCATADDR1?.trim() ||
    site.PIN !== parcel.PIN
  )
    throw Error('Unmatched or ambiguous situs');

  await gis('Property_Values');
  await gis('Property_Improvements');
  const sales = await gis('Property_Sales');
  // A single reception can cover a subdivision. Check the number of rows
  // across the entire assessor table before attributing any consideration.
  const docs = [...new Set(sales.map((s) => s.recptno).filter(Boolean))];
  if (docs.length) {
    if (docs.some((d) => !/^[A-Z0-9-]+$/.test(d))) throw Error('Invalid sale reception');
    const r = await tools.http.request({
      url: root + 'Property_Sales/FeatureServer/0/query',
      method: 'GET',
      multiValueQueryString: {
        where: ['recptno IN (' + docs.map((d) => "'" + d + "'").join(',') + ')'],
        groupByFieldsForStatistics: ['recptno'],
        outStatistics: [
          JSON.stringify([
            {
              statisticType: 'count',
              onStatisticField: 'parcelnb',
              outStatisticFieldName: 'parcels',
            },
          ]),
        ],
        returnGeometry: ['false'],
        f: ['json'],
      },
    });
    if (
      r.status !== 200 ||
      r.json().features?.length !== docs.length ||
      r.json().exceededTransferLimit
    )
      throw Error('Incomplete sales cross-check');
    const found = new Set(r.json().features.map((f) => f.attributes.recptno));
    if (docs.some((d) => !found.has(d))) throw Error('Mismatched sale receptions');
    await tools.capture.save('receptions', r);
  }
}

// Direct CSV selectors remain strings, including padding and leading zeroes.
export async function fetch(context) {
  const row = context.input
  const keys = row && typeof row === 'object' && !Array.isArray(row) ? Object.keys(row) : []
  if (keys.length !== 1 || !['request_identifier', 'parcel_id'].includes(keys[0]) ||
      typeof row[keys[0]] !== 'string' || !row[keys[0]].trim()) {
    throw Error('INVALID_PARCEL_SELECTOR')
  }
  return acquireParcel({ ...context, input: { parcel_id: row[keys[0]] } })
}
