// API 호출(워커 쪽): 프로젝트의 Spring 컨트롤러를 읽어 엔드포인트 목록(메서드·경로·파라미터·본문 틀)을 만들고,
// 로컬·개발 서버에만 요청을 보낸다. 세션 쿠키는 서버(origin)별로 기억해 로그인 뒤 요청에 붙인다.
import { readFileSync, readdirSync, statSync } from 'node:fs'
import { basename, join, sep } from 'node:path'
import { homedir, platform } from 'node:os'
import { sources, projectOf, SECRET } from './logs'

export interface Param { name: string; in: 'path' | 'query' | 'header' | 'file'; type: string; required: boolean; def?: string }
export interface Endpoint {
  key: string; method: string; path: string; project: string; file: string; line: number; cls: string; fn: string
  params: Param[]; body: string; bodyType: string; form: boolean
}
interface CFile { mtime: number; eps: Endpoint[] }

const files = new Map<string, CFile>()
let listCache: { at: number; eps: Endpoint[] } | null = null
const CTRL_NAME = /(Controller|Api|Resource|Endpoint)[^/\\]*\.(java|kt)$/

/** 주석을 공백으로(줄 수는 그대로), 문자열 안은 건드리지 않음 */
function blankComments(s: string): string {
  let out = '', i = 0
  while (i < s.length) {
    const c = s[i], d = s[i + 1]
    if (c === '"' || c === "'") {
      if (s.startsWith('"""', i)) { const e = s.indexOf('"""', i + 3); const j = e < 0 ? s.length : e + 3; out += s.slice(i, j); i = j; continue }
      let j = i + 1
      while (j < s.length && s[j] !== c && s[j] !== '\n') j += s[j] === '\\' ? 2 : 1
      out += s.slice(i, j + 1); i = j + 1; continue
    }
    if (c === '/' && d === '/') { const e = s.indexOf('\n', i); const j = e < 0 ? s.length : e; out += ' '.repeat(j - i); i = j; continue }
    if (c === '/' && d === '*') { const e = s.indexOf('*/', i + 2); const j = e < 0 ? s.length : e + 2; out += s.slice(i, j).replace(/[^\n]/g, ' '); i = j; continue }
    out += c; i++
  }
  return out
}

/** s[i] 가 여는 괄호일 때 짝이 맞는 닫는 괄호 위치 (문자열 건너뜀) */
function matchClose(s: string, i: number): number {
  const open = s[i], close = open === '(' ? ')' : open === '{' ? '}' : open === '[' ? ']' : '>'
  let depth = 0
  for (let k = i; k < s.length; k++) {
    const c = s[k]
    if (c === '"') { k++; while (k < s.length && s[k] !== '"') k += s[k] === '\\' ? 2 : 1; continue }
    if (c === open) depth++
    else if (c === close && --depth === 0) return k
  }
  return -1
}

/** 최상위 쉼표로 나누기 (<>, (), {} 안 쉼표 무시) */
function splitTop(s: string): string[] {
  const out: string[] = []
  let depth = 0, cur = '', q = false
  for (let k = 0; k < s.length; k++) {
    const c = s[k]
    if (c === '"' && s[k - 1] !== '\\') q = !q
    if (!q) { if ('(<{['.includes(c)) depth++; else if (')>}]'.includes(c)) depth-- }
    if (c === ',' && depth === 0 && !q) { out.push(cur); cur = ''; continue }
    cur += c
  }
  if (cur.trim()) out.push(cur)
  return out.map((x) => x.trim())
}

const strs = (s: string) => [...s.matchAll(/"((?:[^"\\]|\\.)*)"/g)].map((m) => m[1])
/** 어노테이션 인자에서 값(value/path 또는 첫 인자) 문자열들 */
function annoValues(args: string, names = ['value', 'path', 'name']): string[] {
  if (!args.trim()) return []
  const parts = splitTop(args)
  for (const p of parts) {
    const m = /^(\w+)\s*=\s*([\s\S]*)$/.exec(p)
    if (m && names.includes(m[1])) return strs(m[2])
  }
  const first = parts[0] || ''
  return /^\s*(\w+)\s*=/.test(first) ? [] : strs(first)
}
const annoAttr = (args: string, name: string): string | undefined => {
  for (const p of splitTop(args)) { const m = /^(\w+)\s*=\s*([\s\S]*)$/.exec(p); if (m && m[1] === name) return m[2].trim() }
  return undefined
}

