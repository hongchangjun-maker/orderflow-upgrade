import assert from "node:assert/strict";

const base = process.env.TEST_ENTRY_URL ?? "https://orderflow-korea-upgrade-staging.hhongcjun.workers.dev";
assert.ok(/^http:\/\/(localhost|127\.0\.0\.1):\d+$/u.test(base) || base === "https://orderflow-korea-upgrade-staging.hhongcjun.workers.dev");
const entry = "/api/test-session?entry=order-sheet";

async function request(path, { cookie, body, method = body ? "POST" : "GET", origin = base } = {}) {
  const response = await fetch(base + path, {
    method,
    headers: { origin, "x-orderflow-request": "1", "Content-Type": "application/json", ...(cookie ? { cookie } : {}) },
    ...(body ? { body: JSON.stringify(body) } : {}),
  });
  const data = await response.json();
  return { status: response.status, ...data, cookie: response.headers.getSetCookie()[0]?.split(";")[0] };
}

assert.equal((await request(entry, { method: "POST", origin: "https://invalid.example" })).status, 403);
const start = await request(entry, { method: "POST" });
assert.equal(start.status, 200, JSON.stringify(start.error));
assert.match(start.next, /^\/order-sheet\/[a-f\d]{32}$/u);
assert.match(start.cookie, /^orderflow_staff=/u);
const reuse = await request(entry, { method: "POST", cookie: start.cookie });
assert.equal(reuse.next, start.next);
assert.equal(reuse.cookie, undefined);
const token = start.next.split("/").at(-1);
const formPath = `/api/live-public/form/${token}`;
const response = await fetch(base + start.next);
assert.equal(response.status, 200);
assert.match(response.headers.get("x-robots-tag"), /noindex/u);
const html = await response.text();
assert.match(html, /상품 주문서/u);
assert.doesNotMatch(html, /xn--z92bu1i0sh\.kr/u);
const catalog = (await request(formPath)).data;
assert.equal(catalog.items.length, 20);
assert.equal(new Set(catalog.items.map((item) => item.category)).size, 3);
assert.equal(catalog.items.find(({ name }) => name === "오이").stock, 0);
console.log("PASS 새 링크, 재접속, 카테고리와 품절");

const product = catalog.items[0];
const payload = {
  cust_name: "시트 자동검증", mobile: "01000009971", addr: "스테이징 가상 도로", addr2: "101호",
  postal: "01234", memo: "상품 요청 테스트", delivery_memo: "배송 요청 테스트", tran_name: "가상 입금자",
  cash_receipt: "Y", cash_receipt_no: "01000009971", consent: true,
  delivery_gbn: "direct", pay_gbn: "transfer", idempotencyKey: crypto.randomUUID(),
  items: [{ seqno: product.id, qty: 2 }],
};
const quote = await request(`${formPath}/quote`, { body: payload });
assert.equal(quote.status, 200, JSON.stringify(quote.error));
assert.equal(quote.data.total, product.price * 2 + 3000);
assert.equal((await request(formPath, { body: { ...payload, consent: false } })).status, 422);
assert.equal((await request(formPath, { body: { ...payload, max_total: quote.data.total - 1 } })).status, 409);
payload.max_total = quote.data.total;
const placed = await request(formPath, { body: payload });
assert.equal(placed.status, 200, JSON.stringify(placed.error));
const duplicate = await request(formPath, { body: payload });
assert.equal(duplicate.data.key, placed.data.key);
assert.equal(duplicate.data.replayed, true);
assert.equal((await request(formPath, { body: { ...payload, memo: "바뀐 요청" } })).status, 409);
assert.equal((await request(formPath)).data.items[0].stock, product.stock - 2);
const receipt = await request(`/api/live-public/receipt/${placed.data.key}`);
assert.equal(receipt.data.total, quote.data.total);
assert.equal(receipt.data.items[0].quantity, 2);
console.log("PASS 견적, 동의, 접수증, 중복 방지와 1회 재고 차감");

const detailRequest = { body: { ocodekey: placed.data.key } };
const order = await request("/api/replica/orders/detail", { ...detailRequest, cookie: start.cookie });
assert.equal(order.status, 200, JSON.stringify(order.error));
for (const field of ["postal", "memo", "delivery_memo", "tran_name", "addr2"]) assert.equal(order.data.header[field], payload[field]);
const other = await request(entry, { method: "POST" });
assert.notEqual(other.next, start.next);
assert.equal((await request("/api/replica/orders/detail", { ...detailRequest, cookie: other.cookie })).status, 404);
console.log("PASS OrderFlow 관리 API 데이터 일치 및 매장 간 격리");
