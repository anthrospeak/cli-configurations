const url =
  'https://mdgeodata.md.gov/imap/rest/services/PlanningCadastre/MD_PropertyData/MapServer/0/query'
const valid = (id) => typeof id === 'string' && /^09\d{8}$/.test(id)
function query(id) {
  return {
    where: ["JURSCODE='CHAR' AND ACCTID='" + id + "'"],
    outFields: ['*'],
    returnGeometry: ['true'],
    outSR: ['4326'],
    f: ['json'],
  }
}
function parcel(data, id) {
  if (
    !valid(id) ||
    data.error ||
    data.exceededTransferLimit ||
    data.spatialReference?.wkid !== 4326 ||
    !Array.isArray(data.features) ||
    data.features.length !== 1
  )
    throw invalidSourceRecord;
  const feature = data.features[0],
    a = feature.attributes
  if (
    a?.ACCTID !== id ||
    a.JURSCODE !== 'CHAR' ||
    (a.CT2020 && !a.CT2020.startsWith('24017')) ||
    (a.BG2020 && !a.BG2020.startsWith('24017'))
  )
    throw invalidSourceRecord;
  if (a.SDATWEBADR) {
    const codes = ['County', 'District', 'AccountNumber'].map(
      (name) => new RegExp('[?&]' + name + '=(\\d+)(?:&|$)').exec(a.SDATWEBADR)?.[1],
    )
    if (codes.some((v, i) => v?.length !== [2, 2, 6][i]) || codes.join('') !== id)
      throw invalidSourceRecord;
  }
  return feature
}
const clean = (v) =>
  String(v ?? '')
    .trim()
    .replace(/\s+/g, ' ')
    .toUpperCase()
const direction = /^(N|S|E|W|NE|NW|SE|SW)$/
const placeholders =
  /\b(?:UNKNOWN|UNASSIGNED|UNNAMED|TBD|NONE|NOT ASSIGNED|NOT AVAILABLE|NO STREET|NO SITUS|NOT APPLICABLE|TBA|UNADDRESSED|NULL|N\/A|NO ADDRESS|UNAVAILABLE|P\.? ?O\.? BOX|VACANT|TEMPORARY|PENDING|UNDETERMINED|TO BE DETERMINED|NO NAME|UNDEFINED|NA|UNK)\b/
const suffixes =
  'Rds Blvd Lk Pike Ky Vw Curv Psge Ldg Mt Un Mdw Via Cor Kys Vl Pr Cv Isle Lgt Hbr Btm Hl Mews Hls Pnes Lgts Strm Hwy Trwy Skwy Is Est Vws Ave Exts Cvs Row Rte Fall Gtwy Wls Clb Frk Cpe Fwy Knls Rdg Jct Rst Spgs Cir Crst Expy Smt Trfy Cors Land Uns Jcts Ways Trl Way Trlr Aly Spg Pkwy Cmn Dr Grns Oval Cirs Pt Shls Vly Hts Clf Flt Mall Frds Cyn Lndg Mdws Rd Xrds Ter Prt Radl Grvs Rdgs Inlt Trak Byu Vlgs Ctr Ml Cts Arc Bnd Riv Flds Mtwy Msn Shrs Rue Crse Cres Anx Drs Sts Holw Vlg Prts Sta Fld Xrd Wall Tpke Ft Bg Knl Plz St Cswy Bgs Rnch Frks Ln Mtn Ctrs Orch Iss Brks Br Fls Trce Park Gdns Rpds Shl Lf Rpd Lcks Gln Pl Path Vis Lks Run Frg Brg Sqs Xing Pln Glns Blfs Plns Dl Clfs Ext Pass Gdn Brk Grn Mnr Cp Pne Spur Opas Upas Tunl Sq Lck Ests Shr Dm Mls Wl Mnrs Stra Frgs Frst Flts Ct Mtns Frd Nck Ramp Vlys Pts Bch Loop Byp Cmns Fry Walk Hbrs Dv Hvn Blf Grv Crk'.split(
    ' ',
  )
const longTypes = {
  ROAD: 'RD',
  AVENUE: 'AVE',
  DRIVE: 'DR',
  CIRCLE: 'CIR',
  TERRACE: 'TER',
  LANE: 'LN',
  STREET: 'ST',
  BOULEVARD: 'BLVD',
  COURT: 'CT',
  HIGHWAY: 'HWY',
  PLACE: 'PL',
  PARKWAY: 'PKWY',
  SQUARE: 'SQ',
  TRAIL: 'TRL',
  CROSSING: 'XING',
}

