const clean = value => String(value ?? '').replace(/\s+/g, ' ').trim()
const suffixes = 'Aly Anx Arc Ave Bch Bg Bgs Blf Blfs Blvd Bnd Br Brg Brk Brks Btm Byp Byu Cir Cirs Clb Clf Clfs Cmn Cmns Cor Cors Cp Cpe Cres Crk Crse Crst Cswy Ct Ctr Ctrs Cts Curv Cv Cvs Cyn Dl Dm Dr Drs Dv Est Ests Expy Ext Exts Fall Fld Flds Fls Flt Flts Frd Frds Frg Frgs Frk Frks Frst Fry Ft Fwy Gdn Gdns Gln Glns Grn Grns Grv Grvs Gtwy Hbr Hbrs Hl Hls Holw Hts Hvn Hwy Inlt Is Isle Iss Jct Jcts Knl Knls Ky Kys Land Lck Lcks Ldg Lf Lgt Lgts Lk Lks Ln Lndg Loop Mall Mdw Mdws Mews Ml Mls Mnr Mnrs Msn Mt Mtn Mtns Mtwy Nck Opas Orch Oval Park Pass Path Pike Pkwy Pl Pln Plns Plz Pne Pnes Pr Prt Prts Psge Pt Pts Radl Ramp Rd Rdg Rdgs Rds Riv Rnch Row Rpd Rpds Rst Rte Rue Run Shl Shls Shr Shrs Skwy Smt Spg Spgs Spur Sq Sqs St Sta Stra Strm Sts Ter Tpke Trak Trce Trfy Trl Trlr Trwy Tunl Un Uns Upas Via Vis Vl Vlg Vlgs Vly Vlys Vw Vws Walk Wall Way Ways Wl Wls Xing Xrd Xrds'.split(' ')
function street(text) {
  const words = clean(text).toUpperCase().replace(/\./g, '').split(' ')
  const aliases = { STREET: 'ST', ROAD: 'RD', DRIVE: 'DR', TRAIL: 'TRL', COVE: 'CV', COURT: 'CT',
    LANE: 'LN', BOULEVARD: 'BLVD', AVENUE: 'AVE', CIRCLE: 'CIR', PARKWAY: 'PKWY', PLACE: 'PL' }
  const last = words.length - 1
  words[last] = aliases[words[last]] || words[last]
  if (words.length > 3) words[1] = ({ N: 'NORTH', S: 'SOUTH', E: 'EAST', W: 'WEST' })[words[1]] || words[1]
  return words.join(' ')
}

