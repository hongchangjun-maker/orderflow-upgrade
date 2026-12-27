import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { DatabaseSync } from "node:sqlite";
import test from "node:test";
import ts from "typescript";

// Use the live query, projection and JSON implementation with a SQLite D1
// adapter. The only stub is the independent available-product picker.
const file = name => new URL("../app/modules/live/" + name + ".ts", import.meta.url);
const source = name => readFile(file(name), "utf8");
const compile = input => {
  const { outputText } = ts.transpileModule(input, {
    compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.ESNext },
  });
  return "data:text/javascript;base64," + Buffer.from(outputText).toString("base64");
};
const domain = file("domain").href;
const store = compile((await source("store")).replaceAll('"./domain"', JSON.stringify(domain)));
const reader = compile((await source("order-reader"))
  .replaceAll('"./domain"', JSON.stringify(domain))
  .replaceAll('"./pricing"', JSON.stringify(file("pricing").href))
  .replaceAll('"./store"', JSON.stringify(store))
  .replaceAll('"./forms"', JSON.stringify("data:text/javascript,export const formDetail=async()=>({items:[{seqno:1}]})")));
const exporter = compile((await source("order-export")).replaceAll('"./order-reader"', JSON.stringify(reader)));
const router = await source("router");
const serialise = compile('import { OrderExport } from ' + JSON.stringify(exporter) + ';\n' +
  router.slice(router.indexOf("function* exportBody"), router.indexOf("export function failure")));
const { orderRows, orderDetail } = await import(reader);
const { exportOrders } = await import(exporter);
const { success } = await import(serialise);

function fixture(t) {
  const sqlite = new DatabaseSync(":memory:");
  t.after(() => sqlite.close());
  sqlite.exec(`
    CREATE TABLE of_customers(id INTEGER PRIMARY KEY, name TEXT, mobile TEXT);
    INSERT INTO of_customers VALUES(1,'고객','01000000000');
    CREATE TABLE of_orders(
      id INTEGER PRIMARY KEY, shop TEXT DEFAULT 'a', key TEXT, amount INTEGER DEFAULT 1000,
      fee INTEGER DEFAULT 0, data TEXT DEFAULT '{}', customer_id INTEGER DEFAULT 1,
      status TEXT DEFAULT '00', ispaid TEXT DEFAULT 'N', form_id INTEGER DEFAULT 7,
      revision INTEGER DEFAULT 1, order_date TEXT DEFAULT '20261201', merged_into INTEGER);
    CREATE INDEX order_children ON of_orders(shop,merged_into,id);
    CREATE TABLE of_order_items(
      id INTEGER PRIMARY KEY, order_id INTEGER, item_id INTEGER,
      name TEXT, unit TEXT, quantity INTEGER, price INTEGER, UNIQUE(order_id,item_id));
  `);
  let largestPage = 0;
  const c = { shop: "a", db: { prepare(sql) {
    const stmt = sqlite.prepare(sql);
    return { bind(...params) {
      return {
        first: () => stmt.get(...params),
        all() {
          const results = stmt.all(...params);
          largestPage = Math.max(largestPage, results.length);
          return { results };
        },
      };
    } };
  } } };
  return { sqlite, c, pageSize: () => largestPage };
}

