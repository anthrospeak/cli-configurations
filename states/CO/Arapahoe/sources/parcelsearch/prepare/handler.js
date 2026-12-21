const clean = (v) =>
  String(v ?? '')
    .trim()
    .toUpperCase()
    .replace(/\s+/g, ' ');
const street = (v) => clean(v).replace(/ (?:STE |UNIT |APT |#\s*)/, ' #');

function validSite(site, city) {
  return (
    /^[1-9]\d*[A-Z]? [A-Z0-9 #.'-]+$/.test(site) &&
    /^[A-Z][A-Z '-]*$/.test(city) &&
    !/\b(?:UNKNOWN|UNASSIGNED|NONE|NULL|VACANT|TBD|UNAVAILABLE|UNDETERMINED|PENDING|NA|NOT ASSIGNED|NO (?:SITUS|ADDRESS)|ADDRESS UNKNOWN)\b/.test(
      site + ' ' + city,
    ) &&
    !/\b(?:PO BOX|P O BOX)\b/.test(site) &&
    (!site.includes('#') ||
      (/ #([A-Z0-9-]+)$/.test(site) && site.indexOf('#') === site.lastIndexOf('#')))
  );
}
async function acquireParcel({ input, params = {}, tools }) {
  const id = input?.parcel_id;
  if (
    Object.keys(params).length ||
    Object.keys(input ?? {}).length !== 1 ||
    typeof id !== 'string' ||
    !/^\d{4}-\d{2}-\d-\d{2}-\d{3}$/.test(id)
  )
    throw Error('Expected only parcel_id with a dashed Arapahoe AIN');
  const card = await tools.http.request({
    url: 'https://parcelsearch.arapahoegov.com/PPINum.aspx',
    method: 'GET',
    multiValueQueryString: { PPINum: [id] },
  });
  if (card.status !== 200) throw Error('Assessor HTTP ' + card.status);
  const $ = tools.cheerio.load(card.text());
  const field = (k) => {
    const node = $('#ucParcelHeader_lbl' + k + 'Txt');
    if (node.length !== 1) throw Error('Missing or duplicate ' + k);
    return clean(node.text());
  };
  if (
    field('Ain') !== id ||
    !/^03\d{7}$/.test(field('Pin')) ||
    !validSite(street(field('SitusAddress')), field('SitusCity'))
  )
    throw Error('Assessor parcel or address mismatch');
  await tools.capture.save('card', card);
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
