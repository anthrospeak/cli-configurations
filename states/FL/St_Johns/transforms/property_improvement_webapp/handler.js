import { load } from 'cheerio'
const base = 'https://webapp.sjcfl.us/WATSWebX/Permit/'
const pages = ['BLPermit', 'ProjData', 'Inspection']
const text = (v) =>
  String(v ?? '')
    .trim()
    .replace(/\s+/g, ' ')
function dateOk(s) {
  return (
    typeof s === 'string' &&
    /^\d{4}-\d\d-\d\d$/.test(s) &&
    Number.isFinite(Date.parse(s)) &&
    new Date(s).toISOString().slice(0, 10) === s
  )
}
function date(raw) {
  const a = /^(\d{1,2})\/(\d{1,2})\/(\d{4})(?: \d{1,2}:\d\d:\d\d [AP]M)?$/.exec(text(raw))
  const iso = a && [a[3], a[1].padStart(2, '0'), a[2].padStart(2, '0')].join('-')
  if (!dateOk(iso)) throw Error('Invalid permit date')
  return iso
}
function query(id) {
  return { PermitNo: [id], PopUp: ['1'] }
}
function verify($, page, id) {
  const heading = page === 'BLPermit' ? '#LabelPgTitle' : '#cphBody_lblHdr'
  if (
    $(heading).length !== 1 ||
    text(
      $(heading)
        .html()
        ?.replace(/<br\s*\/?>.*/is, '')
        .replace(/<[^>]*>/g, ''),
    ) !==
      (page === 'BLPermit' ? 'Building ' : '') + 'Permit # ' + id ||
    $('form#form1').attr('action') !== './' + page + '.aspx?PermitNo=' + id + '&PopUp=1'
  )
    throw invalidSourceRecord;
}
function address(line, locality, postal, second) {
  const required = (v) => {
    const t = text(v).toUpperCase()
    if (
      !t ||
      /^(?:0+|X+|NA|N\/A|[-*]+)$|\b(?:UNK|UNKNOWN|UNDEFINED|NOT ASSIGNED|NO SITUS|NO STREET|TBD|NULL|NONE|VACANT|UNASSIGNED|UNAVAILABLE|NO ADDRESS|NOT AVAILABLE|EXEMPT|REDACTED|CONFIDENTIAL|WITHHELD|INVALID|PENDING|UNNAMED)\b/.test(
        t,
      )
    )
      throw invalidSourceRecord;
    return t
  }
  const city = required(locality).replaceAll('.', '')
  const zip = /^(3[234]\d{3})(?:-(\d{4}))?$/.exec(required(postal))
  const a =
    /^([1-9]\d*[A-Z]?) (?:(NE|NW|SE|SW|S|N|E|W) )?([A-Z0-9 '-]+?)(?: (DR|ST|RD|CT|WAY|PL|PKWY|LN|TRL|CIR|AVE|BLVD|HWY|TER|LOOP|SQ|PT|CV|XING|RUN|PASS|TRCE|WALK|PATH|GLN|BND|LNDG|VW|ISLE|ROW|RDG|CRES|GRV|PLZ|PARK|BCH|DRIVE|STREET|LANE|COURT|ROAD|AVENUE|BOULEVARD))?(?: (NE|NW|SE|SW|S|N|E|W))?(?:,? (?:UNIT |APT |STE |SUITE |# ?)([A-Z0-9-]+))?$/.exec(
      required(line).replaceAll('.', ''),
    )
  const other = text(second).toUpperCase()
  const unit = other ? /^(?:UNIT |APT |STE |SUITE |# ?)([A-Z0-9-]+)$/.exec(other)?.[1] : null
  if (
    !zip ||
    !a ||
    !/^[A-Z][A-Z '-]+$/.test(city) ||
    !/[A-Z]/.test(a[3]) ||
    /\b(?:UNIT|SUITE|STE|APT|PO BOX|P O BOX|BLDG|UNKNOWN)\b/.test(a[3]) ||
    /\b(?:DR|ST|RD|CT|WAY|AVE|LN|BLVD) \d/.test(a[3]) ||
    (other && (!unit || (a[6] && a[6] !== unit)))
  )
    throw invalidSourceRecord;
  const suffix =
    { DRIVE: 'DR', STREET: 'ST', LANE: 'LN', ROAD: 'RD', AVENUE: 'AVE', BOULEVARD: 'BLVD', COURT: 'CT' }[
      a[4]
    ] || a[4]
  return {
    street_number: a[1],
    street_pre_directional_text: a[2] || null,
    street_name: required(a[3]),
    street_suffix_type: suffix ? suffix[0] + suffix.slice(1).toLowerCase() : null,
    street_post_directional_text: a[5] || null,
    unit_identifier: unit || a[6] ? required(unit || a[6]) : null,
    city_name: city,
    postal_code: zip[1],
    plus_four_postal_code: zip[2] && zip[2] !== '0000' ? zip[2] : null,
    county_name: 'St. Johns',
    state_code: 'FL',
    country_code: 'US',
    route_number: null,
  }
}
function field($, name) {
  const el = $('#cphBody_' + name)
  if (el.length !== 1) throw Error('Missing or conflicting permit field ' + name)
  return text(el.val())
}
function inspections($, id) {
  const privateProvider = $('#cphBody_GridViewPP').length === 1
  const table = $('#cphBody_GridViewPP,#cphBody_gvInspection')
  const header = table
    .find('th')
    .toArray()
    .map((el) => text($(el).text()))
    .join('|')
  if (
    table.length !== 1 ||
    header !==
      (privateProvider
        ? 'Permit #|AprvDesc|SchedDt|InspDt|Result|Remarks'
        : 'Permit #|AprvDesc|ReqDt|RcvBy|SchedDt|InspDt|Result|Remarks|Inspector') ||
    table.find('a[href*="Page$"]').length
  )
    throw invalidSourceRecord;
  const events = [],
    finals = new Set()
  table.find('tr').each((_, tr) => {
    const cells = $(tr)
      .children('td')
      .toArray()
      .map((el) => text($(el).text()))
    if (!cells.length) return
    if (cells.length !== (privateProvider ? 6 : 9) || !/^\d{8}-\d+$/.test(cells[0]))
      throw Error('Unexpected inspection row')
    const [number, kind] = cells
    const [scheduled, actual, result] = cells.slice(privateProvider ? 2 : 4)
    const status = {
      A: 'Passed',
      Approv: 'Passed',
      Approved: 'Passed',
      Disapp: 'Failed',
      DisApprov: 'Failed',
      Cancel: 'Cancelled',
      Cancelled: 'Cancelled',
      Canceled: 'Cancelled',
    }[result]
    const inspection = { permit_number: number.split('-')[0], inspection_number: number }
    if (status) inspection.inspection_status = status
    if (!privateProvider && cells[2]) inspection.requested_date = date(cells[2])
    if (scheduled) inspection.scheduled_date = date(scheduled)
    if (actual && status !== 'Cancelled' && result !== 'C') inspection.completed_date = date(actual)
    if (inspection.permit_number === id && kind === 'BL FNL' && status === 'Passed' && actual)
      finals.add(date(actual))
    events.push(inspection)
  })
  if (finals.size > 1) throw Error('Conflicting final approvals')
  return { privateProvider, events, final: [...finals][0] }
}
async function mapPreparedRecord({ input, readCapture, writeJson, writeRelationship }) {
  const captures = input.captures.captures
  const id = captures.find((c) => c.name === 'blpermit')?.request.multiValueQueryString?.PermitNo?.[0]
  if (captures.length !== pages.length || !/^1\d{7}$/.test(id))
    throw invalidSourceRecord;
  const records = {},
    sources = {}
  const link = (type, from, to) =>
    writeRelationship({ type, from, to, name: 'rel_' + from + '_to_' + to })
  for (const page of pages) {
    const req = captures.find((c) => c.name === page.toLowerCase())?.request,
      q = req?.multiValueQueryString
    if (
      req?.method !== 'GET' ||
      req.url !== base + page + '.aspx' ||
      !q ||
      Object.keys(q).length !== 2 ||
      Object.entries(query(id)).some(([k, v]) => q[k]?.length !== 1 || q[k][0] !== v[0])
    )
      throw invalidSourceRecord;
    const $ = load(await readCapture(page.toLowerCase()))
    verify($, page, id)
    records[page] = $
    const source = 'source_http_request_' + page.toLowerCase()
    sources[page] = source
    await writeJson(source, req)
    await link(
      'source_http_request_has_source_document',
      source,
      input.capture_documents[page.toLowerCase()],
    )
  }
  async function emit(type, value, from, name = type) {
    await writeJson(name, value)
    for (const page of from) await link(type + '_has_source_http_request', name, sources[page])
  }
  const { BLPermit: main, ProjData: proj, Inspection: log } = records
  const site = ($) => address(field($, 'txtPrjAddr'), field($, 'txtPrjCity'), field($, 'txtPrjZip'))
  const addr = site(main)
  if (
    JSON.stringify(addr) !== JSON.stringify(site(proj)) ||
    text(main('#cphBody_ddPrjState option:selected').text()) !== 'FL'
  )
    throw invalidSourceRecord;
  const parcel = field(proj, 'txtParcelNo')
  if (!/^\d{6}-\d{4}$/.test(parcel) || parcel === '000000-0000') throw invalidSourceRecord;
  if (
    field(main, 'txtPropUse').toUpperCase() !== 'SINGLE FAMILY RESIDENCE' ||
    field(proj, 'txtPU').toUpperCase() !== 'SINGLE FAMILY RESIDENCE'
  )
    throw Error('Conflicting permit use')
  const issued = date(field(main, 'txtIssueDt')),
    completed = field(main, 'txtComplDt')
  const { events, privateProvider, final } = inspections(log, id)
  const closed = completed ? date(completed) : null
  if ((closed && closed < issued) || (final && final < issued)) throw Error('Conflicting permit dates')
  if (!closed || !/^Cert (Occ|Compl)$/i.test(field(main, 'btnCertOcc')))
    throw Error('No completed building certificate')
  const license = field(main, 'txtCLId')
  const isGeneral = /^SC-CGC\d+$/.test(license)
  const permit = {
    permit_number: id,
    permit_issue_date: issued,
    improvement_type: 'ResidentialConstruction',
    improvement_status: 'Completed',
    completion_date: closed,
    permit_close_date: closed,
    contractor_type: isGeneral ? 'GeneralContractor' : null,
    private_provider_inspections: privateProvider,
    final_inspection_date: final,
  }
  const charges = main('#cphBody_CashierGridView tr')
    .toArray()
    .map((tr) =>
      main(tr)
        .children('td')
        .toArray()
        .map((el) => text(main(el).text())),
    )
    .filter((c) => c[0] === 'BL')
  if (charges.length > 1) throw Error('Ambiguous building fee')
  if (charges.length && /^\d+(?:\.\d+)?$/.test(charges[0][2]) && Number(charges[0][3]) === 0)
    permit.fee = Number(charges[0][2])
  await emit('property_improvement', permit, pages)
  await emit('normalized_address', addr, ['BLPermit', 'ProjData'])
  await link('property_improvement_has_address', 'property_improvement', 'normalized_address')
  await emit('parcel', { parcel_identifier: parcel.replace('-', '') }, ['ProjData'])
  await link('parcel_has_property_improvement', 'parcel', 'property_improvement')
  const single = field(main, 'txtBldg') === '1'
  const units = field(main, 'txtUnit'),
    area = field(main, 'txtSqrFT'),
    stories = field(main, 'txtStories')
  const detached =
    proj('#cphBody_ddPU option:selected').attr('value') === '101' &&
    text(proj('#cphBody_ddPU option:selected').text()) === '1 SINGLE FAMILY(DETACHED).'
  if (!detached) throw Error('Unexpected project classification')
  await emit(
    'property',
    {
      parcel_identifier: parcel.replace('-', ''),
      property_type: 'LandParcel',
      property_legal_description_text: field(proj, 'txtLegal') || null,
      subdivision: field(proj, 'txtSubdiv') || undefined,
      property_usage_type: 'Residential',
      number_of_units: /^[1-9]\d*$/.test(units) ? Number(units) : undefined,
      total_area: /^[1-9]\d+$/.test(area) ? area : undefined,
      structure_form: detached ? 'SingleFamilyDetached' : undefined,
    },
    ['ProjData', 'BLPermit'],
  )
  await link('property_has_property_improvement', 'property', 'property_improvement')
  if (single && /^[1-9]\d*$/.test(stories)) {
    const structure = {
      architectural_style_type: null,
      attachment_type: null,
      exterior_wall_material_primary: null,
      exterior_wall_material_secondary: null,
      exterior_wall_condition: null,
      exterior_wall_insulation_type: null,
      flooring_material_primary: null,
      flooring_material_secondary: null,
      subfloor_material: null,
      flooring_condition: null,
      interior_wall_structure_material: null,
      interior_wall_surface_material_primary: null,
      interior_wall_surface_material_secondary: null,
      interior_wall_finish_primary: null,
      interior_wall_finish_secondary: null,
      interior_wall_condition: null,
      roof_covering_material: null,
      roof_underlayment_type: null,
      roof_structure_material: null,
      roof_design_type: null,
      roof_condition: null,
      roof_age_years: null,
      gutters_material: null,
      gutters_condition: null,
      roof_material_type: null,
      foundation_type: null,
      foundation_material: null,
      foundation_waterproofing: null,
      foundation_condition: null,
      ceiling_structure_material: null,
      ceiling_surface_material: null,
      ceiling_insulation_type: null,
      ceiling_height_average: null,
      ceiling_condition: null,
      exterior_door_material: null,
      interior_door_material: null,
      window_frame_material: null,
      window_glazing_type: null,
      window_operation_type: null,
      window_screen_material: null,
      primary_framing_material: null,
      secondary_framing_material: null,
      structural_damage_indicators: null,
    }
    structure.attachment_type = detached ? 'Detached' : null
    structure.number_of_stories = Number(stories)
    await emit('structure', structure, ['BLPermit', 'ProjData'])
    await link('property_improvement_has_structure', 'property_improvement', 'structure')
  }
  for (const [i, event] of events.entries()) {
    const name = 'inspection_' + i
    await emit('inspection', event, ['Inspection'], name)
    await link('property_improvement_has_inspection', 'property_improvement', name)
  }
  for (const page of pages) {
    const name = 'file_' + page.toLowerCase()
    await emit(
      'file',
      {
        name: 'St. Johns ' + page + ' ' + id,
        original_url: base + page + '.aspx?PermitNo=' + id + '&PopUp=1',
      },
      [page],
      name,
    )
    await link('property_improvement_has_file', 'property_improvement', name)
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