const joinPath = (a: string, b: string) => {
  const s = (a ? '/' + a.replace(/^\/+|\/+$/g, '') : '') + (b ? '/' + b.replace(/^\/+/, '') : '')
  return s || '/'
}

const SKIP_TYPES = /^(HttpServletRequest|HttpServletResponse|HttpSession|Model|ModelMap|ModelAndView|Principal|Authentication|BindingResult|Errors|Locale|RedirectAttributes|SessionStatus|WebRequest|NativeWebRequest|UriComponentsBuilder|TimeZone|ZoneId|Pageable|Sort|ServerHttpRequest|ServerHttpResponse|ServerWebExchange|InputStream|OutputStream|Reader|Writer)\b/
const SIMPLE = /^(String|CharSequence|int|Integer|long|Long|short|Short|double|Double|float|Float|boolean|Boolean|BigDecimal|BigInteger|char|Character|byte|Byte|Date|LocalDate|LocalDateTime|LocalTime|UUID)$/
const defOf = (t: string): unknown => {
  const b = t.replace(/<.*$/, '').replace(/\?$/, '')
  if (/^(int|Integer|long|Long|short|Short|double|Double|float|Float|BigDecimal|BigInteger|byte|Byte|Int)$/.test(b)) return 0
  if (/^(boolean|Boolean)$/.test(b)) return false
  if (/^(String|CharSequence|char|Character|LocalDate|LocalDateTime|LocalTime|Date|UUID)$/.test(b)) return ''
  if (/^(List|Set|Collection|ArrayList|MutableList|Array)$/.test(b) || t.endsWith('[]')) return []
  if (/^(Map|HashMap|LinkedHashMap|MutableMap|Object|JsonNode)$/.test(b)) return {}
  return null
}

/** DTO 클래스 필드 → 이름·타입 (한 단계, 상속은 같은 방법으로 부모까지) */
function dtoFields(type: string, project: string, depth = 0): [string, string][] {
  const name = type.replace(/<.*$/, '').split('.').pop() || ''
  if (!name || depth > 2) return []
  const cands = [...(sources().get(name + '.java') || []), ...(sources().get(name + '.kt') || [])]
  const path = cands.find((p) => projectOf(p) === project) || cands[0]
  if (!path) return []
  let src: string
  try { src = blankComments(readFileSync(path, 'utf8')) } catch { return [] }
  const out: [string, string][] = []
  if (path.endsWith('.kt')) {   // data class X(val a: String, var b: Int)
    const m = new RegExp(`class\\s+${name}\\s*\\(`).exec(src)
    if (m) { const o = m.index + m[0].length - 1; for (const p of splitTop(src.slice(o + 1, matchClose(src, o)))) { const f = /(?:val|var)\s+(\w+)\s*:\s*([\w.<>?, ]+)/.exec(p); if (f) out.push([f[1], f[2].trim()]) } }
    return out
  }
  const ext = new RegExp(`class\\s+${name}\\b[^{]*?extends\\s+([\\w.]+)`).exec(src)
  if (ext) out.push(...dtoFields(ext[1], project, depth + 1))
  // 클래스 본문 최상위의 필드만 (메서드 안 지역변수 제외): 중괄호 깊이 1 에서
  const open = src.indexOf('{', src.search(new RegExp(`(class|record)\\s+${name}\\b`)))
  if (open < 0) return out
  const rec = new RegExp(`record\\s+${name}\\s*\\(`).exec(src)
  if (rec) { const o = rec.index + rec[0].length - 1; for (const p of splitTop(src.slice(o + 1, matchClose(src, o)))) { const f = /([\w.<>?, \[\]]+)\s+(\w+)$/.exec(p.replace(/@\w+(\([^)]*\))?\s*/g, '').trim()); if (f) out.push([f[2], f[1].trim()]) } return out }
  let depthB = 0, stmt = ''
  for (let k = open + 1; k < src.length; k++) {
    const c = src[k]
    if (c === '{') { depthB++; stmt = ''; continue }
    if (c === '}') { if (depthB === 0) break; depthB--; stmt = ''; continue }
    if (depthB > 0) continue
    if (c === ';') {
      const s = stmt.replace(/@\w+(\([^)]*\))?/g, ' ').replace(/\s+/g, ' ').trim()
      stmt = ''
      if (/\b(static|final\s+static|static\s+final)\b/.test(s) || /\(/.test(s.split('=')[0])) continue
      const f = /(?:(?:private|protected|public|transient|volatile|final)\s+)*([\w.<>?, \[\]]+?)\s+(\w+)\s*(?:=.*)?$/.exec(s)
      if (f && !/^(return|import|package)$/.test(f[1])) out.push([f[2], f[1].trim()])
      continue
    }
    stmt += c
  }
  return out
}

