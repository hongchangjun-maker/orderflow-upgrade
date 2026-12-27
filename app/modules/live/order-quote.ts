import {cartOf,integer,LiveError,mobileOf,text,type Doc} from './domain';
import {formDetail,formSnapshot} from './forms';
import {quoteFee,previousDeliveryPaid} from './fee-service';
import {orderMoney,paymentOptions} from './pricing';
import {first,parse,setting,type LiveContext} from './store';
// One snapshot for an ordinary quote. Images, HTML, other items and unrelated
// shop settings are never copied into this read. Final allocation is still
// checked against fresh stock, prices and the customer's cap in createLiveOrder.
export async function quoteSnapshot(db:D1Database,token:string,input:Doc){
  const ids=cartOf(input.items).map(line=>line.id);
  return db.prepare(`
    SELECT f.*,json_extract(s.settings,'$."/delivery-fee/urlorder/'||f.id||'/link"') AS link,
      (SELECT json_group_array(json_array(i.id,i.price,i.stock,i.revision,
        json_extract(i.data,'$.iname','$.unit','$.use_yn','$.cat_gbn','$.item_min_qty','$.item_max_qty')))
        FROM of_items i WHERE i.shop=f.shop AND i.form_id=f.id AND i.active=1
        AND i.id IN (SELECT value FROM json_each(?))) AS lines
    FROM of_forms f JOIN of_shops s ON s.id=f.shop WHERE f.token=? AND f.active=1
  `).bind(JSON.stringify(ids),token).first<Doc>();
}
export function quoteFromSnapshot(c:LiveContext,form:Doc,input:Doc){
  const rows: unknown[][]=JSON.parse(String(form.lines));
  const items=rows.map(([id,price,stock,revision,fields])=>{
    const [iname,unit,use_yn,cat_gbn,item_min_qty,item_max_qty]=fields as unknown[];
    return {id,price,stock,revision,data:{iname,unit,use_yn,cat_gbn,item_min_qty,item_max_qty}};
  });
  return quoteOrder(c,Number(form.id),input,false,'',formSnapshot(c,form,items),parse(form.link));
}
export async function quoteOrder(c:LiveContext,formId:number,input:Doc,editing=false,excludeKey='',knownDetail?:Awaited<ReturnType<typeof formDetail>>, feeLink?:Doc){
  const detail=knownDetail??await formDetail(c,formId),s=detail.setting;
  const index=new Map(detail.items.map(i=>[Number(i.seqno),i]));
  const missing:{id:number;qty:number;name:string}[]=[];
  const partial=!editing&&(input.stock_policy==='available'||input.stock_policy==='wait');
  const items=cartOf(input.items).flatMap(line=>{
    const row=index.get(line.id);
    if(!row||row.use_yn==='N'||row.cat_gbn==='CAT')throw new LiveError('주문할 수 없는 품목입니다.',422);

    if(Number(row.item_min_qty)>line.qty||Number(row.item_max_qty)>0&&Number(row.item_max_qty)<line.qty)throw new LiveError('주문 수량 범위를 확인해 주세요.',422);
    if(!editing&&Number(row.stock)<line.qty){
      if(!partial)throw new LiveError('재고가 부족합니다.',409,'insufficient_stock');
      missing.push({...line,name:text(row.iname)});return [];
    }
    return {...line,price:integer(row.cost),name:text(row.iname),unit:text(row.unit)};
  });
  const amount=items.reduce((n,i)=>n+i.price*i.qty,0),delivery=text(input.delivery_gbn??'direct'),pay=text(input.pay_gbn??'transfer');
  const excluded=missing.map(i=>i.name);
  const waitOnly=!items.length&&input.stock_policy==='wait';
  if(!items.length&&!waitOnly)throw new LiveError('주문 가능한 상품이 없습니다.',409,'insufficient_stock');
  if(!waitOnly&&amount<Number(s.min_order_amount??0))throw new LiveError('최소 주문 금액보다 적습니다.',422);
  if(!['direct','pickup','parcel'].includes(delivery)||delivery==='pickup'&&s.delivery_pickup!=='Y'||delivery==='direct'&&s.delivery_deliver==='N'||delivery==='parcel'&&s.delivery_parcel!=='Y')throw new LiveError('선택할 수 없는 배송 방법입니다.',422);
  if(!paymentOptions(s,detail.payMethods).some(o=>o.value===pay))throw new LiveError('선택할 수 없는 결제 방법입니다.',422);
  if(waitOnly)return {amount:0,fee:0,...orderMoney(s,0,0,0),items,delivery,pay,missing,excluded,waitOnly};
  const used=integer(input.point_used??input.point??0,0,amount);
  if(c.role==='CUSTOMER'&&(used>0||pay==='prepay')&&c.actor!==`customer:${mobileOf(input.mobile??input.phone)}`)throw new LiveError('고객전용 링크에서 확인번호를 입력한 후 잔액을 사용할 수 있습니다.',403,'customer_verification_required');
  const link=feeLink??await setting(c,`/delivery-fee/urlorder/${formId}/link`);
  const calculatedFee=await quoteFee(c,formId,s,amount,delivery,text(input.addr??input.address,400),input.delivery_seqno,link);
  const fee=await previousDeliveryPaid(c,formId,input,excludeKey,link)?0:calculatedFee;
  const money=orderMoney(s,amount,fee,used);
  if(used>0||pay==='prepay'){
    const mobile=mobileOf(input.mobile??input.phone);
    for(const [kind,needed] of [['point',used],['prepay',pay==='prepay'?money.total:0]] as const){
      if(needed>0){const row=await first(c,'SELECT COALESCE(SUM(delta),0) balance FROM of_ledger WHERE shop=? AND mobile=? AND kind=?',c.shop,mobile,kind);if(Number(row?.balance??0)<needed)throw new LiveError('잔액이 부족합니다.',409,'insufficient_balance');}
    }
  }
  return {amount,fee,...money,items,delivery,pay,missing,excluded,waitOnly};
}
