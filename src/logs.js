// 로그 탭: Tomcat·Spring 로그 파일을 항목으로 보고, 에러 모음, 스택트레이스 줄 → 소스 열기,
// 로그 속 SQL → SQL 칸, MyBatis 문장 → 매퍼 탭. 따라가기(2초마다 새로 읽기).
// panel.js 의 $, el, req, prof, store, load, copy, toast, show, addStatement, tab 을 쓴다. 데이터는 textContent 로만 넣는다.
;(() => {
  const L = { path: '', files: [], mode: 'err', entered: false, follow: false, followT: 0, qT: 0, seq: 0, sel: -1, size: -1, d: null, count: '' }
  const MODES = { err: ['ERROR'], warn: ['ERROR', 'WARN'], all: [] }
  const cur = () => L.files.find((f) => f.path === L.path)

  const ago = (ms) => {
    const s = (Date.now() - ms) / 1000
    return s < 60 ? '방금' : s < 3600 ? `${Math.floor(s / 60)}분 전` : s < 86400 ? `${Math.floor(s / 3600)}시간 전` : `${Math.floor(s / 86400)}일 전`
  }
  const kb = (n) => (n < 1024 * 1024 ? `${Math.max(1, Math.round(n / 1024))}KB` : `${(n / 1024 / 1024).toFixed(1)}MB`)
  const shortTs = (ts) => { const m = /(\d{2}:\d{2}:\d{2})/.exec(ts || ''); return m ? m[1] : (ts || '').slice(0, 19) }
  const shortEx = (ex) => (ex || '').split('.').pop()

  async function files(fresh) {
    const r = await req('log.files', { fresh: !!fresh }, 30000).catch((e) => ({ files: [], error: String(e) }))
    L.files = r.files
    const sel = $('lgFile'); sel.textContent = ''
    if (!L.files.length) {
      const o = el('option', '', '로그 파일 없음'); o.value = ''; sel.appendChild(o)
      $('lgMsg').textContent = '로그 파일을 찾지 못했습니다 — IDE 로 띄운 Tomcat 의 logs, 프로젝트의 logs 폴더를 찾습니다. ⚙ 설정에서 폴더를 더할 수 있습니다.'
      return
    }
    // 이 접속의 프로젝트 → 최근 것 먼저. 묶음(그룹)별로
    const proj = prof()?.project || ''
    const groups = new Map()
    const sorted = [...L.files].sort((a, b) => (+(b.project === proj) - +(a.project === proj)) || b.mtime - a.mtime)
    for (const f of sorted) { if (!groups.has(f.group)) groups.set(f.group, []); groups.get(f.group).push(f) }
    for (const [g, fs] of groups) {
      const og = el('optgroup'); og.label = g
      for (const f of fs.slice(0, 60)) { const o = el('option', '', `${f.name} · ${kb(f.size)} · ${ago(f.mtime)}`); o.value = f.path; og.appendChild(o) }
      sel.appendChild(og)
    }
    if (!L.path || !L.files.some((f) => f.path === L.path)) {
      L.path = (await load('lg:path:' + proj, '')) || ''
      if (!L.files.some((f) => f.path === L.path)) L.path = (sorted.find((f) => !f.access && !f.path.endsWith('.gz')) || sorted[0]).path
    }
    sel.value = L.path
  }

  async function view(opts = {}) {
    if (!L.path) return
    const seq = ++L.seq
    if (!opts.quiet) $('lgMsg').textContent = '읽는 중…'
    const input = L.mode === 'groups' ? { path: L.path, groups: true } : { path: L.path, levels: MODES[L.mode], q: $('lgQ').value.trim(), limit: 500 }
    const r = await req('log.view', input, 60000).catch((e) => ({ ok: false, error: String(e && e.message || e) }))
    if (seq !== L.seq) return
    if (!r.ok) { $('lgMsg').textContent = r.error; return }
    if (opts.quiet && r.size === L.size) return
    const grew = L.size >= 0 && r.size > L.size
    L.size = r.size
    const ul = $('lgList')
    const atEnd = ul.scrollTop + ul.clientHeight >= ul.scrollHeight - 30
    ul.textContent = ''
    const c = r.counts || {}
    const parts = [`전체 ${r.total.toLocaleString()}`]
    if (c.ERROR) parts.push(`에러 ${c.ERROR}`)
    if (c.WARN) parts.push(`경고 ${c.WARN}`)
    if (L.mode === 'groups') {
      for (const g of r.groups) {
        const li = el('li', 'lv-' + (g.level || 'x').toLowerCase())
        const t = el('div', 't'); t.appendChild(el('span', 'cnt', `${g.count}×`))
        t.appendChild(document.createTextNode(g.ex ? shortEx(g.ex) : (g.msg || '').slice(0, 80)))
        if (g.where) t.appendChild(el('span', 'wh', ' @ ' + g.where))
        li.appendChild(t)
        li.appendChild(el('div', 'c', `${shortTs(g.ts)}${g.count > 1 ? ` (처음 ${shortTs(g.firstTs)})` : ''} · ${g.msg}`))
        li.title = `${g.ex || ''}\n${g.msg}`
        li.onclick = () => pick(g.last, li)
        if (g.last === L.sel) li.classList.add('on')
        ul.appendChild(li)
      }
      $('lgMsg').textContent = `${parts.join(' · ')} — 에러 ${r.groups.length}종류 (같은 예외·같은 코드 줄끼리)`
    } else {
      for (const e of r.entries) {
        const li = el('li', 'lv-' + (e.level || 'x').toLowerCase())
        const t = el('div', 't')
        t.appendChild(el('span', 'ts', shortTs(e.ts)))
        if (e.level) t.appendChild(el('span', 'lv', e.level))
        t.appendChild(document.createTextNode(e.logger || e.thread || ''))
        if (e.ex) t.appendChild(el('span', 'wh', ' ' + shortEx(e.ex)))
        if (e.n > 1) t.appendChild(el('span', 'n', ` +${e.n - 1}줄`))
        li.appendChild(t)
        li.appendChild(el('div', 'c', e.msg))
        li.title = `${e.ts} [${e.thread}] ${e.logger}\n${e.msg}`
        li.onclick = () => pick(e.i, li)
        if (e.i === L.sel) li.classList.add('on')
        ul.appendChild(li)
      }
      const shown = r.entries.length
      $('lgMsg').textContent = `${parts.join(' · ')} — ${shown ? `${r.more ? '최근 ' : ''}${shown}개 표시` : '맞는 항목 없음'}${r.cut ? ' · 큰 파일이라 끝 16MB 만' : ''}`
    }
    if (atEnd || !opts.quiet) ul.scrollTop = L.mode === 'groups' ? 0 : ul.scrollHeight
    if (grew && opts.quiet && (c.ERROR || 0) > (L.errs || 0)) toast(`새 에러 ${c.ERROR - (L.errs || 0)}건`)
    L.errs = c.ERROR || 0
  }

  async function pick(i, li) {
    L.sel = i
    document.querySelectorAll('#lgList li.on').forEach((x) => x.classList.remove('on'))
    if (li) li.classList.add('on')
    const path = L.path
    const r = await req('log.entry', { path, i, project: cur()?.project || prof()?.project || '' }, 60000).catch((e) => ({ ok: false, error: String(e) }))
    if (L.sel !== i || L.path !== path) return
    show('lgDetail', true)
    L.d = r.ok ? r : null
    const box = $('lgText'); box.textContent = ''
    if (!r.ok) { $('lgTitle').textContent = '읽지 못함'; box.textContent = r.error; show('lgSql', false); show('lgMapper', false); return }
    const e = r.entry
    $('lgTitle').textContent = `${e.level || '—'} · ${e.ts}${e.thread ? ` · [${e.thread}]` : ''}`
    $('lgWhere').textContent = `${e.logger || ''}  (${(cur()?.name || '')}:${e.line})`
    show('lgSql', !!r.sql); show('lgMapper', !!r.mapper)
    $('lgMapper').textContent = r.mapper ? `매퍼: ${r.mapper.split('.').slice(-1)[0]}` : ''
    $('lgMapper').title = r.mapper ? `매퍼 탭에서 ${r.mapper} 열기` : ''
    renderText(r)
  }

  /** 본문: 앱 코드 줄은 눌러서 열기, 라이브러리 줄이 길게 이어지면 접기 */
  function renderText(r) {
    const box = $('lgText')
    const lines = r.text.split('\n')
    let fi = 0, libRun = []
    const flush = () => {
      if (!libRun.length) return
      if (libRun.length <= 2) { for (const l of libRun) box.appendChild(el('div', 'ln lib', l)) }
      else {
        const d = el('details', 'libs'); d.appendChild(el('summary', '', `… 라이브러리 ${libRun.length}줄`))
        for (const l of libRun) d.appendChild(el('div', 'ln lib', l))
        box.appendChild(d)
      }
      libRun = []
    }
    for (const l of lines.slice(0, 4000)) {
      if (/^\s*at\s/.test(l) && fi < r.frames.length) {
        const f = r.frames[fi++]
        if (!f.app) { libRun.push(l); continue }
        flush()
        const dv = el('div', 'ln app')
        if (f.path) {
          const a = el('a', '', l.trim()); a.href = '#'; a.title = `${f.path}:${f.line} 열기`
          a.onclick = async (ev) => { ev.preventDefault(); const o = await req('log.open', { path: f.path, line: f.line }, 20000).catch((x) => ({ ok: false, error: String(x) })); toast(o.ok ? '소스를 열었습니다' : o.error) }
          dv.appendChild(document.createTextNode('    ')); dv.appendChild(a)
        } else dv.textContent = l
        box.appendChild(dv)
        continue
      }
      flush()
      box.appendChild(el('div', /^(Caused by|###|\S+(Exception|Error)\b)/.test(l.trim()) ? 'ln cause' : 'ln', l))
    }
    flush()
    if (lines.length > 4000 || r.cut) box.appendChild(el('div', 'ln muted', `… (${lines.length.toLocaleString()}줄 중 앞부분만)`))
    box.scrollTop = 0
  }

  function setMode(m) {
    L.mode = m
    document.querySelectorAll('#lgModes button').forEach((b) => b.classList.toggle('on', b.dataset.m === m))
    $('lgQ').disabled = m === 'groups'
    store('lg:mode', m)
    view()
  }

  function setFollow(on) {
    L.follow = on
    $('lgFollow').classList.toggle('on', on)
    $('lgFollow').textContent = on ? '● 따라가는 중' : '따라가기'
    clearInterval(L.followT)
    if (on) L.followT = setInterval(() => { if (!document.hidden && !$('tab-logs').hidden) view({ quiet: true }) }, 2000)
  }

  $('lgFile').onchange = () => { L.path = $('lgFile').value; L.sel = -1; L.size = -1; L.errs = 0; show('lgDetail', false); store('lg:path:' + (prof()?.project || ''), L.path); delBtn(); view() }
  $('lgRefresh').onclick = async () => { await files(true); L.size = -1; view() }
  // ── 원하는 로그 열기 ──
  const delBtn = () => { const f = cur(); show('lgDel', !!f?.custom); $('lgDel').title = f?.custom ? `${f.custom} 를 목록에서 빼기 (파일은 그대로)` : '' }
  async function opened(r) {
    if (r.cancel) return
    if (!r.ok) { $('lgAddMsg').textContent = r.error; return }
    await files(true)
    if (r.path) { L.path = r.path; $('lgFile').value = r.path; $('lgFile').onchange() }
    $('lgAddMsg').textContent = r.note || ''
    if (!r.note) show('lgAdd', false)
  }
  $('lgAddBtn').onclick = () => { show('lgAdd', $('lgAdd').hidden); delBtn(); if (!$('lgAdd').hidden) $('lgPath').focus() }
  $('lgAddClose').onclick = () => show('lgAdd', false)
  $('lgPathGo').onclick = async () => { const v = $('lgPath').value.trim(); if (v) opened(await req('log.add', { path: v }, 30000).catch((e) => ({ ok: false, error: String(e) }))) }
  $('lgPath').onkeydown = (e) => { if (e.key === 'Enter') { e.preventDefault(); $('lgPathGo').onclick() } }
  $('lgPickFile').onclick = async () => { $('lgAddMsg').textContent = '고르기 창을 띄웠습니다…'; const r = await req('log.pick', {}, 600000).catch((e) => ({ ok: false, error: String(e) })); $('lgAddMsg').textContent = ''; opened(r) }
  $('lgPickDir').onclick = async () => { $('lgAddMsg').textContent = '고르기 창을 띄웠습니다…'; const r = await req('log.pick', { folder: true }, 600000).catch((e) => ({ ok: false, error: String(e) })); $('lgAddMsg').textContent = ''; opened(r) }
  $('lgDel').onclick = async () => { const f = cur(); if (!f?.custom) return; await req('log.remove', { path: f.custom }); L.path = ''; await files(true); L.size = -1; delBtn(); view() }
  // 끌어 놓기: Orca(Electron)는 File.path 를 줄 때가 있다. 없으면 경로를 적게 안내
  for (const id of ['tab-logs']) {
    const box = $(id)
    box.addEventListener('dragover', (e) => { e.preventDefault() })
    box.addEventListener('drop', async (e) => {
      e.preventDefault()
      const f = e.dataTransfer?.files?.[0]
      const uri = (e.dataTransfer?.getData('text/uri-list') || e.dataTransfer?.getData('text/plain') || '').split('\n')[0].trim()
      const path = (f && f.path) || (uri.startsWith('file://') || uri.startsWith('/') ? uri : '')
      show('lgAdd', true)
      if (!path) { $('lgAddMsg').textContent = '끌어 놓은 파일의 경로를 알 수 없습니다 — 「파일 고르기…」나 경로 입력을 써 주세요'; return }
      $('lgPath').value = path; $('lgPathGo').onclick()
    })
  }
  $('lgFollow').onclick = () => setFollow(!L.follow)
  $('lgQ').oninput = () => { clearTimeout(L.qT); L.qT = setTimeout(() => view(), 250) }
  document.querySelectorAll('#lgModes button').forEach((b) => (b.onclick = () => setMode(b.dataset.m)))
  $('lgCopy').onclick = () => L.d && copy(L.d.text, '로그')
  $('lgSql').onclick = () => { if (L.d?.sql) { addStatement(`-- 로그에서 (${L.d.entry.ts})\n${L.d.sql}`, false); toast('SQL 칸에 넣었습니다 — ? 자리에 값을 넣어 실행하세요') } }
  $('lgMapper').onclick = () => { if (L.d?.mapper) window.Mapper?.openName(L.d.mapper) }

  window.Logs = {
    /** API 탭에서: 그 프로젝트의 가장 최근 로그 파일을 에러 보기로 */
    async showErrors(project) {
      tab('logs')
      await this.enter()
      await files(true)
      const f = L.files.filter((x) => !x.access && (!project || x.project === project)).sort((a, b) => b.mtime - a.mtime)[0]
      if (f) { L.path = f.path; $('lgFile').value = f.path }
      L.size = -1; setMode('err')
    },
    async enter() {
      if (L.entered) return
      L.entered = true
      const m = await load('lg:mode', 'err')
      L.mode = MODES[m] || m === 'groups' ? m : 'err'
      document.querySelectorAll('#lgModes button').forEach((b) => b.classList.toggle('on', b.dataset.m === L.mode))
      $('lgQ').disabled = L.mode === 'groups'
      await files(false)
      view()
    }
  }
  if (!$('tab-logs').hidden) window.Logs.enter()
})()
