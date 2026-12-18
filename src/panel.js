// DB 보기 패널(HTML). 데이터는 전부 textContent 로만 넣는다(HTML 해석 금지).
const $ = (id) => document.getElementById(id)
const req = (name, input, timeoutMs) => orca.plugin.request(name, input, timeoutMs ? { timeoutMs } : undefined)
const S = { profiles: [], tables: [], picked: '', busy: false, pendingSql: '', result: null, schema: null, cols: [], sort: null, server: null }

const el = (tag, cls, text) => { const e = document.createElement(tag); if (cls) e.className = cls; if (text !== undefined) e.textContent = text; return e }
const prof = () => S.profiles.find((p) => p.id === $('conn').value)
const show = (id, on) => { $(id).hidden = !on }
const Dl = window.SqlDialect
// 같은 화면을 두 곳에서 씀: 오른쪽 패널, 그리고 .dbsql 파일을 여는 편집기 탭(워크시트, 여러 개 띄울 수 있음)
// 워크시트(편집기 탭)는 sheet.html 로 열린다 - 패널에도 orca.document 가 있는 Orca 판이 있어 그것만으론 못 가른다
const SHEET = !!(window.DBV_SHEET && window.orca && orca.document)
if (SHEET) document.body.classList.add('sheet')
// 넓을 때만 두 칸(왼쪽 목록, 오른쪽 SQL·결과). 좁으면 한 칸 + SQL 탭
const WIDE_PX = () => (SHEET ? 760 : 900)
function layout() {
  const w = window.innerWidth >= WIDE_PX()
  if (w === document.body.classList.contains('wide')) { gridLayout(); return }
  document.body.classList.toggle('wide', w)
  gridLayout()
  if (S.cur) tab(w ? S.cur : (S.cur === 'tables' && SHEET ? 'query' : S.cur))
}
let sheet = null                                            // 워크시트: 파일과 동기화하는 세션 { conn, sql }
const META = /^-- db-viewer: (\S*)[^\n]*\n?/
const decodeSheet = (c) => { const t = c.kind === 'text' ? c.text : ''; const m = t.match(META); return { conn: m ? m[1] : '', sql: m ? t.slice(m[0].length) : t } }
const encodeSheet = (v) => ({ kind: 'text', text: `-- db-viewer: ${v.conn || ''} (DB 보기 워크시트 - 이 줄은 접속 정보)\n${v.sql}` })
function saveSql() {
  if (SHEET) { if (sheet) sheet.change({ conn: $('conn').value, sql: $('sql').value }) }
  else store('sql', $('sql').value)
}
/** 지금 접속의 DB 종류·버전 (버전은 테이블 목록을 받은 뒤 알 수 있음) */
const dia = () => { const p = prof(); const known = S.server && S.server.id === p?.id; return { d: (known ? S.server.dialect : p?.dialect) || 'mariadb', v: known ? S.server.version : '' } }
function toast(msg) { const t = el('div', 'toast', msg); document.body.appendChild(t); setTimeout(() => t.remove(), 1600) }
async function copy(text, what) { try { await navigator.clipboard.writeText(text); toast(what + ' 복사함') } catch { toast('복사하지 못함') } }

async function store(key, value) { try { await orca.storage.set(key, value) } catch { /* 저장 실패는 무시 */ } }
async function load(key, dflt) { try { const v = await orca.storage.get(key); return v ?? dflt } catch { return dflt } }

// ── 접속 ──
async function loadProfiles() {
  $('conn').disabled = true
  S.profiles = await req('db.profiles')
  const sel = $('conn'); sel.textContent = ''
  let group = ''
  let og = null
  for (const p of S.profiles) {
    if (p.project !== group) { og = el('optgroup'); og.label = p.project; sel.appendChild(og); group = p.project }
    const o = el('option', '', (p.kind === 'prod' ? '[운영] ' : '') + p.label + (p.dialect && p.dialect !== 'mariadb' ? ` [${Dl.NAMES[p.dialect]}]` : ''))
    o.value = p.id; og.appendChild(o)
  }
  const last = SHEET && sheet?.value.conn ? sheet.value.conn : await load('current', '')
  if (S.profiles.some((p) => p.id === last)) sel.value = last
  sel.disabled = false
  onConn()
}

function onConn() {
  const p = prof()
  const info = $('connInfo'); info.textContent = ''
  if (!p) return
  store('current', p.id)
  if (SHEET && sheet && sheet.value.conn !== p.id) saveSql()
  info.appendChild(el('span', 'badge ' + p.kind, p.kind === 'prod' ? '운영 · 조회만' : '개발 · 쓰기는 확인 후'))
  const badge = el('span', 'badge db', Dl.label(p.dialect || 'mariadb', '')); badge.id = 'dbBadge'; info.appendChild(badge)
  info.appendChild(el('span', 'addr', `${p.user}@${p.host}:${p.port}/${p.db}`))
  if (S.extApp && p.kind !== 'prod') { const b = el('button', 'sm ext', 'DBeaver'); b.title = '이 접속을 DBeaver 에서 열기 (임시 접속)'; b.onclick = openExternal; info.appendChild(b) }
  if (p.kind === 'prod') info.appendChild(el('div', 'prodline', `${p.why}. 조회(SELECT 등)만 실행됩니다.`))
  show('roBadge', p.kind === 'prod')
  S.server = null
  window.SqlComplete.setKeywords(Dl.keywords(p.dialect || 'mariadb'))
  window.SqlComplete.setDialect(p.dialect || 'mariadb')
  lint()
  const needPw = p.password === 'encrypted' || p.password === 'missing'
  show('pwBox', needPw)
  if (needPw) $('pwTitle').textContent = p.password === 'encrypted' ? '설정의 비밀번호가 암호화(ENC)되어 있어 직접 입력이 필요합니다' : '설정 파일에 비밀번호가 없습니다'
  S.result = null; S.pendingSql = ''; renderResult(); show('qErr', false); show('qNote', false); show('confirm', false); $('qStatus').textContent = ''
  loadTables()
  loadSchema()
  window.Mapper?.onConn(); window.Api?.onConn()
}

