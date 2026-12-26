import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";

const base = process.env.TEST_ENTRY_URL ?? "https://orderflow-korea-upgrade-staging.hhongcjun.workers.dev";
assert.ok(/^http:\/\/(localhost|127\.0\.0\.1):\d+$/u.test(base) || base === "https://orderflow-korea-upgrade-staging.hhongcjun.workers.dev");
const entry = "/api/test-session?entry=order-sheet";

async function request(path, { cookie, body, method = body ? "POST" : "GET", origin = base } = {}) {
  const response = await fetch(base + path, {
    method,
    headers: { origin, "x-orderflow-request": "1", "Content-Type": "application/json", ...(cookie ? { cookie } : {}) },
    ...(body ? { body: JSON.stringify(body) } : {}),
  });
  const type = response.headers.get("content-type");
  if (!type?.includes("json")) {
    const endpoint = path.split("?")[0].replace(/[a-f0-9]{16,}/gi, "[id]");
    throw new Error(`${method} ${endpoint} HTTP ${response.status} ${type} ray=${response.headers.get("cf-ray")}`);
  }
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
const legacy = await request("/api/test-session?entry=produce", {method:"POST",cookie:start.cookie});
assert.equal(legacy.status,200);
assert.match(legacy.next,/^\/order-sheet\/[a-f\d]{32}$/u);
assert.notEqual(legacy.next,start.next);
assert.equal((await request("/api/live-public/form/"+legacy.next.split("/").at(-1))).data.items.length,20);
const token = start.next.split("/").at(-1);
const formPath = `/api/live-public/form/${token}`;
const response = await fetch(base + start.next);
assert.equal(response.status, 200);
assert.match(response.headers.get("x-robots-tag"), /noindex/u);
const html = await response.text();
assert.match(html, /상품 주문서/u);
assert.doesNotMatch(html, /xn--z92bu1i0sh\.kr/u);
const catalog = (await request(formPath)).data;
const expected = JSON.parse(await readFile(new URL("../app/modules/live/market-items.json", import.meta.url), "utf8"));
assert.equal(catalog.items.length, 83);
assert.equal(new Set(catalog.items.map((item) => item.category)).size, 7);
assert.equal(catalog.items.filter(item => !item.stock).length, 15);
assert.deepEqual(catalog.deliveryOptions, ["direct"]);
assert.deepEqual(catalog.paymentOptions.map(option => option.value), ["transfer", "prepay"]);
assert.deepEqual(catalog.items.map(({category, name, unit, price, stock, maxQty}) => [category,name,unit,price,stock,maxQty]),
  expected.map(row => [row.category,row.iname.trim(),row.unit.trim(),row.cost,row.stock,row.item_max_qty ?? 0]));
console.log("PASS 새 링크, 재접속, 카테고리와 품절");

const product = catalog.items[1];
const payload = {
  cust_name: "시트 자동검증", mobile: "01000009971", addr: "스테이징 가상 도로", addr2: "101호",
  postal: "01234", memo: "상품 요청 테스트", delivery_memo: "배송 요청 테스트", tran_name: "가상 입금자",
  cash_receipt: "Y", cash_receipt_no: "01000009971", consent: true,
  delivery_gbn: "direct", pay_gbn: "transfer", idempotencyKey: crypto.randomUUID(),
  items: [{ seqno: product.id, qty: 2 }],
};
const quote = await request(`${formPath}/quote`, { body: payload });
assert.equal(quote.status, 200, JSON.stringify(quote.error));
assert.equal(quote.data.total, product.price * 2);
for (const fee of catalog.items.slice(-2)) {
  const withFee=await request(formPath+"/quote",{body:{...payload,items:[...payload.items,{seqno:fee.id,qty:1}]}});
  assert.equal(withFee.data.fee,0);
  assert.equal(withFee.data.total,31000+fee.price);
}
for (const [change, status] of [
  [{delivery_gbn:"pickup"},422], [{pay_gbn:"store"},422], [{pay_gbn:"card"},422], [{pay_gbn:"prepay"},403],
  [{items:[{seqno:catalog.items[0].id,qty:1}]},409],
  [{items:[{seqno:catalog.items.find(i=>i.maxQty===3).id,qty:4}]},422],
]) assert.equal((await request(formPath,{body:{...payload,...change}})).status,status);
assert.equal((await request(formPath, { body: { ...payload, consent: false } })).status, 422);
assert.equal((await request(formPath, { body: { ...payload, max_total: quote.data.total - 1 } })).status, 409);
payload.max_total = quote.data.total;
const placed = await request(formPath, { body: payload });
assert.equal(placed.status, 200, JSON.stringify(placed.error));
const duplicate = await request(formPath, { body: payload });
assert.equal(duplicate.data.key, placed.data.key);
assert.equal(duplicate.data.replayed, true);
assert.equal((await request(formPath, { body: { ...payload, memo: "바뀐 요청" } })).status, 409);
assert.equal((await request(formPath)).data.items[1].stock, product.stock - 2);
const receipt = await request(`/api/live-public/receipt/${placed.data.key}`);
assert.equal(receipt.data.total, quote.data.total);
assert.equal(receipt.data.items[0].quantity, 2);
console.log("PASS 견적, 동의, 접수증, 중복 방지와 1회 재고 차감");

const detailRequest = { body: { ocodekey: placed.data.key } };
const order = await request("/api/replica/orders/detail", { ...detailRequest, cookie: start.cookie });
assert.equal(order.status, 200, JSON.stringify(order.error));
for (const field of ["postal", "memo", "delivery_memo", "tran_name", "addr2"]) assert.equal(order.data.header[field], payload[field]);
const other = await request(entry, { method: "POST" });
assert.equal(other.status,200,JSON.stringify(other.error));
assert.notEqual(other.next, start.next);
assert.equal((await request("/api/replica/orders/detail", { ...detailRequest, cookie: other.cookie })).status, 404);
console.log("PASS OrderFlow 관리 API 데이터 일치 및 매장 간 격리");

const seller = (path,body,method) => request("/api/replica"+path,{cookie:start.cookie,body,method});
async function cancel(key) {
  const response = await seller("/orders/status",{orders:[{ocodekey:key}],status:"40"},"PUT");
  assert.equal(response.status,200,JSON.stringify(response.error));
}
await cancel(placed.data.key);
await cancel(placed.data.key);
assert.equal((await request(formPath)).data.items[1].stock,product.stock);
assert.equal((await request("/api/live-public/receipt/"+placed.data.key)).data.status,"40");
const {mobile}=payload;
const credit=await seller("/customers/ledger",{mobile,kind:"prepay",delta:50000,operation:crypto.randomUUID()});
assert.equal(credit.status,200,JSON.stringify(credit.error));
const link=await seller("/customers/access-link",{mobile,uocode:catalog.id});
assert.equal(new URL(link.data.url).pathname,start.next);
const auth=await request("/api/live-public/customer/"+link.data.token,{body:{last4:mobile.slice(-4)}});
assert.equal(auth.status,200);
const prepaid={...payload,pay_gbn:"prepay",idempotencyKey:crypto.randomUUID(),cash_receipt:"N",cash_receipt_no:""};
const pay=await request(formPath,{cookie:auth.cookie,body:prepaid});
assert.equal(pay.status,200,JSON.stringify(pay.error));
const balance=async()=> (await seller("/customers/prepayment/balance?mobile="+mobile)).data.balance;
assert.equal(await balance(),19000);
await cancel(pay.data.key);
assert.equal(await balance(),50000);
console.log("PASS 취소 재시도, 고객 인증, 선결제 잔액 차감과 복원");
const race=await Promise.all(Array.from({length:2},()=>request(formPath,{body:{...payload,idempotencyKey:crypto.randomUUID()}})));
assert.deepEqual(race.map(result=>result.status).sort(),[200,409]);
assert.equal((await request(formPath)).data.items[1].stock,1);
await cancel(race.find(result=>result.status===200).data.key);
assert.equal((await request(formPath)).data.items[1].stock,3);
console.log("PASS 동시 주문 초과판매 방지");
const gift = {...payload,ispresent:"Y",present_receiver:"가상 수령인",present_mobile:"01000001111",idempotencyKey:crypto.randomUUID()};
const giftOrder=await request(formPath,{body:gift});
assert.equal(giftOrder.status,200);
const key=giftOrder.data.key;
const giftDetail=await seller("/orders/detail",{ocodekey:key});
assert.equal(giftDetail.data.header.present_receiver,gift.present_receiver);
assert.equal(giftDetail.data.header.present_mobile,gift.present_mobile);
const payment=await seller("/orders/payment",{orders:[{ocodekey:key}],ispaid:"Y"},"PUT");
assert.equal(payment.status,200);
assert.equal((await request("/api/live-public/receipt/"+key)).data.ispaid,"Y");
await cancel(key);
console.log("PASS 선물 수령인 및 관리자 입금 확인 → 고객 접수증 반영");

const settingsPath="/urlorders/setting/"+catalog.id;
async function changeProduct(cost, stock, active="Y") {
  const {data}=await seller(settingsPath);
  const updated=await seller(settingsPath,{
    ...data.setting,use_gbn:active,
    items:data.items.map(item=>item.seqno===product.id?{...item,cost,stock}:item),
  });
  assert.equal(updated.status,200,JSON.stringify(updated.error));
}
for (const [index, cost] of [15600,15800,15500].entries()) {
  await changeProduct(cost,0);
  const sold=(await request(formPath)).data.items[1];
  assert.equal(sold.stock,0);
  assert.equal(sold.price,cost);
  const current={...payload,idempotencyKey:crypto.randomUUID(),max_total:cost*2};
  assert.equal((await request(formPath,{body:current})).status,409);
  await changeProduct(cost,3);
  const online=(await request(formPath)).data.items[1];
  assert.equal(online.stock,3);
  assert.equal(online.price,cost);
  const ordered=await request(formPath,{body:current});
  assert.equal(ordered.status,200,JSON.stringify(ordered.error));
  const reference=ordered.data.key;
  const saved=await seller("/orders/detail",{ocodekey:reference});
  assert.equal(saved.data.header.tamt,cost*2);
  assert.equal(saved.data.items[0].qty,2);
  for(const status of ["10","22","24"]) {
    const update=await seller("/orders/status",{orders:[{ocodekey:reference}],status},"PUT");
    assert.equal(update.status,200);
    assert.equal((await request("/api/live-public/receipt/"+reference)).data.status,status);
  }
  await cancel(reference);
  assert.equal((await request(formPath)).data.items[1].stock,3);
  console.log("PASS 양방향 반복",index+1,"가격·품절·재입고·구매·관리자 상태 3단계·취소·재고 복원");
}
await changeProduct(product.price,3,"N");
assert.equal((await request(formPath)).status,404);
assert.equal((await request(formPath,{body:{...payload,idempotencyKey:crypto.randomUUID()}})).status,404);
await changeProduct(product.price,3);
assert.equal((await request(formPath)).status,200);
console.log("PASS 관리자 마감 및 동일 링크 재개");
