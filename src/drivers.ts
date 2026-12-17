// DB 종류별 연결. 워커는 이 공통 모양만 쓴다.
// - read(sql): 읽기 전용(가능한 DB 는 READ ONLY 트랜잭션, 아니면 자동 커밋 끄고 끝나면 ROLLBACK), 최대 max 행
// - write(sql): 트랜잭션 안에서 실행 후 COMMIT (개발 DB, 확인받은 뒤에만 불림)
import mysql from 'mysql2/promise'
import pg from 'pg'
import Cursor from 'pg-cursor'
import oracledb from 'oracledb'
import mssql from 'mssql'
// @ts-ignore 타입 없음
import CUBRID from 'node-cubrid'
import type { Dialect } from './protocol'

export interface Target { dialect: Dialect; host: string; port: number; db: string; user: string; password: string; service?: boolean }
export interface Rows { columns: string[]; rows: unknown[][] }
export interface Driver {
  version: string
  read(sql: string, max: number): Promise<Rows>
  write(sql: string): Promise<number>
  close(): Promise<void>
}

const TIMEOUT = 30_000
const CONNECT = 8_000

function withTimeout<T>(p: Promise<T>, ms: number, what: string): Promise<T> {
  let t: ReturnType<typeof setTimeout>
  return Promise.race([p, new Promise<T>((_, rej) => { t = setTimeout(() => rej(new Error(`${what} 시간 초과(${ms / 1000}초)`)), ms) })]).finally(() => clearTimeout(t))
}

async function my(t: Target): Promise<Driver> {
  const conn = await mysql.createConnection({
    host: t.host, port: t.port, user: t.user, password: t.password, database: t.db,
    connectTimeout: CONNECT, dateStrings: true, supportBigNumbers: true, bigNumberStrings: true,
    multipleStatements: false, charset: 'utf8mb4'
  })
  const [[v]] = (await conn.query('SELECT VERSION() AS v')) as any
  const version = String(v.v)
  const maria = /mariadb/i.test(version)
  if (maria) await conn.query(`SET SESSION max_statement_time = ${TIMEOUT / 1000}`).catch(() => {})
  else await conn.query(`SET SESSION max_execution_time = ${TIMEOUT}`).catch(() => {})
  return {
    version,
    async read(sql, max) {
      await conn.query(`SET SESSION sql_select_limit = ${max}`)
      await conn.query('START TRANSACTION READ ONLY')
      try {
        const [rows, fields] = await conn.query({ sql, rowsAsArray: true })
        return { columns: Array.isArray(fields) ? (fields as any[]).map((f) => String(f.name)) : [], rows: Array.isArray(rows) ? (rows as unknown[][]).slice(0, max) : [] }
      } finally { await conn.query('ROLLBACK').catch(() => {}) }
    },
    async write(sql) {
      await conn.query('START TRANSACTION')
      try { const [r] = await conn.query(sql); await conn.query('COMMIT'); return (r as any)?.affectedRows ?? 0 } catch (e) { await conn.query('ROLLBACK').catch(() => {}); throw e }
    },
    close: () => conn.end().catch(() => {})
  }
}

async function postgres(t: Target): Promise<Driver> {
  // 날짜·숫자는 문자열 그대로
  const types = { getTypeParser: (_oid: number, fmt?: any) => (fmt === 'binary' ? (v: any) => v : (v: string) => v) }
  const c = new pg.Client({ host: t.host, port: t.port, user: t.user, password: t.password, database: t.db, connectionTimeoutMillis: CONNECT, statement_timeout: TIMEOUT, types } as any)
  await c.connect()
  const version = String((await c.query('SHOW server_version')).rows[0].server_version)
  return {
    version,
    async read(sql, max) {
      await c.query('BEGIN READ ONLY')
      try {
        const cur = c.query(new Cursor(sql, [], { rowMode: 'array' }))
        const rows = await new Promise<unknown[][]>((res, rej) => cur.read(max, (e: Error | undefined, r: unknown[][]) => (e ? rej(e) : res(r))))
        const columns = ((cur as any)._result?.fields || []).map((f: any) => String(f.name))
        await new Promise((r) => cur.close(() => r(null)))
        return { columns, rows }
      } finally { await c.query('ROLLBACK').catch(() => {}) }
    },
    async write(sql) {
      await c.query('BEGIN')
      try { const r = await c.query(sql); await c.query('COMMIT'); return r.rowCount ?? 0 } catch (e) { await c.query('ROLLBACK').catch(() => {}); throw e }
    },
    close: () => c.end().catch(() => {})
  }
}

