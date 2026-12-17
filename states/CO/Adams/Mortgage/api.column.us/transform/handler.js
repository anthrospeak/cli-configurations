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

  // The assessor lists individuals surname first. Preserve an explicit suffix
  // and keep ambiguous composites out of the person index.
  const parties = new Map();
  async function party(raw, source, company = false) {
    const name = upper(raw)
      .replace(/,? ATTN\b.*$/, '')
      .replace(/ AND$/, '');
    if (!name) return;
    const org = company || /\b(?:INC|LLC|LP|BANK|CORP|CORPORATION|LTD|ASSOCIATION)\b/.test(name);
    const type = org ? 'company' : 'person';
    let value;
    if (org) value = { name, sunbiz_document_number: null };
    else {
      if (
        !/^[A-Z]+(?: [A-Z]+){1,4}$/.test(name) ||
        /\b(?:AND|TRUST|ESTATE|ET AL|TRUSTEE|UNKNOWN)\b/.test(name)
      )
        return;
      const tokens = name.split(' ');
      const suffix = { JR: 'Jr.', SR: 'Sr.', II: 'II', III: 'III', IV: 'IV' }[
        tokens[tokens.length - 1]
      ];
      if (suffix) tokens.pop();
      if (tokens.length < 2) return;
      const [last_name, first_name, ...middle] = tokens.map((s) => s[0] + s.slice(1).toLowerCase());
      value = {
        first_name,
        last_name,
        middle_name: middle.join(' ') || null,
        suffix_name: suffix ?? null,
        prefix_name: null,
        birth_date: null,
        us_citizenship_status: null,
        veteran_status: null,
      };
    }
    if (!parties.has(name)) {
      const key = type + '_' + (parties.size + 1);
      await entity(key, value, source);
      parties.set(name, { type, key, sources: new Set([source]) });
    }
    const result = parties.get(name);
    if (!result.sources.has(source)) {
      await link(
        type + '_has_source_http_request',
        result.key,
        'source_http_request_' + source.replace(/-/g, '_'),
      );
      result.sources.add(source);
    }
    return result;
  }

  // Use the Public Trustee's published combined notice. The sale number is
  // not the recorder reception. Other reception numbers often cite plats.
  const req = requests.get('notices');
  const q = req?.json?.search;
  if (req?.url !== 'https://api.column.us/v1/column/default/search/public-notices' || !q)
    throw Error('Missing notice selection');
  const data = JSON.parse(await readCapture('notices'));
  if (!data.success || data.page.total_results !== data.results.length || !data.results.length)
    throw Error('Incomplete notice results');
  const legal = upper(p.LEGAL);
  function plat(text) {
    return [
      text.match(/\bLOT[: ]+([\w-]+)/)?.[1],
      text.match(/\bBL(?:OC)?K[: ]+([\w-]+)/)?.[1],
      text.match(/\b(?:FILING|FLG)\s+(?:NO\.?\s*)?(\d+)/)?.[1],
    ];
  }
  function parse(row) {
    const t = upper(row.text).replace(/[‑–]/g, '-');
    const file = t.match(/FORECLOSURE SALE NO\. (A\d{9})\b/)?.[1];
    const terms = t.match(
      /ORIGINAL GRANTOR\(S\) (.+?) ORIGINAL BENEFICIARY\(IES\) (.+?) CURRENT HOLDER OF EVIDENCE OF DEBT (.+?) DATE OF DEED OF TRUST ([A-Z]+ \d+, \d{4}) COUNTY OF RECORDING ADAMS RECORDING DATE OF DEED OF TRUST ([A-Z]+ \d+, \d{4}) RECORDING INFORMATION \(RECEPTION NO\. AND\/OR BOOK\/PAGE NO\.\) (\d{13}|[A-Z]\d{6,9}) ORIGINAL PRINCIPAL AMOUNT \$([\d,]+\.\d\d) OUTSTANDING PRINCIPAL BALANCE/,
    );
    if (
      row.state !== 'Colorado' ||
      row.county !== 'Adams' ||
      row.noticetype !== 'Foreclosure Sale' ||
      row.newspapername !== 'Northglenn-Thornton Sentinel' ||
      !file ||
      !t.includes('PUBLIC TRUSTEE') ||
      !terms ||
      t.split('FORECLOSURE SALE NO.').length !== 2
    )
      throw Error('Expected a single Adams trust deed notice');
    const [, grantors, beneficiary, holder, date, recorded, instrument, amount] = terms;
    if (q !== instrument && q !== file && q !== [p.STREETNO, p.STREETNAME].join(' '))
      throw Error('Unrelated instrument');
    const selection = input.captures.request_identifier;
    if (selection != null && selection !== id && selection !== instrument)
      throw Error('Instrument mismatch');
    const common = t.match(
      /PURPORTED COMMON ADDRESS: ([^,]+), ([A-Z ]+), CO (\d{5})(?:-\d{4})?\. THE PROPERTY DESCRIBED/,
    );
    if (
      !common ||
      street(common[1]) !== street(line) ||
      common[2] !== site.city_name ||
      (site.postal_code && common[3] !== site.postal_code)
    )
      throw Error('Notice situs mismatch');
    const desc = t.match(/MAY NOT BE A FIRST LIEN\. (.+?) PURPORTED COMMON ADDRESS:/)?.[1];
    const sub = upper(p.SUBNAME).split(/\s+(?:SUBDIVISION|SUBD|FILING|FLG)\b/)[0];
    if (
      !desc ||
      !sub ||
      !(' ' + desc.replace(/,/g, ' ') + ' ').includes(' ' + sub + ' ') ||
      !plat(legal)[0] ||
      plat(legal).some((v, i) => v !== plat(desc)[i]) ||
      /\b(?:UNITS?|LOTS|BLOCKS|PARCELS)\b/.test(desc)
    )
      throw Error('Collateral legal description mismatch');
    const identifiers = [
      ...desc.matchAll(/\b(?:APN|PARCEL(?: ID| NUMBER| NO\.?)?)\s*[#:\s]+([\d-]+)/g),
    ];
    if (
      (/\b(?:APN|PARCEL)\b/.test(desc) && identifiers.length !== 1) ||
      identifiers.some((m) => m[1].replace(/-/g, '') !== id)
    )
      throw Error('Notice parcel mismatch');
    const recordedTime = Date.parse(recorded + ' UTC'),
      signedTime = Date.parse(date + ' UTC');
    if (!Number.isFinite(recordedTime) || !Number.isFinite(signedTime))
      throw Error('Invalid deed dates');
    const recording_date = new Date(recordedTime).toISOString().slice(0, 10);
    if (signedTime > recordedTime) throw Error('Inconsistent trust deed dates');
    return { file, grantors, beneficiary, holder, date, recording_date, instrument, amount, desc };
  }
  const [notice, ...copies] = data.results.map(parse);
  if (copies.some((n) => JSON.stringify(n) !== JSON.stringify(notice)))
    throw Error('Conflicting or multiple notices');
  const { grantors, beneficiary, holder, recording_date, instrument, amount } = notice;
  if (
    (input.instrument_number != null && input.instrument_number !== instrument) ||
    (input.trustee_number != null && input.trustee_number !== notice.file)
  )
    throw Error('Unexpected trustee or instrument number');
  const lender = beneficiary
    .match(/AS NOMINEE FOR (.+?)(?:,? ITS SUCCESSORS AND ASSIGNS)?$/)?.[1]
    ?.replace(/, AN? [A-Z ]+ CORPORATION$/, '');
  const nominee = beneficiary.match(/^(MORTGAGE ELECTRONIC REGISTRATION SYSTEMS,? INC\.)/)?.[1];
  await entity('parcel', { parcel_identifier: id }, 'parcels', 'addresses');
  await entity('deed', { deed_type: 'Deed of Trust', instrument_number: instrument }, 'notices');
  // A deed date does not establish note execution or funding. Grantors may
  // include non-borrowers. No balance, status or priority inferred.
  await entity(
    'loan',
    {
      loan_identifier: '08001:' + instrument,
      recording_date,
      loan_amount: Number(amount.replace(/,/g, '')),
      lender_name: lender || holder,
      borrower_count: null,
      condominium_rider_indicator: null,
      end_date: null,
      interest_rate_type: null,
      lien_priority_type: null,
      loan_closing_date: null,
      loan_purpose_type: null,
      loan_term_months: null,
      mers_mortgage_identification_number: null,
      mortgage_type: null,
      note_amount: null,
      note_date: null,
      note_rate_percent: null,
      occupancy: null,
      planned_unit_development_rider_indicator: null,
      prepayment_penalty_indicator: null,
      property_address_as_written: null,
      trustee_name: null,
    },
    'notices',
  );
  await link('loan_has_address', 'loan', 'normalized_address');
  await link('loan_has_deed', 'loan', 'deed');
  await link('parcel_has_loan', 'parcel', 'loan');
  for (const name of new Set([nominee, lender, holder].filter(Boolean))) {
    if (!/\b(?:INC|LLC|BANK|CORP|CORPORATION|ASSOCIATION|CREDIT UNION)\b/.test(name)) continue;
    const x = await party(name, 'notices', true);
    await link('company_has_loan', x.key, 'loan');
  }
  const sorted = (v) => upper(v).replace(/\./g, '').split(' ').sort().join(' ');
  for (const owner of [p.OWNERNAME1, p.OWNERNAME2]) {
    const name = upper(owner).replace(/ AND$/, '');
    if (!name || !grantors.split(' AND ').some((g) => sorted(g) === sorted(name))) continue;
    const x = await party(name, 'parcels');
    if (!x) continue;
    await link(x.type + '_has_source_http_request', x.key, 'source_http_request_notices');
    await link(x.type + '_has_loan', x.key, 'loan');
  }
}
