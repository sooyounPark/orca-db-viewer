// MyBatis 매퍼 XML 읽기: 문장 목록, 파라미터 찾기, 동적 SQL(<if>·<foreach>·<choose>·<where>·<set>·<trim>·<include>·<bind>)을
// 실제로 실행할 SQL 로 조립한다. 조건식(OGNL)은 매퍼에서 흔히 쓰는 범위만 해석하고, 모르는 것은 경고로 알린다.
import { readdirSync, readFileSync, statSync } from 'node:fs'
import { join, relative } from 'node:path'

// ───────── XML ─────────
export type XNode = { t: 'el'; name: string; attrs: Record<string, string>; kids: XNode[]; line: number } | { t: 'text'; v: string }

const ENT: Record<string, string> = { lt: '<', gt: '>', amp: '&', quot: '"', apos: "'" }
const decode = (s: string) => s.replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (m, e: string) =>
  e[0] === '#' ? String.fromCodePoint(e[1] === 'x' || e[1] === 'X' ? parseInt(e.slice(2), 16) : +e.slice(1)) : ENT[e.toLowerCase()] ?? m)

/** 관대한 XML 파서(매퍼용). DOCTYPE·주석·처리 지시는 버리고 CDATA 는 글자로 */
export function parseXml(src: string): XNode {
  const root: XNode = { t: 'el', name: '#root', attrs: {}, kids: [], line: 1 }
  const stack: Extract<XNode, { t: 'el' }>[] = [root]
  let i = 0, line = 1
  const text = (v: string) => { if (v) stack[stack.length - 1].kids.push({ t: 'text', v }) }
  const adv = (to: number) => { for (let k = i; k < to; k++) if (src.charCodeAt(k) === 10) line++; i = to }
  while (i < src.length) {
    const lt = src.indexOf('<', i)
    if (lt < 0) { text(decode(src.slice(i))); break }
    if (lt > i) { const v = decode(src.slice(i, lt)); adv(lt); text(v) }
    if (src.startsWith('<!--', i)) { const e = src.indexOf('-->', i); adv(e < 0 ? src.length : e + 3); continue }
    if (src.startsWith('<![CDATA[', i)) { const e = src.indexOf(']]>', i); const end = e < 0 ? src.length : e; const v = src.slice(i + 9, end); adv(e < 0 ? src.length : e + 3); text(v); continue }
    if (src.startsWith('<?', i)) { const e = src.indexOf('?>', i); adv(e < 0 ? src.length : e + 2); continue }
    if (src.startsWith('<!', i)) { // DOCTYPE (내부 [...] 포함)
      let k = i + 2, depth = 0
      for (; k < src.length; k++) { const c = src[k]; if (c === '[') depth++; else if (c === ']') depth--; else if (c === '>' && depth <= 0) break }
      adv(k + 1); continue
    }
    if (src[i + 1] === '/') {
      const e = src.indexOf('>', i)
      if (e < 0) { text(decode(src.slice(i))); break }   // 닫는 태그가 > 없이 끝난 파일(편집 중 저장): 처음으로 되돌아가 무한 반복하지 않게
      const name = src.slice(i + 2, e).trim(); adv(e + 1)
      for (let k = stack.length - 1; k > 0; k--) if (stack[k].name === name) { stack.length = k; break }
      continue
    }
    // 여는 태그: 속성 값 안의 > 를 건너뛰며 끝 찾기
    let k = i + 1, q = ''
    for (; k < src.length; k++) { const c = src[k]; if (q) { if (c === q) q = '' } else if (c === '"' || c === "'") q = c; else if (c === '>') break }
    const body = src.slice(i + 1, k)
    const startLine = line
    adv(k + 1)
    const selfClose = body.endsWith('/')
    const m = /^([A-Za-z_][\w:.-]*)/.exec(body)
    if (!m) { text('<'); continue }
    const attrs: Record<string, string> = {}
    const re = /([A-Za-z_][\w:.-]*)\s*=\s*("([^"]*)"|'([^']*)')/g
    let a: RegExpExecArray | null
    while ((a = re.exec(body.slice(m[1].length)))) attrs[a[1]] = decode(a[3] ?? a[4] ?? '')
    const node: XNode = { t: 'el', name: m[1], attrs, kids: [], line: startLine }
    stack[stack.length - 1].kids.push(node)
    if (!selfClose) stack.push(node)
  }
  return root
}

