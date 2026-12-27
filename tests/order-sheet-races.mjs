import assert from "node:assert/strict";
const base=process.env.TEST_ENTRY_URL??"https://orderflow-korea-upgrade-staging.hhongcjun.workers.dev";
assert.ok(/^http:\/\/(?:localhost|127\.0\.0\.1):\d+$/u.test(base)||base==="https://orderflow-korea-upgrade-staging.hhongcjun.workers.dev");
async function api(path,body,cookie){
 const r=await fetch(base+path,{method:body?"POST":"GET",headers:{origin:base,"x-orderflow-request":"1","content-type":"application/json",...(cookie?{cookie}:{})},body:body?JSON.stringify(body):undefined,signal:AbortSignal.timeout(30000)});
 const d=await r.json();
 assert.equal(r.status,200,JSON.stringify(d.error));
 return {value:d.data??d,cookie:r.headers.getSetCookie()[0]?.split(";")[0]};
}
const {cookie}=await api("/api/test-session",{});
const entries=await Promise.all([1,2,3].map(()=>api("/api/test-session?entry=order-sheet",{},cookie)));
assert.equal(new Set(entries.map(e=>e.value.next)).size,1);
const forms=(await api("/api/replica/workspace",undefined,cookie)).value.forms;
assert.equal(forms.length,2);
const path="/api/live-public/form/"+entries[0].value.next.split("/").at(-1);
const {items}= (await api(path)).value;
const chosen=items.filter(i=>i.stock>0).slice(0,8);
const input={items:chosen.map(i=>({seqno:i.id,qty:1})),cust_name:"가상고객",mobile:"01000007654",addr:"가상 주소",addr2:"테스트",postal:"01234",delivery_gbn:"direct",pay_gbn:"transfer",consent:true,idempotencyKey:crypto.randomUUID()};
const order=await Promise.all([1,2,3].map(()=>api(path,input)));
assert.equal(new Set(order.map(o=>o.value.key)).size,1);
const detail=(await api("/api/replica/orders/detail",{ocodekey:order[0].value.key},cookie)).value;
assert.equal(detail.items.length,8);
assert.equal(detail.header.tamt,chosen.reduce((s,i)=>s+i.price,0));
const after=(await api(path)).value;
for(const i of chosen)assert.equal(after.items.find(x=>x.id===i.id).stock,i.stock-1);
console.log("PASS simultaneous entry x3 one catalog; customer without seller cookie x3 one order, 8 lines and quantities verified by manager");
