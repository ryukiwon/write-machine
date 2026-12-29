# write-machine

공연 일정과 티켓 오픈 소식을 모아, 장르별 X 계정에 정해진 시각마다 글을 올리는 자동 게시 백엔드입니다.

공공 API와 예매처 공지에서 자료를 모으고, 계정마다 알릴 소식을 고르고, 글과 상품 댓글을 올린 뒤 결과를 기록합니다. 개인 PC에서 사람 없이 돌아가는 프로그램이라, **PC가 꺼지거나 연결이 끊겨도 글을 빠뜨리거나 두 번 올리지 않는 것**에 가장 신경 썼습니다.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/images/today-dark.png">
  <img src="docs/images/today-light.png" alt="대시보드 첫 화면. 다음 게시 시각, 모은 공연 수, 계정마다 다음에 올릴 글, 마지막 실행의 단계별 결과가 보인다.">
</picture>

<sub>2026년 12월 29일 시험 모드 화면 · 공연 정보 출처: (재)예술경영지원센터 공연예술통합전산망(www.kopis.or.kr)</sub>

## 한눈에 보기

| | |
|---|---|
| 기간 | 2026.12 ~ 진행 중 |
| 구분 | 개인 프로젝트. 기획, 기능과 운영 규칙 결정, 결과 확인은 직접 하고 설계와 코드는 Claude Code와 함께 만들었습니다 |
| 기술 | Node.js 24, SQLite, X API v2(OAuth 2.0 PKCE), Windows 작업 스케줄러. 외부 패키지 없이 Node.js 기본 모듈만 씁니다 |
| 규모 | 앞으로 다섯 달의 공연 1,001건을 받아 950건을 14개 장르로 나누고, 예매처와 공연장 9곳의 티켓 공지를 함께 봅니다 (2026.12.29 기준) |
| 시험 | 자동 시험 129개 |
| 상태 | 수집과 예약 실행은 켜 두고 지켜보는 중이고, 게시는 시험 모드입니다. **실제 X 계정에는 아직 올리지 않았습니다** |

## 구조

```mermaid
flowchart TB
  clock["Windows<br/>작업 스케줄러"] --> round["예약 실행<br/>계정을 차례로"]
  browser["대시보드 화면"] <-->|로컬 JSON API| server["대시보드 서버<br/>127.0.0.1"]
  round --> pipe
  server -->|지금 올리기| pipe
  kopis["KOPIS<br/>공공 API"] --> pipe
  notice["예매처·공연장<br/>티켓 공지 9곳"] --> pipe
  pipe["게시 파이프라인<br/>수집 → 고르기<br/>상품 → 글쓰기<br/>게시 → 댓글"]
  pipe <--> db[("SQLite<br/>일정, 계정, 기록")]
  pipe --> x["X API v2<br/>OAuth 2.0"]
```

- 정해진 시각의 게시는 작업 스케줄러가 부르는 별도 프로세스가 맡습니다. 대시보드를 닫아도 계속 돌아갑니다.
- 두 프로세스는 서로를 부르지 않고 SQLite로 상태를 나눕니다. 화면은 어느 쪽이 올린 글이든 똑같이 보여 줍니다.
- 글 하나는 여섯 단계를 거치고, 단계마다 결과를 저장합니다. 어디에서 왜 멈췄는지 화면에 그대로 나옵니다.

## 핵심 설계

### 1. 같은 글을 두 번 올리지 않기

글을 보내는 도중에 연결이 끊기면 올라갔는지 알 수 없습니다. 그냥 다시 보내면 같은 글이 두 번 올라갈 수 있습니다.

- **자리 잡기**: `posts`에 `UNIQUE (account, slot)`을 걸고, `BEGIN IMMEDIATE` 트랜잭션 안에서 게시 시각 하나를 먼저 차지합니다. 예약 실행과 화면의 ‘지금 올리기’가 겹쳐도 한쪽만 진행합니다.
- **보낸 표시**: 보내기 **전에** 표시(`send_key`)를 저장합니다. 다음에 이 표시가 남아 있으면 내 최근 글부터 조회해서, 이미 올라갔으면 그 글을 이어받고 없을 때만 다시 보냅니다. 다음 실행에서 다시 보낼 때는 ‘D-3’ 같은 말이 틀리지 않도록 글을 새로 씁니다.
- **댓글 따로**: 본문은 올라갔는데 댓글만 실패하면 댓글만 다시 답니다.

