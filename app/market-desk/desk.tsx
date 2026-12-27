"use client";

import Link from "next/link";
import { useCallback, useEffect, useRef, useState } from "react";
import { deskData, deskChange, copyAddress, shareURL, type DeskData, type SubmitAction } from "../modules/live-client/market-desk";
import { Products, Orders, Waiting } from "./lists";
import { PaymentEditor, Schedule, SheetEditor } from "./editors";
import { fmt, kstField, saleState } from "./rules";

const tabs = ["상품·재고", "포장·합배송", "입금 대조", "품절 대기", "판매 설정"];
const describe = (error:unknown) => error instanceof Error ? error.message : "요청을 처리하지 못했습니다.";

function Summary({data,at}:{data: DeskData;at:number}) {
  const orders=data.orders.filter(o=>o.status!=="40");
  const receipts=orders.filter(o=>o.paid);
  const state=saleState(data,at);
  const sold=data.items.filter(p=>p.stock===0).length;
  const low=data.items.filter(p=>p.stock>0 && p.stock<=10).length;
  return <section className="md-summary" aria-label="주문서 현황">
    <div className="md-sale">
      <div>
        <div className="md-row"><span className={state==="판매 중"?"md-live":"md-off"}>{state}</span> <b>{data.title}</b></div>
        <p>주문 합계 · 취소 제외</p>
        <strong>{fmt(orders.reduce((n,o)=>n+o.amount,0))}<span> 원</span></strong>
      </div>
      <dl><div><dt>접수 완료</dt><dd>{fmt(orders.length)}건</dd></div>
        <div><dt>미입금</dt><dd>{fmt(orders.length-receipts.length)}건</dd></div>
        <div><dt>미포장</dt><dd>{fmt(orders.filter(o=>!o.packed).length)}건</dd></div>
      </dl>
    </div>
    <div className="md-flags">
      <span>접수 대기 <b>{fmt(data.pending)}건</b></span>
      <span>처리 오류 <b className={data.errors?"md-bad":""}>{fmt(data.errors)}건</b></span>
      <span>품절 <b className={sold?"md-bad":""}>{fmt(sold)}종</b></span>
      <span>재고 10개 이하 <b className={low?"md-low":""}>{fmt(low)}종</b></span>
      <span>품절 대기 <b>{fmt(data.waiting.length)}건</b></span>
    </div>
  </section>;
}

