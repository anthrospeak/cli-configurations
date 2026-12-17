const clean = (s) =>
  String(s ?? '')
    .trim()
    .replace(/\s+/g, ' ')
    .toUpperCase();
function suffix(text) {
  const value = clean(text);
  const result =
    'Blvd Pike Vw Cv Hwy Est Ave Rdg Cir Trl Way Aly Pkwy Cmn Dr Pt Hts Rd Ter Bnd Cres St Ln Park Gdns Gln Pl Path Vis Run Xing Pass Mnr Sq Ct Loop Grv'
      .split(' ')
      .find((s) => s.toUpperCase() === value);
  if (value && !result) throw Error('Unrecognized street suffix');
  return result ?? null;
}
export async function handler({
  input,
  readCapture,
  readCaptureBytes,
  writeJson,
  writeRelationship,
}) {
  const captures = input.captures.captures;
  const requests = {};
  let serial = 0;
  for (const capture of captures) {
    const key = 'source_http_request_' + ++serial;
    requests[capture.name] = key;
    await writeJson(key, capture.request);
  }
  async function link(type, from, to) {
    await writeRelationship({ type, from, to, name: 'rel_' + ++serial });
  }
  async function add(type, name, data, ...sources) {
    await writeJson(name, data);
    for (const key of sources) await link(type + '_has_source_http_request', name, requests[key]);
  }
  async function layer(name, path, field) {
    const req = captures.find((c) => c.name === name)?.request;
    const data = JSON.parse(await readCapture(name));
    const rows = data.features?.map((f) => f.attributes);
    if (
      !rows?.length ||
      data.error ||
      data.exceededTransferLimit ||
      req?.url !==
        'https://services.arcgis.com/ewjSqmSyHJnkfBLL/ArcGIS/rest/services/' + path + '/query' ||
      req.multiValueQueryString?.where?.length !== 1 ||
      rows.some((r) => req.multiValueQueryString.where[0] !== field + "='" + r[field] + "'")
    )
      throw Error('Invalid or incomplete ' + name + ' selection');
    return rows;
  }
  const parcels = await layer('parcel', 'Parcels_open_data/FeatureServer/0', 'PARCEL');
  const accounts = await layer('account', 'Account_Point_open_data/FeatureServer/0', 'PARCELNO');
  const [p] = parcels,
    [a] = accounts,
    id = p.PARCEL;
  const street = clean([p.STREETNO, p.STREETDIR, p.STREETNAME, p.STREETSUF].join(' '));
  if (
    parcels.length !== 1 ||
    accounts.length !== 1 ||
    typeof id !== 'string' ||
    !/^\d{12}$/.test(id) ||
    [input.parcel?.parcel_identifier, input.captures.request_identifier, input.parcel_id].some(
      (x) => x != null && x !== id,
    ) ||
    a.PARCELNO !== id ||
    a.ACCOUNTNO !== p.ACCOUNTNO ||
    clean(a.PROPERTYADDRESS) !== street ||
    clean(a.PROPERTYCITY) !== clean(p.LOCCITY) ||
    clean(p.SITUS) !== street + ' ' + clean(p.LOCCITY) ||
    clean(p.STREETALP) ||
    clean(p.MHSPACE) ||
    clean(p.AddressPre) ||
    clean(a.LOT) !== clean(p.LOT) ||
    (clean(a.BLOCK) || 'NONE') !== (clean(p.BLOCK) || 'NONE')
  )
    throw Error('Parcel, account or situs mismatch');
  const address = {
    country_code: 'US',
    state_code: 'CO',
    county_name: 'Weld',
    city_name: clean(p.LOCCITY),
    street_number: clean(p.STREETNO),
    street_pre_directional_text: clean(p.STREETDIR) || null,
    street_name: clean(p.STREETNAME),
    street_suffix_type: suffix(p.STREETSUF),
    street_post_directional_text: null,
    unit_identifier: null,
    route_number: null,
    postal_code: null,
    plus_four_postal_code: null,
  };
  // A mailing ZIP applies only when the entire mailing street and city equal the situs.
  if (
    clean(p.ADDRESS1) === street &&
    !clean(p.ADDRESS2) &&
    clean(p.CITY) === address.city_name &&
    p.STATE === 'CO' &&
    /^\d{5}(\d{4})?$/.test(p.ZIPCODE)
  ) {
    address.postal_code = p.ZIPCODE.slice(0, 5);
    address.plus_four_postal_code = p.ZIPCODE.slice(5) || null;
  }
  await add('normalized_address', 'normalized_address', address, 'parcel', 'account');
  // The trustee emits text PDFs with direct-length zlib page streams. Decode
  // those streams only, skipping JPEGs, drawing images and embedded fonts.
  // The transform runtime has no node:zlib. RFC 1950/1951 decoder with bounds.
  function inflate(bytes) {
    if (
      (bytes[0] & 15) !== 8 ||
      bytes[0] > 120 ||
      bytes[1] & 32 ||
      (bytes[0] * 256 + bytes[1]) % 31
    )
      throw Error('Bad zlib header');
    let pos = 16;
    function bits(n) {
      if (pos + n > (bytes.length - 4) * 8) throw Error('Truncated page');
      const i = pos >> 3,
        offset = pos & 7;
      pos += n;
      return ((bytes[i] | (bytes[i + 1] << 8) | (bytes[i + 2] << 16)) >>> offset) & ((1 << n) - 1);
    }
    function tree(lengths) {
      const codes = [];
      let code = 0;
      for (let len = 1; len <= 15; len++) {
        const table = [];
        lengths.forEach((v, i) => {
          if (v === len) table[code++] = i;
        });
        codes[len] = table;
        code *= 2;
      }
      return () => {
        let n = 0;
        for (let i = 1; i <= 15; i++) {
          n = n * 2 + bits(1);
          if (codes[i][n] !== undefined) return codes[i][n];
        }
        throw Error('Invalid PDF Huffman code');
      };
    }
    const out = [];
    function append(c) {
      if (out.length >= 2000000 || c === undefined)
        throw Error('Invalid or oversized trustee page');
      out.push(c);
    }
    let final;
    do {
      final = bits(1);
      const type = bits(2);
      if (type === 3) throw Error('Reserved block type');
      if (!type) {
        pos = (pos + 7) & ~7;
        let n = bits(16);
        if (bits(16) !== 65535 - n) throw Error('Stored block length');
        while (n--) append(bits(8));
        continue;
      }
      let literal, distance;
      if (type === 1) {
        literal = tree(
          Array.from({ length: 288 }, (_, i) => (i < 144 ? 8 : i < 256 ? 9 : i < 280 ? 7 : 8)),
        );
        distance = tree(Array(32).fill(5));
      } else {
        const nl = bits(5) + 257,
          nd = bits(5) + 1,
          nc = bits(4) + 4;
        const sizes = [];
        for (const i of [16, 17, 18, 0, 8, 7, 9, 6, 10, 5, 11, 4, 12, 3, 13, 2, 14, 1, 15].slice(
          0,
          nc,
        ))
          sizes[i] = bits(3);
        const symbol = tree(sizes),
          lengths = [];
        while (lengths.length < nl + nd) {
          const k = symbol();
          if (k < 16) lengths.push(k);
          else {
            const n = k === 16 ? 3 + bits(2) : k === 17 ? 3 + bits(3) : 11 + bits(7);
            for (let i = 0; i < n; i++) lengths.push(k === 16 ? lengths[lengths.length - 1] : 0);
          }
        }
        literal = tree(lengths.slice(0, nl));
        distance = tree(lengths.slice(nl));
      }
      for (;;) {
        const k = literal();
        if (k === 256) break;
        if (k < 256) {
          append(k);
          continue;
        }
        if (k > 285) throw Error('Invalid length');
        const size =
          [
            3, 4, 5, 6, 7, 8, 9, 10, 11, 13, 15, 17, 19, 23, 27, 31, 35, 43, 51, 59, 67, 83, 99,
            115, 131, 163, 195, 227, 258,
          ][k - 257] + bits(k === 285 ? 0 : Math.max(0, ((k - 257) >> 2) - 1));
        const d = distance(),
          extra = (d >> 1) - 1;
        const back = d < 4 ? d + 1 : 1 + ((2 + (d & 1)) << extra) + bits(extra);
        for (let i = 0; i < size; i++) append(out[out.length - back]);
      }
    } while (!final);
    let a = 1,
      b = 0;
    for (const c of out) {
      a = (a + c) % 65521;
      b = (b + a) % 65521;
    }
    if (bytes.slice(-4).reduce((n, c) => n * 256 + c, 0) !== b * 65536 + a)
      throw Error('Page checksum failed');
    return binary(out);
  }

  function binary(bytes) {
    let s = '';
    for (let i = 0; i < bytes.length; i += 4096)
      s += String.fromCharCode(...bytes.slice(i, i + 4096));
    return s;
  }

  // Weld publishes tagged, text-based NED reports. Each page has three
  // subset fonts. Resolve the page's own ToUnicode maps from object streams
  // so the extraction does not depend on particular letter or object IDs.
  function notices(bytes) {
    const raw = binary(bytes);
    const objects = new Map(),
      pages = [];
    for (const match of raw.matchAll(/(\d+) 0 obj\s*<<([^>]+)>>\s*stream\r?\n/g)) {
      const [head, key, dict] = match;
      if (!dict.includes('/FlateDecode') || /\/Length1|\/Subtype\s*\/Image/.test(dict)) continue;
      const length = Number(dict.match(/\/Length\s+(\d+)/)?.[1]),
        start = match.index + head.length;
      if (!length || length > 2000000) throw Error('Unsupported trustee stream');
      const text = inflate(bytes.slice(start, start + length));
      if (dict.includes('/ObjStm')) {
        const first = Number(dict.match(/\/First\s+(\d+)/)?.[1]);
        const index = text.slice(0, first).trim().split(/\s+/);
        for (let i = 0; i < index.length; i += 2) {
          const value = text.slice(
            first + Number(index[i + 1]),
            index[i + 3] ? first + Number(index[i + 3]) : undefined,
          );
          objects.set(index[i], value);
          if (/\/Type\s*\/Page\b/.test(value)) pages.push(value);
        }
      } else objects.set(key, text);
    }
    if (!pages.length) throw Error('No trustee pages');
    const visited = new Set();
    return pages.flatMap((page) => {
      const maps = {};
      for (const [, font, key] of page.matchAll(/\/(TT\d+) (\d+) 0 R/g)) {
        const cmap = objects.get(objects.get(key)?.match(/\/ToUnicode (\d+) 0 R/)?.[1]);
        if (!cmap || !cmap.includes('beginbfchar') || cmap.includes('beginbfrange'))
          throw Error('Unsupported trustee font');
        const map = {};
        for (const [, code, unicode] of cmap.matchAll(/<([\dA-F]{2})>\s*<([\dA-F]{4})>/gi))
          map[parseInt(code, 16)] = String.fromCharCode(parseInt(unicode, 16));
        maps[font] = map;
      }
      const stream = objects.get(page.match(/\/Contents (\d+) 0 R/)?.[1]);
      if (!stream) throw Error('Missing trustee page');
      // A clipped text box can temporarily change the font inside q/Q.
      const stack = [];
      let map,
        text = '';
      for (const token of stream
        .replace(/\\(?:\r\n?|\n)/g, '')
        .matchAll(
          /\/(TT\d+) [\d.]+ Tf|\(((?:\\.|[^\\()])*)\)|(?<=\))(-\d+(?:\.\d+)?)\s*(?=\()|(?:^|\s)([qQ])(?=\s|$)/g,
        )) {
        if (token[4]) {
          if (token[4] === 'q') stack.push(map);
          else map = stack.pop();
          continue;
        }
        if (token[3]) {
          if (Number(token[3]) <= -150) text += ' ';
          continue;
        }
        if (token[1]) {
          map = maps[token[1]];
          continue;
        }
        for (const c of token[2].replace(/\\([0-7]{1,3}|[()\\])/g, (_, s) =>
          /^\d/.test(s) ? String.fromCharCode(parseInt(s, 8)) : s,
        )) {
          const letter = map?.[c.charCodeAt(0)];
          if (!letter) throw Error('Unmapped trustee text');
          text += letter;
        }
      }
      const report = text.replace(/\s+/g, ' ');
      const footer = report.match(/Page (\d+) of (\d+)/);
      if (
        !footer ||
        Number(footer[2]) !== pages.length ||
        Number(footer[1]) < 1 ||
        Number(footer[1]) > pages.length ||
        visited.has(footer[1])
      )
        throw Error('Incomplete or duplicate trustee pages');
      visited.add(footer[1]);
      const blocks = report.split(/Foreclosure Number:\s*/i);
      if (
        !/Notices of Election and Demand Filed in Weld County/i.test(blocks.shift()) ||
        !blocks.length
      )
        throw Error('Unexpected trustee report');
      return blocks;
    });
  }
  const notice = captures.find((c) => /^notice-(match|\d+)$/.test(c.name));
  if (
    captures.length !== 3 ||
    !notice ||
    !/^https:\/\/www\.weld\.gov\/files\/sharedassets\/public\/v\/\d+\/departments\/treasure-and-public-trustee\/documents\/reports\/public-trustee-reports\/\d{4}\/ned\/\d{4}\.\d\d\.\d\d-ned-filed\.pdf$/.test(
      notice.request.url,
    )
  )
    throw Error('Expected one Weld trustee NED report');
  const records = notices(await readCaptureBytes(notice.name));
  const specified = notice.name.slice(7);
  const matches = [];
  function canonical(s) {
    return clean(s).replace(
      /\b(AVENUE|COURT|STREET|DRIVE|ROAD|BOULEVARD|LANE|PLACE|CIRCLE)$/g,
      (m) =>
        ({
          AVENUE: 'AVE',
          COURT: 'CT',
          STREET: 'ST',
          DRIVE: 'DR',
          ROAD: 'RD',
          BOULEVARD: 'BLVD',
          LANE: 'LN',
          PLACE: 'PL',
          CIRCLE: 'CIR',
        })[m],
    );
  }
  for (const block of records) {
    // Exclude the NED number and any subsequent re-recording.
    const deed = block.match(
      /Deed of Trust Date: (\d\d\/\d\d\/\d{4}) Recording Date: (\d\d)\/(\d\d)\/(\d{4}) Reception #: (\d+) Re-Recording Date/,
    );
    const situs = block.match(
      / Address: (.+?), ([^,]+), CO (\d{5})(?:-(\d{4}))? Original Note Amt:/i,
    );
    if (!deed || !situs || (specified !== 'match' && deed[5] !== specified)) continue;
    if (
      canonical(situs[1]) !== street ||
      clean(situs[2]) !== address.city_name ||
      (address.postal_code && address.postal_code !== situs[3]) ||
      (address.plus_four_postal_code && situs[4] && situs[4] !== address.plus_four_postal_code)
    )
      continue;
    matches.push({ block, deed });
  }
  if (matches.length !== 1) throw Error('Expected a unique deed with matching situs and reception');
  const [{ block, deed }] = matches;
  const instrument = deed[5],
    recorded = deed[4] + '-' + deed[2] + '-' + deed[3];
  if (new Date(recorded).toISOString().slice(0, 10) !== recorded)
    throw Error('Invalid recording date');
  const legal = clean(block.match(/ Legal: (.+?) Address: /)?.[1]);
  // Require exact platted lot and block and compare the subdivision and filing.
  const plat = legal.match(/^LOT ([A-Z0-9-]+), (?:BLOCK ([A-Z0-9-]+), )?([^,]+),/);
  const apns = [...legal.matchAll(/\b(?:APN|PARCEL)(?: ID NUMBER| ID| NO\.?)?\s*#?:?\s*([\d-]+)/g)];
  function division(name) {
    const ordinal =
      'FIRST SECOND THIRD FOURTH FIFTH SIXTH SEVENTH EIGHTH NINTH TENTH ELEVENTH TWELFTH THIRTEENTH FOURTEENTH FIFTEENTH SIXTEENTH SEVENTEENTH EIGHTEENTH NINETEENTH TWENTIETH'.split(
        ' ',
      );
    const cardinal =
      'ONE TWO THREE FOUR FIVE SIX SEVEN EIGHT NINE TEN ELEVEN TWELVE THIRTEEN FOURTEEN FIFTEEN SIXTEEN SEVENTEEN EIGHTEEN NINETEEN TWENTY'.split(
        ' ',
      );
    return clean(name)
      .replace(/\b(?:SUBDIVISION|SUB|AM PLAT|FINAL PLAT|FILING|FG|NO)\b|[.#]/g, ' ')
      .replace(/\b(\d+)(?:ST|ND|RD|TH)\b/g, '$1')
      .trim()
      .split(/\s+/)
      .map((w) => Math.max(ordinal.indexOf(w), cardinal.indexOf(w)) + 1 || w)
      .join(' ');
  }
  if (
    !plat ||
    plat[1] !== clean(p.LOT) ||
    (plat[2] || 'NONE') !== (clean(p.BLOCK) || 'NONE') ||
    !division(p.SUBNAME) ||
    division(plat[3]) !== division(p.SUBNAME) ||
    division(a.SUBDIVISIONNAME) !== division(p.SUBNAME) ||
    !legal.includes('COUNTY OF WELD') ||
    apns.some((m) => m[1].replace(/-/g, '') !== id) ||
    /\b(?:UNIT|TRACT|EXCEPT|TOGETHER WITH)\b/.test(legal)
  )
    throw Error('Trust deed legal description conflicts with parcel');
  const terms = block.match(
    /Original Note Amt: \$([\d,]+\.\d\d) LoanType: (.+?) Interest Rate: (\d+(?:\.\d+)?) Current Amount:/,
  );
  const rate = block.match(/Interest Type: (.*?) Current Lender/);
  const holder = block.match(/Current Lender \(Beneficiary\): (.+?) Current Owner:/)?.[1];
  const grantee = block.match(
    /Grantee \(Lender On Deed of Trust\): (.+?) Grantor \(Borrower On Deed of Trust\)/,
  )?.[1];
  const borrower = block.match(/Grantor \(Borrower On Deed of Trust\) (.+?) Publication:/)?.[1];
  if (!terms || !grantee || !borrower || Number(terms[3]) > 100)
    throw Error('Missing or invalid deed terms');
  const nominee = grantee.match(
    /^(Mortgage Electronic Registration Systems,? Inc\.?).*?\bnominee for (.+?)(?:,? its successors and assigns)?$/i,
  );
  if (!nominee && /nominee/i.test(grantee)) throw Error('Ambiguous lender designation');
  const lender = nominee?.[2] ?? grantee;
  const people = /[,;\/]|\b(?:TRUST|LLC|ESTATE|ET AL)\b/i.test(borrower)
    ? []
    : borrower.split(/\s+(?:and|&)\s+/i);
  const loan = {
    borrower_count: null,
    end_date: null,
    lien_priority_type: null,
    loan_amount: null,
    loan_closing_date: null,
    loan_purpose_type: null,
    lender_name: null,
    mortgage_type: null,
    note_amount: null,
    note_date: null,
    note_rate_percent: null,
    occupancy: null,
    prepayment_penalty_indicator: null,
    recording_date: null,
    loan_identifier: null,
    mers_mortgage_identification_number: null,
    loan_term_months: null,
    interest_rate_type: null,
    trustee_name: null,
    property_address_as_written: null,
    condominium_rider_indicator: null,
    planned_unit_development_rider_indicator: null,
  };
  // The report identifies a deed date, not a note or funding date.
  // It labels the original note amount separately from the balance.
  Object.assign(loan, {
    loan_identifier: '08123:' + instrument,
    recording_date: recorded,
    borrower_count: people.length || null,
    lender_name: lender,
    note_rate_percent: Number(terms[3]),
    note_amount: Number(terms[1].replace(/,/g, '')),
    loan_amount: Number(terms[1].replace(/,/g, '')),
    mortgage_type:
      { FHA: 'Fha', VA: 'Va', CONV: 'Conventional', CONVENTIONAL: 'Conventional' }[
        clean(terms[2])
      ] ?? null,
    interest_rate_type: ['Fixed', 'Adjustable'].includes(rate?.[1]) ? rate[1] : null,
  });
  await add('loan', 'loan', loan, notice.name);
  await add('parcel', 'parcel', { parcel_identifier: id }, 'parcel', notice.name);
  await add(
    'deed',
    'deed',
    { deed_type: 'Deed of Trust', instrument_number: instrument },
    notice.name,
  );
  await link('loan_has_deed', 'loan', 'deed');
  await link('parcel_has_loan', 'parcel', 'loan');
  await link('loan_has_address', 'loan', 'normalized_address');
  await link(
    'normalized_address_has_source_http_request',
    'normalized_address',
    requests[notice.name],
  );
  for (const name of new Set([lender, nominee?.[1], holder].filter(Boolean))) {
    if (!/\b(?:LLC|INC|CORPORATION|BANK|CREDIT UNION|ASSOCIATION|FSB|AUTHORITY|CORP)\b/i.test(name))
      continue;
    const key = 'company_' + ++serial;
    await add('company', key, { name, sunbiz_document_number: null }, notice.name);
    await link('company_has_loan', key, 'loan');
  }
  for (const name of people) {
    const words = clean(name).split(' ');
    if (
      words.length < 2 ||
      words.length > 3 ||
      !words.every((w) => /^[A-Z]+(?:[-'][A-Z]+)*$/.test(w)) ||
      /\b(?:JR|SR|II|III|IV)$/i.test(name)
    )
      continue;
    const title = (s) => s.toLowerCase().replace(/\b[a-z]/g, (c) => c.toUpperCase());
    const person = {
      birth_date: null,
      first_name: null,
      last_name: null,
      middle_name: null,
      prefix_name: null,
      suffix_name: null,
      us_citizenship_status: null,
      veteran_status: null,
    };
    person.first_name = title(words[0]);
    person.last_name = title(words.at(-1));
    person.middle_name = words.length === 3 ? title(words[1]) : null;
    const key = 'person_' + ++serial;
    await add('person', key, person, notice.name);
    await link('person_has_loan', key, 'loan');
  }
}