// ───────── 매퍼 파일 목록 ─────────
export interface Stmt { key: string; ns: string; id: string; kind: string; project: string; file: string; line: number }
interface MapperFile { path: string; mtime: number; ns: string; project: string; rel: string; stmts: Stmt[]; tree?: XNode }

const SKIP = new Set(['node_modules', 'target', 'build', 'out', '.git', '.idea', '.gradle', 'dist', 'bin', 'classes', 'generated'])
const files = new Map<string, MapperFile>()     // path → 파일
let scannedAt = 0

function* xmlFiles(dir: string, depth = 0): Generator<string> {
  if (depth > 14) return
  let names: string[]
  try { names = readdirSync(dir) } catch { return }
  for (const n of names) {
    if (SKIP.has(n) || n.startsWith('.')) continue
    const p = join(dir, n)
    if (n.endsWith('.xml')) { yield p; continue }
    try { if (statSync(p).isDirectory()) yield* xmlFiles(p, depth + 1) } catch { /* */ }
  }
}

const STMT_RE = /<(select|insert|update|delete)\b[^>]*?\bid\s*=\s*["']([^"']+)["']/g
function indexFile(path: string, project: string, root: string): MapperFile | null {
  let st
  try { st = statSync(path) } catch { return null }
  if (st.size > 3 * 1024 * 1024) return null
  const prev = files.get(path)
  if (prev && prev.mtime === st.mtimeMs) return prev
  let src: string
  try { src = readFileSync(path, 'utf8') } catch { return null }
  const nm = /<mapper\b[^>]*\bnamespace\s*=\s*["']([^"']+)["']/.exec(src)
  if (!nm) return null
  const rel = relative(root, path)
  const f: MapperFile = { path, mtime: st.mtimeMs, ns: nm[1], project, rel, stmts: [] }
  // 주석 안의 문장은 빼기: 주석을 같은 길이 공백으로 지우고 찾는다(줄 번호 유지)
  const clean = src.replace(/<!--[\s\S]*?-->/g, (c) => c.replace(/[^\n]/g, ' '))
  let m: RegExpExecArray | null
  STMT_RE.lastIndex = 0
  while ((m = STMT_RE.exec(clean))) {
    const line = clean.slice(0, m.index).split('\n').length
    f.stmts.push({ key: `${path}#${m[2]}`, ns: f.ns, id: m[2], kind: m[1], project, file: rel, line })
  }
  files.set(path, f)
  return f
}

/** 프로젝트 폴더들의 매퍼 문장 전부. 60초 동안은 다시 훑지 않음 */
export function listStatements(roots: string[], fresh = false): Stmt[] {
  ROOTS = roots
  if (fresh || Date.now() - scannedAt > 60_000) {
    const seen = new Set<string>()
    for (const base of roots) {
      let projects: string[]
      try { projects = readdirSync(base) } catch { continue }
      for (const project of projects) {
        if (project.startsWith('.')) continue
        const root = join(base, project)
        try { if (!statSync(root).isDirectory()) continue } catch { continue }
        for (const p of xmlFiles(root)) { if (indexFile(p, project, root)) seen.add(p) }
      }
    }
    for (const p of [...files.keys()]) if (!seen.has(p)) files.delete(p)
    scannedAt = Date.now()
  }
  const out: Stmt[] = []
  for (const f of files.values()) out.push(...f.stmts)
  return out
}

function treeOf(f: MapperFile): XNode {
  try { const st = statSync(f.path); if (st.mtimeMs !== f.mtime) { files.delete(f.path); const g = indexFile(f.path, f.project, f.path.slice(0, f.path.length - f.rel.length)); if (g) f = g } } catch { /* */ }
  if (!f.tree) f.tree = parseXml(readFileSync(f.path, 'utf8'))
  return f.tree
}
const mapperEl = (tree: XNode) => (tree.t === 'el' ? tree.kids.find((k) => k.t === 'el' && k.name === 'mapper') : undefined) as Extract<XNode, { t: 'el' }> | undefined

let ROOTS: string[] = []
/** 워커가 다시 시작돼 목록이 비었으면 그 파일 하나만 다시 읽는다(설정된 프로젝트 폴더 안의 .xml 만) */
function ensureFile(path: string): MapperFile | undefined {
  const have = files.get(path)
  if (have || !path.endsWith('.xml')) return have
  for (const base of ROOTS) {
    const b = base.replace(/\/+$/, '') + '/'
    if (!path.startsWith(b)) continue
    const project = path.slice(b.length).split('/')[0]
    if (!project || project.startsWith('.') || path.includes('/../')) continue
    return indexFile(path, project, b + project) || undefined
  }
  return undefined
}
export function setRoots(roots: string[]): void { ROOTS = roots }

