function propertyCard($) {
  const heading = $('h1');
  const parts = heading
    .text()
    .trim()
    .match(
      /^Property Record\s*-\s*(\d{2})-(\d{2})-(\d{2})-([A-Z0-9]{4})-([A-Z0-9]{2})-([A-Z0-9]{3})\b/i,
    );
  if (heading.length !== 1 || !parts) throw Error('Missing unique OCPA property heading');
  const id = parts[3] + parts[2] + parts[1] + parts.slice(4).join('');
  const physical = $('fieldset')
    .filter((_, el) => $(el).children('legend').text().trim() === 'Physical Address')
    .clone();
  if (physical.length !== 1) throw Error('Missing unique physical address');
  physical.find('legend').remove();
  physical.find('br').replaceWith('\n');
  const lines = physical
    .text()
    .split(/\n/)
    .map((s) => s.trim().replace(/\s+/g, ' '))
    .filter(Boolean);
  const city = lines[1]?.match(/^([A-Z][A-Z .'-]*),\s*FL\s+(\d{5})(?:-(\d{4}))?$/i);
  if (lines.length !== 2 || !city || city[2] === '00000')
    throw Error('Incomplete OCPA physical address');
  const situs = address(lines[0], city[1], city[2], city[3]);
  if (
    /\b(?:condo|condominium)\b/i.test($('#PropertyUse').text()) &&
    !situs.unit_identifier &&
    /\bUNIT\s+[A-Z0-9]/i.test($('#PropertyDescription').text())
  )
    throw Error('Missing condominium unit');
  return { id, situs, street: lines[0].toUpperCase() };
}
function address(line, city, zip = null, plus = null) {
  const parts = line.trim().toUpperCase().split(/\s+/);
  const num = /^\d+[A-Z]?$/.test(parts[0]) ? parts.shift() : null;
  const unit = parts.findIndex((s) => /^(?:#|APT$|UNIT$|STE$|SUITE$)/.test(s));
  const unitId =
    unit < 0
      ? null
      : parts
          .splice(unit)
          .join(' ')
          .replace(/^(?:#|UNIT|APT|STE|SUITE)\s*/, '') || null;
  const dir = /^(N|S|E|W|NE|NW|SE|SW)$/;
  const pre = dir.test(parts[0]) ? parts.shift() : null;
  const post = dir.test(parts[parts.length - 1]) ? parts.pop() : null;
  const suffixes =
    'Blvd Pike Ldg Cv Hwy Ave Row Cir Trl Way Aly Pkwy Dr Pt Lndg Rd Ter Bnd Plz St Ln Trce Gln Pl Path Run Xing Pass Mnr Sq Ct Loop Walk Grv'.split(
      ' ',
    );
  const suffix =
    parts.length > 1 && suffixes.find((s) => s.toUpperCase() === parts[parts.length - 1]);
  if (suffix) parts.pop();
  if (
    !num ||
    !/^[1-9]/.test(num) ||
    !parts.length ||
    !city ||
    !/[A-Z]/.test(parts.join(' ')) ||
    /^(?:UNKNOWN|UNASSIGNED|TBD|NONE|N\/A|NO ADDRESS)$/.test(parts.join(' ')) ||
    (unit >= 0 && !/^[A-Z0-9][A-Z0-9.-]*$/.test(unitId || ''))
  )
    throw Error('Incomplete street or unit');
  return {
    street_number: num,
    street_name: parts.join(' '),
    street_suffix_type: suffix || null,
    street_pre_directional_text: pre,
    street_post_directional_text: post,
    unit_identifier: unitId,
    route_number: null,
    city_name: city.toUpperCase(),
    state_code: 'FL',
    country_code: 'US',
    county_name: 'Orange',
    postal_code: zip,
    plus_four_postal_code: plus,
  };
}

function calendar(value) {
  const parts = value.match(/^(\d{1,2})\/(\d{1,2})\/((?:18|19|20)\d\d)$/);
  if (!parts) throw Error('Invalid OCPA date format');
  const iso = [parts[3], parts[1].padStart(2, '0'), parts[2].padStart(2, '0')].join('-');
  if (!Number.isFinite(Date.parse(iso)) || new Date(iso).toISOString().slice(0, 10) !== iso)
    throw Error('Invalid OCPA date');
  return iso;
}
// Extra Features documents physical assets. It supplies no permit or project status.
function features($) {
  const grid = $('table#XFobGrid');
  const headers = grid
    .find('tr.HeaderRow th')
    .toArray()
    .map((el) => $(el).text().trim());
  if (grid.length !== 1 || headers[0] !== 'Description' || headers[1] !== 'Date Built')
    throw Error('Missing OCPA feature inventory');
  const types = new Set();
  for (const row of grid.find('tr.DataRow,tr.alt').toArray()) {
    const cells = $(row).children('td');
    const label = cells.eq(0).text().trim();
    let type;
    if (/^\d+ - Pool (?:Commercial|Residential)\b/i.test(label)) type = 'PoolSpaInstallation';
    if (/^\d+ - Boat Dock\b/i.test(label)) type = 'DockAndShore';
    if (/^\d+ - Paved Concrete\b/i.test(label)) type = 'SiteDevelopment';
    if (!type || !cells.eq(1).text().trim()) continue;
    calendar(cells.eq(1).text().trim());
    types.add(type);
  }
  const items = [...types].map((type) => ({ type }));
  if (!items.some((x) => x.type !== 'SiteDevelopment')) throw Error('No dated pool or dock');
  return items;
}
function parcel(row) {
  if (Object.keys(row).length !== 1 || (row.parcel && Object.keys(row.parcel).length !== 1))
    throw Error('Supply only the parcel selector');
  const id = row.parcel_id ?? row.parcel?.parcel_identifier ?? row.request_identifier;
  if (typeof id !== 'string' || !/^\d{6}[A-Z0-9]{9}$/.test(id))
    throw Error('Invalid OCPA parcel identifier');
  return id;
}
export async function fetch({ input, tools }) {
  const id = parcel(input);
  const response = await tools.http.get(
    'https://prc.ocpafl.org/Searches/vabparcel.aspx/PDF/false/PID/' + id,
  );
  if (response.status !== 200) throw Error('OCPA card HTTP ' + response.status);
  const $ = tools.cheerio.load(response.text());
  if (propertyCard($).id !== id) throw Error('OCPA returned a different parcel');
  features($);
  await tools.capture.save('property-card', response);
}
