import {day,integer,LiveError,rows,text,type Doc} from "./domain";
import {formDetail,saveForm} from "./forms";
import {marketTimes} from "./catalog-rules";
import {audit,first,now,parse,query,transaction,type LiveContext} from "./store";
import {amountDue} from "./pricing";
import {ordersApi} from "./orders";

const stamp=(ms?:number)=>ms?new Date(ms).toISOString():"";
const conflict=()=>new LiveError("다른 작업으로 정보가 변경되었습니다. 새로고침 후 확인해 주세요.",409);
export async function marketDesk(c:LiveContext,method:string,input:Doc){
  if(c.role!=="OWNER")throw new LiveError("매장 관리자만 사용할 수 있습니다.",403);
  const forms=await query(c,"SELECT id,json_extract(data,'$.title') title FROM of_forms WHERE shop=? ORDER BY CASE WHEN json_extract(data,'$.template')='market-20261201' THEN 0 ELSE 1 END,created_at DESC",c.shop);
  const id=Number(input.formId??forms[0]?.id);
  if(!forms.some(f=>f.id===id))throw new LiveError("주문서를 먼저 열어 주세요.",404);
  const {setting:s,items}=await formDetail(c,id);
  const times=marketTimes(s);
  if(method==="GET"){
    const today=day();
    const sold=await query(c,"SELECT i.item_id id,sum(i.quantity) qty FROM of_orders o JOIN of_order_items i ON i.order_id=o.id WHERE o.shop=? AND o.form_id=? AND o.order_date=? AND o.status<>'40' GROUP BY i.item_id",c.shop,id,today);
    const counts=new Map(sold.map(r=>[r.id,Number(r.qty)]));
    const waiting=await query(c,"SELECT id,item_id itemId,name,mobile,title item,qty FROM of_waitlist WHERE shop=? AND form_id=? AND state='open' ORDER BY id LIMIT 5000",c.shop,id);
    const wait=new Map<unknown,number>();
    for(const row of waiting)wait.set(row.itemId,(wait.get(row.itemId)??0)+Number(row.qty));
    const orders=await query(c,"SELECT o.key,o.id no,o.amount,o.fee,o.ispaid,o.status,o.data,p.worker,p.packed FROM of_orders o LEFT JOIN of_packing p ON p.order_key=o.key AND p.shop=o.shop WHERE o.shop=? AND o.form_id=? AND o.order_date=? AND o.merged_into IS NULL ORDER BY o.id DESC LIMIT 5000",c.shop,id,today);
    const children=await query(c,"SELECT merged_into,amount,fee,data FROM of_orders WHERE shop=? AND form_id=? AND order_date=? AND merged_into IS NOT NULL",c.shop,id,today);
    const extra=new Map<unknown,number>();
    for(const o of children)extra.set(o.merged_into,(extra.get(o.merged_into)??0)+amountDue({...o,data:parse(o.data)}));
    const queue=await first(c,"SELECT sum(status=0) pending,sum(status>=500) errors FROM of_intake WHERE shop=? AND form_id=? AND (status=0 OR created>?)",c.shop,id,Date.parse(today+"T00:00:00+09:00"));
    return {forms,formId:id,revision:s.revision,url:s.sheetUrl,title:s.title,paused:s.paused===true,active:s.use_gbn==="Y",openAt:stamp(times.openAt),closeAt:stamp(times.closeAt),
      items:items.map(i=>({id:i.seqno,name:i.iname,unit:i.unit,category:text(i.category),price:i.cost,stock:i.stock,revision:Number(i.update_date),sold:counts.get(i.seqno)??0,waiting:wait.get(i.seqno)??0})),
      orders:orders.map(o=>{const d=parse(o.data);return {key:o.key,no:o.no,name:text(d.cust_name),mobile:text(d.mobile),payer:text(d.tran_name)||text(d.cust_name),address:[d.addr,d.addr2].filter(Boolean).join(" "),amount:amountDue({...o,data:d})+(extra.get(o.no)??0),paid:o.ispaid==="Y",status:o.status,worker:text(o.worker),packed:o.packed===1};}),
      pending:Number(queue?.pending??0),errors:Number(queue?.errors??0),waiting};
  }
  if(method!=="POST")throw new LiveError("잘못된 요청 방식입니다.",405);
  const action=text(input.action);
  if(input.revision!==s.revision)throw conflict();
  const guard={sql:"EXISTS(SELECT 1 FROM of_forms WHERE shop=? AND id=? AND revision=?)",values:[c.shop,id,s.revision]};
  if(action==="catalog"){
    const previous=new Map(items.map(i=>[i.seqno,i]));
    const next=rows(input.items).map(row=>{
      const old=previous.get(row.id);
      if(row.id&&(!old||Number(row.revision)!==Number(old.update_date)))throw conflict();
      previous.delete(row.id);
      return {...old,iname:text(row.name,120),category:text(row.category,120),unit:text(row.unit,30),cost:integer(row.price),stock:integer(row.stock,0,999999)};
    });
    if(previous.size||!next.length)throw new LiveError("기존 상품을 빠짐없이 포함해 주세요.",422);
    await saveForm(c,{...s,items:next},id);return {saved:true};
  }
  if(action==="paid"){
    if(!Array.isArray(input.keys)||!input.keys.length||input.keys.length>1000)throw new LiveError("처리할 주문을 선택해 주세요.",422);
    const eligible=await first(c,"SELECT count(*) n FROM of_orders WHERE shop=? AND form_id=? AND key IN (SELECT value FROM json_each(?)) AND status<>'40' AND merged_into IS NULL",c.shop,id,JSON.stringify(input.keys));
    if(eligible?.n!==input.keys.length)throw conflict();
    return ordersApi(c,"/orders/payment","PUT",{ispaid:"Y",orders:input.keys.map(ocodekey=>({ocodekey}))});
  }
  if(action==="pack"){
    const result=await c.db.prepare("INSERT INTO of_packing(shop,order_key,worker,packed,updated_at) SELECT shop,key,?,?,? FROM of_orders WHERE shop=? AND form_id=? AND key=? AND status NOT IN ('30','40') ON CONFLICT(order_key) DO UPDATE SET worker=excluded.worker,packed=excluded.packed,updated_at=excluded.updated_at")
      .bind(text(input.worker,60),input.packed===true?1:0,now(),c.shop,id,text(input.key)).run();
    if(!result.meta.changes)throw conflict();
  }else if(action==="resolve"){
    const result=await c.db.prepare("UPDATE of_waitlist SET state='contacted' WHERE id=? AND shop=? AND form_id=? AND state='open' AND id=(SELECT min(w.id) FROM of_waitlist w WHERE w.item_id=of_waitlist.item_id AND w.state='open') AND EXISTS (SELECT 1 FROM of_items i WHERE i.id=of_waitlist.item_id AND i.active=1 AND i.stock>=of_waitlist.qty)")
      .bind(integer(input.id),c.shop,id).run();
    if(!result.meta.changes)throw conflict();
  }else if(action==="stock"){
    const add=integer(input.add,1,999999),itemId=integer(input.id);
    await transaction(c,[
      c.db.prepare("UPDATE of_items SET stock=stock+?,revision=revision+1 WHERE id=? AND shop=? AND form_id=?").bind(add,itemId,c.shop,id),
      c.db.prepare("UPDATE of_forms SET revision=revision+1,updated_at=? WHERE id=? AND shop=?").bind(now(),id,c.shop)
    ],[guard,{sql:"EXISTS(SELECT 1 FROM of_items WHERE shop=? AND form_id=? AND id=? AND active=1 AND stock+?<=999999)",values:[c.shop,id,itemId,add]}]);
  }else if(["pause","resume","close","schedule"].includes(action)){
    const change:Doc={paused:action==="pause"};
    if(action==="schedule"){
      const open=Date.parse(text(input.openAt)),close=Date.parse(text(input.closeAt));
      if(!Number.isFinite(open)||!Number.isFinite(close)||close<=open)throw new LiveError("시작·마감 시간을 확인해 주세요.",422);
      change.open_at=stamp(open);change.close_at=stamp(close);
    }
    await transaction(c,[c.db.prepare("UPDATE of_forms SET data=json_patch(data,?),active=?,revision=revision+1,updated_at=? WHERE shop=? AND id=?").bind(JSON.stringify(change),action==="close"?0:1,now(),c.shop,id)],[guard]);
  }else throw new LiveError("알 수 없는 판매 작업입니다.",422);
  await audit(c,"desk:"+action,id);
  return {saved:true};
}