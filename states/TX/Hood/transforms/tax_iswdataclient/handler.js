const host = 'https://iswdataclient.azurewebsites.net'
const detail = host + '/webProperty.aspx'
const bills = host + '/webPropertyTaxes.aspx'
const valid = id => typeof id === 'string' && /^[1-9]\d{0,8}$/.test(id)
const key = id => 'R' + id.padStart(9, '0')
const query = id => ({ dbkey: ['HOODCAD'], id: [key(id)] })
const clean = value => value.replace(/\s+/g, ' ').trim()
const upper = value => clean(value).toUpperCase()
const bad = /\b(?:NO NAME|REDACTED|TEST|ADDRESS|UNNAMED|UNASSIGNED|NOT ASSIGNED|NO SITUS|VACANT|UNKNOWN|UNK|NONE|NA|N A|TBD|T B D|MISSING|MULTIPLE|VARIOUS|PENDING|NULL|CONFIDENTIAL|UNAVAILABLE)\b|^X+$/
const pdfPath = /^\/temp\/doc\/[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}\.pdf$/i

function identify($, raw, id) {
  const value = selector => {
    const nodes = $(selector)
    if (nodes.length !== 1) throw Error('Missing or ambiguous ' + selector)
    return clean(nodes.text())
  }
  if (!valid(id) || !raw.includes('HOOD CENTRAL APPRAISAL DISTRICT') ||
      /sessionid=|__RequestVerificationToken|access_token|captcha|csrf|<input[^>]*password/i.test(raw) ||
      value('#ucidentification_webprop_id') !== key(id) ||
      [...raw.matchAll(/[?&](?:amp;)?id=(R\d+)/gi)].some(m => m[1] !== key(id)))
    throw invalidSourceRecord;
  const geo = value('#ucidentification_webprop_geoid')
  if (!/^[A-Z0-9.-]+$/.test(geo) || !/[1-9]/.test(geo)) throw Error('Missing geographic ID')
  return { geo, value }
}