```mermaid
flowchart LR
  claim["게시 시각<br/>차지하기"] --> mark["보낸 표시<br/>저장"]
  mark --> send["X에<br/>보내기"]
  send -->|답이 옴| save["글 번호<br/>저장"]
  send -->|연결이 끊김| look{"내 최근 글에<br/>이미 있나?"}
  look -->|있음| save
  look -->|없음| send
  save --> reply["댓글<br/>보내기"]
```

코드 [`src/pipeline.js`](src/pipeline.js) · 시험 [`test/pipeline.test.js`](test/pipeline.test.js)의 ‘보내는 도중 끊겨도 글이 두 번 올라가지 않는다’. 가짜 X 서버가 글을 저장한 뒤 답을 주지 않고 연결을 끊습니다.

### 2. PC가 꺼져 있던 동안의 글 이어서 올리기

개인 PC는 게시 시각에 꺼져 있을 수 있습니다.

- 할 일을 큐에 쌓지 않고, 지난 7일의 게시 시각에서 이미 끝난 시각을 빼서 빠진 글을 그때그때 계산합니다. 며칠을 꺼 두어도 맞춰야 할 상태가 없습니다.
- 밀린 글이 한꺼번에 쏟아지지 않게, 오전 9시부터 밤 10시 사이에 한 시간마다 계정별로 하나씩 올립니다. 하루 최대 개수와 글 사이 간격도 지킵니다.
- 지난 소식을 뒤늦게 올리지 않고, 올리는 그때의 소식으로 새로 씁니다.
- 30분 넘게 소식이 없는 실행은 멈춘 것으로 보고, 다음 실행이 정리한 뒤 이어서 처리합니다.

코드 [`src/schedule.js`](src/schedule.js), [`src/round.js`](src/round.js) · 시험은 시각을 바꿔 가며 "노트북이 이틀 꺼져 있던" 며칠을 몇 초 만에 돌려 봅니다.

### 3. 마감이 빠른 소식부터 알리기

공연은 전날까지 알려야 쓸모가 있는데, 계정마다 하루에 올릴 수 있는 글 수는 정해져 있습니다. 처음에는 후보마다 점수를 매겨 가장 높은 것을 올렸습니다. 12월 공연으로 되돌려 보니 계정을 8개로 늘려도 30%밖에 알리지 못했습니다.

- 공연 날짜를 마감으로 보고, 날짜가 가까운 이름부터 알립니다.
- 남은 게시 횟수로 모두 마감 전에 알릴 수 있는지 계산하고, 모자랄 때만 여러 공연을 한 글로 묶습니다.
- 앞으로 2주를 보여 주는 ‘업로드 예정’ 화면도 같은 함수로 계산합니다. 새 소식이 들어오지 않으면 화면에서 본 대로 올라갑니다.

| 계정 8개로 돌린 규칙 | 공연 전에 알린 12월 공연 334건의 비율 |
|---|---|
| 처음 규칙, 하루 한 번 | 100건 (30%) |
| 지금 규칙, 하루 한 번 | 316건 (95%) |
| 지금 규칙, 소식이 많은 두 계정만 하루 두 번 | **332건 (99%)** |

> 실제로 올린 결과가 아니라, 12월 1일부터 28일까지를 그날까지 KOPIS에 등록된 공연만 보여 주며 하루씩 다시 돌려 본 값입니다. 뮤지컬·연극·클래식은 예매 순위 50위 안이거나 이름난 공연만 셌고, 지난 티켓 공지는 구할 수 없어서 뺐습니다.

코드 [`src/topics.js`](src/topics.js), [`src/plan.js`](src/plan.js)

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/images/plan-dark.png">
  <img src="docs/images/plan-light.png" alt="업로드 예정 화면. 날짜별로 어느 계정에 어떤 글이 올라갈지 목록으로 보이고, 고른 글의 본문을 미리 볼 수 있다.">
</picture>

<sub>업로드 예정. 글을 바꾸거나 고치거나 다른 시각으로 옮길 수 있습니다. · 공연 정보 출처: (재)예술경영지원센터 공연예술통합전산망(www.kopis.or.kr)</sub>

### 4. 틀린 소식을 올리지 않기

공연 제목에 든 이름만 믿으면 이름이 같은 다른 가수로 잘못 알리게 됩니다. 실제로 해외 밴드 ‘웬디 완더’를 가수 ‘웬디’로 알아본 적이 있습니다. 날짜도 받아 둔 뒤에 바뀝니다.

