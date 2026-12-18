// 로그 보기(워커 쪽): 로그 파일 찾기, 항목으로 나누기(여러 줄 스택트레이스 묶기), 에러 모음,
// 스택트레이스 줄 → 프로젝트 소스 파일, 로그 속 SQL·매퍼 문장 찾기.
// 읽을 수 있는 파일은 여기서 찾은 목록에 든 것뿐이다(패널이 아무 경로나 못 읽게).
import { homedir, platform } from 'node:os'
import { closeSync, openSync, readFileSync, readSync, readdirSync, statSync } from 'node:fs'
import { basename, dirname, join, sep } from 'node:path'
import { gunzipSync } from 'node:zlib'

export interface LogFile { path: string; name: string; project: string; group: string; size: number; mtime: number; access: boolean; custom?: string }
export interface Entry { i: number; line: number; ts: string; level: string; thread: string; logger: string; msg: string; n: number; ex: string }
interface Parsed { path: string; size: number; mtime: number; start: number; end: number; cut: boolean; access: boolean; entries: Entry[]; lines: string[]; starts: number[]; tail: string }

const TAIL_BYTES = 16 * 1024 * 1024     // 큰 파일은 끝 16MB 만
const GZ_MAX = 64 * 1024 * 1024
const SKIP_DIR = new Set(['node_modules', 'target', 'build', 'out', '.git', '.idea', '.gradle', 'dist', 'bin', 'classes', 'generated', '.svn'])
const LOG_EXT = /\.(log|out|txt)(\.\d+)?(\.gz)?$|\.log\.\d{4}-\d{2}-\d{2}(\.gz)?$/i
const ANSI = /\x1b\[[0-9;]*[A-Za-z]/g

let ROOTS: string[] = []
let EXTRA: string[] = []
export function setLogRoots(roots: string[], extra: string[]): void { ROOTS = roots; EXTRA = extra; filesCache = null; srcIndex = null }

const safeStat = (p: string) => { try { return statSync(p) } catch { return null } }
const safeDir = (p: string) => { try { return readdirSync(p) } catch { return [] as string[] } }

/** 경로가 프로젝트 폴더 중 어디에 속하는지 → 프로젝트 이름(폴더 바로 아래 이름) */
export function projectOf(p: string): string {
  for (const r of ROOTS) {
    const base = r.endsWith(sep) ? r : r + sep
    if (p.startsWith(base)) return p.slice(base.length).split(sep)[0] || ''
  }
  return ''
}

function logsIn(dir: string, project: string, group: string, out: Map<string, LogFile>, depth = 0): void {
  for (const n of safeDir(dir)) {
    const p = join(dir, n)
    const st = safeStat(p)
    if (!st) continue
    if (st.isDirectory()) { if (depth < 1 && !n.startsWith('.')) logsIn(p, project, group, out, depth + 1); continue }
    if (!st.isFile() || !st.size || !LOG_EXT.test(n)) continue
    if (/^(host-)?manager\./.test(n)) continue
    out.set(p, { path: p, name: n, project, group, size: st.size, mtime: st.mtimeMs, access: /access[_.-]?log/i.test(n) })
  }
}

/** IntelliJ 가 띄운 Tomcat 의 작업 폴더(CATALINA_BASE) 들 - conf 의 docBase 로 어느 프로젝트인지 안다 */
function ideTomcats(): { base: string; project: string }[] {
  const h = homedir()
  const caches = platform() === 'darwin' ? [join(h, 'Library/Caches/JetBrains')]
    : platform() === 'win32' ? [join(process.env.LOCALAPPDATA || join(h, 'AppData/Local'), 'JetBrains')]
    : [join(h, '.cache/JetBrains')]
  const out: { base: string; project: string }[] = []
  for (const c of caches) for (const ide of safeDir(c)) {
    const t = join(c, ide, 'tomcat')
    for (const id of safeDir(t)) {
      const base = join(t, id)
      let project = ''
      const ctx = join(base, 'conf/Catalina/localhost')
      for (const x of safeDir(ctx)) {
        if (!x.endsWith('.xml')) continue
        try { const m = /docBase="([^"]+)"/.exec(readFileSync(join(ctx, x), 'utf8')); if (m && (project = projectOf(m[1]))) break } catch { /* */ }
      }
      out.push({ base, project })
    }
  }
  return out
}

