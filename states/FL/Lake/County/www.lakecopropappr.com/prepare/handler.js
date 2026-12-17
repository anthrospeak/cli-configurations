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
  const lookup = await tools.http.request({
    method: 'GET',
    url: 'https://gis.lakecountyfl.gov/lakegis/rest/services/InteractiveMap/MapServer/20/query',
    multiValueQueryString: {
      where: ["ParcelNumber='" + id + "'"],
      outFields: ['ParcelNumber,AltKey,Section,Township,Range,Vacant,YearBuilt,SubdivisionName,LandUseDescription,Acres'],
      returnGeometry: ['false'], f: ['json'],
    },
  });
  if (lookup.status !== 200) throw Error('Lake GIS lookup HTTP ' + lookup.status);
  const result = lookup.json();
  const parcel = result.features?.[0]?.attributes;
  if (result.exceededTransferLimit || result.features?.length !== 1 ||
      parcel?.ParcelNumber !== id || !/^\d+$/.test(parcel.AltKey)) {
    throw Error('Expected one Lake GIS parcel with a matching alternate key');
  }

  const page = await tools.http.get('https://www.lakecopropappr.com/property-details.aspx?AltKey=' + parcel.AltKey);
  if (page.status !== 200) throw Error('Lake appraiser HTTP ' + page.status);
  const $ = tools.cheerio.load(page.text());
  const field = label => $('td.property_field').filter((_, el) => $(el).text().trim() === label).next().text().trim();
  if (field('Parcel Number:').replace(/-/g, '') !== id || field('Alternate Key:') !== parcel.AltKey) {
    throw Error('Lake appraiser did not return the requested parcel');
  }
  await tools.capture.save('parcel', lookup);
  await tools.capture.save('appraiser', page);
}