```mermaid
flowchart LR
  read["새로 받은<br/>공연, 티켓"] --> doubt{"이름, 날짜,<br/>장소가 맞나?"}
  doubt -->|맞음| post["글로<br/>올리기"]
  doubt -->|의심스러움| ask["사람에게<br/>묻기"]
  ask -->|맞다고 대답| post
  post --> watch{"올린 뒤에<br/>바뀌었나?"}
  watch -->|바뀜| fix["그 글에 댓글로<br/>바로잡기"]
```

- **이름**: 제목에서 이름 앞뒤에 붙은 말, KOPIS의 내한 표시, 출연진을 맞춰 봅니다. 사람이 맞다고 하면 주최사까지 기억해서 같은 것을 다시 묻지 않습니다.
- **날짜와 장소**: KOPIS와 예매처가 같은 공연을 다르게 적었으면 둘 다 멈춥니다.
- **올린 뒤**: 글에 적은 날짜, 시각, 장소를 남겨 두고 새로 받은 것과 견줍니다. 바뀌었으면 댓글을 한 번만 답니다. 알린 공연이 KOPIS에서 사라지면 취소됐다고 넘겨짚지 않고 사람에게 묻습니다.
- 의심은 저장하지 않고 볼 때마다 다시 계산합니다. KOPIS나 예매처가 내용을 고치면 질문이 저절로 없어지고, 그동안 빈 시각에는 다음 소식이 올라갑니다.

코드 [`src/checks.js`](src/checks.js), [`src/facts.js`](src/facts.js), [`src/fixes.js`](src/fixes.js) · 시험 [`test/checks.test.js`](test/checks.test.js)

## 그 밖에 푼 문제

| 문제 | 해결 | 코드 |
|---|---|---|
| 대시보드와 예약 실행이 같은 DB를 씀 | WAL과 `busy_timeout`을 쓰고, 계정은 바뀐 칸만 `UPDATE`해서 서로 적은 값을 지우지 않게 했습니다 | [`db.js`](src/db.js), [`accounts.js`](src/accounts.js) |
| X의 갱신 토큰은 한 번 쓰면 바뀜 | 새 토큰을 받자마자 임시 파일에 쓰고 이름을 바꿔 저장합니다. 끝나기 60초 전부터 미리 받고, 401이 오면 한 번만 다시 받습니다 | [`x.js`](src/platforms/x.js), [`secrets.js`](src/secrets.js) |
| 다시 하면 될 오류와 사람이 고쳐야 할 오류가 섞임 | 연결 끊김·429·5xx는 30초, 2분, 5분, 15분 뒤에 다시 시도합니다. 로그인이 풀렸거나 계정이 잠기면 연결을 끊고, 다시 연결할 때까지 X를 부르지 않습니다 | [`http.js`](src/http.js), [`pipeline.js`](src/pipeline.js) |
| 수집처 한 곳이 멈춤 | 곳마다 따로 처리해 나머지는 계속 받고, 멈춘 곳은 전에 받은 자료를 씁니다. 빈 목록이 오면 믿지 않고 자료를 지키며, 사흘 넘게 새 일정을 못 받으면 게시를 멈춥니다 | [`collect.js`](src/collect.js) |
| 요청이 이어지면 KOPIS가 잠깐 막음 | 5초, 20초, 60초를 기다렸다가 다시 묻습니다. 그래도 막혀 있으면 전에 받은 일정으로 글을 올리고, 한 시간마다 다시 받아 봅니다 | [`kopis.js`](src/sources/kopis.js), [`round.js`](src/round.js) |
| 받아 둔 사이에 일정이 바뀜 | 공연이 가까울수록 자주(12시간, 3일, 7일마다) 다시 확인하고, 글에 담을 공연과 티켓은 올리기 직전에도 확인합니다(몇 시간 안에 본 것은 빼고) | [`collect.js`](src/collect.js), [`pipeline.js`](src/pipeline.js) |
| 혼자 도는 프로그램이라 실패해도 모름 | 글이 올라가지 않으면 Windows 알림을 띄웁니다. 같은 글이 되풀이해서 실패할 때는 처음 한 번만 알립니다 | [`notify.js`](src/notify.js) |
| 공지마다 날짜를 다르게 적음 | ‘오후 2시’, `2:00PM`, 해가 없는 날짜, 선예매와 일반예매를 읽는 규칙을 한곳에 모아 9곳이 함께 씁니다 | [`notice.js`](src/sources/notice.js) |
| 여러 곳이 같은 티켓을 알림 | 여는 시각이 같고 이름과 공연 기간이 겹치면 하나로 묶고, 살 수 있는 곳을 함께 적습니다 | [`topics.js`](src/topics.js) |
| 다른 웹사이트가 로컬 서버를 부를 수 있음 | 127.0.0.1에만 열고 Host, Origin, Content-Type을 확인합니다. 키는 저장소 밖에 두고 화면에는 채워졌는지만 알려 줍니다 | [`server.js`](src/server.js) |

