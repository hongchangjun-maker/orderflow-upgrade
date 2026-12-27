import type { Doc } from "./domain";
import { orderRows } from "./order-reader";
import type { LiveContext } from "./store";

type Column = { iname: string; unit: string; cost: number; tqty: number; index: number };
type PackedLine = { column: Column; qty: number };
type LineGroups = Map<number, PackedLine[]>;

// Keep only a reference to the shared product column and the ordered quantity.
// Render the two legacy detail arrays one page at a time, without another SQL
// read (orders may be changing while a seller downloads a large workbook).
export class OrderExport {
  private readonly columns: Column[] = [];
  constructor(readonly orders: Doc[], private readonly groups: LineGroups) {
    // Legacy column order is first appearance by ascending parent and line ID.
    for (let n = orders.length - 1; n >= 0; --n) {
      for (const { column } of this.lines(orders[n])) {
        if (column.index < 0) column.index = this.columns.push(column) - 1;
      }
    }
  }

  private lines(order: Doc) {
    return this.groups.get(Number(order.orderno)) ?? [];
  }

  private *details() {
    for (let n = this.orders.length - 1; n >= 0; --n) {
      const o = this.orders[n];
      for (const { column: { iname, unit, cost }, qty } of this.lines(o)) {
        yield { ocodekey: o.ocodekey, iname, disp: iname, unit, qty, cost, amt: qty * cost };
      }
    }
  }

  private *pivotRows() {
    for (const o of this.orders) {
      const totals = new Float64Array(this.columns.length);
      for (const { column, qty } of this.lines(o)) totals[column.index] += qty;
      const row: Doc = { ...o, telno: o.mobile, tran_name: o.tranname ?? o.cust_name };
      for (let i = 0; i < totals.length; ++i) row["a" + (i + 1)] = totals[i];
      yield row;
    }
  }

  get itemSummary() {
    return this.columns.map(({ iname, unit, cost, tqty }) => ({ iname, unit, cost, tqty }));
  }
  get pivotMeta() {
    return {
      inames_title: this.columns.map(i => i.iname).join("\u0017"),
      costs: this.columns.map(i => i.cost).join("\u0017"),
    };
  }
  get truncated() { return this.orders.length === 5000; }

  // Public DTO access remains available to non-streaming callers.
  get items() { return Array.from(this.details()); }
  get itemDetail() { return this.items; }
  get pivotData() { return Array.from(this.pivotRows()); }
  toJSON() {
    const items = this.items;
    return { orders: this.orders, items, itemSummary: this.itemSummary, itemDetail: items,
      pivotMeta: this.pivotMeta, pivotData: this.pivotData, truncated: this.truncated };
  }

  *chunks() {
    yield '{"orders":';
    yield* jsonArray(this.orders);
    yield ',"items":';
    yield* jsonArray(this.details());
    yield ',"itemSummary":';
    yield* jsonArray(this.itemSummary);
    yield ',"itemDetail":';
    yield* jsonArray(this.details());
    yield ',"pivotMeta":' + JSON.stringify(this.pivotMeta) + ',"pivotData":';
    yield* jsonArray(this.pivotRows());
    yield ',"truncated":' + this.truncated + '}';
  }
}

function* jsonArray(rows: Iterable<unknown>) {
  let chunk = "[";
  let separator = "";
  for (const row of rows) {
    chunk += separator + JSON.stringify(row);
    separator = ",";
    if (chunk.length >= 16384) {
      yield chunk;
      chunk = "";
    }
  }
  yield chunk + "]";
}

export async function exportOrders(c: LiveContext, data: Doc) {
  const summary = new Map<string, Column>();
  const groups: LineGroups = new Map();
  const orders = await orderRows(c, data, (id, lines) => {
    const group: PackedLine[] = [];
    for (const { name, unit, price, quantity } of lines) {
      const key = JSON.stringify([name, unit, price]);
      let column = summary.get(key);
      if (!column) {
        column = { iname: name, unit, cost: price, tqty: 0, index: -1 };
        summary.set(key, column);
      }
      column.tqty += quantity;
      group.push({ column, qty: quantity });
    }
    groups.set(id, group);
  });
  return new OrderExport(orders, groups);
}