export function MarketDesk() {
  const [data,setData]=useState<DeskData|null>(null);
  const [tab,setTab]=useState(0);
  const [busy,setBusy]=useState(false);
  const [error,setError]=useState("");
  const [message,setMessage]=useState("");
  const [stamp,setStamp]=useState(0);
  const [auto,setAuto]=useState(true);
  const [url,setUrl]=useState("");
  const query=useRef<AbortController|null>(null);
  const active=useRef<number|undefined>(undefined);
  const lock=useRef(false);
  const refresh=useCallback(async(id?:number)=>{
    query.current?.abort();
    const controller=new AbortController();
    query.current=controller;
    try {
      const next=await deskData(id,controller.signal);
      if (controller.signal.aborted) return;
      const address=shareURL(next.url);
      if (id && id!==next.formId) throw new Error("요청한 주문서를 확인해 주세요.");
      active.current=next.formId;
      setData(next);
      setUrl(address);
      setError("");
      setStamp(Date.now());
    } catch(e) {
      if(!controller.signal.aborted) {
        setData(null);
        setUrl("");
        setError(describe(e));
      }
    } finally {
      if(query.current===controller) query.current=null;
    }
  },[]);
  useEffect(()=>{
    const initial=window.setTimeout(()=>{void refresh();},0);
    return ()=>{window.clearTimeout(initial);query.current?.abort();};
  },[refresh]);
  useEffect(()=>{
    if(!auto) return;
    const reload=()=>{
      if(!document.hidden && !lock.current && !query.current && active.current) void refresh(active.current);
    };
    const timer=window.setInterval(reload,20000);
    document.addEventListener("visibilitychange",reload);
    return ()=>{window.clearInterval(timer);document.removeEventListener("visibilitychange",reload);};
  },[auto,refresh]);

  const send:SubmitAction=async(request,confirmation)=>{
    if(!data || lock.current || (confirmation&&!window.confirm(confirmation))) return false;
    lock.current=true;
    query.current?.abort();
    setBusy(true);
    setMessage("");
    setError("");
    try {
      await deskChange(data,request);
      setMessage("변경 사항을 저장했습니다.");
      await refresh(data.formId);
      return true;
    } catch(e) {
      const msg=describe(e);
      await refresh(data.formId);
      setError(msg+" 최신 상태를 확인한 후 다시 시도하세요.");
      return false;
    } finally {
      lock.current=false;
      setBusy(false);
    }
  };
  function switchForm(id:number) {
    if(!id || busy || id===data?.formId) return;
    if(!window.confirm("주문서를 바꾸면 저장하지 않은 입력이 사라집니다. 바꿀까요?")) return;
    active.current=id;
    setMessage("");
    setError("");
    setData(null);
    setTab(0);
    void refresh(id);
  }
  const time=stamp ? new Date(stamp).toLocaleTimeString("ko-KR",{timeZone:"Asia/Seoul",hour12:false}) : "";
  const close=data && kstField(data.closeAt);
  const open=data && kstField(data.openAt);
  return <main className="md-shell">
    <header className="md-between">
      <div><div className="md-mark">ORDERFLOW</div><h1>판매 상황판</h1></div>
      <Link href="/replica/orders" prefetch={false} className="md-link">기존 주문 관리 →</Link>
    </header>
    <div className="md-between md-toolbar">
      {data && <select aria-label="주문서 선택" disabled={busy} value={data.formId} onChange={e=>switchForm(Number(e.target.value))}>
        {data.forms.map(form=><option key={form.id} value={form.id}>{form.title}</option>)}
      </select>}
      <div className="md-row">
        {time && <small>갱신 {time}</small>}
        <label><input type="checkbox" checked={auto} onChange={e=>setAuto(e.target.checked)}/>20초 자동 갱신</label>
        <button type="button" disabled={busy} onClick={()=>void refresh(active.current)}>새로고침</button>
      </div>
    </div>
    <div className="md-notice">
      {error && <p role="alert">{error}</p>}
      <span role="status">{busy?"저장 중…":message}</span>
    </div>
    {!data && (error?<section className="md-panel"><h2>판매자 세션 확인</h2>
      <p>주문서를 만든 브라우저에서 열어 주세요. 테스트 매장에 들어가면 개별 주문서 주소를 확인할 수 있습니다.</p>
      <Link href="/order-sheet" prefetch={false} className="md-link">테스트 주문서 열기 →</Link>
    </section>:<p role="status">주문서 현황을 불러오고 있습니다.</p>)}
    {data && <fieldset disabled={busy} key={data.formId} className="md-body">
      <Summary data={data} at={stamp}/>
      <div className="md-between md-actions">
        <div>
          <div className="md-row">
            <a className="md-link" href={url} target="_blank" rel="noopener noreferrer">소비자 주문서 ↗</a>
            <button type="button" onClick={async()=>{
              try { await copyAddress(url);setMessage("소비자 주문서 주소를 복사했습니다.");setError(""); }
              catch {setError("주문서 링크에서 주소를 직접 복사해 주세요.");}
            }}>주소 복사</button>
          </div>
          {(open || close) && <small>한국 시간 · {open?.replace("T"," ")||"시작 제한 없음"} ~ {close?.replace("T"," ")||"마감 제한 없음"}</small>}
        </div>
        <div className="md-row">
          {data.active&&!data.paused
            ? <button type="button" onClick={()=>void send({action:"pause"},"이 주문서의 접수를 일시정지할까요?")}>일시정지</button>
            : <button type="button" className="md-go" onClick={()=>void send({action:"resume"},"이 주문서의 접수를 재개할까요?")}>판매 재개</button>}
          <button type="button" className="md-stop" disabled={!data.active} onClick={()=>void send({action:"close"},"이 주문서를 마감할까요?")}>판매 마감</button>
        </div>
      </div>
      <nav className="md-tabs" aria-label="판매 업무">
        {tabs.map((t,i)=><button key={t} type="button" aria-pressed={tab===i}
          onClick={()=>{setTab(i);setMessage("");setError("");}}>{t}</button>)}
      </nav>
      {tab===0 && <Products data={data} send={send}/>}
      {tab===1 && <Orders data={data} send={send}/>}
      <div hidden={tab!==2}><PaymentEditor orders={data.orders} send={send}/></div>
      {tab===3 && <Waiting data={data} send={send}/>}
      <div hidden={tab!==4}>
        <Schedule key={data.openAt+"-"+data.closeAt} data={data} send={send}/>
        <SheetEditor data={data} send={send}/>
      </div>
    </fieldset>}
  </main>;
}
