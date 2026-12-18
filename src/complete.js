// SQL 자동완성 (textarea 용). window.SqlComplete.attach(textarea, () => schema)
// schema: { 테이블명: { comment, cols: [[컬럼, 타입, 설명], ...] } }
;(() => {
  let KEYWORDS = ('SELECT FROM WHERE AND OR NOT IN IS NULL LIKE BETWEEN EXISTS AS ON JOIN LEFT RIGHT INNER OUTER CROSS ' +
    'GROUP BY ORDER ASC DESC HAVING LIMIT OFFSET DISTINCT UNION ALL CASE WHEN THEN ELSE END INSERT INTO VALUES UPDATE SET ' +
    'DELETE SHOW TABLES COLUMNS DESCRIBE EXPLAIN WITH COUNT SUM AVG MIN MAX IFNULL COALESCE CONCAT DATE_FORMAT NOW CURDATE ' +
    'SUBSTRING TRIM UPPER LOWER LENGTH CAST CONVERT DATE YEAR MONTH DAY GROUP_CONCAT IF ROUND').split(' ')
  /** DB 종류에 맞는 키워드로 바꾼다 */
  function setKeywords(list) { if (Array.isArray(list) && list.length) KEYWORDS = list }
  const TABLE_AFTER = new Set(['FROM', 'JOIN', 'UPDATE', 'INTO', 'TABLE', 'DESCRIBE', 'DESC', 'EXISTS'])
  const STOP_ALIAS = new Set(['ON', 'WHERE', 'JOIN', 'LEFT', 'RIGHT', 'INNER', 'OUTER', 'CROSS', 'SET', 'GROUP', 'ORDER',
    'LIMIT', 'USING', 'VALUES', 'HAVING', 'UNION', 'NATURAL', 'STRAIGHT_JOIN', 'FOR', 'LOCK', 'WINDOW'])

  /** 문자열·주석을 같은 길이의 공백으로 바꿔 위치를 보존 */
  let DIALECT = ''
  function setDialect(d) { DIALECT = d || '' }
  function blank(sql) {
    if (DIALECT && globalThis.SqlDialect) return globalThis.SqlDialect.blank(sql, DIALECT)   // # 주석·\' 는 MySQL 계열만
    return sql.replace(/--[^\n]*|#[^\n]*|\/\*[\s\S]*?(\*\/|$)|'(?:\\.|[^'\\])*('|$)|"(?:\\.|[^"\\])*("|$)/g, (m) => m.replace(/[^\n]/g, ' '))
  }
  /** 커서가 문자열·주석 안인지 */
  function inStringOrComment(sql, pos) { const b = sql.slice(0, pos); return b.length > 0 && blank(b).slice(-1) !== b.slice(-1) }

  /** 쿼리에 나온 테이블과 별칭 */
  function refs(sql, schema) {
    const toks = blank(sql).match(/`[^`]+`|[A-Za-z_$][\w$]*|,|\(|\)/g) || []
    const alias = new Map(), used = []
    let inFrom = false
    for (let i = 0; i < toks.length; i++) {
      const up = toks[i].toUpperCase()
      if (up === 'FROM' || up === 'UPDATE' || up === 'INTO') inFrom = true
      else if (['WHERE', 'GROUP', 'ORDER', 'LIMIT', 'HAVING', 'SET', 'VALUES', 'UNION', 'ON'].includes(up)) inFrom = up === 'ON' ? inFrom : false
      const takesTable = TABLE_AFTER.has(up) || (toks[i] === ',' && inFrom)
      if (!takesTable) continue
      const t = (toks[i + 1] || '').replace(/`/g, '')
      if (!t || !schema[t]) continue
      used.push(t); alias.set(t.toLowerCase(), t)
      let j = i + 2
      if ((toks[j] || '').toUpperCase() === 'AS') j++
      const a = toks[j]
      if (a && /^[A-Za-z_]/.test(a) && !STOP_ALIAS.has(a.toUpperCase()) && !KEYWORDS.includes(a.toUpperCase())) alias.set(a.toLowerCase(), t)
    }
    return { alias, used: [...new Set(used)] }
  }

  function suggest(sql, pos, schema) {
    const before = sql.slice(0, pos)
    const m = /(?:([A-Za-z_$][\w$]*)\.)?`?([\w$]*)$/.exec(before)
    const qual = m[1], prefix = m[2], start = pos - prefix.length
    const pfx = prefix.toLowerCase()
    const { alias, used } = refs(sql, schema)
    const match = (name) => { const n = name.toLowerCase(); return !pfx || n.startsWith(pfx) ? 0 : pfx.length >= 2 && n.includes(pfx) ? 1 : -1 }
    const out = []
    const add = (label, kind, detail, rank) => { const r = match(label); if (r >= 0) out.push({ label, kind, detail, rank: rank * 2 + r }) }
    if (qual) {                                                 // 별칭.컬럼
      const t = alias.get(qual.toLowerCase()) || (schema[qual] ? qual : null)
      if (!t) return null
      for (const [c, type, cm] of schema[t].cols) add(c, 'col', type + (cm ? ' · ' + cm : ''), 0)
      return { start, items: rank(out) }
    }
    const prev = (blank(before.slice(0, start)).match(/([A-Za-z_]+|,)\s*$/) || [])[1]
    const prevUp = (prev || '').toUpperCase()
    const tablePos = TABLE_AFTER.has(prevUp) || (prev === ',' && /\bFROM\b(?![\s\S]*\b(WHERE|GROUP|ORDER|LIMIT|HAVING|ON)\b)[^;]*$/i.test(blank(before.slice(0, start))))
    if (tablePos) {
      for (const [t, v] of Object.entries(schema)) add(t, 'table', v.comment, 0)
      return { start, items: rank(out) }
    }
    if (!prefix) return null
    for (const t of used) for (const [c, type, cm] of schema[t].cols) add(c, 'col', `${t} · ${type}${cm ? ' · ' + cm : ''}`, 0)
    for (const kw of KEYWORDS) add(kw, 'kw', '', 1)
    for (const [t, v] of Object.entries(schema)) add(t, 'table', v.comment, 2)
    return { start, items: rank(out) }
  }
  function rank(list) {
    const seen = new Set()
    return list.sort((a, b) => a.rank - b.rank || a.label.length - b.label.length || a.label.localeCompare(b.label))
      .filter((x) => { const k = x.kind + x.label + x.detail; if (seen.has(k)) return false; seen.add(k); return true }).slice(0, 60)
  }

  /** textarea 안 커서의 화면 좌표(미러 div 방식) */
  function caretXY(ta, pos) {
    const cs = getComputedStyle(ta)
    const div = document.createElement('div')
    for (const p of ['fontFamily', 'fontSize', 'fontWeight', 'lineHeight', 'letterSpacing', 'paddingTop', 'paddingLeft', 'paddingRight',
      'paddingBottom', 'borderTopWidth', 'borderLeftWidth', 'borderRightWidth', 'boxSizing', 'whiteSpace', 'wordBreak', 'tabSize']) div.style[p] = cs[p]
    Object.assign(div.style, { position: 'absolute', visibility: 'hidden', whiteSpace: 'pre-wrap', wordWrap: 'break-word', width: ta.clientWidth + 'px', top: '0', left: '-9999px' })
    div.textContent = ta.value.slice(0, pos)
    const span = document.createElement('span'); span.textContent = ta.value.slice(pos) || '.'
    div.appendChild(span); document.body.appendChild(div)
    const r = ta.getBoundingClientRect()
    const x = r.left + span.offsetLeft - ta.scrollLeft, y = r.top + span.offsetTop - ta.scrollTop + parseFloat(cs.lineHeight || '16')
    div.remove()
    return { x, y }
  }

  function attach(ta, getSchema) {
    const box = document.createElement('ul'); box.className = 'ac'; box.hidden = true; box.setAttribute('role', 'listbox')
    document.body.appendChild(box)
    let st = null   // { start, items, i }

    function close() { st = null; box.hidden = true }
    function render() {
      box.textContent = ''
      st.items.forEach((it, k) => {
        const li = document.createElement('li'); li.setAttribute('role', 'option')
        if (k === st.i) li.className = 'on'
        const a = document.createElement('span'); a.className = 'n ' + it.kind; a.textContent = it.label
        const b = document.createElement('span'); b.className = 'd'; b.textContent = it.kind === 'kw' ? '키워드' : it.kind === 'table' ? (it.detail || '테이블') : it.detail
        li.append(a, b)
        li.onmousedown = (e) => { e.preventDefault(); st.i = k; accept() }
        box.appendChild(li)
      })
      const { x, y } = caretXY(ta, ta.selectionStart)
      const w = Math.min(320, document.documentElement.clientWidth - 16)
      box.style.width = w + 'px'
      box.style.left = Math.max(8, Math.min(x, document.documentElement.clientWidth - w - 8)) + window.scrollX + 'px'
      box.style.top = y + window.scrollY + 2 + 'px'
      box.hidden = false
      box.children[st.i]?.scrollIntoView({ block: 'nearest' })
    }
    function open(force) {
      const schema = getSchema()
      const pos = ta.selectionStart
      if (!schema || pos !== ta.selectionEnd || inStringOrComment(ta.value, pos)) return close()
      const s = suggest(ta.value, pos, schema)
      if (!s || !s.items.length) return close()
      const only = s.items.length === 1 && s.items[0].label.toLowerCase() === ta.value.slice(s.start, pos).toLowerCase()
      if (only && !force) return close()
      st = { ...s, i: 0 }; render()
    }
    function accept() {
      const it = st.items[st.i], pos = ta.selectionStart
      const text = it.kind === 'kw' ? it.label + ' ' : it.label
      ta.setRangeText(text, st.start, pos, 'end')
      ta.dispatchEvent(new Event('input', { bubbles: true }))
      close(); ta.focus()
    }
    ta.addEventListener('keydown', (e) => {
      if (e.ctrlKey && e.code === 'Space') { e.preventDefault(); open(true); return }
      if (!st) {
        if (e.key === 'Tab' && !e.shiftKey && !e.metaKey && !e.ctrlKey && !e.altKey) { e.preventDefault(); ta.setRangeText('  ', ta.selectionStart, ta.selectionEnd, 'end'); ta.dispatchEvent(new Event('input', { bubbles: true })) }
        return
      }
      if (e.key === 'ArrowDown') { st.i = (st.i + 1) % st.items.length; render() }
      else if (e.key === 'ArrowUp') { st.i = (st.i - 1 + st.items.length) % st.items.length; render() }
      else if ((e.key === 'Enter' && !e.metaKey && !e.ctrlKey) || e.key === 'Tab') accept()
      else if (e.key === 'Escape') close()
      else return
      e.preventDefault(); e.stopImmediatePropagation()
    }, true)
    ta.addEventListener('input', (e) => {
      if (e.isTrusted === false && !st) return
      const ch = ta.value[ta.selectionStart - 1] || ''
      if (/[\w$.]/.test(ch)) open(false); else close()
    })
    ta.addEventListener('blur', () => setTimeout(close, 120))
    ta.addEventListener('click', close)
    ta.addEventListener('scroll', () => st && render())
  }

  /** 커서 위치의 문장(; 로 나뉜) 범위. 문자열·주석 속 ; 는 무시 */
  function statementAt(sql, pos) {
    const b = blank(sql)
    let start = b.lastIndexOf(';', Math.max(0, pos - 1)) + 1
    let end = b.indexOf(';', pos); if (end < 0) end = sql.length
    // 커서가 문장 끝 ; 바로 뒤(빈 줄)면 앞 문장
    if (!sql.slice(start, end).trim() && start > 0) { end = start - 1; start = b.lastIndexOf(';', end - 1) + 1 }
    // 커서가 ; 와 같은 줄 끝(뒤에 주석만)이거나 그 아래 빈 줄이면 아래 문장이 아니라 위 문장
    else if (start > 0 && !b.slice(start, pos).trim()) {
      const ls = sql.lastIndexOf('\n', pos - 1) + 1, le = sql.indexOf('\n', pos)
      const sameLine = !b.slice(start, pos).includes('\n'), blankLine = !sql.slice(ls, le < 0 ? sql.length : le).trim()
      if (sameLine || blankLine) { end = start - 1; start = b.lastIndexOf(';', end - 1) + 1 }
    }
    while (start < end && /\s/.test(sql[start])) start++
    while (end > start && /\s/.test(sql[end - 1])) end--
    return { start, end, text: sql.slice(start, end) }
  }

  window.SqlComplete = { attach, suggest, refs, statementAt, blank, setKeywords, setDialect }
})()
