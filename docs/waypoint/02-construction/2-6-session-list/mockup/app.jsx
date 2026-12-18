// 2-6 mockup v2: session list, analysis progress, settings. Invented data only (no real paths, titles or ids).
import { Fragment } from "react";
import { createRoot } from "react-dom/client";
import "./tokens.css";
import "./app.css";
import "./screens.css";

const q = new URLSearchParams(location.search);
const V = q.get("v") ?? "list";
const LIVE = q.get("live") ?? "live";

const SHAPES = {
  check: <path d="M3.5 8.5 6.5 11.5 12.5 4.5" />,
  error: <><path d="M8 3.5v5.5" /><path d="M8 12.4v.1" /></>,
  close: <path d="m4.5 4.5 7 7M11.5 4.5l-7 7" />,
  dash: <path d="M4.5 8h7" />,
  dot: <circle cx="8" cy="8" r="1.6" fill="currentColor" stroke="none" />,
  warning: <><path d="M8 2.5 14 13H2z" /><path d="M8 6.5v3M8 11.4v.1" /></>,
  chevron: <path d="m6 4 4 4-4 4" />,
  branch: <><circle cx="4.5" cy="3.5" r="1.5" /><circle cx="4.5" cy="12.5" r="1.5" /><circle cx="11.5" cy="5.5" r="1.5" /><path d="M4.5 5v6M11.5 7c0 2.5-2 3-7 4" /></>,
};
const Icon = ({ name, w = 2 }) => (
  <svg className="icon" viewBox="0 0 16 16" aria-hidden="true" fill="none" stroke="currentColor" strokeWidth={w} strokeLinecap="round" strokeLinejoin="round">{SHAPES[name]}</svg>
);
const Meta = ({ className, items }) => (
  <p className={className}>{items.map((it, i) => <Fragment key={i}>{i > 0 && <span className="visually-hidden">, </span>}<span>{it}</span></Fragment>)}</p>
);
const MARK = { done: ["mark-done", "check"], fail: ["mark-fail", "error"], run: ["mark-run", null], none: ["", null], cancel: ["", "dash"], empty: ["", "dot"], legacy: ["mark-legacy", null], wait: ["", null] };
const Mark = ({ kind, className = "" }) => { const [c, i] = MARK[kind]; return <span className={`mark ${c} ${className}`} aria-hidden="true">{i && <Icon name={i} w={2.5} />}</span>; };

function Header({ page, live = LIVE }) {
  const text = { live: "실시간 갱신 중", checking: "다시 연결하는 중", stopped: "실시간 갱신이 멈췄습니다.", offline: <>서버에 연결할 수 없습니다. 열기 명령<span className="keep">(/code-flow-viewer:open)을</span> 다시 실행하세요.</> }[live];
  const band = live === "stopped" || live === "offline";
  return (
    <header className="app-header">
      <div className="app-bar">
        <a className="app-name" href="#/">code-flow-viewer</a>
        <nav className="app-nav" aria-label="화면">
          <ul>
            <li><a href="#/" aria-current={page === "sessions" ? "page" : undefined}>세션</a></li>
            <li><a href="#/settings" aria-current={page === "settings" ? "page" : undefined}>설정</a></li>
          </ul>
        </nav>
        <p className="live" data-state={live}>{!band && <span className="live-text">{text}</span>}</p>
      </div>
      {band && <div className="live-band" data-state={live}><p>{text}</p><button className="secondary small" type="button">다시 연결</button></div>}
    </header>
  );
}

