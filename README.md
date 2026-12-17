# DB 보기 (Orca 플러그인)

Orca 오른쪽 사이드바에서 DB 를 보는 패널. 프로젝트 설정 파일에서 접속 정보를 자동으로 찾는다.

- 지원 DB: MariaDB · MySQL · PostgreSQL · Oracle(12c 이상) · SQL Server · CUBRID
- 접속 정보: 프로젝트 폴더 아래 `application*.properties` / `*.yml` (또는 `spring-*-application.properties`,
  `globals*.properties` 등)의 `….url = jdbc:…` 와 같은 앞부분의 `username` / `password`
- 안전: 운영 DB 는 조회만(쓰기는 접속 전에 차단), 개발 DB 쓰기는 한 번 더 확인 후 트랜잭션으로.
  "개발 DB 주소" 목록(⚙ 설정)에 없는 주소는 모두 운영으로 보고 조회만 허용. 운영 설정 파일(prod·real·live 등)도 조회만.
- SQL: 커서가 있는 문장만 실행, 자동완성(테이블·별칭.컬럼·키워드), DB 종류·버전에 맞지 않는 문법 경고
  (예: Oracle 11g 의 LIMIT, MySQL 5.7 의 WITH, SQL Server 2016 의 STRING_AGG)
- 결과: 정렬, 찾기, 엑셀용 복사, CSV 저장
- 새로고침: 테이블 탭의 ⟳ 는 테이블·컬럼·자동완성을 DB 에서 다시 읽는다(목록 아래에 몇 시 기준인지 표시).
  CREATE·ALTER·DROP 등을 실행하면 자동으로 다시 읽는다. 맨 위 ↻ 는 설정 파일(접속 목록)을 다시 읽는다.
- 외래키: 테이블을 고르면 컬럼 표에 「참조(FK)」, 아래에 「가리키는 테이블」·「이 테이블을 가리키는 곳」. 누르면 그 테이블로, ⧉ 는 JOIN 문을 SQL 칸에 추가 (CUBRID 는 미지원).
- 넓은 화면·여러 창: 맨 위 ⧉ 「새 SQL 창」은 ~/DB워크시트/쿼리 N.dbsql 을 만들어 Orca 편집기 탭으로 연다(왼쪽 테이블, 오른쪽 SQL·결과).
  탭마다 접속과 SQL 이 따로 있고 파일로 저장된다(⌘S). .dbsql 파일은 어디 있든 이 편집기로 열린다. 패널의 경계선은 끌어서 크기 조절.
- 매퍼(MyBatis): 「매퍼」 탭에서 프로젝트의 매퍼 XML 문장을 검색해 고르면 파라미터 칸이 뜨고, 값을 넣는 즉시 실행할 SQL 이 조립된다
  (`<if>`·`<choose>`·`<where>`·`<set>`·`<trim>`·`<foreach>`·`<include>`(+property)·`<bind>`·`_databaseId`). 빈칸 = null, `''` = 빈 글자,
  목록은 `A,B` 또는 JSON(`[{"id":1}]`). 실행 ▶ 은 SQL 칸에 붙여 실행(운영은 조회만 그대로). 넣은 값은 문장마다 기억.
  한 글자 비교(`x == 'Y'`)처럼 실제 MyBatis 에서 오류 나는 조건식, 모르는 메서드, 비어 있는 `${}` 는 경고. 「원본 열기」는 XML 의 그 줄을 Orca 편집기로.
- DBeaver 로 열기: 개발 접속 옆 「DBeaver」 버튼, 또는 Orca 안에서 못 붙을 때 나오는 버튼으로 같은 접속을 DBeaver 에서 연다
  (임시 접속, 저장 안 함, SQL 편집기까지 열림). 운영 접속은 쓰기를 막을 수 없어 열지 않는다. DBeaver 가 /Applications 에 있어야 함.

## 설치

빌드는 필요 없다. `dist/worker.mjs` 에 DB 드라이버가 모두 들어 있다.

1. Orca 터미널에서

   ```sh
   orca plugin install sooyounpark.db-viewer          # Orca 커뮤니티 목록에서
   orca plugin install sooyounPark/orca-db-viewer   # 또는 저장소에서 바로
   orca plugin install ~/orca-plugins/db-viewer      # 또는 받아 둔 폴더에서
   ```

   승인이 필요하다는 답과 함께 `--approve <지문>` 이 붙은 명령이 나온다. 권한
   (저장소·비밀 저장소)을 확인하고 그 명령을 그대로 다시 실행한다.
   고쳐 가며 쓸 거면 `install` 대신 `orca plugin dev load ~/orca-plugins/db-viewer` (같은 방식으로 승인).
2. 오른쪽 사이드바의 데이터베이스 아이콘 → **DB 보기**
3. ⚙ 설정에서 그 컴퓨터에 맞게 바꾼다
   - 프로젝트 폴더: 기본값 `~/IdeaProjects` (Windows 예: `C:\Users\me\IdeaProjects`)
   - 쓰기를 허용할 개발 DB 주소: 기본값 `localhost`, `127.0.0.1` (회사 개발 DB 주소는 여기에 추가)
4. 비밀번호가 `ENC(…)` 로 암호화돼 있거나 없는 접속은 패널에서 한 번 입력하면 그 컴퓨터의 Orca 비밀 저장소에 암호화해 보관한다
   (비밀번호는 다른 컴퓨터로 옮겨지지 않는다).

## 알려진 제한

- Oracle 11g 이하는 연결 불가: Oracle 클라이언트(네이티브 라이브러리)가 필요한데 Orca 앱 보안 정책이 불러오기를 막는다. → 「DBeaver 로 열기」 사용.
- SQL Server·CUBRID 에는 "읽기 전용 트랜잭션"이 없어, 조회도 트랜잭션 안에서 실행한 뒤 항상 되돌린다(ROLLBACK).
- 한 번에 최대 1,000행. 결과가 아주 크면 더 일찍 잘린다(Orca 응답 크기 한도 1MiB).

## 고치고 다시 빌드

워커(`src/worker.ts`, `drivers.ts`, `profiles.ts`)를 고치면 번들을 다시 만든다. 패널(`panel.*`, `complete.js`, `dialect.js`)은 빌드 없이 바로 반영된다.

```sh
npm install        # 처음 한 번 (esbuild·DB 드라이버)
npm run build      # → dist/worker.mjs
orca plugin dev reload .
```

파일 구성: `src/worker.ts` 요청 처리 · `src/mybatis.ts` 매퍼 읽기·SQL 조립 · `src/mapper.js` 매퍼 탭 · `src/drivers.ts` DB 종류별 연결 · `src/profiles.ts` 설정 파일 읽기 ·
`src/dialect.js` DB 종류·버전별 문법(패널·워커 공용) · `src/complete.js` 자동완성 · `src/panel.*` 화면