let filesCache: { at: number; list: LogFile[] } | null = null
export function listLogs(fresh = false): LogFile[] {
  if (filesCache && !fresh && Date.now() - filesCache.at < 10_000) return filesCache.list
  const out = new Map<string, LogFile>()
  // 1) IDE Tomcat
  for (const t of ideTomcats()) logsIn(join(t.base, 'logs'), t.project, t.project ? `${t.project} · IDE Tomcat` : 'IDE Tomcat', out)
  // 2) 프로젝트 안 logs 폴더(Spring Boot 는 실행 폴더에 logs/ 를 만든다) - 프로젝트/logs, 프로젝트/모듈/logs
  for (const r of ROOTS) for (const proj of safeDir(r)) {
    if (proj.startsWith('.')) continue
    const pr = join(r, proj)
    if (!safeStat(pr)?.isDirectory()) continue
    for (const d of ['logs', 'log']) logsIn(join(pr, d), proj, proj, out)
    for (const m of safeDir(pr)) {
      if (m.startsWith('.') || SKIP_DIR.has(m)) continue
      for (const d of ['logs', 'log']) { const p = join(pr, m, d); if (safeStat(p)?.isDirectory()) logsIn(p, proj, `${proj}/${m}`, out) }
    }
  }
  // 3) 집 폴더·바탕화면에 풀어 둔 Tomcat (apache-tomcat-x.y.z/logs)
  const h = homedir()
  for (const d of [h, join(h, 'Desktop'), join(h, 'Downloads'), join(h, 'opt'), join(h, 'tools')]) for (const n of safeDir(d)) {
    if (/tomcat/i.test(n) && safeStat(join(d, n, 'logs'))?.isDirectory()) logsIn(join(d, n, 'logs'), '', n, out)
  }
  // 4) 설정에서 더한 폴더·파일
  for (const e of EXTRA) {
    const p = e.replace(/^~(?=$|\/)/, h)
    const st = safeStat(p)
    if (st?.isDirectory()) {
      const m = new Map<string, LogFile>()
      logsIn(p, projectOf(p), `직접 추가 · ${basename(p)}/`, m)
      for (const [k, f] of m) out.set(k, { ...f, custom: e })
    } else if (st?.isFile()) out.set(p, { path: p, name: basename(p), project: projectOf(p), group: '직접 추가', size: st.size, mtime: st.mtimeMs, access: /access[_.-]?log/i.test(p), custom: e })
  }
  const list = [...out.values()].sort((a, b) => b.mtime - a.mtime)
  filesCache = { at: Date.now(), list }
  return list
}

