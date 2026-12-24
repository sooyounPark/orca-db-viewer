// 프로젝트 설정 파일(application*.properties / *.yml 등)에서 DB 접속 정보를 모은다.
// 지원: MariaDB·MySQL·PostgreSQL·Oracle·SQL Server·CUBRID (JDBC URL 로 종류 판단)
// 비밀번호는 워커 안에서만 쓰고 패널로는 보내지 않는다.
import { readdirSync, readFileSync, statSync } from 'node:fs'
import { join, relative, basename } from 'node:path'
import { createHash } from 'node:crypto'
import type { Dialect, Kind, Profile } from './protocol'

/** 쓰기를 허용하는 개발 DB 주소. 이 밖의 주소는 모두 운영으로 보고, 쓰기는 실행자가 DB 이름을 입력해 확인한 뒤에만 허용한다. */
export const DEFAULT_DEV_HOSTS = ['localhost', '127.0.0.1']
let DEV_HOSTS = new Set(DEFAULT_DEV_HOSTS)
/** 설정에서 개발 주소 목록을 바꾼다(운영 확정 주소는 여기 넣어도 운영으로 본다) */
export function setDevHosts(list: string[]): void { DEV_HOSTS = new Set(list.map((h) => h.trim().toLowerCase()).filter(Boolean)) }
/** 운영으로 확인된 주소. DEV_HOSTS 에 없으면 어차피 운영으로 보지만 이유 표시용. */
export const PROD_HOSTS = new Set<string>()
/** 설정 파일 프로필 이름(application-<여기>.properties)이 운영을 뜻하는지 */
const PROD_PROFILE = /(^|[-_.])(prod|production|real|live|oper|operation)([-_.]|$)/i
export function profileName(file: string): string {
  return basename(file).replace(/\.(properties|ya?ml)$/i, '').replace(/^(application|spring)[-_.]?/i, '').replace(/[-_.]?application$/i, '')
}

export interface Conn extends Profile { secret: string | null }

export function classify(host: string, file: string): { kind: Kind; why: string } {
  const h = host.toLowerCase()
  if (PROD_HOSTS.has(h)) return { kind: 'prod', why: '운영 주소' }
  if (PROD_PROFILE.test(profileName(file))) return { kind: 'prod', why: '운영 설정 파일' }
  if (DEV_HOSTS.has(h)) return { kind: 'dev', why: '' }
  return { kind: 'prod', why: '확인 안 된 주소' }
}

const PORT: Record<Dialect, number> = { mariadb: 3306, mysql: 3306, postgres: 5432, oracle: 1521, mssql: 1433, cubrid: 33000 }
type At = { dialect: Dialect; host: string; port: number; db: string; service?: boolean }
/** JDBC URL → 종류·주소. 모르는 형식이면 null */
export function parseJdbc(url: string): At | null {
  const u = url.trim().replace(/^jdbc:(log4jdbc|p6spy):/i, 'jdbc:')
  const H = '([A-Za-z0-9._-]+|\\[[0-9a-fA-F:]+\\])'
  let m = new RegExp(`^jdbc:(mariadb|mysql)://${H}(?::(\\d+))?/([A-Za-z0-9_$-]+)`, 'i').exec(u)
  if (m) { const d = m[1].toLowerCase() as Dialect; return { dialect: d, host: m[2], port: m[3] ? +m[3] : PORT[d], db: m[4] } }
  m = new RegExp(`^jdbc:postgresql://${H}(?::(\\d+))?/([A-Za-z0-9_$.-]+)`, 'i').exec(u)
  if (m) return { dialect: 'postgres', host: m[1], port: m[2] ? +m[2] : 5432, db: m[3] }
  // jdbc:oracle:thin:@host:port:SID  /  @//host:port/service  /  @host:port/service
  m = new RegExp(`^jdbc:oracle:thin:@(?://)?${H}(?::(\\d+))?([:/])([A-Za-z0-9_$.#-]+)`, 'i').exec(u)
  if (m) return { dialect: 'oracle', host: m[1], port: m[2] ? +m[2] : 1521, db: m[4], service: m[3] === '/' }
  m = new RegExp(`^jdbc:sqlserver://${H}(?:\\\\[^:;]+)?(?::(\\d+))?(?:;(.*))?$`, 'i').exec(u)
  if (m) {
    const db = /(?:^|;)\s*(?:databaseName|database)\s*=\s*([^;]+)/i.exec(m[3] || '')?.[1] || 'master'
    return { dialect: 'mssql', host: m[1], port: m[2] ? +m[2] : 1433, db }
  }
  // jdbc:cubrid:host:port:db:user:pw:?props
  m = new RegExp(`^jdbc:cubrid:${H}:(\\d+):([A-Za-z0-9_$-]+)`, 'i').exec(u)
  if (m) return { dialect: 'cubrid', host: m[1], port: +m[2], db: m[3] }
  return null
}

