// Isolated staging shops only. No production target or payment provider.
import assert from 'node:assert/strict';
const origin=process.env.TEST_ENTRY_URL||"http://127.0.0.1:18884";
assert.ok(/^http:\/\/127\.0\.0\.1:\d+$/.test(origin)||origin==="https://orderflow-korea-upgrade-staging.hhongcjun.workers.dev");
const n=Number(process.env.MARKET_CUSTOMERS||10);
assert.ok(Number.isInteger(n)&&n>=1&&n<=1000);
let retries=0;
const sleep=ms=>new Promise(r=>setTimeout(r,ms));
async function api(path,data,cookie,retry=0,expected=200){
  for(let t=0;;t++){
    let res,body;
    try{
      res=await fetch(origin+path,{method:data?"POST":"GET",signal:AbortSignal.timeout(90000),headers:{origin,"content-type":"application/json","x-orderflow-request":"1",...(cookie?{cookie}:{})},body:data?JSON.stringify(data):undefined});
      body=await res.json();
    }catch(e){if(t>=retry)throw e;}
    if((!body||[429,500,502,503,504].includes(res?.status))&&t<retry){
      retries++;await sleep(Math.min(14000,800*2**t)+Math.random()*900);continue;
    }
    assert.equal(res?.status,expected,JSON.stringify([res?.status,body?.error]));
    return {data:body.data??body,cookie:res.headers.getSetCookie()[0]?.split(";")[0]};
  }
}
const session=await api("/api/test-session?entry=order-sheet",{});
const deskPath="/api/replica/market-desk";
const desk=async (action)=> (await api(deskPath,action,session.cookie,action?0:4)).data;
let model=await desk();
const action=async (action,extra={})=>{await desk({formId:model.formId,revision:model.revision,action,...extra});model=await desk()};
assert.equal(model.items.length,83);
const path="/api/live-public/form/"+new URL(model.url,origin).pathname.split('/').at(-1);
const scarce=process.env.MARKET_SHORTAGE==="1"&&n>50;
const items=Array.from({length:150},(_,i)=>({...model.items[i],name:"과일 "+(i+1),price:1000+i,unit:"봉",category:"분류"+(i%7),stock:scarce&&i===0?50:n}));
await action("catalog",{items});
assert.equal(model.items.length,150);
const catalog=(await api(path)).data.items;
assert.equal(catalog.length,150);
const order=(i,selection=catalog)=>({cust_name:"가상고객 "+i,mobile:"010"+String(70000000+i),addr:"가상주소",addr2:"시험용",pay_gbn:"transfer",delivery_gbn:"direct",consent:true,idempotencyKey:crypto.randomUUID(),items:selection.map(it=>({seqno:it.id,qty:1})),max_total:selection.reduce((a,it)=>a+it.price,0)});
const queue=b=>api(path+"/enqueue",b,null,5).then(r=>r.data);
const status=b=>api(path+"/recover",{idempotencyKey:b.idempotencyKey},null,4).then(r=>r.data);
const receipt=async key=>(await api("/api/live-public/receipt/"+key,undefined,null,3)).data;
await action("pause");
await api(path+"/enqueue",order(0),null,0,409);
await action("resume");
assert.equal((await api(path+"/quote",order(0))).data.total,161175);
const inputs=Array.from({length:n},(_,i)=>({...order(i),stock_policy:scarce?'wait':'all'}));
if(process.env.MARKET_JOURNEY==="1"){
  assert.equal(scarce,false);
  const {journey}=await import("./market-journey.mjs");
  const verified=await journey({origin,path,inputs,desk,receipt});
  console.log("PASS round trips",n,"helper retries",retries);
  if(process.env.MARKET_SELLER==="1")await checkSeller(verified.first,verified.index);
  process.exit(0);
}
const started=performance.now(),elapsed=()=>Math.round(performance.now()-started);
const stamps=[];
const requests=inputs.map(async b=>{const r=(await api(path+'/enqueue',b)).data;stamps.push(elapsed());return r});
const issued=elapsed();
// Simultaneous first wave, then reconcile ambiguous responses by the same ID before retrying.
const firstPass=await Promise.allSettled(requests);
const ack=firstPass.map(r=>r.status==="fulfilled"?r.value:null);
const failed=ack.flatMap((v,i)=>v?[]:[i]);
console.log("first pass",{n,issued,accepted:n-failed.length,failed:failed.length,elapsed:elapsed()});
for(let i=0;i<failed.length;i+=24){
  await Promise.all(failed.slice(i,i+24).map(async idx=>{
    const existing=await status(inputs[idx]);
    if(existing.error)throw Error(existing.error);
    ack[idx]=existing.ticket?existing:await queue(inputs[idx]);
    stamps.push(elapsed());
  }));
}