function bodyTemplate(type: string, pname: string, methodBody: string, project: string): string {
  const b = type.replace(/<.*$/, '').trim()
  if (/^(Map|HashMap|LinkedHashMap|MutableMap|JSONObject|JsonNode|ObjectNode)$/.test(b) || b === 'Object') {
    // 본문에서 paramMap.get("키") · MapUtils.getString(paramMap, "키") 로 쓰는 키
    const keys = new Set<string>()
    const v = pname.replace(/[^\w]/g, '')
    for (const m of methodBody.matchAll(new RegExp(`\\b${v}\\s*\\.\\s*(?:get|getOrDefault|containsKey|getString|getInt|getLong)\\s*\\(\\s*"([^"]+)"`, 'g'))) keys.add(m[1])
    for (const m of methodBody.matchAll(new RegExp(`\\w+\\.get\\w*\\(\\s*${v}\\s*,\\s*"([^"]+)"`, 'g'))) keys.add(m[1])
    for (const m of methodBody.matchAll(new RegExp(`\\b${v}\\s*\\[\\s*"([^"]+)"\\s*\\]`, 'g'))) keys.add(m[1])
    const o: Record<string, string> = {}
    for (const k of keys) o[k] = ''
    return JSON.stringify(o, null, 2)
  }
  if (/^(List|Set|Collection|ArrayList)$/.test(b) || type.endsWith('[]')) {
    const inner = /<\s*([\w.]+)/.exec(type)?.[1] || type.replace(/\[\]$/, '')
    const fs = dtoFields(inner, project)
    return JSON.stringify(fs.length ? [Object.fromEntries(fs.map(([n, t]) => [n, defOf(t)]))] : [], null, 2)
  }
  if (SIMPLE.test(b)) return JSON.stringify(defOf(b))
  const fs = dtoFields(type, project)
  return JSON.stringify(Object.fromEntries(fs.map(([n, t]) => [n, defOf(t)])), null, 2)
}

const MAP_ANNO = /@(Get|Post|Put|Delete|Patch|Request)Mapping\b/g

