import {sha256Hex} from '../../lib/security';
import {cartOf, LiveError, mobileOf, required, type Doc} from './domain';
import {formDetail} from './forms';
import {createLiveOrder,type TransferBatch} from './orders';
import {first,parse,query,transaction,type LiveContext} from './store';

const fields = "id,status,digest,result,attempts";
const projection = (r:Doc, position=0) => {
  const info=parse(r.result);
  return {ticket:Number(r.id), pending:!Number(r.status), position, status:Number(r.status),
    key:info.key as string|undefined, error:info.error as string|undefined, code:info.code as string|undefined};
};
export async function lookup(c:LiveContext,id:number,requestId:string) {
  const row=await first(c,"SELECT "+fields+",(SELECT COUNT(*) FROM of_intake q WHERE q.form_id=t.form_id AND q.status=0 AND q.id<=t.id) AS pos FROM of_intake t WHERE shop=? AND form_id=? AND request_id=?",c.shop,id,requestId);
  return row?projection(row,Number(row.status)?0:Number(row.pos)):undefined;
}
// Resolve the public capability and queue position together. An already
// admitted order remains recoverable even if the seller closed this form.
export async function publicTicket(db:D1Database,token:string,requestId:string){
  const row=await db.prepare(`
    SELECT f.id AS formId,f.shop,t.id,t.status,t.result,
      CASE WHEN t.status=0 THEN (SELECT COUNT(*) FROM of_intake q
        WHERE q.form_id=f.id AND q.status=0 AND q.id<=t.id) ELSE 0 END AS pos
    FROM of_forms f LEFT JOIN of_intake t ON t.form_id=f.id AND t.shop=f.shop AND t.request_id=?
    WHERE f.token=?
  `).bind(requestId,token).first<Doc>();
  if(!row)throw new LiveError("마감되었거나 없는 주문서입니다.",404);
  return {formId:Number(row.formId),shop:String(row.shop),state:row.id ? projection(row,Number(row.pos)) : undefined};
}
// D1 assigns the sequence at the point of durable admission. Never trust a client clock or role.
export async function enqueue(c:LiveContext,formId:number,input:Doc,corrected=false):Promise<ReturnType<typeof projection>&{replayed:boolean}>{
  cartOf(input.items);
  mobileOf(input.mobile??input.phone);
  required(input.cust_name??input.name,'고객명',80);
  if(input.consent!==true)throw new LiveError('개인정보 수집에 동의해 주세요.',422);
  const id=required(input.idempotencyKey,'접수 식별자',120);
  const payload=JSON.stringify(input);
  const digest=await sha256Hex(payload);
  const row=await first(c,"INSERT INTO of_intake(shop,form_id,request_id,digest,payload,actor,created) VALUES(?,?,?,?,?,?,?) ON CONFLICT(form_id,request_id) DO NOTHING RETURNING "+fields+",(SELECT COUNT(*) FROM of_intake q WHERE q.form_id=? AND q.status=0) AS pos",c.shop,formId,id,digest,payload,c.actor,Date.now(),formId);
  const existing=row??await first(c,"SELECT "+fields+" FROM of_intake WHERE form_id=? AND request_id=? AND shop=?",formId,id,c.shop);
  if(existing&&!corrected&&Number(existing.status)>=400){
    // Only rejected requests can be corrected. A new ticket goes to the end.
    await c.db.prepare("UPDATE of_intake SET request_id='failed:'||id||':'||request_id WHERE id=? AND shop=? AND status>=400 AND request_id=?").bind(existing.id,c.shop,id).run();
    return enqueue(c,formId,input,true);
  }
  if(!existing||existing.digest!==digest)throw new LiveError('같은 식별자로 다른 주문이 제출되었습니다.',409);
  return {...projection(existing,row ? Math.max(1,Number(row.pos)) : 0),replayed:!row};
}

// Consecutive plain transfers share one catalog snapshot. The same order builder,
 // guard set and D1 triggers apply. Any conflict retries individually in FIFO order.
