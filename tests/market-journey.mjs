// Called only by market-http.mjs with an isolated, generated test shop.
// Run the actual client transport and simulate the visible tab's status checks.
import assert from "node:assert/strict";
import { registerHooks, stripTypeScriptTypes } from "node:module";
import { readFileSync } from "node:fs";
import { setTimeout as sleep } from "node:timers/promises";

const base = new URL("../app/modules/live-client/", import.meta.url).href;
const hooks = registerHooks({
  resolve(name,context,next) {
    if (context.parentURL?.startsWith(base) && name === "./client") return next(name+".ts",context);
    return next(name,context);
  },
  load(url,context,next) {
    if (!url.startsWith(base) || !url.endsWith(".ts")) return next(url,context);
    return {format:"module",shortCircuit:true,source:stripTypeScriptTypes(readFileSync(new URL(url),"utf8"))};
  }
});
const {submitSheet, getSheet, getQuote} = await import("../app/modules/live-client/order-sheet.ts");
hooks.deregister();
const p95 = values => [...values].sort((a,b)=>a-b)[Math.ceil(values.length*0.95)-1];
export async function journey({origin,path,inputs,desk,receipt}) {
  const token = path.split("/").at(-1);
  const original = globalThis.fetch;
  const calls = {}, errors = {}, internalRetries = {}, tickets = new Map(), acks = [], arrivals = [];
  let start = performance.now(), done = false;
  const ms = () => Math.round(performance.now()-start);
  globalThis.fetch = async (url,opts={}) => {
    const absolute = new URL(url,origin);
    assert.equal(absolute.origin,origin);
    const op = absolute.pathname === path ? "catalog" : absolute.pathname.includes("/receipt/") ? "receipt" : absolute.pathname.split("/").at(-1);
    calls[op] = (calls[op]||0)+1;
    let response;
    try {
      response = await original(absolute,{...opts,headers:{...opts.headers,origin},signal:opts.signal??AbortSignal.timeout(90000)});
    } catch(e) {
      errors[op] = (errors[op]||0)+1;
      throw e;
    }
    const repeated=Number(response.headers.get("X-OrderFlow-Retries"));
    if(repeated)internalRetries[op]=(internalRetries[op]||0)+repeated;
    if(!response.ok){
      const kind=op+response.status+(response.headers.has("Retry-After")?"Busy":"");
      errors[kind]=(errors[kind]||0)+1;
    }
    if(op==="enqueue" && response.ok) {
      const id=JSON.parse(opts.body).idempotencyKey;
      const {ticket}= (await response.clone().json()).data;
      if(!tickets.has(id)) acks.push(ms());
      tickets.set(id,ticket);
    }
    return response;
  };
  try {
    const n = inputs.length;
    const catalog = await Promise.allSettled(inputs.map(async () => {
      assert.equal((await getSheet(token,AbortSignal.timeout(90000))).items.length,150);
    }));
    console.log("catalog",n,ms(),errors);
    assert.ok(catalog.every(r=>r.status==="fulfilled"));
    start=performance.now();
    const prices = await Promise.allSettled(inputs.map(async input=>{
      const quote=await getQuote(token,input,AbortSignal.timeout(90000));
      assert.equal(quote.total,161175);
    }));
    console.log("prices",n,ms(),errors);
    assert.ok(prices.every(r=>r.status==="fulfilled"));
    start=performance.now();
    const submissions=inputs.map(async input=>{
      const {key}=await submitSheet(token,input);
      const result=await receipt(key);
      assert.equal(result.total,161175);
      assert.equal(result.items.length,150);
      assert.equal(new Set(result.items.map(i=>i.name)).size,150);
      assert.ok(result.items.every(i=>i.quantity===1 && i.price===999+Number(i.name.split(" ").at(-1))));
      arrivals.push(ms());
      return key;
    });
    console.log("issued",n,ms());
    const monitor=(async()=>{
      let previous=0;
      while(!done) {
        await sleep(6000);
        const snapshot=await desk();
        assert.equal(snapshot.errors,0);
        assert.ok(snapshot.orders.length>=previous);
        previous=snapshot.orders.length;
        console.log("desk",previous,"receipts",arrivals.length,"ms",ms(),"ack",acks.length,"errors",errors);
      }
    })().catch(err=>err);
    const results=await Promise.allSettled(submissions);
    done=true;
    const observed=await monitor;
    console.log(JSON.stringify({n,calls,errors,internalRetries,tickets:tickets.size,ack95:p95(acks),receipts:arrivals.length,receipt95:p95(arrivals),last:arrivals.at(-1)}));
    if(observed)throw observed;
    assert.equal(arrivals.length,n);
    assert.equal(new Set(tickets.values()).size,n);
    const snapshot=await desk();
    assert.equal(snapshot.orders.length,n);
    assert.equal(snapshot.pending,0);
    assert.ok(snapshot.items.every(it=>it.sold===n && it.stock===0));
    const sorted=snapshot.orders.slice().sort((a,b)=>a.no-b.no);
    const indexes=inputs.map((_,i)=>i).sort((a,b)=>tickets.get(inputs[a].idempotencyKey)-tickets.get(inputs[b].idempotencyKey));
    assert.ok(sorted.every((order,i)=>order.mobile===inputs[indexes[i]].mobile && order.key===results[indexes[i]].value && order.amount===161175));
    return {first:sorted[0],index:indexes[0]};
  } finally {
    done=true;
    globalThis.fetch=original;
  }
}
