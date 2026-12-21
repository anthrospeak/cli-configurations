const text = (v) =>
  String(v ?? '')
    .replace(/[“”]/g, '"')
    .replace(/’/g, "'")
    .trim()
    .replace(/\s+/g, ' ')
const upper = (v) => text(v).toUpperCase()
const streetKey = (v) =>
  upper(v)
    .replace(/\./g, '')
    .replace(
      /\b(TERRACE|ROAD|LANE|DRIVE|WY|TRAIL|COURT|STREET|AVENUE|TRACE)(?= (?:NE|NW|SE|SW|N|E|S|W)$|$)/,
      (x) =>
        ({
          TERRACE: 'TER',
          ROAD: 'RD',
          LANE: 'LN',
          DRIVE: 'DR',
          WY: 'WAY',
          TRAIL: 'TRL',
          COURT: 'CT',
          STREET: 'ST',
          AVENUE: 'AVE',
          TRACE: 'TRCE',
        })[x],
    )

function address(line) {
  const parts = streetKey(line).split(' ')
  const number = parts.shift()
  const direction = /^(N|S|E|W|NE|NW|SE|SW)$/
  const cardinal = { NORTH: 'N', EAST: 'E', WEST: 'W', SOUTH: 'S' }
  if (parts.length > 2 && cardinal[parts[0]]) parts[0] = cardinal[parts[0]]
  const post = direction.test(parts.at(-1)) ? parts.pop() : null
  const pre = direction.test(parts[0]) ? parts.shift() : null
  const suffix =
    'St Ave Blvd Cir Ct Dr Ln Pkwy Pl Rd Ter Trl Way Aly Hwy Sq Loop Path Pass Row Walk Cmn Cv Expy Trce Grv Vw Pt Run Vis Cres Plz Fwy Xing Rdg Gln Mtn'
      .split(' ')
      .find((v) => upper(v) === parts.at(-1))
  if (suffix) parts.pop()
  if (
    !/^[1-9]\d*[A-Z]?$/.test(number) ||
    !parts.length ||
    /\b(UNIT|STE|APT|SUITE)\b|#/.test(upper(line)) ||
    !/^[A-Z0-9 '-]*[A-Z][A-Z0-9 '-]*$/.test(parts.join(' ')) ||
    /\b(UNDEFINED|PENDING|UNKNOWN|UNASSIGNED|UNLOCATED|NOT PROVIDED|REDACTED|N A|NA|TBA|TBD|UNNAMED|NOT ASSIGNED|NO ADDRESS|NULL|NONE|VACANT|UNAVAILABLE|UNDETERMINED|MULTIPLE|LOT|TRACT|PO BOX)\b/.test(
      upper(line),
    )
  )
    throw invalidSourceRecord;
  return {
    street_number: number,
    street_name: parts.join(' '),
    street_suffix_type: suffix ?? null,
    street_pre_directional_text: pre,
    street_post_directional_text: post,
    unit_identifier: null,
    route_number: null,
    city_name: null,
    state_code: 'NC',
    country_code: 'US',
    postal_code: null,
    plus_four_postal_code: null,
  }
}