async function transferGroup(c:LiveContext,formId:number,jobs:Doc[],lease:number){
  const inputs=jobs.map(job=>parse(job.payload));
  if(jobs.length<2 || inputs.some(input=>
    (input.pay_gbn??'transfer')!=='transfer'||input.delivery_seqno||
    Number(input.point_used??input.point??0)!==0
  )||jobs.some(job=>Date.now()-Number(job.created)>900000))return false;
  const path='$."/delivery-fee/urlorder/'+formId+'/link"';
  const [detail,shop]=await Promise.all([
    formDetail(c,formId),first(c,"SELECT json_extract(settings,?) fee FROM of_shops WHERE id=?",path,c.shop)
  ]);
  if(!shop||shop.fee!=null)return false;
  const batch:TransferBatch={statements:[],checks:[{
    sql:"EXISTS(SELECT 1 FROM of_shops WHERE id=? AND json_extract(settings,?) IS NULL)",
    values:[c.shop,path]
  }]};
  for(const [i,job] of jobs.entries()){
    await createLiveOrder({...c,actor:String(job.actor),role:"CUSTOMER",permissions:{}},formId,inputs[i],
      {id:Number(job.id),received:Number(job.created),lease,detail,batch});
  }
  await transaction(c,batch.statements,batch.checks);
  return true;
}

// A lease protects one contiguous block. A second consumer cannot pass its head.
// Expired workers are fenced by the lease check inside the order transaction.
export async function drain(c:LiveContext, formId:number){
  const start=Date.now(), lease=start+30000;
  const head="SELECT id FROM of_intake WHERE form_id=? AND status=0 ORDER BY id LIMIT 16";
  const jobs=await query(c,"UPDATE of_intake SET lease=?,attempts=attempts+1 WHERE id IN ("+head+") AND shop=? AND NOT EXISTS(SELECT 1 FROM of_intake WHERE form_id=? AND status=0 AND lease>?) RETURNING id,payload,actor,created,attempts",lease,formId,c.shop,formId,start);
  if(!jobs.length)return 0;
  jobs.sort((a,b)=>Number(a.id)-Number(b.id));
  let processed=0;
  try {
    try {
      if(await transferGroup(c,formId,jobs,lease)){
        processed=jobs.length;
        return processed;
      }
    } catch(error) {
      // On an ambiguous acknowledgement the order/lease guards also fence replays.
      if(!(error instanceof LiveError)){
        const open=await first(c,"SELECT COUNT(*) n FROM of_intake WHERE form_id=? AND status=0 AND lease=?",formId,lease);
        if(!Number(open?.n)){processed=jobs.length;return processed;}
      }
    }
    for(const job of jobs){
      if(Date.now()-start>19500)break;
      const id=Number(job.id);
      const actor={...c,role:"CUSTOMER",permissions:{},actor:String(job.actor)};
      const input=parse(job.payload);
      try{
        if(Date.now()-Number(job.created)>900000)throw new LiveError("대기 시간이 만료되었습니다. 다시 주문해 주세요.",409);
        const result=await createLiveOrder(actor,formId,input,{id,lease,received:Number(job.created)});
        if(result.replayed){
          await c.db.prepare("UPDATE of_intake SET status=200,result=?,payload=NULL,actor='' WHERE id=? AND lease=? AND status=0")
            .bind(JSON.stringify({key:result.key}),id,lease).run();
        }
      }catch(error){
        if(!(error instanceof LiveError)&&Number(job.attempts)<4)break;
        const problem=error instanceof LiveError?error:new LiveError('주문을 처리하지 못했습니다. 접수 내역을 확인해 주세요.',503,'temporarily_busy');
        await c.db.prepare("UPDATE of_intake SET status=?,result=?,payload=NULL,actor='' WHERE id=? AND status=0 AND lease=?")
          .bind(problem.status,JSON.stringify({error:problem.message,code:problem.code}),id,lease).run();
      }
      processed++;
    }
  }finally{
    if(processed<jobs.length)await c.db.prepare("UPDATE of_intake SET lease=0 WHERE status=0 AND form_id=? AND lease=?").bind(formId,lease).run();
  }
  return processed;
}
export async function resumeIntakes(db:D1Database){
  const start=Date.now();
  const rows=await db.prepare("SELECT shop,form_id FROM of_intake WHERE status=0 GROUP BY shop,form_id HAVING MAX(lease)<=? ORDER BY MIN(id) LIMIT 6").bind(start).all<Doc>();
  // Keep progressing if the entire crowd went offline. Each shop takes
  // one turn before we revisit a backlog. Leases also fence live pollers.
  const pending=[...rows.results];
  for(let turn=0;pending.length&&turn<10&&Date.now()-start<25000;turn++){
    const row=pending.shift()!;
    const done=await drain({db,shop:String(row.shop),actor:"customer",role:"CUSTOMER",permissions:{},origin:""},Number(row.form_id));
    if(done===16)pending.push(row);
  }
}
