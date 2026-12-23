# Domain Entities: 2-11 Unnamed Filters

> [인덱스](index.md). 저장하는 칸과 표는 바꾸지 않는다. 바뀌는 것은 필터 위치자의 문법과, 검증기 안에서만 쓰는 값이다.

## §1. 필터 위치자

| 필터 | 위치자 | 예 |
|---|---|---|
| 이름 있음(지금과 같음) | `<파일>#<심볼 경로>` | `src/middleware/auth.ts#requireUser` |
| 이름 없음(새로 더함) | `<파일>#<변수>.use#<번호>` | `src/routes/index.ts#router.use#2`, `src/server.ts#this.app.use#1` |

- `<변수>`는 `.use(` 바로 앞에 적힌 이름이다. 클래스 안에서는 `this.`까지 적는다.
- `<번호>`는 1부터 시작하는 십진수이고 앞에 0을 붙이지 않는다.
- 파일과 심볼은 지금처럼 첫 `#`에서 나눈다. 그래서 `parseLocator`와 노드 키의 모양은 바뀌지 않고, 심볼이 `router.use#2`가 된다.
- 이 필터 안의 보내기는 심볼 자리에 같은 글을 쓴다: `send:http:POST /audit@src/routes/index.ts#router.use#2`.
- 단계의 줄 범위는 `.use(` 줄부터 그 문장의 끝까지다. 이름은 분석기가 하는 일로 짓는다.

## §2. 검증기 안의 값

```ts
/** `<variable>.use(` whose first argument is a function without a name. */
interface UnnamedUse {
  /** The symbol part of its locator: `router.use#2`. */
  symbol: string;
  receiver: string;        // "router" | "this.router"
  line: number;            // 1-based, the first line of the statement
  lastLine: number;        // the line of the closing bracket
  fn: FunctionAt;          // where the function stands in the tokens (R338)
  /** Whether it can be a filter step (R332). The others only take a number. */
  filter: boolean;
}
```

저장하지 않는다. 파일의 토막(R287)에서 만들고, 한 번 읽은 파일의 것은 그 분석을 판정하는 동안 다시 쓴다.

## §3. 호환

- 노드 종류는 이미 있는 `filter`다. 마이그레이션, API, 분석기 출력 스키마가 그대로다.
- 저장된 필터 노드의 심볼은 모두 함수 이름이라 새 문법과 겹치지 않는다. `#`은 함수 이름에 쓸 수 없는 글자다.
- `ANALYZER_VERSION`이 오르므로, 앞 버전에서 멈춘 분석은 이어서 할 수 없고 저장된 부분 결과는 서버가 시작할 때 지워진다(R306, R307).