stamps.sort((a,b)=>a-b);
console.log(JSON.stringify({n,issued,ack95:stamps[Math.ceil(.95*n)-1],ackMax:elapsed(),retries}));
assert.equal(new Set(ack.map(x=>x.ticket)).size,n);
assert.equal((await queue(inputs[0])).ticket,ack[0].ticket);
const byTicket=ack.map((v,i)=>({i,ticket:v.ticket})).sort((a,b)=>a.ticket-b.ticket);
let last=-1;
async function settle(b){
  for(let t=0;t<480;t++){
    const r=await status(b);
    if(r.key)return r.key;
    if(r.error)throw Error(r.error);
    await sleep(1000);
  }
  throw Error('timed out');
}
let snapshot;
do{
  snapshot=await desk();
  if(snapshot.orders.length!==last){last=snapshot.orders.length;console.log("committed",last,"pending",snapshot.pending,"error",snapshot.errors,"ms",elapsed());}
  if(!snapshot.pending)break;
  const first=byTicket[Math.min(last,n-1)];
  const r=await status(inputs[first.i]);
  if(r.error)throw Error(r.error);
  await sleep(n>30?2500:500);
}while(elapsed()<900000);
assert.equal(snapshot.orders.length,n);
assert.equal(snapshot.errors,0);
assert.ok(snapshot.items.every((item,i)=>item.stock===0&&item.sold===(scarce&&i===0?50:n)));
assert.equal(snapshot.waiting.length,scarce?n-50:0);
const ordered=snapshot.orders.slice().sort((a,b)=>a.no-b.no);
assert.deepEqual(ordered.map(o=>o.mobile),byTicket.map(x=>inputs[x.i].mobile));
assert.ok(ordered.every((o,i)=>o.amount===(scarce&&i>=50?160175:161175)));
console.log('FIFO and stock OK',elapsed(),n*150-snapshot.waiting.length);
if(scarce){
  const last=await receipt(ordered.at(-1).key);
  assert.equal(last.items.length,149);assert.equal(last.excluded.length,1);
  assert.deepEqual(snapshot.waiting.map(w=>w.mobile),ordered.slice(50).map(o=>o.mobile));
  console.log('PASS shortage',n,snapshot.waiting.length);
  process.exit(0);
}
await checkSeller(ordered[0],byTicket[0].i);
async function checkSeller(first,index){
const key=first.key;
const r=await receipt(key);
assert.equal(r.items.length,150);assert.equal(r.total,161175);
const changedPath="/api/live-public/receipt/"+key+"?revision="+r.revision;
assert.equal((await api(changedPath)).data.items,undefined);
assert.equal((await status(inputs[index])).key,key);
await action("pack",{key,worker:"포장1",packed:true});
assert.equal(model.orders.find(o=>o.key===key).packed,true);
await action("paid",{keys:[key]});
const paidReceipt=(await api(changedPath)).data;
assert.equal(paidReceipt.ispaid,'Y');
assert.equal(paidReceipt.items.length,150);
const cancel=async key=>{const resp=await fetch(origin+"/api/replica/orders/status",{method:"PUT",headers:{origin,cookie:session.cookie,"content-type":"application/json","x-orderflow-request":"1"},body:JSON.stringify({orders:[{ocodekey:key}],status:"40"})});assert.equal(resp.status,200);};
await cancel(key);
assert.equal((await receipt(key)).status,"40");
assert.ok((await desk()).items.every(i=>i.stock===1));
const make=async (b)=>{await queue(b);return receipt(await settle(b))};
await make(order(n+1,[catalog[0]]));
const partial=await make({...order(n+2,catalog.slice(0,2)),stock_policy:'wait'});
assert.equal(partial.items.length,1);assert.equal(partial.total,1001);
const waiting=await make({...order(n+3,[catalog[0]]),stock_policy:'wait'});
assert.equal(waiting.waitOnly,true);
model=await desk();
assert.equal(model.waiting.length,2);
await action("stock",{id:catalog[0].id,add:1});
await action("resolve",{id:model.waiting[0].id});
assert.equal(model.waiting.length,1);
await action("close");
await api(path,undefined,null,0,404);
await action("resume");
assert.equal((await api(path)).data.items.length,150);
console.log("PASS seller → stock, FIFO, receipt, pack, payment, cancellation, waitlist, reopening",n,retries);
}