// ---------- Session list ----------
const S = {
  cart: { id: 1, title: "장바구니 합계가 두 번 더해지는 버그 고치기", time: "16:05", folder: "shop-web-fix(작업 폴더 밖 사본)", branch: "fix/cart-total", n: 4, prompt: "장바구니에 같은 상품을 두 번 담으면 합계가 두 배로 나와요. 원인을 찾아서 고쳐 주세요",
    state: { kind: "completed", flows: [["장바구니에 상품 담기와 합계 계산", 6, 5, 12], ["주문서 화면의 합계 표시", 4, 4, 13], ["할인을 적용하는 순서", 5, 3, 14]], older: 2, when: "12월 17일 17:10" }, open: true },
  login: { id: 2, title: "로그인 유지 시간이 짧아지는 문제 확인", time: "11:20", folder: "notes-app", branch: "main", n: 2, prompt: "로그인하고 10분쯤 지나면 다시 로그인하라고 나와요",
    state: { kind: "failed", reason: "사용량 한도에 걸려 분석을 멈췄습니다.", when: "12월 17일 11:52" } },
  tag: { id: 3, title: "검색 결과에 태그 필터 추가", time: "18:42", folder: "notes-app/web", branch: "feat/tag-filter", n: 9, prompt: "검색 결과 위에 태그로 거르는 칸을 넣어 주세요", state: { kind: "none" }, confirm: "over" },
  readme: { id: 4, title: "README 오타 수정", time: "10:03", folder: "shop", branch: "main", n: 1, prompt: "README의 설치 명령 오타를 고쳐 줘", state: { kind: "cancelled", when: "12월 16일 10:15" } },
  hook: { id: 5, title: "결제 웹훅 재시도 로직 정리", time: "15:30", folder: "shop/api", branch: "refactor/webhook", n: 3, prompt: "결제 웹훅 재시도 코드를 한 함수로 모아 주세요", state: { kind: "empty", when: "12월 15일 16:02" } },
  csv: { id: 6, title: "메모 내보내기 CSV 형식 수정", time: "09:15", folder: "notes-app", branch: "fix/csv-export", n: 5, prompt: "CSV로 내보내면 줄바꿈이 있는 메모가 깨져요", state: { kind: "legacy", when: "12월 12일 10:01" } },
  upload: { id: 7, title: "이미지 업로드 크기 제한", time: "14:48", folder: "notes-app/api", branch: "feature/image-upload-size-limit-and-resize", n: 3, prompt: "업로드하는 이미지를 5MB로 제한해 주세요", state: { kind: "none" }, unknown: { records: 3, cli: "2.4.0" } },
  coupon: { id: 10, title: "주문 API에 쿠폰 할인 추가", time: "09:40", folder: "shop/api", branch: "feat/coupon", n: 6, prompt: "주문 API에 쿠폰 코드를 받아서 할인하는 기능을 넣어 주세요",
    state: { kind: "running", phase: "코드 분석: 모델 호출 7번 중 3번", elapsed: "4분째" } },
};
const DAYS = [
  ["12월 17일 목요일", [S.cart, S.login]], ["12월 16일 수요일", [S.tag, S.readme]], ["12월 15일 화요일", [S.hook]], ["12월 12일 토요일", [S.csv]], ["12월 11일 금요일", [S.upload]],
];
const RUNNING_DAYS = [["12월 18일 금요일", [S.coupon]], ["12월 17일 목요일", [S.login]], ["12월 16일 수요일", [{ ...S.tag, confirm: "blocked" }]]];

const KIND_MARK = { none: "none", running: "run", completed: "done", failed: "fail", cancelled: "cancel", empty: "empty", legacy: "legacy" };

