---
artifact: business-rules
build-spec: 2-15-review-follow-ups
status: IMPLEMENTED
updated: 2026-12-30
---

# Business Rules: 2-15 Review Follow-ups

> 앞 스테이지의 규칙과 다르면 이 문서가 우선한다. 「인정하지 않는다」는 「확인 안 됨」으로 둔다는 뜻이다. 구현하며 규칙을 좁히거나 보탠 것은 규칙마다 「구현하며 정한 것」에 적었다. 「(리뷰)」가 붙은 것은 독립 리뷰의 지적을 받고 바꾼 것이다. 2회차 리뷰 뒤에는 이름에 든 낱말로 짐작하던 것을, 코드의 구조와 그 파일에 있는 정의로 판단하도록 바꿨다. 그래도 가릴 수 없으면 「확인 안 됨」으로 둔다. 3회차와 4회차 리뷰 뒤에는 앞 회차의 수정이 새로 인정한 것 가운데 근거가 모자란 것을 다시 좁혔고, 앞 회차가 잘못 막은 것을 되돌렸다. 「방향」은 구현하며 바뀔 수 있고, 규칙과 판정 표는 바꾸면 결과 검토에서 알린다. 예시는 모두 지어낸 코드다.

**판정 표를 읽는 법:** ❌는 틀린 「확인됨」, ✅는 맞는 「확인됨」, ➖는 「확인 안 됨」이다. 「지금」은 `30702b9`에서 돌린 결과이고, 「뒤」는 고친 뒤에 나와야 하는 결과다.

## §1. 전부터 있던 틀린 「확인됨」

### R501. 핸들러를 받는 호출은 오류용 함수로 보지 않는다

- **규칙:** 이름이 오류용이고(`catchErrors`, `handleErrors`, `errorHandler`, `onError` 등) 뒤에 `(`가 오는 인자는 다음 순서로 본다.
  1. 그 파일이 그 이름을 인자가 넷인 함수로 정의하면 오류용이다(R402 그대로).
  2. 함수일 수 있는 값(이름, 화살표 함수, 호출)을 받지 않으면 오류용이다(`errorHandler()`, `errorHandler({ log: true })`).
  3. 함수일 수 있는 값을 받고 이름이 `catch`로 시작하면 감싸개다. 안쪽의 값이 핸들러다(R415).
  4. 그 밖에는 오류용인지 감싸개인지 알 수 없다. 어느 쪽으로 읽어도 같은 것만 인정한다. 핸들러는 정하지 않고, 필터는 바로 앞의 인자를 뺀 나머지만 인정한다.
- **방향:** `HandedOver.isForErrors`가 「오류용, 아님, 모름」 셋으로 답하고, `handlerAmong`은 「모름」이 있으면 아무것도 고르지 않는다. 인자가 하나뿐인 등록(`app.get("/orders", handleErrors(list))`)은 지금처럼 그 값을 읽는다.
- **바꾸는 규칙:** R402, R415

| 모양 | 이름 | 지금 | 뒤 |
|---|---|---|---|
| `app.get("/orders", guard, catchErrors(list))` | `guard`(핸들러로) | ❌ | ➖ |
| 같음 | `list` | ➖ | ✅ |
| `app.get("/orders", guard, handleErrors(list))` | `guard`(핸들러로) | ❌ | ➖ |
| `app.get("/orders", catchErrors(list))` | `list` | ✅ | ✅ |
| `app.get("/orders", list, errorHandler)`, `errorHandler()`, `errorHandler({ log: true })` | `list` | ✅ | ✅ |
| `app.get("/orders", list, errorHandler(logger))` | `list` | ✅ | ➖ (잃음. Q2) |
| `app.get("/orders", requireUser, list, errorHandler(logger))` | `requireUser`(필터로) | ✅ | ✅ |

- **구현하며 정한 것:**
  - `catch`로 시작해도 `Handler`나 `Middleware`로 끝나는 이름(`catchErrorHandler(logger)`)은 감싸개로 보지 않고 「모름」으로 둔다.
  - 감싸는 호출 안에 오류용 이름의 호출이 있는 것(`asyncHandler(list, handleErrors(x))`, `compose(list, handleErrors(x))`)도 4번에 따라 정하지 않는다. `list`를 잃는다.
  - (리뷰) `catch…`가 받는 값이 오류를 알릴 곳이면 3번이 아니라 4번으로 본다. 이름의 첫 낱말이 `report`, `notify`, `capture`, `track`, `on`이거나, 어느 낱말이든 `log`, `logger`, `reporter`, `tracker`, `notifier`, `sentry`, `error` 등인 것(`sentryClient`, `handleErrorResponse`)과, 그런 것의 멤버나 `bind`나 배열로 넘긴 것(`reporter.send`, `notify.bind(null)`, `[notify]`)과, 첫 매개변수가 오류인 함수(`(err) => …`, `({ error }) => …`)다. `list, catchErrors(logger)`에서 `logger`를 핸들러로 보던 것을 막는다. 낱말 단위로 보므로 `login`, `blog`는 걸리지 않는다. (4회차 리뷰) `exception`, `failure`, `rollbar`, `winston` 등의 낱말과 `errorService.handle`, 뒤의 매개변수로 오류를 받는 함수(`(ctx, err) => …`)를 더했다. 로그를 돌려주는 핸들러(`listLogs`, `getErrorLogs`)와 `trackerController.list`는 오류를 알릴 곳으로 보지 않는다. (5·6회차 리뷰) 이름에 오류나 신고를 뜻하는 낱말이 있고 `Api`, `Handlers`로 끝나는 객체는 어느 메서드를 부르든(`sentryApi.send`, `errorHandlers.json`) 오류를 알릴 곳으로 본다. `Controller`, `Router`, `Routes`로 끝나는 것은 부르는 메서드의 첫 낱말이 보내거나 알리는 말일 때만(`trackerRouter.push`) 그렇게 본다. `trackerController.oneById`는 핸들러다. 이름에서 드러나지 않는 것(`catchErrors(db)`)은 3번대로 핸들러가 된다. 아래 「대가」에 적는다.
  - (리뷰) 두 번 부르는 것은 마지막 괄호의 인자로 본다. `catchErrors()(list)`는 감싸개이고 `handleErrors({ log })(list)`는 「모름」이다. `handleErrors?.(list)`, `(handleErrors(list))`, `new ErrorHandler(list)`, `errors['handleErrors'](list)`도 `handleErrors(list)`와 같게 본다.
  - (리뷰) `globalErrorHandler`, `customErrorHandler`처럼 앞에 흔한 말이 붙은 이름도 오류용으로 본다. 함수일 수 있는 값을 받으면(`apiErrorHandler(notify)`) 4번의 「모름」이다. `async`로 시작하는 것(`asyncErrorHandler(list)`)만 감싸개로 본다.
  - (리뷰) `logError`, `renderError`, `trackErrors`, `captureError`는 오류를 받는 함수일 수도, 요청을 처리하는 함수일 수도 있어 「모름」으로 둔다. `app.post("/errors", guard, logError)`에서 `guard`를 핸들러로 보던 것을 막는다. 그 파일의 변수로 정의되어 있고 요청을 받는 함수이면 핸들러로 본다. `onError`, `handleErrors`처럼 분명히 오류용인 이름도 같은 조건으로 본다. 객체의 키, 클래스의 메서드, 타입의 멤버에 같은 이름이 있는 것은 근거로 쓰지 않고, 같은 이름의 정의 가운데 요청을 받지 않는 것이 섞여 있으면 「모름」으로 둔다.
  - (4회차 리뷰) 요청을 받는 함수인지는 매개변수의 이름과 타입으로 셋으로 가른다. 첫 매개변수가 요청이고(`(req, res)`, `(ctx, next)`, `(request)`) 오류를 받지 않으면 요청용이다. 요청이 뒤에 있거나, 오류를 받거나(`err`, `thrown: Error`, `{ error }`), 응답이 맨 앞이면 오류용이다. 어느 쪽도 말해 주지 않는 것(`(_, res)`, `({ query }, res)`, `()`, `(ctx)`)은 「모름」이다. (5회차 리뷰) 요청이 맨 앞이어도 뒤의 매개변수가 응답, 다음 함수, `{ params }` 말고 다른 것이거나, 매개변수의 이름과 타입에 오류를 뜻하는 낱말이 있으면 「모름」이다(`(req: ErrorRequest, res)`, `(req, thrown)`). 타입 인자 안의 낱말(`Response<Page | ApiError>`)은 보지 않는다. `ctx`나 `c` 하나만 받는 함수는 `onError(ctx) { log(ctx.error); }`일 수도 있어 「모름」으로 둔다. 전에는 요청이 맨 앞이 아니면 모두 오류용으로 단정해서, `handleErrors(_, res)` 앞의 `guard`를 핸들러로 보았다. 파일이 그 이름을 `import`하고 안쪽 함수가 같은 이름을 따로 정의하면 어느 쪽인지 몰라 「모름」이다. 본문이 없는 오버로드 선언은 정의로 세지 않는다.
  - (리뷰) 감싸개가 핸들러 뒤에 옵션이나 다른 함수를 더 받아도(`catchErrors(list, { log: true })`, `asyncHandler(list, onError)`) 핸들러를 필터로 보지 않는다. 핸들러 앞에 있는 인자만 필터로 본다. 함수를 잇는 호출(`compose`, `chain`)이 아닌데 함수일 수 있는 값을 둘 받으면(`asyncHandler(list, logger)`) 핸들러도 필터도 정하지 않는다.
