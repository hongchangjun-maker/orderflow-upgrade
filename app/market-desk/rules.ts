import type { CatalogRow, DeskData, DeskProduct, DeskOrder } from "../modules/live-client/market-desk";

export const fmt = (n: number) => n.toLocaleString("ko-KR");
const kstOffset = 9 * 60 * 60 * 1000;
export function kstField(instant: string) {
  const ms = Date.parse(instant);
  return Number.isFinite(ms) ? new Date(ms + kstOffset).toISOString().slice(0,16) : "";
}
export function scheduleFields(open: string, close: string) {
  const start = Date.parse(open + ":00+09:00");
  const end = Date.parse(close + ":00+09:00");
  if (!Number.isFinite(start) || !Number.isFinite(end) || start >= end) {
    throw new Error("마감 시간을 시작 시간 이후로 입력해 주세요.");
  }
  return {openAt: new Date(start).toISOString(), closeAt: new Date(end).toISOString()};
}
export function saleState(form: Pick<DeskData,"active"|"paused"|"openAt"|"closeAt">, now: number) {
  if (!form.active || Date.parse(form.closeAt) <= now) return "마감";
  if (form.paused) return "일시정지";
  return Date.parse(form.openAt) > now ? "시작 예정" : "판매 중";
}

const asNumber = (value: string, max: number, row: number) => {
  const plain = value.trim();
  if (!/^(?:\d+|\d{1,3}(?:,\d{3})+)$/u.test(plain) || Number(plain.replaceAll(",","")) > max) {
    throw new Error(row + "행의 숫자를 확인해 주세요.");
  }
  return Number(plain.replaceAll(",",""));
};
function safeCell(value: string) {
  const normalized = value.replace(/[\n\r\t]/gu, " ");
  return /^[=+@'-]/u.test(normalized) ? "'" + normalized : normalized;
}
export function toSheet(products: DeskProduct[]) {
  return ["분류\t상품명\t단위\t가격\t재고\t번호", ...products.map(p =>
    [safeCell(p.category),safeCell(p.name),safeCell(p.unit),p.price,p.stock,p.id].join("\t"))].join("\n");
}
function baseRow({id,revision,name,unit,category,price,stock}: DeskProduct): CatalogRow {
  return {id,revision,name,unit,category,price,stock};
}
// Rows missing from a pasted sheet must not remove existing products.
export function planCatalog(source: string, products: DeskProduct[]) {
  const rows = source.split(/\r?\n/u);
  const byId = new Map(products.map((p,i)=>[p.id,i]));
  const results = products.map(baseRow);
  const lookup = new Map<string,number>();
  const code = (name: string, unit: string, category: string) => JSON.stringify([category,name,unit]);
  products.forEach((p,i) => {
    const id = code(p.name,p.unit,p.category);
    lookup.set(id,lookup.has(id) ? -1 : i);
  });
  const seen = new Set<number>();
  let changed = 0;
  for (const [i,line] of rows.entries()) {
    if (!line.trim()) continue;
    const cells = line.split("\t").map(c=>c.trim());
    if (i===0 && cells[1] === "상품명" && cells[4] === "재고") continue;
    if (cells.length < 5 || cells.length > 6) throw new Error((i+1)+"행의 열 수를 확인해 주세요.");
    const [category, name, unit] = cells.slice(0,3).map(c=>c.replace(/^'(?=[=+@'-])/u,""));
    if (!name || !unit || name.length>120 || category.length>120 || unit.length>30) {
      throw new Error((i+1)+"행의 상품명, 분류, 단위를 확인해 주세요.");
    }
    const price = asNumber(cells[3],1_000_000_000,i+1);
    const stock = asNumber(cells[4],999999,i+1);
    const existing = cells[5] ? byId.get(asNumber(cells[5], Number.MAX_SAFE_INTEGER, i+1)) : lookup.get(code(name,unit,category));
    if ((cells[5] && existing === undefined) || existing === -1) {
      throw new Error((i+1)+"행의 상품 번호를 확인해 주세요.");
    }
    const index = existing ?? results.length;
    if (seen.has(index)) throw new Error((i+1)+"행에 중복된 상품이 있습니다.");
    seen.add(index);
    const prev = results[index];
    if (!prev) lookup.set(code(name,unit,category),index);
    if (prev && (prev.name!==name || prev.unit!==unit || prev.category!==category || prev.stock!==stock || prev.price!==price)) changed++;
    results[index] = {...prev,name,unit,category,price,stock};
    if (results.length > 1000) throw new Error("전체 상품은 1,000종까지 등록할 수 있습니다.");
  }
  if (!seen.size) throw new Error("상품을 한 줄 이상 입력해 주세요.");
  return {items: results, added: results.length-products.length, changed};
}

const matchKey = (name:string, amount:number) => JSON.stringify([name.trim().normalize("NFC"), amount]);
export function paymentMatches(source: string, orders: DeskOrder[]) {
  const counts = new Map<string,number>();
  const candidates = new Map<string,DeskOrder[]>();
  for (const o of orders) {
    if (o.status === "40") continue;
    const k = matchKey(o.payer || o.name,o.amount);
    const list = candidates.get(k) ?? [];
    list.push(o);
    candidates.set(k,list);
  }
  const rows = source.split(/\r?\n/u).flatMap((s,i)=>{
    if (!s.trim()) return [];
    const [payer,raw,...rest] = s.split("\t").map(c=>c.trim());
    if (i===0 && payer==="입금자명" && raw==="금액") return [];
    if (!payer || !raw || rest.length) throw new Error((i+1)+"행에 입금자명과 금액 두 열을 넣어 주세요.");
    const amount = asNumber(raw,Number.MAX_SAFE_INTEGER,i+1);
    const k = matchKey(payer,amount);
    counts.set(k,(counts.get(k)??0)+1);
    return [{payer,amount,k}];
  });
  return rows.map(({payer,amount,k})=>{
    const group = candidates.get(k) ?? [];
    let message = "일치하는 주문 없음";
    let match: DeskOrder | undefined;
    if ((counts.get(k) ?? 0) > 1 || group.length>1) message = "중복 확인 필요";
    else if (group[0]?.paid) message="이미 확인됨";
    else if (amount>0 && group.length) {
      match=group[0];
      message="일치";
    }
    return {payer,amount,message,match};
  });
}
export function combineCandidates(orders: DeskOrder[]) {
  const groups = new Map<string,DeskOrder[]>();
  for (const order of orders) {
    if (!order.mobile || !order.address?.trim() || order.status === "40" || order.packed) continue;
    const k = JSON.stringify([order.name,order.mobile,order.address.trim()]);
    const ordersForRecipient = groups.get(k) ?? [];
    ordersForRecipient.push(order);
    groups.set(k,ordersForRecipient);
  }
  return [...groups.values()].filter(group=>group.length>1);
}
export function waitPositions(waiting: DeskData["waiting"], items: DeskProduct[]) {
  const counts = new Map<number,number>();
  const products = new Map(items.map(p=>[p.id,p]));
  return [...waiting].sort((a,b)=>a.id-b.id).map(entry=>{
    const rank=(counts.get(entry.itemId)??0)+1;
    counts.set(entry.itemId,rank);
    const stock=products.get(entry.itemId)?.stock??0;
    return {...entry,rank,stock,ready:rank===1 && stock>=entry.qty && entry.qty>0};
  });
}
