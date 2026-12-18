const base = 'https://search.berkeleydeeds.com/'
function date(s) {
  if (
    typeof s !== 'string' ||
    !/^\d{4}-\d{2}-\d{2}$/.test(s) ||
    !Number.isFinite(Date.parse(s)) ||
    new Date(s).toISOString().slice(0, 10) !== s ||
    s < '1983-07-01'
  )
    throw Error('Expected a Berkeley recording date from July 1983 onward')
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
        ' Berkeley index HTTP ' +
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
      'Review https://search.berkeleydeeds.com/ and set accept_disclaimer to true',
    )
  if (date(from) > date(to)) throw Error('Invalid date range')
  const form = await post(tools, 'NameSearch.php?Accept=Accept', {
    Accept: 'Accept',
  })
  if (!form('form[action="NamePick.php"]').length)
    throw Error('Berkeley search unavailable')
  const out = new Map()
  for (let t = Date.parse(from); t <= Date.parse(to); t += 86400000) {
    const [year, month, day] = new Date(t).toISOString().slice(0, 10).split('-')
    const printed = month + '/' + day + '/' + year
    const pick = await post(tools, 'NamePick.php', {
      search_type: 'Standard',
      sort_type: 'Date',
      'instType[MORTGAGE]': 'MORTGAGE',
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
      throw Error('Incomplete Berkeley name listing')
    if (!+n[1]) continue
    const $ = await post(tools, 'NameDisplay.php', {
      ...fields,
      displaybutton: 'Display Detail Listing',
    })
    const before = out.size
    const details = $('a[href^="DetailScreen.php?inst_num="]')
    details.each((_, el) => {
      if (
        $(el).closest('tr').find('a[href*="view_image.php"][href*="type=pdf"]')
          .length !== 1
      )
        throw Error('Missing or ambiguous recorded mortgage scan in listing')
    })
    $('a[href*="view_image.php"][href*="type=pdf"]').each((_, el) => {
      const cells = $(el).closest('tr').children('td')
      const href = $(el).attr('href')
      const instrument = cells
        .eq(0)
        .find('a')
        .attr('href')
        ?.match(/^DetailScreen\.php\?inst_num=(\d{10}|\d{12})$/)?.[1]
      const pos = cells
        .eq(1)
        .text()
        .trim()
        .match(/^RECORD BOOK-(\d+)-(\d+)$/)
      if (
        !instrument ||
        !pos ||
        cells.eq(0).text().trim() !== printed ||
        cells.eq(2).text().trim() !== 'MORTGAGE' ||
        href !==
          'view_image.php?file=' +
            year +
            '/' +
            month +
            day +
            '/' +
            instrument +
            '.tif&type=pdf'
      )
        throw Error('Berkeley index row mismatch')
      const row = {
        file: href.split('file=')[1].split('&')[0],
        book: pos[1],
        page: pos[2],
      }
      if (
        out.has(instrument) &&
        JSON.stringify(out.get(instrument)) !== JSON.stringify(row)
      )
        throw Error('Conflicting Berkeley index rows')
      out.set(instrument, row)
    })
    if (out.size === before)
      throw Error('No downloadable Berkeley mortgages in nonempty listing')
  }
  return [...out.values()]
}
export async function fetch({ input, params, tools }) {
  if (
    params?.accept_disclaimer !== true ||
    Object.keys(params).length !== 1 ||
    !input ||
    Object.keys(input).sort().join() !== 'book,file,page' ||
    ![input.book, input.page].every(
      (x) => typeof x === 'string' && /^[1-9]\d{0,7}$/.test(x),
    )
  )
    throw Error('Expected one unchanged Berkeley mortgage row')
  const m =
    typeof input.file === 'string' &&
    input.file.match(/^(\d{4})\/(\d\d)(\d\d)\/(\d{10}|\d{12})\.tif$/)
  if (!m || !m[4].startsWith(m[1])) throw Error('Invalid Berkeley scan path')
  date([m[1], m[2], m[3]].join('-'))
  const pdf = await tools.http.request({
    method: 'GET',
    url: base + 'view_image.php',
    multiValueQueryString: { file: [input.file], type: ['pdf'] },
  })
  if (pdf.status !== 200 || pdf.body.subarray(0, 5).toString() !== '%PDF-')
    throw Error('Missing Berkeley mortgage scan')
  await tools.capture.save('mortgage-b' + input.book + '-p' + input.page, pdf)
}