- **대가:** 오류를 알릴 곳이라는 것이 이름에서 드러나지 않으면(`list, catchErrors(db)`, `catchErrors(sendSlack)`) `db`가 핸들러로, `list`가 필터로 「확인됨」이 된다. 고치기 전에는 `list`가 핸들러였다. `catchErrors(list)`와 모양이 같아 3번을 지키는 한 가릴 수 없다. §5.7에 적고 결과 검토에서 확인받는다.
- **고치지 않는 이웃:** `app.post("/errors", guard, reportError)`와 `app.get("/orders", guard, { list })`의 `guard`는 지금처럼 핸들러로 통과한다. 이번 범위에 없고 §5.7에 적는다.

### R502. 받은 값을 가리키는 이름은 보내는 이름으로 세지 않는다

- **규칙:** 줄에 이름의 글이 없어서 같은 낱말을 이름으로 볼 때(R414), 다음이면 세지 않는다. 멤버(`Events.paid`)와 호출(`paid(order)`)은 보지 않고 지금대로 둔다.
  1. 그 낱말이 둘러싼 함수의 매개변수다. 구조 분해로 받은 것도 같다.
  2. 그 낱말이 함수 안에서 만든 변수이고, 값에 `await`나 호출이 있으며, 값 안에 그 이름의 글이 없다.
- **방향:** `scopes.ts`가 아는 매개변수와, 중괄호가 없는 화살표 함수의 매개변수를 함께 본다. 파일 맨 위의 변수와 가져온 이름은 지금대로 둔다.
- **바꾸는 규칙:** R414

| 모양 (`paid`의 보내기) | 지금 | 뒤 |
|---|---|---|
| `socket.on("paid", (paid) => {` 다음 줄의 `queue.send(paid);` | ❌ | ➖ |
| `socket.on(Events.paid, (paid) => queue.send(paid));` | ❌ | ➖ (`Events.paid`는 보내는 자리가 아니어서 지금도 세지 않는다) |
| `({ paid }) => {` 다음 줄의 `queue.send(paid);` | ❌ | ➖ |
| `(paid) => {` 다음 줄의 `paid.push(o);` | ❌ | ➖ |
| 함수 안의 `const paid = await load(o);` 다음 줄의 `queue.send(paid);` | ❌ | ➖ (정말 이름이어도 잃음. Q2) |
| 함수 안의 `const paid = "paid";` 다음 줄의 `queue.send(paid, o);` | ✅ | ✅ |
| 가져온 이름이나 파일 맨 위 상수의 `bus.emit(paid, o);` | ✅ | ✅ |
| `dispatch(paid(o))`, `queues.paid.add(o)`, `bus.emit(Events.paid, o)` | ✅ | ✅ |

- **구현하며 정한 것:**
  - 반복문의 변수, `catch`가 받은 값, 만든 뒤에 대입한 값도 받은 값으로 본다.
  - (리뷰) 2번을 거꾸로 바꿨다. 함수 안에서 만든 변수는 값이 그 이름을 말할 때만 보내는 이름으로 세고, 나머지는 모두 받은 값으로 본다. 2번대로면 `const paid = await Order.find({ status: "paid" })`, `const { paid } = o.body`, `const paid = o.paid`, `const paid = { id: 1 }`이 그대로 통과했다.
  - (리뷰) 값에 든 낱말을 훑지 않고 값의 구조를 읽는다. 괄호, `await`, 캐스트를 떼고 `||`, `&&`, `??`, `? :`의 갈래로 나눈 뒤, 갈래 가운데 하나가 다음이면 그 이름을 말하는 값이다.
    1. 그 이름의 글이다(`"paid"`).
    2. 그 이름의 상수이거나, 이름에 `EVENT`, `QUEUE` 등을 붙인 상수다(`PAID`, `PAID_EVENT`).
    3. 이름을 모아 둔 것의 멤버다(`Events.paid`, `this.queues.paid`, `QUEUES["paid"]`, `EventType.PAID`). 마지막 낱말이 `events`, `queues`, `queueNames`처럼 여럿을 뜻하거나, 대문자로 시작하는 열거형의 대문자 멤버일 때다. `event.paid`와 `OrderStatus.PAID`는 아니다.
    4. 이름 하나로 큐나 이벤트를 만들거나 꺼내는 호출이고, 인자가 이 목록의 값이다(`createEvent("paid")`, `new Queue({ name: "paid" })`, `getQueue(QUEUES.PAID)`, `queues.get("paid")`). `find`, `filter`, `load`처럼 찾는 호출은 아니다.
    5. 이름을 뜻하는 키(`type`, `name`, `kind`, `queueName` 등)의 값이 이 목록의 값인 객체다(`{ type: "paid" }`).
  - (리뷰) 구조 분해로 꺼낸 변수는, 이름을 모아 둔 것(`this.queues`, `useActions()`)이나 `require(…)`, `import(…)`에서 바로 꺼냈을 때만 이름으로 본다. 고르는 식에서 꺼냈으면 값이 없는 갈래(`{}`, `null`, `undefined`)와 `&&`의 앞을 뺀 모든 갈래가 그래야 한다(`this.queues ?? {}`, `(config && config.queues) || {}`). (4회차 리뷰) 갈래는 멤버와 호출이 이어진 값이어야 한다. `!this.queues`와 `o.body + this.queues`에서 꺼낸 것은 세지 않는다. (5회차 리뷰) 타입 인자(`useActions<Shop>()`), `!`(`this.config!.queues`), 비공개 필드(`this.#queues`), 앞에 붙은 캐스트(`<Queues>this.queues`), `new`가 든 것도 이어진 값으로 읽는다. 4회차의 수정이 이 모양들을 잃게 했다. `const { paid } = o.isNew ? store.events : o.body`는 세지 않는다.
  - (리뷰) 이름만 같은 클래스나 메서드로 만든 것(`new Paid(o)`, `new PaidEvent(o)`, `createPaidEvent(o)`, `shop.paid(o)`)은 세지 않는다. 이벤트 `order`와 `new OrderEvent(o)`를 다른 큐로 보내는 줄처럼, 그 이름의 값일 수 있다.
  - (리뷰) 값에 `await`가 있으면, 그 변수의 메서드를 부를 때(`const paid = await getQueue("paid"); paid.add(o)`)만 이름으로 본다.
  - (리뷰) 매개변수로 받은 큐(`run({ paid }: Queues, o) { paid.add(o) }`)와 필드나 환경에서 꺼낸 큐(`const paid = this.paidQueue`, `const { PAID: paid } = env`)는 잃는다. 앞의 것은 위 표의 `(paid) => { paid.push(o); }`와 모양이 같다.
