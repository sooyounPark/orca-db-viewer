// DB 보기 워커. 설정 파일에서 접속 정보를 읽어 DB 에 붙는다.
// 지원: MariaDB·MySQL·PostgreSQL·Oracle·SQL Server·CUBRID
// - 운영(prod) 접속: 조회 문장만, 읽기 전용으로만 실행
// - 개발(dev) 접속: 쓰기는 패널에서 한 번 더 확인받은 뒤에만 실행
// - 비밀번호는 워커 밖으로 나가지 않는다
import type { OrcaWorkerApi } from 'orca/worker'
import { homedir } from 'node:os'
import { existsSync, mkdirSync, readdirSync, writeFileSync } from 'node:fs'
import { spawn } from 'node:child_process'
import { join } from 'node:path'
import './dialect.js'
import { scan, publicProfile, setDevHosts, DEFAULT_DEV_HOSTS, type Conn } from './profiles'
import { connect, fmtDate, type Driver } from './drivers'
import type { ColumnInfo, QueryAnswer, Settings, TableInfo } from './protocol'

const D = (globalThis as any).SqlDialect as {
  verb(sql: string, d?: string): { read: boolean; verb: string }
  multiple(sql: string, d?: string): boolean
  tablesSql(d: string): string
  columnsSql(d: string, table?: string | null): string
  fkSql(d: string, table: string): string | null
}

const DEFAULTS: Settings = { roots: [join(homedir(), 'IdeaProjects')], devHosts: DEFAULT_DEV_HOSTS }
const MAX_ROWS = 1000
const CELL_MAX = 1000
const RESULT_BYTES = 600_000          // Orca 응답 한도(1MiB) 아래로
/** JSON 으로 보낼 때 크기(한글 등은 \uXXXX 6바이트로 보고 넉넉히) */
const jsonSize = (v: unknown): number => JSON.stringify(v).replace(/[^\x00-\x7f]/g, '      ').length

type Schema = Record<string, { comment: string; cols: [string, string, string][] }>
let settings: Settings = DEFAULTS
let cache: { at: number; list: Conn[] } | null = null
const schemaCache = new Map<string, { at: number; names: string[]; tables: Schema }>()

function conns(): Conn[] {
  if (!cache || Date.now() - cache.at > 60_000) cache = { at: Date.now(), list: scan(settings.roots) }
  return cache.list
}

async function loadSettings(orca: OrcaWorkerApi): Promise<void> {
  try {
    const v = (await orca.storage.get('settings')) as Partial<Settings> | null
    settings = {
      roots: Array.isArray(v?.roots) && v!.roots.length ? v!.roots.map(String) : DEFAULTS.roots,
      devHosts: Array.isArray(v?.devHosts) ? v!.devHosts.map(String) : DEFAULTS.devHosts
    }
  } catch { settings = DEFAULTS }
  setDevHosts(settings.devHosts)
}

async function open(orca: OrcaWorkerApi, id: string): Promise<{ c: Conn; db: Driver }> {
  const c = conns().find((x) => x.id === id)
  if (!c) throw new Error('접속 정보를 찾을 수 없습니다. 목록을 새로고침해 주세요.')
  // 패널에서 직접 넣은 비밀번호가 있으면 그걸 먼저(설정 파일 값이 틀렸을 때 고칠 수 있게)
  const pw = (await orca.secrets.get('pw:' + c.id)) ?? c.secret ?? null
  if (pw === null) throw new Error(c.password === 'encrypted' ? '비밀번호가 암호화(ENC)되어 있어 읽을 수 없습니다. 패널에서 직접 입력해 주세요.' : '비밀번호가 설정 파일에 없습니다. 패널에서 직접 입력해 주세요.')
  const db = await connect({ dialect: c.dialect, host: c.host, port: c.port, db: c.db, user: c.user, password: pw, service: c.service })
  return { c, db }
}

