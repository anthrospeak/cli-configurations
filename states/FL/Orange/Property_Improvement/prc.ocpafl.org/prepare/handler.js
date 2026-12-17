function parcel(row) {
  const id = row.parcel_id ?? row.parcel?.parcel_identifier ?? row.request_identifier;
  if (typeof id !== 'string' || !/^\d{6}[A-Z0-9]{9}$/.test(id))
    throw Error('Expected the 15-character OCPA parcel ID in range-township-section order');
  return id;
}
// The OCPA card lists the section first. The GIS key starts with range.
function cardId($) {
  const parts = $('h1')
    .first()
    .text()
    .match(
      /Property Record\s*-\s*(\d{2})-(\d{2})-(\d{2})-([A-Z0-9]{4})-([A-Z0-9]{2})-([A-Z0-9]{3})\b/i,
    );
  if (!parts) throw Error('Missing OCPA property record heading');
  return parts[3] + parts[2] + parts[1] + parts.slice(4).join('');
}

// OCPA's Extra Features table is an assessor inventory. Select one
// supported, dated physical improvement in source order, never a permit.
function feature($) {
  const rows = $('#XFobGrid tr.DataRow, #XFobGrid tr.alt');
  for (const row of rows.toArray()) {
    const cells = $(row).find('td');
    const label = cells.eq(0).text().trim();
    if (!/^\d{2}\/\d{2}\/(?:18|19|20)\d{2}$/.test(cells.eq(1).text().trim())) continue;
    if (/^\d+ - Pool (?:Commercial|Residential)\b/i.test(label)) return 'PoolSpaInstallation';
    if (/^\d+ - Boat Dock\b/i.test(label)) return 'DockAndShore';
  }
  throw Error('No supported dated pool or dock improvement on the OCPA card');
}

export function list({ params }) {
  const rows = params.rows ?? params.parcel_ids?.map((parcel_id) => ({ parcel_id }));
  if (!Array.isArray(rows)) throw Error('Provide params.rows or params.parcel_ids');
  return rows.map((row) => ({ request_identifier: parcel(row) }));
}

export async function fetch({ input, tools }) {
  const id = parcel(input);
  const url = 'https://prc.ocpafl.org/Searches/vabparcel.aspx/PDF/false/PID/' + id;
  const response = await tools.http.get(url);
  if (response.status !== 200) throw Error('OCPA card HTTP ' + response.status);
  const $ = tools.cheerio.load(response.text());
  if (cardId($) !== id) throw Error('OCPA returned a different parcel');
  feature($);
  await tools.capture.save('property-card', response);
}