function person(first, last, middle = null) {
  const title = (s) =>
    upper(s)
      .toLowerCase()
      .replace(/(^|[ '-])([a-z])/g, (v) => v.toUpperCase())
  return {
    first_name: title(first),
    last_name: title(last),
    middle_name: middle ? title(middle) : null,
    birth_date: null,
    suffix_name: null,
    prefix_name: null,
    us_citizenship_status: null,
    veteran_status: null,
  }
}
function date(raw) {
  const parts = /^(\d{1,2})\/(\d{1,2})\/(\d{4})$/.exec(raw)
  const month = parts
    ? +parts[1]
    : 'JAN FEB MAR APR MAY JUN JUL AUG SEP OCT NOV DEC'.split(' ').indexOf(upper(raw).slice(0, 3)) + 1
  const day = parts ? +parts[2] : Number(raw.match(/\d+/)[0])
  const iso = raw.slice(-4) + '-' + String(month).padStart(2, '0') + '-' + String(day).padStart(2, '0')
  if (!Number.isFinite(Date.parse(iso)) || !new Date(iso).toISOString().startsWith(iso))
    throw invalidSourceRecord;
  return iso
}

function unique(values, label) {
  const items = [...new Set(values)]
  if (items.length !== 1) throw Error('Missing or conflicting ' + label)
  return items[0]
}
function digits(raw) {
  if (!/^([0-9]{1,3}(?:[.,;]\d{3})+|\d+)[.:]\d{2}$/.test(raw)) throw Error('Unclear dollar amount')
  return Number(raw.replace(/\D/g, ''))
}
function spelled(raw) {
  const small =
    'ZERO ONE TWO THREE FOUR FIVE SIX SEVEN EIGHT NINE TEN ELEVEN TWELVE THIRTEEN FOURTEEN FIFTEEN SIXTEEN SEVENTEEN EIGHTEEN NINETEEN'.split(
      ' ',
    )
  const tens = 'ZERO TEN TWENTY THIRTY FORTY FIFTY SIXTY SEVENTY EIGHTY NINETY'.split(' ')
  let amount = 0,
    part = 0
  for (const word of upper(raw)
    .replace(/^I (?=[A-Z])/, '')
    .replace(/(HUNDRED|THOUSAND|MILLION)(?=[A-Z])/g, '$1 ')
    .replace(
      /\b(TWENTY|THIRTY|FORTY|FIFTY|SIXTY|SEVENTY|EIGHTY|NINETY)(ONE|TWO|THREE|FOUR|FIVE|SIX|SEVEN|EIGHT|NINE)\b/g,
      '$1 $2',
    )
    .split(/[- ]+/)) {
    if (small.includes(word)) part += small.indexOf(word)
    else if (tens.includes(word)) part += tens.indexOf(word) * 10
    else if (word === 'HUNDRED') part *= 100
    else if (word === 'THOUSAND' || word === 'MILLION') {
      amount += part * (word === 'THOUSAND' ? 1000 : 1000000)
      part = 0
    } else if (word !== 'AND') throw Error('Unclear written principal')
  }
  return amount + part
}
function principal(readings) {
  const amounts = []
  let words = 0
  for (const raw of readings) {
    const t = raw.replace(/(\d[,.]) +(?=\d)/g, '$1')
    if (
      /\b(?:HOME EQUITY LINE|CREDIT LIMIT|MAXIMUM PRINCIPAL|FUTURE ADVANCE AGREEMENT|EQUITY SHARING|LINE OF CREDIT|REVOLVING CREDIT|OPEN.END CREDIT|MODIFICATION AGREEMENT)\b/i.test(
        t,
      )
    )
      throw Error('Not an unambiguous closed-end deed of trust')
    for (const m of t.matchAll(
      /\b(?:(?:ORIGINAL )?LOAN AMOUNT(?: \(or amount of any outstanding principal and additional advance pursuant to a loan modification\))?|ORIGINAL PRINCIPAL AMOUNT)\s*:?\s*\$\s*([0-9.,;:]+)/gi,
    )) {
      amounts.push(digits(m[1]))
    }
    for (const m of t.matchAll(/(?:Dollars\s*)?\(U\.S\.\s*[$S]\s*([0-9.,;:]+)/gi)) amounts.push(digits(m[1]))
    for (const m of t.matchAll(/(?:owes|pay) Lender ["'*]*([A-Z -]+?) AND (NO|\d\d)\/?100/gi)) {
      words++
      amounts.push(
        spelled(m[1].replace(/([A-Z])(THOUSAND|MILLION)\b/gi, '$1 $2')) * 100 +
          (upper(m[2]) === 'NO' ? 0 : +m[2]),
      )
    }
  }
  const value = unique(amounts, 'principal')
  if (!words || !(value > 0) || !readings.some((t) => /Dollars \(U\.S\.\s*[$S]\s*[0-9]/i.test(t)))
    throw Error('Missing note principal in words or figures')
  return value / 100
}

function situs(readings) {
  const hits = []
  for (const t of readings) {
    const markers = [
      ...t.matchAll(
        /which (?:currently )?has the address of\s+(.{1,150}?)\s*,?\s*\b(?:North Carolina|NC)\b[, ]+(27\d{3}(?:-\d{4})?)\b/gi,
      ),
    ]
    if (markers.length > 1) throw Error('Multiple collateral addresses')
    for (const m of markers) {
      const raw = text(
        m[1]
          .replace(/\[Street\]\s*(?=[A-Z])/i, ', ')
          .replace(/\[(Street|City|Cily)[\])]/gi, ' ')
          .replace(/[, ]+$/, ''),
      )
      const parsed = /^(.+?),\s*([A-Z][A-Z .'-]+)$/i.exec(raw)
      if (
        !parsed ||
        /\b(?:UNKNOWN|UNASSIGNED|NOT AVAILABLE|NONE|NULL|TBD|UNK|UNNAMED|REDACTED|UNIT|APT|SUITE)\b/i.test(
          parsed[2],
        )
      )
        throw invalidSourceRecord;
      const unit = /[, ]+(?:UNIT|APT|STE|SUITE|#)\s*([A-Z0-9-]+)$/i.exec(parsed[1])
      if (unit && /^(?:0+|NONE|UNKNOWN|TBD|NULL|NA|UNASSIGNED|UNK|UNDEFINED)$/i.test(unit[1]))
        throw invalidSourceRecord;
      const site = address(unit ? parsed[1].slice(0, unit.index) : parsed[1])
      if (
        !site.street_suffix_type ||
        /^99999/.test(site.street_number) ||
        /\b(?:AND|OR|RD|DR|STREET|ROAD|LANE|DRIVE|CT)\b/.test(site.street_name)
      )
        throw invalidSourceRecord;
      site.unit_identifier = unit ? upper(unit[1]) : null
      site.city_name = upper(parsed[2])
      if (/\b[A-Z]{1,2} CITY$/.test(site.city_name)) throw invalidSourceRecord;
      const [zip, plus] = m[2].split('-')
      site.postal_code = zip
      site.plus_four_postal_code = plus || null
      hits.push({
        site,
        literal: text(
          m[0]
            .replace(/^which (?:currently )?has the address of\s+/i, '')
            .replace(/\[(Street|City|Cily)[\])]/gi, ' '),
        ),
      })
    }
  }
  unique(
    hits.map((x) => JSON.stringify(x.site)),
    'collateral address',
  )
  return hits[0]
}
function parties(readings) {
  const names = readings.flatMap((t) =>
    [...t.matchAll(/\([AB]\) ["'*]?Borrower["'*®]{0,2}\s*is (.{3,270}?)\.? Borrower is the trustor/gi)].map(
      (m) => {
        const value = upper(m[1])
          .replace(/\b([A-Z])[.,](?=[A-Z]{2,}\b)/g, '$1 ')
          .replace(/^["“]+/, '')
          .replace(/ AND SPOUSE /g, ' AND ')
          .split(
            /,? (?:SINGLE MAN|SINGLE WOMAN|UNMARRIED MAN|UNMARRIED WOMAN|UNMARRIED|AS JOINT TENANTS|AS TENANTS IN COMMON|CURRENTL?Y RESIDING A[TL]|HUSBAND AND WIFE|WIFE AND HUSBAND|A MARRIED |A SINGLE |AN UNMARRIED |A MARRIED COUPLE|AN INDIVIDUAL)\b/,
          )[0]
        return value.replace(/[.,]+$/, '').replace(/\./g, '')
      },
    ),
  )
  return identify(unique(names, 'borrowers'))
}
function identify(identified) {
  // The borrower definition is the only eligible source of a company link.
  // Never promote a lender, nominee, grantee or preparer.
  if (
    /^[A-Z0-9][A-Z0-9 '-]+,? (?:LLC|INC|CORPORATION|LTD|LP)$/.test(identified) &&
    !/\b(?:AND|OR|ET AL|TRUSTEE|NOMINEE|MERS|MORTGAGE ELECTRONIC REGISTRATION SYSTEMS)\b/.test(identified)
  )
    return [{ name: identified, sunbiz_document_number: null }]
  const borrowers = identified.replace(/, AND /g, ' AND ').split(/ AND | & /)
  return borrowers.map((name) => {
    const parts = name.split(' ')
    // Four-component personal names have no reliable surname boundary.
    // Preserve borrower count without asserting a split into personal fields.
    if (
      parts.length === 4 &&
      parts.every((n) => /^[A-Z'-]+$/.test(n)) &&
      !/\b(LLC|TRUST|INC|CORP|COMPANY|PARTNERSHIP|BANK|AND|OR|MARRIED|HUSBAND|WIFE|AS)\b/.test(name)
    )
      return null
    if (
      parts.length < 2 ||
      parts.length > 3 ||
      !parts.every((n) => /^[A-Z'-]+$/.test(n)) ||
      /\b(?:AS|LLC|INC|AND|OR|TRUST|ET AL|JR|SR|CORP|COMPANY|TRUSTEE|MARRIED|WIFE|HUSBAND|SINGLE|BANK|PARTNERSHIP|LP|II|III)\b/.test(
        name,
      )
    )
      throw Error('Ambiguous borrower')
    return person(parts[0], parts.at(-1), parts.length === 3 ? parts[1] : null)
  })
}

function parcelId(readings) {
  const ids = []
  for (const t of readings) {
    for (const m of t.matchAll(
      /\b(?:A\.?P\.?N\.?|PIN|TAX\/PARCEL|TAX PARCEL NO\.?|PARCEL (?:ID|IDENTIFICATION)(?: NUMBER\(S\)| NO\.?)?|TAX PARCEL NUMBER)[ :#]+(\d[A-Z0-9.-]+)/gi,
    )) {
      const pin = m[1].replace(/\.$/, '')
      if (!/^(?!0000|9999)(?:\d{4}-\d{2}-\d{4}\.\d{3}|\d{10}\.?\d{3})$/.test(pin))
        throw invalidSourceRecord;
      ids.push(pin.replace(/[-.]/g, '').replace(/^(\d{4})(\d{2})(\d{4})(\d{3})$/, '$1-$2-$3.$4'))
    }
  }
  return ids.length ? unique(ids, 'parcel number') : null
}
function minNumber(readings) {
  const numbers = new Set()
  for (const t of readings) {
    for (const m of t.matchAll(/\bMIN[: ]+([0-9-]{18,20})\b/gi)) {
      const min = m[1].replace(/-/g, '')
      const check = [...min].reverse().reduce((sum, n, i) => {
        const v = Number(n) * (i % 2 ? 2 : 1)
        return sum + (v > 9 ? v - 9 : v)
      }, 0)
      if (min.length === 18 && check % 10 === 0) numbers.add(min)
    }
  }
  if (numbers.size > 1) throw Error('Conflicting MINs')
  return [...numbers][0] || null
}
// The viewer embeds one 300 dpi grayscale scan per page. Read the
// marked rider boxes only on a page with their OCR labels.
function image(bytes, page) {
  const prefix =
    '/BitsPerComponent 1/Subtype/Image/Width 2550/ColorSpace[/DeviceGray]/Filter[/LZWDecode]/Length '
  const tag = '/Name/Im' + page + '>>stream'
  let head, start
  for (let pos = bytes.indexOf(47); pos >= 0; pos = bytes.indexOf(47, pos + 1)) {
    if (bytes[pos + 1] !== 66 || bytes[pos + 2] !== 105) continue
    const str = bytes.subarray(pos, pos + prefix.length + 80).toString()
    if (str.startsWith(prefix) && str.includes(tag)) {
      start = pos
      head = str.slice(prefix.length)
      break
    }
  }
  if (!head) return
  const h = /^(\d+)\/Height (3300|4200)\/Name\/Im(\d+)>>stream\n/.exec(head)
  if (!h || +h[1] > 1500000 || +h[3] !== page) return
  let offset = start + prefix.length + h[0].length
  const limit = offset + Number(h[1])
  const out = new Uint8Array(319 * Number(h[2]))
  // LZW with PDF EarlyChange=1.
  const pos = new Uint32Array(4096),
    size = new Uint32Array(4096)
  // PDF LZW, EarlyChange=1. Dictionary entries are slices of the output.
  let width = 9,
    next = 258,
    prev = -1,
    written = 0,
    bits = 0,
    acc = 0
  while (offset < limit) {
    while (bits < width) {
      acc = acc * 256 + bytes[offset++]
      bits += 8
    }
    bits -= width
    const code = acc >> bits
    acc &= (1 << bits) - 1
    if (code === 257) return written === out.length ? out.map((v) => 255 - v) : null
    if (code === 256) {
      prev = -1
      next = 258
      width = 9
      continue
    }
    if (code > next || (code === next && prev < 0)) return
    const from = written
    if (code < 256) out[written++] = code
    else {
      const begin = code === next ? prev : pos[code]
      const len = code === next ? from - prev + 1 : size[code]
      if (written + len > out.length) return
      for (let i = 0; i < len; i++) out[written++] = out[begin + i]
    }
    if (prev >= 0 && next < 4096) {
      pos[next] = prev
      size[next++] = from - prev + 1
      if (next === (1 << width) - 1 && width < 12) width++
    }
    prev = from
  }
}
// Find isolated top and bottom edges, tolerating gaps in the faxed lines.
// Require side ink and a complete, uniquely recognizable uniform-form grid.
function boxes(img) {
  const get = (x, y) => Number(!!(img[y * 319 + (x >> 3)] & (128 >> (x & 7))))
  const lines = [],
    result = []
  for (let y = 110; y < img.length / 319 - 110; y++) {
    let left = -1,
      right = -1,
      ink = 0
    for (let x = 140; x < 2070; x++) {
      if (get(x, y)) {
        if (left < 0) left = x
        right = x
        ink++
      } else if (left >= 0 && x - right >= 13) {
        if (ink >= 12 && right - left >= 23 && right - left <= 44 && ink >= 0.46 * (right - left)) {
          for (let i = lines.length - 1; i >= 0; i--) {
            const [l, r, top] = lines[i],
              h = y - top
            if (h > 42) break
            if (h < 24 || Math.abs(l - left) > 4 || Math.abs(r - right) > 4 || Math.abs(r - l - h) > 7)
              continue
            const a = Math.round((l + left) / 2),
              b = Math.round((r + right) / 2)
            let side1 = 0,
              side2 = 0,
              core = 0
            for (let j = top + 4; j < y - 3; j++) {
              let u = 0,
                v = 0
              for (let d = -3; d <= 3; d++) {
                u |= get(a + d, j)
                v |= get(b + d, j)
              }
              side1 += u
              side2 += v
              if (j >= top + 6 && j <= y - 6) for (let k = a + 6; k <= b - 6; k++) core += get(k, j)
            }
            if (Math.min(side1, side2) < (h - 7) * 0.05) continue
            const fraction = core / ((b - a - 11) * (h - 11))
            const cx = (a + b) / 2,
              cy = (top + y) / 2
            if (!result.some((p) => Math.abs(p.x - cx) < 5 && Math.abs(p.y - cy) < 16))
              result.push({
                x: cx,
                y: cy,
                checked: fraction < 0.04 ? false : fraction > 0.2 && fraction < 0.8 ? true : null,
              })
          }
          lines.push([left, right, y])
        }
        left = -1
        ink = 0
      }
    }
  }
  return result
}
function riders(bytes, pages) {
  const idx = pages.findIndex((p) => /Adjustable Rate Rider/i.test(text(Object.values(p).join(' '))))
  if (idx < 0) return {}
  const words = text(Object.values(pages[idx]).join(' '))
  if (!/Condominium Rider/i.test(words) || !/Planned Unit Development Rider/i.test(words)) return {}
  const img = image(bytes, idx + 1)
  if (!img) return {}
  const grids = [],
    found = boxes(img)
  // Interrupted frames in the first column sometimes lose both verticals.
  // Restrict the fallback to the three named boxes in the intact second column.
  const second = /Second Home Rider/i.test(words)
  const va = /V\.?A\.? Rider/i.test(words)
  const four = /NORTH CAROLINA FHA DEED OF TRUST/i.test(words)
  // Two-column forms have a taller row pitch than the three-column
  // versions. Match the complete aligned grid, ignoring spurious short
  // frames between rows. Require the corresponding printed labels too.
  const twoColumn =
    /Adjustable Rate Rider.{0,25}Condominium Rider.{0,25}(?:1-4 Family Rider.{0,25})?Planned Unit Development Rider/i.test(
      words,
    )
  for (const a of found) {
    if (twoColumn && !va) {
      const b = found.filter((p) => p.x - a.x > 440 && p.x - a.x < 820 && Math.abs(p.y - a.y) <= 7)
      const below = (box, n) =>
        found.filter((p) => Math.abs(p.x - box.x) <= 5 && p.y - box.y >= 49 * n && p.y - box.y <= 63 * n)
      if (b.length === 1) {
        const left = below(a, 1),
          right = below(b[0], 1)
        if (left.length === 1 && right.length === 1 && Math.abs(left[0].y - right[0].y) < 7) {
          if (second && /1-4 Family Rider/i.test(words)) {
            const bottom = below(a, 2),
              other = below(b[0], 2)
            if (bottom.length === 1 && other.length === 1 && Math.abs(bottom[0].y - other[0].y) < 7)
              grids.push({
                adjustable: a.checked,
                condo: b[0].checked,
                pud: right[0].checked,
                second: bottom[0].checked,
              })
          } else if (!second && four && /Other\(s\)/i.test(words)) {
            grids.push({ adjustable: a.checked, condo: b[0].checked, pud: left[0].checked })
          }
        }
      }
    }
    if (second && va && /Second Home Rider.{0,20}VA Rider/i.test(words)) {
      const col = found
        .filter((p) => Math.abs(p.x - a.x) <= 4 && p.y >= a.y && p.y - a.y < 126)
        .sort((u, v) => u.y - v.y)
      if (
        col.length === 3 &&
        col
          .slice(1)
          .every(
            (p, i) =>
              p.y - col[i].y >= 50 &&
              p.y - col[i].y <= 62 &&
              found.some((l) => a.x - l.x > 430 && a.x - l.x < 680 && Math.abs(l.y - p.y) < 5),
          )
      )
        grids.push({ condo: a.checked, pud: col[1].checked, va: col[2].checked })
    }
    const row = found.filter((b) => b.x >= a.x && Math.abs(b.y - a.y) <= 7).sort((p, q) => p.x - q.x)
    if (
      row.length !== (four ? 2 : 3) ||
      row.slice(1).some((b, i) => b.x - row[i].x < 330 || b.x - row[i].x > 760)
    )
      continue
    const cols = row.map((b) =>
      found
        .filter((p) => Math.abs(b.x - p.x) <= 5 && p.y >= b.y && p.y - b.y <= 130)
        .sort((p, q) => p.y - q.y),
    )
    // Two full columns and a single Other box. Ignore a short frame formed
    // between the lower two boxes only if both rows align to column one.
    if (
      second &&
      va &&
      cols.map((col) => col.length).join() === '3,4,1' &&
      cols[0].every((b, i) => Math.abs(b.y - cols[1][i === 2 ? 3 : i].y) < 5)
    )
      cols[1].splice(2, 1)
    if (cols.some((col) => col.some((p, i) => i && (p.y - col[i - 1].y < 28 || p.y - col[i - 1].y > 63))))
      continue
    const shape = cols.map((col) => col.length).join()
    if (four && shape === '2,2')
      grids.push({ adjustable: a.checked, condo: row[1].checked, pud: cols[0][1].checked })
    if (!second && !va && shape === '2,1,1')
      grids.push({ adjustable: a.checked, condo: row[1].checked, pud: row[2].checked })
    if (second && va && ['2,2,2', '3,2,2'].includes(shape))
      grids.push({
        adjustable: a.checked,
        condo: row[1].checked,
        pud: cols[1][1].checked,
        second: row[2].checked,
        va: cols[2][1].checked,
      })
    if (second && !va && shape === '3,2,1')
      grids.push({
        adjustable: a.checked,
        condo: row[1].checked,
        pud: cols[1][1].checked,
        second: cols[0][2].checked,
      })
    if (second && va && shape === '3,3,1')
      grids.push({
        adjustable: a.checked,
        condo: row[1].checked,
        pud: cols[1][1].checked,
        second: cols[0][2].checked,
        va: cols[1][2].checked,
      })
  }
  const result = {}
  for (const grid of grids) {
    for (const [key, value] of Object.entries(grid)) {
      if (value === null) continue
      if (key in result && result[key] !== value) throw Error('Conflicting rider boxes')
      result[key] = value
    }
  }
  return result
}
async function mapPreparedRecord({ input, readCaptureBytes, ocr, writeJson, writeRelationship }) {
  const docs = input.captures.captures
  if (docs.length !== 1) throw Error('Expected one recorded instrument')
  const { name, request } = docs[0]
  const ref = /^(?:dt|mtg)-(\d+)-(\d+)-(\d+)-(\d{8})$/.exec(name)
  if (
    !ref ||
    +ref[3] < 1 ||
    request.method !== 'GET' ||
    Object.keys(request).some((k) => !['method', 'url', 'multiValueQueryString'].includes(k)) ||
    Object.keys(request.multiValueQueryString ?? {}).join() !== 'g' ||
    request.multiValueQueryString.g.length !== 1 ||
    !/^0\.\d+$/.test(request.multiValueQueryString.g[0]) ||
    request.url !== 'https://rod.wilson-co.com/External/HTML5Viewer/wscottfilexfer.asmx/RetrieveCachedPDF'
  )
    throw Error('Missing public instrument')
  const [, book, page, count, day] = ref
  const partial = name.startsWith('mtg-')
  if (!input.capture_documents?.[name]) throw Error('Missing embedded instrument')
  const bytes = readCaptureBytes(name)
  const pages = ocr(bytes, { engines: true, pages: Math.min(4, +count) })
  if (pages.length !== Math.min(4, +count) || pages.some((p) => !text(p.vision || p.tesseract || p.livetext)))
    throw Error('Missing in-scope page')
  for (const [i, p] of pages.entries()) {
    const numbers = Object.values(p).flatMap((v) =>
      [...v.matchAll(/\bPage (\d+) of (\d+)\b/gi)].map((m) => [+m[1], +m[2]]),
    )
    // The Wilson viewer preserves the entire instrument's page count even
    // when Print Selected Pages contains only the first four scans.
    if (
      !numbers.some(([n, total]) => n === i + 1 && total === +count) ||
      numbers.some(([n, total]) => total === +count && n !== i + 1)
    )
      throw Error('Missing or conflicting recorded page')
  }
  const readings = [text(pages.map((p) => p.vision || p.tesseract || p.livetext).join(' '))]
  if (pages.every((p) => p.livetext)) readings.push(text(pages.map((p) => p.livetext).join(' ')))
  const fronts = Object.values(pages[0]).map(text)
  const stamps = fronts.flatMap((t) => [...t.matchAll(/\bBK\s*(\d+)\s*P[GA]\s*(\d+)\s*-\s*(\d+)/gi)])
  if (
    !stamps.length ||
    stamps.some((m) => m[1] !== book || m[2] !== page || +m[3] - Number(page) + 1 !== Number(count)) ||
    !fronts.some((t) => /Wilson,? (?:NC|North Carolina).{0,100}Register of Deeds/i.test(t))
  )
    throw Error('Clerk stamp conflict')
  const recording_date = unique(
    fronts.flatMap((t) =>
      [...t.matchAll(/\bRecorded:\s*(?:\$[0-9.,]+ )?(\d{1,2}\/\d{1,2}\/\d{4})\b/gi)].map((m) => date(m[1])),
    ),
    'recording date',
  )
  const t = readings[0]
  if (readings.some((x) => /\b(?:CREDIT LIMIT|LINE OF CREDIT|REVOLVING CREDIT|MAXIMUM PRINCIPAL)\b/i.test(x)))
    throw Error('Credit limit cannot establish note principal')
  if (readings.some((x) => /PERFORMANCE DEED OF TRUST|INVESTMENT PAYMENT|FORWARD SALE OPTION/i.test(x)))
    throw invalidSourceRecord;
  if (
    recording_date.replace(/-/g, '') !== day ||
    !(partial
      ? /PARTIAL CLAIM MORTGAGE THIS SUBORDINATE MORTGAGE/i.test(t) &&
        /FHA Case No/i.test(t) &&
        /note dated the same date as this Security Instrument/i.test(t)
      : /\bDEED OF TRUST\b/i.test(t) && /\bpromissory note\b/i.test(t)) ||
    /\b(?:TRACT|PARCEL) (?:TWO|2)\b/i.test(t)
  )
    throw invalidSourceRecord;

  const jurisdictions = readings.flatMap((r) =>
    [...r.matchAll(/located in the County (?!SEE LEGAL DESCRIPTION)(?:of )?([A-Z'-]+)/gi)].map((m) =>
      upper(m[1]),
    ),
  )
  if (jurisdictions.some((x) => x !== 'WILSON')) throw Error('Conflicting collateral jurisdiction')

  for (const [i, p] of pages.entries())
    for (const v of Object.values(p)) {
      for (const m of text(v).matchAll(/Book: *(\d+) Page: *(\d+) Seq: *(\d+)/gi)) {
        if (m[1] !== book || m[2] !== page || +m[3] !== i + 1) throw Error('Conflicting scan footer')
      }
    }
  const dates = (re) => readings.flatMap((t) => [...t.matchAll(re)].map((m) => date(m[1])))

  if (
    partial &&
    pages.some(
      (p, i) =>
        !Object.values(p).some((v) =>
          text(v).includes('Book: ' + book + ' Page: ' + page + ' Seq: ' + (i + 1)),
        ),
    )
  )
    throw Error('Missing recorded mortgage sequence')
  const note_date = partial
    ? unique(dates(/SUBORDINATE MORTGAGE .{1,45}? is given on ([A-Z]+ \d{1,2}, \d{4})/gi), 'same-day note')
    : unique(
        dates(/promissory note (?:signed by Borrower and )?dated\.? ([a-z]+ \d{1,2}[.,] ?\d{4})/gi),
        'note date',
      )
  const end_date = partial
    ? unique(dates(/due and payable on ([A-Z]+ \d{1,2}, \d{4})/gi), 'maturity')
    : unique(
        dates(/(?:in full not later than|MATURITY DATE(?: FOR SUCH DEBT)?:) ([a-z]+ \d{1,2}[.,] ?\d{4})/gi),
        'maturity',
      )
  if (note_date > recording_date || end_date <= note_date) throw Error('Invalid dates')

  let amount
  if (partial) {
    const sums = readings.flatMap((t) =>
      [
        ...t.matchAll(
          /Borrower owes Lender the principal sum of ([A-Z -]+?) DOLLARS AND (\d\d) CENTS \(U\.S\. \$([\d.,]+)\)/gi,
        ),
      ].flatMap((m) => [spelled(m[1]) * 100 + Number(m[2]), digits(m[3])]),
    )
    if (/credit limit|line of credit|revolving credit/i.test(t)) throw Error('Ambiguous principal')
    amount = unique(sums, 'partial claim principal') / 100
    if (!(amount > 0)) throw invalidSourceRecord;
  } else amount = principal(readings)
  const rider = riders(bytes, pages)
  if (rider.va && /FHA DEED OF TRUST|MODIFIED FOR FHA/i.test(t)) throw invalidSourceRecord;
  const { site, literal } = situs(readings)
  if (jurisdictions.length) site.county_name = 'Wilson'
  const parcel = parcelId(readings)
  const lenderReadings = partial
    ? readings.flatMap((t) =>
        [...t.matchAll(/given to the (Secretary of Housing and Urban Development), whose address is/gi)].map(
          (m) => upper(m[1]),
        ),
      )
    : readings.flatMap((t) =>
        [...t.matchAll(/\bLender["'”]{1,2}\s*is (.{2,120}?)\.?(?: documents of)? Lender\s*is\s*a/gi)].map(
          (m) => upper(m[1]).replace(/, A [A-Z ]+ BANK, A CORPORATION$/, ''),
        ),
      )
  const lender_name = unique(lenderReadings, 'lender')
  const trustees = readings.flatMap((t) =>
    [
      ...t.matchAll(
        /\([BCD]\) ["'”]*Trustee["'”‘]*\s*is ([A-Z][A-Z0-9 ,&.'-]{1,95}?)\.?(?= (?:Trustee|Submitted electronically|NORTH CAROLINA|The term|\())/gi,
      ),
    ].map((m) => text(m[1])),
  )
  const trustee_name = trustees.length ? unique(trustees, 'trustee') : null

  const borrowers = partial
    ? identify(
        unique(
          readings.flatMap((t) =>
            [...t.matchAll(/mortgagor is ([A-Z .'-]+?) AND SPOUSE, ([A-Z .'-]+?) \(["“]?Borrower/gi)].map(
              (m) => upper(m[1]) + ' AND ' + upper(m[2]),
            ),
          ),
          'mortgagors',
        ),
      )
    : parties(readings)
  if (borrowers.some((b) => b?.name && [lender_name, upper(trustee_name)].includes(b.name)))
    throw Error('Conflicting borrower roles')
  const link = (type, from, to) => writeRelationship({ name: 'rel_' + from + '_' + to, type, from, to })
  await writeJson('source_http_request', request)
  await link('source_http_request_has_source_document', 'source_http_request', input.capture_documents[name])
  async function emit(type, value) {
    await writeJson(type, value)
    await link(type + '_has_source_http_request', type, 'source_http_request')
  }
  await emit('normalized_address', site)
  if (parcel) await emit('parcel', { parcel_identifier: parcel })
  await emit('deed', { book, page, deed_type: partial ? 'Mortgage' : 'Deed of Trust' })

  await emit('loan', {
    loan_identifier: '37195:' + book + '/' + page,
    loan_amount: amount,
    note_amount: amount,
    note_date,
    recording_date,
    end_date,
    lender_name,
    borrower_count: borrowers.length,
    property_address_as_written: literal,
    mers_mortgage_identification_number: minNumber(readings),
    planned_unit_development_rider_indicator: rider.pud ?? null,
    condominium_rider_indicator: rider.condo ?? null,
    loan_closing_date: null,
    interest_rate_type: rider.adjustable ? 'Adjustable' : null,
    lien_priority_type: null,
    loan_purpose_type: /PURCHASE MONEY DEED OF TRUST/i.test(t) ? 'Purchase' : null,
    loan_term_months: null,
    mortgage_type: partial
      ? 'Fha'
      : rider.va
        ? 'Va'
        : /FHA DEED OF TRUST|MODIFIED FOR FHA/i.test(t)
          ? 'Fha'
          : null,
    note_rate_percent: null,
    prepayment_penalty_indicator: null,
    trustee_name,
    occupancy: rider.second ? 'SecondHome' : null,
  })
  await link('loan_has_address', 'loan', 'normalized_address')
  await link('loan_has_deed', 'loan', 'deed')
  if (parcel) await link('parcel_has_loan', 'parcel', 'loan')
  for (const [i, borrower] of borrowers.entries()) {
    if (!borrower) continue
    const type = borrower.name ? 'company' : 'person'
    if (borrower.name && borrower.name === lender_name) throw Error('Conflicting party roles')
    const k = type + '_' + i
    await writeJson(k, borrower)
    await link(type + '_has_source_http_request', k, 'source_http_request')
    await link(type + '_has_loan', k, 'loan')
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
