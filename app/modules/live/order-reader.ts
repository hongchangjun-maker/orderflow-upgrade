import { LiveError, text, type Doc } from "./domain";
import { formDetail } from "./forms";
import { amountDue } from "./pricing";
import { first, parse, query, type LiveContext } from "./store";
const maxOrders = 5000;
const headerPage = 128;
const memberPage = 64;
export type OrderLine = {
  id: number; order_id: number; item_id: number; name: string;
  unit: string; quantity: number; price: number;
};
type LineVisitor = (parentId: number, lines: OrderLine[]) => void;

// A parent may have many children. Bound both result sets independently and
// keep the DB projection compact even when every basket contains 150 lines.
async function readMembers(c: LiveContext, ids: string, detailed: boolean) {
  const members = new Map<number, Doc[]>();
  const projection = detailed
    ? `(SELECT json_group_array(json_array(id,item_id,name,unit,quantity,price))
        FROM (SELECT * FROM of_order_items WHERE order_id=o.id ORDER BY id)) AS lines`
    : `(SELECT name FROM of_order_items WHERE order_id=o.id ORDER BY id LIMIT 1) AS first_item,
       (SELECT count(*) FROM of_order_items WHERE order_id=o.id) AS line_count,
       (SELECT group_concat(name || ' ' || quantity || unit, char(10))
        FROM (SELECT name, quantity, unit FROM of_order_items WHERE order_id=o.id ORDER BY id)) AS contents`;
  let after = 0;
  for (;;) {
    const page = await query(c, `
      WITH requested AS (SELECT value AS id FROM json_each(?)),
      member_ids AS (
        SELECT id FROM requested
        UNION ALL
        SELECT ch.id FROM requested r JOIN of_orders ch ON ch.shop=? AND ch.merged_into=r.id
      )
      SELECT o.id, o.key, o.amount, o.fee, o.merged_into,
             json_extract(o.data,'$.point_used') point_used,
             json_extract(o.data,'$.saved_point') saved_point,
             json_extract(o.data,'$.adjustment') adjustment, ${projection}
      FROM member_ids m JOIN of_orders o ON o.id=m.id
      WHERE o.shop=? AND o.id>? ORDER BY o.id LIMIT ?`,
      ids, c.shop, c.shop, after, memberPage);
    for (const row of page) {
      const id = Number(row.merged_into ?? row.id);
      const group = members.get(id);
      if (group) group.push(row);
      else members.set(id, [row]);
    }
    if (page.length < memberPage) break;
    after = Number(page.at(-1)?.id);
  }
  return members;
}

function projectLines(parentId: number, members: Doc[], visit?: LineVisitor) {
  if (!visit) {
    return {
      tqty: members.reduce((count, m) => count + Number(m.line_count), 0),
      item_summary: members.find(m => Number(m.line_count) > 0)?.first_item ?? "",
      contents: members.filter(m => Number(m.line_count) > 0).map(m => m.contents).join("\n"),
    };
  }
  const lines: OrderLine[] = [];
  for (const m of members) {
    for (const [id, item_id, name, unit, quantity, price] of JSON.parse(String(m.lines))) {
      lines.push({id, order_id: Number(m.id), item_id, name, unit, quantity, price});
    }
  }
  const summary = {
    tqty: lines.length,
    item_summary: lines[0]?.name ?? "",
    contents: lines.map(i => `${i.name} ${i.quantity}${i.unit}`).join("\n"),
  };
  // Excel has always sorted by the original line id, even after a merge.
  if (members.length > 1) lines.sort((a, b) => a.id - b.id);
  visit(parentId, lines);
  return summary;
}