function findStmt(key: string): { f: MapperFile; node: Extract<XNode, { t: 'el' }> } | null {
  const hash = key.lastIndexOf('#')
  const path = key.slice(0, hash), id = key.slice(hash + 1)
  const f = ensureFile(path)
  if (!f) return null
  const m = mapperEl(treeOf(f))
  const node = m?.kids.find((k) => k.t === 'el' && /^(select|insert|update|delete)$/.test(k.name) && k.attrs.id === id) as Extract<XNode, { t: 'el' }> | undefined
  return node ? { f: files.get(path) || f, node } : null
}

/** <include refid> 대상: 같은 파일 먼저, 그다음 namespace.id 로 같은 프로젝트 → 전체 */
function findSql(from: MapperFile, refid: string): { f: MapperFile; node: Extract<XNode, { t: 'el' }> } | null {
  const look = (f: MapperFile, id: string) => {
    const m = mapperEl(treeOf(f))
    const n = m?.kids.find((k) => k.t === 'el' && k.name === 'sql' && k.attrs.id === id) as Extract<XNode, { t: 'el' }> | undefined
    return n ? { f, node: n } : null
  }
  const local = look(from, refid)
  if (local) return local
  const dot = refid.lastIndexOf('.')
  if (dot < 0) return null
  const ns = refid.slice(0, dot), id = refid.slice(dot + 1)
  if (![...files.values()].some((f) => f.ns === ns) && ROOTS.length) listStatements(ROOTS)   // 다른 파일의 <sql> → 목록이 필요
  const cands = [...files.values()].filter((f) => f.ns === ns).sort((a, b) => (a.project === from.project ? -1 : 0) - (b.project === from.project ? -1 : 0))
  for (const f of cands) { const r = look(f, id); if (r) return r }
  return null
}

// ───────── 조건식(OGNL 일부) ─────────
type Tok = { k: 'num' | 'str' | 'id' | 'op' | 'static'; v: string; ch?: boolean }
function lex(s: string): Tok[] {
  const out: Tok[] = []
  let i = 0
  while (i < s.length) {
    const c = s[i]
    if (/\s/.test(c)) { i++; continue }
    if (c === "'" || c === '"') {
      let j = i + 1, v = ''
      while (j < s.length && s[j] !== c) { if (s[j] === '\\' && j + 1 < s.length) { v += s[j + 1]; j += 2 } else v += s[j++] }
      out.push({ k: 'str', v, ch: c === "'" && v.length === 1 }); i = j + 1; continue
    }
    if (/\d/.test(c)) { const m = /^\d+(\.\d+)?[LlDdFf]?/.exec(s.slice(i))!; out.push({ k: 'num', v: m[0].replace(/[LlDdFf]$/, '') }); i += m[0].length; continue }
    if (c === '@') { const m = /^@([\w.$]+)@(\w+)/.exec(s.slice(i)); if (m) { out.push({ k: 'static', v: m[2] }); i += m[0].length; continue } }
    if (/[A-Za-z_$]/.test(c)) { const m = /^[\w$]+/.exec(s.slice(i))!; out.push({ k: 'id', v: m[0] }); i += m[0].length; continue }
    const two = s.slice(i, i + 2)
    if (['==', '!=', '>=', '<=', '&&', '||'].includes(two)) { out.push({ k: 'op', v: two }); i += 2; continue }
    out.push({ k: 'op', v: c }); i++
  }
  return out
}

export interface Scope { get(name: string): unknown; has(name: string): boolean }
interface EvalCtx { scope: Scope; warn: (m: string) => void }

const isNum = (v: unknown) => typeof v === 'number' || (typeof v === 'string' && v.trim() !== '' && !isNaN(Number(v)))
const truthy = (v: unknown) => v === null || v === undefined ? false : typeof v === 'boolean' ? v : typeof v === 'number' ? v !== 0 : true
const isEmptyV = (v: unknown) => v === null || v === undefined || (typeof v === 'string' && v.trim() === '') || (Array.isArray(v) && v.length === 0) || (typeof v === 'object' && !Array.isArray(v) && Object.keys(v as object).length === 0)
function eq(a: unknown, b: unknown): boolean {
  if (a === null || a === undefined || b === null || b === undefined) return (a ?? null) === (b ?? null)
  if (typeof a === 'boolean' || typeof b === 'boolean') return String(a) === String(b)
  if (isNum(a) && isNum(b)) return Number(a) === Number(b)
  return String(a) === String(b)
}
function cmp(a: unknown, b: unknown): number {
  if (a === null || a === undefined || b === null || b === undefined) return NaN
  if (isNum(a) && isNum(b)) return Number(a) - Number(b)
  return String(a) < String(b) ? -1 : String(a) > String(b) ? 1 : 0
}
const sizeOf = (v: unknown) => (Array.isArray(v) ? v.length : typeof v === 'string' ? v.length : v && typeof v === 'object' ? Object.keys(v).length : 0)

