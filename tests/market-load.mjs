// Node 24+. Synthetic in-memory rehearsal, never a live endpoint benchmark.
// Each burst puts the whole queue under contention before starting fulfillment.
import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { registerHooks, stripTypeScriptTypes } from "node:module";
import { DatabaseSync } from "node:sqlite";
import { performance } from "node:perf_hooks";
// Initialize the CommonJS parser graph before enabling the .ts source hooks.
import "sanitize-html";

const app = new URL("../app/", import.meta.url).href;
const hooks = registerHooks({
  resolve(name, context, next) {
    if (name === "cloudflare:workers") {
      return { url: "data:text/javascript,export const env=Object.freeze({})", shortCircuit: true };
    }
    if (context.parentURL?.startsWith(app) && name.startsWith(".") && !name.endsWith(".ts")) {
      return next(name + ".ts", context);
    }
    return next(name, context);
  },
  load(url, context, next) {
    if (url.startsWith(app) && url.endsWith(".ts")) {
      const source = stripTypeScriptTypes(readFileSync(new URL(url), "utf8"), {mode:"transform"});
      return { format:"module", source, shortCircuit:true };
    }
    return next(url, context);
  },
});
const { saveForm, formDetail } = await import("../app/modules/live/forms.ts");
const {admissionForm}=await import("../app/modules/live/admission.ts");
const { quoteOrder,quoteSnapshot,quoteFromSnapshot } = await import("../app/modules/live/order-quote.ts");
const { ordersApi } = await import("../app/modules/live/orders.ts");
const { enqueue, drain, lookup, publicTicket, resumeIntakes } = await import("../app/modules/live/order-intake.ts");
hooks.deregister();

const folder = new URL("../drizzle/", import.meta.url);
const migrations = readdirSync(folder).filter(name => /^00(?:0[6-9]|1[0-4])_.*\.sql$/u.test(name)).sort();
assert.equal(migrations.length, 9);
const schema = migrations.map(name => readFileSync(new URL(name, folder), "utf8")).join("\n");

// Execute real SQL including CHECKs, stock triggers, revisions, and atomic D1
// batches. This adapter cannot model network time, D1 quotas or Worker CPU.
function database() {
  const db = new DatabaseSync(":memory:");
  db.exec("PRAGMA foreign_keys=ON;");
  db.exec(schema);
  db.exec("INSERT INTO of_shops(id,owner,name,created_at) VALUES('test','local','시뮬레이션',datetime('now'));");
  const cache = new Map();
  function prepare(sql) {
    if (!cache.has(sql)) cache.set(sql, db.prepare(sql));
    const stmt = cache.get(sql);
    function bind(...params) {
      assert.ok(params.length <= 100, "D1 binding count exceeded");
      const all = () => {
        const results = stmt.all(...params);
        return { success:true, results, meta:{ changes:0 } };
      };
      const run = () => {
        if (/^\s*(SELECT|WITH)\b|\bRETURNING\b/iu.test(sql)) return all();
        const meta = stmt.run(...params);
        return { success:true, results:[], meta:{ changes:meta.changes, last_row_id:meta.lastInsertRowid } };
      };
      return {
        bind, all, run,
        first(column) {
          const row = stmt.get(...params);
          return (column ? row?.[column] : row) ?? null;
        },
      };
    }
    return bind();
  }
  function batch(statements) {
    db.exec("BEGIN");
    try {
      const out = statements.map(s => s.run());
      db.exec("COMMIT");
      return out;
    } catch (error) {
      db.exec("ROLLBACK");
      throw error;
    }
  }
  const owner = { db:{ prepare, batch }, shop:"test", actor:"owner", role:"OWNER",
    permissions:{testMode:true}, origin:"http://localhost" };
  return { db, owner, buyer:{...owner,actor:"customer",role:"CUSTOMER"} };
}

const products = 150;
const firstProductStock = 50;
// Distinct combinations for 1,000 buyers exercise the unshared cart path.
const quantity = (round, participant, item) => round===12 ?
  1+((participant >> (item%10))&1) : round % 3 === 0 ?
  1 + (participant + item) % 3 : 1;

