// Dallas's Sharp scans contain one monochrome CCITT image per page. Render
// just the selected newspaper column to avoid mixing unrelated instruments.
// The original minutes remain intact as the embedded source.
function noticeColumn(bytes, page, box, scale) {
  let raw = ''
  for (let i = 0; i < bytes.length; i += 8192)
    raw += String.fromCharCode(...bytes.subarray(i, i + 8192))
  const start = raw.indexOf('/Name /Img' + page + '\n')
  const marker = raw.indexOf('\nstream\n', start)
  const end = raw.indexOf('\nendstream', marker)
  if (start < 0 || marker < 0 || end < 0) throw Error('Missing scanned notice image')
  const info = raw.slice(start, marker)
  const size = /\/Columns (\d+) \/Rows (\d+)/.exec(info)
  if (!size || !info.includes('/CCITTFaxDecode') || !info.includes('/K -1'))
    throw Error('Unsupported scan')
  const [x, y, right, bottom] = box
  const w = Number(size[1]),
    h = Number(size[2])
  if (
    !Number.isSafeInteger(w * h) ||
    w * h > 30000000 ||
    x < 0 ||
    y < 0 ||
    right > w ||
    bottom > h ||
    x >= right ||
    y >= bottom
  )
    throw Error('Invalid notice column')
  const image = bytes.subarray(marker + 8, end)
  const draw = [w * scale, 0, 0, h * scale, -x * scale, (bottom - h) * scale, 'cm /Scan Do'].join(
    ' ',
  )
  const pieces = []
  let length = 0
  const append = (v) => {
    const b = typeof v === 'string' ? Buffer.from(v) : v
    pieces.push(b)
    length += b.length
  }
  const offsets = [0]
  const obj = (...chunks) => {
    const n = offsets.length
    offsets.push(length)
    append(n + ' 0 obj\n')
    for (const c of chunks) append(c)
    append('\nendobj\n')
  }
  append('%PDF-1.4\n')
  obj('<< /Type /Catalog /Pages 2 0 R >>')
  obj('<< /Type /Pages /Kids [3 0 R] /Count 1 >>')
  obj(
    '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ' +
      (right - x) * scale +
      ' ' +
      (bottom - y) * scale +
      '] /Resources << /XObject << /Scan 4 0 R >> >> /Contents 5 0 R >>',
  )
  obj(
    '<< /Type /XObject /Subtype /Image /Filter /CCITTFaxDecode /DecodeParms << /K -1 /Columns ' +
      w +
      ' /Rows ' +
      h +
      ' >> /Width ' +
      w +
      ' /Height ' +
      h +
      ' /BitsPerComponent 1 /ColorSpace /DeviceGray /Length ' +
      image.length +
      ' >>\nstream\n',
    image,
    '\nendstream',
  )
  obj('<< /Length ' + draw.length + ' >>\nstream\n' + draw + '\nendstream')
  const xref = length
  append('xref\n0 6\n0000000000 65535 f \n')
  for (const off of offsets.slice(1)) append(String(off).padStart(10, '0') + ' 00000 n \n')
  append('trailer\n<< /Size 6 /Root 1 0 R >>\nstartxref\n' + xref + '\n%%EOF')
  return Buffer.concat(pieces)
}
const endpoint =
  'https://gis.gastoncountync.gov/publicgis/rest/services/PublicGIS/Parcels/MapServer/11/query'
const clean = (value) =>
  String(value ?? '')
    .toUpperCase()
    .trim()
    .replace(/\s+/g, ' ')
