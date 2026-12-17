// Search by the Clerk's receipt date, not the recording date of the underlying debts.
const clerk = 'https://cityclerk.lacity.org/lacityclerkconnect/index.cfm?fa=vcfi.doSearch';
const assessor = 'https://portal.assessor.lacounty.gov/api/';

function usDate(day) {
  if (!/^\d{4}-\d\d-\d\d$/.test(day) || !new Date(day).toISOString().startsWith(day))
    throw Error('Invalid Clerk receipt date');
  return day.slice(5, 7) + '/' + day.slice(8) + '/' + day.slice(0, 4);
}

async function files(day, tools) {
  const date = encodeURIComponent(usDate(day));
  const result = await tools.http.request({
    url: clerk, method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: 'searchform=advanced&Title=Lien&DateRecStart=' + date + '&DateRecEnd=' + date,
  });
  if (result.status !== 200) throw Error('Clerk search HTTP ' + result.status);
  const html = result.text();
  if (/Your search returned no results/i.test(html)) return [];
  const count = /Search Results:\s*(\d+)\s+Records?/i.exec(html);
  const rows = [...html.matchAll(/cfnumber=([\w-]+)"[^>]*>[^<]+<\/a><\/td><td>([^<]*)<\/td>/gi)];
  if (!count || rows.length !== Number(count[1])) throw Error('Incomplete Clerk search for ' + day);
  return rows.filter(([, id, title]) => /^\d\d-\d{4}(?:-S\d+)?$/.test(id) &&
    /Building (?:and|&(?:amp;)?) Safety.*Lien/i.test(title))
    .map(([, id, title]) => ({ id, street: title.split(/\s+\/|\s*\(/)[0].trim() }));
}

export async function list({ from, to, tools }) {
  usDate(from);
  usDate(to);
  if (from > to || Date.parse(to) - Date.parse(from) >= 31 * 86400000)
    throw Error('Search one to 31 receipt days at a time');
  const rows = [];
  for (let time = Date.parse(from); time <= Date.parse(to); time += 86400000) {
    const day = new Date(time).toISOString().slice(0, 10);
    for (const file of await files(day, tools))
      rows.push({ request_identifier: file.id, received: day });
  }
  return rows;
}

function streetKey(street) {
  const abbreviations = { NORTH: 'N', SOUTH: 'S', EAST: 'E', WEST: 'W', STREET: 'ST',
    AVENUE: 'AVE', BOULEVARD: 'BLVD', DRIVE: 'DR', ROAD: 'RD', COURT: 'CT', PLACE: 'PL',
    LANE: 'LN', CIRCLE: 'CIR', TERRACE: 'TER', HIGHWAY: 'HWY', PARKWAY: 'PKWY', TRAIL: 'TRL' };
  return street.toUpperCase().replace(/[.,]/g, '').trim().split(/\s+/)
    .map(word => abbreviations[word] || word).join(' ');
}

export async function fetch({ input, tools }) {
  const { request_identifier: id, received } = input;
  if (!/^\d\d-\d{4}(?:-S\d+)?$/.test(id) || Object.keys(input).some(k => !['request_identifier', 'received'].includes(k)))
    throw Error('Expected only a Clerk file number and receipt date');
  // Re-read the index. The caller supplies neither an address nor a parcel.
  const entries = (await files(received, tools)).filter(file => file.id === id);
  if (entries.length !== 1 || !/^\d+\s+/.test(entries[0].street)) throw Error('Missing unique Clerk lien address');
  const street = streetKey(entries[0].street);
  const lookup = await tools.http.get(assessor + 'search?search=' + encodeURIComponent(street));
  if (lookup.status !== 200) throw Error('Assessor street search HTTP ' + lookup.status);
  const candidates = lookup.json().Parcels.filter(p => {
    const key = streetKey(p.SitusStreet || '');
    return key === street || key === street.replace(/^(\d+) [NSEW] /, '$1 ');
  });
  const ids = [...new Set(candidates.map(p => p.AIN))];
  if (ids.length !== 1 || !/^\d{10}$/.test(ids[0])) throw Error('Missing or ambiguous assessor street match');
  const detail = await tools.http.get(assessor + 'parceldetail?ain=' + ids[0]);
  if (detail.status !== 200 || detail.json().Parcel?.AIN !== ids[0])
    throw Error('Missing or mismatched assessor parcel, HTTP ' + detail.status);
  const url = 'https://docs.lms.lacity.gov/OnlineDocs/' + received.slice(0, 4) + '/' +
    id + '_rpt_DBS_' + usDate(received).replace(/\//g, '-') + '.pdf';
  const pdf = await tools.http.get(url);
  if (pdf.status !== 200 || String.fromCharCode(...pdf.body.slice(0, 5)) !== '%PDF-')
    throw Error('Missing City Clerk report PDF, HTTP ' + pdf.status);
  await tools.capture.save('detail', detail);
  await tools.capture.save('report', pdf);
}
