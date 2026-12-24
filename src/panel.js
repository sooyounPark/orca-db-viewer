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
  info.appendChild(el('span', 'badge ' + p.kind, p.kind === 'prod' ? '운영 · 쓰기는 이름 확인 후' : '개발 · 쓰기는 확인 후'))
  const badge = el('span', 'badge db', Dl.label(p.dialect || 'mariadb', '')); badge.id = 'dbBadge'; info.appendChild(badge)
  info.appendChild(el('span', 'addr', `${p.user}@${p.host}:${p.port}/${p.db}`))
  if (S.extApp && p.kind !== 'prod') { const b = el('button', 'sm ext', 'DBeaver'); b.title = '이 접속을 DBeaver 에서 열기 (임시 접속)'; b.onclick = openExternal; info.appendChild(b) }
  if (p.kind === 'prod') info.appendChild(el('div', 'prodline', `${p.why}. 쓰기(INSERT·UPDATE·DDL 등)는 DB 이름(${p.db})을 직접 입력해 확인해야 실행됩니다.`))
  show('roBadge', p.kind === 'prod')
  S.server = null
  window.SqlComplete.setKeywords(Dl.keywords(p.dialect || 'mariadb'))
  window.SqlComplete.setDialect(p.dialect || 'mariadb')
  lint()
  const needPw = p.password === 'encrypted' || p.password === 'missing'
  show('pwBox', needPw)
  if (needPw) $('pwTitle').textContent = p.password === 'encrypted' ? '설정의 비밀번호가 암호화(ENC)되어 있어 직접 입력이 필요합니다' : '설정 파일에 비밀번호가 없습니다'
  S.result = null; S.pendingSql = ''; renderResult(); show('qErr', false); show('qNote', false); show('confirm', false); show('cAckRow', false); $('qStatus').textContent = ''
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
    const r = await req('db.query', { id: p.id, sql, confirmWrite: !!confirmWrite, ...(confirmWrite && S.prodAck ? { prodAck: S.prodAck } : {}) }, 60000)
    if (r.ok) {
      S.result = r.result; S.sort = null; $('resFilter').value = ''
      if (r.result.note) { $('qNote').textContent = `${r.result.note} · ${r.result.ms}ms`; show('qNote', true) }
      $('qStatus').textContent = r.result.note ? '' : `${r.result.rows.length.toLocaleString()}행${r.result.sizeCut ? ' (결과가 커서 잘림 - LIMIT·컬럼을 줄여 보세요)' : r.result.truncated ? ' (1,000행에서 잘림)' : ''} · ${r.result.ms}ms`
      renderResult()
      remember(sql)
      if (confirmWrite && /^\s*(CREATE|ALTER|DROP|RENAME|TRUNCATE|COMMENT)\b/i.test(sql)) refreshAll()   // 구조가 바뀌면 목록·자동완성도 새로
    } else if (r.needConfirm) {
      S.pendingSql = sql; S.pendingMany = null
      askWrite(p, `${r.verb} 을(를) 실행할까요?`, `${p.user}@${p.host}/${p.db} 에 바로 반영됩니다(트랜잭션 후 커밋).`)
    } else {
      $('qErr').textContent = r.error; show('qErr', true); $('qStatus').textContent = ''
    }
  } catch (e) {
    $('qErr').textContent = String(e && e.message || e); show('qErr', true); $('qStatus').textContent = ''
  } finally { clearInterval(S.runT); S.busy = false; $('run').disabled = false; S.prodAck = '' }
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
/** 쓰기 확인창. 운영은 실행자가 DB 이름을 직접 입력해야 [실행] 이 통과한다(워커도 같은 값을 다시 검사) */
function askWrite(p, what, where) {
  const prod = p.kind === 'prod'
  S.prodAck = ''
  $('cTitle').textContent = (prod ? '⚠ 운영 DB 에 ' : '개발 DB 에 ') + what
  $('cWhere').textContent = where + (prod ? `\n운영입니다. 실행하려면 아래 칸에 DB 이름 「${p.db}」 를 그대로 입력하세요.` : '')
  $('cWhere').style.whiteSpace = 'pre-wrap'
  $('cAck').value = ''; $('cAck').placeholder = prod ? p.db : ''
  show('cAckRow', prod)
  show('confirm', true); $('qStatus').textContent = '확인 대기'
  if (prod) setTimeout(() => $('cAck').focus(), 0)
}
/** 문장들을 위에서부터 차례로. 쓰기가 있으면 단락당 한 번 확인(운영은 DB 이름 입력까지). 오류가 나면 멈춘다 */
async function runMany(stmts, whole, confirmed) {
  const p = prof()
  if (!p || !stmts.length || S.busy) return
  show('qErr', false); show('qNote', false); show('confirm', false)
  if (!confirmed) {
    const writes = stmts.map((s) => Dl.verb(s, dia().d)).filter((v) => !v.read)
    if (writes.length) {
      const cnt = new Map(); for (const v of writes) cnt.set(v.verb, (cnt.get(v.verb) || 0) + 1)
      const kinds = [...cnt].map(([k, n]) => `${k} ${n}`).join(', ')
      S.pendingMany = { stmts, whole }
      askWrite(p, `${stmts.length}문장 중 쓰기 ${writes.length}건(${kinds}) 을 실행할까요?`, `${p.user}@${p.host}/${p.db} 에 위에서부터 차례로 바로 반영됩니다(문장마다 트랜잭션 후 커밋). 오류가 나면 거기서 멈춥니다.`)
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
      try { r = await req('db.query', { id: p.id, sql: s, confirmWrite: !!confirmed, ...(confirmed && S.prodAck ? { prodAck: S.prodAck } : {}) }, 60000) } catch (e) { r = { ok: false, error: String(e && e.message || e) } }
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
  } finally { S.busy = false; $('run').disabled = false; $('runBlock').disabled = false; S.prodAck = '' }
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
$('cYes').onclick = () => {
  const p = prof()
  if (p && p.kind === 'prod') {
    const v = $('cAck').value.trim()
    if (v !== p.db) { $('qStatus').textContent = `DB 이름이 맞지 않아요 (${p.db})`; $('cAck').focus(); return }
    S.prodAck = v
  }
  const m = S.pendingMany; S.pendingMany = null; show('cAckRow', false); if (m) runMany(m.stmts, m.whole, true); else run(true)
}
$('cAck').onkeydown = (e) => { if (e.key === 'Enter') { e.preventDefault(); $('cYes').click() } else if (e.key === 'Escape') $('cNo').click() }
$('cNo').onclick = () => { S.pendingMany = null; S.prodAck = ''; show('confirm', false); show('cAckRow', false); $('qStatus').textContent = '취소함' }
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

// 넓은 화면(body.wide 와 같은 폭부터, body.grid4): 탭마다 칸을 나눔 트리로 배치한다 (IDE 도킹처럼).
// 칸 제목을 끌어 다른 칸의 위·아래·왼쪽·오른쪽 가장자리에 놓으면 그 칸을 그 방향으로 나눠 들어가고, 가운데에 놓으면 자리를 바꾼다.
// 칸 사이 경계선은 모두 끌어서 크기를 바꾼다. 배치는 탭마다 따로 저장(dock:<탭>)
const PANESETS = {
  tables: { list: 'tList', detail: 'paneDetail', sql: 'paneSql', result: 'paneRes' },
  mapper: { list: 'mbListPane', detail: 'mbPane', sql: 'paneSql', result: 'paneRes' },
  logs: { list: 'lgListPane', detail: 'lgPane', sql: 'paneSql', result: 'paneRes' },
  api: { list: 'apListPane', detail: 'apPane', result: 'apResPane' },
}
// 나눔 트리: 칸 = 'list' 같은 문자열, 나눔 = { d: 'row'(가로로 나란히) | 'col'(위아래), c: [자식...], s: [비율...] }
const DOCK0 = () => ({ d: 'row', c: ['list', 'detail', { d: 'col', c: ['sql', 'result'], s: [0.35, 0.65] }], s: [0.24, 0.34, 0.42] })
const DOCK0_API = () => ({ d: 'row', c: ['list', 'detail', 'result'], s: [0.26, 0.34, 0.4] })
const GAP = 9, MINW = 140, MINH = 70
const DOCK = {}                                             // 탭 → 트리
const GRID = () => document.body.classList.contains('grid4')
const curTab = () => S.cur || 'tables'
const dockDefault = (t) => (t === 'api' ? DOCK0_API() : DOCK0())
const dockOf = (t) => (DOCK[t] ||= dockDefault(t))
const leaves = (n) => (typeof n === 'string' ? [n] : n.c.flatMap(leaves))
/** 저장된 트리가 이 탭의 칸을 정확히 한 번씩 담은 올바른 모양인지 보고, 비율은 합이 1이 되게 고친다 */
function dockValid(t, v) {
  const keys = Object.keys(PANESETS[t])
  const ok = (n, depth) => {
    if (typeof n === 'string') return keys.includes(n)
    return n && typeof n === 'object' && depth < 8 && (n.d === 'row' || n.d === 'col') && Array.isArray(n.c) && n.c.length >= 2 &&
      Array.isArray(n.s) && n.s.length === n.c.length && n.s.every((x) => typeof x === 'number' && x > 0 && isFinite(x)) && n.c.every((c) => ok(c, depth + 1))
  }
  if (!ok(v, 0)) return null
  const l = leaves(v)
  if (l.length !== keys.length || new Set(l).size !== keys.length) return null
  const norm = (n) => { if (typeof n === 'string') return n; const sum = n.s.reduce((a, b) => a + b, 0); return { d: n.d, c: n.c.map(norm), s: n.s.map((x) => x / sum) } }
  return norm(v)
}
/** 예전 저장값(paneSlots: 칸 → s1..s4)을 트리로 옮긴다 */
function fromSlots(t, slots) {
  if (!slots || typeof slots !== 'object') return null
  const bySlot = Object.fromEntries(Object.entries(slots).map(([k, s]) => [s, k]))
  const tree = t === 'api' ? DOCK0_API() : DOCK0()
  const map = t === 'api' ? { list: 's1', detail: 's2', result: 's3' } : { list: 's1', detail: 's2', sql: 's3', result: 's4' }
  const sub = (n) => (typeof n === 'string' ? bySlot[map[n]] : { ...n, c: n.c.map(sub) })
  return dockValid(t, sub(tree))
}
/** 트리에서 칸 하나를 뺀다. 자식이 하나만 남은 나눔은 풀고, 같은 방향 나눔은 합친다 */
function dockRemove(n, key) {
  if (typeof n === 'string') return n === key ? null : n
  const c = [], s = []
  n.c.forEach((x, i) => { const y = dockRemove(x, key); if (y) { c.push(y); s.push(n.s[i]) } })
  if (c.length === 1) return c[0]
  const sum = s.reduce((a, b) => a + b, 0)
  return flatten({ d: n.d, c, s: s.map((x) => x / sum) })
}
function flatten(n) {
  if (typeof n === 'string') return n
  const c = [], s = []
  n.c.forEach((x, i) => {
    const y = flatten(x)
    if (typeof y !== 'string' && y.d === n.d) y.c.forEach((z, j) => { c.push(z); s.push(n.s[i] * y.s[j]) })
    else { c.push(y); s.push(n.s[i]) }
  })
  return { d: n.d, c, s }
}
/** target 칸의 side 쪽에 key 칸을 넣는다 (side: left·right·top·bottom) */
function dockInsert(n, target, key, side) {
  const d = side === 'left' || side === 'right' ? 'row' : 'col', before = side === 'left' || side === 'top'
  if (n === target) return { d, c: before ? [key, target] : [target, key], s: [0.5, 0.5] }
  if (typeof n === 'string') return n
  const i = n.c.indexOf(target)
  if (i >= 0 && n.d === d) {                                  // 같은 방향 나눔이면 그 줄에 끼워 넣고 target 몫을 반으로
    const c = n.c.slice(), s = n.s.slice(), half = s[i] / 2
    s.splice(i, 1, half, half); c.splice(before ? i : i + 1, 0, key)
    return { d: n.d, c, s }
  }
  return { d: n.d, c: n.c.map((x) => dockInsert(x, target, key, side)), s: n.s.slice() }
}
const dockSwap = (n, a, b) => (typeof n === 'string' ? (n === a ? b : n === b ? a : n) : { ...n, c: n.c.map((x) => dockSwap(x, a, b)) })
/** 바깥 가장자리(창 전체 왼쪽·오른쪽·위·아래)에 놓기: 전체를 그 방향으로 나눈다 */
function dockOuter(tree, key, side) {
  const d = side === 'left' || side === 'right' ? 'row' : 'col', before = side === 'left' || side === 'top'
  const share = d === 'row' ? 0.3 : 0.35
  return flatten({ d, c: before ? [key, tree] : [tree, key], s: before ? [share, 1 - share] : [1 - share, share] })
}

// 그리기: 트리를 #dock 영역 안의 사각형으로 풀어 각 칸에 left/top/width/height 를 주고, 나눔마다 경계선을 만든다
let DIV = []                                                // 이번에 그린 경계선 [{ el, node, i, d }]
function layoutRects(n, r, out, divs) {
  if (typeof n === 'string') { out[n] = r; return }
  const horiz = n.d === 'row', total = (horiz ? r.w : r.h) - GAP * (n.c.length - 1)
  let pos = horiz ? r.x : r.y
  n.c.forEach((c, i) => {
    const size = i === n.c.length - 1 ? (horiz ? r.x + r.w : r.y + r.h) - pos : Math.round(total * n.s[i])
    const cr = horiz ? { x: pos, y: r.y, w: size, h: r.h } : { x: r.x, y: pos, w: r.w, h: size }
    layoutRects(c, cr, out, divs)
    pos += size
    if (i < n.c.length - 1) { divs.push({ node: n, i, d: n.d, r: horiz ? { x: pos, y: r.y, w: GAP, h: r.h } : { x: r.x, y: pos, w: r.w, h: GAP } }); pos += GAP }
  })
}
function applyDock() {
  const dock = $('dock'), t = curTab(), set = PANESETS[t]
  document.querySelectorAll('[data-pane-el]').forEach((p) => { p.style.left = p.style.top = p.style.width = p.style.height = '' })
  dock.querySelectorAll('.dsplit').forEach((x) => x.remove()); DIV = []        // 놓을 곳 미리 보기(.dropHint)는 남긴다
  if (!GRID() || !set) return
  const br = document.body.getBoundingClientRect(), dr = dock.getBoundingClientRect()
  const ox = dr.left - br.left, oy = dr.top - br.top
  const rects = {}, divs = []
  layoutRects(dockOf(t), { x: 0, y: 0, w: dr.width, h: dr.height }, rects, divs)
  for (const [k, r] of Object.entries(rects)) {
    const p = $(set[k]); if (!p) continue
    Object.assign(p.style, { left: ox + r.x + 'px', top: oy + r.y + 'px', width: Math.max(0, r.w) + 'px', height: Math.max(0, r.h) + 'px' })
  }
  for (const dv of divs) {
    const e = el('div', 'dsplit ' + (dv.d === 'row' ? 'v' : 'h'))
    e.title = '끌어서 크기 조절 · 두 번 눌러 반반'
    Object.assign(e.style, { left: dv.r.x + 'px', top: dv.r.y + 'px', width: dv.r.w + 'px', height: dv.r.h + 'px' })
    e.onpointerdown = (ev) => dividerDrag(ev, e, dv)
    e.ondblclick = () => { const n = dv.node, sum = n.s[dv.i] + n.s[dv.i + 1]; n.s[dv.i] = n.s[dv.i + 1] = sum / 2; applyDock(); saveDock(curTab()) }
    dock.appendChild(e); DIV.push({ el: e, ...dv })
  }
}
const saveDock = (t) => store('dock:' + t, dockOf(t))
/** 이 칸(또는 나눔)이 그 방향으로 최소한 필요한 크기 */
function minSize(n, d) {
  const m = d === 'row' ? MINW : MINH
  if (typeof n === 'string') return m
  const parts = n.c.map((c) => minSize(c, d))
  return n.d === d ? parts.reduce((a, b) => a + b, 0) + GAP * (n.c.length - 1) : Math.max(...parts)
}
function dividerDrag(e, bar, dv) {
  if (e.button !== 0) return
  const n = dv.node, i = dv.i, horiz = dv.d === 'row', t = curTab()
  const p0 = horiz ? e.clientX : e.clientY
  // 이 나눔 전체 길이(경계선 제외)를 다시 재서 비율 ↔ 픽셀 변환
  const dr = $('dock').getBoundingClientRect()
  const rects = {}, divs = []; layoutRects(dockOf(t), { x: 0, y: 0, w: dr.width, h: dr.height }, rects, divs)
  const mine = divs.filter((x) => x.node === n)
  const span = mine.length ? (() => { const first = n.c[0], r0 = boxOf(first, rects), rl = boxOf(n.c[n.c.length - 1], rects); return horiz ? rl.x + rl.w - r0.x : rl.y + rl.h - r0.y })() : 0
  const total = span - GAP * (n.c.length - 1)
  if (total <= 0) return
  const s0 = n.s[i], s1 = n.s[i + 1], pair = s0 + s1
  // 최소 크기 범위. 두 칸 최소 합이 남은 길이보다 크면(좁은 창) 지금 값보다 나빠지는 쪽으로만 막는다 - 비율이 0 이하가 되지 않게
  const lo = Math.min(minSize(n.c[i], dv.d) / total, s0), hi = Math.max(pair - minSize(n.c[i + 1], dv.d) / total, s0)
  bar.classList.add('drag'); document.body.classList.add(horiz ? 'dragging' : 'dragging-h')
  let moved = false
  dragFrom(e, bar, (m) => {
    const delta = ((horiz ? m.clientX : m.clientY) - p0) / total
    if (!moved && Math.abs(delta * total) < 2) return
    moved = true
    const na = Math.max(lo, Math.min(hi, s0 + delta))
    n.s[i] = na; n.s[i + 1] = pair - na
    applyDock(); DIV.find((x) => x.node === n && x.i === i)?.el.classList.add('drag')
  }, () => {
    document.body.classList.remove('dragging', 'dragging-h'); bar.classList.remove('drag')
    if (moved) { applyDock(); saveDock(t) }         // 누르기만 했으면 다시 그리지 않는다(경계선 요소가 그대로여야 두 번 누르기가 됨)
  })
}
/** 칸 또는 나눔이 차지하는 사각형 */
function boxOf(n, rects) {
  if (typeof n === 'string') return rects[n]
  const rs = leaves(n).map((k) => rects[k])
  const x = Math.min(...rs.map((r) => r.x)), y = Math.min(...rs.map((r) => r.y))
  return { x, y, w: Math.max(...rs.map((r) => r.x + r.w)) - x, h: Math.max(...rs.map((r) => r.y + r.h)) - y }
}
function gridLayout() {
  document.body.classList.toggle('grid4', document.body.classList.contains('wide'))   // 두 칸이 되는 폭(패널 900px·워크시트 760px)부터 도킹 배치
  applyDock()
}
if (window.ResizeObserver) new ResizeObserver(() => { if (GRID()) applyDock() }).observe($('dock'))

// 칸 제목 끌기: 놓을 곳 미리 보기(파란 사각형)를 보여 주고, 놓으면 나누기·자리 바꾸기
const SIDE_TXT = { left: '왼쪽', right: '오른쪽', top: '위', bottom: '아래' }
function dropAt(x, y, from) {
  const t = curTab(), set = PANESETS[t], dr = $('dock').getBoundingClientRect()
  if (x < dr.left || x > dr.right || y < dr.top || y > dr.bottom) return null
  const EDGE = 14                                            // 창 전체 가장자리 띠
  const outer = x - dr.left < EDGE ? 'left' : dr.right - x < EDGE ? 'right' : y - dr.top < EDGE ? 'top' : dr.bottom - y < EDGE ? 'bottom' : null
  if (outer) {
    const r = { x: 0, y: 0, w: dr.width, h: dr.height }, k = outer
    const box = k === 'left' ? { ...r, w: r.w * 0.3 } : k === 'right' ? { ...r, x: r.w * 0.7, w: r.w * 0.3 } : k === 'top' ? { ...r, h: r.h * 0.35 } : { ...r, y: r.h * 0.65, h: r.h * 0.35 }
    return { kind: 'outer', side: k, box, label: `전체 ${SIDE_TXT[k]}에 넣기` }
  }
  const hit = document.elementFromPoint(x, y)?.closest('[data-pane-el]')
  const k = hit?.dataset.paneEl
  if (!k || set[k] !== hit.id) return null
  const pr = hit.getBoundingClientRect()
  const r = { x: pr.left - dr.left, y: pr.top - dr.top, w: pr.width, h: pr.height }
  const nx = (x - pr.left) / pr.width, ny = (y - pr.top) / pr.height
  if (k === from) return { kind: 'none' }
  if (nx > 0.3 && nx < 0.7 && ny > 0.3 && ny < 0.7) return { kind: 'swap', target: k, box: r, label: '자리 바꾸기' }
  const side = [['left', nx], ['right', 1 - nx], ['top', ny], ['bottom', 1 - ny]].sort((a, b) => a[1] - b[1])[0][0]
  const box = side === 'left' ? { ...r, w: r.w / 2 } : side === 'right' ? { ...r, x: r.x + r.w / 2, w: r.w / 2 } : side === 'top' ? { ...r, h: r.h / 2 } : { ...r, y: r.y + r.h / 2, h: r.h / 2 }
  return { kind: 'split', target: k, side, box, label: `${hit.querySelector('.ph').textContent} ${SIDE_TXT[side]}에 나눠 넣기` }
}
document.querySelectorAll('.ph').forEach((ph) => {
  const from = ph.dataset.pane
  ph.onpointerdown = (e) => {
    if (!GRID() || e.button !== 0) return
    const t = curTab()
    const x0 = e.clientX, y0 = e.clientY
    let ghost = null, hint = null, drop = null
    dragFrom(e, ph, (m) => {
      if (!ghost) {
        if (Math.hypot(m.clientX - x0, m.clientY - y0) < 5) return
        ghost = el('div', 'ghost', ph.textContent); document.body.appendChild(ghost); document.body.classList.add('moving')
        hint = el('div', 'dropHint'); $('dock').appendChild(hint)
      }
      ghost.style.left = m.clientX + 12 + 'px'; ghost.style.top = m.clientY + 10 + 'px'
      drop = dropAt(m.clientX, m.clientY, from)
      if (drop && drop.box) {
        Object.assign(hint.style, { display: 'flex', left: drop.box.x + 'px', top: drop.box.y + 'px', width: drop.box.w + 'px', height: drop.box.h + 'px' })
        hint.textContent = drop.label; hint.className = 'dropHint ' + drop.kind
        ghost.textContent = ph.textContent + ' → ' + drop.label
      } else { hint.style.display = 'none'; ghost.textContent = ph.textContent }
    }, (m) => {
      const ok = m.type !== 'cancel'                  // 놓기 신호를 놓쳐 버튼이 떼어진 움직임으로 끝나도 놓기로 본다
      ghost?.remove(); hint?.remove(); document.body.classList.remove('moving')
      if (!ghost || !ok || !drop || !drop.kind || drop.kind === 'none') return
      const before = dockOf(t)
      let next
      if (drop.kind === 'swap') next = dockSwap(before, from, drop.target)
      else {
        const rest = dockRemove(before, from)
        next = drop.kind === 'outer' ? dockOuter(rest, from, drop.side) : flatten(dockInsert(rest, drop.target, from, drop.side))
      }
      const v = dockValid(t, next); if (!v) return
      DOCK[t] = v; applyDock(); saveDock(t)
      toast(drop.kind === 'swap' ? `${ph.textContent} ↔ ${$(PANESETS[t][drop.target]).querySelector('.ph').textContent} 자리를 바꿨어요` : `${ph.textContent}: ${drop.label}`)
    })
  }
  ph.ondblclick = () => { const t = curTab(); DOCK[t] = dockDefault(t); applyDock(); saveDock(t); toast('처음 배치로 돌렸어요') }
})

// 끌기 도우미: 손잡이 요소가 아니라 창 전체에서 움직임·놓기를 듣는다(Orca 패널에서 놓기 신호를 놓치는 일 대비).
// 버튼이 이미 떼어진 움직임, 포인터 취소, 창 포커스 잃음도 끝으로 본다
function dragFrom(e, el, onMove, onEnd) {
  e.preventDefault()
  try { el.setPointerCapture(e.pointerId) } catch { /* 없어도 창에서 듣는다 */ }
  let done = false
  const move = (m) => { if (m.pointerId !== undefined && m.pointerId !== e.pointerId) return; if (m.buttons === 0) return end(m); onMove(m) }
  const end = (m) => {
    if (done) return; done = true
    window.removeEventListener('pointermove', move, true); window.removeEventListener('pointerup', end, true)
    window.removeEventListener('pointercancel', cancel, true); window.removeEventListener('blur', cancel)
    try { el.releasePointerCapture(e.pointerId) } catch { }
    onEnd(m, m && m.type === 'pointerup')
  }
  const cancel = (m) => end({ type: 'cancel', clientX: m?.clientX, clientY: m?.clientY })
  window.addEventListener('pointermove', move, true); window.addEventListener('pointerup', end, true)
  window.addEventListener('pointercancel', cancel, true); window.addEventListener('blur', cancel)
}

// 가로 경계선(좁은 화면): 각 탭 목록 높이, SQL 칸 높이. 값은 저장해 두고 다음에도 씀
const SPLIT = { list: { v: '--listH', el: () => $('tables'), box: 'tab-tables' }, mb: { v: '--mbH', el: () => $('mbList'), box: 'tab-mapper' }, lg: { v: '--lgH', el: () => $('lgList'), box: 'tab-logs' }, ap: { v: '--apH', el: () => $('apList'), box: 'tab-api' }, sql: { v: '--sqlH', el: () => $('sql') } }
const splitOf = (k) => ({ v: SPLIT[k].v, key: 'split:' + k, el: SPLIT[k].el, box: SPLIT[k].box })
document.querySelectorAll('.split').forEach((bar) => {
  const k = bar.dataset.split
  bar.onpointerdown = (e) => {
    if (e.button !== 0) return
    bar.classList.add('drag')
    const d = splitOf(k)
    const y0 = e.clientY, h0 = d.el().getBoundingClientRect().height
    const max = d.box ? $(d.box).getBoundingClientRect().bottom - d.el().getBoundingClientRect().top - 200 : window.innerHeight - 220
    dragFrom(e, bar, (m) => document.body.style.setProperty(d.v, Math.round(Math.max(80, Math.min(max, h0 + m.clientY - y0))) + 'px'), () => {
      bar.classList.remove('drag')
      store(d.key, Math.round(d.el().getBoundingClientRect().height))
    })
  }
  bar.ondblclick = () => { const d = splitOf(k); document.body.style.removeProperty(d.v); store(d.key, 0) }
})
// 세로 경계선(도킹 배치가 아닐 때): API 탭 왼쪽(--apW)
const VSPLIT = {
  api: () => ({ v: '--apW', el: () => document.querySelector('#tab-api > .apLeft'), min: 240, limit: () => $('tab-api').getBoundingClientRect().width - 9 - 320 }),
}
document.querySelectorAll('.vsplit').forEach((bar) => {
  const k = bar.dataset.vsplit
  bar.onpointerdown = (e) => {
    if (e.button !== 0) return
    bar.classList.add('drag'); document.body.classList.add('dragging')
    const d = VSPLIT[k](), x0 = e.clientX, w0 = d.el().getBoundingClientRect().width, limit = d.limit()
    dragFrom(e, bar, (m) => document.body.style.setProperty(d.v, Math.round(Math.max(d.min, Math.min(limit, w0 + m.clientX - x0))) + 'px'), () => {
      bar.classList.remove('drag'); document.body.classList.remove('dragging')
      store('vsplit:' + d.v, Math.round(d.el().getBoundingClientRect().width))
    })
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
  for (const v of ['--apW']) { const px = await load('vsplit:' + v, 0); if (px) document.body.style.setProperty(v, px + 'px') }
  for (const t of Object.keys(PANESETS)) {
    const v = dockValid(t, await load('dock:' + t, null)) || fromSlots(t, await load('paneSlots:' + t, t === 'tables' ? await load('paneSlots', null) : null))
    if (v) DOCK[t] = v
  }
  history = await load('history', []); renderHist()
  layout(); window.addEventListener('resize', () => { clearTimeout(S.lyT); S.lyT = setTimeout(layout, 120) })
  tab(SHEET ? 'query' : await load('tab', 'tables'))
  S.extApp = (await req('db.external', { id: '', check: true }).catch(() => null))?.app || null
  loadProfiles().catch((e) => { $('tablesMsg').textContent = '접속 목록을 읽지 못함: ' + String(e && e.message || e) })
})()
