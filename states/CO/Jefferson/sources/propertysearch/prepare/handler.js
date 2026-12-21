const service = 'https://propertysearch.jeffco.us/api/';
const clean = (s) =>
  String(s ?? '')
    .trim()
    .replace(/\s+/g, ' ');
function check(ok, why) {
  if (!ok) throw Error(why);
}
function site(street, cityZip, county = 'Jefferson') {
  const locality = /^([A-Z .'-]+),? ([A-Z]{2}) (\d{5})(?:-(\d{4}))?$/.exec(
    clean(cityZip).toUpperCase(),
  );
  const tokens = clean(street).toUpperCase().replace(/\./g, '').split(' ');
  const number = tokens.shift();
  check(locality && /^\d+[A-Z]?$/.test(number) && +number !== 0, 'Invalid property address');
  const missing =
    /\b(?:UNKNOWN|NONE|NULL|UNASSIGNED|UNAVAILABLE|NOT ASSIGNED|PENDING|NO NAME|NO NUMBER|UNNAMED|TBD|UNDETERMINED|VACANT|UNINCORPORATED|UNADDRESSED|NOT AVAILABLE|NO (?:SITUS|ADDRESS|STREET)|N\/?A)\b/;
  check(
    !/^0+[A-Z]?$/.test(number) &&
      !missing.test(tokens.join(' ')) &&
      !missing.test(locality[1]) &&
      !/^(00000|99999)$/.test(locality[3]) &&
      (!county || locality[2] === 'CO'),
    'Missing or placeholder situs',
  );
  const dir = /^(N|NE|E|SE|S|SW|W|NW)$/;
  const pre = tokens.length > 1 && dir.test(tokens[0]) ? tokens.shift() : null;
  const unitAt = tokens.findIndex((t) => /^(?:UNIT|APT|STE|SUITE|#.*)$/.test(t));
  const unit =
    unitAt < 0
      ? null
      : tokens
          .splice(unitAt)
          .join(' ')
          .replace(/^(?:(?:UNIT|APT|STE|SUITE) )?#?\s*/, '');
  const post = tokens.length > 1 && dir.test(tokens.at(-1)) ? tokens.pop() : null;
  const suffixes =
    'St Dr Ave Pl Blvd Pkwy Rd Cir Sq Ct Way Trl Ln Ter Hwy Loop Run Aly Pt Path Pass Pike Vw Cv Rdg Xing Grv Bnd Hts Gln Park'.split(
      ' ',
    );
  const suffix = tokens.length > 1 && suffixes.find((s) => s.toUpperCase() === tokens.at(-1));
  if (suffix) tokens.pop();
  check(
    tokens.length &&
      tokens.every((t) => /^[A-Z0-9'-]+$/.test(t)) &&
      /[A-Z]/.test(tokens.join(' ')) &&
      (unitAt < 0 || (/^[A-Z\d-]+$/.test(unit) && !missing.test(unit))) &&
      !tokens.some((t) => dir.test(t)) &&
      !tokens.slice(0, -1).some((t) => suffixes.some((s) => s.toUpperCase() === t)),
    'Ambiguous street or unit',
  );
  return {
    country_code: 'US',
    state_code: locality[2],
    county_name: county,
    city_name: locality[1],
    postal_code: locality[3],
    plus_four_postal_code: locality[4] || null,
    street_number: number,
    street_name: tokens.join(' '),
    street_pre_directional_text: pre,
    street_post_directional_text: post,
    street_suffix_type: suffix || null,
    unit_identifier: unit,
    route_number: null,
  };
}

// The seed's GIS PIN is called AIN by the assessor. The latter's numeric PIN
// and opaque public property key must agree on all subsequent requests.
async function collect(id, read) {
  check(
    typeof id === 'string' && /^\d{2}-\d{3}-\d{2}-\d{3}$/.test(id),
    'Expected a Jefferson parcel ID string',
  );
  const lookup = await read('index', service + 'ain', { ain: [id] });
  const row = lookup.items?.[0];
  check(
    lookup.success === true &&
      lookup.responseStatus === 200 &&
      lookup.uri === 'api/ain?ain=' + id &&
      lookup.totalCount === 1 &&
      lookup.filteredCount === 1 &&
      lookup.items.length === 1 &&
      row?.ain === id &&
      typeof row.pin === 'string' &&
      typeof row.uniquePropertyId === 'string' &&
      /^\d+$/.test(row.pin) &&
      /^[\w-]+$/.test(row.uniquePropertyId),
    'Ambiguous or missing parcel match',
  );
  const { pin, uniquePropertyId: key } = row;
  function verifyKeys(obj) {
    if (!obj || typeof obj !== 'object') return;
    check(
      (obj.uniquePropertyId == null || obj.uniquePropertyId === key) &&
        (obj.pin == null || obj.pin === pin) &&
        (obj.ain == null || obj.ain === id),
      'Conflicting parcel identifier',
    );
    for (const child of Object.values(obj)) verifyKeys(child);
  }
  async function api(name, path) {
    const data = await read(name, service + path);
    verifyKeys(data);
    check(data.success === true && data.responseStatus === 200, 'Invalid response for ' + name);
    return data;
  }
  function verify(p) {
    check(
      p?.ain === id &&
        p.pin === pin &&
        p.uniquePropertyId === key &&
        typeof p.propertyAddress === 'string' &&
        typeof row.city === 'string' &&
        clean(row.city) &&
        typeof row.postalCode === 'string' &&
        /^\d{5}(-\d{4})?$/.test(row.postalCode) &&
        (p.city == null || clean(p.city) === clean(row.city)) &&
        (p.postalCode == null || p.postalCode === row.postalCode) &&
        p.addressNumber === parseInt(clean(p.propertyAddress), 10) &&
        clean(p.propertyAddress) === clean(row.propertyAddress) &&
        clean(p.propertyCityStateZip) === clean(row.city) + ', CO ' + row.postalCode,
      'Parcel or situs conflict',
    );
    return p;
  }
  const card = verify((await api('card', 'property/' + key)).propertyDetails);
  const address = site(card.propertyAddress, card.propertyCityStateZip);
  function verifyHistory(h) {
    check(
      h?.ain === id &&
        h.pin === pin &&
        h.uniquePropertyId === key &&
        clean(h.propertyAddress) === clean(card.propertyAddress) &&
        clean(h.propertyCityStateZip).replace(/-\d{4}$/, '') ===
          clean(card.propertyCityStateZip).replace(/-\d{4}$/, ''),
      'History property conflict',
    );
  }
  async function list(name, type = name, param = key) {
    const rows = (await api(name, type + '/' + param))[type + 'DetailsList'];
    check(
      Array.isArray(rows) && rows.every((x) => x.pin === pin),
      'Detail PIN mismatch for ' + name,
    );
    return rows;
  }
  const legal = await list('legal', 'legalDescription');
  check(legal.length > 0, 'No legal description');
  const result = { id, card, address, legal };
  result.sales = await list('transfers', 'transfer');
  const documents = new Set();
  for (const sale of result.sales) {
    check(
      typeof sale.docNumber === 'string' &&
        clean(sale.docNumber) &&
        !documents.has(sale.docNumber) &&
        /^\d{4}-\d{2}-\d{2}T/.test(sale.docDate) &&
        Number.isFinite(Date.parse(sale.docDate)) &&
        new Date(sale.docDate.slice(0, 10)).toISOString().slice(0, 10) ===
          sale.docDate.slice(0, 10) &&
        (sale.consideration == null ||
          (Number.isFinite(sale.consideration) && sale.consideration >= 0)),
      'Invalid or duplicate transfer',
    );
    documents.add(sale.docNumber);
  }
  result.buildings = await list('buildings', 'inventoryImprovement');
  result.extras = await list('extras', 'inventoryExtraFeature');
  for (const [i, b] of result.buildings.entries()) {
    check(Number.isInteger(b.inventoryImprovementId), 'Missing inventory ID');
    for (const type of ['SubArea', 'StructuralUnit', 'StructuralArea']) {
      const items = await list(
        type.toLowerCase() + i,
        'improvement' + type,
        b.inventoryImprovementId,
      );
      check(
        items.every((x) => x.improvementNumber === b.improvementNumber),
        'Conflicting improvement numbers',
      );
      b[type] = items;
    }
  }
  result.values = await list('values', 'value');
  const year = (v) => Number(/^(\d{4}) payable \d{4}$/.exec(v.taxYear)?.[1]);
  check(
    result.values.length && result.values.every((v) => year(v) > 1900),
    'Invalid assessment roll',
  );
  for (const v of result.values) v.source = 'values';
  if (card.hasHistory) {
    const history = (await api('rolls', 'propertyHistory/' + key + '/0')).propertyHistoryDetails;
    verifyHistory(history);
    const years = new Set();
    for (const { value: y, name } of history.assessmentYears) {
      check(
        Number.isInteger(y) && y >= 1900 && name === String(y) && !years.has(y),
        'Invalid assessment year',
      );
      years.add(y);
      if (result.values.some((v) => year(v) === y)) continue;
      const source = 'value' + y;
      const values = await list(source, 'valueHistory', key + '/' + y);
      check(values.length === 1 && values.every((v) => year(v) === y), 'Assessment year mismatch');
      for (const v of values) result.values.push({ ...v, source });
    }
  }
  check(
    new Set(result.values.map(year)).size === result.values.length,
    'Duplicate assessment year',
  );
  for (const v of result.values) {
    check(v.taxYear === year(v) + ' payable ' + (year(v) + 1), 'Conflicting payable year');
    for (const kind of ['Actual', 'Assessed']) {
      const total = v['total' + kind];
      check(
        Number.isFinite(total) && total === v['land' + kind] + v['improvement' + kind],
        'Assessment components conflict',
      );
    }
  }
  // Authority names and combined levies are published by roll year. An
  // unpublished levy is shown as TBD, with zeroes in the detail rows.
  result.levies = [];
  const current = (await api('levies', 'authorityMillLevy/' + key)).authorityMillLevyDetailsList;
  for (const v of result.values) {
    const y = year(v);
    let source = 'levies',
      rates = current;
    if (!current.some((x) => x.taxYearText === v.taxYear)) {
      source = 'levy' + y;
      rates = (await api(source, 'authorityMillLevyHistory/' + key + '/' + y))
        .authorityMillLevyHistoryDetailsList;
    }
    const matching = rates.filter((x) => x.taxYearText === v.taxYear);
    check(
      matching.length === 1 && (source === 'levies' || rates.length === 1),
      'Levy year conflict',
    );
    for (const rate of matching) {
      const districts = rate.districtTaxYearDetailsList ?? rate.districtTaxYearHistoryDetailsList;
      if (y === Math.max(...result.values.map(year)))
        check(
          districts.some((x) => x.tagShortDescription === row.tagShortDescription),
          'District mismatch',
        );
      const authorities = districts.flatMap(
        (x) =>
          x.authorityMillLevyAuthorityDetailsList ?? x.authorityMillLevyAuthorityHistoryDetailsList,
      );
      if (rate.totalMillLevy !== 'TBD') {
        const sum = authorities.reduce((total, a) => total + a.millLevy, 0);
        check(
          /^\d+(?:\.\d+)?$/.test(rate.totalMillLevy) &&
            Math.abs(Number(rate.totalMillLevy) - sum) < 0.0001,
          'Conflicting mill levy total',
        );
      }
      result.levies.push({ year: y, source, mills: rate.totalMillLevy, authorities });
    }
  }
  return result;
}
async function acquireParcel({ input, tools, params = {} }) {
  check(!Object.keys(params).length, 'No extra parameters accepted');
  check(
    input &&
      typeof input === 'object' &&
      !Array.isArray(input) &&
      Object.keys(input).length === 1 &&
      Object.prototype.hasOwnProperty.call(input, 'parcel_id'),
    'Expected only parcel_id',
  );
  const id = input.parcel_id;
  await collect(id, async (name, url, query) => {
    const response = await tools.http.request({
      url,
      method: 'GET',
      multiValueQueryString: query || {},
    });
    check(response.status === 200, name + ' HTTP ' + response.status);
    const data = response.json();
    await tools.capture.save(name, response);
    return data;
  });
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
