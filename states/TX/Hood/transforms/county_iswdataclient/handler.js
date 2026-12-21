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
    const district = await emit('tax_jurisdiction', { jurisdiction_name: label, jurisdiction_type: category }, 'tax_jurisdiction_' + code.toLowerCase())
    await link('tax_has_tax_jurisdiction', 'tax_' + current, district)
    const item = await emit('tax_exemption', { tax_year: +current, taxable_value_amount: money(taxable), tax_rate: money(rate) }, 'tax_exemption_' + code.toLowerCase())
    await link('tax_jurisdiction_has_tax_exemption', district, item)
  }
  if (!seen.has('HOD')) throw Error('Not a Hood County roll')
  await emit('file', { name: 'Hood CAD tax bills ' + key(id), original_url: fileUrl(bills) }, 'file_bills', ['bills'])
  await link('property_has_file', 'property', 'file_bills')
  for (const [yr, tax] of taxes) {
    const billed = tax.yearly_tax_amount != null
    const sources = [...(tax.property_building_amount == null ? [] : ['appraisal']), ...(billed ? ['bills'] : [])]
    const name = await emit('tax', tax, 'tax_' + yr, sources)
    await link('property_has_tax', 'property', name)
  }
  await emit('parcel', { parcel_identifier: id })
  await link('property_has_parcel', 'property', 'parcel')
  const [buildingHeader, ...buildings] = table($, 'Group Sequence', 6)
  if (buildingHeader[4] !== 'Square Footage') throw Error('Changed building details')
  const living = buildings.filter(row => row[1] === 'LA' && /^LEVEL \d+$/.test(row[2]))
  if (living.length) {
    const area = living.reduce((total, row) => total + money(row[4]), 0)
    if (area) property.livable_floor_area = String(area)
    const base = living.filter(row => row[2] === 'LEVEL 1')
    if (base.length === 1 && /^(18|19|20)\d\d$/.test(base[0][3]) && +base[0][3] <= +current)
      property.property_structure_built_year = +base[0][3]
    property.build_status = 'Improved'
  }
  const [landHeader, ...land] = table($, 'Land Code', 8)
  if (landHeader[1] !== 'Acres' || landHeader[2] !== 'Sq. Ft.') throw Error('Changed land details')
  const sum = i => land.length && land.every(row => row[i] && money(row[i]) > 0)
    ? Number(land.reduce((total, row) => total + money(row[i]), 0).toFixed(6)) : 0
  const acres = sum(1) || (field('Acres') && money(field('Acres')))
  const sqft = sum(2) || (acres && Math.round(acres * 43560))
  if (sqft) {
    const dimension = i => land.length === 1 && land[0][i] && Math.round(money(land[0][i])) || null
    await emit('lot', { lot_size_acre: acres || undefined, lot_area_sqft: Math.round(sqft),
      lot_type: sqft > 10890 ? 'GreaterThanOneQuarterAcre' : 'LessThanOrEqualToOneQuarterAcre',
      lot_width_feet: dimension(5), lot_length_feet: dimension(3), landscaping_features: null, view: null,
      fencing_type: null, fence_height: null, fence_length: null, driveway_material: null, driveway_condition: null,
      lot_condition_issues: null })
    await link('property_has_lot', 'property', 'lot')
  }

  function street(line) {
    const match = /^([1-9]\d*[A-Z]?) (.+?)(?: (?:#\s*|(?:APT|UNIT|SUITE|STE)[ -]#?\s*)([A-Z0-9]+(?:-[A-Z0-9]+)*))?$/.exec(line)
    if (!match) throw Error('Expected a numbered street')
    const [, number, raw, tagged] = match
    let unit = tagged
    const parts = raw.split(' ')
    const dir = /^(?:N|S|W|E|NE|NW|SE|SW)$/
    const pre = parts.length > 1 && dir.test(parts[0]) ? parts.shift() : null
    const post = parts.length > 1 && dir.test(parts.at(-1)) ? parts.pop() : null
    const type = /^(?:ST|LN|RD|AVE|DR|CT|BLVD|HWY|EXPY|FWY|PKWY|PL|TER|CIR|TRL|CV|TRCE|WAY|LOOP|PASS|BND|PT|SQ|XING|WALK|RUN|PATH|VW|CRK)$/
    // CAD sometimes places a single unit letter directly after the street type.
    if (parts.length >= 3 && type.test(parts.at(-2)) && /^[A-Z]$/.test(parts.at(-1))) {
      if (unit || post) throw invalidSourceRecord;
      unit = parts.pop()
    }
    if (parts.length > 1 && parts.at(-1) === 'STREET') parts[parts.length - 1] = 'ST'
    if (parts.length > 1 && parts.at(-1) === 'DRIVE') parts[parts.length - 1] = 'DR'
    const suffix = parts.length > 1 && type.test(parts.at(-1)) ? parts.pop() : null
    const name = parts.join(' ')
    if (!/^[A-Z0-9][A-Z0-9 .'-]*$/.test(name) || !/[A-Z]/.test(name) ||
        /\b(?:APT|SUITE|UNIT|STE|BLDG|BUILDING|LOT|TRLR|P\.?O\.? BOX)\b/.test(name) ||
        /\b(?:N|S|W|E|NE|NW|SE|SW)\b/.test(name) || bad.test(name) || bad.test(unit || '') || /^0+$/.test(unit) ||
        /\b(?:ST|DR|LN|RD|BLVD|CT|EXPY|FWY) \d/.test(name))
      throw invalidSourceRecord;
    const route = /^(?:FM|CR|SH|HWY|COUNTY ROAD|STATE HIGHWAY) ?(\d+[A-Z]?)$/.exec(name)
    return { street_number: number, street_name: name, street_pre_directional_text: pre,
      street_post_directional_text: post, street_suffix_type: suffix ? suffix[0] + suffix.slice(1).toLowerCase() : null,
      unit_identifier: unit || null, route_number: route?.[1] || null }
  }
  // Keep joint, estate and ambiguous file-as strings intact in evidence.
  const parties = new Map()
  async function party(raw) {
    const label = upper(raw)
    if (!label || bad.test(label) || /&|\b(?:ET AL|ETAL|ETUX|ET US|ET UX|ET VIR|ESTATE|TRUST|AND|HEIRS|TRUSTEE|JR|SR|III|II)\b/.test(label))
      return null
    if (parties.has(label)) return parties.get(label)
    const person = /^([A-Z][A-Z'-]+),? ([A-Z][A-Z'-]+)(?: ([A-Z][A-Z'-]*))?$/.exec(label)
    const title = v => v.toLowerCase().replace(/(^|[-'])[a-z]/g, s => s.toUpperCase())
    let type, value
    if (/^[A-Z0-9 .,'-]+ (?:CORPORATION|LLC(?: SERIES \d+)?|INC|CORP|LLP|LP|LTD|LIMITED PARTNERSHIP)\.?$/.test(label)) {
      type = 'company'
      value = { name: raw, sunbiz_document_number: null }
    } else if (person && !/\b(?:INC|CORP|LLC|LP|LTD|HOMES|ENTERPRISES|PROPERTIES|LANDHOLDINGS|PURCHASES|HOLDINGS|BANK|REALTY|COMPANY|ASSOCIATES|INVESTMENTS|HOLDINGS|PARTNERSHIP)\b/.test(label)) {
      type = 'person'
      value = { last_name: title(person[1]), first_name: title(person[2]), middle_name: person[3] ? title(person[3]) : null,
        prefix_name: null, suffix_name: null, birth_date: null, us_citizenship_status: null, veteran_status: null }
    } else return null
    const name = await emit(type, value, type + '_' + parties.size)
    parties.set(label, { type, name })
    return parties.get(label)
  }
  const owner = await party(value('#webprop_name'))
  if (owner) {
    await link(owner.type + '_has_property', owner.name, 'property')
    const mail = $('#webprop_mailaddress').html().split(/<br\s*\/?>/i).map(upper)
    const place = /^([A-Z][A-Z '-]*),? ([A-Z]{2}) (\d{5})(?:-(\d{4}))?$/.exec(mail[1])
    if (mail.length === 2 && place && !bad.test(place[1]) && !/^(00000|99999)$/.test(place[3])) {
      let line
      try { line = street(mail[0]) } catch { /* PO box or other unrepresentable label */ }
      if (line) {
        await emit('normalized_address', { ...line, city_name: place[1], state_code: place[2], country_code: 'US',
          postal_code: place[3], plus_four_postal_code: place[4] || null }, 'normalized_address_mail')
        await link(owner.type + '_has_mailing_address', owner.name, 'normalized_address_mail')
      }
    }
  }
  const [deedHead, ...rows] = table($, 'Conveyance', 5)
  if (deedHead.join('|') !== 'Conveyance|Volume|Page|Deed Date|Instrument') throw invalidSourceRecord;
  const transfers = []
  for (const [participant, volume, page, date, instrument] of rows) {
    if (!date || date === 'n/a' || /^P-/i.test(instrument)) continue
    const m = /^(\d{1,2})\/(\d{1,2})\/(\d{4})$/.exec(date)
    const iso = m && [m[3],m[1].padStart(2,'0'),m[2].padStart(2,'0')].join('-')
    if (!iso || iso <= '1900-01-01' || Date.parse(iso) > Date.now() || new Date(iso).toISOString().slice(0,10) !== iso)
      throw invalidSourceRecord;
    transfers.push({ participant, volume, page, iso, instrument })
  }
  transfers.sort((a,b) => b.iso.localeCompare(a.iso))
  for (const [i, row] of transfers.entries()) {
    const sale = await emit('sales_history', { ownership_transfer_date: row.iso }, 'sales_history_' + i)
    await link('property_has_sales_history', 'property', sale)
    const ref = v => /^[A-Z0-9-]+$/i.test(v) && /[1-9]/.test(v) ? v : undefined
    const deed = { volume: ref(row.volume), page: ref(row.page), instrument_number: ref(row.instrument),
      deed_type: { WD: 'Warranty Deed', SWD: 'Special Warranty Deed', QCD: 'Quitclaim Deed' }[row.instrument] }
    if (Object.values(deed).some(Boolean)) {
      const name = await emit('deed', deed, 'deed_' + i)
      await link('sales_history_has_deed', sale, name)
      await link('deed_has_file', name, 'file')
    }
    const person = await party(row.participant)
    if (person) await link('sales_history_has_' + person.type, sale, person.name)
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