test("order list, single detail, merge, pricing, isolation and streamed Excel contract", async t => {
  const { sqlite, c } = fixture(t);
  sqlite.exec(`
    INSERT INTO of_orders(id, key, amount, fee, merged_into, data) VALUES
      (1,'parent',3000,2000,NULL,'{"point_used":300,"adjustment":100,"cust_name":"첫 구매"}'),
      (2,'child',2000,0,1,'{"point_used":100,"saved_point":20}'),
      (3,'standalone',4000,0,NULL,'{}');
    INSERT INTO of_orders(id, key, shop) VALUES(4,'private','b');
    INSERT INTO of_order_items VALUES
      (1,1,101,'사과','봉',3,1000),
      (2,2,101,'사과','봉',2,1000),
      (3,3,101,'사과','봉',1,2000),
      (4,3,103,'배','개',2,1000),
      (5,4,109,'기타','개',1,1000);
  `);
  const list = await orderRows(c);
  assert.deepEqual(list.map(x => x.ocodekey), ["standalone", "parent"]);
  assert.deepEqual((await orderRows(c, { search: "첫 구매", status: "00", ispaid: "N" })).map(x => x.orderno), [1]);
  const parent = list[1];
  assert.deepEqual(parent.memberKeys, ["parent", "child"]);
  assert.deepEqual([parent.tamt, parent.damt, parent.point_used, parent.saved_point], [6700, 300, 400, 20]);
  assert.equal(parent.contents, "사과 3봉\n사과 2봉");
  const detail = await orderDetail(c, "parent");
  assert.deepEqual(detail.header, parent);
  assert.deepEqual(detail.items.map(i => [i.seqno, i.qty, i.amt]), [[1, 3, 3000], [2, 2, 2000]]);
  assert.equal(detail.availableItems[0].seqno, 1);
  await assert.rejects(orderDetail(c, "private"), { status: 404 });
  await assert.rejects(orderDetail(c, "child"), { status: 409 });
  const report = await exportOrders(c, {});
  const reply = success(report);
  assert.equal(reply.headers.get("Cache-Control"), "no-store");
  const body = await reply.json();
  assert.deepEqual(body, JSON.parse(JSON.stringify({ success: true, data: report })));
  const data = body.data;
  assert.deepEqual(data.items, data.itemDetail);
  assert.deepEqual(data.items.map(i => i.ocodekey), ["parent", "parent", "standalone", "standalone"]);
  assert.deepEqual(data.itemSummary.map(i => i.tqty), [5, 1, 2]);
  assert.equal(data.pivotMeta.inames_title, "사과\u0017사과\u0017배");
  assert.deepEqual(data.pivotData.map(row => [row.a1,row.a2,row.a3]), [[0,1,2],[5,0,0]]);
  assert.deepEqual((await success(await exportOrders(c, {status:"40"})).json()).data.orders, []);
  assert.deepEqual(await success({ amount: 123 }).json(), { success: true, data: { amount: 123 } });
});

test("1,000 orders with 150 items each use bounded query pages and stream both line arrays", async t => {
  const { sqlite, c, pageSize } = fixture(t);
  sqlite.exec(`
    WITH RECURSIVE customers(n) AS (VALUES(1) UNION ALL SELECT n+1 FROM customers WHERE n<1000)
      INSERT INTO of_orders(id,key,amount) SELECT n,printf('%032d',n),150000 FROM customers;
    WITH RECURSIVE products(n) AS (VALUES(1) UNION ALL SELECT n+1 FROM products WHERE n<150)
      INSERT INTO of_order_items(order_id,item_id,name,unit,quantity,price)
      SELECT o.id,n,'오늘의 신선청과 '||n,'박스',1,1000 FROM of_orders o CROSS JOIN products;
  `);
  const list = await orderRows(c);
  assert.equal(list.length, 1000);
  assert.equal(list[0].orderno, 1000);
  assert.equal(list.at(-1).orderno, 1);
  assert.ok(list.every(x => x.tqty === 150));
  const report = await exportOrders(c, {});
  assert.equal(report.itemSummary.length, 150);
  assert.ok(report.itemSummary.every(product => product.tqty === 1000));
  assert.equal(report.orders.length, 1000);
  assert.equal(report.orders[0].contents, list[0].contents);
  assert.ok(pageSize() <= 128);
  let bytes = 0, rows = 0, biggest = 0;
  const decoder = new TextDecoder();
  for await (const chunk of success(report).body) {
    bytes += chunk.byteLength;
    biggest = Math.max(biggest, chunk.byteLength);
    rows += decoder.decode(chunk).split('"qty":1,').length - 1;
  }
  assert.equal(rows, 300000);
  assert.ok(biggest <= 65536);
  t.diagnostic(`Transferred ${bytes} bytes over bounded chunks (largest ${biggest} bytes)`);
});