function callMethod(target: unknown, name: string, args: unknown[], cx: EvalCtx): unknown {
  const s = target === null || target === undefined ? null : typeof target === 'object' ? null : String(target)
  switch (name) {
    case 'toString': return target === null || target === undefined ? null : typeof target === 'object' ? JSON.stringify(target) : String(target)
    case 'equals': return eq(target, args[0])
    case 'equalsIgnoreCase': return s !== null && args[0] != null && s.toLowerCase() === String(args[0]).toLowerCase()
    case 'size': case 'length': return target === null || target === undefined ? null : sizeOf(target)
    case 'isEmpty': return target === null || target === undefined ? null : sizeOf(target) === 0
    case 'trim': return s?.trim() ?? null
    case 'toUpperCase': return s?.toUpperCase() ?? null
    case 'toLowerCase': return s?.toLowerCase() ?? null
    case 'contains': return Array.isArray(target) ? target.some((x) => eq(x, args[0])) : s !== null && s.includes(String(args[0]))
    case 'startsWith': return s !== null && s.startsWith(String(args[0]))
    case 'endsWith': return s !== null && s.endsWith(String(args[0]))
    case 'indexOf': return s === null ? null : s.indexOf(String(args[0]))
    case 'substring': return s === null ? null : s.substring(Number(args[0]), args[1] === undefined ? undefined : Number(args[1]))
    case 'containsKey': return !!target && typeof target === 'object' && String(args[0]) in (target as object)
    case 'get': return Array.isArray(target) ? target[Number(args[0])] : target && typeof target === 'object' ? (target as any)[String(args[0])] : null
  }
  cx.warn(`모르는 메서드 .${name}() - 결과를 null 로 봄`)
  return null
}
function callStatic(name: string, args: unknown[], cx: EvalCtx): unknown {
  if (/^(is)?not(Empty|Blank|Null)$|^has(Text|Length)$|^isNotEmpty|^isNotBlank/i.test(name)) return !isEmptyV(args[0])
  if (/^(is)?(Empty|Blank|Null)$/i.test(name)) return isEmptyV(args[0])
  if (/^(is)?equals?$/i.test(name)) return eq(args[0], args[1])
  if (/^(is)?not_?equals?$/i.test(name)) return !eq(args[0], args[1])
  cx.warn(`모르는 정적 메서드 @…@${name}() - 거짓으로 봄`)
  return false
}