// 자동완성용 컬럼 목록(접속마다 한 번)
async function loadSchema(fresh) {
  const p = prof(); if (!p) return
  S.schema = null
  $('acStatus').textContent = '자동완성 준비 중…'
  const id = p.id
  const all = {}
  let page = 0
  for (let n = 0; n < 50 && page !== null; n++) {           // 여러 쪽으로 나눠 받음
    const r = await req('db.schema', { id, page, fresh: !!fresh }, 60000).catch(() => null)
    if (!r || !r.ok || prof()?.id !== id) return
    Object.assign(all, r.tables); page = r.next
    S.schema = all                                           // 받는 대로 바로 쓰게
  }
  if (prof()?.id === id) $('acStatus').textContent = `자동완성 준비됨 · 테이블 ${Object.keys(all).length}개 · ${hhmm()} 기준 · Ctrl+Space`
}

async function savePw() {
  const p = prof(); if (!p) return
  await req('db.setPassword', { id: p.id, password: $('pw').value })
  $('pw').value = ''
  await loadProfiles()
}

// ── 테이블 ──
const hhmm = () => new Date().toTimeString().slice(0, 8)
async function loadTables(keep) {
  const p = prof(); if (!p) return
  const was = keep ? S.picked : ''
  S.tables = []; S.picked = ''; renderTables(); show('detail', false); show('extBox', false)
  $('tablesMsg').textContent = '불러오는 중…'; $('refresh').disabled = true
  const id = p.id
  const r = await req('db.tables', { id }, 30000).catch((e) => ({ ok: false, error: String(e && e.message || e) }))
  if (prof()?.id !== id) return
  $('refresh').disabled = false
  if (!r.ok) {
    $('tablesMsg').textContent = `불러오지 못함 (${hhmm()}): ` + r.error
    if (S.extApp && p.kind !== 'prod') { $('extMsg').textContent = 'Orca 안에서 못 붙으면 DBeaver 에서 같은 접속으로 열 수 있습니다.'; show('extBox', true) }
    return
  }
  S.tables = r.tables; S.loadedAt = hhmm()
  if (r.server) { S.server = { id, ...r.server }; window.SqlComplete.setDialect(r.server.dialect); const b = $('dbBadge'); if (b) b.textContent = Dl.label(r.server.dialect, r.server.version); lint() }
  renderTables()
  if (was && S.tables.some((t) => t.name === was)) pick(was)
}

// 테이블·컬럼·자동완성 모두 DB 에서 다시 읽기
function refreshAll() { if (!prof()) return; loadTables(true); loadSchema(true) }

async function openExternal() {
  const p = prof(); if (!p) return
  const r = await req('db.external', { id: p.id }).catch((e) => ({ ok: false, error: String(e) }))
  if (!r.ok) { $('extMsg').textContent = r.error; show('extBox', true); return }
  toast(r.askPw ? 'DBeaver 를 엽니다 - 비밀번호는 DBeaver 에서 입력' : 'DBeaver 를 엽니다 (임시 접속, 저장 안 함)')
}

function renderTables() {
  const q = $('filter').value.trim().toLowerCase()
  const ul = $('tables'); ul.textContent = ''
  const shown = S.tables.filter((t) => !q || t.name.toLowerCase().includes(q) || t.comment.toLowerCase().includes(q))
  $('tablesMsg').textContent = S.tables.length ? `${shown.length} / ${S.tables.length}개 · ${S.loadedAt} 기준` : $('tablesMsg').textContent
  const frag = document.createDocumentFragment()
  for (const t of shown.slice(0, 800)) {
    const li = el('li'); li.tabIndex = 0
    if (t.name === S.picked) li.classList.add('on')
    li.title = t.comment ? `${t.name}\n${t.comment}` : t.name
    li.appendChild(el('span', 't', t.name))
    li.appendChild(el('span', 'v', (t.type === 'VIEW' ? '뷰 ' : '') + (t.rows === null ? '' : '~' + t.rows.toLocaleString())))
    if (q && !t.name.toLowerCase().includes(q) && t.comment) {   // 설명으로만 걸린 행: 걸린 부분 앞뒤를 보여 줌
      const i = t.comment.toLowerCase().indexOf(q)
      li.classList.add('two')
      li.appendChild(el('span', 'hit', (i > 20 ? '…' : '') + t.comment.slice(Math.max(0, i - 20), i + q.length + 20) + (i + q.length + 20 < t.comment.length ? '…' : '')))
    }
    li.onclick = () => pick(t.name)
    li.onkeydown = (e) => { if (e.key === 'Enter') pick(t.name) }
    frag.appendChild(li)
  }
  ul.appendChild(frag)
}

