import * as cheerio from 'cheerio';
const clean = (v) =>
  String(v ?? '')
    .replace(/\s+/g, ' ')
    .trim();
const upper = (v) => clean(v).toUpperCase();
function street(v) {
  const words = {
    NORTH: 'N',
    SOUTH: 'S',
    EAST: 'E',
    WEST: 'W',
    PARKWAY: 'PKWY',
    STREET: 'ST',
    PLACE: 'PL',
    ROAD: 'RD',
    AVENUE: 'AVE',
    BOULEVARD: 'BLVD',
    DRIVE: 'DR',
    CIRCLE: 'CIR',
    COURT: 'CT',
    LANE: 'LN',
    TERRACE: 'TER',
    TRAIL: 'TRL',
  };
  return upper(v)
    .replace(/\./g, '')
    .split(' ')
    .map((s) => words[s] || s)
    .join(' ');
}
export async function handler({ input, readCapture, writeJson, writeRelationship }) {
  const requests = new Map();
  for (const { name, request } of input.captures.captures) {
    if (requests.has(name)) throw Error('Repeated capture');
    requests.set(name, request);
    await writeJson('source_http_request_' + name.replace(/-/g, '_'), request);
  }
  async function link(type, from, to) {
    await writeRelationship({ name: 'rel_' + from + '_' + to, type, from, to });
  }
  async function entity(name, data, ...sources) {
    await writeJson(name, data);
    const kind = name.replace(/_\d+$/, '');
    for (const key of sources) {
      if (!requests.has(key)) throw Error('Missing ' + key);
      await link(
        kind + '_has_source_http_request',
        name,
        'source_http_request_' + key.replace(/-/g, '_'),
      );
    }
  }
  const id = requests
    .get('parcels')
    ?.multiValueQueryString?.where?.[0]?.match(/^PARCELNB='([A-Z0-9]{13})'$/)?.[1];
  if (
    !id ||
    (input.parcel && input.parcel.parcel_identifier !== id) ||
    (input.parcel_id != null && input.parcel_id !== id)
  )
    throw Error('Parcel mismatch');
  async function gis(layer) {
    const key = layer.toLowerCase().replace(/_/g, '-');
    const req = requests.get(key);
    const field = layer === 'Building_Permits_Eye_On_Adams' ? 'Parcel_' : 'PARCELNB';
    if (
      req?.url !==
        'https://services3.arcgis.com/4PNQOtAivErR7nbT/ArcGIS/rest/services/' +
          layer +
          '/FeatureServer/0/query' ||
      req.multiValueQueryString.where.join() !== field + "='" + id + "'"
    )
      throw Error('Mismatched GIS request');
    const data = JSON.parse(await readCapture(key));
    if (data.error || data.exceededTransferLimit || !Array.isArray(data.features))
      throw Error('Incomplete ' + layer);
    return data.features.map(({ attributes: a, geometry }) => {
      if (
        (a[field] ?? a.parcelnb) !== id ||
        ((a.PIN ?? a.pin) != null && (a.PIN ?? a.pin) !== id.slice(1))
      )
        throw Error('Conflicting parcel number');
      return { ...a, geometry };
    });
  }
  const parcels = await gis('Parcels'),
    points = await gis('Addresses');
  if (parcels.length !== 1 || points.length !== 1) throw Error('Ambiguous parcel or situs');
  const [p] = parcels,
    [point] = points;
  const account = point.Acct_Nb;
  const line = clean(
    [p.STREETNO, p.STREETDIR, p.STREETNAME, p.STREETSUF, p.STREETPOSTDIR].join(' '),
  );
  if (
    [
      ['St_Num', 'STREETNO'],
      ['St_Dir', 'STREETDIR'],
      ['St_Name', 'STREETNAME'],
      ['St_Type', 'STREETSUF'],
    ].some(([a, b]) => upper(point[a]) !== upper(p[b]))
  )
    throw Error('Situs components disagree');
  if (
    !account ||
    !clean(p.STREETNO) ||
    !clean(p.STREETNAME) ||
    clean(p.STREETALP) ||
    clean(point.Unit) ||
    clean(point.MH_Space) ||
    street(line) !== street(p.CONCATADDR1) ||
    street(line) !== street(point.ADDR_FULL)
  )
    throw Error('Incomplete or conflicting unit or street');
  const site = {
    country_code: 'US',
    state_code: 'CO',
    county_name: 'Adams',
    city_name: upper(p.LOCCITY) || null,
    postal_code: clean(p.LOCZIP) || null,
    plus_four_postal_code: null,
    street_number: clean(p.STREETNO),
    street_name: upper(p.STREETNAME),
    street_pre_directional_text: upper(p.STREETDIR) || null,
    street_post_directional_text: upper(p.STREETPOSTDIR) || null,
    street_suffix_type:
      clean(p.STREETSUF)
        .toLowerCase()
        .replace(/^./, (x) => x.toUpperCase()) || null,
    unit_identifier: null,
    route_number: null,
  };
  await entity('normalized_address', site, 'parcels', 'addresses');

  const property = {
    parcel_identifier: id,
    property_type: 'LandParcel',
    property_legal_description_text: clean(p.LEGAL) || null,
    subdivision: clean(p.SUBNAME) || null,
  };
  if (input.captures.request_identifier != null && input.captures.request_identifier !== id)
    throw Error('Request identifier mismatch');

  const legal = upper(p.LEGAL);
  const { x, y } = point.geometry;
  if (!(x >= -106 && x <= -103 && y >= 39 && y <= 41))
    throw Error('Expected Colorado address point');
  await entity(
    'location',
    {
      lot: legal.match(/\bLOT[: ]+([\w-]+)/)?.[1] ?? null,
      block: legal.match(/\bBL(?:OC)?K[: ]+([\w-]+)/)?.[1] ?? null,
      township: null,
      section: null,
      range: null,
      longitude: x,
      latitude: y,
    },
    'parcels',
    'addresses',
  );
  async function attachLocation() {
    await link('property_has_location', 'property', 'location');
    await link('property_has_address', 'property', 'normalized_address');
  }

  const base = 'https://www.adcotax.com/treasurer/treasurerweb/account.jsp';
  async function view(key) {
    const req = requests.get(key),
      q = req?.multiValueQueryString;
    if (
      req?.url !== base ||
      q?.account?.join() !== account ||
      (q.action?.join() ?? 'summary') !== key
    )
      throw Error('Tax request mismatch');
    const $ = cheerio.load(await readCapture(key));
    if (
      !$('a')
        .toArray()
        .some((a) => $(a).attr('href') === '../treasurerweb/account.jsp?account=' + account)
    )
      throw Error('Account mismatch');
    return $;
  }
  function fields($) {
    const result = {};
    $('.d-table-row').each((_, r) => {
      result[clean($(r).children('.label').text())] = clean($(r).find('fieldset').text());
    });
    return result;
  }
  function rows($) {
    return $('table.account tr')
      .toArray()
      .map((tr) =>
        $(tr)
          .children('td')
          .toArray()
          .map((td) => clean($(td).text())),
      )
      .filter((r) => r.length);
  }
  function number(v) {
    const s = clean(v).replace(/[$,]/g, '');
    if (!/^-?\d+(?:\.\d+)?$/.test(s)) throw Error('Invalid tax amount');
    return Number(s);
  }
  const summary = fields(await view('summary'));
  if (
    summary['Account Id'] !== account ||
    summary['Parcel Number'] !== id ||
    street(summary['Situs Address']) !== street(line + ' ' + (site.city_name || ''))
  )
    throw Error('Treasurer parcel or situs mismatch');
  const billing = await view('billing');
  if (fields(billing)['Account Number'] !== account) throw Error('Billing account mismatch');
  const bill = rows(billing);
  const totals = bill.find((r) => /^Taxes Billed \d{4}$/.test(r[0]));
  if (!totals) throw Error('Missing annual billing row');
  const year = Number(totals[0].slice(-4));
  if (
    !Number.isInteger(year) ||
    !clean(billing('h2').text()).includes('Tax Billed at ' + year + ' Rates')
  )
    throw Error('Unexpected bill year');
  const years = new Map();
  for (const [key, type, , value] of rows(await view('tx'))) {
    if (type !== 'Tax Charge') continue;
    const y = Number(key);
    if (!/^\d{4}$/.test(key) || years.has(y)) throw Error('Ambiguous annual tax charge');
    years.set(y, number(value));
  }
  if (years.has(year) && years.get(year) !== number(totals[4]))
    throw Error('Billing and annual charge disagree');
  years.set(year, number(totals[4]));
  const normal = bill.find((r) => r[0] === 'Total' && r[1] === 'Non-School');
  const school = bill.find((r) => r[0] === 'Total' && r[1] === 'School');
  if (!normal || !school) throw Error('Missing school or non-school totals');
  const detail = bill.filter((r) => r[1] === 'Non-School' && r[0] !== 'Total');
  const land = detail.filter((r) => /\bLAND\b/.test(r[0]));
  const buildings = detail.filter((r) => /SINGLE FAMILY RES|RESIDENTIAL IMPROV/.test(r[0]));
  const sum = (rs) => (rs.length ? rs.reduce((n, r) => n + number(r[2]), 0) : null);
  if (buildings.length === 1 && buildings[0][0] === 'SINGLE FAMILY RES') {
    property.property_type = 'SingleFamily';
    property.property_usage_type = 'Residential';
    property.build_status = 'Improved';
  }
  await entity('property', property, 'parcels', 'billing');
  await attachLocation();
  const agencies = bill.filter((r) => r.length === 5 && /^\d+$/.test(r[1]));
  let i = 0;
  for (const [tax_year, yearly_tax_amount] of years) {
    const current = tax_year === year;
    const tax = {
      tax_year,
      yearly_tax_amount,
      monthly_tax_amount: null,
      period_start_date: null,
      period_end_date: null,
      property_building_amount: null,
    };
    // The billed roll has two assessment bases. Preserve each separately.
    if (current)
      Object.assign(tax, {
        millage_rate: number(totals[3]),
        property_market_value_amount: number(normal[2]),
        property_land_amount: sum(land),
        property_building_amount: sum(buildings),
        property_assessed_value_amount: number(normal[3]),
        county_taxable_value_amount: number(normal[3]),
        school_taxable_value_amount: number(school[3]),
        city_taxable_value_amount: agencies.some(
          (r) => /^CITY OF /.test(r[0]) || r[0] === site.city_name,
        )
          ? number(normal[3])
          : undefined,
        special_district_taxable_value_amount: agencies.some((r) => /DISTRICT|METRO/.test(r[0]))
          ? number(normal[3])
          : undefined,
      });
    const name = current ? 'tax' : 'tax_' + ++i;
    await entity(name, tax, ...(current ? ['billing', 'summary', 'tx'] : ['tx']));
    await link('property_has_tax', 'property', name);
  }
  const municipal = agencies.findIndex((r) => /^CITY OF /.test(r[0]) || r[0] === site.city_name);
  for (const [index, [authority_name, authority_account_identifier, type]] of agencies.entries()) {
    const authority_category =
      type === 'School'
        ? 'School District'
        : /^CITY OF /.test(authority_name) || authority_name === site.city_name
          ? 'Municipal'
          : /LIBRARY/.test(authority_name)
            ? 'Library District'
            : /FIRE DISTRICT/.test(authority_name)
              ? 'Fire District'
              : /WATER/.test(authority_name)
                ? 'Water District'
                : /METRO/.test(authority_name)
                  ? 'Special District'
                  : null;
    const name = 'tax_authority_' + (index + 1);
    await entity(
      name,
      { authority_name, authority_account_identifier, authority_category },
      'billing',
    );
    // The group permits only one authority relationship. Prefer the municipality.
    if (index !== Math.max(0, municipal)) continue;
    await link('tax_has_authority', 'tax', name);
    await link('property_has_tax_authority', 'property', name);
  }
  await entity(
    'file',
    {
      name: 'Adams County tax billing ' + year,
      original_url: base + '?account=' + account + '&action=billing',
    },
    'billing',
  );
  await link('property_has_file', 'property', 'file');
  await link('tax_has_file', 'tax', 'file');
}