/** 조건식·bind 값 계산. 문법을 모르면 경고하고 undefined */
export function evalExpr(src: string, cx: EvalCtx): unknown {
  const t = lex(src)
  let p = 0
  const peek = () => t[p]
  const isOp = (v: string) => t[p] && (t[p].k === 'op' || t[p].k === 'id') && t[p].v === v
  const take = (v: string) => { if (isOp(v)) { p++; return true } return false }
  const orE = (): unknown => { let a = andE(); while (take('or') || take('||')) { const b = andE(); a = truthy(a) || truthy(b) } return a }
  const andE = (): unknown => { let a = notE(); while (take('and') || take('&&')) { const b = notE(); a = truthy(a) && truthy(b) } return a }
  const notE = (): unknown => { if (take('!') || take('not')) return !truthy(notE()); return relE() }
  const relE = (): unknown => {
    const lt = peek(); const a = addE()
    for (;;) {
      const op = peek(); if (!op) return a
      const o = op.v
      const map: Record<string, string> = { eq: '==', neq: '!=', gt: '>', lt: '<', gte: '>=', lte: '<=' }
      const oo = map[o] ?? o
      if (!['==', '!=', '>', '<', '>=', '<='].includes(oo) || (op.k === 'id' && !(o in map))) return a
      p++
      const rt = peek(); const b = addE()
      if ((oo === '==' || oo === '!=') && (lt?.ch || rt?.ch) && t[p]?.v !== '.') cx.warn(`'${(lt?.ch ? lt : rt)!.v}' 한 글자 비교: 실제 MyBatis 에서는 char 로 읽혀 NumberFormatException 이 날 수 있음 → '${(lt?.ch ? lt : rt)!.v}'.toString() 또는 "${(lt?.ch ? lt : rt)!.v}" 권장`)
      if (oo === '==') return eq(a, b)
      if (oo === '!=') return !eq(a, b)
      const c = cmp(a, b)
      return oo === '>' ? c > 0 : oo === '<' ? c < 0 : oo === '>=' ? c >= 0 : c <= 0
    }
  }
  const addE = (): unknown => {
    let a = mulE()
    for (;;) {
      if (take('+')) { const b = mulE(); a = (typeof a === 'string' || typeof b === 'string' || !isNum(a) || !isNum(b)) ? String(a ?? 'null') + String(b ?? 'null') : Number(a) + Number(b) }
      else if (take('-')) { const b = mulE(); a = Number(a) - Number(b) }
      else return a
    }
  }
  const mulE = (): unknown => {
    let a = unE()
    for (;;) {
      if (take('*')) a = Number(a) * Number(unE())
      else if (take('/')) a = Number(a) / Number(unE())
      else if (take('%')) a = Number(a) % Number(unE())
      else return a
    }
  }
  const unE = (): unknown => { if (take('-')) return -Number(unE()); return postE() }
  const args = (): unknown[] => { const out: unknown[] = []; if (take(')')) return out; do out.push(orE()); while (take(',')); take(')'); return out }
  const postE = (): unknown => {
    let v = primE()
    for (;;) {
      if (take('.')) {
        const n = t[p++]; if (!n) return v
        if (isOp('(')) { p++; v = callMethod(v, n.v, args(), cx) }
        else v = v && typeof v === 'object' ? (v as any)[n.v] : undefined
      } else if (take('[')) { const i = orE(); take(']'); v = Array.isArray(v) ? v[Number(i)] : v && typeof v === 'object' ? (v as any)[String(i)] : undefined }
      else return v
    }
  }
  const primE = (): unknown => {
    const x = t[p++]
    if (!x) return undefined
    if (x.k === 'num') return Number(x.v)
    if (x.k === 'str') return x.v
    if (x.k === 'static') { take('('); return callStatic(x.v, args(), cx) }
    if (x.k === 'op' && x.v === '(') { const v = orE(); take(')'); return v }
    if (x.k === 'id') {
      if (x.v === 'null') return null
      if (x.v === 'true') return true
      if (x.v === 'false') return false
      return cx.scope.get(x.v)
    }
    cx.warn(`조건식을 읽지 못함: ${src}`)
    return undefined
  }
  const v = orE()
  if (p < t.length) cx.warn(`조건식 일부를 읽지 못함: ${src}`)
  return v
}

/** 조건식에서 쓰는 변수 이름(점 경로 포함, 메서드 이름 제외) */
function exprNames(src: string): string[] {
  const t = lex(src), out: string[] = []
  for (let i = 0; i < t.length; i++) {
    if (t[i].k !== 'id' || ['null', 'true', 'false', 'and', 'or', 'not', 'eq', 'neq', 'gt', 'lt', 'gte', 'lte'].includes(t[i].v)) continue
    if (i > 0 && t[i - 1].v === '.') continue
    let name = t[i].v, j = i + 1
    while (t[j]?.v === '.' && t[j + 1]?.k === 'id' && t[j + 2]?.v !== '(') { name += '.' + t[j + 1].v; j += 2 }
    out.push(name)
  }
  return out
}

// ───────── 파라미터 찾기 ─────────
export interface Param { name: string; kind: '#' | '$' | 'list' | 'test'; fields?: string[]; jdbcType?: string }