function State({ s }) {
  switch (s.kind) {
    case "none": return <p className="st-head is-quiet">아직 분석하지 않았습니다</p>;
    case "running": return <><p className="st-head is-run">분석 중</p><p className="st-sub">{s.phase}</p><p className="st-sub">{s.elapsed}</p></>;
    case "completed": return <><p className="st-head">흐름 {s.flows.length}개</p><p className="st-sub">{s.when}에 분석</p></>;
    case "failed": return <><p className="st-head is-problem">분석하지 못했습니다</p><p className="st-sub">{s.reason}</p><p className="st-sub">{s.when}에 분석</p></>;
    case "cancelled": return <><p className="st-head is-quiet">분석을 취소했습니다</p><p className="st-sub">{s.when}에 취소</p></>;
    case "empty": return <><p className="st-head">흐름을 찾지 못했습니다</p><p className="st-sub">{s.when}에 분석</p><p className="st-sub">코드를 바꾸지 않은 세션이면 흐름이 없을 수 있습니다.</p></>;
    case "legacy": return <><p className="st-head">단계를 확인하기 전 버전의 분석입니다</p><p className="st-sub">{s.when}에 분석</p><p className="st-sub">다시 분석하면 흐름을 만들고 단계마다 확인합니다.</p></>;
  }
}
function Actions({ r }) {
  const k = r.state.kind; const again = <button className="secondary small" type="button" aria-expanded={r.confirm ? "true" : "false"}>다시 분석</button>;
  if (k === "none") return <button className="secondary small" type="button" aria-expanded={r.confirm ? "true" : "false"}>분석</button>;
  if (k === "running") return <a className="button secondary small" href="#/analyses/r1">진행 보기</a>;
  if (k === "completed") return <><button className="secondary small" type="button" aria-expanded={r.open ? "true" : "false"}>{r.open ? "흐름 접기" : "흐름 보기"}</button>{again}</>;
  if (k === "failed") return <><a href="#/analyses/r2" className="text-link">실패 이유 보기</a>{again}</>;
  if (k === "empty") return <><a href="#/analyses/r3" className="text-link">분석 결과 보기</a>{again}</>;
  return again;
}
function Confirm({ r }) {
  if (r.confirm === "blocked") return (
    <section className="confirm" aria-labelledby={`c${r.id}`}>
      <h4 id={`c${r.id}`}>「{r.title}」 분석을 시작할까요?</h4>
      <p><strong>지금은 분석을 시작할 수 없습니다.</strong> 다른 세션을 분석하고 있습니다: 「주문 API에 쿠폰 할인 추가」. 분석은 한 번에 하나만 합니다.</p>
      <div className="actions"><a className="button secondary" href="#/analyses/r1">진행 보기</a><button className="secondary" type="button">닫기</button></div>
    </section>
  );
  return (
    <section className="confirm" aria-labelledby={`c${r.id}`}>
      <h4 id={`c${r.id}`}>「{r.title}」 분석을 시작할까요?</h4>
      <p>작업 812개를 100개씩 나눠 모델을 10번 부릅니다. 모델: opus.</p>
      <p className="note-warn"><Icon name="warning" />평소 기준인 6번보다 많이 부릅니다. 사용량을 그만큼 더 씁니다.</p>
      <div className="actions"><button type="button">10번 불러 분석 시작</button><button className="secondary" type="button">취소</button></div>
    </section>
  );
}
function SessionRow({ r }) {
  return (
    <li className="session">
      <time className="s-time" dateTime="2026-12-17">{r.time}</time>
      <Mark kind={KIND_MARK[r.state.kind]} className="s-mark" />
      <div className="s-main">
        <h3>{r.title}</h3>
        <Meta className="s-meta" items={[r.folder, <><Icon name="branch" w={1.5} /><span className="visually-hidden">브랜치 </span><span className="mono">{r.branch}</span></>, `지시 ${r.n}개`]} />
        <p className="s-prompt"><span className="prompt-sign" aria-hidden="true">&gt;</span><span className="visually-hidden">첫 지시: </span><q>{r.prompt}</q></p>
        {r.unknown && <p className="s-warn"><Icon name="warning" />이 세션의 기록 {r.unknown.records}개를 읽지 못했습니다(Claude Code {r.unknown.cli}). 분석에서 빠집니다.</p>}
      </div>
      <div className="s-state"><State s={r.state} /></div>
      <div className="s-actions actions"><Actions r={r} /></div>
      {r.open && (
        <div className="s-extra">
          <ul className="s-flows" aria-label="흐름">
            {r.state.flows.map(([t, all, ok, id]) => <li key={id}><a href={`#/flows/${id}`}>{t}</a><span className="confirmed">단계 {all}개 중 {ok}개 확인됨</span></li>)}
          </ul>
          <details className="older"><summary>이전 분석의 흐름 {r.state.older}개(대체됨)<Icon name="chevron" /></summary></details>
        </div>
      )}
      {r.confirm && <div className="s-extra is-confirm"><Confirm r={r} /></div>}
    </li>
  );
}