const DBEAVER_DRIVER: Record<string, string> = {
  mariadb: 'mariaDB', mysql: 'mysql8', postgres: 'postgres-jdbc', oracle: 'oracle_thin', mssql: 'microsoft', cubrid: 'cubrid_jdbc'
}
function dbeaverPath(): string | null {
  for (const base of ['/Applications', join(homedir(), 'Applications')]) {
    const p = join(base, 'DBeaver.app/Contents/MacOS/dbeaver')
    if (existsSync(p)) return p
  }
  return null
}
const PLUGIN_KEY = process.env.DB_VIEWER_PLUGIN_KEY || 'local.db-viewer'
function orcaCli(): string | null {
  for (const p of [process.env.ORCA_CLI_COMMAND, '/Applications/Orca.app/Contents/Resources/bin/orca', join(homedir(), 'Applications/Orca.app/Contents/Resources/bin/orca'), '/usr/local/bin/orca', '/opt/homebrew/bin/orca']) {
    if (p && existsSync(p)) return p
  }
  return null
}
function jdbcUrl(c: Conn): string {
  const hp = `${c.host}:${c.port}`
  switch (c.dialect) {
    case 'oracle': return c.service ? `jdbc:oracle:thin:@//${hp}/${c.db}` : `jdbc:oracle:thin:@${hp}:${c.db}`
    case 'postgres': return `jdbc:postgresql://${hp}/${c.db}`
    case 'mssql': return `jdbc:sqlserver://${hp};databaseName=${c.db};encrypt=false;trustServerCertificate=true`
    case 'cubrid': return `jdbc:cubrid:${hp}:${c.db}:::`
    case 'mysql': return `jdbc:mysql://${hp}/${c.db}`
    default: return `jdbc:mariadb://${hp}/${c.db}`
  }
}

function cell(v: unknown): string {
  if (v === null || v === undefined) return '∅'
  if (Buffer.isBuffer(v)) return `<binary ${v.length}B>`
  if (v instanceof Date) return fmtDate(v)
  const s = typeof v === 'object' ? JSON.stringify(v) : String(v)
  return s.length > CELL_MAX ? s.slice(0, CELL_MAX) + '…' : s
}

function msg(e: unknown): string {
  const m = e instanceof Error ? e.message : String(e)
  return m.replace(/password[^,;]*/gi, 'password ***').slice(0, 500)
}

const meta = async (db: Driver, sql: string): Promise<unknown[][]> => (await db.read(sql, 100_000)).rows
const str = (v: unknown) => (v === null || v === undefined ? '' : String(v))

