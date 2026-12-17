// 패널 <-> 워커 약속. 비밀번호는 절대 패널로 보내지 않는다.
export {}

export type Kind = 'dev' | 'prod'
export type Dialect = 'mariadb' | 'mysql' | 'postgres' | 'oracle' | 'mssql' | 'cubrid'

export interface Profile {
  id: string
  label: string        // 프로젝트 · 파일 프로필
  project: string
  dialect: Dialect
  service?: boolean    // Oracle: SID 가 아니라 서비스 이름
  files: string[]      // 같은 접속을 쓰는 설정 파일들(프로젝트 기준 상대 경로)
  host: string
  port: number
  db: string
  user: string
  kind: Kind           // prod = 조회만
  why: string          // 운영으로 본 이유
  password: 'ok' | 'encrypted' | 'missing' | 'manual'
}

/** 다른 컴퓨터에서도 맞출 수 있는 설정 (플러그인 저장소에 보관) */
export interface Settings { roots: string[]; devHosts: string[] }

export interface TableInfo { name: string; type: string; rows: number | null; comment: string }
export interface ColumnInfo { name: string; type: string; nullable: boolean; key: string; def: string | null; extra: string; comment: string }

export interface QueryResult {
  columns: string[]
  rows: string[][]
  truncated: boolean
  sizeCut?: boolean    // 응답 크기 한도로 잘림
  affected?: number
  ms: number
  note?: string
}

export type QueryAnswer =
  | { ok: true; result: QueryResult }
  | { ok: false; needConfirm: true; verb: string }
  | { ok: false; error: string }

declare module 'orca' {
  interface PluginRequests {
    'db.profiles': { output: Profile[] }
    'db.tables': { input: { id: string }; output: { ok: true; tables: TableInfo[]; server: { dialect: Dialect; version: string } } | { ok: false; error: string } }
    'db.columns': { input: { id: string; table: string }; output: { ok: true; columns: ColumnInfo[]; fks: { out: string[][]; in: string[][] } | null } | { ok: false; error: string } }
    'db.query': { input: { id: string; sql: string; confirmWrite?: boolean }; output: QueryAnswer }
    /** 자동완성용: 테이블별 컬럼 이름(타입·설명 짧게) */
    'db.schema': { input: { id: string; page?: number; fresh?: boolean }; output: { ok: true; tables: Record<string, { comment: string; cols: [string, string, string][] }>; next: number | null } | { ok: false; error: string } }
    'db.external': { input: { id: string; check?: boolean }; output: { ok: true; app: string | null; askPw?: boolean } | { ok: false; error: string } }
    'db.newSheet': { input: { conn: string }; output: { ok: true; name: string; file: string } | { ok: false; error: string } }
    'db.settings': { input: { set?: Settings }; output: Settings & { defaults: Settings } }
    'db.setPassword': { input: { id: string; password: string }; output: { ok: boolean } }
  }
}