- **남는 위험:** 받은 값의 멤버(`queue.send(msg.paid)`)는 `Events.paid`와 모양이 같아 지금처럼 통과한다. §5.7에 적는다.

### R503. 메서드를 읽을 때는 변환과 캐스트를 뗀 값을 본다

- **규칙:** `switch`의 머리, 견주는 값, 변수에 넣는 값에서 괄호, `await`, `!`, `as T`, `satisfies T`, `String(…)`, `.toUpperCase()`, `.toLowerCase()`, `.trim()`을 떼고 남은 값이 메서드인지 본다. 캐스트의 타입 이름은 값으로 보지 않는다. 메서드가 아닌 `….method`를 담은 변수(`const verb = request.raw.method`)는, 견주는 글이나 라벨이 HTTP 메서드의 이름일 때만 메서드로 본다.
- **방향:** 값을 글로 바꾸는 한 곳에서 떼고, `switch`, 조건문, 변수가 같은 함수를 쓴다.
- **바꾸는 규칙:** R399, R416

| 모양 (`app.all`의 핸들러 안, `POST`는 `create`, `default`나 나머지는 `list`) | `GET`의 `create` 지금 → 뒤 | `GET`의 `list` 지금 → 뒤 |
|---|---|---|
| `switch (request.raw.method.toUpperCase())` | ❌ → ➖ | ✅ → ✅ |
| `switch (String(request.raw.method))`, `switch (request.raw.method as string)` | ❌ → ➖ | ✅ → ✅ |
| `const verb = request.raw.method;` 뒤의 `switch (verb)`, `if (verb === "POST")` | ❌ → ➖ | ✅ → ✅ |
| `switch (req.method?.toUpperCase())` | ➖ → ➖ | ➖ → ✅ |
| `if (req.method.toUpperCase() === "POST") return create(req);` | ➖ → ➖ | ➖ → ✅ |
| `switch (payment.method)`의 `case "card":` | 가르지 않음 | 가르지 않음 |

- **구현하며 정한 것:**
  - 견준 결과를 담은 변수(`const isPost = request.raw.method === "POST"`)와 상수로 견준 것(`request.raw.method === METHOD_POST`)은 읽지 못한 조건으로 둔다.
  - 액션 이름을 가르는 쪽의 값 읽기는 바꾸지 않았다.
  - (리뷰) 무엇인지 읽지 못한 값이라도 HTTP 메서드의 글(`"POST"`처럼 대문자)과 견주면 읽지 못한 조건으로 둔다. `const verb = (req.method || "GET").toUpperCase()`, `getMethod(req)`, `String(request.raw.method ?? "")`를 담거나 바로 견준 조건과 `switch`가 그렇다. 전에는 조건이 없는 것처럼 두 갈래의 호출을 모두 인정했다. 메서드가 아니라고 말하는 멤버(`req.query.kind === "DELETE"`)는 전처럼 가르지 않는다.
  - (리뷰) 여러 값 가운데 하나를 고르는 식(`override || req.method`, `override ? override : req.method`)은 갈래마다 본다. 갈래에 요청의 메서드나 요청의 메서드일 수 있는 것(`request.raw.method`)이 하나라도 있으면, 그 변수로 묻는 조건은 견주는 것이 글이든 목록이든 상수든 읽지 못한 조건으로 둔다. 구조 분해(`const { method: verb } = override ? form : req`)도 같다. 삼항이 이어지면(`a ? req.method : b ? form.verb : "GET"`) 앞의 갈래도 센다. 변수에 담지 않고 바로 쓴 것(`switch (override || raw.method)`, `(override ?? raw.method) === READ`, `(raw ?? order).method`, Kotlin의 `when (override ?: raw.method)`)도 같다. 이 넷은 리뷰가 아니라 조건 지우기 검사와 조합 비교에서 찾았다. 괄호가 길어 다 읽지 못하면(토큰 200개) 그 안의 메서드는 고른 것일 수 있다고 본다.
  - (4회차 리뷰) 괄호 없이 캐스트한 갈래(`x as string || raw.method`)도 갈래로 나눈다. 전에는 `as` 뒤를 모두 타입으로 읽어 고르는 식인 것을 놓쳤다. Kotlin의 `?:`도 고르는 표시로 본다(`raw.method ?: DEFAULT`). 고르는 식이나 요청의 메서드일 수 있는 값을 메서드의 이름이 든 상수와 견준 것은 `if`가 아니어도 같게 본다. `raw.method === METHOD_POST ? create(req) : list(req)`, `&&`, 그 결과를 담은 변수(`const isWrite = (override || raw.method) === CREATE`)다. 고르는 갈래가 모두 결제 등의 메서드이거나 메서드가 아닌 것이면(`payment.method ?? card`), 메서드의 이름을 말하는 라벨이나 상수와 견줄 때만 메서드로 본다. 메서드가 아닌 글과 견준 것(`method === "email"`)은 가르지 않는다. `verify(sig || req.sig, order.method)`의 `order.method`는 다른 인자의 고르는 식에 들지 않는다.
  - 조건의 결과를 담는 변수의 이름은 그 조건을 묻는 자리로 세지 않는다. `const ok = isOpen && (req.method === "POST") && create(req)`의 `create`는 `POST`의 것이다. 이 스테이지에서 담는 변수를 더 넓게 읽게 되면서 선언한 이름까지 세어, 같은 문장의 뒤를 모두 인정하지 않았다. 등록된 레포의 전후 비교에서 찾았다. 담는 변수의 이름이 `method`이면 이 스테이지 전처럼 읽지 못한 조건으로 둔다(`const method = raw.method === WRITE && create(raw)`). 반대로 결과를 `Boolean(…)`으로 감싸 담은 것(`const write = Boolean(req.method === "POST")`)은 묻는 자리로 센다.
  - (리뷰) 이름이 `method`인 변수는 무엇을 담았든(`const method = req.raw.method`, `const method = input.method`) 다른 파일의 목록이나 상수, 함수로 묻는 조건을 읽지 못한 조건으로 둔다. 결제 수단처럼 메서드가 아닌 글과 견준 것(`method === "card"`)은 가르지 않는다.
  - (리뷰) 요청의 본문에서 꺼낸 `method`를 담은 변수(`const m = req.body.method`)는, 견주는 글이나 라벨이 HTTP 메서드의 이름이면 대소문자와 관계없이 메서드로 본다. 그래서 RPC처럼 본문의 `method`로 `case "get":`과 `case "delete":`를 가르는 코드의 호출을 잃는다. 1회차 리뷰 뒤에는 되찾았다가 되돌렸다. 되찾으려고 `input.method`, `data.method`를 메서드가 아닌 것으로 두면, 그 변수를 소문자 글이나 상수로 견준 조건에서 틀린 「확인됨」이 다시 생긴다.

### R504. JS가 아닌 언어의 라벨은 `->`에서도 끝난다