/** properties 또는 단순 yml 을 평평한 key=value 로. 주석 줄은 버린다. */
export function flatten(text: string, isYml: boolean): Map<string, string> {
  const out = new Map<string, string>()
  if (!isYml) {
    for (const raw of text.split(/\r?\n/)) {
      const line = raw.trim()
      if (!line || line.startsWith('#') || line.startsWith('!')) continue
      const i = line.search(/[=:]/)
      if (i < 0) continue
      out.set(line.slice(0, i).trim(), line.slice(i + 1).trim())
    }
    return out
  }
  const stack: { indent: number; key: string }[] = []
  for (const raw of text.split(/\r?\n/)) {
    if (!raw.trim() || raw.trim().startsWith('#') || raw.trim().startsWith('-')) continue
    const indent = raw.length - raw.trimStart().length
    const m = /^\s*([A-Za-z0-9_.-]+)\s*:\s*(.*)$/.exec(raw)
    if (!m) continue
    while (stack.length && stack[stack.length - 1].indent >= indent) stack.pop()
    const key = [...stack.map((s) => s.key), m[1]].join('.')
    let v = m[2].replace(/\s+#.*$/, '').trim()
    if (v === '' || v === '|' || v === '>') { stack.push({ indent, key: m[1] }); continue }
    if ((v.startsWith('"') && v.endsWith('"')) || (v.startsWith("'") && v.endsWith("'"))) v = v.slice(1, -1)
    out.set(key, v)
  }
  return out
}

const URL_KEY = /^(.*?)(jdbc-url|jdbcUrl|url)$/i

export function connsFromFile(project: string, root: string, file: string, text: string): Conn[] {
  const kv = flatten(text, /\.ya?ml$/i.test(file))
  const out: Conn[] = []
  // ….url = jdbc:… 인 모든 키. 같은 앞부분(prefix)의 username/password 를 짝으로 본다
  for (const [k, url] of kv) {
    const km = URL_KEY.exec(k)
    if (!km || !/^jdbc:/i.test(url)) continue
    const p = km[1]
    const at = parseJdbc(url)
    if (!at) continue
    // cubrid URL 안에 계정이 들어 있는 경우 jdbc:cubrid:h:p:db:user:pw:
    const inUrl = at.dialect === 'cubrid' ? /^jdbc:(?:log4jdbc:)?cubrid:[^:]+:\d+:[^:]+:([^:]*):([^:]*):/i.exec(url.trim()) : null
    const user = kv.get(p + 'username') ?? kv.get(p + 'user') ?? kv.get(p + 'userName') ?? (inUrl?.[1] || '')
    const pw = kv.get(p + 'password') ?? kv.get(p + 'passwd') ?? (inUrl?.[2] || undefined)
    if (!user || user.includes('${')) continue
    const encrypted = !!pw && /^ENC\(/.test(pw)
    const placeholder = !!pw && pw.includes('${')
    const { kind, why } = classify(at.host, file)
    const id = createHash('sha1').update([at.dialect === 'mariadb' || at.dialect === 'mysql' ? '' : at.dialect, at.host, at.port, at.db, user].join('|')).digest('hex').slice(0, 12)
    out.push({
      id, project, files: [relative(root, file)], label: '', dialect: at.dialect, service: !!at.service, host: at.host, port: at.port, db: at.db, user,
      kind, why,
      // password= (빈 값) 은 빈 비밀번호로 본다(CUBRID dba 등). 키 자체가 없으면 missing
      password: pw === undefined || placeholder ? 'missing' : encrypted ? 'encrypted' : 'ok',
      secret: pw !== undefined && !encrypted && !placeholder ? pw : null
    })
  }
  return out
}

const SKIP = new Set(['node_modules', 'target', 'build', 'out', '.git', '.idea', '.gradle', 'dist', 'bin'])
function* configFiles(dir: string, depth = 0): Generator<string> {
  if (depth > 6) return
  let names: string[]
  try { names = readdirSync(dir) } catch { return }
  for (const n of names) {
    if (SKIP.has(n) || n.startsWith('.')) continue
    const p = join(dir, n)
    let st
    try { st = statSync(p) } catch { continue }
    if (st.isDirectory()) yield* configFiles(p, depth + 1)
    else if (/^(application|spring|bootstrap|globals|db|database|jdbc|context)[-_.A-Za-z0-9]*\.(properties|ya?ml)$/i.test(n) && st.size < 512 * 1024) yield p
  }
}

/** 프로젝트 폴더들을 훑어 접속 목록을 만든다. 같은 (주소·포트·DB·계정)은 하나로 묶는다. */
export function scan(roots: string[]): Conn[] {
  const byId = new Map<string, Conn>()
  for (const base of roots) {
    let projects: string[]
    try { projects = readdirSync(base) } catch { continue }
    for (const project of projects) {
      const root = join(base, project)
      try { if (!statSync(root).isDirectory()) continue } catch { continue }
      for (const f of configFiles(root)) {
        let text: string
        try { text = readFileSync(f, 'utf8') } catch { continue }
        if (!/jdbc:/.test(text)) continue
        for (const c of connsFromFile(project, root, f, text)) {
          const prev = byId.get(c.id)
          if (!prev) { byId.set(c.id, c); continue }
          if (!prev.files.includes(c.files[0])) prev.files.push(c.files[0])
          if (prev.secret === null && c.secret !== null) { prev.secret = c.secret; prev.password = 'ok' }
          if (c.kind === 'prod' && prev.kind !== 'prod') { prev.kind = 'prod'; prev.why = c.why }   // 하나라도 운영이면 운영
        }
      }
    }
  }
  const list = [...byId.values()]
  for (const c of list) {
    const prof = [...new Set(c.files.map((f) => profileName(f) || 'default'))].join('/')
    c.label = `${c.project} · ${prof} · ${c.db}`
  }
  return list.sort((a, b) => a.project.localeCompare(b.project) || (a.kind === b.kind ? a.label.localeCompare(b.label) : a.kind === 'dev' ? -1 : 1))
}

export function publicProfile(c: Conn): Profile {
  const { secret: _s, ...p } = c
  return p
}