const PH = /([#$])\{([^}]*)\}/g
const phName = (inner: string) => inner.split(',')[0].trim()

export function getStatement(key: string): { stmt: Stmt; params: Param[]; raw: string } | null {
  const hit = findStmt(key)
  if (!hit) return null
  const stmt = hit.f.stmts.find((s) => s.key === key) || { key, ns: hit.f.ns, id: hit.node.attrs.id, kind: hit.node.name, project: hit.f.project, file: hit.f.rel, line: hit.node.line }
  const params = new Map<string, Param>()
  const items = new Map<string, string>()   // foreach item 이름 → 컬렉션 파라미터
  const add = (name: string, kind: Param['kind'], local: Set<string>, extra?: Partial<Param>) => {
    if (!name || name === '_databaseId') return
    const root = name.split(/[.[]/)[0]
    if (local.has(root)) {
      const coll = items.get(root)
      if (coll && name.length > root.length) { const p = params.get(coll); const f = name.slice(root.length + 1); if (p && f && !(p.fields ||= []).includes(f)) p.fields.push(f) }
      return
    }
    const prev = params.get(name)
    const rank = { list: 3, '#': 2, '$': 2, test: 1 }
    if (!prev) params.set(name, { name, kind, ...extra })
    else { if (rank[kind] > rank[prev.kind]) prev.kind = kind; if (extra?.jdbcType && !prev.jdbcType) prev.jdbcType = extra.jdbcType }
  }
  const walk = (n: XNode, f: MapperFile, local: Set<string>, props: Set<string>, depth: number) => {
    if (n.t === 'text') {
      let m: RegExpExecArray | null
      PH.lastIndex = 0
      while ((m = PH.exec(n.v))) {
        const name = phName(m[2])
        if (m[1] === '$' && props.has(name)) continue
        const jt = /jdbcType\s*=\s*(\w+)/i.exec(m[2])?.[1]
        add(name, m[1] as '#' | '$', local, jt ? { jdbcType: jt } : undefined)
      }
      return
    }
    let loc = local
    if (n.name === 'selectKey') return
    if (n.name === 'if' || n.name === 'when') for (const x of exprNames(n.attrs.test || '')) add(x, 'test', local)
    if (n.name === 'bind') { for (const x of exprNames(n.attrs.value || '')) add(x, '#', local); local.add(n.attrs.name); return }
    if (n.name === 'foreach') {
      const coll = (n.attrs.collection || '').trim()
      add(coll, 'list', local)
      loc = new Set(local)
      if (n.attrs.item) { loc.add(n.attrs.item); if (!local.has(coll.split('.')[0])) items.set(n.attrs.item, coll) }
      if (n.attrs.index) loc.add(n.attrs.index)
    }
    if (n.name === 'include') {
      if (depth > 10) return
      const ps = new Set(props)
      for (const k of n.kids) if (k.t === 'el' && k.name === 'property') ps.add(k.attrs.name)
      const ref = findSql(f, n.attrs.refid || '')
      if (ref) for (const k of ref.node.kids) walk(k, ref.f, loc, ps, depth + 1)
      return
    }
    for (const k of n.kids) walk(k, f, loc, props, depth)
  }
  const top = new Set<string>(), noProps = new Set<string>()   // <bind> 이름은 뒤따르는 형제에도 보임(MyBatis 와 같음)
  for (const k of hit.node.kids) walk(k, hit.f, top, noProps, 0)
  const raw = readFileSync(hit.f.path, 'utf8').split('\n').slice(hit.node.line - 1).join('\n')
  const end = raw.search(new RegExp(`</${hit.node.name}\\s*>`))
  return { stmt, params: [...params.values()], raw: (end >= 0 ? raw.slice(0, end + hit.node.name.length + 3) : raw).slice(0, 20_000) }
}

// ───────── SQL 조립 ─────────
export interface BuildOut { sql: string; warnings: string[]; missing: string[] }

/** 화면에서 받은 값(문자열) → 값. 빈칸 = null, JSON 은 그대로, 목록 파라미터는 쉼표로 나눔 */
export function parseValue(raw: string | undefined, list: boolean): unknown {
  if (raw === undefined) return null
  const s = raw.trim()
  if (s === '') return null
  if (s === "''" || s === '""') return ''
  if (s === 'null') return null
  if (/^[[{]/.test(s)) { try { return JSON.parse(s) } catch { /* 그냥 글자 */ } }
  if (list) return s.split(',').map((x) => x.trim()).filter((x) => x !== '')
  return raw
}

function setPath(obj: Record<string, any>, path: string, v: unknown) {
  const parts = path.split('.')
  let o = obj
  for (let i = 0; i < parts.length - 1; i++) { if (!o[parts[i]] || typeof o[parts[i]] !== 'object') o[parts[i]] = {}; o = o[parts[i]] }
  o[parts[parts.length - 1]] = v
}

const DBID: Record<string, string> = { mariadb: 'mysql', mysql: 'mysql', postgres: 'postgresql', oracle: 'oracle', mssql: 'sqlserver', cubrid: 'cubrid' }
const NUM_JDBC = /^(INTEGER|BIGINT|SMALLINT|TINYINT|NUMERIC|DECIMAL|DOUBLE|FLOAT|REAL|NUMBER)$/i

export function buildStatement(key: string, values: Record<string, string>, dialect: string): BuildOut | null {
  const info = getStatement(key)
  if (!info) return null
  const hit = findStmt(key)!
  const warnings = new Set<string>()
  const missing = new Set<string>()
  const warn = (m: string) => warnings.add(m)
  const listNames = new Set(info.params.filter((p) => p.kind === 'list').map((p) => p.name))
  const root: Record<string, any> = { _databaseId: DBID[dialect] || dialect }
  for (const p of info.params) { const v = parseValue(values[p.name], listNames.has(p.name)); if (v !== null) setPath(root, p.name, v) }
  root._parameter = root

  const mkScope = (vars: Map<string, unknown>): Scope => ({
    has: (n) => vars.has(n) || n in root,
    get: (n) => (vars.has(n) ? vars.get(n) : root[n])
  })
  const literal = (v: unknown, inner: string, before: string): string => {
    if (v === null || v === undefined) return 'NULL'
    if (typeof v === 'boolean') return dialect === 'oracle' || dialect === 'mssql' ? (v ? '1' : '0') : v ? 'TRUE' : 'FALSE'
    if (typeof v === 'number') return String(v)
    if (typeof v === 'object') return `'${JSON.stringify(v).replace(/'/g, "''")}'`
    const s = String(v)
    const jt = /jdbcType\s*=\s*(\w+)/i.exec(inner)?.[1]
    const numCtx = /\b(LIMIT|OFFSET|TOP|ROWNUM\s*[<>=]+|FETCH\s+(FIRST|NEXT)|ROWS)\s*\(?\s*$|\bLIMIT\s+\S+\s*,\s*$/i.test(before)
    if (isNum(s) && (numCtx || (jt && NUM_JDBC.test(jt)))) return s.trim()
    return `'${s.replace(/'/g, "''")}'`
  }
  const out: string[] = []
  const tail = () => { let s = ''; for (let i = out.length - 1; i >= 0 && s.length < 60; i--) s = out[i] + s; return s }

  const subst = (text: string, vars: Map<string, unknown>, props: Map<string, string>) => {
    const cx = { scope: mkScope(vars), warn }
    let last = 0
    let m: RegExpExecArray | null
    const re = /([#$])\{([^}]*)\}/g
    while ((m = re.exec(text))) {
      out.push(text.slice(last, m.index))
      last = m.index + m[0].length
      const name = phName(m[2])
      if (m[1] === '$') {
        if (props.has(name)) { out.push(props.get(name)!); continue }
        const v = evalExpr(name, cx)
        if (v === null || v === undefined) { missing.add(name); warn(`\${${name}} 가 비어 있음 - 빈 글자로 넣음`) }
        out.push(v === null || v === undefined ? '' : String(v))
      } else {
        const v = evalExpr(name, cx)
        if (v === null || v === undefined) missing.add(name)
        out.push(literal(v, m[2], tail() + text.slice(0, m.index).slice(-60)))
      }
    }
    out.push(text.slice(last))
  }
  const render = (kids: XNode[], f: MapperFile, vars: Map<string, unknown>, props: Map<string, string>, depth: number): string => {
    const save = out.length
    for (const k of kids) node(k, f, vars, props, depth)
    const s = out.splice(save).join('')
    return s
  }
  // MyBatis TrimSqlNode 처럼: 앞뒤 공백 정리 → 겹치는 앞말/뒷말 하나 제거 → prefix/suffix 붙임 (빈 내용이면 아무것도 안 붙임)
  const trimWrap = (body: string, prefix: string, suffix: string, preOv: string, sufOv: string) => {
    let s = body.trim()
    if (!s) return ''
    const toks = (x: string) => x.split('|').filter((o) => o.trim() !== '').map((o) => o.toUpperCase())
    const U = () => s.toUpperCase()
    for (const o of toks(preOv)) {
      const w = o.trim()
      // "AND " 처럼 뒤에 공백이 있는 토큰은 공백·줄바꿈·탭 아무거나로 인정, 글자로 끝나면 다음 글자가 낱말 글자가 아니어야 함
      const ok = /\s$/.test(o) ? new RegExp('^' + w.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '\\s').test(U()) : U().startsWith(w) && !(/\w$/.test(w) && /^\w/.test(s.slice(w.length)))
      if (ok) { s = s.slice(w.length).trimStart(); break }
    }
    for (const o of toks(sufOv)) { const w = o.trim(); if (w && U().endsWith(w)) { s = s.slice(0, s.length - w.length).trimEnd(); break } }
    return ` ${prefix ? prefix + ' ' : ''}${s}${suffix ? ' ' + suffix : ''} `
  }
  const node = (n: XNode, f: MapperFile, vars: Map<string, unknown>, props: Map<string, string>, depth: number): void => {
    if (n.t === 'text') { subst(n.v, vars, props); return }
    const cx = { scope: mkScope(vars), warn }
    switch (n.name) {
      case 'selectKey': return
      case 'if': if (truthy(evalExpr(n.attrs.test || '', cx))) for (const k of n.kids) node(k, f, vars, props, depth); return
      case 'choose': {
        for (const k of n.kids) {
          if (k.t !== 'el') continue
          if (k.name === 'when' && truthy(evalExpr(k.attrs.test || '', cx))) { for (const x of k.kids) node(x, f, vars, props, depth); return }
          if (k.name === 'otherwise') { for (const x of k.kids) node(x, f, vars, props, depth); return }
        }
        return
      }
      case 'where': out.push(trimWrap(render(n.kids, f, vars, props, depth), 'WHERE', '', 'AND |OR ', '')); return
      case 'set': out.push(trimWrap(render(n.kids, f, vars, props, depth), 'SET', '', ',', ',')); return
      case 'trim': out.push(trimWrap(render(n.kids, f, vars, props, depth), n.attrs.prefix || '', n.attrs.suffix || '', n.attrs.prefixOverrides || '', n.attrs.suffixOverrides || '')); return
      case 'bind': vars.set(n.attrs.name, evalExpr(n.attrs.value || '', cx)); return
      case 'foreach': {
        let coll = evalExpr(n.attrs.collection || '', cx)
        if (coll === null || coll === undefined) { missing.add(n.attrs.collection); return }
        const entries: [unknown, unknown][] = Array.isArray(coll) ? coll.map((v, i) => [i, v]) : typeof coll === 'object' ? Object.entries(coll as object) : [[0, coll]]
        if (!entries.length) return
        const parts: string[] = []
        for (const [i, v] of entries) {
          const vv = new Map(vars)
          if (n.attrs.item) vv.set(n.attrs.item, v)
          if (n.attrs.index) vv.set(n.attrs.index, i)
          parts.push(render(n.kids, f, vv, props, depth).trim())
        }
        out.push(` ${n.attrs.open || ''}${parts.join(n.attrs.separator ?? '')}${n.attrs.close || ''} `)
        return
      }
      case 'include': {
        if (depth > 10) { warn('include 가 너무 깊음(순환?)'); return }
        const p2 = new Map(props)
        for (const k of n.kids) if (k.t === 'el' && k.name === 'property') p2.set(k.attrs.name, (k.attrs.value || '').replace(/\$\{([^}]*)\}/g, (_m, x) => props.get(x.trim()) ?? _m))
        const refid = (n.attrs.refid || '').replace(/\$\{([^}]*)\}/g, (_m, x) => props.get(x.trim()) ?? _m)
        const ref = findSql(f, refid)
        if (!ref) { warn(`<include refid="${refid}"> 를 찾지 못함`); return }
        for (const k of ref.node.kids) node(k, ref.f, vars, p2, depth + 1)
        return
      }
      default: for (const k of n.kids) node(k, f, vars, props, depth)
    }
  }
  const vars = new Map<string, unknown>(), props = new Map<string, string>()
  for (const k of hit.node.kids) node(k, hit.f, vars, props, 0)
  return { sql: tidy(out.join('')), warnings: [...warnings], missing: [...missing] }
}

/** 보기 좋게: 빈 줄 지우고, 줄 앞 공백을 다시 맞춤(괄호 깊이만큼 2칸, AND/OR/ON 은 2칸 더). 따옴표 안 글자는 건드리지 않음 */
function tidy(s: string): string {
  const lines = s.replace(/\r/g, '').split('\n').map((l) => l.trim()).filter((l) => l !== '')
  let depth = 0
  const out: string[] = []
  for (const l of lines) {
    let opens = 0, closesLead = 0, q = '', lead = true
    for (const c of l) {
      if (q) { if (c === q) q = ''; continue }
      if (c === "'" || c === '"') { q = c; lead = false; continue }
      if (c === '(') { opens++; lead = false } else if (c === ')') { if (lead) closesLead++; opens-- } else if (!/\s/.test(c)) lead = false
    }
    const d = Math.max(0, depth - closesLead)
    const extra = /^(AND|OR|ON)\b/i.test(l) ? 1 : 0
    out.push('  '.repeat(d + extra) + l)
    depth = Math.max(0, depth + opens)
  }
  return out.join('\n')
}