- **규칙:** JS·TS가 아닌 파일의 `case`와 `default`는 `:`나 `->`에서 끝난다. `->` 가지는 저마다 한 묶음이고 다음 가지로 이어지지 않는다. 쉼표로 적은 라벨(`case "GET", "HEAD" ->`)은 모두 그 가지의 라벨이다.
- **바꾸는 규칙:** R416

| 모양 (Java, `switch (request.getMethod())`) | `GET`에서 지금 → 뒤 |
|---|---|
| `case "GET" -> list(o);` | ✅ → ✅ |
| `case "POST" -> create(o);` | ❌ → ➖ |
| `case "GET" ->`가 있을 때의 `default -> audit(o);` | ❌ → ➖ |
| `case "POST":` … `break;`로 쓴 것 | ➖ → ➖ |

- **구현하며 정한 것:** (리뷰) Kotlin의 `when`은 갈래를 읽지 않는다. 대신 머리나 라벨이 메서드를 말하는 `when`(`when (request.method) { "GET" -> … }`, `when { request.method == "GET" -> … }`)은 안의 호출을 모두 인정하지 않는다. 전에는 모든 갈래의 호출을 인정했다. 맞는 갈래의 호출도 함께 잃는다. (4회차 리뷰) 결제 등의 메서드를 가르는 `when`(`when (payment.method) { CARD -> … }`)은 갈래가 메서드의 이름을 말할 때만 그렇게 본다.

- **남는 위험:** 메서드를 담지 않은 이름의 값을 가르는 `switch`(`switch (req.kind) { case "GET": … }`), 함수가 만든 값을 소문자 글로 가르는 `switch`(`switch (getMethod(req)) { case "get": … }`)는 전처럼 두 갈래를 모두 인정한다. 요청이 아닌 것의 `method`를 담은 변수(`const verb = input.method`)로 다른 파일의 목록에 묻는 조건도 전처럼 읽지 않는다. §5.7에 적는다.

## §2. R-1의 수정이 만든 틀린 「확인됨」

| R번호 | 규칙 | 구현 위치 | 막는 모양(지금 ❌) | 지키는 모양(지금 ✅) | 바꾸는 규칙 |
|---|---|---|---|---|---|
| R505 | ① 데코레이터의 인자에서도, 다른 것을 설명하는 객체 안의 이름은 등록이 아니다(V1-3). ② 감싼 호출에서 이름만 보고 함수가 아니라고 뺀 인자가 있고 남은 하나도 설정처럼 보이는 이름이면, 어느 것도 핸들러로 정하지 않는다(V2-2) | `registeredNames.ts` `isGiven`, `handedOver.ts` `wrappedIn` | `@SqsConsumer({ queue: 'orders', deadLetter: { queue: 'paid' } })`의 `paid`, `unlessElse(listOptions, options)`의 `listOptions` | `@Processor({ name: 'paid' })`, `asyncHandler(listOptions)`, `asyncHandler(list, options)` | R415, R418 |
| R506 | 조건문, 반복문, `else`, `try`, `catch`, `finally`, `switch`, 함수 선언의 블록을 닫는 `}` 다음 줄은 늘 새 문장이다. 찾는 이름이 없는 조건에서 견주는 방향이 서로 섞이면 읽지 못한 조건으로 둔다(V3-3) | `statements.ts`, `conditions.ts` `truthOf` | 세미콜론 없이 `}` 다음 줄에 쓴 `['POST', 'DELETE'].includes(req.method) && create(req)`의 `create`(`GET`에서) | 객체 리터럴이나 함수 식의 `}` 뒤에 이어 쓴 멤버와 호출 | R398, R416 |
| R507 | 함수 안인지 볼 때 호출의 타입 인자(`unwrap<Order, ApiError>(`)를 괄호처럼 건너뛴다(F-1) | `fileMethods.ts` `standsInFunction` | `pages/api` 파일의 `const save = async (o) => unwrap<Order, ApiError>(await api.post('/audit', o));`(`POST` 시작점) | 함수 밖의 `nc<Req, Res>().post(create)` | R419 |
| R508 | `pages/api` 파일의 함수 밖에 있는 `.post(…)`와 `allow(['POST'], …)`는, 파일이 내보내는 값에 들어 있거나 그 사슬의 첫 이름이 내보내는 값에 쓰일 때만 메서드의 처리로 센다(F-2). 이름은 `const`로 이어진 것(`router` → `wrapped` → `export default wrapped`)까지 따라가고, 내보내는 함수의 본문과 매개변수에 있는 이름은 세지 않는다 | `fileMethods.ts` `takesMethod` | `seen.delete('x')`, `global.cache?.delete('orders')`, `const warm = api.post('/warmup')`, `function warm(client = api.post('/warm'))`, `const warm = request('POST', UP)` | `export default nc().get(list).post(create)`, `handler.post(create); export default handler`, `export default withSession(router)`, `module.exports = nc().post(create)`, `const app = new Hono(); app.post('/', create); export default handle(app)` | R419 |
| R509 | 메서드를 묻는 `switch`에 메서드를 알아볼 수 없는 라벨(`case CREATE_METHOD:`)이 있고 찾는 메서드의 라벨이 없으면, `default`도 그 메서드의 것으로 인정하지 않는다(F-3). 캐스트는 R503이 뗀다 | `otherMethods.ts` `readSwitch`, `switchAsks` | `case 'GET':`, `case CREATE_METHOD:`, `default: audit(req)`에서 `POST`의 `audit`. `switch (req.method)`와 `switch (req.method as HttpMethod)` 모두 | 라벨이 모두 글일 때의 `default`, `case Http.Post:`가 있을 때 `GET`의 `default` | R416 |

**구현하며 정한 것:**

- **R505의 ①:** (리뷰) 데코레이터의 인자에서는 막을 키를 적는 대신 인정할 키를 적었다. 이름을 감싼 키가 이름을 뜻하는 것(`queue`, `topic` 등)이거나 `from`, `source`, `input`, `on`, `options`, `config`일 때만 등록으로 본다. `dlq`, `retry`, `fallback`, `replyTo`, `redrivePolicy`가 빠져 있었다. 데코레이터가 아닌 등록(`consumer.subscribe({ topic: 'orders', dlq: { queue: 'paid' }, run })`)에서는 막을 키에 이것들을 더했다.
- **R505의 ②:** 이름만으로 뺀 인자 가운데 상수 이름(`LIMIT`), 숫자, 그 파일이 값이나 함수로 정의한 이름은 「이름만 보고 뺀 것」으로 세지 않는다. 코드에서 함수가 아닌 것을 알 수 있기 때문이다.
- **R506:** (리뷰) 다음 줄이 `[`나 `(`로 시작할 때는 화살표 함수의 블록, 맨 블록, `type`과 `interface`와 클래스 선언의 `}`도 문장의 끝으로 본다. JS에서 그 뒤에는 색인이나 호출이 이어질 수 없다.
- **R508:** (리뷰) 라우터일 수 없는 값(`new Map()`, `new Set()` 등)과 `await`로 기다려 받은 값의 이름은 따라가지 않고, 인자가 글뿐인 호출(`cache.delete('orders')`, `api.post('/warmup')`)은 처리로 세지 않는다. 조건이나 반복문 뒤의 등록(`if (enabled) handler.post(create);`)은 처리로 세지 않는다. `if (isWarm) api.post(WARMUP, body);`와 모양이 같다.
- **R508:** 「내보내는 값」은 기본으로 내보내는 값(`export default`, `export { a as default }`, `export =`, `module.exports`, `exports.default`)만 센다. `pages/api`의 핸들러가 기본 내보내기이기 때문이다. 그래서 `export const POST = handle(app)`만 있는 파일과, 내보내는 함수의 본문에서만 라우터를 쓰는 파일(`export default (req, res) => router.run(req, res)`)은 「확인 안 됨」이 된다.
- **R509:** 메서드를 알아볼 수 없는 라벨의 가지가 돌아가며 끝나면, `switch` 아래의 코드도 인정하지 않는다. 핸들러가 메서드 하나에만 쓰여도 같다. `case Http.Post:`는 `POST`에서 그 가지도 `default`도 인정하지 않는다. (리뷰) 라벨은 글 하나이거나 마지막 낱말이 메서드의 이름일 때만 알아본 것으로 본다. `case VERBS['write']:`, `case verbFor('write'):`, `case Options.write:`는 알아볼 수 없는 라벨이다.

