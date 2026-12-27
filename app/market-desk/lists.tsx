import { useEffect, useState, type ReactNode } from "react";
import { packingList, type DeskData, type DeskProduct, type DeskOrder, type PackLine, type SubmitAction } from "../modules/live-client/market-desk";
import { combineCandidates, fmt, waitPositions } from "./rules";

type PanelProps = {data:DeskData; send:SubmitAction};
function Pages<T>({rows,render}:{rows:T[];render:(visible:T[])=>ReactNode}) {
  const [cursor,setCursor] = useState(0);
  if (!rows.length) return <p className="md-empty">표시할 내역이 없습니다.</p>;
  const size=30;
  const pages=Math.ceil(rows.length/size);
  const current=Math.min(cursor,pages-1);
  return <>
    {render(rows.slice(current*size,(current+1)*size))}
    {pages>1 && <div className="md-row md-pages">
      <button type="button" disabled={!current} onClick={()=>setCursor(current-1)}>이전</button>
      <span>{current+1} / {pages}쪽 · 총 {fmt(rows.length)}건</span>
      <button type="button" disabled={current+1>=pages} onClick={()=>setCursor(current+1)}>다음</button>
    </div>}
  </>;
}
function StockAdd({item,send}:{item:DeskProduct;send:SubmitAction}) {
  const [qty,setQty]=useState("");
  const add=Number(qty);
  return <div className="md-add">
    <input type="number" inputMode="numeric" min={1} max={999999-item.stock} placeholder="수량" aria-label={item.name+" 추가 수량"}
      value={qty} onChange={e=>setQty(e.target.value)}/>
    <button type="button" disabled={!Number.isInteger(add)||add<1||item.stock+add>999999} onClick={async()=>{
      if(await send({action:"stock",id:item.id,add},item.name+" "+fmt(add)+item.unit+"을 추가할까요?")) setQty("");
    }}>추가</button>
  </div>;
}
export function Products({data,send}:PanelProps) {
  const [filter,setFilter]=useState("all");
  const [search,setSearch]=useState("");
  const rows=data.items.filter(p=>(filter==="all"||(filter==="sold"?p.stock===0:filter==="low"?p.stock>0&&p.stock<=10:p.waiting>0)) &&
    (p.name+" "+p.category).toLowerCase().includes(search.trim().toLowerCase())).sort((a,b)=>a.stock-b.stock);
  return <section className="md-panel">
    <div className="md-between">
      <h2>상품별 집계 <span>{rows.length}종</span></h2>
      <div className="md-row">
        <input type="search" aria-label="상품 검색" placeholder="상품명 또는 분류 검색" value={search} onChange={e=>setSearch(e.target.value)}/>
        <select aria-label="재고 필터" value={filter} onChange={e=>setFilter(e.target.value)}>
          <option value="all">전체 재고</option><option value="sold">품절</option><option value="low">10개 이하</option><option value="wait">대기 있음</option>
        </select>
      </div>
    </div>
    <Pages key={filter+search} rows={rows} render={visible=><div className="md-scroll"><table className="md-products">
      <thead><tr><th>상품명 · 단위</th><th>판매가</th><th>주문 수량</th><th>남은 재고</th><th>대기</th><th>재고 추가</th></tr></thead>
      <tbody>{visible.map(p=><tr key={p.id}>
        <td><small>{p.category}</small>{p.name} <span>{p.unit}</span></td><td>{fmt(p.price)}원</td>
        <td>{fmt(p.sold)}</td><td><b className={p.stock===0?"md-bad":p.stock<=10?"md-low":""}>{p.stock===0?"품절":fmt(p.stock)}</b></td>
        <td>{fmt(p.waiting)}</td><td><StockAdd item={p} send={send}/></td>
      </tr>)}</tbody>
    </table></div>}/>
  </section>;
}
export function Waiting({data,send}:PanelProps) {
  const [selected,setSelected]=useState(0);
  const [readyOnly,setReadyOnly]=useState(false);
  const rows=waitPositions(data.waiting,data.items).filter(w=>(!selected||selected===w.itemId) && (!readyOnly || w.ready));
  return <section className="md-panel"><h2>품절 대기 <span>{fmt(data.waiting.length)}건</span></h2>
    <p>재입고된 수량이 충분하면 상품별 첫 번째 고객에게 직접 연락한 뒤 완료로 표시하세요. 주문과 결제는 자동으로 진행되지 않습니다. 재고도 별도로 확보되지 않습니다.</p>
    <div className="md-row">
      <select aria-label="대기 상품 선택" value={selected} onChange={e=>setSelected(Number(e.target.value))}>
        <option value={0}>전체 대기 상품</option>
        {data.items.filter(p=>p.waiting || p.id===selected).map(p=><option key={p.id} value={p.id}>{p.name} · {p.unit}</option>)}
      </select>
      <label><input type="checkbox" checked={readyOnly} onChange={e=>setReadyOnly(e.target.checked)}/>연락 가능만 보기</label>
    </div>
    <Pages key={selected+"-"+readyOnly} rows={rows} render={visible=><ul className="md-lines">{visible.map(w=><li key={w.id}>
      <div><small>상품별 순번 {w.rank}번 · 접수 {w.id}번</small><strong>{w.item} · 신청 {fmt(w.qty)}개 · 현재 재고 {fmt(w.stock)}개</strong><div>{w.name} · {w.mobile}</div></div>
      <button type="button" disabled={!w.ready} onClick={()=>void send({action:"resolve",id:w.id},
        "접수 "+w.id+"번 고객에게 직접 연락을 마쳤나요? 연락 완료만 기록하며 자동 주문이나 결제는 진행되지 않습니다.")}>
        {w.ready?"연락 완료 표시":w.rank>1?"앞 순번 대기":"재입고 대기"}
      </button>
    </li>)}</ul>}/>
  </section>;
}