export async function orderRows(c: LiveContext, filter: Doc = {}, visit?: LineVisitor) {
  const from =
      text(filter.frDate ?? filter.fr_date).replaceAll("-", "") || "00000000",
    to =
      text(filter.toDate ?? filter.to_date).replaceAll("-", "") || "99999999";
  const clauses:string[]=[],params:unknown[]=[];
  const keyword=text(filter.searchData??filter.search).toLowerCase();
  if(keyword){clauses.push("(instr(lower(COALESCE(json_extract(o.data,'$.cust_name'),c.name)||' '||c.mobile||' '||o.id||' '||COALESCE(json_extract(o.data,'$.addr'),'')),?)>0)");params.push(keyword);}
  const statuses=text(filter.orderStatus??filter.status).split(',').filter(v=>/^\d{2}$/u.test(v));
  if(statuses.length){clauses.push('o.status IN ('+statuses.map(()=>'?').join(',')+')');params.push(...statuses);}
  if(['Y','N'].includes(text(filter.ispaid??filter.finbank))){clauses.push('o.ispaid=?');params.push(text(filter.ispaid??filter.finbank));}
  for(const [field,value] of [['pay_gbn',filter.payGbn??filter.pay_gbn],['delivery_gbn',filter.deliveryGbn??filter.delivery_gbn]] as const){if(value&&value!=='all'&&value!=='ALL'){clauses.push(`json_extract(o.data,'$.${field}')=?`);params.push(text(value));}}
  if(filter.urlorderToken){clauses.push('o.form_id IN (SELECT id FROM of_forms WHERE token=?)');params.push(text(filter.urlorderToken));}
  const output: Doc[] = [];
  if (filter.key) { clauses.push("o.key=?"); params.push(text(filter.key)); }
  let before = Number.MAX_SAFE_INTEGER;
  while (output.length < maxOrders) {
    const take = Math.min(headerPage, maxOrders - output.length);
    const result = await query(c,
      "SELECT o.*,c.name cust_name,c.mobile FROM of_orders o JOIN of_customers c ON c.id=o.customer_id WHERE o.shop=? AND o.order_date BETWEEN ? AND ? AND o.merged_into IS NULL AND o.id<?"+(clauses.length?' AND '+clauses.join(' AND '):'')+" ORDER BY o.id DESC LIMIT ?",
      c.shop, from, to, before, ...params, take);
    if (!result.length) break;
    const memberMap = await readMembers(c, JSON.stringify(result.map(o => o.id)), Boolean(visit));
    for (const o of result) {
      const members = memberMap.get(Number(o.id));
      if (!members) throw new LiveError("주문이 변경되었습니다. 다시 조회해 주세요.", 409);
      output.push(projectOrder(o, members, visit));
    }
    if (result.length < take) break;
    before = Number(result.at(-1)?.id);
  }
  return output;
}

function projectOrder(o: Doc, members: Doc[], visit?: LineVisitor) {
    const data = parse(o.data);
    const total = members.reduce((n, r) => n + amountDue(r), 0);
    const used = members.reduce((n, r) => n + Number(r.point_used ?? 0), 0);
    const adjustment = members.reduce((n, r) => n + Number(r.adjustment ?? 0), 0);
    return {
      ...data,
      delivery_part_gbn:data.delivery_part_gbn??(data.delivery_gbn==='pickup'?'픽업(방문)':data.delivery_gbn==='parcel'?'택배':'배달'),
      ocodekey: o.key,
      orderno: Number(o.id),
      uocode: Number(o.form_id),
      cust_name: data.cust_name??o.cust_name,
      mobile: o.mobile,
      order_date: o.order_date,
      status: o.status,
      ispaid: o.ispaid,
      finbank: o.ispaid,
      order_amt: members.reduce((n, r) => n + Number(r.amount), 0),
      delivery_amt: members.reduce((n, r) => n + Number(r.fee), 0),
      tamt: total,
      total_amt: total,
      ...projectLines(Number(o.id), members, visit),
      revision: o.revision,
      isrt_date: o.created_at,
      update_date: o.updated_at,
      point: used,
      point_used: used,
      saved_point: members.reduce((n,r)=>n+Number(r.saved_point??0),0),
      adjustment,
      damt: used - adjustment,
      tran_name:data.tran_name??data.tranname??data.cust_name??o.cust_name,
      cash_receipt:data.cash_receipt_no??(['Y','N'].includes(String(data.cash_receipt))?'':data.cash_receipt??''),
      isrt_user: "고객",
      sms_result: "",
      memberKeys: members.map((m) => m.key),
      ordernumber:
        members.length > 1 ? members.map((m) => m.key).join(",") : "",
    };
}
export async function orderDetail(c: LiveContext, key: unknown) {
  const order = await first(
    c,
    "SELECT * FROM of_orders WHERE key=? AND shop=?",
    text(key),
    c.shop,
  );
  if (!order) throw new LiveError("주문을 찾을 수 없습니다.", 404);
  if (order.merged_into)
    throw new LiveError("병합 대표 주문에서 조회해 주세요.", 409);
  let items: OrderLine[] = [];
  const [header] = await orderRows(c, { key }, (_, lines) => { items = lines; });
  if (!header) throw new LiveError("주문이 변경되었습니다. 다시 조회해 주세요.", 409);
  return {
    header,
    items: items.map((i) => ({
      ...i,
      seqno: i.id,
      iname: i.name,
      item_name: i.name,
      disp: i.name,
      qty: i.quantity,
      cost: i.price,
      amt: Number(i.quantity) * Number(i.price),
    })),
    availableItems: (await formDetail(c, Number(order.form_id))).items,
  };
}