async function context({ input, readCapture, writeJson, writeRelationship }) {
  const link = (type, from, to) => writeRelationship({ type, name: type + '_' + from + '_' + to, from, to })
  const request = key => input.captures.captures.find(c => c.name === key)?.request
  const sources = new Set()
  async function cite(key, entity, type = entity) {
    const name = 'source_http_request_' + key
    if (!sources.has(key)) {
      await writeJson(name, request(key))
      if (input.capture_documents) await link('source_http_request_has_source_document', name, input.capture_documents[key])
      sources.add(key)
    }
    await link(type + '_has_source_http_request', entity, name)
  }
  const data = JSON.parse(await readCapture('situs'))
  const r = data.features?.[0]?.attributes
  const id = r?.PARCEL_NO
  if (typeof id !== 'string' || !/^[A-Z0-9-]{12}$/.test(id) || data.features.length !== 1 || data.exceededTransferLimit ||
      request('situs').multiValueQueryString.where[0] !== "PARCEL_NO='" + id + "'" ||
      (input.parcel && input.parcel.parcel_identifier !== id) || r.ST !== 'GA')
    throw Error('Situs parcel mismatch')
  const line = [r.HOUSE_NUMB, r.PRE_DIRECT, r.STREETNAME, r.POST_TYPE, r.POST_DIR].map(clean).filter(Boolean).join(' ')
  const seeded = input.address?.unnormalized_address
  if (seeded && street(seeded.split(',')[0]) !== street(line)) throw Error('Seed address conflict')
  const suffix = suffixes.find(x => x.toUpperCase() === clean(r.POST_TYPE))
  if (!r.HOUSE_NUMB || !r.STREETNAME || !r.POSTALCITY || !/^\d{5}$/.test(r.ZIP) || clean(r.UNIT) ||
      street(line) !== street(r.FULLADDRES) || (clean(r.POST_TYPE) && !suffix))
    throw Error('Unsupported or ambiguous Henry County address')
  const address = {
    street_number: clean(r.HOUSE_NUMB), street_name: clean(r.STREETNAME), street_suffix_type: suffix || null,
    street_pre_directional_text: clean(r.PRE_DIRECT) || null, street_post_directional_text: clean(r.POST_DIR) || null,
    route_number: null, unit_identifier: null, city_name: clean(r.POSTALCITY), county_name: 'Henry',
    postal_code: clean(r.ZIP), plus_four_postal_code: null, state_code: 'GA', country_code: 'US',
  }
  await writeJson('normalized_address', address)
  await cite('situs', 'normalized_address')
  const property = {
    parcel_identifier: id, property_type: 'LandParcel', subdivision: clean(r.SUBDIVISIO) || null,
    property_legal_description_text: [r.LANDLOT_1 && 'Land Lot ' + clean(r.LANDLOT_1), clean(r.LANDDISTRI),
      clean(r.SUBDIVISIO)].filter(Boolean).join(', ') || null,
  }
  if (clean(r.ZONING)) property.zoning = clean(r.ZONING)
  async function saveProperty() {
    await writeJson('property', property)
    await link('property_has_address', 'property', 'normalized_address')
    await cite('situs', 'property')
  }
  return { link, cite, id, r, address, line, property, saveProperty, request }
}

// Henry publishes its annual sale table as a tagged PDF. The CLI has no zlib
// module. Decode the bounded Flate streams directly to retain parcel digits,
// zero prices, and repeated transfers without OCR'ing the entire county.
function inflate(bytes) {
  if ((bytes[0] & 15) !== 8 || (bytes[1] & 32)) throw Error('Unexpected PDF compression')
  let cursor = 2, bits = 0, count = 0
  const output = new Uint8Array(512 * 1024)
  let length = 0
  function read(width) {
    while (count < width) {
      if (cursor >= bytes.length) throw Error('Short PDF stream')
      bits |= bytes[cursor++] << count
      count += 8
    }
    const value = bits & ((1 << width) - 1)
    bits >>>= width
    count -= width
    return value
  }
  // Canonical Huffman codes, in DEFLATE transmission order.
  function decoder(widths) {
    const max = Math.max(...widths)
    const table = new Uint32Array(1 << max)
    let code = 0
    for (let n = 1; n <= max; n++) {
      code <<= 1
      for (let symbol = 0; symbol < widths.length; symbol++) {
        if (widths[symbol] !== n) continue
        let reversed = 0
        for (let i = 0; i < n; i++) reversed = (reversed << 1) | ((code >> i) & 1)
        for (let i = reversed; i < table.length; i += 1 << n) table[i] = (symbol << 5) | n
        code++
      }
    }
    return () => {
      while (count < max) {
        if (cursor >= bytes.length) throw Error('Truncated code')
        bits |= bytes[cursor++] << count
        count += 8
      }
      const entry = table[bits & (table.length - 1)]
      if (!entry) throw Error('Bad Huffman code')
      bits >>>= entry & 31
      count -= entry & 31
      return entry >>> 5
    }
  }
  let final
  do {
    final = read(1)
    const kind = read(2)
    if (kind === 0) {
      read(count % 8)
      const size = read(16)
      if ((size ^ read(16)) !== 65535 || length + size > output.length) throw Error('Bad stored block')
      for (let i = 0; i < size; i++) output[length++] = read(8)
      continue
    }
    let literal, distance
    if (kind === 1) {
      literal = decoder(Array.from({ length: 288 }, (_, i) => i < 144 ? 8 : i < 256 ? 9 : i < 280 ? 7 : 8))
      distance = decoder(Array(32).fill(5))
    } else if (kind === 2) {
      const nl = read(5) + 257, nd = read(5) + 1, nc = read(4) + 4
      const order = [16,17,18,0,8,7,9,6,10,5,11,4,12,3,13,2,14,1,15]
      const widths = Array(19).fill(0)
      for (let i = 0; i < nc; i++) widths[order[i]] = read(3)
      const next = decoder(widths), lengths = []
      while (lengths.length < nl + nd) {
        const symbol = next()
        if (symbol < 16) lengths.push(symbol)
        else {
          const n = symbol === 16 ? 3 + read(2) : symbol === 17 ? 3 + read(3) : 11 + read(7)
          for (let i = 0; i < n; i++) lengths.push(symbol === 16 ? lengths.at(-1) : 0)
        }
      }
      literal = decoder(lengths.slice(0, nl))
      distance = decoder(lengths.slice(nl))
    } else throw Error('Bad block type')
    while (true) {
      const key = literal()
      if (key === 256) break
      if (length >= output.length) throw Error('PDF stream too large')
      if (key < 256) { output[length++] = key; continue }
      const l = key - 257
      const shift = (l >> 2) - 1
      const size = l < 8 ? l + 3 : l === 28 ? 258 : 3 + ((4 + (l & 3)) << shift) + read(shift)
      const d = distance()
      const extra = (d >> 1) - 1
      const back = d < 4 ? d + 1 : 1 + ((2 + (d & 1)) << extra) + read(extra)
      if (back > length || length + size > output.length || d >= 30 || l > 28) throw Error('Invalid PDF back-reference')
      for (let j = 0; j < size; j++) { output[length] = output[length - back]; length++ }
    }
  } while (!final)
  return output.subarray(0, length)
}