## §3. 잃은 맞는 「확인됨」

### R510. 읽지 못한 메서드 조건 (V3-6, V2-1)

- **규칙:** 메서드를 묻지만 읽지 못하는 조건은 지금처럼 그 조건이 정하는 것을 모두 인정하지 않는다. 다음 둘만 예외다.
  1. **같은 파일의 목록:** `const`로 한 번 선언하고 글만 든 목록(`[…]`, `new Set([…])`, `as const`나 `Object.freeze`를 붙인 것)에 `includes`나 `has`로 묻는 조건은, 목록에 그 메서드가 있는지로 읽는다. 목록에 펼침(`...`)이나 글이 아닌 값이 있거나, 파일이 그 목록을 고치면(`push`, `add`, `delete`, 대입) 읽지 않는다. 이름은 그 자리에서 가리키는 변수로 찾는다(R346).
  2. **메서드 하나에만 쓰이는 핸들러:** 읽지 못한 조건이 돌아가거나 던지며 끝나면, 그 **아래**의 코드는 인정한다. 조건의 갈래 **안**은 지금처럼 인정하지 않는다. 핸들러가 메서드 하나에만 쓰인다는 것은 다음을 모두 만족하는 것이다.
     - 등록하는 자리에 있는 메서드가 찾는 것 하나뿐이다(`app.get(…)`, `@Get()`, `method: "GET"`, `export function GET`). `.all`, `.on([…])`, 메서드가 여럿인 목록, 메서드가 다른 데코레이터 둘, 메서드가 없는 등록은 하나로 보지 않는다.
     - 함수가 그 자리에 바로 적혀 있다. 이름으로 넘긴 함수의 본문은 지금도 시작점의 것으로 읽지 않는다.
     - 이름이 있는 함수(`export function GET`, 데코레이터가 붙은 메서드)는 그 이름이 파일의 다른 곳에 나오지 않는다. `export { GET as POST }`나 `this.handle(req)`가 있으면 하나로 보지 않는다.
- **방향:** `tokensOfOthers`는 지금 메서드의 이름만 받는다. 시작점의 줄에서 첫 함수의 본문이 시작하기 전까지를 읽어, 위의 조건을 그 안에서 정한다. 알 수 없으면 하나로 보지 않는다.
- **구현하며 정한 것:**
  - (리뷰) 목록을 읽기만 하는 것으로 아는 쓰임만 허용하고, 그 밖의 쓰임이 파일에 하나라도 있으면 목록을 읽지 않는다. 허용하는 것은 읽기만 하는 멤버(`includes`, `join`, `map` 등), 대입하지 않는 색인, 펼침, `typeof`, `for … of`, `export { … }`, 읽기만 하는 호출(`res.setHeader('Allow', WRITES)`, `new Set(WRITES)`)의 인자다. 처음에는 고치는 것으로 아는 쓰임만 막아서 `(WRITES as string[]).push('GET')`, `const w = WRITES; w.push('GET')`, `Object.assign(WRITES, …)`을 놓쳤다.
  - 목록의 길이를 바꾸는 것(`WRITES.length--`)과 이름의 글로 부르는 것(`WRITES["push"]("GET")`)도 고치는 것으로 본다. 조합 비교에서 찾았다. (4회차 리뷰) `--WRITES.length`, `WRITES.length *= 0`, `WRITES[0] ||= 'GET'`, `[WRITES[0]] = ['GET']`, `for (WRITES[0] of …)`도 고치는 것으로 본다. 목록을 세 번째 매개변수로 받는 콜백(`WRITES.forEach((w, i, all) => all.push('GET'))`)과, 그 파일이 정의한 같은 이름의 함수에 넘긴 것(`function log(list) { … } log(WRITES)`)은 읽기로 보지 않는다. (5회차 리뷰) 목록의 메서드에 넘긴 함수는 그 자리에 적었고, 목록을 받을 매개변수나 `...`, `arguments`가 없을 때만 읽기로 본다. `WRITES[0] >>>= 1`도 고치는 것이다. `res.setHeader(…, WRITES)`처럼 점 뒤에 있는 읽기 호출은 그 앞이 응답, 헤더, 로그, `JSON`, `Object`처럼 알려진 것일 때만 읽기로 본다.
  - (리뷰) 같은 이름의 반복문 변수나 매개변수를 묻는 조건은 파일의 목록으로 읽지 않는다.
  - (리뷰) 메서드 이름의 호출은 첫 인자가 `/`로 시작하는 경로이거나 함수가 첫 인자 안에 있을 때만 등록으로 본다(`app.get('/orders', …)`, `nc().get(…)`). `export default cache.get('orders', async (req, res) => …)`는 하나로 보지 않는다. 등록하면서 이름을 주는 함수(`app.get('/orders', run = (req) => …)`)와 `@HttpPost`처럼 메서드의 이름으로 끝나는 데코레이터가 더 붙은 메서드도 하나로 보지 않는다.
  - (리뷰) 등록하면서 이름을 주는지는 그 등록의 문장 안에서만 본다. 처음에는 앞 문장의 `=`까지 세어서, 함수나 클래스 안의 등록이 다른 문장 뒤에 있으면(Fastify의 플러그인, `logger` 필드가 있는 컨트롤러) 2번이 전혀 적용되지 않았다.
  - (리뷰) 이름이 `cache`, `client`, `store`, `repository`, `service`로 끝나는 것의 호출(`cache.get('/orders', async (req, res) => …)`)은 메서드 하나의 등록으로 보지 않는다.
  - (리뷰) 다른 메서드로 다시 등록할 수 있게 이름을 준 것도 하나로 보지 않는다. 변수나 필드에 담은 라우트 객체(`const route = { method: "GET", handler }`)와 등록하는 호출의 결과(`const run = app.get(…)`)다. (4회차 리뷰) 등록하는 호출은 혼자 서는 문장이어야 한다. `return make({ … })`, `export default make({ … })`, `const route = new Route({ … })`, 배열이나 객체에 담은 것은 하나로 보지 않고, 받은 것을 담아 두는 호출(`routes.push({ … })`, `Object.assign(route, { … })`)도 등록으로 보지 않는다. (5회차 리뷰) 앞의 것이 라우터를 만드는 호출(`new Hono()`, `nc()`, `express.Router()`)일 때만 담기는 것이 라우터라고 본다. 만든 라우터에 바로 이어 쓴 것(`const app = new Hono().get('/orders', …)`, `export default nc().get(…)`)은 담기는 것이 라우터이므로 하나로 본다. 메서드의 이름을 말하는 인자를 받는 다른 데코레이터(`@AlsoOn("post")`, `@AlsoOn(HttpMethod.Post)`, `@Verbs("get", "post")`, 5회차에 더한 `@AlsoOn("GET,POST")`, `@AlsoOn("POST /orders")`, `@AlsoOn({ post: true })`, `@AlsoOn(WRITE_METHODS)`)가 붙었거나, 이름과 같은 글이 파일에 있는 메서드(`this["handle"](req)`, `call(this, "handle", req)`)도 하나로 보지 않는다.
  - (리뷰) 목록의 글이 소문자인데(`['post']`) 변환하지 않은 `req.method`로 묻거나, 대문자인데(`['POST']`) `req.method.toLowerCase()`로 물으면 읽지 않는다. 언제나 거짓인 조건이다. (5회차 리뷰) 변수에 담아 물어도(`const verb = req.method.toLowerCase()`) 담은 값을 따라가서 같게 본다. 이름은 다섯 번까지 따라간다. (6회차 리뷰) 담은 값을 찾지 못하면(`const { method: verb } = req`) 변환하지 않은 메서드로 보고, 소문자 목록에 물은 조건을 읽지 않는다.
  - `ALLOWED.includes(req.method ?? "")`처럼 묻는 값에 다른 식이 붙은 것과 `indexOf`로 묻는 것은 읽지 않는다. `(ALLOWED as readonly string[]).includes(…)`는 읽는다.
  - 감싼 내보내기(`export const GET = withAuth(async …)`)도 `export function GET`과 같게 본다. 객체의 키 아래에 적은 함수(`{ GET: (req) => … }`)와 `throws`가 있는 Java 메서드는 하나로 보지 않는다.
