import { sha256Hex } from "../../lib/security";
import { orderRows, orderDetail } from "./order-reader";
export { orderRows, orderDetail } from "./order-reader";
import {
  assertSameCustomer,
  cartOf,
  day,
  integer,
  LiveError,
  mobileOf,
  obj,
  required,
  rows,
  text,
  type Doc,
} from "./domain";
import { formDetail } from "./forms";
import { quoteOrder } from "./order-quote";
import { amountDue } from "./pricing";
import { exportOrders } from "./order-export";
import { quoteFee } from "./fee-service";
import { paymentOptions } from "./pricing";
import {catalogState} from './catalog-rules';
import {
  audit,
  first,
  now,
  parse,
  query,
  transaction,
  type LiveContext,
} from "./store";
export type TransferBatch = {
  statements:D1PreparedStatement[];
  buyers:Set<string>;
  products:Set<number>;
  carts:Map<string,string[]>;
};
export async function createLiveOrder(
  c: LiveContext,
  formId: number,
  input: Doc,
  intake?: {id:number;lease:number;received:number;batch?:TransferBatch;detail?:Awaited<ReturnType<typeof formDetail>>},
) {
  const detail = intake?.detail ?? await formDetail(c, formId);
  if (detail.setting.use_gbn!=='Y') throw new LiveError("마감된 주문서입니다.", 409);
  const setting = detail.setting;
  const time = now();
  if (setting.paused===true || catalogState(setting, new Date(intake?.received ?? Date.now())).status!=='LIVE')
    throw new LiveError("주문 접수 기간이 아닙니다.", 409);
  const mobile = mobileOf(input.mobile ?? input.phone);
  const name = required(input.cust_name ?? input.name, "고객명", 80);
  const cart = cartOf(input.items);
  const idempotency = required(input.idempotencyKey, "중복 방지 식별자", 120);
  const maxTotal = input.max_total === undefined ? undefined : integer(input.max_total, 0, Number.MAX_SAFE_INTEGER);
  const extra = {
    memo: text(input.memo, 1000),
    postal: text(input.postal, 16),
    tran_name: text(input.pay_gbn === "transfer" ? input.tran_name : "", 80),
  };
  const requestHash = await sha256Hex(
    JSON.stringify({
      formId,
      ...(input.stock_policy==='wait'||input.stock_policy==='available'?{stock_policy:input.stock_policy}:{}),
      mobile,
      name,
      cart: [...cart].sort((a, b) => a.id - b.id),
      addr: text(input.addr ?? input.address, 400),
      addr2: text(input.addr2 ?? input.addressDetail, 200),
      delivery_gbn: text(input.delivery_gbn ?? "direct"),
      delivery_memo: text(input.delivery_memo ?? input.note, 1000),
      pay_gbn: text(input.pay_gbn??'transfer'),point_used:Number(input.point_used??input.point??0),delivery_seqno:text(input.delivery_seqno),pickup_time:text(input.pickup_time),cash_receipt:text(input.cash_receipt),cash_receipt_no:text(input.cash_receipt_no),ispresent:text(input.ispresent),present_receiver:text(input.present_receiver),present_mobile:text(input.present_mobile),
      ...(extra.memo || extra.postal || extra.tran_name ? extra : {}),
      ...(maxTotal === undefined ? {} : { max_total: maxTotal }),
    }),
  );
  const existing = intake?.batch ? null : await first(
    c,
    "SELECT * FROM of_orders WHERE form_id=? AND idempotency=?",
    formId,
    idempotency,
  );
  if (existing) {
    if (existing.request_hash !== requestHash)
      throw new LiveError("같은 식별자로 다른 주문이 제출되었습니다.", 409);
    return { orderNo: existing.id, key: existing.key, replayed: true };
  }
  const block = intake?.batch ? null : await first(
    c,
    "SELECT id FROM of_records WHERE shop=? AND kind='customer-block' AND deleted=0 AND json_extract(data,'$.mobile')=?",
    c.shop,
    mobile,
  );
  if (block)
    throw new LiveError(
      "현재 주문을 접수할 수 없습니다. 매장에 문의해 주세요.",
      403,
    );
  const quote=await quoteOrder(c,formId,input,false,'',detail,intake?.batch?{}:undefined);
  const {items,amount,delivery}=quote;
  const {fee,point_used,point_earn_potential,saved_point,adjustment,total}=quote;
  if (maxTotal !== undefined && total > maxTotal)
    throw new LiveError("주문 금액이 변경됐습니다. 다시 확인해 주세요.", 409, "quote_changed");
  const key = crypto.randomUUID();
  const data = {
    cust_name: name,
    mobile,
    addr: text(input.addr ?? input.address, 400),
    addr2: text(input.addr2 ?? input.addressDetail, 200),
    delivery_gbn: delivery,
    pay_gbn: quote.pay,
    delivery_memo: text(input.delivery_memo ?? input.note, 1000),
    memo: extra.memo,
    ...(extra.postal ? { postal: extra.postal } : {}),
    ...(extra.tran_name ? { tran_name: extra.tran_name } : {}),
    point: point_used,point_used,point_earn_potential,saved_point,adjustment,
    pickup_time:text(input.pickup_time,80),
    iscashreceipt: 'N',
    cash_receipt_requested:input.cash_receipt==='Y',
    cash_receipt:text(input.cash_receipt_no,40),
    cash_receipt_no:text(input.cash_receipt_no,40),
    ispresent:input.ispresent==='Y'?'Y':'N',
    present_receiver:text(input.present_receiver,80),
    present_mobile:text(input.present_mobile,30),
  };
  if (delivery !== "pickup" && !data.addr)
    throw new LiveError("배송 주소를 입력해 주세요.", 422);
  const orderInfo = {...data, excluded:quote.excluded, waiting:input.stock_policy==='wait',ticket:intake?.id};
  const wait = quote.missing.length && input.stock_policy==='wait' ? [c.db.prepare(
    "INSERT INTO of_waitlist(shop,form_id,receipt,item_id,qty,title,name,mobile,created_at) SELECT ?,?,?,json_extract(value,'$.id'),json_extract(value,'$.qty'),json_extract(value,'$.name'),?,?,? FROM json_each(?)"
  ).bind(c.shop,formId,key,name,mobile,time,JSON.stringify(quote.missing))] : [];
  const done = intake ? [c.db.prepare("UPDATE of_intake SET payload=NULL,actor='',status=200,result=? WHERE id=? AND lease=? AND status=0").bind(JSON.stringify({key,waitOnly:quote.waitOnly}),intake.id,intake.lease)] : [];
  const leaseGuard = intake ? [{sql:"EXISTS(SELECT 1 FROM of_intake WHERE id=? AND status=0 AND lease=?)",values:[intake.id,intake.lease]}] : [];
  if (quote.waitOnly && intake?.batch) throw new LiveError('대기 단독 처리',409);
  if (quote.waitOnly) {
    if (!intake) throw new LiveError("주문서에서 대기를 신청해 주세요.",422);
    await transaction(c,[...wait,...done],[...leaseGuard,{sql:"EXISTS(SELECT 1 FROM of_forms WHERE shop=? AND id=? AND active=1 AND revision=?)",values:[c.shop,formId,setting.revision]}]);
    return {key,waitOnly:true,replayed:false};
  }
  const statements = [
    c.db
      .prepare(
        "INSERT INTO of_customers(shop,mobile,name,data,created_at) VALUES(?,?,?,?,?) ON CONFLICT(shop,mobile) DO UPDATE SET name=excluded.name,data=json_patch(of_customers.data,excluded.data)",
      )
      .bind(c.shop, mobile, name, JSON.stringify(data), time),
    c.db
      .prepare(
        "INSERT INTO of_orders(shop,form_id,customer_id,key,idempotency,request_hash,order_date,amount,fee,data,created_at,updated_at) VALUES(?,?,(SELECT id FROM of_customers WHERE shop=? AND mobile=?),?,?,?,?,?,?,?,?,?) RETURNING id",
      )
      .bind(
        c.shop,
        formId,
        c.shop,
        mobile,
        key,
        idempotency,
        requestHash,
        day(),
        amount,
        fee,
        JSON.stringify(orderInfo),
        time,
        time,
      ),
  ];
  for(const [kind,delta,operation] of [['point',-point_used,`point-order:${key}`],['prepay',quote.pay==='prepay'?-total:0,`prepay-order:${key}`]] as const){
    if(delta)statements.push(kind==='prepay'?c.db.prepare("INSERT INTO of_ledger(shop,mobile,kind,delta,memo,operation,actor,created_at) SELECT ?,?,'prepay',-(amount+fee-COALESCE(json_extract(data,'$.point_used'),0)+COALESCE(json_extract(data,'$.adjustment'),0)),?,?,?,? FROM of_orders WHERE key=? AND amount+fee-COALESCE(json_extract(data,'$.point_used'),0)+COALESCE(json_extract(data,'$.adjustment'),0)>0").bind(c.shop,mobile,'주문 결제',operation,c.actor,time,key):c.db.prepare('INSERT INTO of_ledger(shop,mobile,kind,delta,memo,operation,actor,created_at) VALUES(?,?,?,?,?,?,?,?)').bind(c.shop,mobile,kind,delta,'주문 결제',operation,c.actor,time));
  }
  if(quote.pay==='prepay')statements.push(c.db.prepare("UPDATE of_orders SET ispaid='Y' WHERE key=?").bind(key));
  // One statement for the cart, retaining each row's stock trigger. Avoid 20+
  // separate D1 result serializations for a normal produce order.
  if(!intake?.batch)statements.push(c.db.prepare("INSERT INTO of_order_items(order_id,item_id,name,unit,quantity,price) SELECT (SELECT id FROM of_orders WHERE key=?),json_extract(value,'$.id'),json_extract(value,'$.name'),json_extract(value,'$.unit'),json_extract(value,'$.qty'),json_extract(value,'$.price') FROM json_each(?)").bind(key,JSON.stringify(items)));
  // Never report a committed order as failed merely because a later audit write
  // was throttled. Order, inventory, ledgers and seller notification commit once.
  statements.push(c.db.prepare("INSERT INTO of_changes(shop,kind,entity,actor,created_at) VALUES(?,'order:new',?,?,?)").bind(c.shop,key,c.actor,time));
  statements.push(...wait,...done);
  if(intake?.batch){
    const group=intake.batch;
    group.buyers.add(mobile);
    for(const line of cart)group.products.add(line.id);
    const lines=JSON.stringify(items.map(i=>[i.id,i.name,i.unit,i.qty,i.price]));
    const keys=group.carts.get(lines)??[];
    keys.push(key);
    group.carts.set(lines,keys);
    group.statements.push(...statements);
    const selected=new Map(items.map(row=>[row.id,row.qty]));
    for(const item of detail.items) item.stock=Number(item.stock)-(selected.get(Number(item.seqno))??0);
    return {key,replayed:false};
  }
  let orderNo:unknown;
  try {
    const checks = [
      {
        sql: "EXISTS(SELECT 1 FROM of_forms WHERE id=? AND shop=? AND active=1 AND revision=?)",
        values: [formId, c.shop, setting.revision],
      },
      {
        sql: "NOT EXISTS(SELECT 1 FROM json_each(?) x LEFT JOIN of_items i ON i.id=json_extract(x.value,'$.id') WHERE i.id IS NULL OR i.active<>1 OR i.price<>json_extract(x.value,'$.price') OR i.form_id<>? OR i.shop<>?)",
        values: [JSON.stringify(items), formId, c.shop],
      },
      ...leaseGuard,
    ];
    const result=await transaction(c,statements,checks);
    orderNo=obj(result[3+leaseGuard.length].results[0]).id;
  } catch (error) {
    const duplicate = await first(
      c,
      "SELECT * FROM of_orders WHERE form_id=? AND idempotency=?",
      formId,
      idempotency,
    );
    if (duplicate && duplicate.request_hash === requestHash)
      return { orderNo: duplicate.id, key: duplicate.key, replayed: true };
    if (String(error).includes("stock"))
      throw new LiveError(
        "다른 고객의 주문으로 재고가 변경됐습니다. 수량을 확인해 주세요.",
        409,
        "insufficient_stock",
      );
    throw error;
  }
  return { orderNo, key, replayed: false };
}
export async function ordersApi(
  c: LiveContext,
  path: string,
  method: string,
  data: Doc,
) {
  if (path === "/orders/list") {
    const orders = await orderRows(c, data);
    return {
      orders,
      summary: {
        tstatus: orders.length,
        ...Object.fromEntries(
          ["00", "10", "22", "24", "30", "40"].map((s) => [
            `tstatus${s}`,
            orders.filter((o) => o.status === s).length,
          ]),
        ),
      },
    };
  }
  if (path === "/orders/detail") return orderDetail(c, data.ocodekey);
  if (path === "/orders/status" || path === "/orders/payment") {
    const selected = rows(data.orders);
    if (!selected.length || selected.length > 1000)
      throw new LiveError("1~1,000건을 선택해 주세요.", 422);
    const status = path.endsWith("status") ? text(data.status) : null;
    if (status && !["00", "10", "22", "24", "30", "40"].includes(status))
      throw new LiveError("유효하지 않은 상태입니다.", 422);
    const keys=Array.from(new Set(selected.map(o=>text(o.ocodekey))));
    const packedKeys=JSON.stringify(keys);
    const filter="SELECT id FROM of_orders WHERE shop=? AND key IN (SELECT value FROM json_each(?))";
    const count=await first(c,"SELECT count(*) n FROM ("+filter+")",c.shop,packedKeys);
    if(Number(count?.n)!==keys.length)throw new LiveError("다른 상점의 주문은 변경할 수 없습니다.",404);
    const paid = data.ispaid ?? data.finbank ?? data.paied ?? "Y";
    const result=await c.db.prepare("WITH chosen AS ("+filter+") UPDATE of_orders SET "+(status?"status":"ispaid")+"=?,revision=revision+1,updated_at=? WHERE shop=? AND (id IN (SELECT id FROM chosen) OR merged_into IN (SELECT id FROM chosen))")
      .bind(c.shop,packedKeys,status??(paid==="N"?"N":"Y"),now(),c.shop).run();
    const updated=Number(result.meta.changes);
    await audit(c, "orders:update", updated);
    return {
      updated,
      failed: 0,
      results: selected.map((o) => ({
        orderno: o.orderno,
        error_no: 0,
        error_msg: "",
      })),
    };
  }
  if (path === "/orders/save") {
    const header = obj(data.header ?? data);
    const old = await first(
      c,
      "SELECT * FROM of_orders WHERE shop=? AND key=?",
      c.shop,
      text(header.ocodekey),
    );
    if (!old) throw new LiveError("주문을 찾을 수 없습니다.", 404);
    if (old.status === "40")
      throw new LiveError("취소된 주문은 변경할 수 없습니다.", 409);
    if (
      header.revision != null &&
      Number(header.revision) !== Number(old.revision)
    )
      throw new LiveError("다른 사용자가 주문을 변경했습니다.", 409);
    const next = { ...parse(old.data) };
    for (const field of [
      "delivery_gbn",
      "delivery_part_gbn",
      "packing",
      "delivery",
      "postal",
      "addr",
      "addr2",
      "door_pw",
      "pickup_time",
      "pay_gbn",
      "tranname",
      "cash_receipt",
      "memo",
      "delivery_memo",
    ])
      if (header[field] !== undefined) next[field] = text(header[field], 1000);
    const status = text(header.status ?? old.status);
    const children=await query(c,"SELECT fee,amount,data FROM of_orders WHERE shop=? AND merged_into=?",c.shop,old.id);
    const used=Number(next.point_used??0);
    const billUsed=used+children.reduce((n,o)=>n+Number(parse(o.data).point_used??0),0);
    const oldDiscount=billUsed-Number(next.adjustment??0)-children.reduce((n,o)=>n+Number(parse(o.data).adjustment??0),0);
    const billAmount=Number(old.amount)+children.reduce((n,o)=>n+Number(o.amount),0);
    const discount=header.damt==null?oldDiscount:integer(header.damt,billUsed,billAmount);
    if(children.length&&discount!==oldDiscount)throw new LiveError('병합 주문의 할인은 개별 변경할 수 없습니다.',409);
    if(old.ispaid==='Y'&&discount!==oldDiscount)throw new LiveError('결제된 주문의 할인은 변경할 수 없습니다.',409);
    if(discount!==oldDiscount){
      next.adjustment=used-discount;
      const settings=(await formDetail(c,Number(old.form_id))).setting;
      next.point_earn_potential=settings.use_customer_save_point==='Y'?Math.floor(Math.max(0,Number(old.amount)-discount)*Number(settings.customer_point_rate??0)/100):0;
    }
    if(header.cash_receipt!==undefined){next.cash_receipt_no=text(header.cash_receipt,40);next.cash_receipt_requested=!!next.cash_receipt_no;}
    const billFee=Number(old.fee)+children.reduce((n,o)=>n+Number(o.fee),0);
    const fee = integer(header.delivery_amt ?? billFee);
    if (
      children.length &&
      fee !== Number(old.fee) + children.reduce((n, o) => n + Number(o.fee), 0)
    )
      throw new LiveError("병합 주문의 배송비는 변경할 수 없습니다.", 409);
    if (old.ispaid === "Y" && fee !== billFee)
      throw new LiveError("결제된 주문의 금액은 변경할 수 없습니다.", 409);
    if (!["00", "10", "22", "24", "30", "40"].includes(status))
      throw new LiveError("주문 상태를 확인해 주세요.", 422);
    const r = await c.db
      .prepare(
        "UPDATE of_orders SET data=?,status=?,fee=?,revision=revision+1,updated_at=? WHERE shop=? AND key=? AND revision=?",
      )
      .bind(
        JSON.stringify(next),
        status,
        children.length ? old.fee : fee,
        now(),
        c.shop,
        old.key,
        old.revision,
      )
      .run();
    if (!r.meta.changes) throw new LiveError("동시 수정 충돌입니다.", 409);
    await audit(c, "order:edit", old.key);
    return orderDetail(c, old.key);
  }
  if (path === "/orders/save-items") {
    const old = await first(
      c,
      "SELECT * FROM of_orders WHERE shop=? AND key=?",
      c.shop,
      text(data.ocodekey),
    );
    const merged =
      old &&
      (await first(c, "SELECT id FROM of_orders WHERE merged_into=?", old.id));
    if (
      !old ||
      ["30", "40"].includes(String(old.status)) ||
      old.ispaid === "Y" ||
      old.merged_into ||
      merged
    )
      throw new LiveError("변경할 수 없는 주문입니다.", 409);
    if(Number(parse(old.data).point_used)>0)throw new LiveError("포인트 사용 주문은 취소 후 다시 주문해 주세요.",409);
    const detail = await formDetail(c, Number(old.form_id));
    const cart = cartOf(
      rows(data.items).map((line) => {
        const matches = detail.items.filter(
          (i) => i.iname === line.iname && i.unit === line.unit,
        );
        if (line.seqno || line.itemId) return line;
        if (matches.length !== 1)
          throw new LiveError(
            "동일한 품목명이 중복되어 있습니다. 품목 식별자를 확인해 주세요.",
            422,
          );
        return { ...line, seqno: matches[0].seqno };
      }),
    );
    const selected = cart.map((i) => {
      const item = detail.items.find((r) => Number(r.seqno) === i.id);
      if (!item) throw new LiveError("품목을 확인해 주세요.", 422);
      return { ...i, item };
    });
    const amount = selected.reduce(
      (n, i) => n + Number(i.item.cost) * i.qty,
      0,
    );
    const oldData=parse(old.data);
    const revised=await quoteOrder(c,Number(old.form_id),{...oldData,items:cart.map(i=>({seqno:i.id,qty:i.qty}))},true,String(old.key));
    if(revised.amount!==amount)throw new LiveError("상품 금액이 변경됐습니다. 다시 확인해 주세요.",409,"revision_conflict");
    const statements = [
      c.db.prepare("DELETE FROM of_order_items WHERE order_id=?").bind(old.id),
    ];
    for (const i of selected)
      statements.push(
        c.db
          .prepare(
            "INSERT INTO of_order_items(order_id,item_id,name,unit,quantity,price) VALUES(?,?,?,?,?,?)",
          )
          .bind(old.id, i.id, i.item.iname, i.item.unit, i.qty, i.item.cost),
      );
    statements.push(
      c.db
        .prepare(
          "UPDATE of_orders SET amount=?,fee=?,data=?,revision=revision+1,updated_at=? WHERE id=? AND shop=?",
        )
        .bind(amount,revised.fee,JSON.stringify({...oldData,point_earn_potential:revised.point_earn_potential}), now(), old.id, c.shop),
    );
    await transaction(c, statements, [
      {
        sql: "EXISTS(SELECT 1 FROM of_orders WHERE id=? AND shop=? AND revision=? AND status NOT IN ('30','40') AND merged_into IS NULL)",
        values: [old.id, c.shop, data.revision ?? old.revision],
      },
      {sql:"NOT EXISTS(SELECT 1 FROM json_each(?) x LEFT JOIN of_items i ON i.id=json_extract(x.value,'$.id') WHERE i.id IS NULL OR i.active<>1 OR i.price<>json_extract(x.value,'$.price') OR i.form_id<>? OR i.shop<>?)",values:[JSON.stringify(selected.map(i=>({id:i.id,price:i.item.cost}))),old.form_id,c.shop]},
    ]);
    await audit(c, "order:items", old.key);
    return {
      order_amt: amount,
      delivery_amt: revised.fee,
      revision:(await first(c,'SELECT revision FROM of_orders WHERE id=? AND shop=?',old.id,c.shop))?.revision,
      contents: selected.map((i) => `${i.item.iname} ${i.qty}`).join("\n"),
    };
  }
  if (path === "/orders/merge-list") {
    const all = await orderRows(c, {
      ...data,
      frDate: data.order_date,
      toDate: data.order_date,
    });
    return {
      orders: all.filter(
        (o) =>
          all.filter((r) => r.mobile === o.mobile).length > 1 &&
          o.status !== "40",
      ),
    };
  }
  if (path === "/orders/merge") {
    const keys = [
      ...new Set(text(data.ocodekey_arr, 10000).split(",").filter(Boolean)),
    ];
    if (keys.length < 2 || keys.length > 100)
      throw new LiveError("2~100건을 선택해 주세요.", 422);
    const orders: Doc[] = [];
    for (const key of keys) {
      const o = await first(
        c,
        "SELECT * FROM of_orders WHERE shop=? AND key=?",
        c.shop,
        key,
      );
      if (!o) throw new LiveError("주문을 찾을 수 없습니다.", 404);
      orders.push({ ...o, data: parse(o.data) });
    }
    const parent = orders[0];
    if (
      !parent.merged_into &&
      orders.slice(1).every((o) => o.merged_into === parent.id)
    )
      return { error_no: 0, ocodekey: parent.key, replayed: true };
    assertSameCustomer(orders);
    if (orders.some((o) => o.order_date!==parent.order_date))
      throw new LiveError("같은 주문일의 주문만 병합할 수 있습니다.",409);
    if (orders.some((o) => Number(obj(o.data).point_used)>0))
      throw new LiveError("포인트를 사용한 주문은 개별 처리해 주세요.",409);
    if (orders.some((o) => o.status === "30" || o.ispaid === "Y"))
      throw new LiveError("미결제·미완료 주문만 병합할 수 있습니다.", 409);
    const children = await first(
      c,
      "SELECT COUNT(*) n FROM of_orders WHERE shop=? AND merged_into IN (SELECT id FROM of_orders WHERE shop=? AND key IN (" +
        keys.map(() => "?").join(",") +
        "))",
      c.shop,
      c.shop,
      ...keys,
    );
    if (Number(children?.n) > 0)
      throw new LiveError("이미 병합된 주문은 다시 병합할 수 없습니다.", 409);
    await transaction(
      c,
      orders
        .slice(1)
        .map((o) =>
          c.db
            .prepare(
              "UPDATE of_orders SET merged_into=?,revision=revision+1 WHERE id=? AND shop=? AND merged_into IS NULL",
            )
            .bind(parent.id, o.id, c.shop),
        ),
      orders.map((o) => ({
        sql: "EXISTS(SELECT 1 FROM of_orders WHERE id=? AND shop=? AND revision=? AND merged_into IS NULL AND status NOT IN ('30','40') AND ispaid='N')",
        values: [o.id, c.shop, o.revision],
      })),
    );
    await audit(c, "order:merge", parent.key);
    return { error_no: 0, ocodekey: parent.key };
  }
  if (path === "/orders/merged-detail") {
    const selected = text(data.ocodekey_arr).split(",");
    return {
      orders: (await orderRows(c)).filter((o) =>
        selected.includes(String(o.ocodekey)),
      ),
    };
  }
  if (path === "/orders/prepay-deduct") {
    const requested = rows(data.orders).length
      ? rows(data.orders)
      : [{ ocodekey: data.ocodekey }];
    if (requested.length > 100)
      throw new LiveError("100건 이하를 선택해 주세요.", 422);
    let updated = 0;
    for (const entry of requested) {
      const order = await first(
        c,
        "SELECT o.*,cu.mobile FROM of_orders o JOIN of_customers cu ON cu.id=o.customer_id WHERE o.shop=? AND o.key=?",
        c.shop,
        text(entry.ocodekey),
      );
      if (!order || order.status === "40" || order.merged_into)
        throw new LiveError("공제할 수 없는 주문입니다.", 409);
      const operation = `prepay-order:${order.key}`;
      if (
        await first(
          c,
          "SELECT id FROM of_ledger WHERE shop=? AND operation=?",
          c.shop,
          operation,
        )
      ) {
        updated++;
        continue;
      }
      const members = await query(
        c,
        "SELECT amount,fee,data FROM of_orders WHERE shop=? AND (id=? OR merged_into=?)",
        c.shop,
        order.id,
        order.id,
      );
      const total = members.reduce(
        (n, o) => n + amountDue({...o,data:parse(o.data)}),
        0,
      );
      if (total <= 0 || order.ispaid === "Y")
        throw new LiveError("이미 결제됐거나 금액이 없는 주문입니다.", 409);
      await transaction(
        c,
        [
          c.db
            .prepare(
              "INSERT INTO of_ledger(shop,mobile,kind,delta,memo,operation,actor,created_at) VALUES(?,?,?,?,?,?,?,?)",
            )
            .bind(
              c.shop,
              order.mobile,
              "prepay",
              -total,
              `주문 ${order.id} 선입금 공제`,
              operation,
              c.actor,
              now(),
            ),
          c.db
            .prepare(
              "UPDATE of_orders SET ispaid='Y',revision=revision+1,updated_at=? WHERE shop=? AND (id=? OR merged_into=?)",
            )
            .bind(now(), c.shop, order.id, order.id),
        ],
        [
          {
            sql: "EXISTS(SELECT 1 FROM of_orders WHERE id=? AND shop=? AND revision=? AND ispaid='N' AND status<>'40')",
            values: [order.id, c.shop, order.revision],
          },
        ],
      );
      updated++;
    }
    await audit(c, "order:prepay", updated);
    return {
      updated,
      failed: 0,
      results: requested.map((o) => ({
        orderno: o.orderno,
        error_no: 0,
        error_msg: "",
      })),
    };
  }
  if (path === "/orders/excel-data")
    return exportOrders(c,data);
  if (path === "/orders/delivery-methods")
    return [
      {
        code: "direct",
        code_name: "direct",
        name: "직배송",
        part_gbn: "delivery",
        use_address_input_type: "text",
        use_addressbook: "Y",
        use_door_pw: "Y",
        use_pickup_time: "N",
      },
      {
        code: "pickup",
        code_name: "pickup",
        name: "픽업",
        part_gbn: "pickup",
        use_address_input_type: "text",
        use_addressbook: "N",
        use_door_pw: "N",
        use_pickup_time: "Y",
      },
    ];
  if (path === "/orders/pay-methods")
    return (data.uocode?paymentOptions((await formDetail(c,Number(data.uocode))).setting,(await formDetail(c,Number(data.uocode))).payMethods):paymentOptions({pay_store:'Y',pay_prepay:'Y'})).map(p=>({code:p.value,code_name:p.value,name:p.label,pay_name:p.label,use_tran_name:p.value==='transfer'?'Y':'N',use_credit_card:'N',use_cash_receipt:p.value==='prepay'?'N':'Y'}));
  if (path === "/orders/compute-delivery-amt"){
    const id=integer(data.uocode,1,Number.MAX_SAFE_INTEGER),form=await formDetail(c,id);
    return {
      delivery_amt: await quoteFee(c,id,form.setting,integer(data.order_amt??data.amount??0),text(data.delivery_gbn)||'direct',text(data.addr??data.address)),
    };
  }
  if (path === "/orders/share-link") {
    const o = await first(
      c,
      "SELECT key FROM of_orders WHERE shop=? AND key=?",
      c.shop,
      text(data.ocodekey),
    );
    if (!o) throw new LiveError("주문을 찾을 수 없습니다.", 404);
    return { url: `${c.origin}/receipt/${o.key}` };
  }
  return undefined;
}
