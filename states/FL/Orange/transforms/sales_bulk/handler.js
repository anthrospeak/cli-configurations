const url =
  'https://vgispublic.ocpafl.org/server/rest/services/DynamicForJs/SALES/MapServer/2/query';
const fields =
  'OBJECTID,PARCEL,INSTR_NUM,SALES_ID,SALE_DATE,SALE_AMT,SYEAR,DEED_CODE,DEED_DESCERITION,VAC_IMPR_CODE,SALE_TYPE,BLDG_NUM,SITUS,ZIP_CODE,ZIP_CITY';
const key = /^\d{6}[A-Z0-9]{9}$/;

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
    return { reason: 'INVALID_STREET_OR_UNIT' };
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

// Epoch milliseconds represent Eastern local midnight. Since 2022 the
// first midnight after the March/November Sunday is the first new offset.
function calendar(r, cutoff) {
  if (!Number.isSafeInteger(r.SALE_DATE)) return null;
  const d = new Date(r.SALE_DATE);
  const y = d.getUTCFullYear();
  if (String(y) !== r.SYEAR || y < 2022 || y > 2099) return null;
  const afterSunday = (m, n) =>
    Date.UTC(y, m, n + ((7 - new Date(Date.UTC(y, m, n)).getUTCDay()) % 7) + 1);
  const dst = r.SALE_DATE >= afterSunday(2, 8) && r.SALE_DATE < afterSunday(10, 1);
  if (r.SALE_DATE % 86400000 !== (dst ? 4 : 5) * 3600000) return null;
  const date = d.toISOString().slice(0, 10);
  return date < cutoff ? date : null;
}
export async function handler({
  input,
  readCapture,
  writeJson,
  writeRelationship,
  skip,
  reject,
  map,
}) {
  const id = input.captures.request_identifier;
  const captures = input.captures.captures;
  if (typeof id !== 'string' || !key.test(id) || !captures.length)
    return reject('MISSING_PARCEL_SALES');
  const rows = [],
    instruments = new Set(),
    sales = new Set();
  let base = null;
  for (const [i, c] of captures.entries()) {
    const q = c.request?.multiValueQueryString;
    const opts = {
      orderByFields: 'OBJECTID ASC',
      resultRecordCount: '1000',
      outFields: fields,
      returnGeometry: 'false',
      f: 'json',
    };
    if (
      c.name !== 'sale-' + i ||
      !input.capture_documents?.[c.name] ||
      c.request?.url !== url ||
      c.request.method !== 'GET' ||
      c.provenance?.source_id !== 'sales_pages' ||
      c.provenance.kind !== 'extract' ||
      Object.keys(q || {}).length !== 6 ||
      !Array.isArray(q.where) ||
      q.where.length !== 1 ||
      Object.entries(opts).some(
        ([k, v]) => !Array.isArray(q[k]) || q[k].length !== 1 || q[k][0] !== v,
      )
    )
      return reject('INVALID_SALES_CAPTURE');
    const match =
      /^(SALE_DATE >= DATE '2022-01-01' AND SALE_DATE < DATE '(\d{4}-\d\d-\d\d)'( AND PARCEL IN \('\d{6}[A-Z0-9]{9}'(?:,'\d{6}[A-Z0-9]{9}'){0,24}\))?)(?: AND OBJECTID > ([1-9]\d*))?$/.exec(
        q.where[0],
      );
    if (!match || (match[3] && !match[3].includes("'" + id + "'")) || (base && base !== match[1]))
      return reject('INVALID_SALES_QUERY');
    base = match[1];
    const r = JSON.parse(await readCapture(c.name));
    const date = calendar(r, match[2]);
    if (
      r.PARCEL !== id ||
      !Number.isSafeInteger(r.OBJECTID) ||
      r.OBJECTID <= Number(match[4] || 0) ||
      typeof r.INSTR_NUM !== 'string' ||
      !/^\d{11}$/.test(r.INSTR_NUM) ||
      instruments.has(r.INSTR_NUM) ||
      !Number.isSafeInteger(r.SALES_ID) ||
      sales.has(r.SALES_ID) ||
      !date ||
      (i && rows[i - 1].date <= date)
    )
      return reject('CONFLICTING_TRANSFER');
    instruments.add(r.INSTR_NUM);
    sales.add(r.SALES_ID);
    if (
      !(
        (r.DEED_CODE === 'WD' && r.DEED_DESCERITION === 'WARRANTY DEED') ||
        (r.DEED_CODE === 'SW' && r.DEED_DESCERITION === 'SPECIAL WARRANTY DEED')
      ) ||
      !Number.isSafeInteger(r.SALE_AMT) ||
      r.SALE_AMT < 0
    )
      return reject('UNSUPPORTED_AMOUNT_OR_DEED');
    if (
      r.BLDG_NUM !== 1 ||
      typeof r.SITUS !== 'string' ||
      typeof r.ZIP_CITY !== 'string' ||
      typeof r.ZIP_CODE !== 'string' ||
      !/^3[24]\d{3}$/.test(r.ZIP_CODE) ||
      !/^[A-Z][A-Z .'-]+$/.test(r.ZIP_CITY) ||
      /\b(?:UNINCORPORATED|UNKNOWN|CONFIDENTIAL|UNASSIGNED|NONE|TBD|VACANT|REDACTED|MULTIPLE|UNIT|APT|STE|SUITE|BLDG)\b|#/.test(
        r.SITUS + ' ' + r.ZIP_CITY,
      ) ||
      (i && ['SITUS', 'ZIP_CITY', 'ZIP_CODE'].some((k) => r[k] !== rows[0].r[k]))
    )
      return skip('AMBIGUOUS_SITUS');
    rows.push({ date, r, c });
  }
  const site = rows[0].r;
  if (site.SALE_TYPE !== 'SINGLE FAMILY RESIDENTIAL' || site.VAC_IMPR_CODE !== 'I')
    return skip('UNSUPPORTED_PROPERTY');
  const situs = address(site.SITUS, site.ZIP_CITY, site.ZIP_CODE);
  if (situs.reason) return skip('INVALID_SITUS');
  const link = (type, from, to, n = '') => writeRelationship({ type, from, to, name: type + n });
  await writeJson('property', {
    parcel_identifier: id,
    property_type: 'Building',
    property_legal_description_text: null,
  });
  await writeJson('location', {
    range: id.slice(0, 2),
    township: id.slice(2, 4),
    section: id.slice(4, 6),
    block: null,
    lot: null,
  });
  await writeJson('normalized_address', situs);
  await link('property_has_address', 'property', 'normalized_address');
  await link('property_has_location', 'property', 'location');
  const q = captures[0].request.multiValueQueryString;
  const original_url =
    url +
    '?' +
    Object.entries(q)
      .map(
        ([k, v]) =>
          k +
          '=' +
          encodeURIComponent(v[0])
            .replaceAll("'", '%27')
            .replaceAll('(', '%28')
            .replaceAll(')', '%29'),
      )
      .join('&');
  await writeJson('file', { name: 'Orange County Property Appraiser All Sales', original_url });
  await link('property_has_file', 'property', 'file');
  const requests = new Map();
  for (const [i, { date, r, c }] of rows.entries()) {
    const where = c.request.multiValueQueryString.where[0];
    if (!requests.has(where)) {
      const source = 'source_http_request_' + i;
      requests.set(where, source);
      await writeJson(source, c.request);
      await link('property_has_source_http_request', 'property', source, '_' + i);
    }
    const source = requests.get(where);
    await link(
      'source_http_request_has_source_document',
      source,
      input.capture_documents[c.name],
      '_' + i,
    );
    const sale = 'sales_history_' + i;
    const value = { ownership_transfer_date: date };
    if (r.SALE_AMT > 0) value.purchase_price_amount = r.SALE_AMT;
    await writeJson(sale, value);
    await link('sales_history_has_source_http_request', sale, source, '_' + i);
    map(c.name, ['SALE_DATE'], { entity: sale, field: 'ownership_transfer_date' });
    if (r.SALE_AMT > 0) map(c.name, ['SALE_AMT'], { entity: sale, field: 'purchase_price_amount' });
    if (!i) {
      await link('property_has_sales_history', 'property', sale);
      await link('sales_history_has_file', sale, 'file');
    }
  }
}