/** 사용자가 고르거나 적은 경로 확인: 있는지, 비밀 파일·바이너리가 아닌지 */
export const SECRET = /\/(\.ssh|\.gnupg|\.aws|\.kube|\.docker|Keychains|\.password-store)(\/|$)|\/(id_[a-z0-9]+|\.env[^/]*|.*\.(pem|key|p12|pfx|jks|keystore|kdbx))$/i
export function checkPath(raw: string): { ok: true; path: string; dir: boolean } | { ok: false; error: string } {
  let p = String(raw || '').trim().replace(/^["']|["']$/g, '').replace(/^~(?=$|\/)/, homedir())
  if (p.startsWith('file://')) p = decodeURIComponent(p.slice(7))
  if (!p.startsWith('/') && !/^[A-Za-z]:[\\/]/.test(p)) return { ok: false, error: '전체 경로로 적어 주세요 (/ 또는 ~ 로 시작)' }
  p = p.replace(/\/+$/, '') || '/'
  if (SECRET.test(p)) return { ok: false, error: '열쇠·비밀 파일은 열지 않습니다' }
  const st = safeStat(p)
  if (!st) return { ok: false, error: '그런 파일·폴더가 없습니다' }
  if (st.isDirectory()) return { ok: true, path: p, dir: true }
  if (!st.isFile()) return { ok: false, error: '일반 파일이 아닙니다' }
  if (!p.endsWith('.gz')) {
    const buf = Buffer.alloc(Math.min(4096, st.size))
    const fd = openSync(p, 'r')
    try { readSync(fd, buf, 0, buf.length, 0) } finally { closeSync(fd) }
    if (buf.includes(0)) return { ok: false, error: '글자 파일(로그)이 아닌 것 같습니다' }
  }
  return { ok: true, path: p, dir: false }
}

export function allowed(path: string): LogFile | null {
  return listLogs().find((f) => f.path === path) || listLogs(true).find((f) => f.path === path) || null
}

// ── 항목 나누기 ──
const HEAD = /^\[?(\d{4}-\d{2}-\d{2}[T ]\d{2}:\d{2}:\d{2}(?:[.,]\d{1,9})?(?:Z|[+-]\d{2}:?\d{2})?|\d{2}-[A-Za-z]{3}-\d{4} \d{2}:\d{2}:\d{2}(?:[.,]\d+)?|\d{2}:\d{2}:\d{2}[.,]\d{3})\]?\s*/
const LEVEL = /\b(TRACE|DEBUG|INFO|WARN(?:ING)?|ERROR|FATAL|SEVERE|FINE(?:R|ST)?|CONFIG|NOTICE)\b/
const ACCESS = /^\S+ \S+ \S+ \[([^\]]+)\] "([^"]*)" (\d{3}) (\S+)/
const EXC = /^(?:Caused by: |Suppressed: )?((?:[a-zA-Z_$][\w$]*\.)+[A-Z][\w$]*(?:Exception|Error|Throwable|Fault))(?::\s?(.*))?$/

function normLevel(l: string): string {
  if (l === 'SEVERE' || l === 'FATAL') return 'ERROR'
  if (l === 'WARNING') return 'WARN'
  if (l.startsWith('FINE') || l === 'CONFIG') return 'DEBUG'
  if (l === 'NOTICE') return 'INFO'
  return l
}

function headOf(line: string, i: number, access: boolean): Entry | null {
  if (access) {
    const m = ACCESS.exec(line)
    if (!m) return null
    const st = +m[3]
    return { i: 0, line: i + 1, ts: m[1], level: st >= 500 ? 'ERROR' : st >= 400 ? 'WARN' : 'INFO', thread: '', logger: m[3], msg: m[2], n: 1, ex: '' }
  }
  const h = HEAD.exec(line)
  if (!h) return null
  let rest = line.slice(h[0].length)
  let level = ''
  const lm = LEVEL.exec(rest.slice(0, 60))
  if (lm) { level = normLevel(lm[1]); rest = rest.slice(0, lm.index) + rest.slice(lm.index + lm[0].length) }
  let thread = ''
  // Spring Boot: "12345 --- [app] [main] o.s.Foo : msg" / log4j: "[main] Foo: msg"
  rest = rest.replace(/^\s*\d+\s+---\s+/, '')
  for (let k = 0; k < 2; k++) {
    const tm = /^\s*\[([^\]]{0,80})\]\s*/.exec(rest)
    if (!tm) break
    thread = tm[1]; rest = rest.slice(tm[0].length)
  }
  let logger = '', msg = rest.trim()
  const sm = /^([\w.$-]+(?:\[[^\]]*\])?)\s*(?::| - )\s?([\s\S]*)$/.exec(msg)
  if (sm && sm[1].length < 120) { logger = sm[1]; msg = sm[2] }
  else { const tm = /^((?:[\w$]+\.){2,}[\w$]+)\s+([\s\S]*)$/.exec(msg); if (tm) { logger = tm[1]; msg = tm[2] } }   // Tomcat JULI: 클래스.메서드 메시지
  const xm = EXC.exec(msg.trim())
  return { i: 0, line: i + 1, ts: h[1], level, thread, logger, msg: msg.slice(0, 400), n: 1, ex: xm ? xm[1] : '' }
}

