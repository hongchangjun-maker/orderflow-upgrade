import {catalogState,marketTimes} from "./catalog-rules";
import {LiveError,type Doc} from "./domain";
import {parse,type LiveContext} from "./store";

// This hint only removes a read. Each admission and its rate-limit entry
// independently compare the public token, tenant, active flag and revision
// inside the same transaction. Never retain requests or customer information.
type Hint={id:number;shop:string;revision:number;data:string;until:number};
const recent=new Map<string,Hint>();
export function noteOpenForm(token:string,form:Doc) {
  const terms=parse(form.data);
  if(!form.active || terms.paused===true || catalogState(terms).status!=="LIVE"){
    recent.delete(token);
    return;
  }
  const until=Math.min(Date.now()+90000,marketTimes(terms).closeAt??Infinity);
  const {use_gbn,open_at,close_at,open_date,open_time,expire_date,expire_time}=terms;
  const data=JSON.stringify({use_gbn,open_at,close_at,open_date,open_time,expire_date,expire_time});
  if(recent.size>=64)recent.delete(recent.keys().next().value!);
  recent.set(token,{id:Number(form.id),shop:String(form.shop),revision:Number(form.revision),data,until});
}
export async function admissionForm(db:D1Database,token:string,refresh=false):Promise<Doc|null>{
  const hint=recent.get(token);
  if(!refresh&&hint&&Date.now()<hint.until)return hint;
  const form=await db.prepare("SELECT id,shop,active,revision,data FROM of_forms WHERE token=? AND active=1").bind(token).first<Doc>();
  if(form)noteOpenForm(token,form);
  else recent.delete(token);
  return form;
}
export type Admission = {token:string;revision:number;fingerprint:string};
const allowed="EXISTS(SELECT 1 FROM of_forms WHERE id=? AND shop=? AND token=? AND active=1 AND revision=?) AND (SELECT COUNT(*) FROM of_submissions WHERE fingerprint=? AND created_at>?)<30";
const insert="INSERT INTO of_intake(shop,form_id,request_id,digest,payload,actor,created) SELECT ?,?,?,?,?,?,?";
const returning=" ON CONFLICT(form_id,request_id) DO NOTHING RETURNING id,status,digest,result,attempts,(SELECT COUNT(*) FROM of_intake q INDEXED BY of_intake_queue WHERE q.form_id=? AND q.status=0) AS pos";
export async function saveTicket(c:LiveContext,formId:number,id:string,digest:string,payload:string,gate?:Admission,refreshed=false):Promise<Doc|null> {
  const at=Date.now();
  const values=[c.shop,formId,id,digest,payload,c.actor,at];
  if(!gate)return c.db.prepare(insert+" WHERE 1"+returning).bind(...values,formId).first<Doc>();
  const check=[formId,c.shop,gate.token,gate.revision,gate.fingerprint,new Date(at-60000).toISOString()];
  // The first statement only changes of_intake. Both predicates see the same
  // limit count even when an existing request key suppresses insertion.
  const [ticket,rate]=await c.db.batch<Doc>([
    c.db.prepare(insert+" WHERE "+allowed+returning).bind(...values,...check,formId),
    c.db.prepare("INSERT INTO of_submissions(fingerprint,created_at) SELECT ?,? WHERE "+allowed)
      .bind(gate.fingerprint,new Date(at).toISOString(),...check)
  ]);
  if(!rate.meta.changes){
    const current=await admissionForm(c.db,gate.token,true);
    if(!current)throw new LiveError("마감되었거나 없는 주문서입니다.",404);
    if(!refreshed&&current.shop===c.shop&&current.id===formId&&current.revision!==gate.revision){
      const terms=parse(current.data);
      if(terms.paused===true || catalogState(terms).status!=="LIVE")throw new LiveError("주문 접수 기간이 아닙니다.",409);
      return saveTicket(c,formId,id,digest,payload,{...gate,revision:Number(current.revision)},true);
    }
    if(current.shop!==c.shop || current.id!==formId || current.revision!==gate.revision)
      throw new LiveError("판매 설정이 변경되었습니다. 다시 확인해 주세요.",409,"sale_changed");
    throw new LiveError("요청이 많습니다. 잠시 후 다시 시도해 주세요.",429);
  }
  return ticket.results[0]??null;
}
