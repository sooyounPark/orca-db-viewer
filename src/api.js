// API 탭: 프로젝트 컨트롤러의 엔드포인트를 골라 값 넣고 로컬·개발 서버로 보낸다. 응답 보기, curl 복사,
// 5xx 면 로그 탭으로. panel.js 의 $, el, req, prof, store, load, copy, toast, show, tab 을 쓴다. 데이터는 textContent 로만.
;(() => {
  const A = { key: '', ep: null, vals: {}, body: '', entered: false, listT: 0, saveT: 0, items: [], seq: 0, proj: '' }
  const vkey = () => (A.ep ? `apv:${A.ep.cls}.${A.ep.fn}.${A.ep.method}.${A.ep.path}` : '')
  const COLORS = { GET: 'get', POST: 'post', PUT: 'put', PATCH: 'put', DELETE: 'del' }

  function fillProjects(projects) {
    const sel = $('apProj'), want = A.proj || ''
    sel.textContent = ''
    const all = el('option', '', '전체 프로젝트'); all.value = ''; sel.appendChild(all)
    for (const p of projects) { const o = el('option', '', p); o.value = p; sel.appendChild(o) }
    sel.value = projects.includes(want) ? want : ''
  }

  async function list(fresh) {
    const seq = ++A.seq
    if (fresh || !A.items.length) $('apMsg').textContent = '컨트롤러 읽는 중… (처음엔 몇 초)'
    let r
    try { r = await req('api.list', { project: A.proj || '', q: $('apQ').value.trim(), fresh: !!fresh }, 120000) }
    catch (e) { $('apMsg').textContent = '컨트롤러를 읽지 못함: ' + String(e && e.message || e); return }
    if (seq !== A.seq) return
    if (A.proj && !r.projects.includes(A.proj)) { A.proj = ''; return list(false) }
    fillProjects(r.projects)
    A.items = r.items
    const ul = $('apList'); ul.textContent = ''
    for (const s of r.items) {
      const li = el('li'); if (s.key === A.key) li.className = 'on'
      const t = el('div', 't'); t.appendChild(el('span', 'm ' + (COLORS[s.method] || ''), s.method)); t.appendChild(document.createTextNode(s.path)); li.appendChild(t)
      li.appendChild(el('div', 'c', `${s.cls}.${s.fn}${A.proj ? '' : ' · ' + s.project}`))
      li.title = `${s.method} ${s.path}\n${s.project} · ${s.cls}.${s.fn}():${s.line}`
      li.onclick = () => pick(s, li)
      ul.appendChild(li)
    }
    $('apMsg').textContent = !r.all ? '컨트롤러를 찾지 못했습니다 - ⚙ 설정의 프로젝트 폴더를 확인하세요'
      : !r.total ? '맞는 API 가 없습니다'
      : `${r.items.length < r.total ? `${r.items.length} / ` : ''}${r.total}개 API${r.items.length < r.total ? ' - 검색어로 좁혀 주세요 (경로·메서드·클래스)' : ''}`
  }

  async function pick(s, li) {
    A.key = s.key
    document.querySelectorAll('#apList li.on').forEach((x) => x.classList.remove('on'))
    if (li) li.classList.add('on')
    const r = await req('api.get', { key: s.key }, 60000).catch((e) => ({ ok: false, error: String(e) }))
    if (A.key !== s.key) return
    show('apDetail', true)
    show('apRes', false)
    if (!r.ok) { $('apName').textContent = s.path; $('apFile').textContent = r.error; A.ep = null; return }
    A.ep = r.ep
    $('apName').textContent = `${r.ep.method} ${r.ep.path}`
    $('apFile').textContent = `${r.ep.project} · ${r.ep.cls}.${r.ep.fn}() :${r.ep.line}${r.ep.bodyType ? ` · 본문 ${r.ep.bodyType}` : ''}`
    $('apMethod').value = r.ep.method
    // 서버 주소: 저장한 것 → 추정한 것
    const dl = $('apBases'); dl.textContent = ''
    for (const b of r.bases) { const o = el('option'); o.value = b; dl.appendChild(o) }
    $('apBase').value = (await load('apb:' + r.ep.project, '')) || r.bases[0] || 'http://localhost:8080'
    $('apHdr').value = (await load('aph:' + r.ep.project, '')) || ''
    const saved = (await load(vkey(), null)) || {}
    A.vals = saved.vals || {}
    A.body = saved.body ?? r.ep.body
    renderParams()
    cookieInfo()
  }

  function save() {
    clearTimeout(A.saveT)
    const k = vkey(), v = { vals: { ...A.vals }, body: A.body }, p = A.ep?.project
    A.saveT = setTimeout(() => { store(k, v); if (p) { store('apb:' + p, $('apBase').value.trim()); store('aph:' + p, $('apHdr').value) } }, 400)
  }

  function renderParams() {
    const box = $('apParams'); box.textContent = ''
    const ps = A.ep.params
    const names = { path: '경로', query: A.ep.form && $('apMethod').value !== 'GET' ? '폼' : '쿼리', header: '헤더', file: '파일' }
    for (const p of ps) {
      const id = 'app-' + p.in + '-' + p.name.replace(/[^\w]/g, '_')
      const lab = el('label', '', p.name); lab.htmlFor = id
      lab.appendChild(el('span', 'pk', names[p.in] + (p.required ? ' *' : '')))
      lab.title = `${p.type}${p.required ? ' · 꼭 필요' : ''}${p.def !== undefined ? ` · 기본값 ${p.def}` : ''}`
      const inp = el('input'); inp.id = id; inp.spellcheck = false
      const k = p.in + ':' + p.name
      inp.value = A.vals[k] ?? ''
      inp.placeholder = p.in === 'file' ? '보낼 파일 경로 - 예: ~/Desktop/a.xlsx' : p.def !== undefined ? `기본 ${p.def}` : p.type
      inp.oninput = () => { if (inp.value === '') delete A.vals[k]; else A.vals[k] = inp.value; preview(); save() }
      inp.onkeydown = (e) => { if ((e.metaKey || e.ctrlKey) && e.key === 'Enter') { e.preventDefault(); sendIt() } }
      box.appendChild(lab)
      if (p.in === 'file') {
        const wrap = el('div', 'row'); wrap.appendChild(inp)
        const b = el('button', 'sm', '고르기…'); b.title = '맥 파일 고르기 창'
        b.onclick = async () => { const r = await req('api.pickFile', {}, 600000).catch((e) => ({ ok: false, error: String(e) })); if (r.ok) { inp.value = r.path; inp.oninput() } else if (!r.cancel) toast(r.error) }
        wrap.appendChild(b); box.appendChild(wrap)
      } else box.appendChild(inp)
    }
    if (!ps.length) box.appendChild(el('span', 'muted small', '파라미터 없음'))
    const m = $('apMethod').value
    show('apBodyBox', m !== 'GET' && m !== 'HEAD' && (!!A.ep.bodyType || !A.ep.form))
    $('apBody').value = A.body || ''
    preview()
  }

  /** 보낼 요청 만들기 */
  function build() {
    const ep = A.ep, m = $('apMethod').value
    let path = ep.path
    const missing = []
    for (const p of ep.params.filter((x) => x.in === 'path')) {
      const v = A.vals['path:' + p.name]
      if (!v) missing.push(p.name)
      path = path.replace(new RegExp(`\\{${p.name}(:[^}]*)?\\}`), encodeURIComponent(v || `{${p.name}}`))
    }
    const qs = new URLSearchParams()
    for (const p of ep.params.filter((x) => x.in === 'query')) { const v = A.vals['query:' + p.name]; if (v !== undefined) qs.append(p.name, v) }
    const headers = {}
    for (const line of $('apHdr').value.split('\n')) { const i = line.indexOf(':'); if (i > 0) headers[line.slice(0, i).trim()] = line.slice(i + 1).trim() }
    for (const p of ep.params.filter((x) => x.in === 'header')) { const v = A.vals['header:' + p.name]; if (v) headers[p.name] = v }
    let body, form, files
    const fileVals = ep.params.filter((x) => x.in === 'file' && A.vals['file:' + x.name])
    const multipart = fileVals.length > 0 && m !== 'GET' && m !== 'HEAD'
    const asForm = (ep.form || multipart) && !ep.bodyType && m !== 'GET' && m !== 'HEAD'
    if (multipart) {
      files = Object.fromEntries(fileVals.map((x) => [x.name, A.vals['file:' + x.name]]))
      form = Object.fromEntries(qs)
      if (ep.bodyType && (A.body || '').trim()) form[ep.params.find((x) => x.in === 'body')?.name || 'data'] = A.body
    } else if (asForm) { body = qs.toString(); headers['Content-Type'] = headers['Content-Type'] || 'application/x-www-form-urlencoded' }
    else if (m !== 'GET' && m !== 'HEAD' && (A.body || '').trim()) { body = A.body; headers['Content-Type'] = headers['Content-Type'] || 'application/json' }
    const base = $('apBase').value.trim().replace(/\/+$/, '')
    const url = base + path + (!asForm && qs.toString() ? '?' + qs.toString() : '')
    return { url: multipart ? base + path : url, method: m, headers, body, form, files, missing }
  }

  function preview() {
    if (!A.ep) return
    const r = build()
    $('apUrl').textContent = `${r.method} ${r.url}`
    const w = []
    if (r.missing.length) w.push(`경로 값 없음: ${r.missing.join(', ')}`)
    const reqd = A.ep.params.filter((p) => p.required && p.in !== 'path' && p.in !== 'file' && !A.vals[p.in + ':' + p.name]).map((p) => p.name)
    if (reqd.length) w.push(`꼭 필요한 값 없음: ${reqd.join(', ')}`)
    if (A.body && /json/.test(r.headers['Content-Type'] || '')) { try { JSON.parse(A.body) } catch { w.push('본문 JSON 이 올바르지 않습니다') } }
    $('apWarn').textContent = w.join(' · ')
    show('apWarn', w.length > 0)
  }

  async function cookieInfo() {
    let origin = ''
    try { origin = new URL($('apBase').value.trim()).origin } catch { /* */ }
    if (!origin) { $('apCk').textContent = ''; return }
    const r = await req('api.cookies', { origin }).catch(() => ({ count: 0 }))
    $('apCk').textContent = r.count ? `세션 쿠키 ${r.count}개` : '쿠키 없음'
    $('apCk').title = r.count ? '로그인 응답에서 받은 쿠키를 이 서버로 보내는 요청에 붙입니다' : '로그인 API(예: POST /signin)를 한 번 보내면 받은 쿠키가 이후 요청에 붙습니다'
    show('apCkClear', r.count > 0)
  }

  async function sendIt() {
    if (!A.ep) return
    const r = build()
    $('apSend').disabled = true
    $('apStatus').textContent = '보내는 중…'; $('apStatus').className = 'muted'
    show('apRes', true)
    $('apOut').textContent = ''
    const a = await req('api.send', { url: r.url, method: r.method, headers: r.headers, body: r.files ? undefined : r.body, ...(r.files ? { form: r.form, files: r.files } : {}) }, 120000).catch((e) => ({ ok: false, error: String(e && e.message || e) }))
    $('apSend').disabled = false
    show('apLog', false)
    if (!a.ok) { $('apStatus').textContent = a.error; $('apStatus').className = 'bad'; $('apResH').textContent = ''; return }
    $('apStatus').textContent = `${a.status} ${a.statusText || ''} · ${a.ms}ms · ${a.size.toLocaleString()}바이트${a.location ? ` → ${a.location}` : ''}${a.partial ? ' · 2MB 또는 60초에서 끊고 받은 데까지만' : a.cut ? ' · 앞 400KB 만' : ''}`
    $('apStatus').className = a.status >= 500 ? 'bad' : a.status >= 400 ? 'warnc' : a.status >= 300 ? 'muted' : 'okc'
    $('apOut').textContent = a.body
    $('apResH').textContent = Object.entries(a.headers).map(([k, v]) => `${k}: ${v}`).join('\n')
    show('apLog', a.status >= 500)
    if (a.status === 401 || (a.status === 302 && /login|signin/i.test(a.location || ''))) toast('로그인이 필요해 보입니다 - 로그인 API 를 먼저 보내 보세요')
    if (a.status === 403) toast('403 - 권한이 없거나 CSRF 토큰이 필요할 수 있습니다')
    cookieInfo()
  }

  function curl() {
    const r = build()
    const q = (s) => `'${String(s).replace(/'/g, `'\\''`)}'`
    let s = `curl -i -X ${r.method} ${q(r.url)}`
    for (const [k, v] of Object.entries(r.headers)) s += ` \\\n  -H ${q(`${k}: ${v}`)}`
    if (r.files) { for (const [k, v] of Object.entries(r.form || {})) s += ` \\\n  -F ${q(`${k}=${v}`)}`; for (const [k, v] of Object.entries(r.files)) s += ` \\\n  -F ${q(`${k}=@${v}`)}` }
    else if (r.body) s += ` \\\n  --data ${q(r.body)}`
    copy(s, 'curl')
  }

  $('apQ').oninput = () => { clearTimeout(A.listT); A.listT = setTimeout(() => list(false), 200) }
  $('apQ').onkeydown = (e) => { if (e.key === 'Enter' && A.items[0]) { e.preventDefault(); pick(A.items[0], $('apList').firstElementChild) } }
  $('apProj').onchange = () => { A.proj = $('apProj').value; list(false) }
  $('apRefresh').onclick = () => list(true)
  $('apMethod').onchange = () => renderParams()
  $('apBase').oninput = () => { preview(); save(); clearTimeout(A.ckT); A.ckT = setTimeout(cookieInfo, 400) }
  $('apHdr').oninput = () => { preview(); save() }
  $('apBody').oninput = () => { A.body = $('apBody').value; preview(); save() }
  $('apBody').onkeydown = (e) => { if ((e.metaKey || e.ctrlKey) && e.key === 'Enter') { e.preventDefault(); sendIt() } }
  $('apBodyReset').onclick = () => { A.body = A.ep?.body || ''; $('apBody').value = A.body; preview(); save() }
  $('apSend').onclick = sendIt
  $('apCurl').onclick = () => A.ep && curl()
  $('apCopy').onclick = () => copy($('apOut').textContent, '응답')
  $('apClear').onclick = () => { A.vals = {}; A.body = A.ep?.body || ''; save(); renderParams() }
  $('apCkClear').onclick = async () => { try { await req('api.cookies', { origin: new URL($('apBase').value.trim()).origin, clear: true }) } catch { /* */ } cookieInfo() }
  $('apLog').onclick = () => window.Logs?.showErrors(A.ep?.project || '')
  $('apOpen').onclick = async () => { const r = await req('api.open', { key: A.key }, 20000).catch((e) => ({ ok: false, error: String(e) })); toast(r.ok ? '원본을 열었습니다' : r.error) }

  window.Api = {
    enter() {
      if (A.entered) return
      A.entered = true
      A.proj = prof()?.project || ''
      list(false)
    },
    onConn() {
      if (!A.entered) return
      const p = prof()?.project || ''
      if (p && p !== A.proj) { A.proj = p; list(false) }
    }
  }
  if (!$('tab-api').hidden) window.Api.enter()
})()
