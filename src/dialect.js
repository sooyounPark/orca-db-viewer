// DB 종류·버전별 차이. 패널(<script>)과 워커(import) 둘 다 쓴다 → globalThis.SqlDialect
// 종류: mariadb | mysql | postgres | oracle | mssql | cubrid
;(() => {
  const NAMES = { mariadb: 'MariaDB', mysql: 'MySQL', postgres: 'PostgreSQL', oracle: 'Oracle', mssql: 'SQL Server', cubrid: 'CUBRID' }
  const MSSQL_YEAR = { 9: '2005', 10: '2008', 11: '2012', 12: '2014', 13: '2016', 14: '2017', 15: '2019', 16: '2022', 17: '2025' }

  /** "10.11.6-MariaDB-1:..." → [10,11,6] */
  function nums(v) { const m = /(\d+)(?:\.(\d+))?(?:\.(\d+))?/.exec(String(v || '')); return m ? [+m[1], +(m[2] || 0), +(m[3] || 0)] : null }
  /** 버전 a 가 b 이상인가 (모르면 true: 경고를 아낌) */
  function atLeast(ver, want) {
    const a = nums(ver); if (!a) return true
    const b = typeof want === 'string' ? nums(want) : want
    for (let i = 0; i < 3; i++) { if (a[i] !== b[i]) return a[i] > b[i] }
    return true
  }
  function label(d, ver) {
    if (!ver) return NAMES[d] || d
    const n = nums(ver)
    if (d === 'mssql' && n) return `SQL Server ${MSSQL_YEAR[n[0]] || n[0]} (${n.join('.')})`
    return `${NAMES[d] || d} ${n ? n.join('.') : ver}`
  }

  // ── 주석·문자열 지우기(위치 보존). # 주석은 MySQL 계열만 ──
  function blank(sql, d) {
    const hash = d === 'mysql' || d === 'mariadb' || !d
    const re = hash
      ? /--[^\n]*|#[^\n]*|\/\*[\s\S]*?(\*\/|$)|'(?:\\.|''|[^'\\])*('|$)|"(?:\\.|[^"\\])*("|$)/g
      : /--[^\n]*|\/\*[\s\S]*?(\*\/|$)|'(?:''|[^'])*('|$)/g
    return sql.replace(re, (m) => m.replace(/[^\n]/g, ' '))
  }

  // ── 읽기/쓰기 판정 ──
  const READ = new Set(['SELECT', 'SHOW', 'DESCRIBE', 'DESC', 'EXPLAIN', 'WITH', 'VALUES', 'TABLE'])
  function verb(sql, d) {
    // MySQL 실행 주석 /*! … */ 은 실제로 실행되므로 내용을 살린다
    const src = (d === 'mysql' || d === 'mariadb' || !d) ? sql.replace(/\/\*M?!\d*([\s\S]*?)\*\//g, ' $1 ') : sql
    const s = blank(src, d).trim().replace(/^\(+/, '')
    const w = (/^([A-Za-z]+)/.exec(s)?.[1] || '').toUpperCase()
    if (!READ.has(w)) return { read: false, verb: w || '?' }
    const up = s.toUpperCase()
    if (/\bINTO\s+(OUTFILE|DUMPFILE)\b/.test(up)) return { read: false, verb: 'SELECT INTO OUTFILE' }
    // SELECT … INTO 새테이블 (SQL Server·PostgreSQL), INTO 변수
    if (w === 'SELECT' && /\bINTO\s+[@#A-Z_"\[`]/.test(up)) return { read: false, verb: 'SELECT INTO' }
    if (/\bFOR\s+UPDATE\b|\bLOCK\s+IN\s+SHARE\s+MODE\b|\bFOR\s+SHARE\b|\bWITH\s*\(\s*(UPDLOCK|XLOCK|TABLOCKX)/.test(up)) return { read: false, verb: 'SELECT … 잠금' }
    if (w === 'WITH' && /\b(INSERT|UPDATE|DELETE|REPLACE|MERGE)\b/.test(up)) return { read: false, verb: 'WITH … ' + /\b(INSERT|UPDATE|DELETE|REPLACE|MERGE)\b/.exec(up)[1] }
    if (w === 'EXPLAIN' && /\bANALYZE\b/.test(up)) return { read: false, verb: 'EXPLAIN ANALYZE' }          // 실제로 실행됨
    if (w === 'EXPLAIN' && d === 'oracle') return { read: false, verb: 'EXPLAIN PLAN' }                  // PLAN_TABLE 에 씀
    if (/\b(SLEEP|BENCHMARK|GET_LOCK|LOAD_FILE|PG_SLEEP|PG_READ_FILE|PG_READ_BINARY_FILE|LO_IMPORT|LO_EXPORT|DBMS_LOCK\.SLEEP|XP_CMDSHELL|OPENROWSET|NEXTVAL|SETVAL)\s*\(/.test(up) || /\bWAITFOR\b|\.NEXTVAL\b/.test(up)) return { read: false, verb: '위험 함수' }
    return { read: true, verb: w }
  }
  function multiple(sql, d) { return blank(sql, d).trim().replace(/;\s*$/, '').includes(';') }

  // ── 행 제한 ──
  const qi = (d, n) => {
    if (/^[A-Za-z_][\w$]*$/.test(n) && !(d === 'oracle' && n !== n.toUpperCase()) && !(d === 'postgres' && n !== n.toLowerCase())) return n
    if (d === 'mysql' || d === 'mariadb') return '`' + n.replace(/`/g, '``') + '`'
    if (d === 'mssql') return '[' + n.replace(/]/g, ']]') + ']'
    return '"' + n.replace(/"/g, '""') + '"'
  }
  /** 컬럼 목록·테이블로 "처음 n 행" 조회문 */
  function selectFirst(d, ver, table, cols, n, pretty) {
    const c = cols && cols.length ? (pretty ? '\n  ' + cols.map((x) => qi(d, x)).join(',\n  ') + '\n' : ' ' + cols.map((x) => qi(d, x)).join(', ') + ' ') : ' * '
    const t = qi(d, table), nl = pretty ? '\n' : ' ', where = pretty ? 'WHERE 1=1' + nl : ''
    if (d === 'mssql') return `SELECT TOP ${n}${c}FROM ${t}${nl}${where}`.trim()
    if (d === 'oracle') return atLeast(ver, '12.1') ? `SELECT${c}FROM ${t}${nl}${where}FETCH FIRST ${n} ROWS ONLY` : `SELECT${c}FROM ${t}${nl}${pretty ? 'WHERE ' : 'WHERE '}ROWNUM <= ${n}`
    return `SELECT${c}FROM ${t}${nl}${where}LIMIT ${n}`
  }

  // ── 스키마 조회 SQL: [표, 종류, 행수, 설명] / [표, 컬럼, 타입, 설명, NULL, 키] ──
  function tablesSql(d) {
    switch (d) {
      case 'postgres': return `SELECT c.relname, CASE c.relkind WHEN 'v' THEN 'VIEW' WHEN 'm' THEN 'VIEW' ELSE 'TABLE' END, c.reltuples::bigint, obj_description(c.oid)
        FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace WHERE n.nspname = current_schema() AND c.relkind IN ('r','v','m','p') ORDER BY 1`
      case 'oracle': return `SELECT o.object_name, o.object_type, t.num_rows, c.comments FROM user_objects o
        LEFT JOIN user_tables t ON t.table_name = o.object_name LEFT JOIN user_tab_comments c ON c.table_name = o.object_name
        WHERE o.object_type IN ('TABLE','VIEW') ORDER BY 1`
      case 'mssql': return `SELECT t.name, CASE t.type WHEN 'V' THEN 'VIEW' ELSE 'TABLE' END, (SELECT SUM(p.rows) FROM sys.partitions p WHERE p.object_id = t.object_id AND p.index_id IN (0,1)),
        CAST(ep.value AS NVARCHAR(400)) FROM sys.objects t LEFT JOIN sys.extended_properties ep ON ep.major_id = t.object_id AND ep.minor_id = 0 AND ep.name = 'MS_Description'
        WHERE t.type IN ('U','V') AND SCHEMA_NAME(t.schema_id) = SCHEMA_NAME() ORDER BY 1`
      case 'cubrid': return `SELECT class_name, CASE class_type WHEN 'VCLASS' THEN 'VIEW' ELSE 'TABLE' END, NULL, comment FROM db_class WHERE is_system_class = 'NO' ORDER BY 1`
      default: return `SELECT TABLE_NAME, TABLE_TYPE, TABLE_ROWS, TABLE_COMMENT FROM information_schema.TABLES WHERE TABLE_SCHEMA = DATABASE() ORDER BY TABLE_NAME`
    }
  }
  function columnsSql(d, table) {
    const lit = "'" + String(table).replace(/'/g, "''") + "'"
    const where = table == null ? '' : null
    switch (d) {
      case 'postgres': return `SELECT c.table_name, c.column_name, c.data_type, pgd.description, c.is_nullable, CASE WHEN k.column_name IS NOT NULL THEN 'PRI' ELSE '' END
        FROM information_schema.columns c
        LEFT JOIN pg_catalog.pg_statio_all_tables st ON st.schemaname = c.table_schema AND st.relname = c.table_name
        LEFT JOIN pg_catalog.pg_description pgd ON pgd.objoid = st.relid AND pgd.objsubid = c.ordinal_position
        LEFT JOIN (SELECT kcu.table_name, kcu.column_name FROM information_schema.table_constraints tc JOIN information_schema.key_column_usage kcu
          ON kcu.constraint_name = tc.constraint_name AND kcu.table_schema = tc.table_schema WHERE tc.constraint_type = 'PRIMARY KEY' AND tc.table_schema = current_schema()) k
          ON k.table_name = c.table_name AND k.column_name = c.column_name
        WHERE c.table_schema = current_schema() ${where === '' ? '' : 'AND c.table_name = ' + lit} ORDER BY c.table_name, c.ordinal_position`
      case 'oracle': return `SELECT c.table_name, c.column_name, c.data_type || CASE WHEN c.data_type IN ('VARCHAR2','CHAR','NVARCHAR2','RAW') THEN '(' || c.char_length || ')' WHEN c.data_type = 'NUMBER' AND c.data_precision IS NOT NULL THEN '(' || c.data_precision || ',' || c.data_scale || ')' END,
        m.comments, c.nullable, CASE WHEN p.column_name IS NOT NULL THEN 'PRI' END
        FROM user_tab_columns c LEFT JOIN user_col_comments m ON m.table_name = c.table_name AND m.column_name = c.column_name
        LEFT JOIN (SELECT cc.table_name, cc.column_name FROM user_constraints k JOIN user_cons_columns cc ON cc.constraint_name = k.constraint_name WHERE k.constraint_type = 'P') p
          ON p.table_name = c.table_name AND p.column_name = c.column_name
        ${where === '' ? '' : 'WHERE c.table_name = ' + lit} ORDER BY c.table_name, c.column_id`
      case 'mssql': return `SELECT t.name, c.name, ty.name + CASE WHEN ty.name IN ('varchar','char','nvarchar','nchar','varbinary') THEN '(' + CASE WHEN c.max_length = -1 THEN 'max' ELSE CAST(CASE WHEN ty.name LIKE 'n%' THEN c.max_length/2 ELSE c.max_length END AS VARCHAR) END + ')' ELSE '' END,
        CAST(ep.value AS NVARCHAR(400)), CASE c.is_nullable WHEN 1 THEN 'YES' ELSE 'NO' END,
        CASE WHEN EXISTS (SELECT 1 FROM sys.index_columns ic JOIN sys.indexes i ON i.object_id = ic.object_id AND i.index_id = ic.index_id WHERE i.is_primary_key = 1 AND ic.object_id = c.object_id AND ic.column_id = c.column_id) THEN 'PRI' ELSE '' END
        FROM sys.columns c JOIN sys.objects t ON t.object_id = c.object_id AND t.type IN ('U','V') JOIN sys.types ty ON ty.user_type_id = c.user_type_id
        LEFT JOIN sys.extended_properties ep ON ep.major_id = c.object_id AND ep.minor_id = c.column_id AND ep.name = 'MS_Description'
        WHERE SCHEMA_NAME(t.schema_id) = SCHEMA_NAME() ${where === '' ? '' : 'AND t.name = ' + lit} ORDER BY t.name, c.column_id`
      case 'cubrid': return `SELECT a.class_name, a.attr_name, a.data_type || CASE WHEN a.prec > 0 AND a.data_type IN ('STRING','VARCHAR','CHAR','NUMERIC') THEN '(' || a.prec || ')' ELSE '' END,
        a.comment, CASE a.is_nullable WHEN 'YES' THEN 'YES' ELSE 'NO' END,
        CASE WHEN EXISTS (SELECT 1 FROM db_index i, db_index_key k WHERE i.class_name = a.class_name AND i.is_primary_key = 'YES' AND k.index_name = i.index_name AND k.class_name = i.class_name AND k.key_attr_name = a.attr_name) THEN 'PRI' ELSE '' END
        FROM db_attribute a JOIN db_class c ON c.class_name = a.class_name AND c.is_system_class = 'NO'
        WHERE a.attr_type = 'INSTANCE' ${where === '' ? '' : 'AND a.class_name = ' + lit} ORDER BY a.class_name, a.def_order`
      default: return `SELECT TABLE_NAME, COLUMN_NAME, COLUMN_TYPE, COLUMN_COMMENT, IS_NULLABLE, COLUMN_KEY, COLUMN_DEFAULT, EXTRA FROM information_schema.COLUMNS
        WHERE TABLE_SCHEMA = DATABASE() ${where === '' ? '' : 'AND TABLE_NAME = ' + lit} ORDER BY TABLE_NAME, ORDINAL_POSITION`
    }
  }

  // 외래키: 이 테이블이 가리키는 것 + 이 테이블을 가리키는 것. 행 = [테이블, 컬럼, 참조 테이블, 참조 컬럼, 제약 이름]
  // CUBRID 는 참조 대상을 주는 시스템 뷰가 없어 null(지원 안 함)
  function fkSql(d, table) {
    const lit = "'" + String(table).replace(/'/g, "''") + "'"
    switch (d) {
      case 'postgres': return `SELECT cl.relname, a.attname, cf.relname, af.attname, c.conname
        FROM pg_constraint c JOIN pg_class cl ON cl.oid = c.conrelid JOIN pg_namespace n ON n.oid = cl.relnamespace JOIN pg_class cf ON cf.oid = c.confrelid
        CROSS JOIN LATERAL unnest(c.conkey, c.confkey) AS k(a1, a2)
        JOIN pg_attribute a ON a.attrelid = c.conrelid AND a.attnum = k.a1 JOIN pg_attribute af ON af.attrelid = c.confrelid AND af.attnum = k.a2
        WHERE c.contype = 'f' AND n.nspname = current_schema() AND (cl.relname = ${lit} OR cf.relname = ${lit}) ORDER BY 1, 5`
      case 'oracle': return `SELECT ac.table_name, ac.column_name, rc.table_name, rc.column_name, a.constraint_name
        FROM user_constraints a JOIN user_cons_columns ac ON ac.constraint_name = a.constraint_name
        JOIN user_cons_columns rc ON rc.constraint_name = a.r_constraint_name AND rc.position = ac.position
        WHERE a.constraint_type = 'R' AND (ac.table_name = ${lit} OR rc.table_name = ${lit}) ORDER BY 1, 5, ac.position`
      case 'mssql': return `SELECT tp.name, cp.name, tr.name, cr.name, fk.name
        FROM sys.foreign_keys fk JOIN sys.foreign_key_columns fc ON fc.constraint_object_id = fk.object_id
        JOIN sys.tables tp ON tp.object_id = fc.parent_object_id JOIN sys.columns cp ON cp.object_id = fc.parent_object_id AND cp.column_id = fc.parent_column_id
        JOIN sys.tables tr ON tr.object_id = fc.referenced_object_id JOIN sys.columns cr ON cr.object_id = fc.referenced_object_id AND cr.column_id = fc.referenced_column_id
        WHERE SCHEMA_NAME(tp.schema_id) = SCHEMA_NAME() AND (tp.name = ${lit} OR tr.name = ${lit}) ORDER BY 1, 5`
      case 'cubrid': return null
      default: return `SELECT TABLE_NAME, COLUMN_NAME, REFERENCED_TABLE_NAME, REFERENCED_COLUMN_NAME, CONSTRAINT_NAME FROM information_schema.KEY_COLUMN_USAGE
        WHERE TABLE_SCHEMA = DATABASE() AND REFERENCED_TABLE_NAME IS NOT NULL AND (TABLE_NAME = ${lit} OR REFERENCED_TABLE_NAME = ${lit}) ORDER BY 1, 5, ORDINAL_POSITION`
    }
  }

  // ── 자동완성 키워드(종류별 추가분) ──
  const COMMON = ('SELECT FROM WHERE AND OR NOT IN IS NULL LIKE BETWEEN EXISTS AS ON JOIN LEFT RIGHT INNER OUTER CROSS GROUP BY ORDER ASC DESC ' +
    'HAVING DISTINCT UNION ALL CASE WHEN THEN ELSE END INSERT INTO VALUES UPDATE SET DELETE WITH COUNT SUM AVG MIN MAX COALESCE ' +
    'CAST UPPER LOWER TRIM SUBSTR ROUND OVER PARTITION ROW_NUMBER RANK').split(' ')
  const EXTRA = {
    mariadb: 'LIMIT OFFSET SHOW TABLES COLUMNS DESCRIBE EXPLAIN IFNULL IF CONCAT GROUP_CONCAT DATE_FORMAT STR_TO_DATE NOW CURDATE DATE_ADD DATE_SUB SUBSTRING LENGTH REPLACE ON DUPLICATE KEY',
    mysql: 'LIMIT OFFSET SHOW TABLES COLUMNS DESCRIBE EXPLAIN IFNULL IF CONCAT GROUP_CONCAT DATE_FORMAT STR_TO_DATE NOW CURDATE DATE_ADD DATE_SUB SUBSTRING LENGTH REPLACE ON DUPLICATE KEY',
    postgres: 'LIMIT OFFSET ILIKE RETURNING STRING_AGG ARRAY_AGG TO_CHAR TO_DATE NOW CURRENT_DATE INTERVAL EXTRACT DATE_TRUNC LENGTH CONCAT NULLIF GENERATE_SERIES JSONB',
    oracle: 'ROWNUM ROWID NVL NVL2 DECODE TO_CHAR TO_DATE TO_NUMBER SYSDATE SYSTIMESTAMP TRUNC LISTAGG WITHIN DUAL CONNECT PRIOR START MINUS FETCH FIRST ROWS ONLY OFFSET INSTR LENGTH REGEXP_LIKE MERGE',
    mssql: 'TOP ISNULL IIF GETDATE SYSDATETIME CONVERT FORMAT DATEADD DATEDIFF LEN CHARINDEX STRING_AGG OFFSET FETCH NEXT ROWS ONLY NOLOCK MERGE OUTPUT',
    cubrid: 'LIMIT ROWNUM NVL NVL2 DECODE IFNULL TO_CHAR TO_DATE SYSDATE SYSDATETIME GROUP_CONCAT INSTR LENGTH CONCAT DATE_FORMAT SHOW TABLES COLUMNS DESCRIBE MERGE'
  }
  function keywords(d) { return [...new Set([...COMMON, ...((EXTRA[d] || EXTRA.mariadb).split(' '))])] }

  // ── 버전별 문법 확인(경고만, 실행을 막지 않음) ──
  // test(s: 대문자·주석제거 SQL) → 해당 문법을 썼는가 / ok(d, v) → 이 DB·버전에서 되는가
  const isMy = (d) => d === 'mysql' || d === 'mariadb'
  const RULES = [
    { id: 'limit', test: (s) => /\bLIMIT\s+\d/.test(s), ok: (d) => !['oracle', 'mssql'].includes(d),
      msg: (d, v) => d === 'mssql' ? 'SQL Server 는 LIMIT 대신 SELECT TOP n … 또는 ORDER BY … OFFSET 0 ROWS FETCH NEXT n ROWS ONLY(2012+)' : atLeast(v, '12.1') ? 'Oracle 은 LIMIT 대신 FETCH FIRST n ROWS ONLY' : 'Oracle 11g 이하는 LIMIT 이 없음 → WHERE ROWNUM <= n' },
    { id: 'limitcomma', test: (s) => /\bLIMIT\s+\d+\s*,\s*\d+/.test(s), ok: (d) => isMy(d) || d === 'cubrid', msg: () => 'LIMIT a, b 는 MySQL 계열 문법 → LIMIT b OFFSET a' },
    { id: 'top', test: (s) => /^\s*SELECT\s+(DISTINCT\s+)?TOP\s*\(?\d/.test(s), ok: (d) => d === 'mssql', msg: (d) => d === 'oracle' ? 'TOP 은 SQL Server 문법 → FETCH FIRST n ROWS ONLY / ROWNUM' : 'TOP 은 SQL Server 문법 → LIMIT n' },
    { id: 'fetchfirst', test: (s) => /\bFETCH\s+(FIRST|NEXT)\s+\d+\s+ROWS?\b/.test(s),
      ok: (d, v) => d === 'postgres' || d === 'mssql' || (d === 'oracle' && atLeast(v, '12.1')) || (d === 'mariadb' && atLeast(v, '10.6')) || d === 'cubrid' && false,
      msg: (d) => d === 'oracle' ? 'FETCH FIRST 는 Oracle 12c 부터 → ROWNUM' : d === 'mariadb' ? 'FETCH FIRST 는 MariaDB 10.6 부터 → LIMIT' : 'FETCH FIRST 대신 LIMIT n' },
    { id: 'rownum', test: (s) => /\bROWNUM\b/.test(s), ok: (d) => d === 'oracle' || d === 'cubrid', msg: (d) => d === 'mssql' ? 'ROWNUM 없음 → TOP n 또는 ROW_NUMBER() OVER(…)' : 'ROWNUM 없음 → LIMIT n' },
    { id: 'cte', test: (s) => /^\s*WITH\s+(RECURSIVE\s+)?[A-Z_"`\[][\w$"`\]]*\s*(\([^)]*\)\s*)?AS\s*\(/.test(s),
      ok: (d, v) => d === 'mysql' ? atLeast(v, '8.0') : d === 'mariadb' ? atLeast(v, '10.2.1') : d === 'cubrid' ? atLeast(v, '10.0') : true,
      msg: (d) => d === 'mysql' ? 'WITH(CTE)는 MySQL 8.0 부터' : d === 'mariadb' ? 'WITH(CTE)는 MariaDB 10.2 부터' : 'WITH(CTE)는 CUBRID 10.0 부터' },
    { id: 'recursive', test: (s) => /^\s*WITH\s+RECURSIVE\b/.test(s), ok: (d) => !['oracle', 'mssql'].includes(d), msg: () => 'Oracle·SQL Server 는 RECURSIVE 키워드 없이 WITH 만 씀' },
    { id: 'window', test: (s) => /\)\s*OVER\s*\(/.test(s),
      ok: (d, v) => d === 'mysql' ? atLeast(v, '8.0') : d === 'mariadb' ? atLeast(v, '10.2') : d === 'mssql' ? atLeast(v, '9') : true,
      msg: (d) => d === 'mysql' ? '윈도 함수(OVER)는 MySQL 8.0 부터' : d === 'mariadb' ? '윈도 함수(OVER)는 MariaDB 10.2 부터' : '윈도 함수 미지원 버전' },
    { id: 'jsontable', test: (s) => /\bJSON_TABLE\s*\(/.test(s), ok: (d, v) => d === 'mysql' ? atLeast(v, '8.0.4') : d === 'mariadb' ? atLeast(v, '10.6') : d === 'oracle' ? atLeast(v, '12.1.0') : false, msg: () => 'JSON_TABLE 은 MySQL 8.0.4+ / MariaDB 10.6+ / Oracle 12c+' },
    { id: 'backtick', test: (s, raw) => /`/.test(raw), ok: (d) => isMy(d) || d === 'cubrid', msg: (d) => d === 'mssql' ? '백틱(`) 대신 [이름]' : '백틱(`) 대신 "이름"' },
    { id: 'bracket', test: (s) => /\[[A-Z_][\w ]*\]/.test(s) && !/ARRAY\[/.test(s), ok: (d) => d === 'mssql' || d === 'postgres', msg: () => '[이름] 은 SQL Server 문법' },
    { id: 'pipes', test: (s, raw, b) => /\|\|/.test(b), ok: (d) => !isMy(d), msg: () => 'MySQL 계열에서 || 는 OR 로 동작(문자열 연결은 CONCAT)' },
    { id: 'ifnull', test: (s) => /\bIFNULL\s*\(/.test(s), ok: (d) => isMy(d) || d === 'cubrid', msg: (d) => d === 'oracle' ? 'IFNULL 없음 → NVL / COALESCE' : d === 'mssql' ? 'IFNULL 없음 → ISNULL / COALESCE' : 'IFNULL 없음 → COALESCE' },
    { id: 'nvl', test: (s) => /\bNVL2?\s*\(/.test(s), ok: (d) => d === 'oracle' || d === 'cubrid' || d === 'mariadb' && false, msg: (d) => isMy(d) ? 'NVL 없음 → IFNULL / COALESCE' : d === 'mssql' ? 'NVL 없음 → ISNULL / COALESCE' : 'NVL 없음 → COALESCE' },
    { id: 'isnull', test: (s) => /\bISNULL\s*\(\s*[^,()]+,/.test(s), ok: (d) => d === 'mssql', msg: () => 'ISNULL(a, b) 는 SQL Server 문법 → COALESCE' },
    { id: 'decode', test: (s) => /\bDECODE\s*\(/.test(s), ok: (d) => d === 'oracle' || d === 'cubrid', msg: () => 'DECODE 는 Oracle 문법 → CASE WHEN' },
    { id: 'sysdate', test: (s) => /\bSYSDATE\b(?!\s*\()/.test(s), ok: (d) => d === 'oracle' || d === 'cubrid', msg: (d) => isMy(d) ? 'SYSDATE 는 SYSDATE() 처럼 괄호 필요(또는 NOW())' : d === 'mssql' ? 'SYSDATE 없음 → GETDATE()' : 'SYSDATE 없음 → NOW() / CURRENT_TIMESTAMP' },
    { id: 'now', test: (s) => /\bNOW\s*\(\s*\)/.test(s), ok: (d) => d !== 'oracle' && d !== 'mssql', msg: (d) => d === 'oracle' ? 'NOW() 없음 → SYSDATE / SYSTIMESTAMP' : 'NOW() 없음 → GETDATE()' },
    { id: 'getdate', test: (s) => /\bGETDATE\s*\(/.test(s), ok: (d) => d === 'mssql', msg: () => 'GETDATE() 는 SQL Server 문법' },
    { id: 'dateformat', test: (s) => /\bDATE_FORMAT\s*\(/.test(s), ok: (d) => isMy(d) || d === 'cubrid', msg: (d) => d === 'mssql' ? 'DATE_FORMAT 없음 → FORMAT / CONVERT' : 'DATE_FORMAT 없음 → TO_CHAR' },
    { id: 'tochar', test: (s) => /\bTO_CHAR\s*\(/.test(s), ok: (d) => !isMy(d) && d !== 'mssql', msg: (d) => d === 'mssql' ? 'TO_CHAR 없음 → FORMAT / CONVERT' : 'TO_CHAR 없음 → DATE_FORMAT' },
    { id: 'groupconcat', test: (s) => /\bGROUP_CONCAT\s*\(/.test(s), ok: (d) => isMy(d) || d === 'cubrid', msg: (d) => d === 'oracle' ? 'GROUP_CONCAT 없음 → LISTAGG(… ) WITHIN GROUP (ORDER BY …)' : d === 'mssql' ? 'GROUP_CONCAT 없음 → STRING_AGG (2017+)' : 'GROUP_CONCAT 없음 → STRING_AGG' },
    { id: 'stringagg', test: (s) => /\bSTRING_AGG\s*\(/.test(s), ok: (d, v) => d === 'postgres' || (d === 'mssql' && atLeast(v, '14')), msg: (d) => d === 'mssql' ? 'STRING_AGG 는 SQL Server 2017 부터' : isMy(d) || d === 'cubrid' ? 'STRING_AGG 없음 → GROUP_CONCAT' : 'STRING_AGG 없음 → LISTAGG' },
    { id: 'listagg', test: (s) => /\bLISTAGG\s*\(/.test(s), ok: (d, v) => d === 'oracle' && atLeast(v, '11.2'), msg: (d) => d === 'oracle' ? 'LISTAGG 는 Oracle 11gR2 부터' : 'LISTAGG 는 Oracle 문법' },
    { id: 'ilike', test: (s) => /\bILIKE\b/.test(s), ok: (d) => d === 'postgres', msg: () => 'ILIKE 는 PostgreSQL 문법 → LOWER(x) LIKE …' },
    { id: 'pgcast', test: (s, raw, b) => /[\w)\]'"]::[A-Za-z]/.test(b), ok: (d) => d === 'postgres', msg: () => 'x::타입 은 PostgreSQL 문법 → CAST(x AS 타입)' },
    { id: 'dual', test: (s) => /\bFROM\s+DUAL\b/.test(s), ok: (d) => d !== 'postgres' && d !== 'mssql', msg: () => 'DUAL 없음 → FROM 없이 SELECT 1' },
    { id: 'nofrom', test: (s) => /^\s*SELECT\b(?![\s\S]*\bFROM\b)/.test(s), ok: (d, v) => d !== 'oracle' || atLeast(v, '23'), msg: () => 'Oracle 은 FROM 이 필요 → FROM DUAL' },
    { id: 'minus', test: (s) => /\bMINUS\b/.test(s), ok: (d, v) => d === 'oracle' || d === 'cubrid' || (d === 'mariadb' && atLeast(v, '10.6')), msg: () => 'MINUS 대신 EXCEPT' },
    { id: 'except', test: (s) => /\bEXCEPT\b/.test(s), ok: (d, v) => !(d === 'mysql' && !atLeast(v, '8.0.31')) && !(d === 'mariadb' && !atLeast(v, '10.3')) && !(d === 'oracle' && !atLeast(v, '21')), msg: (d) => d === 'oracle' ? 'Oracle 21c 이전은 EXCEPT 대신 MINUS' : 'EXCEPT 는 MySQL 8.0.31 / MariaDB 10.3 부터' },
    { id: 'connectby', test: (s) => /\bCONNECT\s+BY\b/.test(s), ok: (d) => d === 'oracle' || d === 'cubrid', msg: () => 'CONNECT BY 는 Oracle·CUBRID 문법 → WITH RECURSIVE' },
    { id: 'ondup', test: (s) => /\bON\s+DUPLICATE\s+KEY\b/.test(s), ok: (d) => isMy(d) || d === 'cubrid', msg: (d) => d === 'postgres' ? 'ON DUPLICATE KEY 없음 → ON CONFLICT … DO UPDATE' : 'ON DUPLICATE KEY 없음 → MERGE' },
    { id: 'onconflict', test: (s) => /\bON\s+CONFLICT\b/.test(s), ok: (d) => d === 'postgres', msg: () => 'ON CONFLICT 는 PostgreSQL 문법' },
    { id: 'merge', test: (s) => /^\s*MERGE\s+INTO\b/.test(s), ok: (d, v) => !isMy(d) && !(d === 'postgres' && !atLeast(v, '15')), msg: (d) => d === 'postgres' ? 'MERGE 는 PostgreSQL 15 부터' : 'MERGE 없음 → INSERT … ON DUPLICATE KEY UPDATE' },
    { id: 'returning', test: (s) => /\bRETURNING\b/.test(s), ok: (d, v) => d === 'postgres' || d === 'oracle' || (d === 'mariadb' && atLeast(v, '10.5')), msg: (d) => d === 'mssql' ? 'RETURNING 대신 OUTPUT' : d === 'mariadb' ? 'RETURNING 은 MariaDB 10.5 부터(INSERT/REPLACE)' : 'RETURNING 미지원' },
    { id: 'regexplike', test: (s) => /\bREGEXP_LIKE\s*\(/.test(s), ok: (d, v) => d === 'oracle' || (d === 'mysql' && atLeast(v, '8.0.4')) || d === 'cubrid' && atLeast(v, '11'), msg: (d) => isMy(d) ? 'REGEXP_LIKE 대신 컬럼 REGEXP \'패턴\'' : d === 'postgres' ? 'REGEXP_LIKE 대신 컬럼 ~ \'패턴\'' : 'REGEXP_LIKE 미지원' },
    { id: 'nolock', test: (s) => /\bWITH\s*\(\s*NOLOCK\s*\)/.test(s), ok: (d) => d === 'mssql', msg: () => 'WITH (NOLOCK) 은 SQL Server 문법' },
    { id: 'dq', test: (s, raw) => /=\s*"[^"]*"/.test(raw), ok: (d) => isMy(d), msg: () => '"…" 는 문자열이 아니라 이름(식별자)으로 해석됨 → \'…\'' }
  ]
  /** 문법 경고 목록 [{id,msg}] */
  function lint(sql, d, ver) {
    if (!d || !sql || !sql.trim()) return []
    const b = blank(sql, d)
    const s = b.toUpperCase()
    const out = []
    for (const r of RULES) {
      try { if (r.test(s, sql, b) && !r.ok(d, ver)) out.push({ id: r.id, msg: r.msg(d, ver) }) } catch { /* 규칙 오류는 무시 */ }
    }
    return out
  }

  globalThis.SqlDialect = { NAMES, label, nums, atLeast, blank, verb, multiple, selectFirst, quote: qi, tablesSql, columnsSql, fkSql, keywords, lint }
})()