function SessionList({ running }) {
  const days = running ? RUNNING_DAYS : DAYS;
  return (
    <>
      <Header page="sessions" />
      <main className="screen">
        <div className="page-head">
          <div>
            <h1>세션</h1>
            <p className="lead">작업 폴더에서 시작한 Claude Code 세션입니다. 최근에 시작한 세션이 위에 있습니다.</p>
          </div>
          <form className="filters" role="search" onSubmit={(e) => e.preventDefault()}>
            <div className="field"><label htmlFor="ws">작업 폴더</label><select id="ws"><option>모든 작업 폴더</option><option>shop</option><option>notes-app</option></select></div>
            <div className="field"><label htmlFor="find">세션 찾기</label><input id="find" type="search" placeholder="예: 장바구니" /></div>
          </form>
        </div>
        {running && (
          <div className="run-band">
            <Mark kind="run" />
            <p role="status" className="band-status"><span className="band-title">분석 중: 주문 API에 쿠폰 할인 추가</span><span className="visually-hidden">, </span><span>코드 분석</span></p>
            <span className="calls">모델 호출 7번 중 3번</span>
            <a href="#/analyses/r1">진행 보기</a>
          </div>
        )}
        <p className="count" role="status">세션 92개 중 50개를 보입니다. 읽지 못한 세션 파일 2개는 뺐습니다.</p>
        <div className="session-list">
          {days.map(([day, rows], i) => (
            <section className="day" key={day} aria-labelledby={`d${i}`}>
              <h2 className="day-head" id={`d${i}`}>{day}<span className="day-count">세션 {rows.length}개</span></h2>
              <ol className="sessions">{rows.map((r) => <SessionRow key={r.id} r={r} />)}</ol>
            </section>
          ))}
          {!running && <div className="more"><button className="secondary" type="button">세션 더 보기(42개 남음)</button></div>}
        </div>
      </main>
    </>
  );
}

function FirstRun() {
  return (
    <>
      <Header page="sessions" />
      <main className="screen">
        <div className="page-head"><div><h1>세션</h1><p className="lead">작업 폴더에서 시작한 Claude Code 세션입니다. 최근에 시작한 세션이 위에 있습니다.</p></div></div>
        <div className="empty">
          <p className="empty-title">아직 등록한 작업 폴더가 없습니다</p>
          <p>레포들이 들어 있는 폴더를 등록하면 그 안에서 시작한 세션이 여기에 나옵니다.</p>
          <a className="button" href="#/settings">설정에서 작업 폴더 등록</a>
        </div>
      </main>
    </>
  );
}

// ---------- Progress ----------
const STEPS = ["세션 읽기", "코드 준비", "코드 분석", "단계 확인"];
const DETAIL = ["작업 412개, 수정한 파일 9개", "임시 worktree(feature/coupon)"];

function Progress({ mode }) {
  const at = mode === "done" ? 4 : 2;
  const status = { run: "코드를 분석하고 있습니다.", fail: "분석하지 못했습니다.", done: "분석을 마쳤습니다. 흐름 3개를 찾았습니다." }[mode];
  return (
    <>
      <Header page={null} />
      <main className="screen screen-mid">
        <a className="crumb" href="#/">세션 목록</a>
        <h1>분석: 주문 API에 쿠폰 할인 추가</h1>
        <p className="lead">shop 작업 폴더에서 12월 18일 09:40에 시작한 세션</p>
        <div className="run">
          <div>
            <p className={`run-status ${mode === "fail" ? "is-problem" : ""}`} role="status">
              <Mark kind={mode === "run" ? "run" : mode === "fail" ? "fail" : "done"} />{status}
            </p>
            {mode === "fail" && <div className="reason"><strong>Claude Code에 로그인되어 있지 않습니다.</strong>터미널에서 claude를 실행해 로그인한 뒤 다시 분석하세요.</div>}
            {mode !== "done" && <p className="warn-band"><Icon name="warning" />세션 브랜치의 임시 worktree에서 분석합니다.</p>}
            {mode !== "done" && (
              <ol className="steps">
                {STEPS.map((name, i) => {
                  const cls = i < at ? "done" : i === at ? (mode === "fail" ? "failed" : "current") : "waiting";
                  const mark = { done: "done", failed: "fail", current: "run", waiting: "wait" }[cls];
                  return (
                    <li key={name} className={cls} aria-current={cls === "current" ? "step" : undefined}>
                      <Mark kind={mark} />
                      <span className="step-name">{name}{cls === "done" && <span className="visually-hidden"> (끝남)</span>}{cls === "failed" && " (멈춤)"}</span>
                      {i < at && DETAIL[i] && <p className="step-detail">{DETAIL[i]}</p>}
                      {cls === "current" && <><p className="step-detail">모델 호출 7번 중 3번, 도구 호출 42번</p><progress max={7} value={3} aria-label="코드 분석 진행">3/7</progress></>}
                      {cls === "failed" && <p className="step-detail">모델 호출 7번 중 1번에서 멈춤</p>}
                    </li>
                  );
                })}
              </ol>
            )}
            {mode === "done" && (
              <ul className="result-flows">
                <li><a href="#/flows/21">쿠폰 코드 검증과 할인 계산</a><span className="confirmed">단계 7개 중 6개 확인됨</span></li>
                <li><a href="#/flows/22">주문 저장 때 할인 금액 기록</a><span className="confirmed">단계 5개 중 5개 확인됨</span></li>
                <li><a href="#/flows/23">쿠폰 사용 횟수 제한</a><span className="confirmed">단계 4개 중 2개 확인됨</span></li>
              </ul>
            )}
            {mode === "fail" && <details className="detail"><summary>분석기가 남긴 내용<Icon name="chevron" /></summary><pre>{"Invalid API key\nPlease run /login"}</pre></details>}
          </div>
          <aside className="run-aside" aria-label="분석 정보">
            <dl className="facts">
              <div><dt>모델</dt><dd className="mono">opus</dd></div>
              <div><dt>시작</dt><dd>12월 18일 14:02</dd></div>
              <div><dt>{mode === "run" ? "지난 시간" : "걸린 시간"}</dt><dd>{mode === "run" ? "4분째" : mode === "fail" ? "1분 12초" : "6분 40초"}</dd></div>
              {mode === "done" && <div><dt>분석한 작업</dt><dd>412개</dd></div>}
              <div><dt>Claude Code</dt><dd>2.4.1</dd></div>
            </dl>
            <div className="actions">
              {mode === "run" && <button className="secondary" type="button">분석 취소</button>}
              {mode === "fail" && <><button type="button">다시 분석</button><a href="#/settings">설정에서 분석기 점검</a></>}
              {mode === "done" && <a href="#/">세션 목록으로</a>}
            </div>
          </aside>
        </div>
      </main>
    </>
  );
}

