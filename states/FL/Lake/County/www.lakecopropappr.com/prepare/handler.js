function parcelId(input) {
  const keys = Object.keys(input);
  const value = input[keys[0]];
  if (keys.length !== 1 || !['parcel_id', 'request_identifier'].includes(keys[0]) ||
      typeof value !== 'string' || !/^(?:\d{6}[A-Z0-9]{12}|\d{2}-\d{2}-\d{2}-[A-Z0-9]{4}-[A-Z0-9]{3}-[A-Z0-9]{5})$/i.test(value)) {
    throw Error('Supply only one direct Lake parcel number');
  }
  return value.toUpperCase().replace(/-/g, '');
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
  if (result.error || result.exceededTransferLimit || result.features?.length !== 1 ||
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