function parseLines(lines: string[], base: number, access: boolean, into: Entry[], starts: number[]): void {
  for (let k = 0; k < lines.length; k++) {
    const line = lines[k]
    const e = headOf(line, base + k, access)
    if (e) { e.i = into.length; into.push(e); starts.push(base + k); continue }
    if (!into.length) {   // 첫 머리 전의 줄들
      if (!line.trim()) continue
      into.push({ i: 0, line: base + k + 1, ts: '', level: '', thread: '', logger: '', msg: line.slice(0, 400), n: 1, ex: '' }); starts.push(base + k); continue
    }
    const cur = into[into.length - 1]
    cur.n++
    if (!cur.ex) { const m = EXC.exec(line.trim()); if (m) cur.ex = m[1] }
    else if (/^Caused by: /.test(line)) { const m = EXC.exec(line.trim()); if (m) cur.ex = m[1] }   // 근본 원인 쪽으로
  }
}

function readText(f: LogFile, from: number): { text: string; start: number; cut: boolean } {
  if (f.path.endsWith('.gz')) {
    const buf = gunzipSync(readFileSync(f.path), { maxOutputLength: GZ_MAX })
    return { text: buf.toString('utf8'), start: 0, cut: false }
  }
  const start = Math.max(from, f.size - TAIL_BYTES)
  const len = f.size - start
  const buf = Buffer.alloc(len)
  const fd = openSync(f.path, 'r')
  try { readSync(fd, buf, 0, len, start) } finally { closeSync(fd) }
  let text = buf.toString('utf8')
  let cut = false
  if (start > 0 && from === 0) { const nl = text.indexOf('\n'); text = text.slice(nl + 1); cut = true }   // 잘린 첫 줄 버림
  return { text, start, cut }
}

const parsedCache = new Map<string, Parsed>()

/** 파일을 항목으로. 늘어나기만 했으면 늘어난 부분만 더 읽는다(따라가기) */
export function parse(path: string): Parsed {
  const f = allowed(path)
  if (!f) throw new Error('목록에 없는 파일입니다 - 로그 목록을 새로고침해 주세요')
  const st = safeStat(path)
  if (!st) throw new Error('파일이 없어졌습니다')
  f.size = st.size; f.mtime = st.mtimeMs
  const old = parsedCache.get(path)
  if (old && old.size === st.size && old.mtime === st.mtimeMs) return old
  if (old && !path.endsWith('.gz') && st.size > old.size && st.size - old.size < TAIL_BYTES) {
    const { text } = readText(f, old.size)
    const chunk = old.tail + text
    const parts = chunk.split('\n')
    const tail = parts.pop() ?? ''
    const lines = parts.map((l) => l.replace(ANSI, '').replace(/\r$/, ''))
    parseLines(lines, old.lines.length, old.access, old.entries, old.starts)
    for (const l of lines) old.lines.push(l)
    old.tail = tail; old.size = st.size; old.mtime = st.mtimeMs; old.end = st.size
    return old
  }
  const { text, start, cut } = readText(f, 0)
  const parts = text.split('\n')
  const tail = path.endsWith('.gz') ? '' : (parts.pop() ?? '')
  const lines = parts.map((l) => l.replace(ANSI, '').replace(/\r$/, ''))
  if (path.endsWith('.gz') && tail === '' && lines.length && lines[lines.length - 1] === '') lines.pop()
  const entries: Entry[] = [], starts: number[] = []
  parseLines(lines, 0, f.access, entries, starts)
  const p: Parsed = { path, size: st.size, mtime: st.mtimeMs, start, end: st.size, cut, access: f.access, entries, lines, starts, tail }
  parsedCache.set(path, p)
  if (parsedCache.size > 4) parsedCache.delete(parsedCache.keys().next().value as string)
  return p
}