function site($, raw, id) {
  const { geo, value } = identify($, raw, id)
  const situs = /^SITUS: ([A-Z0-9][A-Z0-9 .'-]+) ([1-9]\d{0,5}[A-Z]?)$/.exec(upper(value('#webprop_situs')))
  const legal = value('#webprop_desc').replace(/^Legal:\s*/, '')
  if (!situs || !/[A-Z]/.test(situs[1]) || bad.test(situs[1]) ||
      /\b(?:APT|UNIT|SUITE|BLDG|STE|P\.?O\.? BOX|LOT|[NS][EW]?|[EW])\b/.test(situs[1]) ||
      /\b(?:CONDO(?:S|MINIUMS?)?|APT|SUITE)\b/i.test(legal))
    throw invalidSourceRecord;
  return { geo, value, legal, street: situs[1], number: situs[2] }
}

// Bounded DEFLATE decoder for the PDF page streams in the standalone CLI runtime.
function inflate(bytes) {
  if ((bytes[0] & 15) !== 8 || bytes[1] & 32) throw Error('Unexpected PDF compression');
  let cursor = 2,
    bits = 0,
    count = 0;
  const output = new Uint8Array(512 * 1024);
  let length = 0;
  function read(width) {
    while (count < width) {
      if (cursor >= bytes.length) throw Error('Short PDF stream');
      bits |= bytes[cursor++] << count;
      count += 8;
    }
    const value = bits & ((1 << width) - 1);
    bits >>>= width;
    count -= width;
    return value;
  }
  // Canonical Huffman codes, in DEFLATE transmission order.
  function decoder(widths) {
    const max = Math.max(...widths);
    const table = new Uint32Array(1 << max);
    let code = 0;
    for (let n = 1; n <= max; n++) {
      code <<= 1;
      for (let symbol = 0; symbol < widths.length; symbol++) {
        if (widths[symbol] !== n) continue;
        let reversed = 0;
        for (let i = 0; i < n; i++) reversed = (reversed << 1) | ((code >> i) & 1);
        for (let i = reversed; i < table.length; i += 1 << n) table[i] = (symbol << 5) | n;
        code++;
      }
    }
    return () => {
      while (count < max) {
        if (cursor >= bytes.length) throw Error('Truncated code');
        bits |= bytes[cursor++] << count;
        count += 8;
      }
      const entry = table[bits & (table.length - 1)];
      if (!entry) throw Error('Bad Huffman code');
      bits >>>= entry & 31;
      count -= entry & 31;
      return entry >>> 5;
    };
  }
  let final;
  do {
    final = read(1);
    const kind = read(2);
    if (kind === 0) {
      read(count % 8);
      const size = read(16);
      if ((size ^ read(16)) !== 65535 || length + size > output.length)
        throw Error('Bad stored block');
      for (let i = 0; i < size; i++) output[length++] = read(8);
      continue;
    }
    let literal, distance;
    if (kind === 1) {
      literal = decoder(
        Array.from({ length: 288 }, (_, i) => (i < 144 ? 8 : i < 256 ? 9 : i < 280 ? 7 : 8)),
      );
      distance = decoder(Array(32).fill(5));
    } else if (kind === 2) {
      const nl = read(5) + 257,
        nd = read(5) + 1,
        nc = read(4) + 4;
      const order = [16, 17, 18, 0, 8, 7, 9, 6, 10, 5, 11, 4, 12, 3, 13, 2, 14, 1, 15];
      const widths = Array(19).fill(0);
      for (let i = 0; i < nc; i++) widths[order[i]] = read(3);
      const next = decoder(widths),
        lengths = [];
      while (lengths.length < nl + nd) {
        const symbol = next();
        if (symbol < 16) lengths.push(symbol);
        else {
          const n = symbol === 16 ? 3 + read(2) : symbol === 17 ? 3 + read(3) : 11 + read(7);
          for (let i = 0; i < n; i++) lengths.push(symbol === 16 ? lengths.at(-1) : 0);
        }
      }
      literal = decoder(lengths.slice(0, nl));
      distance = decoder(lengths.slice(nl));
    } else throw Error('Bad block type');
    while (true) {
      const key = literal();
      if (key === 256) break;
      if (length >= output.length) throw Error('PDF stream too large');
      if (key < 256) {
        output[length++] = key;
        continue;
      }
      const l = key - 257;
      const shift = (l >> 2) - 1;
      const size = l < 8 ? l + 3 : l === 28 ? 258 : 3 + ((4 + (l & 3)) << shift) + read(shift);
      const d = distance();
      const extra = (d >> 1) - 1;
      const back = d < 4 ? d + 1 : 1 + ((2 + (d & 1)) << extra) + read(extra);
      if (back > length || length + size > output.length || d >= 30 || l > 28)
        throw Error('Invalid PDF back-reference');
      for (let j = 0; j < size; j++) {
        output[length] = output[length - back];
        length++;
      }
    }
  } while (!final);
  return output.subarray(0, length);
}

import * as cheerio from 'cheerio'

// Read only the public ActiveReports notice's page content, never font
// streams. Locate the value aligned to Street Address, away from owner mail.
function noticeAddress(bytes, id, record, statement) {
  const latin = data => {
    let s = ''
    for (let i = 0; i < data.length; i += 4096) s += String.fromCharCode(...data.subarray(i, i + 4096))
    return s
  }
  const pdf = latin(bytes)
  if (!pdf.startsWith('%PDF-1.4') || !pdf.trimEnd().endsWith('%%EOF') || pdf.includes('/Encrypt') ||
      !pdf.includes('/Producer (ActiveReports')) throw Error('Unexpected district PDF')
  const refs = [...pdf.matchAll(/\/Contents (\d+) 0 R/g)]
  if (!refs.length || refs.length > 10 || refs.length !== pdf.match(/\/Type \/Page\b/g)?.length)
    throw Error('Unexpected PDF page count')
  const values = refs.map(([,ref]) => {
    const stream = new RegExp('\\n' + ref + ' 0 obj\\s*<<\\s*/Filter /FlateDecode\\s*/Length (\\d+) 0 R\\s*>>\\s*stream\\r?\\n').exec(pdf)
    const length = stream && Number(new RegExp('\\n' + stream[1] + ' 0 obj\\s+(\\d+)\\s+endobj').exec(pdf)?.[1])
    if (!length || length > 200000) throw Error('Missing PDF page')
    const start = stream.index + stream[0].length
    if (!/^\s*endstream/.test(pdf.slice(start + length))) throw Error('Truncated PDF page')
    const page = latin(inflate(bytes.subarray(start, start + length)))
    const cells = [...page.matchAll(/([\d.]+) ([\d.]+) Tm\s*\/F\d+ 1 Tf\s*0 Tc\s*\(([^()\\]*)\) Tj/g)]
      .map(m => ({ x: +m[1], y: +m[2], text: upper(m[3]) }))
    if (statement) {
      const field = prefix => {
        const hits = cells.filter(c => c.text.startsWith(prefix))
        if (hits.length !== 1) throw Error('Missing or duplicate statement ' + prefix)
        return hits[0].text.slice(prefix.length)
      }
      if (field('PROP ID: ') !== key(id) || field('GEOID: ') !== record.geo) throw invalidSourceRecord;
      return field('SITUS: ')
    }
    const ids = cells.filter(c => c.text.startsWith('PROPERTY ID:'))
    const labels = cells.filter(c => c.text === 'STREET ADDRESS:')
    if (ids.length !== 1 || ids[0].text !== 'PROPERTY ID: R' + id + ' / GEO ID: ' + record.geo ||
        labels.length !== 1) throw invalidSourceRecord;
    const lines = cells.filter(c => Math.abs(c.y - labels[0].y) < 1 && c.x > labels[0].x + 30)
    if (lines.length !== 1) throw Error('Ambiguous notice address')
    return lines[0].text
  })
  if (new Set(values).size !== 1) throw Error('Conflicting notice pages')
  const m = /^([1-9]\d*[A-Z]?) (.+?) (RD|ST|DR|CT|LN|CIR|TRL|BLVD|HWY|AVE|WAY|PL|PKWY|CV|LOOP|TER)(?: (0+|7[5-9]\d{3})(?:-(\d{4}))?)?$/.exec(values[0])
  if (!m || m[1] !== record.number || m[2] !== record.street) throw invalidSourceRecord;
  return { street_number: m[1], street_name: m[2], street_suffix_type: m[3][0] + m[3].slice(1).toLowerCase(),
    street_pre_directional_text: null, street_post_directional_text: null, unit_identifier: null, route_number: null,
    county_name: 'Hood', state_code: 'TX', country_code: 'US', city_name: null,
    postal_code: m[4]?.startsWith('7') ? m[4] : null, plus_four_postal_code: m[4]?.startsWith('7') && m[5] || null }
}

function table($, first, width) {
  const headers = $('th').toArray().filter(th => clean($(th).text()) === first && $(th).parent().children('th').first().text().trim() === first)
  if (headers.length !== 1) throw Error('Expected one ' + first + ' table')
  const rows = $(headers[0]).closest('table').find('tr').toArray().map(tr =>
    $(tr).children('td,th').toArray().map(cell => clean($(cell).text())))
  if (rows[0]?.[0] !== first || rows.some(row => row.length !== width)) throw invalidSourceRecord;
  return rows
}

async function mapPreparedRecord({ input, readCapture, readCaptureBytes, writeJson, writeRelationship }) {
  const caps = input.captures.captures
  const id = caps[0]?.request.multiValueQueryString?.id?.[0]?.replace(/^R0*/, '')
  const statement = caps[1]?.name === 'statement'
  const document = statement ? 'statement' : 'notice'
  if (!valid(id) || caps.length !== 3) throw invalidSourceRecord;
  const edges = []
  const link = (type, from, to) => edges.push({ type, from, to, name: 'rel_' + from + '_' + to })
  async function emit(type, value, name = type, sources = ['appraisal']) {
    await writeJson(name, value)
    for (const source of sources) await link(type + '_has_source_http_request', name, 'source_http_request_' + source)
    return name
  }
  for (const [i, cap] of caps.entries()) {
    const { name, request: req } = cap
    if (name !== ['appraisal',document,'bills'][i] || req.method !== 'GET' ||
        (i === 1 ? !req.url.startsWith(host + '/') || !pdfPath.test(req.url.slice(host.length)) || req.multiValueQueryString :
          req.url !== (i ? bills : detail) || JSON.stringify(req.multiValueQueryString) !== JSON.stringify(query(id))))
      throw invalidSourceRecord;
    const nameReq = 'source_http_request_' + name
    await writeJson(nameReq, req)
    await link('source_http_request_has_source_document', nameReq, input.capture_documents[name])
  }
  const raw = await readCapture('appraisal')
  const $ = cheerio.load(raw)
  const record = site($, raw, id)
  const { legal, value } = record
  if (statement !== ($('#linkBtnNotice').length === 0)) throw Error('Wrong document for this account')
  if (statement) {
    const html = await readCapture('bills')
    const taxPage = cheerio.load(html)
    if (identify(taxPage, html, id).geo !== record.geo || taxPage('#linkBtnStmt').length !== 1 ||
        $('#lbPropertyTaxes').attr('href') !== 'webPropertyTaxes.aspx?dbkey=HOODCAD&id=' + key(id))
      throw invalidSourceRecord;
  }
  const address = noticeAddress(await readCaptureBytes(document), id, record, statement)
  const property = { parcel_identifier: id, property_legal_description_text: legal || null, property_type: 'LandParcel' }
  const field = name => new RegExp('(?:^|, )' + name + ': ([^,]+)', 'i').exec(legal)?.[1] || null
  if (field('Subd')) property.subdivision = field('Subd')
  const location = { township: null, range: null, section: null, lot: field('Lot'), block: field('Blk') }
  const fileUrl = page => page + '?dbkey=HOODCAD&id=' + key(id)
  await emit('file', { name: 'Hood CAD appraisal ' + key(id), original_url: fileUrl(detail) })
  await link('property_has_file', 'property', 'file')
  await emit('normalized_address', address, 'normalized_address', ['appraisal',document])
  await link('property_has_address', 'property', 'normalized_address')
  await emit('location', location)
  await link('property_has_location', 'property', 'location')
  const money = amount => {
    if (!/^\$?(?:\d+|\d{1,3}(?:,\d{3})+)(?:\.\d+)?$/.test(amount)) throw invalidSourceRecord;
    return Number(amount.replace(/[$,]/g, ''))
  }
  const billText = await readCapture('bills')
  const bill = cheerio.load(billText)
  if ($('#lbPropertyTaxes').attr('href') !== fileUrl(bills).slice(host.length + 1) ||
      bill('#hfwebprop_id').attr('value') !== key(id) || identify(bill, billText, id).geo !== record.geo)
    throw invalidSourceRecord;
  const [columns, ...history] = table($, 'Values by Year', 8)
  if (history.map(row => row[0]).join('|') !== 'Improvements|Land|Production Market|Personal|Mineral|Total Market|Agricultural Loss|Homestead / Circuit Breaker Cap Loss|Total Assessed')
    throw invalidSourceRecord;
  const current = columns[2]
  const taxes = new Map()
  if (value('#ucTabs_lbPropertyValuation') !== 'Property Year ' + current ||
      clean(bill('#ucTabs_lbPropertyValuation').text()) !== 'Property Year ' + current)
    throw invalidSourceRecord;
  for (let i = 2; i < columns.length; i++) {
    const yr = columns[i]
    if (yr === 'n/a') continue
    if (!/^(19|20)\d{2}$/.test(yr) || taxes.has(yr)) throw invalidSourceRecord;
    const [building, land, production, personal, mineral, market, loss, cap, assessed] = history.map(row => money(row[i]))
    if (market !== building + land + production + personal + mineral || assessed !== market - loss - cap)
      throw Error('Inconsistent roll values')
    const tax = { tax_year: +yr, property_building_amount: building, property_land_amount: land + production,
      property_assessed_value_amount: assessed, property_market_value_amount: market,
      monthly_tax_amount: null, period_start_date: null, period_end_date: null }
    // The combined loss column may instead be a circuit breaker.
    if (!cap || (yr === current && /\bHomestead Exempt\b/.test(value('#webprop_exemption'))))
      tax.homestead_cap_loss_amount = cap
    if (production && production >= loss) tax.agricultural_valuation_amount = production - loss
    taxes.set(yr, tax)
  }
  const [head, ...levies] = table(bill, 'Year', 8)
  if (head[2] !== 'Base Tax') throw invalidSourceRecord;
  for (const [yr, label, base, paid, due, extra, late, total] of levies) {
    if (!yr && label === 'Total Amount Due:') continue
    if (!/^(19|20)\d{2}$/.test(yr) || label !== 'All applicable taxing entities' ||
        Math.abs(money(base) - money(paid) - money(due)) > .01 ||
        Math.abs(money(due) + money(extra) + money(late) - money(total)) > .01)
      throw Error('Invalid bill entry')
    const tax = taxes.get(yr) || { tax_year: +yr, property_building_amount: null, monthly_tax_amount: null,
      period_start_date: null, period_end_date: null }
    if (tax.yearly_tax_amount != null) throw invalidSourceRecord;
    tax.yearly_tax_amount = money(base)
    taxes.set(yr, tax)
  }
  const [entityHeader, ...entities] = table($, 'Code', 6)
  if (entityHeader[2] !== 'Taxable Value') throw Error('Unexpected district columns')
  const currentTax = taxes.get(current)
  const seen = new Set()
  for (const [code, label, taxable, rate] of entities) {
    if (!code && label === 'Total Estimation') {
      currentTax.millage_rate = Number((money(rate) * 10).toFixed(7))
      continue
    }
    if (!code || !label || seen.has(code)) throw Error('Ambiguous taxing entity')
    seen.add(code)
    const category = code === 'HOD' ? 'County' : code === 'HOS' ? 'Hospital District' :
      /I\.S\.D\.| ISD$/.test(label) ? 'Independent School District' : /^CITY OF | CITY$/.test(label) ? 'Municipal' :
      code === 'LIB' ? 'Library District' : null
    const kind = { County: 'county', 'Hospital District': 'hospital', 'Independent School District': 'school', Municipal: 'city' }[category]
    if (kind) {
      const field = kind + '_taxable_value_amount'
      if (currentTax[field] != null && currentTax[field] !== money(taxable)) throw Error('Conflicting taxable amounts')
      currentTax[field] = money(taxable)
    }
  }
  if (!seen.has('HOD')) throw Error('Not a Hood County roll')
  await emit('file', { name: 'Hood CAD tax bills ' + key(id), original_url: fileUrl(bills) }, 'file_bills', ['bills'])
  await link('property_has_file', 'property', 'file_bills')
  for (const [yr, tax] of taxes) {
    const billed = tax.yearly_tax_amount != null
    const sources = [...(tax.property_building_amount == null ? [] : ['appraisal']), ...(billed ? ['bills'] : [])]
    const name = await emit('tax', tax, 'tax_' + yr, sources)
    await link('property_has_tax', 'property', name)
    if (tax.property_building_amount != null) await link('tax_has_file', name, 'file')
    if (billed) await link('tax_has_file', name, 'file_bills')
    if (yr === current && /\bHomestead Exempt\b/.test(value('#webprop_exemption'))) {
      await emit('tax_exemption', { tax_year: +yr, exemption_type: 'Homestead' })
      await link('tax_has_exemptions', name, 'tax_exemption')
    }
  }
  await emit('property', property)
  for (const edge of edges) await writeRelationship(edge)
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
