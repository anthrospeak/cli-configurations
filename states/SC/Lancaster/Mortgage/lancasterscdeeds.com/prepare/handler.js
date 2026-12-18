const base = 'https://lancasterscdeeds.com/'
function date(s) {
  if (
    typeof s !== 'string' ||
    !/^\d{4}-\d{2}-\d{2}$/.test(s) ||
    !Number.isFinite(Date.parse(s)) ||
    new Date(s).toISOString().slice(0, 10) !== s ||
    s < '1997-01-01'
  )
    throw Error('Expected a Lancaster recording date from 1997 onward')
  return s
}
async function post(tools, path, form) {
  let r = await tools.http.request({
    url: base + path,
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body: Object.entries(form)
      .map(([k, v]) => encodeURIComponent(k) + '=' + encodeURIComponent(v))
      .join('&'),
  })
  if (r.status === 302 && r.headers.location === path)
    r = await tools.http.get(base + path)
  if (r.status !== 200)
    throw Error(
      path +
        ' Lancaster index HTTP ' +
        r.status +
        ' ' +
        r.headers.location?.split('?')[0],
    )
  return tools.cheerio.load(r.text())
}
export async function list({ from, to, params, tools }) {
  if (
    !params ||
    params.accept_disclaimer !== true ||
    Object.keys(params).length !== 1
  )
    throw Error(
      'Review https://lancasterscdeeds.com/ and set accept_disclaimer to true',
    )
  if (date(from) > date(to)) throw Error('Invalid date range')
  const form = await post(tools, 'NameSearch.php?Accept=Accept', {
    Accept: 'Accept',
  })
  if (!form('form[action="NamePick.php"]').length)
    throw Error('Lancaster search unavailable')
  const out = new Map()
  for (let t = Date.parse(from); t <= Date.parse(to); t += 86400000) {
    const [year, month, day] = new Date(t).toISOString().slice(0, 10).split('-')
    const printed = month + '/' + day + '/' + year
    const pick = await post(tools, 'NamePick.php', {
      search_type: 'Standard',
      sort_type: 'Date',
      entity_type: 'Both',
      tor_last_name: '',
      search_each: 'on',
      tee_last_name: '',
      start_date: printed,
      end_date: printed,
    })
    const n = pick('body')
      .text()
      .match(/(\d+)\s+Names? Found/i)
    const fields = {}
    pick('input[type="checkbox"]').each((_, el) => {
      const k = pick(el).attr('name'),
        v = pick(el).attr('value')
      if (k === 'entityID[' + v + ']') fields[k] = v
    })
    if (
      !n ||
      +n[1] !== Object.keys(fields).length ||
      !pick('body')
        .text()
        .includes(printed + ' - ' + printed)
    )
      throw Error('Incomplete Lancaster name listing')
    if (!+n[1]) continue
    const $ = await post(tools, 'NameDisplay.php', {
      ...fields,
      displaybutton: 'Display Detail Listing',
    })
    const rows = $('a[href^="DetailScreen.php?inst_num="]')
    if (
      !rows.length ||
      !$('body')
        .text()
        .includes(printed + ' - ' + printed)
    )
      throw Error('Incomplete Lancaster index')
    rows.each((_, a) => {
      const cells = $(a).closest('tr').children('td')
      if (
        cells.eq(0).find('a')[0] !== a ||
        cells.eq(2).text().trim() !== 'MORTGAGE'
      )
        return
      const instrument = $(a)
        .attr('href')
        .match(/^DetailScreen\.php\?inst_num=(\d{10,12})$/)?.[1]
      const position = cells
        .eq(1)
        .text()
        .trim()
        .match(/^MORTGAGE-(\d+)-(\d+)$/)
      const href = cells.find('a[href$="type=pdf"]').attr('href')
      if (
        !instrument?.startsWith(year) ||
        !position ||
        $(a).text().trim() !== printed ||
        !href
      )
        throw Error('Missing Lancaster mortgage scan or filing identifiers')
      const file =
        'mort/' +
        position[1].padStart(6, '0') +
        '/' +
        position[2].padStart(6, '0') +
        '.tif'
      if (href !== 'view_image.php?file=' + file + '&type=pdf')
        throw Error('Conflicting mortgage book/page')
      const row = { instrument, file, recorded: year + '-' + month + '-' + day }
      if (
        out.has(instrument) &&
        JSON.stringify(out.get(instrument)) !== JSON.stringify(row)
      )
        throw Error('Conflicting mortgage entries')
      out.set(instrument, row)
    })
  }
  return [...out.values()]
}
export async function fetch({ input, params, tools }) {
  if (
    params?.accept_disclaimer !== true ||
    Object.keys(params).length !== 1 ||
    !input ||
    Object.keys(input).sort().join() !== 'file,instrument,recorded' ||
    typeof input.file !== 'string' ||
    !/^mort\/(?!000000)\d{6}\/(?!000000)\d{6}\.tif$/.test(input.file) ||
    typeof input.instrument !== 'string' ||
    !/^\d{10,12}$/.test(input.instrument) ||
    !input.instrument.startsWith(date(input.recorded).slice(0, 4))
  )
    throw Error('Expected one Lancaster mortgage row and disclaimer acceptance')
  const pdf = await tools.http.request({
    url: base + 'view_image.php',
    method: 'GET',
    multiValueQueryString: { file: [input.file], type: ['pdf'] },
  })
  if (pdf.status !== 200 || pdf.body.subarray(0, 5).toString() !== '%PDF-')
    throw Error('Missing original mortgage PDF')
  await tools.capture.save(
    'mortgage-' + input.instrument + '-' + input.recorded,
    pdf,
  )
}
