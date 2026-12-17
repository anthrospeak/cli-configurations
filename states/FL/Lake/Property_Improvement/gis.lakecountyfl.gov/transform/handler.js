import { load } from 'cheerio';

function permitType(description, category) {
  if (/ROOF/.test(description)) return 'Roofing';
  if (/\b(?:POL|POOL|SPA)\b/.test(description)) return 'PoolSpaInstallation';
  if (/WINDOW|DOOR/.test(description)) return 'ExteriorOpeningsAndFinishes';
  if (/SCREEN|SCRN/.test(description)) return 'ScreenEnclosure';
  if (/HVAC|AIR COND/.test(description)) return 'MechanicalHVAC';
  if (/SOLAR/.test(description)) return 'Solar';
  if (/FENCE/.test(description)) return 'Fencing';
  if (/DEMOL/.test(description)) return 'Demolition';
  if (/^RESIDENTIAL BLDG/.test(category)) return 'ResidentialConstruction';
  if (/^COMMERCIAL BLDG/.test(category)) return 'CommercialConstruction';
  return 'GeneralBuilding';
}

function date(value) {
  return Number.isFinite(value) && value > 0 ? new Date(value).toISOString().slice(0, 10) : null;
}

export async function handler({ input, readCapture, writeJson, writeRelationship }) {
  const $ = load(await readCapture('appraiser'));
  const field = (label) =>
    $('td.property_field')
      .filter((_, el) => $(el).text().trim() === label)
      .next()
      .text()
      .trim();
  const id = field('Parcel Number:').replace(/-/g, '');
  const key = field('Alternate Key:');
  const rows = JSON.parse(await readCapture('permits')).features.map((f) => f.attributes);
  const expected = input.captures.request_identifier ?? input.parcel?.parcel_identifier;
  if (
    !id ||
    (expected && expected.replace(/-/g, '').toUpperCase() !== id) ||
    rows.some((p) => p.ParcelNumber !== id || String(p.Altkey) !== key)
  ) {
    throw Error('Lake permit and property card mismatch');
  }
  // The appraiser also uses this layer for sales reviews and inspection tasks.
  const permits = rows
    .filter(
      (p) =>
        /\d/.test(p.BpmtNumber) &&
        date(p.BpmttIssDate) &&
        /^(?:RESIDENTIAL |COMMERCIAL |MISC IMPROVEMENTS|DEMOLITION|SWIMMING POOL|ROOFING)/i.test(
          p.BRDescription,
        ),
    )
    .sort((a, b) => b.BpmttIssDate - a.BpmttIssDate || a.BpmtNumber.localeCompare(b.BpmtNumber));

  // Use the appraiser's existing residence only when the card documents a
  // single residential building with a year built and positive living area.
  // A year alone is neither a permit nor an exact completion date.
  const buildings = $('.property_building').filter((_, el) =>
    $(el).find('table[title="Residential Building Characteristics"]').length > 0,
  );
  const summary = buildings.find('.property_building_summary');
  const built = Number(summary.text().match(/Year Built:\s*(\d{4})\b/i)?.[1]);
  const area = Number(summary.text().match(/Total Living Area:\s*([\d,]+)/i)?.[1].replace(/,/g, ''));
  const residence = buildings.length === 1 && summary.length === 1 && built > 0 && area > 0;
  const improvements = permits.map((row) => {
    const completion = date(row.BpmtCmpDate);
    return {
      improvement_type: permitType(String(row.BpmtDescpt || '').toUpperCase(), row.BRDescription),
      improvement_status: completion ? 'Completed' : 'Permitted',
      contractor_type: null,
      completion_date: completion,
      permit_number: row.BpmtNumber.trim(),
      permit_issue_date: date(row.BpmttIssDate),
    };
  });
  if (!permits.length && residence) {
    improvements.push({
      improvement_type: 'ResidentialConstruction',
      improvement_status: 'Completed',
      contractor_type: null,
      completion_date: null,
    });
  }
  if (!improvements.length) throw Error('No issued permit or documented residence on Lake parcel');

  const appraiser = await source('appraiser');
  const permitRequest = await source('permits');
  let parcelSource = permitRequest;
  if (!rows.length) {
    const lookup = JSON.parse(await readCapture('parcel'));
    const parcel = lookup.features?.[0]?.attributes;
    if (lookup.features?.length !== 1 || parcel?.ParcelNumber !== id || String(parcel.AltKey) !== key) {
      throw Error('Lake GIS parcel and property card mismatch');
    }
    parcelSource = await source('parcel');
  }
  async function link(type, from, to) {
    await writeRelationship({ type, name: 'rel_' + from + '_to_' + to, from, to });
  }

  async function source(name) {
    const request = input.captures.captures.find((c) => c.name === name)?.request;
    if (!request) throw Error('Missing source request for ' + name);
    const stem = 'source_http_request_' + name;
    await writeJson(stem, request);
    const document = input.capture_documents?.[name];
    if (document) await link('source_http_request_has_source_document', stem, document);
    return stem;
  }

  // Use the situs address. The mailing address may be in another state.
  const situs = $('td.property_field')
    .filter((_, el) => $(el).text().trim() === 'Property Location:')
    .next();
  const parts = (situs.html() || '')
    .split(/<br\s*\/?>/i)
    .map((line) => load(line).text().trim().toUpperCase());
  const city = parts[1]?.match(/^([A-Z '\-]+?)\s+FL,?\s*(\d{5})?(?:-(\d{4}))?/);
  const tokens = (parts[0] || '').split(/\s+/);
  const number = /^\d+[A-Z]?(?:-\d+)?$/.test(tokens[0]) ? tokens.shift() : null;
  const unitAt = tokens.findIndex((t) => ['UNIT', 'APT', 'STE', '#'].includes(t));
  const unit = unitAt > 0 ? tokens.splice(unitAt).slice(1).join(' ') : null;
  const dir = /^(?:N|S|W|E|NE|NW|SE|SW)$/;
  const pre = tokens.length > 1 && dir.test(tokens[0]) ? tokens.shift() : null;
  const post = tokens.length > 1 && dir.test(tokens.at(-1)) ? tokens.pop() : null;
  const suffixes =
    'Ave Blvd Cir Ct Dr Hwy Ln Loop Pkwy Pl Pt Rd Sq St Ter Trl Way Path Run Cv Aly Bnd Xing Lndg Trce Pass Cres Rdg Gln Walk Vw Grv Holw Plz'.split(
      ' ',
    );
  const suffix = suffixes.find((s) => tokens.length > 1 && s.toUpperCase() === tokens.at(-1));
  if (suffix) tokens.pop();
  const name = tokens.some((t) => dir.test(t)) ? null : tokens.join(' ').trim();
  await writeJson('normalized_address', {
    country_code: 'US',
    state_code: 'FL',
    county_name: 'Lake',
    city_name: city?.[1] || null,
    postal_code: city?.[2] || null,
    plus_four_postal_code: city?.[3] || null,
    street_number: number,
    street_name: name && name !== '--' ? name : null,
    street_pre_directional_text: pre,
    street_post_directional_text: post,
    street_suffix_type: suffix || null,
    unit_identifier: unit || null,
    route_number: null,
  });
  await link('normalized_address_has_source_http_request', 'normalized_address', appraiser);
  await writeJson('parcel', { parcel_identifier: id });
  await link('parcel_has_source_http_request', 'parcel', parcelSource);
  await writeJson('property', {
    parcel_identifier: id,
    property_type: 'LandParcel',
    ...(residence ? { property_structure_built_year: built, build_status: 'Improved' } : {}),
    property_legal_description_text: field('Property Description:') || null,
  });
  await link('property_has_source_http_request', 'property', appraiser);
  for (const [index, improvement] of improvements.entries()) {
    const name = 'property_improvement_' + (index + 1);
    await writeJson(name, improvement);
    await link('property_has_property_improvement', 'property', name);
    await link('property_improvement_has_source_http_request', name, permits.length ? permitRequest : appraiser);
    // Only the first improvement can use the two singular relationships.
    if (index === 0) {
      await link('parcel_has_property_improvement', 'parcel', name);
      await link('property_improvement_has_address', name, 'normalized_address');
    }
  }
}
