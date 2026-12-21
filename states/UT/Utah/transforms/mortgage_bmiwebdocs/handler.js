// The Recorder opens the anonymous BMI viewer with ENTRY_NO and YR.
// Its published index fields are ENTRY_NO, PAGE_NO, YR.
const root = 'https://bmiwebdocs.utahcounty.gov/BMIWeb/';
const service = root + 'BmiSecureData.asmx/';
function document(data, entry, year) {
  const d = data.d,
    v = d?.BmiVDocuments?.[0];
  if (
    d?.DocCount !== 1 ||
    d.BmiVDocuments?.length !== 1 ||
    !Number.isSafeInteger(v.DocumentId) ||
    v.DocumentId <= 0 ||
    !Number.isSafeInteger(v.PageCount) ||
    v.PageCount < 1 ||
    v.FieldData?.join('/') !== entry + '/1/' + year
  )
    throw invalidSourceRecord;
  return v;
}
function pdf(data) {
  if (
    typeof data.d !== 'string' ||
    !/^https:\/\/bmiwebdocs\.utahcounty\.gov\/BMIWeb\/BMIImages\/[a-z0-9_-]+\.pdf$/i.test(
      data.d,
    )
  )
    throw Error('Missing public recorded PDF');
  return data.d;
}

const places = {
  ALPINE: true,
  'AMERICAN FORK': true,
  BENJAMIN: true,
  'CEDAR FORT': true,
  'CEDAR HILLS': true,
  'CEDAR VALLEY': true,
  DRAPER: true,
  'EAGLE MOUNTAIN': true,
  ELBERTA: true,
  'ELK RIDGE': true,
  FAIRFIELD: true,
  GENOLA: true,
  GOSHEN: true,
  HIGHLAND: true,
  'LAKE SHORE': true,
  LEHI: true,
  LINDON: true,
  MAPLETON: true,
  OREM: true,
  PAYSON: true,
  'PLEASANT GROVE': true,
  PROVO: true,
  SALEM: true,
  SANTAQUIN: true,
  'SARATOGA SPRINGS': true,
  'SPANISH FORK': true,
  'SPRING LAKE': true,
  SPRINGVILLE: true,
  SUNDANCE: true,
  VINEYARD: true,
  'WOODLAND HILLS': true,
};
const clean = (x) =>
  String(x ?? '')
    .trim()
    .toUpperCase()
    .replace(/\s+/g, ' ');
const invalid =
  /\b(?:REDACTED|UNASSIGNED|UNAVAILABLE|UNADDRESSED|UNNAMED|UNKNOWN|T B D|T\.B\.D|TEST|MISSING|NOT PROVIDED|ADDRESS|NO SITE|NOT KNOWN|NO STREET|UNLOCATED|NOT APPLICABLE|NOT SET|UNLISTED|N\.A|UNDETERMINED|UNDEFINED|UNK|VACANT|NO NAME|NOT ASSIGNED|NOT AVAILABLE|NO ADDRESS|TBD|UNDEVELOPED|NOT LISTED|TBA|NONE|N A|NA|NULL|MULTIPLE|VARIOUS|PENDING|NONAME|X+)\b/;
const direction = /^(?:N|S|E|W|NE|NW|SE|SW)$/;
const types =
  'Ave Blf Blvd Bnd Cir Crst Ct Cv Dr Fls Gln Grv Holw Hwy Knl Ln Lndg Loop Park Pass Path Pkwy Pl Pt Rd Rdg Run Spur Sq St Ter Trce Trl Vis Vw Walk Way Xing'.split(
    ' ',
  );
const suffix = (s) =>
  ({
    WAY: 'Way',
    TERRACE: 'Ter',
    COVE: 'Cv',
    ROAD: 'Rd',
    DRIVE: 'Dr',
    LANE: 'Ln',
    STREET: 'St',
    TRAIL: 'Trl',
    TRACE: 'Trce',
    COURT: 'Ct',
    CIRCLE: 'Cir',
    PARKWAY: 'Pkwy',
    AVENUE: 'Ave',
    HIGHWAY: 'Hwy',
    PLACE: 'Pl',
    BOULEVARD: 'Blvd',
  })[s] || types.find((t) => t.toUpperCase() === s);
