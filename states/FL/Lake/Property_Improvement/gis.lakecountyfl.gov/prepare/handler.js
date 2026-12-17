function parcelId(input) {
  const value = input.parcel_id ?? input.request_identifier ?? input.parcel?.parcel_identifier;
  if (typeof value !== 'string') throw Error('Supply a Lake parcel number as text');
  const id = value.trim().toUpperCase().replace(/-/g, '');
  if (!/^[0-9A-Z]{18}$/.test(id)) throw Error('Expected an 18-character Lake parcel number');
  return id;
}

// Snapshot by parcel. Date ranges do not limit the history for a seed.
export function list({ params }) {
  const rows = params.rows ?? params.parcel_ids?.map(parcel_id => ({ parcel_id }));
  if (!Array.isArray(rows)) throw Error('Supply params.rows or params.parcel_ids');
  return rows.map(row => ({ ...row, request_identifier: parcelId(row) }));
}

export async function fetch({ input, tools }) {
  const id = parcelId(input);
  const response = await tools.http.request({
    method: 'GET',
    url: 'https://gis.lakecountyfl.gov/lakegis/rest/services/PropertyAppraiser/PermitMap_Working/MapServer/1/query',
    multiValueQueryString: {
      where: ["ParcelNumber='" + id + "'"],
      outFields: ['ParcelNumber,Altkey,BpmtNumber,BpmtDescpt,BpmttIssDate,BpmtCmpDate,BRDescription'],
      returnGeometry: ['false'], f: ['json'],
    },
  });
  if (response.status !== 200) throw Error('Lake permit HTTP ' + response.status);
  const result = response.json();
  if (result.error || result.exceededTransferLimit) throw Error('Lake permit query failed or truncated');
  if (!Array.isArray(result.features) || result.features.some(f => f.attributes.ParcelNumber !== id)) {
    throw Error('Missing or mismatched Lake permit records');
  }
  let alt = result.features[0]?.attributes.Altkey;
  // The working permit layer does not cover all existing improvements.
  if (!result.features.length) {
    const lookup = await tools.http.request({
      method: 'GET',
      url: 'https://gis.lakecountyfl.gov/lakegis/rest/services/InteractiveMap/MapServer/20/query',
      multiValueQueryString: {
        where: ["ParcelNumber='" + id + "'"],
        outFields: ['ParcelNumber,AltKey'], returnGeometry: ['false'], f: ['json'],
      },
    });
    if (lookup.status !== 200) throw Error('Lake GIS lookup HTTP ' + lookup.status);
    const parcels = lookup.json();
    if (parcels.error || parcels.exceededTransferLimit || parcels.features?.length !== 1 ||
        parcels.features[0].attributes.ParcelNumber !== id) {
      throw Error('Expected one matching Lake GIS parcel');
    }
    alt = parcels.features[0].attributes.AltKey;
    await tools.capture.save('parcel', lookup);
  }
  if (!/^\d+$/.test(alt) || result.features.some(f => f.attributes.Altkey !== alt)) {
    throw Error('Lake permit alternate keys disagree');
  }
  const page = await tools.http.get('https://www.lakecopropappr.com/property-details.aspx?AltKey=' + alt);
  if (page.status !== 200) throw Error('Lake appraiser HTTP ' + page.status);
  const $ = tools.cheerio.load(page.text());
  const field = label => $('td.property_field').filter((_, el) => $(el).text().trim() === label).next().text().trim();
  if (field('Parcel Number:').replace(/-/g, '') !== id || field('Alternate Key:') !== String(alt)) {
    throw Error('Lake permit and appraiser identifiers disagree');
  }
  await tools.capture.save('permits', response);
  await tools.capture.save('appraiser', page);
}
