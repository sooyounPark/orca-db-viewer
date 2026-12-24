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
  kind: Kind           // prod = 쓰기는 실행자가 DB 이름을 입력해 확인한 뒤에만
  why: string          // 운영으로 본 이유
  password: 'ok' | 'encrypted' | 'missing' | 'manual'
}

/** 다른 컴퓨터에서도 맞출 수 있는 설정 (플러그인 저장소에 보관) */
export interface Settings { roots: string[]; devHosts: string[]; logPaths?: string[] }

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
  | { ok: false; needConfirm: true; verb: string; prod?: boolean }
  | { ok: false; error: string }

declare module 'orca' {
  interface PluginRequests {
    'db.profiles': { output: Profile[] }
    'db.tables': { input: { id: string }; output: { ok: true; tables: TableInfo[]; server: { dialect: Dialect; version: string } } | { ok: false; error: string } }
    'db.columns': { input: { id: string; table: string }; output: { ok: true; columns: ColumnInfo[]; fks: { out: string[][]; in: string[][] } | null } | { ok: false; error: string } }
    'db.query': { input: { id: string; sql: string; confirmWrite?: boolean; prodAck?: string }; output: QueryAnswer }
    /** 자동완성용: 테이블별 컬럼 이름(타입·설명 짧게) */
    'db.schema': { input: { id: string; page?: number; fresh?: boolean }; output: { ok: true; tables: Record<string, { comment: string; cols: [string, string, string][] }>; next: number | null } | { ok: false; error: string } }
    'db.external': { input: { id: string; check?: boolean }; output: { ok: true; app: string | null; askPw?: boolean } | { ok: false; error: string } }
    'db.newSheet': { input: { conn: string }; output: { ok: true; name: string; file: string } | { ok: false; error: string } }
    'db.settings': { input: { set?: Settings }; output: Settings & { defaults: Settings } }
    'db.setPassword': { input: { id: string; password: string }; output: { ok: boolean } }
    /** MyBatis 매퍼: 문장 목록(최대 300개), 문장·파라미터, 값 넣어 SQL 조립, 원본 열기 */
    'mb.list': { input: { project?: string; q?: string; fresh?: boolean }; output: { total: number; all: number; projects: string[]; items: { key: string; ns: string; id: string; kind: string; project: string; file: string; line: number }[] } }
    'mb.get': { input: { key: string }; output: { ok: true; stmt: { key: string; ns: string; id: string; kind: string; project: string; file: string; line: number }; params: { name: string; kind: '#' | '$' | 'list' | 'test'; fields?: string[]; jdbcType?: string }[]; raw: string } | { ok: false; error: string } }
    'mb.build': { input: { key: string; values: Record<string, string>; dialect: string }; output: { ok: true; sql: string; warnings: string[]; missing: string[] } | { ok: false; error: string } }
    'mb.open': { input: { key: string }; output: { ok: boolean; error?: string } }
    'mb.find': { input: { name: string }; output: { key: string | null } }
    /** 로그 보기: 파일 목록, 항목(거른 최신 N개)·에러 모음, 항목 자세히(스택→소스, SQL, 매퍼), 소스 열기 */
    'log.files': { input: { fresh?: boolean }; output: { files: { path: string; name: string; project: string; group: string; size: number; mtime: number; access: boolean; custom?: string }[] } }
    'log.view': { input: { path: string; levels?: string[]; q?: string; limit?: number; groups?: boolean }; output: { ok: true; [k: string]: unknown } | { ok: false; error: string } }
    'log.entry': { input: { path: string; i: number; project?: string }; output: { ok: true; [k: string]: unknown } | { ok: false; error: string } }
    'log.add': { input: { path: string }; output: { ok: boolean; path?: string; note?: string; error?: string } }
    'log.pick': { input: { folder?: boolean }; output: { ok: boolean; path?: string; note?: string; error?: string; cancel?: boolean } }
    'log.remove': { input: { path: string }; output: { ok: boolean } }
    /** API 호출: 컨트롤러 엔드포인트 목록·자세히, 원본 열기, 보내기(로컬·개발만), 세션 쿠키 */
    'api.list': { input: { project?: string; q?: string; fresh?: boolean }; output: { total: number; all: number; projects: string[]; items: { key: string; method: string; path: string; project: string; cls: string; fn: string; line: number }[] } }
    'api.get': { input: { key: string }; output: { ok: true; ep: unknown; bases: string[] } | { ok: false; error: string } }
    'api.open': { input: { key: string }; output: { ok: boolean; error?: string } }
    'api.pickFile': { input: Record<string, never>; output: { ok: boolean; path?: string; error?: string; cancel?: boolean } }
    'api.send': { input: { url: string; method: string; headers?: Record<string, string>; body?: string; form?: Record<string, string>; files?: Record<string, string> }; output: { ok: true; status: number; statusText: string; ms: number; headers: Record<string, string>; body: string; json: boolean; size: number; cut: boolean; partial?: boolean; location?: string; cookies: number } | { ok: false; error: string } }
    'api.cookies': { input: { origin: string; clear?: boolean }; output: { count: number } }
    'log.open': { input: { path: string; line: number }; output: { ok: boolean; error?: string } }
  }
}