async function pick(name) {
  S.picked = name; renderTables()
  show('detail', true)
  $('dName').textContent = name
  const cm = $('dComment'); cm.textContent = S.tables.find((t) => t.name === name)?.comment || ''
  cm.classList.remove('open'); $('dMore').textContent = '더보기'
  requestAnimationFrame(() => show('dMore', cm.scrollHeight > cm.clientHeight + 2))
  show('dErr', false)
  const tbl = $('cols'); tbl.textContent = ''
  $('colsWrap').scrollTop = 0; $('colsWrap').scrollLeft = 0
  show('fkBox', false); show('dLoad', true)
  const r = await req('db.columns', { id: prof().id, table: name }).catch((e) => ({ ok: false, error: String(e) }))
  if (S.picked !== name) return
  show('dLoad', false)
  if (!r.ok) { $('dErrMsg').textContent = '컬럼을 불러오지 못함: ' + r.error; show('dErr', true); return }
  S.cols = r.columns.map((c) => c.name)
  const out = {}                                            // 컬럼 → 참조 대상
  for (const f of r.fks?.out || []) (out[f[1]] ??= []).push([f[2], f[3]])
  const hasFk = Object.keys(out).length > 0
  // 컬럼·타입·키·참조·설명. NULL 허용·기본값은 행에 마우스를 올리면 보임
  grid(tbl, ['컬럼', '타입', '키', ...(hasFk ? ['참조'] : []), '설명'],
    r.columns.map((c) => [c.name, c.type + (c.extra ? ' ' + c.extra : ''), [c.key, out[c.name] ? 'FK' : ''].filter(Boolean).join(' '),
      ...(hasFk ? [out[c.name] ? '→ ' + out[c.name].map((x) => x.join('.')).join(', ') : ''] : []), c.comment]), false)
  const rows = tbl.tBodies[0]?.rows || []
  r.columns.forEach((c, i) => {
    const tr = rows[i]; if (!tr) return
    tr.title = `${c.name}  ${c.type}\nNULL 허용: ${c.nullable ? '예' : '아니요'}${c.def === null ? '' : '\n기본값: ' + c.def}${c.comment ? '\n' + c.comment : ''}\n(두 번 누르면 이름을 SQL 칸에 넣어요)`
    const ref = hasFk && out[c.name]?.[0]?.[0]
    if (ref && S.tables.some((t) => t.name === ref)) {
      const td = tr.cells[3]; td.classList.add('link'); td.title = `${ref} 테이블 보기`
      td.onclick = (e) => { e.stopPropagation(); goTable(ref) }
    }
  })
  renderFk(name, r.fks)
}
function goTable(t) { $('filter').value = ''; pick(t); renderTables(); requestAnimationFrame(() => $('tables').querySelector('li.on')?.scrollIntoView({ block: 'nearest' })) }

// 외래키: 이 테이블이 가리키는 곳 / 이 테이블을 가리키는 곳. 누르면 그 테이블로 이동, ⧉ 는 JOIN 문을 SQL 칸에 넣기
function renderFk(name, fks) {
  const body = $('fkBody'); body.textContent = ''
  if (!fks) {
    if (prof()?.dialect === 'cubrid') { $('fkSum').textContent = '외래키: CUBRID 는 조회를 지원하지 않아요'; show('fkBox', true) } else show('fkBox', false)
    return
  }
  const group = (rows) => {                                 // 제약 이름별로 여러 컬럼 묶기
    const m = new Map()
    for (const f of rows) { const g = m.get(f[4]) || { t: f[0], rt: f[2], pairs: [] }; g.pairs.push([f[1], f[3]]); m.set(f[4], g) }
    return [...m.values()]
  }
  const outs = group(fks.out), ins = group(fks.in)
  const part = (label, items, other) => {
    body.appendChild(el('div', 'fkh', `${label} ${items.length}개`))
    if (!items.length) body.appendChild(el('div', 'muted', '없음'))
    for (const g of items) {
      const t = other(g)
      const row = el('div', 'fkrow')
      const chip = el('button', 'sm chip', `${t} (${g.pairs.map((p) => p[0] + '→' + p[1]).join(', ')})`)
      chip.title = S.tables.some((x) => x.name === t) ? `${t} 테이블 보기` : t
      chip.onclick = () => { if (S.tables.some((x) => x.name === t)) goTable(t) }
      const j = el('button', 'sm icon cp', '⧉'); j.title = 'JOIN 문을 SQL 칸에 넣기'; j.setAttribute('aria-label', `${t} JOIN 문 넣기`)
      j.onclick = () => addStatement(`SELECT *\nFROM ${g.t} a\nJOIN ${g.rt} b ON ${g.pairs.map((p) => `b.${p[1]} = a.${p[0]}`).join(' AND ')}`, false)
      row.appendChild(chip); row.appendChild(j)
      body.appendChild(row)
    }
  }
  part('가리키는 테이블', outs, (g) => g.rt)
  part('이 테이블을 가리키는 곳', ins, (g) => g.t)
  $('fkSum').textContent = `외래키 · 가리키는 테이블 ${outs.length}개 · 가리키는 곳 ${ins.length}개`
  $('fkBox').open = !!S.fkOpen
  show('fkBox', true)
}

function insertSql(text) {
  tab('query')
  const ta = $('sql'); ta.focus()
  const a = ta.selectionStart, b = ta.selectionEnd
  ta.setRangeText(text, a, b, 'end'); saveSql()
}
// 새 문장을 SQL 칸 맨 끝에 붙인다(앞 문장과 ; 와 빈 줄로 나눔). 써 둔 SQL 은 지우지 않는다. 붙인 문장에 커서를 둔다
function addStatement(text, andRun) {
  tab('query')
  const ta = $('sql')
  const body = text.trim().replace(/;\s*$/, '')
  let v = ta.value.replace(/\s+$/, '')
  if (v && !/;$/.test(v) && !/^\s*(--[^\n]*\s*)*$/.test(v)) v += ';'
  const start = v ? v.length + 2 : 0
  ta.value = (v ? v + '\n\n' : '') + body + ';\n'
  ta.focus(); ta.setSelectionRange(start, start + body.length); ta.scrollTop = ta.scrollHeight
  saveSql(); lint()
  if (andRun) run(false)
}
function mkSelect() {
  if (!S.picked) return
  const { d, v } = dia()
  addStatement(Dl.selectFirst(d, v, S.picked, S.cols, 100, true), false)
}

function peek() {
  if (!S.picked) return
  const { d, v } = dia()
  addStatement(Dl.selectFirst(d, v, S.picked, null, 100, false), true)
}

// ── 결과 표 ──
function grid(tbl, cols, rows, withRowNum) {
  tbl.textContent = ''
  const thead = el('thead'), tr = el('tr')
  if (withRowNum) tr.appendChild(el('th', '', '#'))
  cols.forEach((c, j) => {
    const th = el('th', withRowNum ? 'sortable' : '', c)
    if (withRowNum) {
      if (S.sort && S.sort.col === j) th.appendChild(el('span', 'arrow', S.sort.dir > 0 ? '▲' : '▼'))
      th.title = '눌러서 정렬'; th.onclick = () => sortBy(j)
    }
    tr.appendChild(th)
  })
  thead.appendChild(tr); tbl.appendChild(thead)
  const tb = el('tbody'), frag = document.createDocumentFragment()
  rows.forEach((row, i) => {
    const r = el('tr')
    if (withRowNum) r.appendChild(el('td', 'rn', String(i + 1)))
    row.forEach((v, j) => {
      const td = el('td', v === '∅' ? 'null' : /^-?\d+(\.\d+)?$/.test(v) ? 'num' : '', v === '∅' ? 'NULL' : v)
      td.title = v.length > 40 ? v.slice(0, 400) : ''
      td.onclick = () => cellView(td, cols[j], v)
      if (!withRowNum) td.ondblclick = () => insertSql(row[0])
      r.appendChild(td)
    })
    frag.appendChild(r)
  })
  tb.appendChild(frag); tbl.appendChild(tb)
}

