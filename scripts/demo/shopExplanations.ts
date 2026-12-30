// What the explaining calls say of the shop in the demo `normal` (2-14). As in a real answer, not every step has some.
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { lineOf, type Explanations, type Shop } from "../../test/helpers/shopRun";

export function shopExplanations({ web, api, worker }: Shop): Explanations {
  const line = (repo: string, path: string, needle: string): number => lineOf(readFileSync(join(repo, path), "utf8"), needle);
  const source = (name: string, repo: string, path: string, needle: string, text: string) => ({ name, repo, path, line: line(repo, path, needle), text });

  const CHECKOUT = "src/pages/checkout.tsx";
  const ORDERS = "src/routes/orders.ts";
  const LIMIT = "src/middleware/rateLimit.ts";
  const SERVICE = "src/orders/service.ts";
  const PAYMENT = "src/actions/payment.ts";
  const GATEWAY = "src/gateway.ts";
  const RESPONSE = "src/gateway-response.ts";
  return {
    "Checkout page": {
      how: "버튼을 누르면 결제를 요청하고, 서버가 요청을 받으면 「Payment requested」를 보인다. 결제가 승인되었는지는 이 화면이 알지 못한다.",
      notes: [
        { line: line(web, CHECKOUT, "useState(false)"), text: "`paid`는 결제가 끝났다는 뜻이 아니라 요청이 접수되었다는 뜻이다" },
        { line: line(web, CHECKOUT, "<button"), text: "누르는 동안 버튼을 막지 않아 두 번 누르면 두 번 요청한다" },
      ],
    },
    "POST /orders/:id/pay": {
      how: "로그인과 요청 횟수를 확인한 뒤 주문 번호를 결제에 넘기고 바로 답한다.",
      notes: [
        { line: line(api, ORDERS, "router.post('/:id/pay'"), text: "앞의 두 함수가 통과시킨 요청만 아래 코드에 이른다" },
        { line: line(api, ORDERS, "res.status(202)"), text: "결제 결과가 아니라 접수했다는 답이다" },
      ],
      sources: [source("ordersRouter", api, "src/app.ts", "app.use('/orders'", "이 라우터를 붙이는 곳이다. 그래서 주소가 `/orders`로 시작한다")],
    },
    rateLimit: {
      how: "IP마다 부른 횟수를 `hits`에 세고, 서른 번을 넘으면 거절한다.",
      notes: [
        { line: line(api, LIMIT, "hits.get(key)"), text: "처음 온 IP는 0에서 시작한다" },
        { line: line(api, LIMIT, "count > 30"), text: "횟수를 되돌리는 코드가 없어 한 번 넘으면 계속 거절된다" },
      ],
      sources: [source("hits", api, LIMIT, "const hits", "서버 메모리에 둔 표라서 서버를 다시 켜면 사라진다")],
      missing: ["`hits`를 비우는 코드"],
    },
    "OrderService.pay": {
      how: "주문 번호와 금액을 담은 메시지를 큐에 보낸다. 결제가 끝나기를 기다리지 않는다.",
      notes: [{ line: line(api, SERVICE, "queue.send({ action: 'paymentRequested'"), text: "금액은 주문에서 읽지 않고 `1000`으로 정해져 있다" }],
      sources: [
        source("queue.send", api, "src/queue/client.ts", "async send(", "메시지를 큐 서버에 넘긴다. 실패했는지는 확인하지 않는다"),
        source("handlePaymentRequested", worker, PAYMENT, "export async function handlePaymentRequested", "여기서 보낸 `orderId`와 `amount`를 받아 쓰는 곳이다"),
      ],
    },
    handlePaymentRequested: {
      how: "메시지의 주문 번호와 금액으로 승인을 요청하고, 거절되면 오류를 던져 처리를 멈춘다.",
      notes: [
        { line: line(worker, PAYMENT, ".charge("), text: "메시지마다 `PaymentGateway`를 새로 만든다" },
        { line: line(worker, PAYMENT, "payment declined"), text: "거절과 응답을 잘못 읽은 경우가 여기서 같은 오류가 된다" },
      ],
      sources: [
        source("queue.send", api, SERVICE, "queue.send({ action: 'paymentRequested'", "`message`를 만들어 보내는 곳이다"),
        source("QueueMessage", worker, "src/queue/messages.ts", "export type QueueMessage", "`message`의 모양이다"),
      ],
      missing: ["던진 오류를 받아 다시 시도하는 코드"],
    },
    "PaymentGateway.charge": {
      how: "결제 회사에 주문 번호와 금액을 보내고, 받은 응답을 승인 여부로 바꿔 돌려준다.",
      notes: [{ line: line(worker, GATEWAY, "await fetch("), text: "응답의 상태 코드는 보지 않아 실패한 응답도 그대로 해석한다" }],
    },
    parseGatewayResponse: {
      how: "응답의 `status` 하나만 보고 승인 여부를 정한다. 아는 값이 아니면 모두 거절로 본다.",
      notes: [{ line: line(worker, RESPONSE, "body.status ==="), text: "대문자와 소문자까지 같아야 승인으로 본다" }],
      sources: [source("parseGatewayResponse", worker, GATEWAY, "parseGatewayResponse(await", "`body`를 넘겨주는 곳이다. 결제 회사의 응답을 그대로 넘긴다")],
      missing: ["`status`에 올 수 있는 값의 목록"],
    },
    "SubscriptionService.renew": {
      how: "사용자 번호로 주문 번호를 만들어 결제와 같은 메시지를 보낸다. 그래서 워커는 둘을 구분하지 않는다.",
      notes: [{ line: line(api, "src/subscriptions/service.ts", "queue.send("), text: "`sub-`를 앞에 붙여 구독의 결제임을 남긴다" }],
    },
  };
}
