const modules = {
  summary: '471',
  legal: '587',
  values: '606',
  net: '629',
  exemptions: '664',
  other: '667',
};
const columns = {
  legal: 'Description',
  values: 'EffectiveYear|valuation_comment|land_market_val|imp_val|TotalValue',
  net: 'TaxYear|SuppDescr|ValueAmount',
  exemptions:
    'TaxYear|ModifierDescr|ApplicationDate|ExperationYear|OverrideAmount|ModifierPercent|TotalValue|ExemptionValue|NetTaxableValue',
  other: 'TaxYear|ValueDesc|ValueAmount',
};
const clean = (x) => (typeof x === 'string' ? x.trim().toUpperCase().replace(/\s+/g, ' ') : '');
const placeholder =
  /\b(?:N\/?A|NONE|NULL|TBD|TBA|UNKNOWN|UNASSIGNED|UNAVAILABLE|UNDETERMINED|VACANT|UNNAMED|MULTIPLE|VARIOUS|TEST|TEMPORARY|REDACTED|PENDING|INVALID|NOT (?:ASSIGNED|AVAILABLE)|NO (?:ADDRESS|SITUS|STREET)|BOX|X{2,})\b/;
const suffix = {
  DR: 'Dr',
  ST: 'St',
  AVE: 'Ave',
  RD: 'Rd',
  WAY: 'Way',
  PL: 'Pl',
  LN: 'Ln',
  CT: 'Ct',
  CIR: 'Cir',
  LOOP: 'Loop',
  BLVD: 'Blvd',
  PLZ: 'Plz',
  TER: 'Ter',
  TRL: 'Trl',
  PKWY: 'Pkwy',
  PASS: 'Pass',
  PATH: 'Path',
  DRIVE: 'Dr',
  STREET: 'St',
  ROAD: 'Rd',
  AVENUE: 'Ave',
  COURT: 'Ct',
  LANE: 'Ln',
};
function site(line, city = null, zip = null, plus = null) {
  const x = clean(line);
  const m =
    /^([1-9]\d{0,5}) (.+?)(?: (?:APT|UNIT|SPACE|STE|SUITE|#) *([A-Z0-9]+(?:-[A-Z0-9]+)*))?$/.exec(x);
  if (
    !m ||
    placeholder.test(x) ||
    /^9{5,}$/.test(m[1]) ||
    /\b(?:APT|UNIT|SPACE|STE|SUITE|BLDG|LOT|PMB)\b/.test(m[2]) ||
    (m[3] && /^(?:0+|APT|UNIT|SPACE|STE|SUITE)$/.test(m[3]))
  )
    throw Error('Missing, multiple or ambiguous situs');
  const parts = m[2].split(' '),
    dir = /^(?:N|S|E|W|NE|NW|SE|SW)$/;
  const pre = parts.length > 2 && dir.test(parts[0]) ? parts.shift() : null;
  const post = parts.length > 2 && dir.test(parts.at(-1)) ? parts.pop() : null;
  const route = /^(?:US )?HWY ([1-9]\d*)$/.exec(parts.join(' '));
  const type = route ? null : suffix[parts.pop()];
  const name = parts.join(' ');
  if (
    (!route && !type) ||
    !/^[A-Z0-9][A-Z0-9 '.-]*$/.test(name) ||
    !/[A-Z]/.test(name) ||
    /\b(?:N|S|E|W|NE|NW|SE|SW)\b/.test(name)
  )
    throw Error('Unsupported street');
  return {
    street_number: m[1],
    street_name: name,
    street_pre_directional_text: pre,
    street_post_directional_text: post,
    street_suffix_type: type,
    route_number: route?.[1] ?? null,
    unit_identifier: m[3] ?? null,
    city_name: city,
    postal_code: zip,
    plus_four_postal_code: plus,
    state_code: 'ID',
    county_name: 'Canyon',
    country_code: 'US',
  };
}
const origin = 'https://id-canyon.publicaccessnow.com';
const pinPattern = /^(?!00000000)\d{8}[ A-Z]\d$/;
function account(pin) {
  if (typeof pin !== 'string' || !pinPattern.test(pin)) throw Error('Invalid Canyon PIN');
  return 'R' + pin.replace(' ', '0');
}
function pinFor(input, params) {
  const id = input?.parcel_id;
  if (
    typeof id !== 'string' ||
    Array.isArray(input) ||
    Object.keys(input).join() !== 'parcel_id' ||
    Object.keys(params ?? {}).length
  )
    throw Error('Expected only parcel_id as text');
  const pin = /^R\d{8}[0A-Z]\d$/.test(id) ? id.slice(1, 9) + (id[9] === '0' ? ' ' : id[9]) + id[10] : id;
  account(pin);
  return pin;
}
function request(name, pin) {
  const summary = name === 'summary';
  return {
    url:
      origin +
      '/API/' +
      (summary ? 'AccountSummary/AccountSummary' : 'DataDisplay/DataSources') +
      '/GetData',
    method: 'GET',
    headers: { ModuleId: modules[name], TabId: '39' },
    multiValueQueryString: summary ? { p: [pin] } : { p: [pin], itemsPerPage: ['500'], page: ['1'] },
  };
}
function parse(data, name, pin) {
  if (name === 'summary') {
    const fields = {};
    for (const g of data.summaryData)
      for (const c of g.columnData) {
        const key = c.name.text;
        if (Object.hasOwn(fields, key)) throw Error('Duplicate summary field');
        fields[key] = c.value.text;
      }
    if (fields['Parcel ID'] !== pin) throw Error('Canyon PIN conflict');
    site(fields['Property Address']);
    return fields;
  }
  const cols = data.headers.map((h) => h.column);
  const rows = data.groups.flatMap((g) => {
    if (g.groups?.length) throw Error('Unexpected nested data');
    return g.rows.map((r) => {
      const row = {};
      for (const c of r.values) {
        if (
          !cols.includes(c.column) ||
          Object.hasOwn(row, c.column) ||
          (c.isReplacedWithCustomValue &&
            !(name === 'exemptions' && c.column === 'ExperationYear' && c.value === 'No Expiration'))
        )
          throw Error('Unexpected or substituted cell');
        if (
          c.hyperlink &&
          /[?&]p=/.test(c.hyperlink) &&
          decodeURIComponent(c.hyperlink.split(/[?&]p=/)[1].split('&')[0]) !== pin
        )
          throw Error('Linked PIN mismatch');
        row[c.column] = c.value;
      }
      if (Object.keys(row).length !== cols.length) throw Error('Incomplete record');
      return row;
    });
  });
  if (rows.length !== data.totalItems || cols.join('|') !== columns[name])
    throw Error('Truncated or unexpected ' + name + ' table');
  return rows;
}
export async function fetch({ input, params, tools }) {
  const pin = pinFor(input, params);
  for (const name of Object.keys(modules)) {
    const res = await tools.http.request(request(name, pin));
    if (res.status !== 200) throw Error('Canyon Assessor ' + name + ' HTTP ' + res.status);
    const rows = parse(res.json(), name, pin);
    if (['transfers', 'values'].includes(name) && !rows.length) throw Error('No ' + name);
    await tools.capture.save(name, res);
  }
}
