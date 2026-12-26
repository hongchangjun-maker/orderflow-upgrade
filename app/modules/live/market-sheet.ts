import { LiveError, text } from "./domain";
import { saveForm } from "./forms";
import { first, type LiveContext } from "./store";
import items from "./market-items.json";

const template = "market-20261201";

export async function marketSheet(c: LiveContext, expires: string) {
  if (c.role !== "OWNER" || c.permissions.testMode !== true) throw new LiveError("테스트 매장 전용입니다.", 403);
  const find = () => first(c,
    "SELECT token FROM of_forms WHERE shop=? AND json_extract(data,'$.template')=? ORDER BY created_at LIMIT 1",
    c.shop, template);
  let form = await find();
  if (!form) {
    try {
      await saveForm(c, {
        template, title: "식품 주문서", use_gbn: "Y", close_at: expires,
        notice: "테스트 매장입니다. 가상 정보만 입력하세요. 실제 결제와 배송은 진행되지 않습니다. 배송비는 해당 상품을 선택할 때만 합산됩니다.",
        shipping_fee: 0, delivery_deliver: "Y", delivery_pickup: "N", delivery_parcel: "N",
        deliveryMethods: [{ seqno: 1, delivery_name: "배달", use_gbn: "Y", amt: 0 }],
        pay_tran: "Y", pay_store: "N", pay_prepay: "Y", use_present: "Y", cash_receipt_gbn: "Y",
        payMethods: [
          {seqno: 1, pay_name: "계좌이체", use_gbn: "Y", sort_gbn: 1},
          {seqno: 2, pay_name: "체크/신용카드(비대면)", use_gbn: "N", sort_gbn: 2},
          {seqno: 3, pay_name: "선결제", use_gbn: "Y", sort_gbn: 3},
        ],
        items,
      }, 0, template);
    } catch (error) {
      if (!(error instanceof LiveError && error.code === "revision_conflict")) throw error;
    }
    form = await find();
  }
  if (!form) throw new LiveError("주문서 생성에 실패했습니다.", 409);
  return { path: `/order-sheet/${text(form.token)}` };
}
