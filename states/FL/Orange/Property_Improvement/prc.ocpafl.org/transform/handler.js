import { load } from 'cheerio';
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
export async function handler({ input, readCapture, writeJson, writeRelationship }) {
  const [capture] = input.captures.captures;
  const document = input.capture_documents?.['property-card'];
  const source = capture?.request;
  if (
    input.captures.captures.length !== 1 ||
    capture.name !== 'property-card' ||
    !document ||
    source?.method !== 'GET'
  )
    throw Error('Need one embedded OCPA response');
  const $ = load(await readCapture('property-card'));
  const { id, situs } = propertyCard($);
  const url = 'https://prc.ocpafl.org/Searches/vabparcel.aspx/PDF/false/PID/' + id;
  if (
    source.url !== url ||
    (input.captures.request_identifier != null && input.captures.request_identifier !== id)
  )
    throw Error('Wrong OCPA card');
  const items = features($);
  await writeJson('source_http_request', source);
  await writeRelationship({
    type: 'source_http_request_has_source_document',
    name: 'source_http_request_has_source_document',
    from: 'source_http_request',
    to: document,
  });
  const use = $('#PropertyUse').text().trim();
  if (!use) throw Error('Missing OCPA property use');
  const legal = $('#PropertyDescription').text().trim().replace(/\s+/g, ' ') || null;
  if (!legal && !$('#LandGrid tr.DataRow').length && !$('td.HeaderColumn').length)
    throw Error('No land or structure evidence');
  const property = {
    parcel_identifier: id,
    property_legal_description_text: legal,
    property_type: /vacant|agricultural land|^00\d\d/i.test(use)
      ? 'LandParcel'
      : /\bcondo/i.test(use)
        ? 'Unit'
        : /mobile home|manufactured home/i.test(use)
          ? 'ManufacturedHome'
          : $('td.HeaderColumn')
                .toArray()
                .some((el) => $(el).text().trim() === 'Actual Year Built')
            ? 'Building'
            : 'LandParcel',
    zoning: null,
  };
  const zonings = $('#LandGrid tr.DataRow, #LandGrid tr.alt')
    .toArray()
    .map((row) => $(row).children('td').eq(1).text().trim());
  if (zonings[0] && zonings.every((z) => z === zonings[0])) property.zoning = zonings[0];
  if (/residential|single fam|multi.fam|townhouse|duplex|apartment/i.test(use))
    property.property_usage_type = 'Residential';
  if (/commercial/i.test(use)) property.property_usage_type = 'Commercial';
  if (/industrial/i.test(use)) property.property_usage_type = 'Industrial';

  if (/\bhotel\b/i.test(use)) property.property_usage_type = 'Hotel';
  if (/\bgolf course\b/i.test(use)) property.property_usage_type = 'GolfCourse';
  const plat = legal?.match(/^(.+?)\s+\d+\/\d+\s+(?:LOT|PARCEL)\s+[A-Z0-9-]+$/i);
  if (plat) property.subdivision = plat[1];
  const years = $('td.HeaderColumn')
    .filter((_, el) => $(el).text().trim() === 'Actual Year Built')
    .toArray()
    .map((el) => $(el).next().text().trim());
  if (years.length && years.every((y) => y === years[0] && /^[1-2]\d{3}$/.test(y)))
    property.property_structure_built_year = Number(years[0]);
  if (years.some((y) => /^[1-2]\d{3}$/.test(y))) property.build_status = 'Improved';
  // Only count units on the matching rental/hotel row. Other rows can be tower sites or land areas.
  if (/multi.fam|\bhotel\b/i.test(use)) {
    const unitRows = $('#LandGrid tr.DataRow, #LandGrid tr.alt')
      .toArray()
      .map((row) => $(row).find('td'))
      .filter((c) => c.eq(0).text().trim() === use);
    const units =
      unitRows.length === 1 &&
      unitRows[0]
        .eq(2)
        .text()
        .trim()
        .match(/^([\d,]+) Units$/i);
    if (units && Number(units[1].replace(/,/g, '')) > 0) {
      property.number_of_units = Number(units[1].replace(/,/g, ''));
    }
  }

  // Keep the first dated pool/dock as the primary improvement selected during prepare.
  const primary = items.findIndex((item) => item.type !== 'SiteDevelopment');
  if (primary < 0) throw Error('No supported dated pool or dock improvement on the OCPA card');
  const link = (type, from, to, suffix = '') =>
    writeRelationship({ type, name: type + suffix, from, to });
  await writeJson('parcel', { parcel_identifier: id });
  await writeJson('property', property);
  await link('property_has_source_http_request', 'property', 'source_http_request');
  await writeJson('normalized_address', situs);
  await link(
    'normalized_address_has_source_http_request',
    'normalized_address',
    'source_http_request',
  );
  await link('parcel_has_source_http_request', 'parcel', 'source_http_request');

  for (const [index, item] of items.entries()) {
    const suffix = index === primary ? '' : '_' + (index + 1);
    const name = 'property_improvement' + suffix;
    await writeJson(name, {
      improvement_type: item.type,
      improvement_status: null,
      completion_date: null,
      contractor_type: null,
    });
    await link('property_has_property_improvement', 'property', name, suffix);
    await link('property_improvement_has_source_http_request', name, 'source_http_request', suffix);
    if (index === primary) {
      await link('parcel_has_property_improvement', 'parcel', name);
      await link('property_improvement_has_address', name, 'normalized_address');
    }
  }
}