// ── 에러 모음: 같은 예외 + 같은 첫 앱 코드 줄이면 한 묶음 ──
const LIB = /^(java|javax|jakarta|jdk|sun|com\.sun|org\.springframework|org\.apache|org\.mybatis|org\.hibernate|com\.zaxxer|org\.mariadb|com\.mysql|oracle|org\.postgresql|com\.microsoft|cubrid|io\.netty|reactor|kotlin|scala|com\.fasterxml|org\.aspectj|net\.sf|org\.eclipse|ch\.qos|org\.slf4j|lombok|org\.junit|com\.google|io\.micrometer|org\.thymeleaf|net\.bytebuddy|org\.quartz|freemarker|org\.jboss|com\.ibm|org\.bgee|org\.lazyluke|net\.sourceforge|jdk\.proxy\d*|com\.p6spy|org\.owasp|io\.undertow|org\.glassfish|tomcat|org\.codehaus|feign|io\.github|okhttp3|retrofit2)\.|\$Proxy|\$\$|CGLIB|ByteBuddy|\.reflect\.|^<generated>/
const FRAME = /^\s*at\s+(?:[\w.$-]+\/)*((?:[\w$]+\.)+)([\w$<>]+)\(([^)]*)\)/

export interface Frame { cls: string; method: string; file: string; line: number; app: boolean; text: string }
function frameOf(line: string): Frame | null {
  const m = FRAME.exec(line)
  if (!m) return null
  const cls = m[1].slice(0, -1), method = m[2]
  const fm = /^([\w$]+\.(?:java|kt|groovy|scala)):(\d+)$/.exec(m[3])
  return { cls, method, file: fm ? fm[1] : '', line: fm ? +fm[2] : 0, app: !LIB.test(cls) && !!fm, text: line.trim() }
}

function entryLines(p: Parsed, e: Entry): string[] {
  const s = p.starts[e.i]
  return p.lines.slice(s, s + Math.min(e.n, 3000))
}

export function groups(p: Parsed): { key: string; ex: string; where: string; msg: string; count: number; last: number; first: number; level: string }[] {
  const g = new Map<string, { key: string; ex: string; where: string; msg: string; count: number; last: number; first: number; level: string }>()
  for (const e of p.entries) {
    if (e.level !== 'ERROR' && !e.ex) continue
    let where = ''
    if (e.ex) {
      const ls = entryLines(p, e)
      for (const l of ls) { const f = frameOf(l); if (f?.app) { where = `${f.cls.split('.').pop()}.${f.method}:${f.line}`; break } }
    }
    const norm = where ? '' : e.msg.replace(/\d+/g, '#').replace(/'[^']*'|"[^"]*"/g, '…').slice(0, 120)
    const key = `${e.ex}|${where}|${where ? '' : e.logger}|${norm}`
    const x = g.get(key)
    if (x) { x.count++; x.last = e.i; if (e.level === 'ERROR') x.level = 'ERROR' }
    else g.set(key, { key, ex: e.ex, where, msg: e.msg, count: 1, last: e.i, first: e.i, level: e.level })
  }
  return [...g.values()].sort((a, b) => b.last - a.last)
}

// ── 스택트레이스 줄 → 소스 파일 ──
let srcIndex: { at: number; byName: Map<string, string[]> } | null = null
export function sources(): Map<string, string[]> {
  if (srcIndex && Date.now() - srcIndex.at < 300_000) return srcIndex.byName
  const byName = new Map<string, string[]>()
  const walk = (d: string, depth: number) => {
    if (depth > 18) return
    for (const n of safeDir(d)) {
      if (n.startsWith('.') || SKIP_DIR.has(n)) continue
      const p = join(d, n)
      if (/\.(java|kt|groovy|scala)$/.test(n)) { const a = byName.get(n); if (a) a.push(p); else byName.set(n, [p]); continue }
      if (n.includes('.')) continue   // 폴더 이름엔 점이 거의 없다 - 파일 stat 을 아낀다
      if (safeStat(p)?.isDirectory()) walk(p, depth + 1)
    }
  }
  for (const r of ROOTS) walk(r, 0)
  srcIndex = { at: Date.now(), byName }
  return byName
}