- **대가:** 메서드 하나에만 쓰이는 핸들러에 그 메서드로는 실행되지 않는 코드가 있으면 「확인됨」이 될 수 있다. 예를 들어 `app.get(…)` 안의 `if (isRead(req.method)) return list(req);` 아래에 `create(req)`가 있는 경우다. 어차피 실행될 수 없는 코드라서 일부러 쓰는 일은 드물다고 본다(추론). §5.7에 적는다.
- **바꾸는 규칙:** R416

| 모양 | 시작점 | 지금 | 뒤 |
|---|---|---|---|
| 같은 파일의 `ALLOWED = ['GET', 'POST']`, `if (!ALLOWED.includes(req.method)) return …;` 아래의 `list` | `GET`, `pages/api`의 기본 핸들러 | ➖ | ✅ |
| 같은 파일의 `WRITES = ['POST', 'PUT']`, `if (!WRITES.includes(req.method)) return list(req);`의 `list` | `GET`, `app.all` | ➖ | ✅ |
| 같음, 그 아래의 `create` | `GET`, `app.all` | ➖ | ➖ |
| `if (!(await authorize(req.user, req.method))) return …;` 아래의 호출 | `app.post`, `export function GET` | ➖ | ✅ |
| `if (!csrf.verify(req.method, req.headers)) return …;` 아래의 호출 | `app.post` | ➖ | ✅ |
| `if (isWrite(req.method)) return create(req);`의 `create`(갈래 안) | `app.get` | ➖ | ➖ |
| 같음, 그 아래의 `list` | `app.get` | ➖ | ✅ |
| 같은 조건의 `create`와 `list`, `export { GET as POST }`가 있는 `export function GET` | `GET` | ➖ | ➖ |
| 같은 조건의 `create`와 `list`, `@Get()`과 `@Post()`가 함께 붙은 메서드 | `GET` | ➖ | ➖ |
| 다른 파일의 `ALLOWED`나 `WRITES`, `isWrite(req.method)`, `authorize(req.user, req.method)` 아래의 모든 호출 | `app.all`, `pages/api`의 기본 핸들러 | ➖ | ➖ (Q1) |

### R511, R512

| R번호 | 규칙 | 구현 위치 | 되찾는 모양(지금 ➖) | 막아 둘 모양 | 바꾸는 규칙 |
|---|---|---|---|---|---|
| R511 | 요청의 것인지 알 수 없는 `….method`를 가르는 `switch`에서, 낱말로 적은 라벨은 메서드의 이름이 조각으로 들어 있을 때만(`METHOD_GET`, `HttpGet`) 메서드일 수 있는 것으로 본다(F-4). 그런 라벨이 없으면 메서드를 가르지 않는 `switch`다 | `otherMethods.ts` `switchAsks` | `switch (payment.method) { case PaymentMethod.CARD: … }`의 모든 호출. Java의 `case CARD ->`도 같다 | `switch (request.raw.method) { case METHOD_GET: … case METHOD_POST: … }`의 다른 메서드 가지 | R416 |
| R512 | 이름과 핸들러 키가 한 객체에 있는지는 그 이름을 감싸는 `{ … }`의 끝까지 본다. 사이에 여러 줄의 객체가 있어도 된다(V1-6). 핸들러 키는 그 객체의 바로 안에 있는 것만 센다 | `registeredNames.ts` `isEntry`, `isSettings` | `{ path: "/orders", meta: {` 여러 줄 `}, component: Orders }`, `{ id: "paid", retry: {` 여러 줄 `}, run: … }` | 핸들러 키가 안쪽 객체에만 있는 것, 이웃한 다른 항목에 있는 것 | R418 |

**구현하며 정한 것:**