function indexFile(path: string): CFile | null {
  let st
  try { st = statSync(path) } catch { return null }
  const old = files.get(path)
  if (old && old.mtime === st.mtimeMs) return old
  const f: CFile = { mtime: st.mtimeMs, eps: [] }
  files.set(path, f)
  if (st.size > 2_000_000) return f
  let raw: string
  try { raw = readFileSync(path, 'utf8') } catch { return f }
  if (!/@(Rest)?Controller\b/.test(raw)) return f
  const src = blankComments(raw)
  const project = projectOf(path)
  const lineAt = (i: number) => { let n = 1; for (let k = 0; k < i; k++) if (src.charCodeAt(k) === 10) n++; return n }
  const cm = /\b(?:class|object)\s+(\w+)/.exec(src)
  if (!cm) return f
  const cls = cm[1]
  // 클래스 쪽 @RequestMapping
  let bases = ['']
  const head = src.slice(0, cm.index)
  const hm = /@RequestMapping\s*\(/.exec(head)
  if (hm) { const o = hm.index + hm[0].length - 1; const vs = annoValues(head.slice(o + 1, matchClose(head, o))); if (vs.length) bases = vs }
  const isRest = /@RestController\b/.test(head)
  MAP_ANNO.lastIndex = cm.index
  let m: RegExpExecArray | null
  while ((m = MAP_ANNO.exec(src))) {
    const kind = m[1]
    let k = m.index + m[0].length
    let args = ''
    while (src[k] === ' ' || src[k] === '\t') k++
    if (src[k] === '(') { const e = matchClose(src, k); args = src.slice(k + 1, e); k = e + 1 }
    // 메서드 머리: 다음 이름( … ) - Java: 타입 이름(, Kotlin: fun 이름(
    const rest = src.slice(k, k + 3000)
    const sig = /(?:\bfun\s+(\w+)\s*\(|([\w<>\[\]?,. ]+)\s+(\w+)\s*\()/.exec(rest.replace(/@\w+(?:\.\w+)*(\s*\((?:[^()]|\([^()]*\))*\))?/g, (x) => ' '.repeat(x.length)))
    if (!sig) continue
    const fn = sig[1] || sig[3]
    const po = k + sig.index + sig[0].length - 1
    const pc = matchClose(src, po)
    if (pc < 0) continue
    const plist = src.slice(po + 1, pc)
    const bo = src.indexOf('{', pc)
    const nextAnno = src.slice(pc, bo < 0 ? pc + 1 : bo)
    const body = bo >= 0 && !/;/.test(nextAnno) ? src.slice(bo, Math.max(bo, matchClose(src, bo))) : ''
    let methods: string[]
    if (kind !== 'Request') methods = [kind.toUpperCase()]
    else {
      const mm = annoAttr(args, 'method')
      methods = mm ? [...mm.matchAll(/RequestMethod\.(\w+)/g)].map((x) => x[1]) : []
      if (!methods.length) methods = ['GET']   // 메서드 없는 @RequestMapping 은 모두 받음 - 기본 GET 으로 보여 줌(바꿀 수 있음)
    }
    let paths = annoValues(args)
    if (!paths.length) paths = ['']
    const consumes = annoAttr(args, 'consumes') || ''
    const params: Param[] = []
    let bodyStr = '', bodyType = '', form = false
    for (const p of splitTop(plist)) {
      if (!p) continue
      const annos = [...p.matchAll(/@(\w+)(?:\s*\(((?:[^()]|\([^()]*\))*)\))?/g)]
      const bare = p.replace(/@\w+(?:\s*\((?:[^()]|\([^()]*\))*\))?/g, ' ').replace(/\bfinal\b/g, ' ').replace(/\s+/g, ' ').trim()
      let type = '', name = ''
      const kt = /^(\w+)\s*:\s*(.+)$/.exec(bare)
      if (kt) { name = kt[1]; type = kt[2].trim() } else { const jm = /^([\s\S]+?)\s+(\w+)$/.exec(bare); if (!jm) continue; type = jm[1].trim(); name = jm[2] }
      const a = (n: string) => annos.find((x) => x[1] === n)
      const req = (x: RegExpMatchArray) => !/required\s*=\s*false/.test(x[2] || '') && !/defaultValue/.test(x[2] || '')
      const nm = (x: RegExpMatchArray) => annoValues(x[2] || '', ['value', 'name'])[0] || name
      if (a('AuthenticationPrincipal') || a('SessionAttribute') || a('RequestAttribute') || a('CookieValue')) continue
      if (a('PathVariable')) { params.push({ name: nm(a('PathVariable')!), in: 'path', type, required: true }); continue }
      if (a('RequestHeader')) { const x = a('RequestHeader')!; params.push({ name: nm(x), in: 'header', type, required: req(x) }); continue }
      if (a('RequestPart') || /MultipartFile/.test(type)) { const x = a('RequestPart') || a('RequestParam'); params.push({ name: x ? nm(x) : name, in: 'file', type, required: false }); continue }
      if (a('RequestBody')) { bodyType = type; bodyStr = bodyTemplate(type, name, body, project); continue }
      if (a('RequestParam')) {
        const x = a('RequestParam')!
        if (/^\w*Map\b/.test(type)) { for (const kk of Object.keys(JSON.parse(bodyTemplate('Map', name, body, project)))) params.push({ name: kk, in: 'query', type: 'String', required: false }); continue }
        const dv = annoAttr(x[2] || '', 'defaultValue')
        params.push({ name: nm(x), in: 'query', type, required: req(x), ...(dv ? { def: strs(dv)[0] ?? '' } : {}) }); continue
      }
      if (SKIP_TYPES.test(type)) continue
      if (SIMPLE.test(type.replace(/\?$/, ''))) { params.push({ name, in: 'query', type, required: false }); continue }
      // @ModelAttribute 또는 표시 없는 객체 → 필드가 쿼리/폼 파라미터
      if (/^(Map|HashMap)\b/.test(type)) { for (const kk of Object.keys(JSON.parse(bodyTemplate(type, name, body, project)))) params.push({ name: kk, in: 'query', type: 'String', required: false }); continue }
      for (const [fname, ftype] of dtoFields(type, project)) if (!params.some((q) => q.name === fname)) params.push({ name: fname, in: 'query', type: ftype, required: false })
    }
    if (!bodyType && /FORM_URLENCODED|MULTIPART/.test(consumes)) form = true
    const line = lineAt(m.index)
    for (const b of bases) for (const p of paths) for (const meth of methods) {
      let full = joinPath(b, p)
      if (!isRest && !full) full = '/'
      const ep: Endpoint = { key: `${path}#${line}#${meth}#${full}`, method: meth, path: full, project, file: path, line, cls, fn, params, body: bodyStr, bodyType, form }
      if (!bodyType && meth !== 'GET' && meth !== 'DELETE' && params.some((q) => q.in === 'query')) ep.form = true
      f.eps.push(ep)
    }
    MAP_ANNO.lastIndex = Math.max(MAP_ANNO.lastIndex, pc)
  }
  return f
}

export function listEndpoints(fresh: boolean): Endpoint[] {
  if (listCache && !fresh && Date.now() - listCache.at < 60_000) return listCache.eps
  const eps: Endpoint[] = []
  const seen = new Set<string>()
  for (const [name, paths] of sources()) {
    if (!CTRL_NAME.test(name)) continue
    for (const p of paths) {
      if (!p.includes(`${sep}src${sep}`)) continue
      seen.add(p)
      const f = indexFile(p)
      if (f) eps.push(...f.eps)
    }
  }
  for (const p of [...files.keys()]) if (!seen.has(p)) files.delete(p)
  listCache = { at: Date.now(), eps }
  return eps
}
export function findEndpoint(key: string): Endpoint | null {
  const path = key.split('#')[0]
  const f = indexFile(path)
  return f?.eps.find((e) => e.key === key) || null
}

// ── 서버 주소 추정: application*.properties·yml 의 server.port·context-path, IDE Tomcat 의 server.xml·컨텍스트 ──
const safeDir = (p: string) => { try { return readdirSync(p) } catch { return [] as string[] } }
const safeRead = (p: string) => { try { return readFileSync(p, 'utf8') } catch { return '' } }
export function baseUrls(roots: string[], project: string): string[] {
  const out: string[] = []
  const add = (u: string) => { if (!out.includes(u)) out.push(u) }
  // IDE Tomcat
  const h = homedir()
  const caches = platform() === 'darwin' ? [join(h, 'Library/Caches/JetBrains')] : platform() === 'win32' ? [join(process.env.LOCALAPPDATA || join(h, 'AppData/Local'), 'JetBrains')] : [join(h, '.cache/JetBrains')]
  for (const c of caches) for (const ide of safeDir(c)) for (const id of safeDir(join(c, ide, 'tomcat'))) {
    const base = join(c, ide, 'tomcat', id)
    const ctxDir = join(base, 'conf/Catalina/localhost')
    for (const x of safeDir(ctxDir)) {
      if (!x.endsWith('.xml')) continue
      const m = /docBase="([^"]+)"/.exec(safeRead(join(ctxDir, x)))
      if (!m || projectOf(m[1]) !== project) continue
      const port = /<Connector[^>]*\bport="(\d+)"[^>]*protocol="HTTP/i.exec(safeRead(join(base, 'conf/server.xml')))?.[1] || /<Connector[^>]*\bport="(\d+)"/.exec(safeRead(join(base, 'conf/server.xml')))?.[1] || '8080'
      const ctx = x === 'ROOT.xml' ? '' : '/' + basename(x, '.xml').replace(/#/g, '/')
      add(`http://localhost:${port}${ctx}`)
    }
  }
  // Spring Boot 설정
  for (const r of roots) {
    const pr = join(r, project)
    const walk = (d: string, depth: number) => {
      for (const n of safeDir(d)) {
        if (n.startsWith('.') || ['node_modules', 'target', 'build', 'out', 'dist'].includes(n)) continue
        const p = join(d, n)
        if (/^application(-(local|dev))?\.(properties|ya?ml)$/.test(n)) {
          const t = safeRead(p)
          const port = /server\.port\s*[=:]\s*(\d+)/.exec(t)?.[1] || /^server:\s*\n(?:\s+.*\n)*?\s+port:\s*(\d+)/m.exec(t)?.[1]
          const ctx = /server\.servlet\.context-path\s*[=:]\s*(\S+)/.exec(t)?.[1] || /context-path:\s*(\S+)/.exec(t)?.[1] || ''
          if (port && port !== '443') add(`http://localhost:${port}${ctx === '/' ? '' : ctx.replace(/\/$/, '')}`)
          continue
        }
        if (depth < 6) { try { if (statSync(p).isDirectory()) walk(p, depth + 1) } catch { /* */ } }
      }
    }
    if (project) walk(pr, 0)
  }
  add('http://localhost:8080')
  return out
}

// ── 보내기 ──
const jar = new Map<string, Map<string, string>>()
export function cookies(origin: string): number { return jar.get(origin)?.size || 0 }
export function clearCookies(origin: string): void { jar.delete(origin) }
export function loadJar(origin: string, v: Record<string, string> | null): void { if (v && !jar.has(origin)) jar.set(origin, new Map(Object.entries(v))) }
export function jarOf(origin: string): Record<string, string> { return Object.fromEntries(jar.get(origin) || []) }

const LOCAL = /^(localhost|127\.\d+\.\d+\.\d+|\[::1\]|::1|0\.0\.0\.0|[\w-]+\.localhost)$/i
export function hostAllowed(url: URL, devHosts: string[]): boolean {
  return LOCAL.test(url.hostname) || devHosts.map((h) => h.toLowerCase()).includes(url.hostname.toLowerCase())
}

/** 업로드할 파일 확인: 있는 일반 파일, 비밀 파일 아님, 50MB 이하 */
export function uploadFile(raw: string): { path: string; size: number } {
  const p = String(raw || '').trim().replace(/^["']|["']$/g, '').replace(/^~(?=$|\/)/, homedir())
  if (!p.startsWith('/') && !/^[A-Za-z]:[\\/]/.test(p)) throw new Error(`파일 경로는 전체 경로로 (/ 또는 ~ 로 시작): ${raw}`)
  if (SECRET.test(p)) throw new Error('열쇠·비밀 파일은 보내지 않습니다')
  let st
  try { st = statSync(p) } catch { throw new Error(`파일이 없습니다: ${p}`) }
  if (!st.isFile()) throw new Error(`일반 파일이 아닙니다: ${p}`)
  if (st.size > 50 * 1024 * 1024) throw new Error(`50MB 넘는 파일은 보내지 않습니다: ${basename(p)}`)
  return { path: p, size: st.size }
}

export async function send(o: { url: string; method: string; headers: Record<string, string>; body?: string; form?: Record<string, string>; files?: Record<string, string> }): Promise<{ status: number; statusText: string; ms: number; headers: Record<string, string>; body: string; json: boolean; size: number; cut: boolean; location?: string }> {
  const u = new URL(o.url)
  const origin = u.origin
  const h: Record<string, string> = { ...o.headers }
  let payload: string | FormData | undefined = o.body
  if (o.files && Object.keys(o.files).length) {   // multipart: 폼 값 + 파일(경계는 fetch 가 정하므로 Content-Type 은 지움)
    const fd = new FormData()
    for (const [k, v] of Object.entries(o.form || {})) fd.append(k, v)
    for (const [k, raw] of Object.entries(o.files)) { const f = uploadFile(raw); fd.append(k, new Blob([readFileSync(f.path)]), basename(f.path)) }
    for (const k of Object.keys(h)) if (k.toLowerCase() === 'content-type') delete h[k]
    payload = fd
  }
  const c = jar.get(origin)
  if (c?.size && !Object.keys(h).some((k) => k.toLowerCase() === 'cookie')) h.Cookie = [...c].map(([k, v]) => `${k}=${v}`).join('; ')
  const ac = new AbortController()
  const t = setTimeout(() => ac.abort(), 60_000)
  const t0 = Date.now()
  let r: Response
  try { r = await fetch(u, { method: o.method, headers: h, body: o.method === 'GET' || o.method === 'HEAD' ? undefined : payload, redirect: 'manual', signal: ac.signal }) }
  catch (e) { clearTimeout(t); throw new Error(ac.signal.aborted ? '60초 안에 답이 없음' : `연결 실패 - 서버가 켜져 있나요? (${(e as any)?.cause?.code || (e as Error).message})`) }
  // 본문도 같은 60초 안에, 최대 2MB 까지만 읽는다(스트리밍·큰 다운로드가 워커를 붙잡거나 메모리를 다 쓰지 않게)
  const MAX_BODY = 2_000_000
  const chunks: Buffer[] = []
  let got = 0, over = false
  try {
    if (r.body) {
      const rd = r.body.getReader()
      for (;;) {
        const { done, value } = await rd.read()
        if (done) break
        chunks.push(Buffer.from(value)); got += value.length
        if (got > MAX_BODY) { over = true; await rd.cancel().catch(() => {}); break }
      }
    }
  } catch (e) {
    if (!ac.signal.aborted) throw new Error('응답 본문을 읽지 못함: ' + (e as Error).message)
    over = true                                   // 60초가 지나 끊김: 받은 데까지만 보여 준다
  } finally { clearTimeout(t) }
  const sc = (r.headers as any).getSetCookie?.() as string[] | undefined
  for (const line of sc || []) {
    const m = /^\s*([^=;\s]+)=([^;]*)/.exec(line)
    if (!m) continue
    if (!jar.has(origin)) jar.set(origin, new Map())
    if (/max-age=0|expires=Thu, 01 Jan 1970/i.test(line)) jar.get(origin)!.delete(m[1]); else jar.get(origin)!.set(m[1], m[2])
  }
  const buf = Buffer.concat(chunks)
  const ms = Date.now() - t0
  const ct = r.headers.get('content-type') || ''
  const LIMIT = 400_000
  const textual = /json|text|xml|javascript|html|csv/.test(ct) || !ct
  let body = textual ? buf.subarray(0, LIMIT).toString('utf8') : `<${ct || '바이너리'} ${buf.length.toLocaleString()}바이트>`
  let json = false
  if (/json/.test(ct) && buf.length <= LIMIT) { try { body = JSON.stringify(JSON.parse(body), null, 2); json = true } catch { /* */ } }
  const headers: Record<string, string> = {}
  r.headers.forEach((v, k) => { headers[k] = k === 'set-cookie' ? '(저장함)' : v })
  return { status: r.status, statusText: r.statusText, ms, headers, body, json, size: buf.length, cut: textual && (buf.length > LIMIT || over), ...(over ? { partial: true } : {}), ...(r.headers.get('location') ? { location: r.headers.get('location')! } : {}) }
}