export default function activate(orca: OrcaWorkerApi): void {
  const ready = loadSettings(orca)
  const handle = (name: string, fn: (input: any) => Promise<any>) =>
    (orca.panels.handle as any)(name, async (input: any) => { await ready; return fn(input ?? {}) })

  handle('db.settings', async ({ set }) => {
    if (set) {
      const clean = (a: unknown, n: number) => (Array.isArray(a) ? a.map((x) => String(x).trim()).filter(Boolean).slice(0, n) : [])
      const next: Settings = { roots: clean(set.roots, 20), devHosts: clean(set.devHosts, 50) }
      if (!next.roots.length) next.roots = DEFAULTS.roots
      await orca.storage.set('settings', next as any)
      await loadSettings(orca)
      cache = null; schemaCache.clear()
    }
    return { ...settings, defaults: DEFAULTS }
  })

  handle('db.profiles', async () => {
    cache = null; schemaCache.clear()
    const out = []
    for (const c of conns()) {
      const p = publicProfile(c)
      if (!c.secret && (await orca.secrets.get('pw:' + c.id))) p.password = 'manual'
      out.push(p)
    }
    return out
  })

  handle('db.setPassword', async ({ id, password: pw }) => {
    if (!conns().some((c) => c.id === id) || typeof pw !== 'string' || pw.length > 200) return { ok: false }
    if (pw) await orca.secrets.set('pw:' + id, pw)
    else await orca.secrets.delete('pw:' + id)
    return { ok: true }
  })

  handle('db.tables', async ({ id }) => {
    let h
    try {
      h = await open(orca, id)
      const rows = await meta(h.db, D.tablesSql(h.c.dialect))
      const tables: TableInfo[] = rows.map((r) => ({
        name: str(r[0]), type: /VIEW/i.test(str(r[1])) ? 'VIEW' : 'TABLE',
        rows: r[2] === null || r[2] === undefined || Number(r[2]) < 0 ? null : Number(r[2]), comment: str(r[3])
      }))
      return { ok: true as const, tables, server: { dialect: h.c.dialect, version: h.db.version } }
    } catch (e) { return { ok: false as const, error: msg(e) } } finally { await h?.db.close() }
  })

  handle('db.columns', async ({ id, table }) => {
    let h
    try {
      h = await open(orca, id)
      const rows = await meta(h.db, D.columnsSql(h.c.dialect, String(table)))
      const columns: ColumnInfo[] = rows.map((r) => ({
        name: str(r[1]), type: str(r[2]), nullable: /^(YES|Y)$/i.test(str(r[4])), key: str(r[5]),
        def: r[6] === undefined || r[6] === null ? null : str(r[6]), extra: str(r[7]), comment: str(r[3])
      }))
      // 외래키(실패해도 컬럼은 보여 줌). out = 이 테이블 → 다른 곳, in = 다른 테이블 → 이 테이블
      let fks: { out: string[][]; in: string[][] } | null = null
      const fq = D.fkSql(h.c.dialect, String(table))
      if (fq) {
        try {
          const fr = (await meta(h.db, fq)).map((r) => r.map(str))
          fks = { out: fr.filter((r) => r[0] === String(table)), in: fr.filter((r) => r[2] === String(table) && r[0] !== String(table)) }
        } catch { fks = null }
      }
      return { ok: true as const, columns, fks }
    } catch (e) { return { ok: false as const, error: msg(e) } } finally { await h?.db.close() }
  })

  // 자동완성용 컬럼 목록. 응답 한 번은 1MiB 이하여야 해서 여러 쪽으로 나눠 준다(전체는 1분 캐시)
  handle('db.schema', async ({ id, page, fresh }) => {
    let h
    try {
      if (fresh && !page) schemaCache.delete(id)
      let all = schemaCache.get(id)
      if (!all || Date.now() - all.at > 60_000) {
        h = await open(orca, id)
        const d = h.c.dialect
        const tables: Schema = {}
        for (const t of await meta(h.db, D.tablesSql(d))) tables[str(t[0])] = { comment: str(t[3]).slice(0, 60), cols: [] }
        for (const c of await meta(h.db, D.columnsSql(d, null))) {
          const t = (tables[str(c[0])] ??= { comment: '', cols: [] })
          t.cols.push([str(c[1]), str(c[2]).replace(/\(.*$/, '').toLowerCase(), str(c[3]).slice(0, 40)])
        }
        all = { at: Date.now(), names: Object.keys(tables).sort(), tables }
        schemaCache.set(id, all)
      }
      const start = Math.max(0, Number(page) || 0)
      const out: Schema = {}
      let size = 0, k = start
      for (; k < all.names.length; k++) {
        const t = all.tables[all.names[k]]
        const n = jsonSize(t) + jsonSize(all.names[k]) + 4
        if (size + n > 600_000 && k > start) break
        out[all.names[k]] = t; size += n
      }
      return { ok: true as const, tables: out, next: k < all.names.length ? k : null }
    } catch (e) { return { ok: false as const, error: msg(e) } } finally { await h?.db.close() }
  })

  // 외부 프로그램(DBeaver)으로 같은 접속 열기 — Orca 안에서 못 붙는 DB(Oracle 11g 등)용.
  // 비밀번호는 DBeaver 프로세스 인자로만 넘기고(저장 안 함, 임시 접속), 패널로는 보내지 않는다.
  handle('db.external', async ({ id, check }) => {
    const app = dbeaverPath()
    if (check) return { ok: true, app: app ? 'DBeaver' : null }
    if (!app) return { ok: false, error: 'DBeaver 가 설치되어 있지 않습니다 (/Applications/DBeaver.app).' }
    const c = conns().find((x) => x.id === id)
    if (!c) return { ok: false, error: '접속 정보를 찾을 수 없습니다.' }
    if (c.kind === 'prod') return { ok: false, error: '운영 DB 는 쓰기를 막을 수 없어 외부 프로그램으로 열지 않습니다. 운영은 DBeaver 에서 읽기 전용 접속을 직접 만들어 써 주세요.' }
    const pw = (await orca.secrets.get('pw:' + c.id)) ?? c.secret ?? null
    const clean = (v: string) => v.replace(/[|\r\n]/g, '')
    const parts = [
      'driver=' + DBEAVER_DRIVER[c.dialect], 'url=' + jdbcUrl(c), 'user=' + clean(c.user),
      'name=' + clean(`${c.label} [Orca]`), 'save=false', 'savePassword=true', 'connect=true', 'openConsole=true'
    ]
    if (pw !== null && !/[|\r\n]/.test(pw)) parts.push('password=' + pw)      // | 가 든 비밀번호는 DBeaver 가 물어보게
    try {
      const ch = spawn(app, ['-con', parts.join('|')], { detached: true, stdio: 'ignore' })
      ch.on('error', () => {}); ch.unref()
      return { ok: true, app: 'DBeaver', askPw: pw === null || /[|\r\n]/.test(pw) }
    } catch (e) { return { ok: false, error: msg(e) } }
  })

  // 새 워크시트: ~/DB워크시트/쿼리 N.dbsql 를 만들고 Orca 편집기 탭으로 연다(이 플러그인의 .dbsql 편집기).
  // 여는 것은 Orca CLI(orca plugin open --editor) — 처음 한 번은 그 폴더가 Orca 에 폴더 작업공간으로 생긴다
  handle('db.newSheet', async ({ conn }) => {
    try {
      const dir = join(homedir(), 'DB워크시트')
      mkdirSync(dir, { recursive: true })
      const used = new Set(readdirSync(dir).map((f) => (f.match(/^쿼리 (\d+)\.dbsql$/) || [])[1]).filter(Boolean).map(Number))
      let n = 1; while (used.has(n)) n++
      const name = `쿼리 ${n}.dbsql`, file = join(dir, name)
      const id = conns().some((c) => c.id === conn) ? String(conn) : ''
      writeFileSync(file, `-- db-viewer: ${id} (DB 보기 워크시트 — 이 줄은 접속 정보)\nSELECT 1;\n`, { flag: 'wx' })
      const cli = orcaCli()
      if (!cli) return { ok: false as const, error: `Orca 명령을 찾지 못했습니다. ${file} 를 Orca 에서 직접 여세요.` }
      const out = await new Promise<string>((res) => {
        const ch = spawn(cli, ['plugin', 'open', PLUGIN_KEY, '--editor', file, '--json'], { stdio: ['ignore', 'pipe', 'pipe'] })
        let buf = ''; ch.stdout.on('data', (d) => (buf += d)); ch.stderr.on('data', (d) => (buf += d))
        ch.on('error', (e) => res(String(e))); ch.on('close', () => res(buf))
        setTimeout(() => res(buf || 'timeout'), 15_000)
      })
      if (!/"ok":\s*true/.test(out)) return { ok: false as const, error: '편집기 탭을 열지 못함: ' + out.slice(0, 300) }
      return { ok: true as const, name, file }
    } catch (e) { return { ok: false as const, error: msg(e) } }
  })

  handle('db.query', async ({ id, sql, confirmWrite }): Promise<QueryAnswer> => {
    if (typeof sql !== 'string' || !sql.trim()) return { ok: false, error: 'SQL 이 비어 있습니다.' }
    if (sql.length > 100_000) return { ok: false, error: 'SQL 이 너무 깁니다.' }
    const c = conns().find((x) => x.id === id)
    if (!c) return { ok: false, error: '접속 정보를 찾을 수 없습니다.' }
    sql = sql.trim()
    // Oracle·CUBRID 는 문장 끝 ; 를 오류로 봄. PL/SQL 블록(END;)은 그대로
    if (!/\bEND\s*;\s*$/i.test(sql)) sql = sql.replace(/;\s*$/, '')
    if (D.multiple(sql, c.dialect)) return { ok: false, error: '한 번에 한 문장만 실행할 수 있습니다.' }
    const v = D.verb(sql, c.dialect)
    if (!v.read) {
      if (c.kind === 'prod') return { ok: false, error: `운영 DB 에서는 조회만 할 수 있습니다 (${v.verb} 차단).` }
      if (!confirmWrite) return { ok: false, needConfirm: true, verb: v.verb }
    }
    let h
    const t0 = Date.now()
    try {
      h = await open(orca, id)
      if (v.read) {
        const r = await h.db.read(sql, MAX_ROWS + 1)
        const out: string[][] = []
        let size = 0, cut = false
        for (const raw of r.rows.slice(0, MAX_ROWS)) {
          const row = raw.map(cell)
          size += jsonSize(row)
          if (size > RESULT_BYTES) { cut = true; break }
          out.push(row)
        }
        return { ok: true, result: {
          columns: r.columns, rows: out, truncated: cut || r.rows.length > MAX_ROWS, ms: Date.now() - t0,
          ...(cut ? { sizeCut: true } : {})
        } }
      }
      const affected = await h.db.write(sql)
      return { ok: true, result: { columns: [], rows: [], truncated: false, affected, ms: Date.now() - t0, note: affected < 0 ? `${v.verb} 완료` : `${v.verb} 완료 · ${affected}행 바뀜` } }
    } catch (e) { return { ok: false, error: msg(e) } } finally { await h?.db.close() }
  })
}
