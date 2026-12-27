import test from "node:test";
import assert from "node:assert/strict";
import {paymentMatches, combineCandidates, planCatalog, toSheet, kstField, saleState, scheduleFields, waitPositions} from "../app/market-desk/rules.ts";

const apple = {id: 12, name:"사과", unit:"상자", category:"과일", price:18000, stock:30, sold:2, waiting:0, revision:3};
const pear = {...apple,id:13,name:"배"};
test("only first waiters by product can be marked contacted when fully restocked",()=>{
  const first={id:5,itemId:12,item:"사과",name:"가상",mobile:"01000000000",qty:31};
  const data=[{...first,id:7,qty:1},{...first,id:6,itemId:13,qty:4},first];
  const rows=waitPositions(data,[apple,pear]);
  assert.deepEqual(rows.map(r=>[r.id,r.rank,r.ready]),[[5,1,false],[6,1,true],[7,2,false]]);
  assert.equal(waitPositions(data,[{...apple,stock:31},pear])[0].ready,true);
  assert.equal(waitPositions(data.slice(0,2),[apple,pear])[1].ready,true);
});
const order = {key:"a", no:10, name:"테스트", mobile:"01000000000", paid:false, amount:20000, address:"가상 주소", status:"00", worker:"",packed:false, payer:"테스트 입금"};
test("market desk accepts 1,000 spreadsheet rows with existing identity and revision",()=>{
  const products = Array.from({length:1000},(_,i)=>({...apple,id:100+i,name:"상품"+i}));
  const lines=toSheet(products);
  const plan=planCatalog(lines.replace("18000","15,300"),products);
  assert.deepEqual([plan.items.length,plan.changed,plan.added,plan.items[0].id,plan.items[0].revision,plan.items[0].price],[1000,1,0,100,3,15300]);
  assert.throws(()=>planCatalog(lines+"\n과일\t포도\t봉\t3200\t3", products));
});
test("market desk preserves omitted rows, rejects ambiguous and invalid values",()=>{
  const plan=planCatalog("과일\t사과\t상자\t12,000\t40\r\n과일\t딸기\t팩\t1500\t3",[apple,pear]);
  assert.deepEqual([plan.items.length,plan.items[0].price,plan.items[1].id,plan.items[2].name],[3,12000,13,"딸기"]);
  assert.throws(()=>planCatalog("과일\t사과\t상자\t10\t1",[apple,{...apple,id:15}]));
  assert.throws(()=>planCatalog("과일\t사과\t상자\t10\t1\t99",[apple]));
  assert.throws(()=>planCatalog("과일\t사과\t상자\t10\t-1",[apple]));
  assert.throws(()=>planCatalog("과일\t사과\t상자\t10\t1\n과일\t사과\t상자\t20\t2",[apple]));
  assert.throws(()=>planCatalog("과일\t사과\t상자\t1,00\t1",[apple]));
});
test("market desk only suggests unambiguous payments and excludes cancelled orders",()=>{
  const row="테스트 입금\t20,000";
  assert.equal(paymentMatches(row,[order])[0].match?.key,order.key);
  for(const rows of [[order,{...order,key:"b"}],[{...order,paid:true}],[{...order,status:"40"}]]) {
    assert.equal(paymentMatches(row,rows)[0].match,undefined);
  }
  assert.equal(paymentMatches(row+"\n"+row,[order]).some(r=>r.match),false);
  assert.throws(()=>paymentMatches("테스트\t-3000",[order]));
});
test("market desk groups unpacked matching recipients only",()=>{
  const copy={...order,key:"b"};
  const rows=[order,copy,{...order,packed:true},{...order,address:"가상 주소 2"},{...order,status:"40"}];
  assert.deepEqual(combineCandidates(rows),[[order,copy]]);
});
test("market desk uses Korean time for reservation across UTC day boundaries",()=>{
  const window = scheduleFields("2026-12-01T08:15","2026-12-01T10:30");
  assert.equal(window.openAt,"2026-11-30T23:15:00.000Z");
  assert.equal(kstField(window.closeAt),"2026-12-01T10:30");
  assert.throws(()=>scheduleFields("2026-12-01T12:00","2026-12-01T10:30"));
  const form={...window,active:true,paused:false};
  const at=Date.parse(window.openAt);
  assert.equal(saleState(form,at-1),"시작 예정");
  assert.equal(saleState(form,at),"판매 중");
  assert.equal(saleState({...form,paused:true},at),"일시정지");
  assert.equal(saleState(form,Date.parse(window.closeAt)+1),"마감");
});