async function oracle(t: Target): Promise<Driver> {
  // thin 모드(설치 없이 순수 JS)
  const connectString = t.service ? `${t.host}:${t.port}/${t.db}` : `(DESCRIPTION=(ADDRESS=(PROTOCOL=TCP)(HOST=${t.host})(PORT=${t.port}))(CONNECT_DATA=(SID=${t.db})))`
  const cfg = { user: t.user, password: t.password, connectString, connectTimeout: CONNECT / 1000 } as any
  let c
  try { c = await oracledb.getConnection(cfg) } catch (e: any) {
    // NJS-138: 11g 이하. thick 모드는 Oracle 클라이언트(네이티브 라이브러리)가 필요한데, Orca 앱 보안 정책(라이브러리 검증)이 막아서 Orca 안에서는 불가
    if (/NJS-138/.test(String(e?.message))) throw new Error('이 Oracle 은 11g 이하 버전입니다. Orca 안에서는 Oracle 12c 이상만 붙을 수 있습니다(11g 는 Oracle 클라이언트가 필요한데 Orca 보안 정책이 불러오기를 막음). SQL Developer·DBeaver 를 써 주세요.')
    throw e
  }
  c.callTimeout = TIMEOUT
  const version = String((c as any).oracleServerVersionString || '')
  const opts = {
    outFormat: oracledb.OUT_FORMAT_ARRAY,
    fetchTypeHandler: (m: any) => {
      if (m.dbType === oracledb.DB_TYPE_CLOB || m.dbType === oracledb.DB_TYPE_NCLOB || m.dbType === oracledb.DB_TYPE_NUMBER) return { type: oracledb.STRING }
      if (m.dbType === oracledb.DB_TYPE_DATE || m.dbType === oracledb.DB_TYPE_TIMESTAMP) return { converter: (v: Date | null) => (v ? fmtDate(v) : v) }
      return undefined
    }
  }
  return {
    version,
    async read(sql, max) {
      await c.execute('SET TRANSACTION READ ONLY')
      try {
        const r = await c.execute(sql, [], { ...opts, maxRows: max } as any)
        return { columns: (r.metaData || []).map((m: any) => String(m.name)), rows: (r.rows as unknown[][]) || [] }
      } finally { await c.rollback().catch(() => {}) }
    },
    async write(sql) {
      try { const r = await c.execute(sql, [], { autoCommit: false }); await c.commit(); return r.rowsAffected ?? 0 } catch (e) { await c.rollback().catch(() => {}); throw e }
    },
    close: () => c.close().catch(() => {})
  }
}