function Pack({order,send,done}:{order:DeskOrder;send:SubmitAction;done:()=>void}) {
  const [worker,setWorker]=useState(order.worker??"");
  const [list,setList]=useState<PackLine[]>([]);
  const [error,setError]=useState("");
  const [checked,setChecked]=useState<Set<number>>(new Set());
  useEffect(()=>{
    const controller=new AbortController();
    packingList(order.key,controller.signal).then(items=>{
      if (!controller.signal.aborted) setList(items);
    }).catch(()=>{ if(!controller.signal.aborted) setError("포장 목록을 불러오지 못했습니다. 닫고 다시 열어 주세요."); });
    return ()=>controller.abort();
  },[order.key]);
  return <section className="md-panel md-ticket">
    <div className="md-between">
      <h2>포장표 · 주문 {order.no}번</h2>
      <div className="md-row md-hide-print">
        <button type="button" disabled={!list.length} onClick={()=>window.print()}>포장표 인쇄</button>
        <button type="button" onClick={done}>목록으로</button>
      </div>
    </div>
    <p>{order.name} · {order.mobile}<br/>{order.address}</p>
    <div className="md-row">
      <input type="text" placeholder="담당자 이름" aria-label="포장 담당자 이름" value={worker} onChange={e=>setWorker(e.target.value)} maxLength={30}/>
      <button type="button" className="md-hide-print" disabled={!worker.trim() || order.worker===worker.trim()} onClick={()=>{
        void send({action:"pack",key:order.key,worker:worker.trim(),packed:order.packed});
      }}>담당자 지정</button>
      <span>{checked.size} / {list.length}종 확인</span>
    </div>
    {error ? <p role="alert">{error}</p> : !list.length ? <p>상품을 불러오는 중입니다.</p>
      : <ul className="md-lines">{list.map(p=><li key={p.seqno}>
        <label><input type="checkbox" checked={checked.has(p.seqno)} onChange={e=>{
          const updated=new Set(checked);
          if (e.target.checked) updated.add(p.seqno); else updated.delete(p.seqno);
          setChecked(updated);
        }}/>{p.iname} · {p.unit} × {fmt(p.qty)}</label>
      </li>)}</ul>}
    <button type="button" className="md-go md-hide-print" disabled={!order.packed && (!worker.trim()||!list.length||checked.size!==list.length)}
      onClick={async()=>{
        if(await send({action:"pack",key:order.key,worker:worker.trim()||order.worker,packed:!order.packed},
          order.packed?"포장 완료 표시를 해제할까요?":undefined)) done();
      }}>{order.packed?"포장 완료 해제":"포장 완료"}</button>
  </section>;
}
export function Orders({data,send}:PanelProps) {
  const [search,setSearch]=useState("");
  const [filter,setFilter]=useState("all");
  const [key,setKey]=useState("");
  const active=data.orders.filter(o=>o.status!=="40");
  const current=active.find(o=>o.key===key);
  if(current) return <Pack key={current.key} order={current} send={send} done={()=>setKey("")}/>;
  const candidates=combineCandidates(active);
  const groups=new Map(candidates.flatMap(group=>group.map(o=>[o.key,group.map(member=>member.no).join(", ")] as const)));
  const rows=active.filter(o=>(filter==="all" || (filter==="unpaid"?!o.paid:filter==="combined"?groups.has(o.key):!o.packed)) &&
    [o.no,o.mobile,o.worker,o.name,o.address].join(" ").includes(search.trim()));
  return <section className="md-panel">
    <div className="md-between">
      <h2>포장 · 합배송 <span>{fmt(rows.length)}건</span></h2>
      <div className="md-row">
        <input type="search" aria-label="주문 검색" placeholder="번호, 이름, 주소, 담당자" value={search} onChange={e=>setSearch(e.target.value)}/>
        <select aria-label="주문 필터" value={filter} onChange={e=>setFilter(e.target.value)}>
          <option value="all">전체 주문</option><option value="unpaid">미입금</option><option value="todo">포장 전</option>
          <option value="combined">합배송 후보 {candidates.length}묶음</option>
        </select>
      </div>
    </div>
    <p>이름·연락처·주소가 같은 미포장 주문을 묶어 표시합니다. 배송 조건과 금액을 확인한 후 주문 관리에서 병합하세요.</p>
    <Pages key={filter+search} rows={rows} render={visible=><ul className="md-lines">{visible.map(o=><li key={o.key}>
      <div><strong>#{o.no} {o.name} · {fmt(o.amount)}원</strong> <span className={!o.paid?"md-low":""}>{o.paid?"입금 확인":"미입금"}</span>
        <small>{o.mobile} · {o.address}</small>
        {groups.has(o.key) && <div className="md-info">합배송 후보 {groups.get(o.key)}번</div>}
      </div>
      <div className="md-row"><span>{o.worker || "미배정"}</span>
        <button type="button" onClick={()=>setKey(o.key)}>{o.packed?"포장 완료":"포장하기"}</button>
      </div>
    </li>)}</ul>}/>
  </section>;
}