function address(number, pre, street, type, post, unit, city, zip, plus) {
  const suffix = suffixes.find((s) => s.toUpperCase() === (longTypes[type] || type))
  if (
    !/^[1-9]\d*[A-Z]?(?:-\d+[A-Z]?)?$/.test(number) ||
    !/^[A-Z0-9 '-]+$/.test(street) ||
    !/[A-Z]/.test(street) ||
    street.split(' ').some((w) => direction.test(w)) ||
    placeholders.test([street, city, unit].join(' ')) ||
    (type && !suffix) ||
    (pre && !direction.test(pre)) ||
    (post && !direction.test(post)) ||
    !/^[A-Z][A-Z '-]*$/.test(city) ||
    !/^20[67]\d\d$/.test(zip) ||
    (plus && !/^\d{4}$/.test(plus)) ||
    (unit && (!/^[A-Z0-9]+(?:[-./ ][A-Z0-9]+)*$/.test(unit) || /^0+$/.test(unit)))
  )
    throw invalidSourceRecord;
  return {
    street_number: number,
    street_pre_directional_text: pre || null,
    street_name: street,
    street_suffix_type: suffix || null,
    street_post_directional_text: post || null,
    unit_identifier: unit || null,
    route_number: null,
    city_name: city,
    postal_code: zip,
    plus_four_postal_code: plus && plus !== '0000' ? plus : null,
    county_name: 'Charles',
    state_code: 'MD',
    country_code: 'US',
  }
}

function premise(a) {
  const [number, premiseDirection, street, type, city, zip, plus] = [
    a.PREMSNUM,
    a.PREMSDIR,
    a.PREMSNAM,
    a.PREMSTYP,
    a.PREMCITY,
    a.PREMZIP,
    a.PREMZIP2,
  ].map(clean)
  const pre = premiseDirection || clean(a.STRTDIR)
  const line = [number, pre, street, type].filter(Boolean).join(' ')
  const unit = clean(a.STRTUNT).replace(/^(?:(?:UNIT|STE|APT|SUITE) +|# *)/, '')
  const legalUnit = /^(?:IMPS)?(?:UNIT|U) +#?([A-Z0-9-]+)\b/.exec(clean(a.LEGAL1))?.[1]
  if (
    a.ADDRTYP !== 'P' ||
    clean(a.ADDRESS) !== line ||
    clean(a.STRTNUM) !== number ||
    clean(a.STRTDIR) !== pre ||
    clean(a.STRTNAM) !== street ||
    clean(a.STRTTYP) !== type ||
    clean(a.STRTSFX) ||
    /^(?:PARKING|REAR|FRONT|LOT|BLDG)$/.test(unit) ||
    clean(a.CITY) !== city ||
    clean(a.ZIPCODE) !== zip ||
    /\b(?:UNIT|APT|STE|SUITE)\b/.test(street) ||
    (legalUnit && legalUnit !== unit) ||
    (!unit && (a.RESITYP === 'CN' || /Condominium/i.test(a.DESCLU))) ||
    /^(?:UNIT|STE|APT|SUITE)$/.test(unit)
  )
    throw invalidSourceRecord;
  return address(number, pre, street, type, '', unit, city, zip, plus)
}
async function mapPreparedRecord({ input, readCapture, writeJson, writeRelationship }) {
  const captures = input.captures.captures,
    request = captures[0]?.request,
    q = request?.multiValueQueryString
  const id = /^JURSCODE='CHAR' AND ACCTID='(09\d{8})'$/.exec(q?.where?.[0])?.[1]
  if (
    !id ||
    captures.length !== 1 ||
    captures[0].name !== 'point' ||
    request.method !== 'GET' ||
    request.url !== url ||
    Object.keys(q).length !== Object.keys(query(id)).length ||
    Object.entries(query(id)).some(([k, v]) => JSON.stringify(q[k]) !== JSON.stringify(v))
  )
    throw invalidSourceRecord;
  const { attributes: a, geometry } = parcel(JSON.parse(await readCapture('point')), id)
  const site = premise(a)
  const link = (type, from, to) =>
    writeRelationship({ type, from, to, name: 'rel_' + type + '_' + from + '_' + to })
  async function emit(type, value, name = type) {
    await writeJson(name, value)
    await link(type + '_has_source_http_request', name, 'source_http_request')
  }
  await writeJson('source_http_request', request)
  await link(
    'source_http_request_has_source_document',
    'source_http_request',
    input.capture_documents.point,
  )

  const condo = /Condominium/i.test(a.DESCLU),
    townhouse = /^Town House/.test(a.DESCLU) || /^STRY (?:TH |Townhouse[- ])/.test(a.DESCSTYL)
  const categories = [
    [/^AUTO Mini Lube/, 'AutoSalesRepair'],
    [/^BANK Branch Bank/, 'FinancialInstitution'],
    [/^STORE Retail Condominium/, 'RetailStore'],
    [/^OFFICE Office (?:Building|Condominium)/, 'OfficeBuilding'],
    [/^TELECOM /, 'TelecommunicationsFacility'],
    [/^PUBLIC County Property/, 'GovernmentProperty'],
  ]
  // Office and retail descriptions may disagree on a commercial condominium.
  const use =
    (condo && /^Commercial /.test(a.DESCLU)
      ? 'Commercial'
      : categories.find(
          ([pattern]) => pattern.test(a.DESCBLDG) || pattern.test(a.DESCCIUSE),
        )?.[1]) || /^(Residential|Commercial|Industrial|Agricultural)\b/.exec(a.DESCLU)?.[1]
  const built =
    /^[12]\d{3}$/.test(a.YEARBLT) && +a.YEARBLT <= new Date().getUTCFullYear()
      ? +a.YEARBLT
      : undefined
  await emit('property', {
    parcel_identifier: id,
    property_type: condo ? 'Unit' : 'LandParcel',
    property_legal_description_text:
      [a.LEGAL1, a.LEGAL2, a.LEGAL3].filter(Boolean).join(' ') || null,
    property_usage_type: /^JUR Schools \(Public/.test(a.DESCEXCL)
      ? 'PublicSchool'
      : /^JUR Parks & Recreation/.test(a.DESCEXCL)
        ? 'Recreational'
        : /^OFFICE Office Building/.test(a.DESCBLDG)
          ? 'OfficeBuilding'
          : townhouse
            ? 'Residential'
            : use,
    ownership_estate_type: condo ? 'Condominium' : undefined,
    structure_form: townhouse ? 'TownhouseRowhouse' : undefined,
    subdivision: a.DESCSUBD || undefined,
    zoning: /^(?:UNK|UNKNOWN|NONE|N\/A)$/.test(a.ZONING) ? undefined : a.ZONING || undefined,
    number_of_units: a.BLDG_UNITS || undefined,
    property_structure_built_year: built,
    build_status: built || /^IMPS/.test(a.LEGAL1) ? 'Improved' : undefined,
  })
  await emit('normalized_address', site)
  await link('property_has_address', 'property', 'normalized_address')
  const location = {
    block: a.BLOCK || null,
    lot: a.LOT || null,
    section: a.SECTION || null,
    township: null,
    range: null,
  }
  if (geometry) {
    if (!(geometry.y > 38 && geometry.y < 40 && geometry.x > -78 && geometry.x < -76))
      throw invalidSourceRecord;
    Object.assign(location, { latitude: geometry.y, longitude: geometry.x })
  }
  if (geometry || location.lot || location.block || location.section) {
    await emit('location', location)
    await link('property_has_location', 'property', 'location')
  }
  await emit('file', {
    name: 'MD iMAP Charles parcel point ' + id,
    original_url: input.captures.sourceUrl.replaceAll('*', '%2A').replaceAll('+', '%20'),
  })
  await link('property_has_file', 'property', 'file')

  if (!a.TRADATE) {
    if (a.CONSIDR1 || a.CONVEY1) throw Error('Missing transfer date')
    throw Error('No dated transfer')
  }
  const date = String(a.TRADATE).replace(/^(\d{4})(\d\d)(\d\d)$/, '$1-$2-$3')
  if (
    !/^(18|19|20)\d\d-\d\d-\d\d$/.test(date) ||
    date === '1899-12-30' ||
    !Number.isFinite(Date.parse(date)) ||
    new Date(date).toISOString().slice(0, 10) !== date ||
    date > new Date().toISOString().slice(0, 10)
  )
    throw invalidSourceRecord;
  const sale = { ownership_transfer_date: date }
  if (a.CONSIDR1 != null && (!Number.isFinite(a.CONSIDR1) || a.CONSIDR1 < 0))
    throw Error('Invalid consideration')
  // Codes 3 and 4 can carry a shared amount with no parcel allocation.
  if (a.CONSIDR1 > 0 && [1, 2].includes(a.CONVEY1)) sale.purchase_price_amount = a.CONSIDR1
  await emit('sales_history', sale)
  await link('property_has_sales_history', 'property', 'sales_history')
  await link('sales_history_has_file', 'sales_history', 'file')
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