const suffixes = {
  ROAD: 'Rd',
  STREET: 'St',
  LANE: 'Ln',
  COURT: 'Ct',
  BOULEVARD: 'Blvd',
  AVENUE: 'Ave',
  TERRACE: 'Ter',
  CIRCLE: 'Cir',
  HIGHWAY: 'Hwy',
  DRIVE: 'Dr',
  PARKWAY: 'Pkwy',
  PLACE: 'Pl',
  TRAIL: 'Trl',
  LOOP: 'Loop',
  WAY: 'Way',
}
function address(street, city, state, zip, unit = '') {
  const parts = clean(street).replace(/\./g, '').split(' ')
  const number = parts.shift()
  const direction = /^(?:N|S|W|E|NE|NW|SE|SW)$/
  const pre = direction.test(parts[0]) ? parts.shift() : null
  const post = direction.test(parts[parts.length - 1]) ? parts.pop() : null
  const last = parts.pop()
  const suffix = suffixes[last] || Object.values(suffixes).find((x) => x.toUpperCase() === last)
  if (
    !/^\d+[A-Z]?$/.test(number) ||
    !suffix ||
    !parts.length ||
    !city ||
    !/^[A-Z]{2}$/.test(state) ||
    !/^\d{5}(?:-?\d{4})?$/.test(zip) ||
    /\b(?:UNIT|APT|STE)\b|#/.test(parts.join(' '))
  )
    throw Error('Ambiguous or incomplete address')
  const plus = String(zip).replace('-', '').slice(5)
  return {
    country_code: 'US',
    street_number: number,
    street_name: parts.join(' '),
    street_suffix_type: suffix,
    street_pre_directional_text: pre,
    street_post_directional_text: post,
    route_number: null,
    unit_identifier: clean(unit).replace(/^#/, '') || null,
    city_name: clean(city),
    state_code: state,
    postal_code: String(zip).slice(0, 5),
    plus_four_postal_code: plus && plus !== '0000' ? plus : null,
  }
}
function readParcel(data, id) {
  if (data.error || data.exceededTransferLimit || data.features?.length !== 1)
    throw Error('Expected one unambiguous Gaston parcel')
  const p = data.features[0].attributes
  if (
    p.PIN !== id ||
    !/^\d{4}-\d{2}-\d{4}$/.test(id) ||
    p.AKPAR !== p.PID ||
    !p.AKPAR ||
    p.STATE !== 'NC' ||
    clean(p.WHOLE_ADDRESS) !== clean(p.PHYSSTRADD)
  )
    throw Error('Parcel or situs conflict')
  const situs = { ...address(p.PHYSSTRADD, p.POSTAL, p.STATE, p.ZIP), county_name: 'Gaston' }
  return { p, situs }
}
export async function handler({
  input,
  readCapture,
  readCaptureBytes,
  ocr,
  writeJson,
  writeRelationship,
}) {
  const request = input.captures.captures.find((c) => c.name === 'parcel').request
  const id = /^PIN='([0-9-]+)'$/.exec(request.multiValueQueryString?.where?.[0])?.[1]
  if (
    request.url !== endpoint ||
    !id ||
    [input.captures.request_identifier, input.parcel?.parcel_identifier].some(
      (x) => x != null && x !== id,
    )
  )
    throw Error('Unexpected Gaston parcel request')
  const { p, situs } = readParcel(JSON.parse(await readCapture('parcel')), id)
  let sequence = 0
  const link = (type, from, to) => writeRelationship({ type, name: 'rel_' + ++sequence, from, to })
  async function put(type, data, name = type, source = 'source_http_request') {
    await writeJson(name, data)
    await link(type + '_has_source_http_request', name, source)
    return name
  }
  await writeJson('source_http_request', request)
  await put('normalized_address', situs)
  await put('parcel', { parcel_identifier: id })
  const documents = input.captures.captures.filter((c) => c.name.startsWith('minutes-'))
  if (documents.length !== 1) throw Error('Expected one matched municipal exhibit')
  const doc = documents[0]
  if (
    !doc ||
    !/^https:\/\/(?:www\.dallasnc\.net|webgen1files1\.revize\.com\/dallasnc)\/Documents\/Government\/Board%20Agendas%20and%20Minutes\/\d{4}\/Minutes\/[^/]+\.pdf$/i.test(
      doc.request.url,
    )
  )
    throw Error('Unexpected municipal source')
  const coords = doc.name.split('-').slice(1).map(Number)
  if (coords.length !== 10 || !coords.every(Number.isSafeInteger))
    throw Error('Missing notice regions')
  const pdf = readCaptureBytes(doc.name)
  const scan = (offset, scale) =>
    clean(ocr(noticeColumn(pdf, coords[offset], coords.slice(offset + 1, offset + 5), scale))[0])
  const main = scan(0, 0.8)
  const confirmation = scan(0, 1)
  const repeat = scan(5, 0.8)
  // The first book/page in the deed-of-trust recital controls. Later
  // references are to a plat and the prior conveyance of the parent tract.
  function instrument(text) {
    const recital = text.split(/\b(?:DEFAULT|IMPROVEMENTS|LEGAL DESCRIPTION)\b/)[0]
    const refs = [...recital.matchAll(/\bBOOK (\d+) .{0,5}?PAGE (\d+)\b/g)]
    if (
      refs.length !== 1 ||
      !text.includes('DEED OF TRUST') ||
      !text.includes('NOTICE OF SUBSTITUTE') ||
      !text.includes('GASTON COUNTY') ||
      !text.includes('NORTH CAROLINA') ||
      !/[A-Z]+ \d{1,2}, \d{4}/.test(text)
    )
      throw Error('Ambiguous or incomplete trustee recital')
    return refs[0].slice(1)
  }
  const [book, page] = instrument(main)
  if (instrument(confirmation).join('/') !== book + '/' + page)
    throw Error('Inconsistent recording reference')
  const legal = /^(.+?) L (\d+)\b/.exec(clean(p.LEGDESC_1))
  const plat = /PLAT BOOK (\d+),? PAGE (\d+)\b/.exec(main)
  if (
    !legal ||
    !plat ||
    +plat[1] !== +p.PLAT_BOOK ||
    +plat[2] !== +p.PLAT_PAGE ||
    !main.replace(/[.,]/g, '').includes('LOT ' + legal[2] + ' ' + legal[1] + ' SUB')
  )
    throw Error('Legal description conflicts with parcel')
  // Require two renderings of the same notice and an independent address
  // reading from the repeat publication. Do not substitute a fuzzy street.
  const prior = /\bBOOK (\d+)\b/.exec(main.split('PLAT BOOK')[1])
  const street = /\bONLY: (\d+ [A-Z' -]+)[,:.]/.exec(repeat)?.[1]
  if (
    !prior ||
    repeat.match(/\bONLY: \d+ /g)?.length !== 1 ||
    main.match(/\bNOTICE OF SUBSTITUTE/g)?.length !== 1 ||
    !repeat.includes('BOOK ' + prior[1] + ' ') ||
    !street ||
    !repeat.includes('NC ' + situs.postal_code) ||
    !main.includes('ONLY: ' + situs.street_number + ' ') ||
    !main.includes(situs.city_name + ', NC ') ||
    !repeat.includes('GASTON COUNTY')
  )
    throw Error('Notice publications do not agree')
  const parsed = { ...address(street, p.POSTAL, p.STATE, p.ZIP), county_name: 'Gaston' }
  if (JSON.stringify(parsed) !== JSON.stringify(situs)) throw Error('Collateral street conflict')
  await writeJson('source_http_request_notice', doc.request)
  await put(
    'loan',
    {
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
      mers_mortgage_identification_number: null,
      loan_term_months: null,
      interest_rate_type: null,
      trustee_name: null,
      condominium_rider_indicator: null,
      planned_unit_development_rider_indicator: null,
      loan_identifier: '37071:' + book + '-' + page,
      property_address_as_written: null,
    },
    'loan',
    'source_http_request_notice',
  )
  await put(
    'deed',
    { book, page, deed_type: 'Deed of Trust' },
    'deed',
    'source_http_request_notice',
  )
  await link('loan_has_address', 'loan', 'normalized_address')
  await link('parcel_has_loan', 'parcel', 'loan')
  await link('loan_has_deed', 'loan', 'deed')
}