- **R511:** (리뷰) 되찾는 기준을 뒤집었다. `method`를 가진 것의 이름이 `payment`, `shipping`, `delivery`, `refund`, `order`, `charge`, `invoice`, `transfer`, `auth` 등으로 끝날 때만 되찾고, 나머지는 모두 메서드일 수 있는 것으로 둔다. 처음에는 요청으로 아는 이름(`req`, `request`, `ctx`, `context`)만 남겨서 `raw.method`, `httpRequest.method`, `(req.raw as any).method`가 결제 수단처럼 읽혔다. `input`, `data`, `body`, `query`, `form`은 요청의 메서드도 담을 수 있어(`input.method`를 `case Verb.READ:`로 가르는 것) 되찾지 않는다. 이름은 `.method` 바로 앞의 것 하나만 낱말로 나누어 마지막 낱말을 본다. 캐스트한 요청(`(req as RequestWithAuth).method`), 인자를 받는 호출(`getRequest(order).method`), 이름에 `req`나 `http`가 든 것(`requestAuth.method`), `_method`와 `httpMethod`는 되찾지 않는다. 라벨이 HTTP 메서드의 글이면 머리의 이름과 관계없이 메서드를 가르는 `switch`로 본다. 되찾는 것은 `switch`뿐이다. `if (method === PaymentMethod.CARD)`처럼 `if`로 견준 것은 지금처럼 「확인 안 됨」이다. (5회차 리뷰) Kotlin의 `when (val method = payment.method)`는 `=` 뒤의 값으로 읽는다. 4회차의 수정이 잃게 한 것이다.
- **R512:** 그 이름의 문장 안에서 핸들러 키를 찾지 못했을 때만 파일 전체에서 찾는다. 이때 다른 것을 설명하는 객체 안의 이름은 세지 않는다. 엔드포인트의 객체(`{ method, path, schema: {` 여러 줄 `}, handler }`)는 범위에 없어 그대로 두었다.
- **R512(비교에서 찾아 좁힌 것):** 등록된 레포에서 전후를 견주다가 틀린 「확인됨」 두 모양을 찾았다. 하나는 요청의 옵션(`$.ajax({ type: "POST", data: {` 여러 줄 `}, success: function (r) {`)에서 `function`을 핸들러 키로 읽은 것이고, 하나는 화면에 줄 값(`{ kind: "notice", title, text, action: linkOf(card) }`)이다. 그래서 파일에서 찾은 것은 항목의 맨 앞에 있는 이름만 키로 보고, 값이 실행되는 것일 때만 인정한다. 함수, 함수의 이름(아래 「2회차 리뷰에서 더 좁힌 것」), 이 클래스의 메서드(`this.onPaid`)다. 다른 객체의 멤버(`h.onPaid`), 호출의 결과(`wrap(onPaid)`), 삼항은 전처럼 「확인 안 됨」이다. 화면(`component: Orders`)은 R418대로 글이나 수가 아닌 값이면 된다. 한 줄로 적은 것은 R418의 남는 위험 그대로다.
- **R512(리뷰에서 더 좁힌 것):** 파일에서 찾을 때의 키를 실행되는 것만 뜻하는 것(`handler`, `run`, `consume` 등)으로 좁혔다. `callback`, `action`, `query`, `job`, `task`는 뺐다. `resolve`와 `effect`는 그 자리에 함수를 적었고 옆에 `reject`가 없을 때만 인정한다(`{ name, inputSchema: {` 여러 줄 `}, resolve: (a) => … }`). 화면의 키는 값이 함수, 요소, 배열, 불러오는 호출(`lazy(…)`)이거나 대문자로 시작하는 부품의 이름일 때만 인정한다. `queue.add({ name, data: {` 여러 줄 `}, callback })`, `toast.show({ type, props: {` 여러 줄 `}, action: () => … })`, `request({ url, params: {` 여러 줄 `}, page: query.page })`가 등록으로 보이던 것을 막는다.
- **R512(2회차 리뷰에서 더 좁힌 것):** 실행되는 것을 이름만으로 적었으면(`run: pay`, `handler`), 그 파일이 그 이름의 함수를 정의하거나 `import`할 때만 인정한다. `controller: abort`, `listener: el`, `work: hours`가 등록으로 보이던 것을 막는다. `require(…)`로 가져온 이름은 인정하지 않는다. 화면의 키 가운데 `view`, `page`, `screen`은 함수, 요소, 불러오는 호출이거나 부품의 이름 하나(`screen: OrdersScreen`)일 때만 인정한다. `view: ViewMode.Compact`, `page: Page.First`, `page: query.page as PageNumber`를 막는다.
- **R512(3회차 리뷰 뒤에 더 좁힌 것):** 화면의 키 `render`도 `view`, `page`, `screen`과 같게 본다. 이 넷의 값이 배열이면(`page: [query.page]`) 인정하지 않는다. `import(pay)`처럼 불러오는 호출의 인자로 쓴 이름은 `import`한 것으로 세지 않는다. 그래서 `render: Views.Orders`는 「확인 안 됨」이다.
- **R512(결과 검토의 답으로 더 좁힌 것):** 이름만 적은 값은 실행되는 것의 근거로 보지 않는다(오너의 결정, 2026-12-30). `work: hours`처럼 `import`한 값이 함수인지는 그 파일만 보아서 알 수 없기 때문이다. 파일에서 찾은 핸들러 키는 그 자리에 함수를 적었을 때만 인정한다(`run: (p) => …`, `run: async function pay(p) { … }`, `run(p) { … }`). 그래서 `run: onPaid`, `run,`, `run: this.onPaid`는 같은 파일의 함수를 가리켜도 「확인 안 됨」이다. 화면에서는 `component`와 `Component`에 적은 부품의 이름(`component: Orders`)만 이름으로 인정한다. `view: Compact`, `element: Element`, `loader: Spinner`는 막고, 이름에 타입만 붙인 것(`element: el as Element`)도 이름만 적은 것으로 본다. 함수, 요소(`<Orders />`), 불러오는 호출(`lazy(…)`, `lazy<View>(…)`, `React.lazy(…)`)은 그대로 인정한다. 위 항목들에서 이름만으로 적은 핸들러를 인정한다고 한 부분은 이 항목으로 바뀐다.
- **R512(4회차 리뷰 뒤에 더 좁힌 것):**
  - **메뉴:** `children`, `routes`, `components`, `loader`의 배열은 그 안에 보이는 것이 있을 때만 화면의 근거로 본다. 보이는 것은 요소, 함수, 불러오는 호출, `component`에 적은 부품의 이름이고, 배열 안의 배열은 열 겹까지 본다. `{ path: "/orders", children: [{ path: "/orders/new", icon: Plus }] }`는 메뉴의 항목이다. 전부터 통과하던 한 줄짜리 메뉴와 빈 배열(`children: []`)도 막는다. 한 줄로 쓴 배열도 열 겹까지만 보고, 더 깊으면 보이는 것이 없다고 본다. 한도가 없을 때는 수천 겹에서 판정이 오류로 끝났다(5회차 리뷰). 펼친 것(`[...more]`)이나 이름(`[orders]`)이 든 배열은 안을 읽을 수 없다. 한 줄로 쓴 객체에서는 전처럼 인정하고, 여러 줄의 객체 뒤에서는 인정하지 않는다.
  - **타입 정의:** `type`, `interface`, 클래스의 몸통, `|`와 `&`의 갈래, `as`와 `satisfies` 뒤, 변수와 매개변수의 `:` 뒤에 있는 객체는 등록이 아니다. `run: (o: Order) => void`는 함수의 타입이다. 전부터 통과하던 한 줄짜리 타입도 막는다.
  - **호출로 감싼 값:** 안쪽에 요소나 부품의 이름이 있는 호출(`withAuth(Orders)`, `connect(x)(Orders)`)과 함수로 불러오는 호출(`lazy(() => import(…))`)만 인정한다. 부품의 이름을 받는 호출은 `component`와 `element`에서만 인정한다. `loader: asyncTimeout(5)`, `component: getKind(value as Component)`, `element: document.querySelector(Selector)`는 인정하지 않는다. `components: { default: Orders }`는 안의 값을 `component`처럼 본다.
- **R512(5회차 리뷰 뒤에 더 좁힌 것):**
  - **타입 정의:** 여러 줄로 쓴 머리(`type Job<` 여러 줄 `> = {`, `interface Job extends` 여러 줄 `{`, `class Job implements` 여러 줄 `{`), 객체 메서드가 돌려주는 타입(`{ get(): { … } { … } }`), 변수 여럿을 한 번에 선언한 것(`let a = 1, job: { … }`)도 타입으로 읽는다. 머리가 500토큰을 넘어 끝까지 읽지 못하면 타입으로 본다. (6회차 리뷰) 머리가 될 수 없는 것(`;`, 새 문장을 시작하는 줄)을 만나면 비교의 `>`로 본다. `n > 3 ? { name: "paid", run: … } : null`을 긴 파일의 아래쪽에서 잃던 것을 되돌린다. 키의 이름이 `function`, `class`, `interface`, `return`인 것(`{ type: "function", function: { name: "paid", run: (o) => … } }`)은 선언으로 읽지 않는다. 뒤의 것은 4회차의 수정이 잃게 한 것이다.
  - **화면이 아닌 것:** `Link`로 끝나는 부품(`component: NavLink`), 요소를 적은 `loader`(`loader: <Spinner />`), `default`가 없는 `components`(`components: { Row: TableRow }`)는 화면의 근거로 보지 않는다.
- **R512(함께 막힌 것):** 같은 판단을 이름을 등록할 수도 있는 호출의 인자에도 쓰므로, `true`, `null`, `undefined`만 받는 `jobRow("paid", "today", true)`는 더는 등록으로 보지 않는다. 전부터 있던 틀린 「확인됨」이다.

## §4. 서버

| R번호 | 규칙 | 구현 위치 | 지금 | 뒤 | 바꾸는 규칙 |
|---|---|---|---|---|---|
| R513 | 다시 찾기에서 git이 실패한 사본을 옛 레포의 것으로 되돌리는 근거는, git이 옛 레포의 키로 답한 사본만 쓴다. 이번에 찾은 사본이 어느 레포의 것인지는 스스로의 근거가 되지 않는다(A-1) | `scan.ts` `keepUnread` | 원격이 없는 폴더가 다른 레포로 바뀐 뒤 `git worktree list`가 실패하면 옛 레포의 키로 돌아간다. 첫 커밋을 고쳐 쓴 레포에 빈 등록이 남아 있으면 다시 찾아도 풀리지 않는다 | 새 레포의 키. git이 잠깐 실패했을 때 사본과 오너의 선택을 지키는 것은 그대로다 | R378 |
| R514 | `gitdir`가 비었고 이름의 모양(`<UUID>-<번호>`)만으로 알아본 등록은 `index`가 없을 때만 지운다. 이 앱의 폴더에 있던 이름(`names`)으로 알아본 것은 지금처럼 지운다(A-2) | `worktree.ts` `dropGoneWorktrees` | 다른 도구가 만든 worktree의 등록을, 스테이징한 내용과 함께 지운다 | 남긴다. 만들다 만 등록에는 `index`가 없으므로 지금처럼 지운다 | R349, R410 |

