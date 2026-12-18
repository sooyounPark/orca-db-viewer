// 매퍼 탭: MyBatis 매퍼 XML 의 문장을 골라 파라미터를 넣고, 조립된 SQL 을 보고 실행한다.
// panel.js 의 $, el, req, prof, dia, store, load, copy, toast, show, addStatement 를 쓴다. 데이터는 textContent 로만 넣는다.
;(() => {
  const M = { key: '', info: null, values: {}, sql: '', entered: false, listT: 0, buildT: 0, saveT: 0, items: [], seq: 0 }
  const vkey = () => (M.info ? `mbv:${M.info.stmt.ns}.${M.info.stmt.id}` : '')

  function fillProjects(projects) {
    const sel = $('mbProj'), want = M.proj || ''
    sel.textContent = ''
    const all = el('option', '', `전체 프로젝트`); all.value = ''; sel.appendChild(all)
    for (const p of projects) { const o = el('option', '', p); o.value = p; sel.appendChild(o) }
    sel.value = projects.includes(want) ? want : ''
  }

  async function list(fresh) {
    const seq = ++M.seq
    if (fresh || !M.items.length) $('mbMsg').textContent = '매퍼 파일 읽는 중…'
    let r
    try { r = await req('mb.list', { project: M.proj || '', q: $('mbQ').value.trim(), fresh: !!fresh }, 60000) }
    catch (e) { $('mbMsg').textContent = '매퍼를 읽지 못함: ' + String(e && e.message || e); return }
    if (seq !== M.seq) return
    if (M.proj && !r.projects.includes(M.proj)) { M.proj = ''; return list(false) }   // 이 접속의 프로젝트에 매퍼가 없으면 전체
    fillProjects(r.projects)
    M.items = r.items
    const ul = $('mbList'); ul.textContent = ''
    for (const s of r.items) {
      const li = el('li'); if (s.key === M.key) li.className = 'on'
      const t = el('div', 't'); t.appendChild(el('span', 'k ' + s.kind, s.kind)); t.appendChild(document.createTextNode(s.id)); li.appendChild(t)
      li.appendChild(el('div', 'c', `${s.ns} · ${s.file.split('/').pop()}:${s.line}`))
      li.title = `${s.ns}.${s.id}\n${s.project}/${s.file}:${s.line}`
      li.onclick = () => pick(s, li)
      ul.appendChild(li)
    }
    $('mbMsg').textContent = !r.all ? '매퍼 XML 을 찾지 못했습니다 — ⚙ 설정의 프로젝트 폴더를 확인하세요'
      : !r.total ? '맞는 문장이 없습니다'
      : `${r.items.length < r.total ? `${r.items.length} / ` : ''}${r.total}개 문장${r.items.length < r.total ? ' — 검색어로 좁혀 주세요' : ''}`
  }

  async function pick(s, li) {
    M.key = s.key
    document.querySelectorAll('#mbList li.on').forEach((x) => x.classList.remove('on'))
    if (li) li.classList.add('on')
    const r = await req('mb.get', { key: s.key }).catch((e) => ({ ok: false, error: String(e) }))
    if (M.key !== s.key) return
    show('mbDetail', true)
    if (!r.ok) { $('mbName').textContent = s.id; $('mbFile').textContent = r.error; $('mbParams').textContent = ''; $('mbSql').textContent = ''; M.info = null; return }
    M.info = r
    $('mbName').textContent = `${r.stmt.kind.toUpperCase()} · ${r.stmt.id}`
    $('mbFile').textContent = `${r.stmt.ns} — ${r.stmt.project}/${r.stmt.file}:${r.stmt.line}`
    $('mbRaw').textContent = r.raw
    M.values = await load(vkey(), {}) || {}
    renderParams()
    build()
  }

  function renderParams() {
    const box = $('mbParams'); box.textContent = ''
    const ps = M.info.params
    show('mbHint', ps.length > 0)
    if (!ps.length) { box.appendChild(el('span', 'muted small', '파라미터 없음')); return }
    for (const p of ps) {
      const id = 'mbp-' + p.name.replace(/[^\w]/g, '_')
      const lab = el('label', '', p.name); lab.htmlFor = id
      const kindText = { list: '목록', $: '${} 그대로', test: '조건에만', '#': '' }[p.kind]
      if (kindText) lab.appendChild(el('span', 'pk', kindText))
      if (p.kind === '$') lab.title = '${} 는 값이 SQL 에 글자 그대로 들어갑니다(따옴표 없음)'
      if (p.kind === 'test') lab.title = '<if test> 같은 조건에만 쓰여 SQL 에는 안 들어가는 값'
      const inp = el('input'); inp.id = id; inp.spellcheck = false; inp.value = M.values[p.name] ?? ''
      inp.placeholder = p.kind === 'list' ? (p.fields?.length ? `JSON: [{"${p.fields.join('":"","')}":""}]` : '쉼표로: A,B,C') : p.jdbcType ? `null · ${p.jdbcType}` : 'null'
      inp.classList.toggle('set', inp.value !== '')
      inp.oninput = () => {
        if (inp.value === '') delete M.values[p.name]; else M.values[p.name] = inp.value
        inp.classList.toggle('set', inp.value !== '')
        clearTimeout(M.buildT); M.buildT = setTimeout(build, 180)
        clearTimeout(M.saveT); const k = vkey(), v = { ...M.values }; M.saveT = setTimeout(() => store(k, v), 500)
      }
      inp.onkeydown = (e) => { if ((e.metaKey || e.ctrlKey) && e.key === 'Enter') { e.preventDefault(); clearTimeout(M.buildT); build().then(() => runIt(true)) } }
      box.appendChild(lab); box.appendChild(inp)
    }
  }

  async function build() {
    if (!M.info) return
    const key = M.key
    const r = await req('mb.build', { key, values: M.values, dialect: dia().d }).catch((e) => ({ ok: false, error: String(e) }))
    if (key !== M.key) return
    const w = $('mbWarn'); w.textContent = ''
    if (!r.ok) { M.sql = ''; $('mbSql').textContent = ''; w.appendChild(el('div', '', r.error)); show('mbWarn', true); return }
    M.sql = r.sql
    $('mbSql').textContent = r.sql
    const notes = [...r.warnings]
    const miss = r.missing.filter((m) => !M.info.params.some((p) => p.name === m && p.kind === '$'))
    if (miss.length) notes.unshift(`값 없음 → NULL: ${miss.join(', ')}`)
    for (const n of notes.slice(0, 8)) w.appendChild(el('div', '', '• ' + n))
    show('mbWarn', notes.length > 0)
  }

  function runIt(andRun) {
    if (!M.sql) { toast('조립된 SQL 이 없음'); return }
    addStatement(`-- ${M.info.stmt.ns}.${M.info.stmt.id}\n${M.sql}`, andRun)
  }

  $('mbQ').oninput = () => { clearTimeout(M.listT); M.listT = setTimeout(() => list(false), 200) }
  $('mbQ').onkeydown = (e) => { if (e.key === 'Enter' && M.items[0]) { e.preventDefault(); pick(M.items[0], $('mbList').firstElementChild) } }
  $('mbProj').onchange = () => { M.proj = $('mbProj').value; list(false) }
  $('mbRefresh').onclick = () => list(true)
  $('mbRun').onclick = () => runIt(true)
  $('mbInsert').onclick = () => runIt(false)
  $('mbCopy').onclick = () => M.sql && copy(M.sql, 'SQL')
  $('mbClear').onclick = () => { M.values = {}; store(vkey(), {}); renderParams(); build() }
  $('mbOpen').onclick = async () => {
    const r = await req('mb.open', { key: M.key }, 20000).catch((e) => ({ ok: false, error: String(e) }))
    if (!r.ok) toast(r.error); else toast('원본을 열었습니다')
  }

  window.Mapper = {
    /** 로그에서: namespace.id 문장을 매퍼 탭에서 연다 */
    async openName(name) {
      tab('mapper')
      const r = await req('mb.find', { name }, 60000).catch(() => ({ key: null }))
      const id = name.split('.').pop()
      M.proj = ''; $('mbQ').value = id
      await list(false)
      if (!r.key) { toast('매퍼에서 찾지 못함: ' + name); return }
      const s = M.items.find((x) => x.key === r.key)
      const li = s ? $('mbList').children[M.items.indexOf(s)] : null
      pick(s || { key: r.key, id }, li)
    },
    enter() {
      if (M.entered) return
      M.entered = true
      M.proj = prof()?.project || ''
      list(false)
    },
    onConn() {
      if (!M.entered) return
      const p = prof()?.project || ''
      if (p && p !== M.proj) { M.proj = p; list(false) }
      if (M.info) build()   // DB 종류가 바뀌면 _databaseId·참/거짓 표기가 달라짐
    }
  }
  if (!$('tab-mapper').hidden) window.Mapper.enter()
})()