function cellView(td, name, v) {
  document.querySelectorAll('td.sel').forEach((x) => x.classList.remove('sel'))
  td.classList.add('sel')
  if (td.closest('#cols')) return
  show('cell', true)
  $('cellName').textContent = name
  $('cellVal').textContent = v === '∅' ? 'NULL' : v
}

function renderResult() {
  const r = S.result
  show('cell', false)
  show('resBar', !!(r && !r.note && r.rows.length))
  if (!r || r.note) { $('result').textContent = ''; return }
  grid($('result'), r.columns.map((c, i) => c || `(${i + 1})`), viewRows(), true)
}
function viewRows() {
  const r = S.result; if (!r) return []
  const q = $('resFilter').value.trim().toLowerCase()
  let rows = q ? r.rows.filter((row) => row.some((v) => v.toLowerCase().includes(q))) : r.rows.slice()
  if (S.sort) {
    const { col, dir } = S.sort
    const num = rows.every((row) => row[col] === '∅' || /^-?\d+(\.\d+)?$/.test(row[col]))
    rows.sort((a, b) => {
      const x = a[col], y = b[col]
      if (x === '∅' || y === '∅') return x === y ? 0 : x === '∅' ? 1 : -1
      return (num ? Number(x) - Number(y) : x.localeCompare(y, 'ko')) * dir
    })
  }
  return rows
}
function sortBy(j) {
  S.sort = S.sort && S.sort.col === j ? (S.sort.dir > 0 ? { col: j, dir: -1 } : null) : { col: j, dir: 1 }
  renderResult()
}
function asTable(sep) {
  const r = S.result; if (!r) return ''
  const esc = sep === ',' ? (v) => (/[",\n\r]/.test(v) ? '"' + v.replace(/"/g, '""') + '"' : v) : (v) => v.replace(/[\t\n\r]/g, ' ')
  const lines = [r.columns.map(esc).join(sep), ...viewRows().map((row) => row.map((v) => esc(v === '∅' ? '' : v)).join(sep))]
  return lines.join(sep === ',' ? '\r\n' : '\n')
}
async function saveCsv() {
  const p = prof()
  const name = `${p ? p.db : 'result'}-${new Date().toISOString().slice(0, 16).replace(/[-:T]/g, '')}.csv`
  try {
    const res = await orca.files.saveAs({ suggestedName: name, mimeType: 'text/csv', data: '\ufeff' + asTable(',') })
    if (res.status === 'saved') toast('CSV 저장함')
  } catch (e) { toast('저장하지 못함: ' + String(e && e.message || e)) }
}

// ── SQL 실행 ──
async function run(confirmWrite) {
  const p = prof()
  let sql
  if (confirmWrite) sql = S.pendingSql
  else {
    const ta = $('sql')
    if (ta.selectionEnd > ta.selectionStart) {
      sql = ta.value.slice(ta.selectionStart, ta.selectionEnd).trim()
      const many = splitStatements(sql)
      if (many.length > 1) return runMany(many, sql)   // 드래그한 범위에 문장이 여럿이면 차례로
    } else {
      const st = window.SqlComplete.statementAt(ta.value, ta.selectionStart)
      sql = st.text
      if (sql && sql !== ta.value.trim()) { ta.setSelectionRange(st.start, st.end); setTimeout(() => ta.setSelectionRange(ta.selectionEnd, ta.selectionEnd), 600) }   // 어느 문장인지 잠깐 표시
    }
    sql = sql.replace(/;\s*$/, '')
  }
  if (!p || S.busy) return
  if (!sql) { toast('실행할 문장이 없어요. SQL 칸에 입력해 주세요'); $('sql').focus(); return }
  S.busy = true; $('run').disabled = true
  const t0 = Date.now()
  $('qStatus').textContent = '실행 중…'
  S.runT = setInterval(() => { $('qStatus').textContent = `실행 중… ${Math.round((Date.now() - t0) / 1000)}초` }, 1000)
  show('qErr', false); show('qNote', false); show('confirm', false)
  try {
    const r = await req('db.query', { id: p.id, sql, confirmWrite: !!confirmWrite }, 60000)
    if (r.ok) {
      S.result = r.result; S.sort = null; $('resFilter').value = ''
      if (r.result.note) { $('qNote').textContent = `${r.result.note} · ${r.result.ms}ms`; show('qNote', true) }
      $('qStatus').textContent = r.result.note ? '' : `${r.result.rows.length.toLocaleString()}행${r.result.sizeCut ? ' (결과가 커서 잘림 - LIMIT·컬럼을 줄여 보세요)' : r.result.truncated ? ' (1,000행에서 잘림)' : ''} · ${r.result.ms}ms`
      renderResult()
      remember(sql)
      if (confirmWrite && /^\s*(CREATE|ALTER|DROP|RENAME|TRUNCATE|COMMENT)\b/i.test(sql)) refreshAll()   // 구조가 바뀌면 목록·자동완성도 새로
    } else if (r.needConfirm) {
      S.pendingSql = sql; S.pendingMany = null
      $('cTitle').textContent = `개발 DB 에 ${r.verb} 을(를) 실행할까요?`
      $('cWhere').textContent = `${p.user}@${p.host}/${p.db} 에 바로 반영됩니다(트랜잭션 후 커밋).`
      show('confirm', true); $('qStatus').textContent = '확인 대기'
    } else {
      $('qErr').textContent = r.error; show('qErr', true); $('qStatus').textContent = ''
    }
  } catch (e) {
    $('qErr').textContent = String(e && e.message || e); show('qErr', true); $('qStatus').textContent = ''
  } finally { clearInterval(S.runT); S.busy = false; $('run').disabled = false }
}

// ── 여러 문장 실행: ⇧⌘Enter 로 범위(문장→단락→절→전체)를 넓혀 고르고 ⌘Enter, 또는 드래그 후 ⌘Enter ──
/** ; 로 문장을 나눈다. 문자열·주석 속 ; 는 무시, 주석뿐인 조각은 뺀다. 프로시저·BEGIN 블록이 있으면 나누지 않는다 */
function splitStatements(text) {
  if (/^\s*(BEGIN|DECLARE)\b|\bCREATE\s+(OR\s+REPLACE\s+)?(PROCEDURE|FUNCTION|TRIGGER|PACKAGE)\b/im.test(window.SqlComplete.blank(text))) return [text.trim()].filter(Boolean)
  const b = window.SqlComplete.blank(text), out = []
  let from = 0
  for (let i = 0; i <= b.length; i++) {
    if (i === b.length || b[i] === ';') {
      if (b.slice(from, i).trim()) out.push(text.slice(from, i).trim())
      from = i + 1
    }
  }
  return out
}
/** 커서가 있는 단락(빈 줄로 나뉜 덩어리) 범위 */
function paragraphAt(text, pos) {
  const gap = /\n[ \t]*\n/g
  let start = 0, end = text.length, m
  while ((m = gap.exec(text))) {
    if (m.index + m[0].length <= pos) start = m.index + m[0].length
    else if (text.slice(0, m.index).trim()) { end = m.index; break }   // 커서가 단락 사이 빈 줄이면 위 단락
    else start = m.index + m[0].length                                  // 맨 위 빈 줄이면 첫 단락
  }
  while (start < end && /\s/.test(text[start])) start++
  while (end > start && /\s/.test(text[end - 1])) end--
  return { start, end, text: text.slice(start, end) }
}
/** 절 제목 줄: -- [1] …, -- === …, -- # …, -- ■ …, -- 1. … */
const HEADING = /^[ \t]*--[ \t]*(\[[^\]\n]+\]|={3,}|#+|■|▶|\d+[.)][ \t])/
/** 커서가 있는 절(제목 줄부터 다음 제목 줄 앞까지). 제목 줄이 없으면 null */
function sectionAt(text, pos) {
  const heads = []; let at = 0
  for (const line of text.split('\n')) { if (HEADING.test(line)) heads.push(at); at += line.length + 1 }
  if (!heads.length) return null
  let start = 0, end = text.length
  for (const h of heads) { if (h <= pos) start = h; else { end = h; break } }
  while (start < end && /\s/.test(text[start])) start++
  while (end > start && /\s/.test(text[end - 1])) end--
  return { start, end }
}
function trimRange(v, r) { let { start, end } = r; while (start < end && /\s/.test(v[start])) start++; while (end > start && /\s/.test(v[end - 1])) end--; return { start, end } }
/** ⇧⌘Enter: 누를 때마다 문장 → 단락 → 절 → 전체로 범위를 넓혀 선택만 한다. 실행은 ⌘Enter(선택 범위를 차례로) */
function expandRange() {
  const ta = $('sql'), v = ta.value
  const x = S.expand
  const same = x && x.value === v && ta.selectionStart === x.ranges[x.i].start && ta.selectionEnd === x.ranges[x.i].end
  if (same) x.i = (x.i + 1) % x.ranges.length
  else {
    const pos = ta.selectionStart
    const para = paragraphAt(v, pos)
    const st = window.SqlComplete.statementAt(v, pos)
    let stmt = { start: Math.max(st.start, para.start), end: Math.min(st.end, para.end) }   // 문장은 단락 안으로 자른다
    stmt = trimRange(v, stmt)
    const whole = trimRange(v, { start: 0, end: v.length })
    const cand = [['문장', stmt], ['단락', para], ['절', sectionAt(v, pos)], ['전체', whole]]
    const ranges = []
    for (const [name, raw] of cand) {
      if (!raw) continue
      const last = ranges[ranges.length - 1]
      const r = last ? { start: Math.min(raw.start, last.start), end: Math.max(raw.end, last.end) } : raw   // 늘 바깥으로만 넓힌다
      if (r.end <= r.start || !splitStatements(v.slice(r.start, r.end)).length) continue
      if (last && last.start === r.start && last.end === r.end) { last.name += '·' + name; continue }
      ranges.push({ name, start: r.start, end: r.end })
    }
    if (!ranges.length) { toast('실행할 문장이 없음'); return }
    S.expand = { value: v, ranges, i: 0 }
  }
  const r = S.expand.ranges[S.expand.i]
  ta.focus(); ta.setSelectionRange(r.start, r.end)
  const n = splitStatements(v.slice(r.start, r.end)).length
  const next = S.expand.ranges.length > 1 ? ` · ⇧⌘Enter 다시 = ${S.expand.ranges[(S.expand.i + 1) % S.expand.ranges.length].name}` : ''
  $('qStatus').textContent = `범위: ${r.name} (${n}문장) - ⌘Enter 실행${next}`
}
/** 문장들을 위에서부터 차례로. 쓰기가 있으면 개발 DB 는 단락당 한 번 확인, 운영은 하나도 실행하지 않고 막는다. 오류가 나면 멈춘다 */
async function runMany(stmts, whole, confirmed) {
  const p = prof()
  if (!p || !stmts.length || S.busy) return
  show('qErr', false); show('qNote', false); show('confirm', false)
  if (!confirmed) {
    const writes = stmts.map((s) => Dl.verb(s, dia().d)).filter((v) => !v.read)
    if (writes.length) {
      const cnt = new Map(); for (const v of writes) cnt.set(v.verb, (cnt.get(v.verb) || 0) + 1)
      const kinds = [...cnt].map(([k, n]) => `${k} ${n}`).join(', ')
      if (p.kind === 'prod') { $('qErr').textContent = `운영 DB 에서는 조회만 할 수 있습니다. 이 범위에 쓰기 ${writes.length}건(${kinds})이 있어 하나도 실행하지 않았습니다.`; show('qErr', true); return }
      S.pendingMany = { stmts, whole }
      $('cTitle').textContent = `개발 DB 에 ${stmts.length}문장 중 쓰기 ${writes.length}건(${kinds}) 을 실행할까요?`
      $('cWhere').textContent = `${p.user}@${p.host}/${p.db} 에 위에서부터 차례로 바로 반영됩니다(문장마다 트랜잭션 후 커밋). 오류가 나면 거기서 멈춥니다.`
      show('confirm', true); $('qStatus').textContent = '확인 대기'
      return
    }
  }
  S.busy = true; $('run').disabled = true; $('runBlock').disabled = true
  const lines = []
  let lastRead = null, structural = false, failed = false
  try {
    for (let i = 0; i < stmts.length; i++) {
      const s = stmts[i].replace(/;\s*$/, '')
      const head = s.replace(/\s+/g, ' ').slice(0, 60)
      $('qStatus').textContent = `실행 중… ${i + 1}/${stmts.length}`
      let r
      try { r = await req('db.query', { id: p.id, sql: s, confirmWrite: !!confirmed }, 60000) } catch (e) { r = { ok: false, error: String(e && e.message || e) } }
      if (!r.ok) {
        lines.push(`${i + 1}. ✕ ${head}`)
        $('qErr').textContent = `${i + 1}번째 문장에서 멈춤 (뒤 ${stmts.length - i - 1}문장은 실행 안 함)\n${r.needConfirm ? '쓰기 확인이 필요합니다.' : r.error}`
        show('qErr', true); failed = true; break
      }
      const res = r.result
      if (res.note) lines.push(`${i + 1}. ${res.note} · ${res.ms}ms`)
      else { lines.push(`${i + 1}. ${res.rows.length.toLocaleString()}행${res.truncated ? '(잘림)' : ''} · ${res.ms}ms · ${head}`); lastRead = res }
      if (/^\s*(CREATE|ALTER|DROP|RENAME|TRUNCATE|COMMENT)\b/i.test(s)) structural = true
    }
  } finally { S.busy = false; $('run').disabled = false; $('runBlock').disabled = false }
  $('qNote').textContent = lines.join('\n'); $('qNote').style.whiteSpace = 'pre-wrap'; show('qNote', true)
  $('qStatus').textContent = `${failed ? '멈춤' : '완료'} · ${lines.length - (failed ? 1 : 0)}/${stmts.length}문장`
  S.result = lastRead; S.sort = null; $('resFilter').value = ''; renderResult()   // 마지막 SELECT 결과를 표로
  if (!failed) remember(whole.trim())
  if (structural) refreshAll()
}

let history = []
async function remember(sql) {
  history = [sql, ...history.filter((x) => x !== sql)].slice(0, 20)
  store('history', history); renderHist()
}
function renderHist() {
  const ul = $('hist'); ul.textContent = ''
  history.forEach((h) => { const li = el('li', '', h.replace(/\s+/g, ' ')); li.title = h; li.onclick = () => { addStatement(h, false) }; ul.appendChild(li) })
  show('histBox', history.length > 0)
}

// ── 탭 ──
function tab(name) {
  if (document.body.classList.contains('wide')) {   // 넓을 때: SQL 은 늘 오른쪽, 왼쪽은 테이블·매퍼·로그·API 중 하나
    if (name === 'query') name = S.left || 'tables'
    S.left = name
    show('tab-query', name !== 'api')   // API 는 오른쪽 칸에 응답을 보여 준다
  } else { show('tab-query', name === 'query'); if (!SHEET) store('tab', name) }
  S.cur = name
  document.body.className = document.body.className.replace(/\bt-\w+/g, '').trim() + ' t-' + name
  gridLayout()
  document.querySelectorAll('.tabs button').forEach((b) => b.classList.toggle('on', b.dataset.tab === name))
  show('tab-tables', name === 'tables'); show('tab-mapper', name === 'mapper'); show('tab-logs', name === 'logs'); show('tab-api', name === 'api')
  if (name === 'api') window.Api?.enter()
  if (name === 'mapper') window.Mapper?.enter()
  if (name === 'logs') window.Logs?.enter()
}

// ── 연결 ──
$('conn').onchange = onConn
$('reload').onclick = loadProfiles
$('refresh').onclick = refreshAll
$('newSheet').onclick = async () => {
  const r = await req('db.newSheet', { conn: $('conn').value }).catch((e) => ({ ok: false, error: String(e) }))
  if (!r.ok) toast(r.error || '새 창을 열지 못함'); else toast(`새 워크시트: ${r.name}`)
}
$('extOpen').onclick = openExternal
$('pwSave').onclick = savePw
$('pw').onkeydown = (e) => { if (e.key === 'Enter') savePw() }
$('filter').oninput = renderTables
$('peek').onclick = peek
$('dMore').onclick = () => { const on = $('dComment').classList.toggle('open'); $('dMore').textContent = on ? '접기' : '더보기' }
$('dRetry').onclick = () => { if (S.picked) pick(S.picked) }
$('fkBox').addEventListener('toggle', () => { S.fkOpen = $('fkBox').open })
$('run').onclick = () => run(false)
$('runBlock').onclick = expandRange
$('cYes').onclick = () => { const m = S.pendingMany; S.pendingMany = null; if (m) runMany(m.stmts, m.whole, true); else run(true) }
$('cNo').onclick = () => { S.pendingMany = null; show('confirm', false); $('qStatus').textContent = '취소함' }
$('sql').onkeydown = (e) => { if ((e.metaKey || e.ctrlKey) && e.key === 'Enter') { e.preventDefault(); if (e.shiftKey) expandRange(); else run(false) } }
let lintT = 0
$('sql').oninput = () => { saveSql(); clearTimeout(lintT); lintT = setTimeout(lint, 250) }
$('sql').addEventListener('click', () => { clearTimeout(lintT); lintT = setTimeout(lint, 150) })
/** 커서가 있는 문장을 이 DB·버전 문법으로 확인(경고만, 실행은 막지 않음) */
function lint() {
  const ta = $('sql'), box = $('lint')
  const st = window.SqlComplete.statementAt(ta.value, ta.selectionStart)
  const { d, v } = dia()
  const w = Dl.lint(st.text, d, v)
  box.textContent = ''
  show('lint', w.length > 0)
  if (!w.length) return
  box.appendChild(el('b', '', `${Dl.label(d, v)} 문법 확인`))
  const ul = el('ul'); for (const x of w) ul.appendChild(el('li', '', x.msg)); box.appendChild(ul)
}
// ── 설정 ──
async function openSettings(on) {
  show('settings', on)
  if (!on) return
  const s = await req('db.settings', {})
  $('setRoots').value = s.roots.join('\n'); $('setHosts').value = s.devHosts.join('\n'); $('setLogs').value = (s.logPaths || []).join('\n'); $('setMsg').textContent = ''
  $('setDefault').onclick = () => { $('setRoots').value = s.defaults.roots.join('\n'); $('setHosts').value = s.defaults.devHosts.join('\n'); $('setLogs').value = '' }
}
async function saveSettings() {
  const lines = (id) => $(id).value.split(/\r?\n/).map((x) => x.trim()).filter(Boolean)
  await req('db.settings', { set: { roots: lines('setRoots'), devHosts: lines('setHosts'), logPaths: lines('setLogs') } })
  $('setMsg').textContent = '저장함 · 접속 목록을 다시 읽었습니다'
  await loadProfiles(); onConn()
}
$('setBtn').onclick = () => openSettings($('settings').hidden)
$('setClose').onclick = () => openSettings(false)
$('setSave').onclick = saveSettings
$('cellCopy').onclick = () => copy($('cellVal').textContent, '값')
$('resFilter').oninput = renderResult
$('cpTsv').onclick = () => copy(asTable('\t'), `${viewRows().length}행`)
$('saveCsv').onclick = saveCsv
$('mkSelect').onclick = mkSelect
$('cpName').onclick = () => S.picked && copy(S.picked, '테이블 이름')
document.querySelectorAll('.tabs button').forEach((b) => { b.onclick = () => tab(b.dataset.tab) })
window.SqlComplete.attach($('sql'), () => S.schema)

// 넓은 화면(body.wide 와 같은 폭부터, body.grid4): 탭마다 칸을 자리 s1 | s2 | s3 위 / s4 아래 에 놓는다.
// 칸 제목을 끌어 다른 칸에 놓으면 둘이 자리를 바꾼다. 배치는 탭마다 따로 저장
const PANESETS = {
  tables: { list: 'tList', detail: 'paneDetail', sql: 'paneSql', result: 'paneRes' },
  mapper: { list: 'mbListPane', detail: 'mbPane', sql: 'paneSql', result: 'paneRes' },
  logs: { list: 'lgListPane', detail: 'lgPane', sql: 'paneSql', result: 'paneRes' },
  api: { list: 'apListPane', detail: 'apPane', result: 'apResPane' },
}
const SLOTS0 = { list: 's1', detail: 's2', sql: 's3', result: 's4' }
const SLOTS0_API = { list: 's1', detail: 's2', result: 's3' }
const SLOT = {}                                             // 탭 → { 칸: 자리 }
const GRID = () => document.body.classList.contains('grid4')
const curTab = () => S.cur || 'tables'
const defaults = (t) => (t === 'api' ? SLOTS0_API : SLOTS0)
const slotsOf = (t) => (SLOT[t] ||= { ...defaults(t) })
const slotEl = (slot) => { const t = curTab(), m = slotsOf(t); const k = Object.keys(m).find((x) => m[x] === slot); return k ? $(PANESETS[t][k]) : null }
function applySlots() {
  const t = curTab(); if (!PANESETS[t]) return
  for (const [k, slot] of Object.entries(slotsOf(t))) $(PANESETS[t][k]).style.setProperty('--slot', slot)
}
function setSlots(t, v) {
  const d = defaults(t), keys = Object.keys(d)
  const ok = v && typeof v === 'object' && keys.every((k) => typeof v[k] === 'string' && Object.values(d).includes(v[k])) && new Set(keys.map((k) => v[k])).size === keys.length
  SLOT[t] = ok ? Object.fromEntries(keys.map((k) => [k, v[k]])) : { ...d }
}
function gridLayout() {
  document.body.classList.toggle('grid4', document.body.classList.contains('wide'))   // 두 칸이 되는 폭(패널 900px·워크시트 760px)부터 칸 옮기기
  applySlots()
}
document.querySelectorAll('.ph').forEach((ph) => {
  const from = ph.dataset.pane
  ph.onpointerdown = (e) => {
    if (!GRID() || e.button !== 0) return
    const tabName = curTab(), set = PANESETS[tabName], slots = slotsOf(tabName)
    e.preventDefault(); ph.setPointerCapture(e.pointerId)
    const x0 = e.clientX, y0 = e.clientY
    let ghost = null, target = null
    const mark = (t) => {
      if (t === target) return
      document.querySelectorAll('.drop-target').forEach((x) => x.classList.remove('drop-target'))
      target = t
      if (t) $(set[t]).classList.add('drop-target')
    }
    ph.onpointermove = (m) => {
      if (!ghost) {
        if (Math.hypot(m.clientX - x0, m.clientY - y0) < 5) return
        ghost = el('div', 'ghost', ph.textContent); document.body.appendChild(ghost); document.body.classList.add('moving')
      }
      ghost.style.left = m.clientX + 12 + 'px'; ghost.style.top = m.clientY + 10 + 'px'
      const hit = document.elementFromPoint(m.clientX, m.clientY)?.closest('[data-pane-el]')
      const k = hit?.dataset.paneEl
      mark(k && k !== from && set[k] === hit.id ? k : null)
    }
    const end = () => {
      ph.onpointermove = ph.onpointerup = ph.onpointercancel = null
      ghost?.remove(); document.body.classList.remove('moving')
      const t = target; mark(null)
      if (!t) return
      ;[slots[from], slots[t]] = [slots[t], slots[from]]
      applySlots(); store('paneSlots:' + tabName, slots)
      toast(`${ph.textContent} ↔ ${$(set[t]).querySelector('.ph').textContent} 자리를 바꿨어요`)
    }
    ph.onpointerup = end
    ph.onpointercancel = () => { target = null; end() }
  }
  ph.ondblclick = () => { const t = curTab(); setSlots(t, null); applySlots(); store('paneSlots:' + t, slotsOf(t)); toast('처음 배치로 돌렸어요') }
})

// 가로 경계선: 각 탭 목록 높이, SQL 칸 높이(네 칸 배치에선 위 칸 높이 --r1). 값은 저장해 두고 다음에도 씀
const SPLIT = { list: { v: '--listH', el: () => $('tables'), box: 'tab-tables' }, mb: { v: '--mbH', el: () => $('mbList'), box: 'tab-mapper' }, lg: { v: '--lgH', el: () => $('lgList'), box: 'tab-logs' }, ap: { v: '--apH', el: () => $('apList'), box: 'tab-api' }, sql: { v: '--sqlH', el: () => $('sql') } }
const splitOf = (k) => (k === 'sql' && GRID() ? { v: '--r1', key: 'split:r1', el: () => slotEl('s3') } : { v: SPLIT[k].v, key: 'split:' + k, el: SPLIT[k].el, box: SPLIT[k].box })
document.querySelectorAll('.split').forEach((bar) => {
  const k = bar.dataset.split
  bar.onpointerdown = (e) => {
    e.preventDefault(); bar.setPointerCapture(e.pointerId); bar.classList.add('drag')
    const d = splitOf(k)
    const y0 = e.clientY, h0 = d.el().getBoundingClientRect().height
    const max = d.box ? $(d.box).getBoundingClientRect().bottom - d.el().getBoundingClientRect().top - 200 : window.innerHeight - 220
        bar.onpointermove = (m) => document.body.style.setProperty(d.v, Math.round(Math.max(80, Math.min(max, h0 + m.clientY - y0))) + 'px')
    bar.onpointerup = () => {
      bar.onpointermove = bar.onpointerup = null; bar.classList.remove('drag')
      store(d.key, Math.round(d.el().getBoundingClientRect().height))
    }
  }
  bar.ondblclick = () => { const d = splitOf(k); document.body.style.removeProperty(d.v); store(d.key, 0) }
})
// 세로 경계선: 네 칸 배치에선 s1 너비(--c1)·s2 너비(--c2), 그 밖엔 왼쪽 칸 너비(--leftW), API 탭 왼쪽(--apW)
const VSPLIT = {
  left: () => (GRID() ? { v: '--c2', el: () => slotEl('s2'), min: 200, limit: () => window.innerWidth - 20 - 18 - 300 - slotEl('s1').getBoundingClientRect().width }
    : { v: '--leftW', el: () => $('tab-' + (S.cur || 'tables')), min: 240, limit: () => window.innerWidth - 20 - 9 - 360 }),
  list: () => ({ v: '--c1', el: () => slotEl('s1'), min: 140, limit: () => window.innerWidth - 20 - 18 - 300 - slotEl('s2').getBoundingClientRect().width }),
  api: () => ({ v: '--apW', el: () => document.querySelector('#tab-api > .apLeft'), min: 240, limit: () => $('tab-api').getBoundingClientRect().width - 9 - 320 }),
}
document.querySelectorAll('.vsplit').forEach((bar) => {
  const k = bar.dataset.vsplit
  bar.onpointerdown = (e) => {
    e.preventDefault(); bar.setPointerCapture(e.pointerId); bar.classList.add('drag'); document.body.classList.add('dragging')
    const d = VSPLIT[k](), x0 = e.clientX, w0 = d.el().getBoundingClientRect().width, limit = d.limit()
    bar.onpointermove = (m) => document.body.style.setProperty(d.v, Math.round(Math.max(d.min, Math.min(limit, w0 + m.clientX - x0))) + 'px')
    bar.onpointerup = () => {
      bar.onpointermove = bar.onpointerup = null; bar.classList.remove('drag'); document.body.classList.remove('dragging')
      store('vsplit:' + d.v, Math.round(d.el().getBoundingClientRect().width))
    }
  }
  bar.ondblclick = () => { const d = VSPLIT[k](); document.body.style.removeProperty(d.v); store('vsplit:' + d.v, 0) }
})

;(async () => {
  if (SHEET) {
    sheet = await orca.document.session({ decode: decodeSheet, encode: encodeSheet, merge: (base, outside, mine) => ({ conn: mine.conn, sql: mine.sql === base.sql ? outside.sql : mine.sql }) })
    $('sql').value = sheet.value.sql; $('sql').readOnly = sheet.readOnly
    sheet.onReplace((v) => { $('sql').value = v.sql })
  } else $('sql').value = await load('sql', 'SELECT 1')
  for (const k of Object.keys(SPLIT)) { const px = await load('split:' + k, 0); if (px) document.body.style.setProperty(SPLIT[k].v, px + 'px') }
  { const px = await load('split:r1', 0); if (px) document.body.style.setProperty('--r1', px + 'px') }
  for (const v of ['--leftW', '--c1', '--c2', '--apW']) { const px = await load('vsplit:' + v, 0); if (px) document.body.style.setProperty(v, px + 'px') }
  for (const t of Object.keys(PANESETS)) setSlots(t, await load('paneSlots:' + t, t === 'tables' ? await load('paneSlots', null) : null))
  history = await load('history', []); renderHist()
  layout(); window.addEventListener('resize', () => { clearTimeout(S.lyT); S.lyT = setTimeout(layout, 120) })
  tab(SHEET ? 'query' : await load('tab', 'tables'))
  S.extApp = (await req('db.external', { id: '', check: true }).catch(() => null))?.app || null
  loadProfiles().catch((e) => { $('tablesMsg').textContent = '접속 목록을 읽지 못함: ' + String(e && e.message || e) })
})()