function table(bytes) {
  // Preserve byte offsets in the PDF container. Only page content streams
  // and the font maps use this dictionary, excluding images and object indexes.
  let pdf = ''
  for (let i = 0; i < bytes.length; i += 4096) pdf += String.fromCharCode(...bytes.subarray(i, i + 4096))
  const streams = /<<\/Filter\/FlateDecode\/Length (\d+)>>stream\r?\n/g
  let match, pageCount = 0, content = '', hasMap = false
  while ((match = streams.exec(pdf))) {
    const offset = streams.lastIndex
    streams.lastIndex += Number(match[1])
    const stream = Buffer.from(inflate(bytes.subarray(offset, streams.lastIndex))).toString()
    if (stream.startsWith('/CIDInit')) {
      if (stream.includes('<001D> <002C>') && stream.includes('<0024> <003D> <0041>')) hasMap = true
    } else if (stream.startsWith('/Artifact') || stream.includes('/MCID ')) {
      if (stream.startsWith('/Artifact')) pageCount++
      content += stream
    }
  }
  if (pageCount !== 242 || !hasMap) throw Error('Unknown Henry assessor report layout')
  return content
}

function cell(tag) {
  let value = ''
  for (const hex of tag.matchAll(/<([A-F0-9]+)>/g)) {
    for (let n = 0; n < hex[1].length; n += 4) {
      const code = parseInt(hex[1].slice(n, n + 4), 16)
      // Embedded Lato Identity-H map, including the fi and fl ligatures.
      value += code === 3 ? ' ' : code === 7 ? '$' : code === 216 ? 'fi' : code === 217 ? 'fl' : String.fromCharCode(code + 29)
    }
  }
  return clean(value)
}