## 개선 기록

| 날짜 | 고친 것 |
|---|---|
| 2026.12.29 | 장르를 3개에서 14개로, 계정을 1개에서 8개로 늘렸습니다. 글 고르는 순서를 바꿔 공연 전에 알리는 비율을 30%에서 95%로 높였습니다(모의 실행). 못 올린 글 이어 올리기, 의심스러운 공연 걸러내기, 바로잡는 댓글, 실패 알림을 더했습니다 |
| 2026.12.28 | 첫 버전을 만들고 KOPIS의 실제 공연을 연결했습니다. 가수를 잘못 알아본 두 건을 바로잡고, 대시보드를 읽기 쉽게 고치고, 상품 주소를 내 제휴 링크로 바꾸는 기능을 더했습니다 |

고치기 전과 후를 견준 표와 남은 개선점은 [개선 기록](docs/개선기록.md)에 있습니다.

## 데이터 모델

```mermaid
erDiagram
  shows }o--o{ posts : "담은 공연"
  openings }o--o{ posts : "담은 티켓"
  accounts ||--o{ posts : "올린 글"
  accounts ||--o{ pins : "미리 정한 글"
  shows ||--o{ changes : "바뀐 일정"

  shows {
    TEXT id PK "KOPIS 번호"
    TEXT start_date
    TEXT venue
    TEXT category
    TEXT organizer "주최, 기획사"
    TEXT checked_at "확인한 때"
  }
  openings {
    TEXT id PK
    TEXT site
    TEXT open_at "일반예매"
    TEXT presale_at "선예매"
  }
  accounts {
    INTEGER id PK
    TEXT categories "맡은 장르"
    TEXT times "게시 시각"
    TEXT mode "test, live"
    INTEGER removed "지운 표시"
  }
  posts {
    INTEGER id PK
    INTEGER account UK "slot과 한 쌍"
    TEXT slot UK "게시 시각"
    TEXT status
    TEXT steps "단계별 결과"
    TEXT items "담은 소식"
    TEXT send_key "보낸 표시"
    TEXT main_id "본문 번호"
    TEXT reply_id "댓글 번호"
    TEXT facts "글에 적은 날짜, 장소"
    TEXT fixes "바로잡는 댓글"
  }
  pins {
    INTEGER account PK
    TEXT slot PK
    TEXT kind
    TEXT text "고친 문구"
    TEXT facts "고칠 때 날짜, 장소"
  }
  changes {
    INTEGER id PK
    TEXT show
    TEXT fact "날짜, 시각, 장소"
    TEXT old_value
    TEXT new_value
  }
```

이 밖에 상품 링크(`links`), 설정(`settings`), 직접 더한 아티스트(`artists`), 올리지 않기로 한 글(`hidden`), 의심스러운 공연에 사람이 한 대답(`answers`) 표가 있습니다. 전체 정의는 [`src/db.js`](src/db.js)에 있습니다.

<details>
<summary><b>로컬 API</b></summary>

대시보드만 쓰는 API입니다. `POST`는 JSON으로 받고, 처리한 뒤의 전체 상태를 돌려줍니다.

| 주소 | 하는 일 |
|---|---|
| `GET /api/state` | 화면에 필요한 상태 전체 |
| `GET /x/callback` | X에서 승인하고 돌아오는 곳 |
| `POST /api/collect` | 일정 새로 받기 |
| `POST /api/preview`, `run`, `retry` | 지금 올릴 글 보기, 올리기, 실패한 글 다시 올리기 |
| `POST /api/plan/{options,choose,edit,write,rest,clear,move,hide,unhide}` | 업로드 예정 바꾸기 |
| `POST /api/accounts/{save,mode,rest,remove}` | 계정 |
| `POST /api/x/{connect,disconnect}`, `keys`, `my-ip` | 바깥 서비스 연결 |
| `POST /api/answer`, `answer/undo` | 의심스러운 공연에 대답하기, 되돌리기 |
| `POST /api/links/{add,remove}`, `openings/{add,remove}`, `artists/add` | 손으로 넣는 자료 |
| `POST /api/settings`, `automation` | 설정, Windows 예약 켜고 끄기 |