function address(number, pre, name, type, post, unit, city, zip, state = 'UT') {
  const grid = /^[1-9]\d{0,4}$/.test(name) && /^[NSEW]$/.test(post) && !type;
  if (
    !/^[1-9]\d{0,5}[A-Z]?$/.test(number) ||
    /^9{5,}/.test(number) ||
    (!/[A-Z]/.test(name) && !grid) ||
    !/^[A-Z0-9][A-Z0-9 '.-]*$/.test(name) ||
    [name, unit, city].some((x) => invalid.test(x.replaceAll('.', ''))) ||
    /\b(?:BOX|AND|P O BOX|PO BOX|PARCEL|LOT|APT|UNIT|SUITE|STE|BLDG|TRLR|N|E|S|W|NE|NW|SE|SW)\b/.test(
      name,
    ) ||
    /\b(?:RD|ST|LN|DR|AVE|CT|ROAD|LANE|DRIVE|STREET) \d/.test(name) ||
    (type && !suffix(type)) ||
    (!type &&
      !grid &&
      !/^(?:UT |US )?(?:HWY|HIGHWAY|ROUTE) \d+[A-Z]?$/.test(name)) ||
    (pre && !direction.test(pre)) ||
    (post && !direction.test(post)) ||
    /^(?:UNIT|APT|SUITE|STE|LOT|BLDG)$/.test(unit) ||
    (unit && (!/^[A-Z0-9][A-Z0-9-]*$/.test(unit) || /^0+$/.test(unit))) ||
    (city && !/^[A-Z][A-Z '-]+$/.test(city)) ||
    !/^[A-Z]{2}$/.test(state) ||
    (zip && !/^\d{5}(-\d{4})?$/.test(zip))
  )
    throw invalidSourceRecord;
  return {
    street_number: number,
    street_name: name,
    street_pre_directional_text: pre || null,
    street_post_directional_text: post || null,
    street_suffix_type: suffix(type) || null,
    unit_identifier: unit || null,
    city_name: city || null,
    state_code: state,
    country_code: 'US',
    postal_code: zip?.slice(0, 5) || null,
    plus_four_postal_code: zip?.slice(6) || null,
    route_number:
      /^(?:UT |US )?(?:HWY|HIGHWAY|ROUTE) (\d+[A-Z]?)$/.exec(name)?.[1] ?? null,
  };
}

function siteOf(a) {
  // The street sometimes repeats the separate unit. Check both before splitting the street.
  if (
    typeof a.street !== 'string' ||
    typeof a.city !== 'string' ||
    !Object.hasOwn(places, clean(a.city))
  )
    throw invalidSourceRecord;
  const line = clean(a.street)
    .replace(/\.(?= |$)/g, '')
    .replace(/\b(NORTH|SOUTH|EAST|WEST)$/, (word) => word[0]);
  const marker =
    /(?:^| )(?:UNIT |SUITE |STE |APT |# ?)([A-Z0-9]+(?:-[A-Z0-9]+)?)$/;
  const inline = marker.exec(line);
  const separate = clean(a.unit);
  const unit = marker.exec(separate)?.[1] || separate;
  if (inline && separate && inline[1] !== unit)
    throw invalidSourceRecord;
  if (
    separate &&
    !/^(?:(?:UNIT |SUITE |STE |APT |# ?))?[A-Z0-9]+(?:-[A-Z0-9]+)?$/.test(
      separate,
    )
  )
    throw invalidSourceRecord;

  const words = line.replace(marker, '').split(' '),
    number = words.shift();
  const pre = direction.test(words[0]) && words.length > 2 ? words.shift() : '';
  const post =
    direction.test(words.at(-1)) && words.length >= 2 ? words.pop() : '';
  const type = suffix(words.at(-1)) ? words.pop() : '';
  return {
    ...address(
      number,
      pre,
      words.join(' '),
      type,
      post,
      unit || inline?.[1] || '',
      clean(a.city),
      a.zip,
      a.state,
    ),
    county_name: 'Utah',
  };
}

function person(first, last, middle = null) {
  const title = (s) =>
    upper(s)
      .toLowerCase()
      .replace(/(^|[ '-])([a-z])/g, (v) => v.toUpperCase());
  return {
    first_name: title(first),
    last_name: title(last),
    middle_name: middle ? title(middle) : null,
    birth_date: null,
    suffix_name: null,
    prefix_name: null,
    us_citizenship_status: null,
    veteran_status: null,
  };
}
function date(raw) {
  const parts = /^(\d{1,2})\/(\d{1,2})\/(\d{4})$/.exec(raw);
  const month = parts
    ? +parts[1]
    : 'JAN FEB MAR APR MAY JUN JUL AUG SEP OCT NOV DEC'
        .split(' ')
        .indexOf(upper(raw).slice(0, 3)) + 1;
  const day = parts ? +parts[2] : Number(raw.match(/\d+/)[0]);
  const iso =
    raw.slice(-4) +
    '-' +
    String(month).padStart(2, '0') +
    '-' +
    String(day).padStart(2, '0');
  if (
    !Number.isFinite(Date.parse(iso)) ||
    !new Date(iso).toISOString().startsWith(iso)
  )
    throw invalidSourceRecord;
  return iso;
}

function unique(values, label) {
  const items = [...new Set(values)];
  if (items.length !== 1) throw Error('Missing or conflicting ' + label);
  return items[0];
}
function digits(raw) {
  if (!/^([0-9]{1,3}(?:[.,;]\d{3})+|\d+)[.:]\d{2}$/.test(raw))
    throw Error('Unclear dollar amount');
  return Number(raw.replace(/\D/g, ''));
}
function spelled(raw) {
  const small =
    'ZERO ONE TWO THREE FOUR FIVE SIX SEVEN EIGHT NINE TEN ELEVEN TWELVE THIRTEEN FOURTEEN FIFTEEN SIXTEEN SEVENTEEN EIGHTEEN NINETEEN'.split(
      ' ',
    );
  const tens =
    'ZERO TEN TWENTY THIRTY FORTY FIFTY SIXTY SEVENTY EIGHTY NINETY'.split(' ');
  let amount = 0,
    part = 0;
  for (const word of upper(raw)
    .replace(/^I (?=[A-Z])/, '')
    .replace(/(HUNDRED|THOUSAND|MILLION)(?=[A-Z])/g, '$1 ')
    .replace(
      /\b(TWENTY|THIRTY|FORTY|FIFTY|SIXTY|SEVENTY|EIGHTY|NINETY)(ONE|TWO|THREE|FOUR|FIVE|SIX|SEVEN|EIGHT|NINE)\b/g,
      '$1 $2',
    )
    .split(/[- ]+/)) {
    if (small.includes(word)) part += small.indexOf(word);
    else if (tens.includes(word)) part += tens.indexOf(word) * 10;
    else if (word === 'HUNDRED') part *= 100;
    else if (word === 'THOUSAND' || word === 'MILLION') {
      amount += part * (word === 'THOUSAND' ? 1000 : 1000000);
      part = 0;
    } else if (word !== 'AND') throw Error('Unclear written principal');
  }
  return amount + part;
}

function identify(identified) {
  // The borrower definition is the only eligible source of a company link.
  // Never promote a lender, nominee, grantee or preparer.
  if (
    /^[A-Z0-9][A-Z0-9 '-]+,? (?:LLC|INC|CORPORATION|LTD|LP)$/.test(
      identified,
    ) &&
    !/\b(?:AND|OR|ET AL|TRUSTEE|NOMINEE|MERS|MORTGAGE ELECTRONIC REGISTRATION SYSTEMS)\b/.test(
      identified,
    )
  )
    return [{ name: identified, sunbiz_document_number: null }];
  const borrowers = identified.replace(/, AND /g, ' AND ').split(/ AND | & /);
  return borrowers.map((name) => {
    const parts = name.split(' ');
    if (
      parts.length < 2 ||
      parts.length > 3 ||
      !parts.every((n) => /^[A-Z'-]+$/.test(n)) ||
      /\b(?:AS|LLC|INC|AND|OR|TRUST|ET AL|JR|SR|CORP|COMPANY|TRUSTEE|MARRIED|WIFE|HUSBAND|SINGLE|BANK|PARTNERSHIP|LP|II|III)\b/.test(
        name,
      )
    )
      throw Error('Ambiguous borrower');
    return person(parts[0], parts.at(-1), parts.length === 3 ? parts[1] : null);
  });
}

function minNumber(readings) {
  const numbers = new Set();
  for (const t of readings) {
    for (const m of t.matchAll(/\bMIN[: ]+([0-9-]{18,20})\b/gi)) {
      const min = m[1].replace(/-/g, '');
      const check = [...min].reverse().reduce((sum, n, i) => {
        const v = Number(n) * (i % 2 ? 2 : 1);
        return sum + (v > 9 ? v - 9 : v);
      }, 0);
      if (min.length === 18 && check % 10 === 0) numbers.add(min);
    }
  }
  if (numbers.size > 1) throw Error('Conflicting MINs');
  return [...numbers][0] || null;
}

// ITU-T T.4 terminating codes (0-63), then makeup codes in multiples of 64.
const whiteCodes =
  '00110101 000111 0111 1000 1011 1100 1110 1111 10011 10100 00111 01000 001000 000011 110100 110101 101010 101011 0100111 0001100 0001000 0010111 0000011 0000100 0101000 0101011 0010011 0100100 0011000 00000010 00000011 00011010 00011011 00010010 00010011 00010100 00010101 00010110 00010111 00101000 00101001 00101010 00101011 00101100 00101101 00000100 00000101 00001010 00001011 01010010 01010011 01010100 01010101 00100100 00100101 01011000 01011001 01011010 01011011 01001010 01001011 00110010 00110011 00110100 11011 10010 010111 0110111 00110110 00110111 01100100 01100101 01101000 01100111 011001100 011001101 011010010 011010011 011010100 011010101 011010110 011010111 011011000 011011001 011011010 011011011 010011000 010011001 010011010 011000 010011011 00000001000 00000001100 00000001101 000000010010 000000010011 000000010100 000000010101 000000010110 000000010111 000000011100 000000011101 000000011110 000000011111';
const blackCodes =
  '0000110111 010 11 10 011 0011 0010 00011 000101 000100 0000100 0000101 0000111 00000100 00000111 000011000 0000010111 0000011000 0000001000 00001100111 00001101000 00001101100 00000110111 00000101000 00000010111 00000011000 000011001010 000011001011 000011001100 000011001101 000001101000 000001101001 000001101010 000001101011 000011010010 000011010011 000011010100 000011010101 000011010110 000011010111 000001101100 000001101101 000011011010 000011011011 000001010100 000001010101 000001010110 000001010111 000001100100 000001100101 000001010010 000001010011 000000100100 000000110111 000000111000 000000100111 000000101000 000001011000 000001011001 000000101011 000000101100 000001011010 000001100110 000001100111 0000001111 000011001000 000011001001 000001011011 000000110011 000000110100 000000110101 0000001101100 0000001101101 0000001001010 0000001001011 0000001001100 0000001001101 0000001110010 0000001110011 0000001110100 0000001110101 0000001110110 0000001110111 0000001010010 0000001010011 0000001010100 0000001010101 0000001011010 0000001011011 0000001100100 0000001100101 00000001000 00000001100 00000001101 000000010010 000000010011 000000010100 000000010101 000000010110 000000010111 000000011100 000000011101 000000011110 000000011111';

// The recorder exports bilevel pages as T.6 Group 4 images. Only decode
// the page whose OCR names the rider boxes. Stop before bottom matter.
function riderImage(bytes, page) {
  if (page < 1 || page > 4) return;
  let width, height, pos;
  for (let k = bytes.indexOf(47); k >= 0; k = bytes.indexOf(47, k + 1)) {
    if (bytes[k + 1] !== 78 || bytes[k + 2] !== 97) continue;
    const head = bytes.subarray(k, k + 255).toString();
    const m =
      /^\/Name \/Im(\d+)\s+\/Width (\d+)\s+\/Height (\d+)\s+\/BitsPerComponent 1[\s\S]+?\/K -1\s+\/Columns (\d+)[\s\S]+?\/CCITTFaxDecode\s+\]\s+>>\s+stream\r?\n/.exec(
        head,
      );
    if (!m || Number(m[1]) !== page) continue;
    width = +m[2];
    height = +m[3];
    pos = (k + m[0].length) * 8;
    if (
      width !== +m[4] ||
      width < 2300 ||
      width > 2700 ||
      height < 3000 ||
      height > 3600
    )
      return;
    break;
  }
  if (!pos) return;
  const readBit = () => {
    const b = pos++;
    return (bytes[b >> 3] >> (7 - (b % 8))) & 1;
  };
  const codes = [whiteCodes, blackCodes].map((table) =>
    Object.fromEntries(
      table
        .split(' ')
        .map((bits, i) => [
          parseInt('1' + bits, 2),
          i < 64 ? i : (i - 63) * 64,
        ]),
    ),
  );
  function run(c) {
    let sum = 0;
    for (let j = 0; j < 8; j++) {
      let code = 1;
      while (codes[c][code] == null) {
        if (code >= 8192) throw Error('Invalid fax run');
        code = code * 2 + readBit();
      }
      const n = codes[c][code];
      sum += n;
      if (n < 64) return sum;
    }
    throw Error('Excessive fax run');
  }
  const pixels = new Uint8Array(width * height);
  const modes = {
    1: 0,
    '011': 1,
    '010': -1,
    '000011': 2,
    '000010': -2,
    '0000011': 3,
    '0000010': -3,
    '001': 'horizontal',
    '0001': 'pass',
  };
  let prev = [width, width];
  for (let y = 0; y < height * 0.83; y++) {
    let x = 0,
      c = 0,
      p = 0;
    const row = [];
    function paint(end, flip = true) {
      if (end < x || end > width) throw Error('Invalid fax transition');
      if (c) pixels.fill(1, width * y + x, width * y + end);
      x = end;
      if (flip) {
        row.push(x);
        c ^= 1;
      }
    }
    while (x < width) {
      if (x > 0) while (p < prev.length && prev[p] <= x) p++;
      const b = p + (p % 2 === c ? 0 : 1);
      let code = '';
      do {
        if (code.length === 7) throw Error('Unknown fax mode');
        code += readBit();
      } while (modes[code] == null);
      const mode = modes[code];
      if (mode === 'horizontal') {
        paint(x + run(c));
        paint(x + run(c));
      } else if (mode === 'pass') paint(prev[b + 1] ?? width, false);
      else paint((prev[b] ?? width) + mode);
      if (row.length > width + 1) throw invalidSourceRecord;
    }
    prev = row;
  }
  return { pixels, width, height };
}
function squares({ pixels, width: w, height: h }) {
  const result = [];
  // Locate four sides of each box and measure ink inside its frame.
  for (let y = Math.floor(h * 0.22); y < h * 0.79; y++) {
    for (let x = 210; x < w - 170; x++) {
      if (!pixels[y * w + x] || pixels[y * w + x - 1]) continue;
      let side = 0;
      while (side < 47 && pixels[y * w + x + side]) side++;
      if (side < 24 || side > 46) continue;
      for (let d = side - 5; d <= side + 4; d++) {
        let bottom = 0,
          left = 0,
          right = 0;
        for (let i = 0; i < side; i++) bottom += pixels[(y + d) * w + x + i];
        if (bottom < side * 0.64) continue;
        for (let i = 0; i <= d; i++) {
          const p = (y + i) * w + x;
          if (pixels[p] || pixels[p + 1] || pixels[p - 1]) left++;
          if (pixels[p + side - 1] || pixels[p + side - 2] || pixels[p + side])
            right++;
        }
        if (
          left < d * 0.84 ||
          right < d * 0.84 ||
          result.some((b) => Math.abs(b.x - x) < 8 && Math.abs(b.y - y) < 8)
        )
          continue;
        let ink = 0;
        for (let i = 6; i < d - 5; i++)
          for (let j = 6; j < side - 6; j++) ink += pixels[(y + i) * w + x + j];
        result.push({ x, y, ink });
        break;
      }
    }
  }
  return result;
}

function riderTerms(bytes, pages) {
  const idx = pages.findIndex(
    (t) =>
      /Adjustable Rate Rider/i.test(t) &&
      /Condominium Rider/i.test(t) &&
      /Planned Unit Development Rider/i.test(t),
  );
  if (idx < 0) return {};
  const words = pages[idx];
  const img = riderImage(bytes, idx + 1);
  if (!img) return {};
  const all = squares(img);
  const marked = (b) =>
    !b ? null : b.ink <= 5 ? false : b.ink >= 65 ? true : null;
  const found = [];
  for (const a of all.filter((b) => b.x < 640)) {
    const top = all
      .filter((b) => Math.abs(b.y - a.y) < 10 && b.x >= a.x)
      .sort((u, v) => u.x - v.x);
    if (top.length < 2 || top.length > 3 || top[1].x - a.x < 375) continue;
    const below = (b) =>
      all.find(
        (f) => Math.abs(f.x - b.x) < 9 && f.y - b.y > 37 && f.y - b.y < 72,
      );
    if (!below(a)) continue;
    let pud, second, va;
    if (
      /Condominium Rider.{0,20}Planned Unit Development Rider/i.test(words) &&
      top.length === 3
    )
      pud = top[2];
    else if (
      /Condominium Rider.{0,20}Second Home Rider/i.test(words) &&
      top.length === 3
    ) {
      second = top[2];
      pud = below(top[1]);
      va = below(second);
    } else if (
      /Condominium Rider.{0,20}Other/i.test(words) &&
      top.length === 3
    ) {
      pud = below(top[1]);
      second = below(below(a));
    } else if (
      top.length === 2 &&
      !/Second Home Rider/i.test(words) &&
      below(top[1])
    )
      pud = below(a);
    else continue;
    let planned = marked(pud);
    if (/\[x\] Planned Unit Development Rider/i.test(words)) {
      if (planned === false) throw Error('Conflicting planned unit rider');
      planned = true;
    }
    found.push({
      planned_unit_development_rider_indicator: planned,
      condominium_rider_indicator: marked(top[1]),
      interest_rate_type: marked(a) ? 'Adjustable' : null,
      occupancy: marked(second) ? 'SecondHome' : null,
      va: marked(va),
    });
  }
  if (found.length > 1) throw Error('Multiple rider grids');
  return found[0] || {};
}
const text = (v) =>
  String(v ?? '')
    .replace(/[“”]/g, '"')
    .replace(/[‘’]/g, "'")
    .replace(/\s+/g, ' ')
    .trim();
const upper = (v) => text(v).toUpperCase();
function extract(s, pattern, label) {
  return unique(
    [...s.matchAll(pattern)].map((m) => text(m[1])),
    label,
  );
}
function terms(s, pages, bytes, entry, year, count, day) {
  for (const [i, page] of pages.entries()) {
    const stamps = [
      ...page.matchAll(
        /\bENT\s+(\d+)\s*[:-]\s*(\d{4})\s+P[GC]\s+(\d+) of (\d+)/gi,
      ),
    ];
    if (
      stamps.length !== 1 ||
      stamps[0].slice(1).join('/') !== [entry, year, i + 1, count].join('/')
    )
      throw invalidSourceRecord;
  }
  const stamp = pages[0].slice(0, 370);
  const recorded = /(\d{4}) ([A-Z]{3}) (\d{1,2})[ :]+\d+:\d\d/i.exec(stamp);
  if (
    !recorded ||
    (/^20/.test(recorded[1]) && recorded[1] !== year) ||
    date(recorded[2] + ' ' + recorded[3] + ', ' + year) !== day ||
    !day.startsWith(year + '-')
  )
    throw invalidSourceRecord;
  if (
    !/DEED OF TRUST/i.test(s) ||
    !/property located in the COUNTY of UTAH\b/i.test(s) ||
    /CREDIT LIMIT|LINE OF CREDIT|REVOLVING|OPEN.END CREDIT|MAXIMUM PRINCIPAL|MODIFICATION AGREEMENT|FUTURE ADVANCE AGREEMENT/i.test(
      s,
    )
  )
    throw invalidSourceRecord;
  const literal = extract(
    s,
    /which (?:currently )?has the address of (.{4,160}?\bUtah \d{5}(?:-\d{4})?)\s*\((?:herein )?["']Property Address/gi,
    'secured property',
  )
    .replace(/\s*\[Street\]\s*\[City\]/gi, ',')
    .replace(/\s*\[Street\]/gi, ',')
    .replace(/\s+,/g, ',');
  const addr = /^([^,]+), ([A-Za-z .'-]+), Utah (\d{5}(?:-\d{4})?)$/i.exec(
    literal,
  );
  if (!addr) throw Error('Unclear property address');
  const site = siteOf({
    street: addr[1].replace(
      /^(\d+) (North|East|South|West) /i,
      (_, n, d) => n + ' ' + d[0] + ' ',
    ),
    city: addr[2],
    zip: addr[3],
  });
  const pins = [
    ...s.matchAll(
      /\b(?:A\.?P\.?N\.?|PIN|Tax Serial (?:Number|No\.?)|Tax Parcel [1I|]\.D\. Number\(s\))[:# ]*(\d{2}[:-]\d{3}[:-]\d{4})\b/gi,
    ),
  ].map((m) => m[1].replace(/[:-]/g, ''));
  if (/\d{2}[:-]\d{3}[:-]\d{4}\s*(?:,|AND|&)\s*\d/i.test(s))
    throw Error('Multiple parcels');
  const parcel = pins.length ? unique(pins, 'parcel') : null;
  if (parcel === '000000000') throw invalidSourceRecord;
  const second = /SECOND DEED OF TRUST/i.test(s);
  const note_date = date(
    extract(
      s,
      /(?:promissory|Borrower's) note dated ([A-Za-z]+ \d{1,2},\s*\d{4})/gi,
      'note date',
    ),
  );
  const end_date = date(
    extract(
      s,
      /(?:not later than|due and payable on) ([A-Za-z]+ \d{1,2},\s*\d{4})/gi,
      'maturity',
    ),
  );
  if (note_date > day || end_date <= note_date)
    throw Error('Invalid loan dates');
  const amounts = [
    ...s.matchAll(
      /(?:Dollars\s*\(U\.S\.|principal sum of U\.S\.|(?:original )?(?:loan|principal) amount:?)\s*\$\s*([\d, ]+\.\d{2})/gi,
    ),
  ].map((m) => digits(m[1].replaceAll(' ', '')));
  if (!amounts.length) throw Error('Missing dollar principal');
  let lender, trustee, borrower;
  if (second) {
    if (!/in the principal sum of U\.S\. \$[0-9,.]+, with interest/i.test(s))
      throw Error('Missing principal clause');
    borrower = extract(
      s,
      /among the Trustor, (.{3,180}?) \(herein "Borrower"\)/gi,
      'trustor',
    );
    lender = extract(
      s,
      /\. ([A-Z][A-Za-z0-9 ,&'-]{2,95}) \(herein "Lender"\)/g,
      'lender',
    );
    trustee = extract(
      s,
      /the Trustee, (.{3,100}?) \(herein "Trustee"\)/gi,
      'trustee',
    );
  } else {
    const words = [
      ...s.matchAll(
        /pay Lender ([a-z -]{2,145}?) AND (NO|\d\d)\s*\/\s*1[0o][0oq]/gi,
      ),
    ];
    if (!words.length) throw Error('Missing written principal');
    for (const m of words)
      amounts.push(
        spelled(m[1]) * 100 + (upper(m[2]) === 'NO' ? 0 : Number(m[2])),
      );
    borrower = extract(
      s,
      /\(A\) ["']Borrower["']\s*is (.{3,180}?)(?=, (?:A |AN |WIFE AND HUSBAND|HUSBAND AND WIFE|AS |CURRENTLY)| currently residing|\.? Borrower is the trustor)/gi,
      'borrower',
    );
    lender = extract(
      s,
      /\(B\) ["']Lender["']\s*is (.{2,120}?)\.? Lender is/gi,
      'lender',
    );
    trustee = extract(
      s,
      /\(C\) ["']Trustee["']\s*is (.{2,160}?)\.? The term "Trustee"/gi,
      'trustee',
    ).replace(/(P\.C\.) \d+ .+$/i, '$1');
  }
  const amount = unique(amounts, 'principal') / 100;
  if (!(amount > 0) || !Number.isSafeInteger(amount * 100))
    throw invalidSourceRecord;
  const borrowers = identify(
    upper(borrower)
      .split(/, A MARRIED COUPLE/)[0]
      .replace(/\./g, ''),
  );
  if (
    borrowers.some(
      (b) => b.name && [upper(lender), upper(trustee)].includes(b.name),
    )
  )
    throw Error('Ambiguous borrower role');
  const rider = riderTerms(bytes, pages);
  const fha = /FHA Case No|Modified for FHA/i.test(s);
  if (fha && rider.va) throw Error('Conflicting programs');
  const instrument_number = entry + '-' + year;
  return {
    site,
    parcel,
    borrowers,
    deed: { instrument_number, deed_type: 'Deed of Trust' },
    loan: {
      loan_identifier: '49049:' + instrument_number,
      loan_amount: amount,
      note_amount: amount,
      recording_date: day,
      note_date,
      end_date,
      lender_name: lender,
      trustee_name: trustee,
      borrower_count: borrowers.length,
      property_address_as_written: literal,
      mers_mortgage_identification_number: minNumber([s]),
      loan_closing_date: null,
      loan_purpose_type: null,
      loan_term_months: null,
      note_rate_percent: null,
      prepayment_penalty_indicator: null,
      lien_priority_type: second ? 'SecondLien' : null,
      mortgage_type: fha ? 'Fha' : rider.va ? 'Va' : null,
      interest_rate_type: rider.interest_rate_type ?? null,
      occupancy: rider.occupancy ?? null,
      condominium_rider_indicator: rider.condominium_rider_indicator ?? null,
      planned_unit_development_rider_indicator:
        rider.planned_unit_development_rider_indicator ?? null,
    },
  };
}

async function mapPreparedRecord(ctx) {
  const {
    input,
    readCapture,
    readCaptureBytes,
    ocr,
    writeJson,
    writeRelationship,
  } = ctx;
  const [index, download, scan, ...extra] = input.captures.captures;
  const day = /^scan-(\d{4}-\d\d-\d\d)$/.exec(scan?.name)?.[1];
  const query = index?.request?.json?.queryData;
  const entry = query?.[0],
    year = query?.[2];
  if (
    extra.length ||
    !day ||
    !Array.isArray(query) ||
    typeof entry !== 'string' ||
    !/^\d{1,6}$/.test(entry) ||
    typeof year !== 'string' ||
    !/^20\d\d$/.test(year) ||
    input.captures.request_identifier !== entry + '-' + year
  )
    throw invalidSourceRecord;
  async function response(c, name, action, fields) {
    const r = c.request;
    if (
      c.name !== name ||
      c.type !== 'json' ||
      c.path !== 'captures/' + name + '.json' ||
      r.method !== 'POST' ||
      Object.keys(r).length !== 4 ||
      r.url !== service + action ||
      r.headers?.['content-type'] !== 'application/json' ||
      Object.keys(r.headers).length !== 1 ||
      JSON.stringify(r.json) !== JSON.stringify({ databaseName: '', ...fields })
    )
      throw invalidSourceRecord;
    return JSON.parse(await readCapture(name));
  }
  const v = document(
    await response(index, 'entry', 'QueryVDocs', {
      queryData: [entry, '', year],
      recordPagingNumber: 1,
    }),
    entry,
    year,
  );
  const url = pdf(
    await response(download, 'download', 'GetDocumentWithAnnotationsAsPdf', {
      documentId: v.DocumentId,
    }),
  );
  if (
    scan.type !== 'pdf' ||
    scan.path !== 'captures/' + scan.name + '.pdf' ||
    scan.request?.url !== url ||
    scan.request.method !== 'GET' ||
    Object.keys(scan.request).length !== 2
  )
    throw invalidSourceRecord;
  const bytes = await readCaptureBytes(scan.name);
  const count = Math.min(4, v.PageCount);
  const pages = ocr(bytes, { engines: true, pages: count }).map((p) =>
    text(p.tesseract || p.vision || p.livetext),
  );
  if (pages.length !== count || pages.some((p) => !p))
    throw Error('Missing OCR page');
  const result = terms(
    pages.join(' '),
    pages,
    bytes,
    entry,
    year,
    v.PageCount,
    day,
  );
  const link = (type, from, to) =>
    writeRelationship({ type, from, to, name: [type, from, to].join('_') });
  for (const c of [index, download, scan]) {
    const name = 'source_http_request_' + c.name.replaceAll('-', '_');
    const doc = input.capture_documents?.[c.name];
    if (!doc) throw Error('Missing recorded evidence');
    await writeJson(name, c.request);
    await link('source_http_request_has_source_document', name, doc);
  }
  async function emit(type, value, suffix = '') {
    const name = type + suffix;
    await writeJson(name, value);
    await link(
      type + '_has_source_http_request',
      name,
      'source_http_request_' + scan.name.replaceAll('-', '_'),
    );
    return name;
  }
  await emit('loan', result.loan);
  await link(
    'loan_has_address',
    'loan',
    await emit('normalized_address', result.site),
  );
  await link('loan_has_deed', 'loan', await emit('deed', result.deed));
  if (result.parcel)
    await link(
      'parcel_has_loan',
      await emit('parcel', { parcel_identifier: result.parcel }),
      'loan',
    );
  for (const [i, b] of result.borrowers.entries()) {
    const type = b.name ? 'company' : 'person';
    await link(type + '_has_loan', await emit(type, b, '_' + i), 'loan');
  }
}

const invalidSourceRecord = Symbol("invalidSourceRecord")


export async function handler(context) {
  const archive = context.input?.captures
  if (!Array.isArray(archive?.captures)) return context.block('UNSUPPORTED_CAPTURE_FORMAT')
  if (!archive.captures.length) return context.reject('MISSING_CAPTURE')
  if (archive.captures.some(c => !c?.name || !c.request) ||
      new Set(archive.captures.map(c => c.name)).size !== archive.captures.length) {
    return context.reject('INVALID_CAPTURE_METADATA')
  }
  const input = context.input

  // Validate the complete record before any host writes. Host failures propagate.
  const pending = []
  try {
    await mapPreparedRecord({
      ...context, input,
      writeJson: (...args) => { pending.push(['writeJson', args]) },
      writeRelationship: (...args) => { pending.push(['writeRelationship', args]) },
    })
  } catch (error) {
    if (error === invalidSourceRecord) return context.reject('INVALID_SOURCE_EVIDENCE')
    throw error
  }
  for (const [method, args] of pending) await context[method](...args)
}
