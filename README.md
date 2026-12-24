# DB Viewer for Orca (DB 보기)

![DB Viewer for Orca](src/assets/cover.png)

**Spring 프로젝트 설정 파일만으로 DB · MyBatis 매퍼 · 로그 · API 를 Orca 한 패널에서.**
A database panel for [Orca](https://orca.dev) that reads the DB connections from your Spring project's settings — no setup, no copy-pasting JDBC URLs.

```sh
orca plugin install sooyounpark.db-viewer
```

| | |
|---|---|
| **DB** | MySQL · MariaDB · PostgreSQL · Oracle 12c+ · SQL Server · CUBRID — 접속 정보는 `application*.properties` / `*.yml` 에서 자동으로 |
| **안전 Safety** | 개발 DB 쓰기는 한 번 더 확인 후 트랜잭션으로. 운영 DB 쓰기는 확인창에 DB 이름을 직접 입력해야 실행(버튼 한 번으로는 실행 안 됨). Writes to production run only after you type the database name to confirm. |
| **매퍼 MyBatis** | 매퍼 XML 문장을 골라 값만 넣으면 실행할 SQL 이 바로 조립된다 (`if`·`choose`·`where`·`foreach`·`include`·`bind`…) |
| **로그 Logs** | Tomcat·Spring Boot 로그의 에러 모음, 스택트레이스 → 소스 줄, 로그 속 SQL → SQL 칸, MyBatis 오류 → 매퍼 |
| **API** | 컨트롤러(`@GetMapping`·`@PostMapping`…)를 읽어 목록을 만들고, 값·본문 넣어 localhost 로 보낸다 |

## 화면 Screenshots

**테이블 · SQL** — 컬럼·외래키·자동완성·DB 버전별 문법 경고, 결과 정렬·찾기·엑셀 복사·CSV
![tables](src/assets/shot-1-tables.png)

**MyBatis 매퍼** — 문장을 검색해 고르고 파라미터를 넣으면 SQL 이 조립되어 바로 실행
![mapper](src/assets/shot-2-mapper.png)

**로그** — 같은 예외·같은 코드 줄끼리 묶은 에러 모음, 「매퍼: 문장」·「SQL 칸에 넣기」, 따라가기
![logs](src/assets/shot-3-logs.png)

**API** — 경로 변수·쿼리·본문 JSON 틀(DTO 필드에서 자동), 로그인 세션 쿠키 유지, curl 복사
![api](src/assets/shot-4-api.png)

## 기능 자세히 Features

- **접속 찾기**: 프로젝트 폴더 아래 `application*.properties` / `*.yml` (또는 `spring-*-application.properties`, `globals*.properties` 등)의
  `….url = jdbc:…` 와 같은 앞부분의 `username` / `password`. 비밀번호가 `ENC(…)` 거나 없으면 패널에서 한 번 넣으면 Orca 비밀 저장소에 암호화해 보관.
- **운영 판별**: "개발 DB 주소" 목록(⚙ 설정)에 없는 주소는 모두 운영으로 본다. 운영 설정 파일(prod·real·live 등)도 운영. 운영 쓰기는 DB 이름 입력 확인 후에만(워커가 다시 검사).
- **SQL**: 커서가 있는 문장만 실행, 자동완성(테이블·별칭.컬럼·키워드), DB 종류·버전에 맞지 않는 문법 경고
  (예: Oracle 11g 의 LIMIT, MySQL 5.7 의 WITH, SQL Server 2016 의 STRING_AGG). 한 번에 최대 1,000행.
- **여러 문장 실행**: ⇧⌘Enter(「범위 넓히기」)를 누를 때마다 범위가 문장 → 단락(빈 줄) → 절(`-- [1]` 같은 제목 줄) → 전체로 넓어지고,
  ⌘Enter 로 그 범위를 위에서부터 차례로 실행. 드래그한 범위도 같다. 쓰기는 범위당 한 번 확인, 운영은 쓰기가 하나라도 있으면 실행 안 함, 오류 나면 멈춤.
  커서가 `;` 뒤 줄 끝이나 그 아래 빈 줄이면 위 문장을 실행한다.
- **외래키**: 「가리키는 테이블」·「이 테이블을 가리키는 곳」, 누르면 그 테이블로, ⧉ 는 JOIN 문 추가 (CUBRID 미지원).
- **배치**: 넓은 화면(패널 900px·워크시트 760px 이상)에서는 목록 · 상세 · SQL 입력 · 실행 결과가 칸으로 나뉜다(API 탭은 목록 · 요청 · 응답).
  IDE처럼 칸 제목을 끌어 다른 칸의 위·아래·왼쪽·오른쪽 가장자리에 놓으면 그 칸이 그 방향으로 나뉘어 들어가고, 가운데에 놓으면 자리가 바뀐다.
  창 전체 가장자리에 놓으면 그쪽 끝을 통째로 쓴다. 칸 사이 경계는 모두 끌어 크기를 조절한다(두 번 누르면 반반).
  배치는 탭마다 저장되고 제목을 두 번 누르면 처음 배치로.
- **워크시트**: 맨 위 ⧉ 「새 SQL 창」은 `.dbsql` 파일을 Orca 편집기 탭으로 연다(넓으면 위와 같은 칸 배치). 탭마다 접속·SQL 이 따로 저장된다.
- **매퍼**: 빈칸 = null, `''` = 빈 글자, 목록은 `A,B` 또는 JSON. 넣은 값은 문장마다 기억. 실제 MyBatis 에서 오류 날 조건식(`x == 'Y'` 한 글자 비교),
  모르는 메서드, 비어 있는 `${}` 는 경고. 「원본 열기」는 XML 의 그 줄을 Orca 편집기로.
- **로그**: IDE(IntelliJ)로 띄운 Tomcat 의 logs, 프로젝트의 `logs/`, 집·바탕화면의 `apache-tomcat*/logs` 를 자동으로 찾고,
  「열기…」로 아무 로그 파일·폴더나 연다(경로·고르기 창·끌어 놓기). `.gz` 가능, 큰 파일은 끝 16MB. 「따라가기」는 2초마다 늘어난 부분만 읽는다.
  열쇠·비밀 파일(`~/.ssh`, `.env`, `*.pem` 등)은 열지 않는다.
- **API**: 서버 주소는 IDE Tomcat·`server.port` 로 추정하고 프로젝트마다 기억. 로그인 API 를 한 번 보내면 받은 쿠키를 이후 요청에 붙인다.
  파일 파라미터는 multipart 로(50MB 까지). 5xx 면 「로그 보기」로 그 프로젝트의 최근 에러. **보낼 수 있는 곳은 localhost 와 ⚙ 설정의 개발 주소뿐.**
- **DBeaver 로 열기**: 같은 개발 접속을 DBeaver 에서 연다(임시 접속, 저장 안 함). 운영 접속은 열지 않는다.

## 설치 Install

```sh
orca plugin install sooyounpark.db-viewer          # Orca 커뮤니티 목록에서 (from the community catalog)
orca plugin install sooyounPark/orca-db-viewer    # 또는 저장소에서 바로 (or straight from GitHub)
```

승인이 필요하다는 답과 함께 `--approve <지문>` 이 붙은 명령이 나온다. 권한(저장소·비밀 저장소)을 확인하고 그 명령을 그대로 다시 실행한다.
Orca 앱의 플러그인 목록에서 **DB Viewer** 를 검색해 설치해도 된다.

1. 오른쪽 사이드바의 데이터베이스 아이콘 → **DB 보기**
2. ⚙ 설정에서 그 컴퓨터에 맞게:
   - 프로젝트 폴더 — 기본값 `~/IdeaProjects` (Windows 예: `C:\Users\me\IdeaProjects`)
   - 쓰기를 허용할 개발 DB 주소 — 기본값 `localhost`, `127.0.0.1` (팀 개발 DB 주소는 여기에 추가)
   - 로그 폴더·파일 더하기 (선택)

## 알려진 제한 Limitations

- Oracle 11g 이하는 연결 불가(Oracle 네이티브 클라이언트가 필요한데 Orca 보안 정책이 막는다) → 「DBeaver 로 열기」.
- SQL Server·CUBRID 는 "읽기 전용 트랜잭션"이 없어, 조회도 트랜잭션 안에서 실행한 뒤 항상 되돌린다(ROLLBACK).
- 결과가 아주 크면 1,000행보다 일찍 잘린다(Orca 응답 크기 한도 1MiB).
- IDE 콘솔에만 찍히는 로그는 파일이 없어 볼 수 없다 — IntelliJ 실행 설정 → Logs → 「Save console output to file」 로 파일을 만들면 열 수 있다.

## 고치고 다시 빌드 Build

빌드 없이 쓸 수 있다(`dist/worker.mjs` 에 DB 드라이버가 모두 들어 있다). 워커(`src/*.ts`)를 고쳤을 때만:

```sh
npm install        # 처음 한 번 (esbuild·DB 드라이버)
npm run build      # → dist/worker.mjs, src/sheet.html
orca plugin dev load .
```

파일 구성: `src/worker.ts` 요청 처리 · `src/drivers.ts` DB 종류별 연결 · `src/profiles.ts` 설정 파일 읽기 ·
`src/mybatis.ts` / `src/mapper.js` 매퍼 · `src/logs.ts` / `src/logs.js` 로그 · `src/api.ts` / `src/api.js` API ·
`src/dialect.js` DB 종류·버전별 문법 · `src/complete.js` 자동완성 · `src/panel.*` 화면 (`src/sheet.html` 은 `panel.html` 에서 만들어진다)

## License

MIT