function transfers(bytes, { id, line, property }) {
  const content = table(bytes)
  const needle = [...id].map(ch => (ch.charCodeAt(0) - 29).toString(16).toUpperCase().padStart(4, '0')).join('')
  const rows = []
  let offset = 0
  while ((offset = content.indexOf(needle, offset)) >= 0) {
    const start = content.lastIndexOf('BDC', offset)
    offset += needle.length
    const fields = []
    const tags = /BDC\s*([\s\S]*?)EMC/g
    tags.lastIndex = start
    while (fields.length < 11) {
      const match = tags.exec(content)
      if (!match) throw Error('Short assessor row')
      fields.push(cell(match[1]))
    }
    const [parcel, situs, date, price, qualification, reason, acres, use, district, year, heated] = fields
    if (parcel !== id || street(situs) !== street(line)) throw Error('Assessor situs conflict')
    const when = date.match(/^(\d{1,2})\/(\d{1,2})\/(\d{4})$/)
    if (!when || when[3] !== '2025' || !/^\$[0-9,]+$/.test(price) || !/^(?:Un)?qualified$/i.test(qualification))
      throw Error('Unexpected transfer columns')
    rows.push({
      date: when[3] + '-' + when[1].padStart(2, '0') + '-' + when[2].padStart(2, '0'),
      price: Number(price.slice(1).replace(/,/g, '')), qualification, reason, acres, use, district,
      year: Number(year), heated: Number(heated),
    })
  }
  if (!rows.length) throw Error('Parcel absent from Henry annual sales')
  const current = rows.sort((a, b) => a.date < b.date ? 1 : a.date > b.date ? -1 : 0)[0]
  if (['Residential', 'Commercial', 'Industrial', 'Agricultural'].includes(current.use)) property.property_usage_type = current.use
  if (current.year >= 1700 && current.year <= 2026) {
    property.property_structure_built_year = current.year
    property.build_status = 'Improved'
  }
  return rows
}

export async function handler(helpers) {
  const ctx = await context(helpers)
  const { link, cite, request, id, property } = ctx
  const { writeJson, readCaptureBytes } = helpers
  const rows = transfers(readCaptureBytes('digest'), ctx)
  const building = rows[0]
  if (building.use !== 'Residential' || !property.property_structure_built_year ||
      !Number.isInteger(building.heated) || building.heated <= 0 ||
      rows.some(a => a.heated !== building.heated || a.year !== building.year || a.use !== building.use))
    throw Error('Missing or conflicting residential construction details')
  await writeJson('parcel', { parcel_identifier: id })
  await writeJson('property', property)
  await writeJson('property_improvement', {
    improvement_type: 'ResidentialConstruction', improvement_action: 'New',
    improvement_status: null, completion_date: null, contractor_type: null,
  })
  // The recorded heated interior gives no gross area, permit date or fee.
  await writeJson('layout', {
    space_type: 'Building', space_type_index: '1', built_year: building.year,
    heated_area_sq_ft: building.heated, size_square_feet: null, is_finished: true, is_exterior: false,
    has_windows: null, window_design_type: null, window_material_type: null, window_treatment_type: null,
    furnished: null, paint_condition: null, flooring_material_type: null, flooring_wear: null,
    clutter_level: null, visible_damage: null, countertop_material: null, cabinet_style: null,
    fixture_finish_quality: null, design_style: null, natural_light_quality: null, decor_elements: null,
    pool_type: null, pool_equipment: null, spa_type: null, safety_features: null, view_type: null,
    lighting_features: null, condition_issues: null, pool_condition: null, pool_surface_type: null,
    pool_water_quality: null,
  })
  await writeJson('file', { name: 'Henry County 2025 Sales for 2026', file_format: 'pdf', original_url: request('digest').url })
  await link('property_improvement_has_file', 'property_improvement', 'file')
  await link('property_improvement_has_layout', 'property_improvement', 'layout')
  await link('property_improvement_has_address', 'property_improvement', 'normalized_address')
  await link('parcel_has_property_improvement', 'parcel', 'property_improvement')
  await link('property_has_property_improvement', 'property', 'property_improvement')
  for (const name of ['parcel', 'property']) await cite('situs', name)
  for (const name of ['parcel', 'property', 'property_improvement', 'layout', 'normalized_address', 'file']) await cite('digest', name)
}
