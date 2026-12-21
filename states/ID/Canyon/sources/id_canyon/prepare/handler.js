// Report sections from id-canyon.publicaccessnow.com for a single parcel.
const reports = {
  c: (() => {
const modules = {
  summary: '471',
  legal: '587',
  transfers: '588',
  values: '606',
  land: '478',
  improvements: '477',
  commercial: '589',
  construction: '632',
  floors: '633',
  features: '611',
  additions: '609',
  rooms: '665',
};
const columns = {
  legal: 'Description',
  transfers: 'DocNum|pxfer_date|owner1|Grantee',
  values: 'EffectiveYear|valuation_comment|land_market_val|imp_val|TotalValue',
  land: 'Land Type|Acres|Appr Value',
  improvements: 'Bldg|Line|Code|Description|Year|Length|Width|Units|Unit Type',
  commercial: 'extension|Code|Description|Gross',
  construction: 'extension|Construction|Description|Code|Gross|Finished',
  floors: 'extension|Story|Description|Gross',
  features: 'Story|Attribute|Detail',
  additions: 'Code|Description|Size|Construction',
  rooms:
    'floor_key|construction_type_desc|lr_count|dr_count|gr_count|kit_count|den_count|br_count|full_bath|half_bath|other_rooms_count|base_area|finish_living_area',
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
function request(name, pin, building) {
  const summary = name === 'summary';
  return {
    url:
      origin +
      '/API/' +
      (summary ? 'AccountSummary/AccountSummary' : 'DataDisplay/DataSources') +
      '/GetData',
    method: 'GET',
    headers: { ModuleId: modules[name], TabId: building ? '105' : '39' },
    multiValueQueryString: summary
      ? { p: [pin] }
      : {
          p: [pin],
          itemsPerPage: ['500'],
          page: ['1'],
          ...(building ? { a: [''], e: [building] } : {}),
        },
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
          (c.isReplacedWithCustomValue && !['n/a', 'N/A', ''].includes(c.value))
        )
          throw Error('Unexpected or substituted cell');
        if (
          c.hyperlink &&
          /[?&]p=/.test(c.hyperlink) &&
          decodeURIComponent(c.hyperlink.split(/[?&]p=/)[1].split('&')[0]) !== pin
        )
          throw Error('Linked PIN mismatch');
        if (
          name === 'improvements' &&
          c.column === 'Bldg' &&
          c.hyperlink !==
            '/Assessor/PropertySearch/Detail/BuildingDetail.aspx?p=' + pin + '&a=&e=' + c.value
        )
          throw Error('Building link conflict');
        row[c.column] = c.isReplacedWithCustomValue ? null : c.value;
      }
      if (Object.keys(row).length !== cols.length) throw Error('Incomplete record');
      return row;
    });
  });
  if (rows.length !== data.totalItems || cols.join('|') !== columns[name])
    throw Error('Truncated or unexpected ' + name + ' table');
  return rows;
}

const detailNames = ['features', 'additions', 'rooms'];
function buildings(rows) {
  const ids = [...new Set(rows.map((r) => r.Bldg))];
  if (ids.some((id) => typeof id !== 'string' || !/^R[0-9]{2}$/.test(id)))
    throw Error('Unsupported building identifier');
  return ids;
}

async function acquireParcel({ input, params, tools }) {
  const pin = pinFor(input, params);
  async function capture(name, building) {
    const res = await tools.http.request(request(name, pin, building));
    if (res.status !== 200) throw Error('Canyon Assessor ' + name + ' HTTP ' + res.status);
    const rows = parse(res.json(), name, pin);
    await tools.capture.save(building ? name + '-' + building.toLowerCase() : name, res);
    return rows;
  }
  let ids = [];
  for (const name of Object.keys(modules)) {
    if (detailNames.includes(name)) continue;
    const rows = await capture(name);
    if (name === 'improvements') ids = buildings(rows);
  }
  for (const id of ids) for (const name of detailNames) await capture(name, id);
}

// Direct CSV selectors remain strings, including padding and leading zeroes.
async function fetch(context) {
  const row = context.input
  const keys = row && typeof row === 'object' && !Array.isArray(row) ? Object.keys(row) : []
  if (keys.length !== 1 || !['request_identifier', 'parcel_id'].includes(keys[0]) ||
      typeof row[keys[0]] !== 'string' || !row[keys[0]].trim()) {
    throw Error('INVALID_PARCEL_SELECTOR')
  }
  return acquireParcel({ ...context, input: { parcel_id: row[keys[0]] } })
}
    return fetch
  })(),
  t: (() => {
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
async function acquireParcel({ input, params, tools }) {
  const pin = pinFor(input, params);
  for (const name of Object.keys(modules)) {
    const res = await tools.http.request(request(name, pin));
    if (res.status !== 200) throw Error('Canyon Assessor ' + name + ' HTTP ' + res.status);
    const rows = parse(res.json(), name, pin);
    if (['transfers', 'values'].includes(name) && !rows.length) throw Error('No ' + name);
    await tools.capture.save(name, res);
  }
}

// Direct CSV selectors remain strings, including padding and leading zeroes.
async function fetch(context) {
  const row = context.input
  const keys = row && typeof row === 'object' && !Array.isArray(row) ? Object.keys(row) : []
  if (keys.length !== 1 || !['request_identifier', 'parcel_id'].includes(keys[0]) ||
      typeof row[keys[0]] !== 'string' || !row[keys[0]].trim()) {
    throw Error('INVALID_PARCEL_SELECTOR')
  }
  return acquireParcel({ ...context, input: { parcel_id: row[keys[0]] } })
}
    return fetch
  })()
}

// A single portal lookup per selector. Identical read requests share a response
// only within this fetch. Include the full query, headers and body in the key.
export async function fetch(context) {
  const cache = new Map()
  const evidence = []
  const http = {}
  for (const method of ['get', 'request']) {
    http[method] = async (...args) => {
      const key = JSON.stringify([method, args])
      if (!cache.has(key)) cache.set(key, context.tools.http[method](...args))
      return cache.get(key)
    }
  }
  for (const [section, read] of Object.entries(reports)) {
    const names = new Set()
    const capture = {
      async save(name, response) {
        if (names.has(name)) throw Error('DUPLICATE_CAPTURE')
        names.add(name)
        const existing = evidence.find(e => e.response === response && e.name === name)
        if (existing) existing.sections += section
        else evidence.push({ sections: section, name, response })
      }
    }
    await read({ ...context, tools: { ...context.tools, http, capture } })
    if (!names.size) throw Error('EMPTY_REPORT')
  }
  for (const { sections, name, response } of evidence) {
    await context.tools.capture.save(sections + '-' + name, response)
  }
}