async function burst(count, round, policy = "") {
  const { db, owner, buyer } = database();
  try {
    const started = performance.now();
    const expected = new Map();
    const submitted = [];
    const inventory = Array.from({length:products}, (_, index) => ({
      iname:"모의 청과 " + (index + 1), unit:"봉", cost:1000 + index * 10 + round,
      stock:policy && index === 0 ? firstProductStock : count * 3,
      use_yn:"Y", disp_gbn:"Y",
    }));
    const form = await saveForm(owner, {
      title:"청과물 부하 시뮬레이션", use_gbn:"Y", items:inventory, pay_tran:"Y",
      delivery_deliver:"Y", delivery_pickup:"N", shipping_fee:0,
    });
    const id = form.uocode;
    const token=(await formDetail(buyer,id)).setting.token;
    assert.equal(form.items.length, products);
    const stock = form.items.map(i => Number(i.stock));
    const initial = [...stock];
    let lines = 0, amount = 0, position = 0, pendingCopies = 0;
    for (let n = 0; n < count; n++) {
      const participant = round % 2 ? n : count - n - 1;
      const items = form.items.map((item, j) => ({
        seqno:item.seqno, qty:policy ? 1 : quantity(round, participant, j),
      }));
      const total = items.reduce((s,i,j) => s + i.qty * inventory[j].cost, 0);
      const input = {
        idempotencyKey:crypto.randomUUID(), cust_name:"가상 구매 " + participant,
        mobile:"010" + String(participant).padStart(8,"0"), addr:"테스트 전용 가상주소",
        delivery_gbn:"direct", pay_gbn:"transfer", consent:true, max_total:total,
        items:participant % 2 ? items.toReversed() : items,
        ...(policy ? { stock_policy:policy } : {}),
      };
      if(n===0){
        const snapshot=await quoteSnapshot(buyer.db,token,input);
        assert.deepEqual(await quoteFromSnapshot(buyer,snapshot,input),await quoteOrder(buyer,id,input));
      }
      const accepted = await enqueue(buyer, id, input);
      assert.ok(accepted.pending);
      assert.equal(accepted.position,n+1);
      if(n%50===0)assert.deepEqual((await publicTicket(buyer.db,token,input.idempotencyKey)).state,await lookup(buyer,id,input.idempotencyKey));
      assert.ok(Number(accepted.ticket) > position);
      position = Number(accepted.ticket);
      submitted.push(input);
      if (n % 50 === 0) {
        const replay = await enqueue(buyer, id, input);
        assert.equal(replay.ticket, accepted.ticket);
        ++pendingCopies;
      }
      const soldOut = Boolean(policy && n >= firstProductStock);
      if (soldOut && policy === "strict") continue;
      const charged = total - (soldOut ? inventory[0].cost : 0);
      const lineCount = products - Number(soldOut);
      for (let j = Number(soldOut); j < products; j++) stock[j] -= items[j].qty;
      lines += lineCount;
      amount += charged;
      expected.set(input.idempotencyKey, { charged, lineCount });
    }
    const queued = performance.now();
    const scalar = sql => db.prepare(sql).get().n;
    assert.equal(scalar("SELECT count(*) n FROM of_intake"), count);
    const last = submitted.at(-1);
    assert.equal((await lookup(buyer, id, last.idempotencyKey)).position, count);
    await assert.rejects(enqueue(buyer, id, {...last, cust_name:"다른 이름"}), {status:409});
    const unfinished = db.prepare("SELECT count(*) n FROM of_intake WHERE status=0");
    let remaining = count;
    while (remaining > 0) {
      if (remaining === count) {
        // Simulate a concurrent scheduler waking up while the first consumer
        // owns the head. It must not skip ahead or commit the block twice.
        const claims = await Promise.all([drain(buyer, id), drain(buyer, id)]);
        assert.equal(claims.filter(processed => processed > 0).length, 1);
      } else if(round===10 || count===53) {
        await resumeIntakes(buyer.db);
      } else {
        await drain(buyer, id);
      }
      const left = unfinished.get().n;
      assert.ok(left < remaining, "queue did not advance at " + left);
      remaining = left;
    }
    const completed = performance.now();
    const saved = db.prepare(`SELECT o.id,o.key,o.idempotency,o.amount,o.fee,
      count(*) lines,sum(i.quantity*i.price) total FROM of_orders o
      JOIN of_order_items i ON i.order_id=o.id GROUP BY o.id ORDER BY o.id`).all();
    assert.equal(saved.length, expected.size);
    assert.equal(scalar("SELECT count(*) n FROM of_intake WHERE status=200"), expected.size);
    assert.equal(scalar("SELECT count(*) n FROM of_intake WHERE status=409"), count - expected.size);
    assert.deepEqual(saved.map(r => r.idempotency), Array.from(expected.keys()));
    for (const row of saved) {
      const match = expected.get(row.idempotency);
      assert.equal(row.amount, match.charged);
      assert.equal(row.total, match.charged);
      assert.equal(row.lines, match.lineCount);
      assert.equal(row.fee, 0);
    }
    assert.equal(scalar("SELECT count(*) n FROM of_order_items"), lines);
    if(round===12){
      const lineItems=db.prepare("SELECT item_id,quantity FROM of_order_items WHERE order_id=? ORDER BY item_id");
      for(const [n,row] of saved.entries()){
        const expectedLines=submitted[n].items.map(i=>[i.seqno,i.qty]).sort((a,b)=>a[0]-b[0]);
        assert.deepEqual(lineItems.all(row.id).map(i=>[i.item_id,i.quantity]),expectedLines);
      }
    }
    assert.equal(scalar("SELECT sum(amount) n FROM of_orders"), amount);
    assert.equal(scalar("SELECT count(*) n FROM of_waitlist"), policy === "wait" ? count-firstProductStock : 0);
    assert.equal(scalar("SELECT count(*) n FROM of_intake WHERE payload IS NOT NULL"), 0);
    const currentStock = async () => (await formDetail(buyer, id)).items.map(i => i.stock);
    assert.deepEqual(await currentStock(), stock);
    assert.ok(stock.every(value => value >= 0));
    const replay = await enqueue(buyer, id, submitted[0]);
    assert.equal(replay.key, saved[0].key);
    assert.equal(scalar("SELECT count(*) n FROM of_orders"), saved.length);
    const key = saved[0].key;
    assert.equal((await lookup(buyer, id, submitted[0].idempotencyKey)).key, key);
    const orders = [{ocodekey:key}];
    const detail = () => ordersApi(owner, "/orders/detail", "POST", {ocodekey:key});
    assert.equal((await detail()).header.tamt, saved[0].amount);
    assert.equal((await detail()).items.length, products);
    await ordersApi(owner, "/orders/payment", "PUT", {orders,ispaid:"Y"});
    assert.equal((await detail()).header.ispaid, "Y");
    for (const status of ["10","22","24","40"]) {
      await ordersApi(owner, "/orders/status", "PUT", {orders,status});
      assert.equal((await detail()).header.status, status);
    }
    const restored = await currentStock();
    for (const item of submitted[0].items) {
      const j = form.items.findIndex(i => i.seqno === item.seqno);
      assert.equal(restored[j], stock[j] + item.qty);
      assert.ok(restored[j] <= initial[j]);
    }
    assert.equal(scalar("SELECT count(*) n FROM of_guards"), 0);
    console.log(JSON.stringify({
      round, count, policy:policy || "full", orders:saved.length, lines, amount,
      pendingCopies, queueMs:Math.round(queued-started), drainMs:Math.round(completed-queued),
      fifo:true, stock:true, admin:true, replay:true,
    }));
  } finally {
    db.close();
  }
}