// ---------- Settings ----------
const REPOS = [
  ["web", "github.com/example/shop-web", ["자동으로 고름: shop/web", "shop/web(main)", "shop-web-fix(fix/cart-total)"], 0, "사본 2개(worktree 1개)"],
  ["api", "github.com/example/shop-api", ["자동으로 고름: shop/api", "shop-api-coupon(feat/coupon)", "shop/api(main)"], 1, "사본 2개(worktree 1개)"],
  ["docs", "원격 없음", null, 0, "사본 1개"],
];
function Settings() {
  return (
    <>
      <Header page="settings" />
      <main className="screen screen-mid">
        <h1>설정</h1>
        <section className="set-sec" aria-labelledby="s-ws">
          <div className="set-aside">
            <h2 id="s-ws">작업 폴더</h2>
            <p>작업 폴더 안의 git 레포를 찾아 세션과 묶습니다. 레포와 세션 기록 파일은 바꾸지 않습니다.</p>
          </div>
          <div className="set-body">
            <form onSubmit={(e) => e.preventDefault()}>
              <label htmlFor="root">새 작업 폴더 경로</label>
              <p className="hint" id="root-hint">레포들이 들어 있는 폴더의 절대 경로를 적으세요.</p>
              <div className="register-row">
                <div className="register-field">
                  <input id="root" defaultValue="/Users/dev/projects/shop/api" aria-invalid="true" aria-describedby="root-hint root-err" autoComplete="off" spellCheck={false} />
                  <p className="field-error" id="root-err"><Icon name="error" />이미 등록한 「shop」 작업 폴더와 겹칩니다. 겹치지 않는 폴더를 적으세요.</p>
                </div>
                <button type="submit">작업 폴더 등록</button>
              </div>
            </form>

            <section className="ws" aria-labelledby="w1">
              <div className="ws-head">
                <div><h3 id="w1">shop</h3><p className="path mono">/Users/dev/projects/shop</p><Meta className="ws-meta" items={["레포 3개", "12월 18일 09:02에 찾음", "분석 12개"]} /></div>
                <div className="actions"><button className="secondary small" type="button">레포 다시 찾기</button><button className="secondary small danger-trigger" type="button" aria-expanded="false">작업 폴더 지우기</button></div>
              </div>
              <table className="repos">
                <caption className="visually-hidden">shop의 레포</caption>
                <thead><tr><th scope="col">레포</th><th scope="col">기본 사본</th><th scope="col">사본</th></tr></thead>
                <tbody>
                  {REPOS.map(([name, key, opts, sel, copies]) => (
                    <tr key={name}>
                      <td><span className="repo-name">{name}</span><span className={`repo-key ${key.includes("/") ? "mono" : ""}`}>{key}</span></td>
                      <td>{opts ? <><label className="cell-label" htmlFor={`dc-${name}`}><span className="visually-hidden">{name}의 </span><span className="narrow-label">기본 사본</span></label><select id={`dc-${name}`} defaultValue={opts[sel]}>{opts.map((o) => <option key={o}>{o}</option>)}</select></> : <><span className="narrow-only">기본 사본</span><span>shop/docs</span></>}</td>
                      <td className="copies">{copies}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
              <p className="ws-note is-done" role="status">api의 기본 사본을 바꿨습니다: shop-api-coupon</p>
              <p className="ws-note">레포로 넣지 않은 폴더 1개: shop/legacy(커밋이 없음)</p>
            </section>

            <section className="ws" aria-labelledby="w2">
              <div className="ws-head">
                <div><h3 id="w2">notes-app</h3><p className="path mono">/Users/dev/projects/notes-app</p><Meta className="ws-meta" items={["레포 1개", "12월 17일 08:30에 찾음", "분석 4개"]} /></div>
                <div className="actions"><button className="secondary small" type="button">레포 다시 찾기</button><button className="secondary small danger-trigger" type="button" aria-expanded="true">작업 폴더 지우기</button></div>
              </div>
              <section className="confirm confirm-danger" aria-labelledby="del">
                <h4 id="del">「notes-app」 작업 폴더를 지울까요?</h4>
                <p>이 작업 폴더의 분석 4개와 흐름 9개를 함께 지웁니다. 지운 뒤에는 되돌릴 수 없습니다. 레포와 세션 기록 파일은 그대로 남습니다.</p>
                <div className="field">
                  <label htmlFor="del-name">지우려면 작업 폴더 이름을 그대로 적으세요: <span className="keep">notes-app</span></label>
                  <input id="del-name" autoComplete="off" defaultValue="notes-app" />
                </div>
                <div className="actions"><button className="danger" type="button">notes-app 지우기</button><button className="secondary" type="button">취소</button></div>
              </section>
            </section>
          </div>
        </section>

        <section className="set-sec" aria-labelledby="s-an">
          <div className="set-aside">
            <h2 id="s-an">분석기</h2>
            <p>세션 분석은 이 컴퓨터의 Claude Code(claude)를 지금 로그인한 계정으로 실행합니다.</p>
          </div>
          <div className="set-body">
            <div className="model">
              <label htmlFor="model">분석에 쓸 모델</label>
              <select id="model" defaultValue="opus" aria-describedby="model-hint">
                <option value="">계정 기본 모델</option><option>opus</option><option>sonnet</option><option>haiku</option><option>fable</option><option value="custom">직접 입력</option>
              </select>
              <p className="hint" id="model-hint" style={{ marginBlockStart: 6 }}>claude --model에 넘기는 값입니다. 다음 분석부터 씁니다.</p>
            </div>
            <div className="probe">
              <h3>분석기 점검</h3>
              <p className="hint">모델을 한 번 불러 claude가 실행되고 로그인되어 있는지 확인합니다.</p>
              <div className="actions"><button className="secondary" type="button">분석기 점검</button></div>
              <div role="status" className="probe-result"><Icon name="check" /><div><p>점검을 통과했습니다.</p><Meta className="probe-meta" items={["Claude Code 2.4.1", "12월 18일 09:12에 점검", "4.2초 걸림"]} /></div></div>
            </div>
          </div>
        </section>

        <section className="set-sec" aria-labelledby="s-sv">
          <div className="set-aside"><h2 id="s-sv">서버</h2></div>
          <dl className="set-body server">
            <dt>버전</dt><dd>0.6.0</dd>
            <dt>시작 시각</dt><dd>12월 18일 08:55</dd>
            <dt>데이터 폴더</dt><dd className="mono">~/.code-flow-viewer</dd>
            <dt>데이터 형식 버전</dt><dd>6</dd>
            <dt>훅이 남긴 세션 시작 기록</dt><dd>31개</dd>
            <dt>지금 분석</dt><dd>없음</dd>
          </dl>
        </section>
      </main>
    </>
  );
}

const root = createRoot(document.getElementById("root"));
root.render(
  V === "list" ? <SessionList /> :
  V === "running" ? <SessionList running /> :
  V === "first" ? <FirstRun /> :
  V === "run" ? <Progress mode="run" /> :
  V === "fail" ? <Progress mode="fail" /> :
  V === "done" ? <Progress mode="done" /> :
  <Settings />,
);
