import { useState } from "react";
import type { DeskData, SubmitAction, DeskOrder } from "../modules/live-client/market-desk";
import { fmt, kstField, scheduleFields, paymentMatches, planCatalog, toSheet } from "./rules";

function validate<T>(fn:()=>T) {
  try { return {value:fn(), error:""}; }
  catch (e) { return {error:e instanceof Error ? e.message : "입력값을 확인해 주세요."}; }
}
export function Schedule({data,send}:{data:DeskData; send:SubmitAction}) {
  const [open,setOpen] = useState(kstField(data.openAt));
  const [close,setClose] = useState(kstField(data.closeAt));
  const {value,error} = validate(()=>scheduleFields(open,close));
  return <section className="md-panel">
    <h2>판매 시간 예약</h2>
    <p>한국 시간 기준입니다. 날짜와 시간을 바꿔도 고객에게 공유한 주소는 유지됩니다.</p>
    <div className="md-row md-bottom">
      <label>시작<input type="datetime-local" value={open} onChange={e=>setOpen(e.target.value)}/></label>
      <label>마감<input type="datetime-local" value={close} onChange={e=>setClose(e.target.value)}/></label>
      <button type="button" onClick={()=>{
        const tomorrow = kstField(new Date(Date.now()+86400000).toISOString()).slice(0,10);
        setOpen(tomorrow+"T09:00");
        setClose(tomorrow+"T18:00");
      }}>내일 9시~18시</button>
      <button type="button" className="md-go" disabled={!value} onClick={()=>{
        if(value) void send({action:"schedule",...value},open.replace("T"," ")+"부터 "+close.replace("T"," ")+"까지 예약할까요?");
      }}>판매 시간 저장</button>
    </div>
    {open && close && error && <p role="alert">{error}</p>}
  </section>;
}
export function SheetEditor({data,send}:{data:DeskData;send:SubmitAction}) {
  const [draft,setDraft] = useState<{snapshot:DeskData;source:string}|null>(null);
  if (!draft) return <section className="md-panel">
    <h2>가격·재고 일괄 편집</h2>
    <p>기존 {fmt(data.items.length)}종을 불러와 수정하거나 엑셀에서 상품 목록을 복사해 추가하세요.</p>
    <div className="md-row">
      <button type="button" onClick={()=>setDraft({snapshot:data,source:toSheet(data.items)})}>현재 목록 복사해 편집</button>
      <button type="button" onClick={()=>setDraft({snapshot:data,source:""})}>엑셀에서 붙여넣기</button>
    </div>
  </section>;
  const {value,error} = validate(()=>planCatalog(draft.source,draft.snapshot.items));
  const stale = draft.snapshot.revision !== data.revision || draft.snapshot.items.length!==data.items.length ||
    draft.snapshot.items.some((p,i)=>p.id!==data.items[i]?.id || p.revision!==data.items[i]?.revision || p.stock!==data.items[i]?.stock);
  return <section className="md-panel">
    <h2>가격·재고 일괄 편집</h2>
    <p>엑셀의 열 순서를 분류, 상품명, 단위, 가격, 재고 순으로 맞추세요. 기존 번호가 있으면 그대로 두세요. 붙여넣지 않은 상품은 유지됩니다.</p>
    <label>엑셀 표 붙여넣기
      <textarea rows={9} maxLength={360000} value={draft.source} spellCheck={false}
        placeholder={"분류\t상품명\t단위\t가격\t재고\n과일\t딸기\t팩\t12000\t50"}
        onChange={e=>setDraft({...draft,source:e.target.value})}/>
    </label>
    {stale ? <p role="alert">편집 중 재고나 주문서가 변경됐습니다. 닫은 뒤 최신 목록으로 다시 편집해 주세요.</p>
      : error ? <p role="alert">{error}</p>
      : value && <p role="status">상품 {fmt(value.items.length)}종 중 추가 {value.added}종 · 변경 {value.changed}종</p>}
    <div className="md-row">
      <button type="button" onClick={()=>setDraft(null)}>편집 닫기</button>
      <button type="button" className="md-go" disabled={stale || !value || !(value.added+value.changed)} onClick={async()=>{
        if(value && await send({action:"catalog",items:value.items},"상품 "+value.added+"종을 추가하고 "+value.changed+"종을 변경할까요?")) setDraft(null);
      }}>상품 일괄 저장</button>
    </div>
  </section>;
}

export function PaymentEditor({orders,send}:{orders:DeskOrder[];send:SubmitAction}) {
  const [source,setSource]=useState("");
  const {value,error}=validate(()=>paymentMatches(source,orders));
  const matches=value?.flatMap(m=>m.match?[m.match]:[])??[];
  const batch=matches.slice(0,1000);
  const total=batch.reduce((n,o)=>n+o.amount,0);
  return <section className="md-panel">
    <h2>가상 입금 내역 대조</h2>
    <p>테스트용 입금자명과 금액 두 열을 엑셀에서 복사해 넣으세요. 이름과 금액이 한 건만 일치할 때 확인할 수 있습니다. 은행 거래는 발생하지 않습니다.</p>
    <label>가상 입금자명 · 금액
      <textarea rows={4} maxLength={80000} placeholder={"입금자명\t금액\n가상고객\t15,000"} value={source} onChange={e=>setSource(e.target.value)}/>
    </label>
    {error && <p role="alert">{error}</p>}
    {!!value?.length && <>
      <div className="md-table-md"><table><thead><tr><th>입금자명</th><th>금액</th><th>주문 번호</th><th>비교 결과</th></tr></thead>
        <tbody>{value.map((row,i)=><tr key={i}><td>{row.payer}</td><td>{fmt(row.amount)}원</td><td>{row.match?.no ?? "—"}</td><td>{row.message}</td></tr>)}</tbody>
      </table></div>
      <p>일치 {matches.length}건 · 이번 확인 {batch.length}건 · {fmt(total)}원</p>
      <button type="button" className="md-go" disabled={!batch.length} onClick={()=>{
        void send({action:"paid",keys:batch.map(o=>o.key)},batch.length+"건 "+fmt(total)+"원을 입금 완료로 표시할까요? 고객의 접수증에도 반영됩니다.");
      }}>일치한 주문 {batch.length}건 입금 확인</button>
    </>}
  </section>;
}