- **R513에서 구현하며 정한 것:** git이 키를 답하지 못한 사본도, 옛 레포의 다른 사본과 함께 찾아졌으면 근거로 쓴다. git이 잠깐 실패했을 때 오너의 선택을 지키는 데 필요하다. 혼자 찾아졌거나 다른 레포의 사본하고만 함께 찾아진 것은 쓰지 않는다.
- **R513에서 남는 것:** (리뷰) 옛 레포의 사본 둘이 함께 같은 다른 레포의 worktree로 바뀌고 git이 그 가운데 하나에서만 실패하면, 둘 다 옛 레포의 키로 돌아간다. 서로가 「함께 찾아진 옛 사본」으로 보이기 때문이다. git이 답하는 다음 찾기에서 바로잡힌다. 드문 경우라 고치지 않는다.
- **테스트:** R513은 `worktree list`의 실패, 첫 커밋을 고쳐 쓴 것, 한 번만 실패하는 `--show-toplevel` 세 경우를 진짜 git으로 만든다. 지금 있는 「when git fails」 테스트는 그대로 통과해야 한다. R514 때문에 `recovery.test.ts`의 R410 테스트 하나를 바꿨다. 다 만든 worktree의 `gitdir`만 비워 「만들다 만 등록」으로 쓰던 자료에서 `index`도 지운다. git은 `index`를 마지막에 쓰므로 실제로 만들다 만 등록에는 없다.
- **남는 위험:** R514에서 `git worktree add --no-checkout`으로 만든 worktree에는 `index`가 없다. 이름과 빈 `gitdir`까지 겹치면 그 등록은 지워지지만, 스테이징한 내용은 없다. 반대로 앞 버전이 다 만든 등록의 `gitdir`만 비면 지우지 않고 남긴다. git이 `git gc`에서 정리한다.

## §5. 느린 읽기

R515: 다음 네 모양을 읽는 시간이 크기에 비례한다(R366을 지키지 못한 곳). 고친 뒤에도 비례하지 않으면 그 항목은 되돌리고 「남는 위험」에 그대로 둔다. 원인은 5회차 리뷰어가 코드에서 짚은 것이고, 고치기 전에 프로파일로 다시 확인한다.

| 항목 | 모양 | 원인 | 방향 |
|---|---|---|---|
| V1-7 | 같은 이름이 수천 줄 되풀이되는 객체 | 이름마다 객체의 항목 전체를 다시 나눈다 | 객체마다 한 번만 나눈다 |
| V3-4 | `return null;`이나 상수 인자가 수천 개인 핸들러 | 이름마다 파일 전체를 훑는다 | 이름의 자리는 색인에서 찾고, 답은 파일마다 남겨 둔다 |
| V3-5 | JSX 요소가 수천 개 이어진 파일 | `=`마다 값의 끝을 끝까지 찾은 뒤에 길이를 본다 | 값의 끝을 찾을 때 읽는 토막 수에 한도를 둔다. 넘으면 지금처럼 읽지 않는다 |
| F-5 | `.put(…)`이 수천 겹으로 겹친 파일 | 바깥 괄호를 끝까지 두 번 걷는다 | 깊이에 한도를 둔다. 넘으면 그 안의 호출은 인정하지 않는다 |

**구현하며 정한 것:** (리뷰) 이 스테이지가 더한 코드도 다음 모양에서 제곱으로 느려져 함께 고쳤다. 테스트의 크기에서 고치기 전에는 한도를 넘고, 고친 뒤에는 0.2초 안에 끝난다.

| 모양 | 고친 방법 |
|---|---|
| 같은 이름의 변수나 목록을 블록마다 선언한 파일 | 이름이 나오는 자리를 블록별로 한 번만 나눈다 |
| 읽지 못한 메서드 조건이 수천 개이고, 함수의 앞에 큰 값이 있는 파일 | 핸들러가 메서드 하나의 것인지를 함수마다 한 번만 정한다 |
| `else if`나 `a ? b : c ? d : …`가 수천 개 이어진 것 | 이어진 것의 끝을 처음 하나에서만 찾는다 |
| `f(f(…).method).method`를 수천 겹 쌓은 조건 | 긴 값은 끝의 200토막만 이름으로 읽고, 괄호가 열 겹보다 깊으면 `if`가 묻는 것 안의 호출을 인정하지 않는다 |
| `resolve: (a) => …`가 되풀이되는 객체 | `reject`가 있는지를 객체마다 한 번만 찾는다 |
| 같은 목록을 수천 번 넘기는 파일(`res.json(WRITES);`) | 받는 이름이 읽기만 하는지를 이름마다 한 번만 정한다 |
| 머리 안에 `when`이 겹겹이 든 Kotlin 코드 | 머리가 300토막보다 길면 읽지 않고, 안의 호출을 인정하지 않는다 |

## §6. 고치지 않는 이웃

계획하며 지어낸 코드를 돌리다가 찾았고, 범위에 없어 고치지 않는다. §5.7에 적는다.

- **다른 이름을 견주는 조건의 안쪽:** `queue.process("paid", async (job) => {` 안에서 다른 이름의 목록(`!HANDLED.includes(job.name)`)으로 먼저 거르면, 그 아래의 `if (job.name === "refunded") return refund(job);`에 있는 `refund`가 `paid`의 것으로 「확인됨」이 된다. R-1 전부터 그랬다. R510의 1이 이 모양에도 닿는지는 구현하며 확인하고, 닿지 않으면 후속으로 남긴다.
  - **확인한 결과:** 닿지 않는다. 호출로 등록한 이름(`queue.process("paid", …)`)의 조건은 R416이 읽지 않기 때문이다. 후속으로 남긴다.
- R501과 R502에 적은 이웃 세 모양.

구현하며 재현 코드를 돌리다가 더 찾은 것이다. 모두 `30702b9`에서도 같다.

- **이름 있는 요청의 `….method`를 넘기는 조건:** `if (isWrite(request.raw.method)) return create(request);`의 `create`가 `GET`에서 「확인됨」이 된다.
- **함수 안이나 세미콜론 없는 줄 아래에서 감싼 라우터를 한 줄로 쓴 것:** `return withSession(nc().get((req, res) => list(req)).post((req, res) => create(req)));`에서 `create`가 `GET`의 것으로 「확인됨」이 된다.
- **내보내는 값의 인자에 든 HTTP 호출:** `export default withCache(api.post('/warmup'), handler)`에서 `POST` 시작점이 「확인됨」이 된다.
- **액션을 가르는 Java의 `switch`:** 시작점을 `case` 줄부터 적으면 그 가지의 호출이 「확인 안 됨」이 된다. `:`로 쓴 것도 같다.

## §7. 불변식

- 고친 뒤에 새로 「확인됨」이 되는 것은 R501의 3, R503, R510, R511, R512의 모양뿐이다. 그 밖에 새로 「확인됨」이 된 것이 비교에서 나오면 결함으로 본다.
- 읽지 못하는 모양은 「확인 안 됨」으로 둔다.
- 오너의 레포에서 지우는 것이 지금보다 늘지 않는다.