export function resolveFrame(f: Frame, project: string): string {
  if (!f.file) return ''
  const pkg = f.cls.replace(/\$.*$/, '').split('.').slice(0, -1).join('/')
  const rel = (pkg ? pkg + '/' : '') + f.file
  const cands = (sources().get(f.file) || []).filter((p) => p.split(sep).join('/').endsWith('/' + rel))
  if (!cands.length) return ''
  return cands.find((p) => projectOf(p) === project) || cands.find((p) => p.includes(`${sep}src${sep}main${sep}`)) || cands[0]
}

export function inRoots(p: string): boolean { return !!projectOf(p) && !p.includes(`${sep}..${sep}`) }

// ── 항목 하나 자세히 ──
export function detail(path: string, i: number, project: string) {
  const p = parse(path)
  const e = p.entries[i]
  if (!e) return null
  const ls = entryLines(p, e)
  let text = ls.join('\n')
  const cut = text.length > 200_000
  if (cut) text = text.slice(0, 200_000)
  const frames: (Frame & { path: string })[] = []
  let seen = 0
  for (const l of ls) {
    const f = frameOf(l)
    if (!f) continue
    if (++seen > 400) break
    frames.push({ ...f, path: f.app ? resolveFrame(f, project) : '' })
  }
  // MyBatis 오류: 어느 문장인지, 실행한 SQL
  let mapper = '', sql = ''
  const mm = /### The error may involve ([\w.$]+)\.([\w$]+?)(?:-Inline)?\s*$/m.exec(text) || /Mapped Statements collection does not contain value for ([\w.$]+)\.([\w$]+)/.exec(text)
  if (mm) mapper = `${mm[1]}.${mm[2]}`
  const sm = /^### SQL: ([\s\S]*?)\s*$/m.exec(text)
  if (sm) sql = sm[1]
  else if (/jdbc\.sql(only|timing)/.test(e.logger) || /^\d+\.\s/.test(e.msg)) {
    sql = text.slice(text.indexOf(e.msg)).replace(/^\d+\.\s*/, '').replace(/\s*\{executed in \d+ msec\}\s*$/, '')
  } else {
    const q = /(?:^|\n|:\s)((?:SELECT|INSERT|UPDATE|DELETE|WITH|MERGE)\b[\s\S]*?)(?=\n\s*at |\n### |\n\S+Exception|$)/i.exec(text)
    if (q && /\b(FROM|INTO|SET|VALUES)\b/i.test(q[1])) sql = q[1]
  }
  sql = sql.replace(/\s+$/, '')
  if (sql.length > 50_000) sql = sql.slice(0, 50_000)
  return { entry: e, text, cut, frames, mapper, sql }
}

/** 목록 응답: 거른 뒤 최신 limit 개(오래된 것 → 최신 순서), 단계별 개수 */
export function view(path: string, opt: { levels?: string[]; q?: string; limit?: number; after?: number }) {
  const p = parse(path)
  const counts: Record<string, number> = {}
  for (const e of p.entries) counts[e.level || '-'] = (counts[e.level || '-'] || 0) + 1
  const lv = opt.levels?.length ? new Set(opt.levels) : null
  const words = String(opt.q || '').toLowerCase().split(/\s+/).filter(Boolean)
  const limit = Math.min(Math.max(opt.limit || 500, 50), 1500)
  const hit: Entry[] = []
  for (let k = p.entries.length - 1; k >= 0 && hit.length < limit; k--) {
    const e = p.entries[k]
    if (opt.after !== undefined && e.i <= opt.after) break
    if (lv && !lv.has(e.level || '-')) continue
    if (words.length) {
      const hay = (words.some((w) => w.length > 2) && e.n > 1 ? entryLines(p, e).join('\n') : `${e.logger} ${e.thread} ${e.msg} ${e.ex}`).toLowerCase()
      if (!words.every((w) => hay.includes(w))) continue
    }
    hit.push(e)
  }
  hit.reverse()
  return { total: p.entries.length, counts, entries: hit, more: hit.length >= limit, size: p.size, cut: p.cut, start: p.start, access: p.access }
}

export { dirname }
