function parcelId(input) {
  const keys = Object.keys(input);
  const value = input[keys[0]];
  if (keys.length !== 1 || !['parcel_id', 'request_identifier'].includes(keys[0]) ||
      typeof value !== 'string' || !/^(?:\d{6}[A-Z0-9]{12}|\d{2}-\d{2}-\d{2}-[A-Z0-9]{4}-[A-Z0-9]{3}-[A-Z0-9]{5})$/i.test(value)) {
    throw Error('Supply only one direct Lake parcel number');
  }
  return value.toUpperCase().replace(/-/g, '');
}

// Enumerate parcels with permit activity. Fetch returns the complete parcel snapshot.
export async function list({ from, to, tools }) {
  for (const date of [from, to]) {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || new Date(date).toISOString().slice(0, 10) !== date)
      throw Error('Invalid permit search date');
  }
  if (from > to) throw Error('Reversed permit date range');
  const end = new Date(Date.parse(to) + 86400000).toISOString().slice(0, 10);
  const response = await tools.http.request({
    method: 'GET',
    url: 'https://gis.lakecountyfl.gov/lakegis/rest/services/PropertyAppraiser/PermitMap_Working/MapServer/1/query',
    multiValueQueryString: {
      where: ["BpmttIssDate >= DATE '" + from + "' AND BpmttIssDate < DATE '" + end + "'"],
      outFields: ['ParcelNumber,BpmttIssDate,BpmtNumber,BRDescription'],
      returnGeometry: ['false'], f: ['json'],
    },
  });
  if (response.status !== 200) throw Error('Lake permit list HTTP ' + response.status);
  const result = response.json();
  if (result.error || !Array.isArray(result.features)) throw Error('Invalid Lake permit list');
  const ids = new Set();
  for (const { attributes: p } of result.features) {
    if (!Number.isFinite(p.BpmttIssDate) || p.BpmttIssDate < Date.parse(from) || p.BpmttIssDate >= Date.parse(end))
      throw Error('Out-of-range Lake permit');
    if (!/\d/.test(p.BpmtNumber) ||
        !/^(?:RESIDENTIAL (?:ADDS|BLDG)|COMMERCIAL - OTHER|NEW COMMERCIAL|MISC IMPROVEMENTS|DEMOLITION)\b/i.test(p.BRDescription)) continue;
    ids.add(parcelId({ parcel_id: p.ParcelNumber }));
  }
  const rows = [...ids].map(request_identifier => ({ request_identifier }));
  return { rows, listed_count: rows.length, truncated: Boolean(result.exceededTransferLimit) };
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