</details>

## 시험

```sh
npm test
```

- 129개이고 10초 남짓 걸립니다. 바깥으로는 아무것도 보내지 않습니다.
- X, 쿠팡, 토스 자리에는 직접 만든 로컬 HTTP 서버를 둡니다. 글을 저장하고 연결 끊기, 토큰 만료, 한도 초과를 일부러 일으킵니다.
- 지금 시각을 밖에서 넣을 수 있게 해서, 며칠 동안의 예약 실행을 그대로 돌려 봅니다.

## 실행

Windows와 Node.js 24 이상이 필요합니다. 설치할 패키지는 없습니다.

```sh
git clone https://github.com/ryukiwon/write-machine.git
cd write-machine
npm start
```

- KOPIS 키 없이 열면 2026년 12월에 받아 둔 예시 공연 40건을 보여 줍니다. 언제 열어도 앞으로 열리는 공연으로 보이게 날짜를 옮기므로 실제 일정과 다릅니다.
- 처음 열 때 티켓 공지 9곳을 한 번 읽습니다. 설정에서 곳마다 끌 수 있습니다.
- 모든 계정이 시험 모드로 시작하고, 자동 실행은 설정에서 켜기 전까지 돌지 않습니다.

실제로 쓰는 방법은 [사용법](docs/사용법.md)에 있습니다.

## 폴더

| 위치 | 하는 일 |
|---|---|
| `src/cli.js`, `src/round.js` | 예약 실행의 시작점, 깨어날 때마다 하는 일 |
| `src/pipeline.js` | 글 하나를 수집부터 댓글까지 처리 |
| `src/schedule.js` | 게시할 차례 계산, Windows 작업 등록 |
| `src/topics.js`, `src/plan.js` | 알릴 소식 고르기, 앞으로 2주 미리 계산 |
| `src/compose.js`, `src/products.js` | 글쓰기, 상품 고르기 |
| `src/collect.js`, `src/sources/` | KOPIS와 티켓 공지 수집 |
| `src/checks.js`, `src/facts.js`, `src/fixes.js` | 의심스러운 공연 가려내기, 바뀐 일정 찾기, 댓글로 바로잡기 |
| `src/platforms/`, `src/shops/` | X, 쿠팡 파트너스, 토스 쉐어링크 |
| `src/server.js`, `src/state.js` | 대시보드 서버와 로컬 API |
| `src/notify.js` | 실패하면 Windows 알림 띄우기 |
| `public/` | 대시보드. 프레임워크 없는 HTML, CSS, JS |
| `test/` | 자동 시험과 가짜 서버 |
| `docs/` | 사용법, 개선 기록, 화면 사진 |

## 한계

- 실제 X 계정에는 아직 올리지 않았습니다. X, 쿠팡, 토스 연결은 공식 문서에 맞춰 만든 가짜 서버로만 확인했습니다.
- 한 사람이 PC 한 대에서 쓰는 프로그램입니다. 자동 실행은 Windows에서만 됩니다.
- 취소된 공연을 스스로 알아내지는 못합니다. KOPIS에 취소를 알려 주는 항목이 없어서, 사라진 공연을 사람에게 묻고 대답한 대로 알립니다.
- 예매처가 공지 화면을 바꾸면 그곳은 읽지 못합니다. 조용히 넘어가지 않고 화면에 알립니다.

## 출처

- 공연 정보: (재)예술경영지원센터 공연예술통합전산망(www.kopis.or.kr)
- 티켓 공지: robots.txt와 약관을 보고 자동으로 읽는 것을 막지 않는 곳만 골랐습니다. 로그인하지 않고 제목, 날짜, 장소만 읽습니다. 따로 허락을 받은 것은 아닙니다.
- 화면 모양: [Zenith](https://zenith-shadcn.dashboardpack.com/dashboard)(shadcn/ui)를 참고했습니다. 코드와 로고는 가져오지 않았습니다.
- 아이콘: [Lucide](https://lucide.dev) ([라이선스](docs/lucide-license.txt)) · 글꼴: Geist, Pretendard (SIL OFL 1.1)