async function sqlserver(t: Target): Promise<Driver> {
  const pool = await new mssql.ConnectionPool({
    server: t.host.replace(/^\[|\]$/g, ''), port: t.port, user: t.user, password: t.password, database: t.db,
    connectionTimeout: CONNECT, requestTimeout: TIMEOUT, pool: { max: 1, min: 0 },
    options: { encrypt: false, trustServerCertificate: true, useUTC: false }, arrayRowMode: true
  } as any).connect()
  const version = String((await pool.request().query('SELECT CAST(SERVERPROPERTY(\'ProductVersion\') AS VARCHAR(40)) AS v')).recordset[0].v)
  return {
    version,
    async read(sql, max) {
      // SQL Server 에는 읽기 전용 트랜잭션이 없음 → 트랜잭션 안에서 실행하고 항상 되돌림
      const tx = new mssql.Transaction(pool)
      await tx.begin()
      try {
        const req = new mssql.Request(tx) as any
        req.arrayRowMode = true
        const r = await req.query(`SET ROWCOUNT ${max}; ` + sql)
        const cols = r.columns?.[0] || r.columns || []
        return { columns: (Array.isArray(cols) ? cols : Object.values(cols)).map((x: any) => String(x.name)), rows: (r.recordset || []).slice(0, max) }
      } finally { await tx.rollback().catch(() => {}) }
    },
    async write(sql) {
      const tx = new mssql.Transaction(pool)
      await tx.begin()
      try { const r = await new mssql.Request(tx).query(sql); await tx.commit(); return (r.rowsAffected || []).reduce((a: number, b: number) => a + b, 0) } catch (e) { await tx.rollback().catch(() => {}); throw e }
    },
    close: () => pool.close().catch(() => {})
  }
}

async function cubrid(t: Target): Promise<Driver> {
  // node-cubrid 는 한 연결에서 COMMIT/ROLLBACK 뒤 다음 요청이 멈추는 문제가 있어, 작업마다 새 연결을 쓴다
  const fresh = async () => {
    const c = CUBRID.createConnection({ host: t.host, port: t.port, user: t.user, password: t.password, database: t.db, connectionTimeout: CONNECT, maxConnectionRetryCount: 1 })
    await withTimeout(c.connect(), CONNECT + 2000, 'CUBRID 연결')
    await withTimeout(c.setAutoCommitMode(false), CONNECT, 'CUBRID 설정')   // 읽기 전용 트랜잭션이 없어 자동 커밋 끄고 끝에 ROLLBACK
    return c
  }
  const done = (c: any) => withTimeout(c.close(), 3000, 'CUBRID 닫기').catch(() => {})
  const first = await fresh()
  const version = String(await withTimeout(first.getEngineVersion(), CONNECT, 'CUBRID 버전').catch(() => ''))
  await done(first)
  return {
    version,
    async read(sql, max) {
      const c = await fresh()
      try {
        const res = await withTimeout(c.query(sql), TIMEOUT, '조회') as any
        const result = res.result, qh = res.queryHandle
        const columns = (result.ColumnNames || []).map(String)
        const rows: unknown[][] = (result.ColumnValues || []).slice()
        while (rows.length < max && rows.length < (result.RowsCount || 0)) {
          const more = await withTimeout(c.fetch(qh), TIMEOUT, '조회').catch(() => null) as any
          const vals = more?.result?.ColumnValues
          if (!vals || !vals.length) break
          rows.push(...vals)
        }
        return { columns, rows: rows.slice(0, max) }
      } finally { await withTimeout(c.rollback(), 5000, 'ROLLBACK').catch(() => {}); await done(c) }
    },
    async write(sql) {
      const c = await fresh()
      try {
        try { await withTimeout(c.execute(sql), TIMEOUT, '실행'); await withTimeout(c.commit(), 10_000, 'COMMIT') } catch (e) { await withTimeout(c.rollback(), 5000, 'ROLLBACK').catch(() => {}); throw e }
        return -1   // node-cubrid 는 바뀐 행 수를 주지 않음
      } finally { await done(c) }
    },
    close: async () => {}
  }
}

function fmtDate(d: Date): string {
  const p = (n: number, w = 2) => String(n).padStart(w, '0')
  const base = `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}:${p(d.getSeconds())}`
  return d.getMilliseconds() ? `${base}.${p(d.getMilliseconds(), 3)}` : base
}
export { fmtDate }

export function connect(t: Target): Promise<Driver> {
  switch (t.dialect) {
    case 'postgres': return postgres(t)
    case 'oracle': return oracle(t)
    case 'mssql': return sqlserver(t)
    case 'cubrid': return cubrid(t)
    default: return my(t)
  }
}