async function simultaneousEdit() {
  const {db,buyer,owner}=database();
  try {
    const form=await saveForm(owner,{title:"동시 변경",use_gbn:"Y",items:[
      {iname:"우선 상품",cost:1000,stock:40},{iname:"추가 상품",cost:500,stock:40}
    ],pay_tran:"Y",delivery_deliver:"Y",shipping_fee:0});
    const id=form.uocode;
    const token=(await formDetail(buyer,id)).setting.token;
    const hint=await admissionForm(buyer.db,token);
    const gate={token,revision:hint.revision,fingerprint:"isolated-synthetic-buyer"};
    const order=(n)=>({cust_name:"검증",mobile:"0100000"+String(n).padStart(4,"0"),addr:"가상주소",
      consent:true,idempotencyKey:crypto.randomUUID(),items:[{seqno:form.items[0].seqno,qty:1}],max_total:1000});
    const admit=input=>enqueue(buyer,id,input,false,gate);
    const count=table=>db.prepare("SELECT count(*) n FROM "+table).get().n;
    db.prepare("UPDATE of_forms SET revision=revision+1,data=json_set(data,'$.paused',json('true')) WHERE id=?").run(id);
    await assert.rejects(admit(order(0)),{status:409});
    assert.equal(count("of_intake"),0);
    assert.equal(count("of_submissions"),0);
    db.prepare("UPDATE of_forms SET revision=revision+1,data=json_remove(data,'$.paused') WHERE id=?").run(id);
    const first=order(1);
    const ticket=await admit(first);
    assert.equal((await admit(first)).ticket,ticket.ticket);
    gate.revision=(await admissionForm(buyer.db,token)).revision;
    for(let n=2;n<=29;n++)await admit(order(n));
    assert.equal(count("of_submissions"),30);
    await assert.rejects(admit(order(30)),{status:429});
    assert.equal(count("of_intake"),29);
    // A seller changes the price after the lease and snapshot, before commit.
    const batch=buyer.db.batch;
    let conflict=false;
    buyer.db.batch=statements=>{
      if(!conflict&&statements.length>10){
        conflict=true;
        db.prepare("UPDATE of_items SET price=1100,revision=revision+1 WHERE id=?").run(form.items[0].seqno);
      }
      return batch(statements);
    };
    await drain(buyer,id);
    assert.ok(conflict);
    assert.equal(count("of_orders"),0);
    assert.equal(count("of_order_items"),0);
    assert.equal((await lookup(buyer,id,first.idempotencyKey)).code,"quote_changed");
    assert.equal((await formDetail(owner,id)).items[0].stock,40);
    assert.equal(count("of_guards"),0);
    console.log("PASS admission revision, pause, retry, 30/min gate, mid-commit repricing rollback");
  } finally { db.close(); }
}
console.log("Local SQLite only. Serialized queue admission before drain. No HTTP or remote D1 measurements.");
await simultaneousEdit();
if(process.argv.includes("--extended")){
  await burst(1000,12);
  for(const policy of ["strict","available","wait"])await burst(1000,13,policy);
} else if (process.argv.includes("--smoke")) {
  await burst(12, 3);
  await burst(53, 2, "wait");
} else {
  for (let i = 1; i <= 10; ++i) await burst(i % 2 ? 500 : 1000, i);
  for (const policy of ["strict","available","wait"]) await burst(500, 11, policy);
}
