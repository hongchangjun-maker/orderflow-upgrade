"use client";

import { useCallback, useEffect, useRef, useState, type FormEvent } from "react";
import Link from "next/link";
import { operationId } from "../modules/live-client/client";
import { getQuote, sheetProfile, submitSheet, type Profile, type Quote } from "../modules/live-client/order-sheet";
import { canFulfill, useShopping } from "./use-shopping";
import { beginAttempt, completeAttempt } from "./sheet-memory";
import { useSaleWindow, SaleNotice } from "./sale-window";
import { useRecovery } from "./use-recovery";
import { forgetSheetAddress, recallSheetAddress, rememberSheetAddress, type Address } from "../modules/live-client/sheet-address";
import { Catalog, won } from "./catalog";
import { PostcodePicker } from "./postcode-picker";

const emptyAddress: Address = { name: "", mobile: "", postal: "", address: "", detail: "" };
const deliveryNames: Record<string, string> = { direct: "배달", pickup: "방문 수령", parcel: "택배" };
const phonePattern = "01[016789][0-9]{7,8}";
const digits = (value: string) => value.replace(/\D/gu, "").slice(0, 11);
const message = (reason: unknown, fallback: string) => reason instanceof Error ? reason.message : fallback;

export function OrderSheet({ token, demo }: { token: string; demo: boolean }) {
  const inFlight = useRef(false);
  const { sheet, difference, cart, favorites, previous, receipt, notice, error: loadError,
    retry, dispatch, setQuantity, toggleFavorite } = useShopping(token, inFlight);
  const phase = useSaleWindow(sheet, difference);
  const [policy, setPolicy] = useState("all");
  const addWait = useCallback((id: number, qty: number) => {
    setQuantity(id, qty);
    setPolicy("wait");
    dispatch({ type: "notice", message: "대기 상품을 담았습니다. 주문 시 재고가 있으면 구매하고, 부족하면 대기 신청됩니다." });
  }, [setQuantity, dispatch]);
  const [recipient, setRecipient] = useState<Address>(emptyAddress);
  const [remember, setRemember] = useState(false);
  const [recallStatus, setRecallStatus] = useState("");
  const [chosenDelivery, setDelivery] = useState("");
  const [chosenPayment, setPayment] = useState("");
  const delivery = sheet?.deliveryOptions.includes(chosenDelivery) ? chosenDelivery : sheet?.deliveryOptions[0] ?? "";
  const payment = sheet?.paymentOptions.some(option => option.value === chosenPayment) ? chosenPayment : "";
  const [pickupTime, setPickupTime] = useState("");
  const [gift, setGift] = useState(false);
  const [senderMobile, setSenderMobile] = useState("");
  const [points, setPoints] = useState(0);
  const [customerToken, setCustomerToken] = useState("");
  const [profile, setProfile] = useState<Profile | null>(null);
  const [profileError, setProfileError] = useState("");
  const [profileBusy, setProfileBusy] = useState(false);
  const [pricing, setPricing] = useState<{ input: string; result?: Quote; error?: string }>();
  const [quoteRefresh, refreshQuote] = useState(0);
  const [submitError, setSubmitError] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const attempts = useRef(new Map<string, string>());
  const forgetRejected = useCallback(() => attempts.current.clear(), []);
  const recovery = useRecovery(token, submitting, forgetRejected);
  const detail = useRef<HTMLInputElement>(null);

  function updateAddress(key: keyof Address, value: string) {
    setRecipient((current) => ({ ...current, [key]: value }));
  }

  useEffect(() => {
    let active = true;
    const reference = new URLSearchParams(window.location.search).get("customer") ?? "";
    if (/^[a-zA-Z\d_-]{1,160}$/u.test(reference)) {
      sheetProfile(reference).then((result) => {
        if (active) {
          setCustomerToken(reference);
          setProfile(result);
        }
      }).catch((reason) => {
        if (active) setProfileError(message(reason, "고객 확인에 실패했습니다."));
      });
    }
    recallSheetAddress(token).then((saved) => {
      if (!active || !saved) return;
      setRecipient((current) => Object.values(current).some(Boolean) ? current : saved);
      setRemember(true);
    }).catch(() => {});
    return () => { active = false; };
  }, [token]);

  async function recallAddress() {
    try {
      const saved = await recallSheetAddress(token);
      if (saved) {
        setRecipient(saved);
        setRemember(true);
      }
      setRecallStatus(saved ? "이 브라우저에 저장한 배송지를 불러왔습니다." : "이 브라우저에 저장된 배송지가 없습니다.");
    } catch {
      setRecallStatus("저장된 배송지를 읽지 못했습니다. 직접 입력해 주세요.");
    }
  }

  const homeDelivery = delivery !== "pickup";
  const buyerMobile = gift ? senderMobile : recipient.mobile;
  const selected = sheet?.items.filter((item) => cart[item.id] > 0) ?? [];
  const items = selected.map(({ id }) => ({ seqno: id, qty: cart[id] }));
  const subtotal = selected.reduce((sum, item) => sum + item.price * cart[item.id], 0);
  const requestedPoints = sheet?.options.pointEnabled && profile?.authenticated ? Math.min(points, subtotal, profile.pointBalance ?? 0) : 0;
  const destination = {
    addr: homeDelivery ? recipient.address : "",
    addr2: homeDelivery ? recipient.detail : "",
    pickup_time: homeDelivery ? "" : pickupTime,
    delivery_gbn: delivery,
  };
  const shortages = selected.filter(item => !canFulfill(item, cart[item.id]));
  // A change elsewhere in the catalog must not invalidate the buyer's quote.
  const priceInput = sheet && items.length && payment && delivery ? JSON.stringify({
    prices: selected.map(item => [item.price, canFulfill(item, cart[item.id])]),
    minimum: sheet.minOrderAmount,
    terms: sheet.options,
    shippingFee: "shippingFee" in sheet ? sheet.shippingFee : undefined,
    request: {
      items, ...destination, pay_gbn: payment, point_used: requestedPoints, stock_policy: policy,
      mobile: new RegExp(`^${phonePattern}$`, "u").test(buyerMobile) ? buyerMobile : undefined,
    },
  }) : "";

  useEffect(() => {
    if (!priceInput) return;
    const controller = new AbortController();
    const timer = setTimeout(() => {
      getQuote(token, JSON.parse(priceInput).request, controller.signal).then((result) => {
        if (!controller.signal.aborted) setPricing({ input: priceInput, result });
      }).catch((reason) => {
        if (!controller.signal.aborted) setPricing({ input: priceInput, error: message(reason, "주문 금액을 확인하지 못했습니다.") });
      });
    }, 400);
    return () => { clearTimeout(timer); controller.abort(); };
  }, [token, priceInput, quoteRefresh]);

  const price = priceInput && pricing?.input === priceInput ? pricing : undefined;

  async function placeOrder(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (inFlight.current || recovery.blocked || !price?.result || loadError || phase !== "open") return;
    const fields = new FormData(event.currentTarget);
    const buyerName = gift ? String(fields.get("sender_name") ?? "") : recipient.name;
    const cashReceipt = String(fields.get("cash_receipt_no") ?? "").replace(/\D/gu, "");
    const payload = {
      ...destination, items, cust_name: buyerName, mobile: buyerMobile, pay_gbn: payment, point_used: requestedPoints, max_total: price.result.total,
      stock_policy: policy,
      postal: homeDelivery ? recipient.postal : "",
      memo: fields.get("memo"),
      delivery_memo: fields.get("delivery_memo"),
      tran_name: fields.get("tran_name"),
      cash_receipt: cashReceipt ? "Y" : "N",
      cash_receipt_no: cashReceipt,
      ispresent: gift ? "Y" : "N",
      present_receiver: gift ? recipient.name : "",
      present_mobile: gift ? recipient.mobile : "",
      consent: fields.has("consent"),
    };
    const fingerprint = JSON.stringify(payload);
    inFlight.current = true;
    setSubmitting(true);
    setSubmitError("");
    recovery.reset();
    try {
      const idempotencyKey = await beginAttempt(token, fingerprint, attempts.current.get(fingerprint) ?? operationId());
      attempts.current.set(fingerprint, idempotencyKey);
      const order = await submitSheet(token, { ...payload, idempotencyKey },recovery.progress);
      completeAttempt(token, order.key, cart);
      if (remember && homeDelivery && !gift) {
        await rememberSheetAddress(token, recipient).catch(() => {});
      } else if (!remember) {
        await forgetSheetAddress(token).catch(() => {});
      }
      window.location.assign(`/receipt/${order.key}`);
    } catch (reason) {
      setSubmitError(message(reason, "주문을 접수하지 못했습니다."));
      setPricing(undefined);
      refreshQuote((value) => value + 1);
      setSubmitting(false);
      inFlight.current = false;
      void recovery.recover();
    }
  }

  if (!sheet) return <main className="order-sheet">
    <header className="sheet-header"><p>ORDERFLOW</p><h1>상품 주문서</h1></header>
    <section className="sheet-panel">
      {loadError ? <><p role="alert">{loadError}</p><button type="button" onClick={retry}>다시 불러오기</button></> : <p role="status">주문서를 불러오는 중…</p>}
      {demo && <Link className="sheet-link" href="/order-sheet">테스트 주문서 열기</Link>}
    </section>
  </main>;

  const configuredPayments = sheet.paymentOptions;

  return <main className="order-sheet">
    <header className="sheet-header">
      <p>{sheet.shopName}</p>
      <h1>{sheet.title}</h1>
      {demo && <nav className="sheet-actions" aria-label="판매자 관리">
        <Link href="/replica/orders" prefetch={false}>테스트 매장 주문 관리</Link>
        <Link href="/market-desk" prefetch={false}>판매 상황판</Link>
      </nav>}
    </header>
    <SaleNotice sheet={sheet} phase={phase} difference={difference} />
    {loadError && <p role="alert">{loadError} <button type="button" onClick={retry}>다시 불러오기</button></p>}
    {(receipt || Boolean(Object.keys(previous).length)) && <div className="sheet-actions sheet-last">
      {Boolean(Object.keys(previous).length) && <button type="button" onClick={() => dispatch({ type: "restore" })}>지난 주문 다시 담기</button>}
      {receipt && <a className="sheet-link" href={`/receipt/${receipt}`}>최근 주문 접수증 보기</a>}
    </div>}
    {notice && <p className="sheet-payment-guide" role="status">{notice}</p>}
    {recovery.unresolved && <div className="sheet-window" role="status">{recovery.status} <button type="button" onClick={() => void recovery.recover()}>접수 여부 확인</button></div>}
    {!submitting && !recovery.unresolved && recovery.status && <p role="alert">{recovery.status}</p>}
    {sheet.notice && <section className="sheet-notice" aria-labelledby="sheet-notice">
      <h2 id="sheet-notice">공지사항</h2><p>{sheet.notice}</p>
    </section>}
    <div className="sheet-layout">
      <Catalog items={sheet.items} cart={cart} setQuantity={setQuantity} favorites={favorites} toggleFavorite={toggleFavorite} addWait={addWait} />
      <div className="sheet-side">
        {profile && !profile.authenticated && <form className="sheet-panel" onSubmit={async (event) => {
          event.preventDefault();
          const pin = String(new FormData(event.currentTarget).get("pin") ?? "");
          setProfileBusy(true);
          setProfileError("");
          try {
            setProfile(await sheetProfile(customerToken, pin));
          } catch (reason) {
            setProfileError(message(reason, "고객 인증을 완료하지 못했습니다."));
          } finally {
            setProfileBusy(false);
          }
        }}>
          <h2>고객 인증</h2>
          <label>고객 확인번호 ({profile.mobileMasked})<input name="pin" type="password" inputMode="numeric" autoComplete="off" pattern="[0-9]{4,8}" required /></label>
          <button type="submit" disabled={profileBusy}>고객 확인</button>
        </form>}
        {profileError && <p role="alert">{profileError}</p>}
        <form className="sheet-checkout" onSubmit={placeOrder}>
          <section className="sheet-panel sheet-summary" aria-labelledby="sheet-summary">
            <h2 id="sheet-summary">상품 및 가격</h2>
            {notice && <p className="sheet-payment-guide">{notice}</p>}
            {selected.length ? <ul className="sheet-cart">{selected.map((item) =>
              <li key={item.id}>
                <span>{item.name} × {cart[item.id]}{!canFulfill(item, cart[item.id]) && <small className="sheet-stock">재고 부족</small>}</span>
                <strong>{won(item.price * cart[item.id])}</strong>
                <button type="button" aria-label={`${item.name} 장바구니에서 빼기`} onClick={() => setQuantity(item.id, 0)}>×</button>
              </li>)}</ul> : <p className="sheet-secondary">선택한 상품이 여기에 표시됩니다.</p>}
            <p className="sheet-total"><span>상품 합계</span><strong>{won(subtotal)}</strong></p>
            {shortages.length > 0 && <div className="sheet-adjust">
              <p>담은 상품 중 {shortages.length}종의 재고가 부족합니다. 재고에 맞추면 수량이 줄고 품절 상품은 빠집니다.</p>
              <button type="button" onClick={() => dispatch({ type: "adjust" })}>남은 재고에 맞추기</button>
            </div>}
            <label>주문 시 재고가 부족하면<select value={policy} onChange={event => setPolicy(event.target.value)}>
              <option value="all">전체 주문 중단</option>
              <option value="available">부족한 품목을 빼고 주문</option>
              <option value="wait">가능한 상품 주문 후 나머지 대기 신청</option>
            </select></label>
            {policy === "wait" && <p className="sheet-secondary">접수할 때 수량이 충분하면 구매로 처리됩니다. 부족한 상품은 대기 신청되며 재고 확보를 보장하지 않습니다.</p>}
            <label>요청사항<textarea name="memo" maxLength={1000} rows={2} /></label>
          </section>
          <section className="sheet-panel" aria-labelledby="sheet-delivery">
            <div className="sheet-section-head"><h2 id="sheet-delivery">배송지</h2><button type="button" onClick={recallAddress}>배송지 정보 불러오기</button></div>
            {recallStatus && <p role="status">{recallStatus}</p>}
            <label>휴대폰 *<input name="mobile" type="tel" autoComplete="tel-national" placeholder="01000000000" inputMode="tel" pattern={phonePattern} title="휴대폰 번호를 입력해 주세요." required value={recipient.mobile} onChange={(event) => updateAddress("mobile", digits(event.target.value))} /></label>
            <label>이름(닉네임) *<input name="name" autoComplete="name" required maxLength={80} value={recipient.name} onChange={(event) => updateAddress("name", event.target.value)} /></label>
            <label>배송방법 *<select value={delivery} required onChange={(event) => setDelivery(event.target.value)}>
              {sheet.deliveryOptions.map((option) => <option key={option} value={option}>{deliveryNames[option] ?? option}</option>)}
            </select></label>
            {homeDelivery ? <>
              <div className="sheet-postal-row">
                <label>우편번호 *<input name="postal" autoComplete="postal-code" inputMode="numeric" maxLength={5} pattern="[0-9]{5}" required value={recipient.postal} onChange={(event) => updateAddress("postal", event.target.value.replace(/\D/gu, "").slice(0, 5))} /></label>
                {demo && <PostcodePicker onSelect={(postal, address) => {
                  setRecipient((current) => ({ ...current, postal, address }));
                  detail.current?.focus();
                }} />}
              </div>
              <label>주소 *<input name="addr" autoComplete="address-line1" required maxLength={400} value={recipient.address} onChange={(event) => updateAddress("address", event.target.value)} /></label>
              <label>상세주소 *<input ref={detail} name="addr2" autoComplete="address-line2" required maxLength={200} value={recipient.detail} onChange={(event) => updateAddress("detail", event.target.value)} /></label>
            </> : sheet.options.usePickupTime && <label>방문 예정시간 *{sheet.options.pickupTimes.length
                ? <select required value={pickupTime} onChange={(event) => setPickupTime(event.target.value)}><option value="">선택하세요</option>{sheet.options.pickupTimes.map((time) => <option key={time}>{time}</option>)}</select>
                : <input type="time" required value={pickupTime} onChange={(event) => setPickupTime(event.target.value)} />}
            </label>}
            <label>배송관련 요청사항<textarea name="delivery_memo" maxLength={1000} rows={2} /></label>
            {homeDelivery && !gift && <label className="sheet-check"><input type="checkbox" checked={remember} onChange={(event) => {
              const enabled = event.target.checked;
              setRemember(enabled);
              if (!enabled) forgetSheetAddress(token).catch(() => setRecallStatus("저장된 배송지를 바로 삭제하지 못했습니다."));
            }} /> 이 주문서의 배송지 정보를 이 브라우저에 저장</label>}
            {sheet.options.present && <>
              <label className="sheet-check"><input type="checkbox" checked={gift} onChange={(event) => setGift(event.target.checked)} /> 선물용 주문</label>
              {gift && <>
                <label>주문하시는 분 이름 *<input name="sender_name" maxLength={80} required /></label>
                <label>주문하시는 분 휴대폰 *<input type="tel" inputMode="tel" pattern={phonePattern} required value={senderMobile} onChange={(event) => setSenderMobile(digits(event.target.value))} /></label>
              </>}
            </>}
          </section>
          <section className="sheet-panel" aria-labelledby="sheet-payment">
            <h2 id="sheet-payment">결제</h2>
            <label>결제방법 *<select required value={payment} onChange={(event) => setPayment(event.target.value)}>
              <option value="">결제방법을 선택하세요</option>
              {configuredPayments.map((option) => <option key={option.value} value={option.value} disabled={option.value === "prepay" && !profile?.authenticated}>{option.label}{option.value === "prepay" && !profile?.authenticated ? " · 고객 인증 필요" : ""}</option>)}
              {demo && <option value="card" disabled>체크/신용카드(비대면) · 연동 대기</option>}
            </select></label>
            {payment === "transfer" && <><p className="sheet-payment-guide">{demo ? "테스트 접수입니다. 입금하지 마세요." : sheet.paymentGuide}</p><label>입금자명<input name="tran_name" maxLength={80} /></label></>}
            {sheet.options.cashReceipt && payment === "transfer" && <label>현금영수증 정보 (선택)<input name="cash_receipt_no" inputMode="numeric" pattern={"[0-9\\-]{10,13}"} maxLength={13} placeholder="휴대폰번호 또는 사업자번호" /><small>발행 요청 정보로만 저장됩니다.</small></label>}
            {sheet.options.pointEnabled && profile?.authenticated && <label>포인트 사용 (보유 {(profile.pointBalance ?? 0).toLocaleString("ko-KR")}점)
              <input type="number" min={0} max={Math.min(subtotal, profile.pointBalance ?? 0)} value={requestedPoints} onChange={(event) => setPoints(Math.max(0, Math.floor(Number(event.target.value) || 0)))} />
            </label>}
            {payment === "prepay" && profile?.authenticated && <p>선결제 잔액 {won(profile.prepayBalance ?? 0)}</p>}
            <label className="sheet-check"><input name="consent" type="checkbox" required /> 주문 이행에 필요한 이름, 연락처, 배송지 등의 수집·이용에 동의합니다.</label>
            {price?.error && <p role="alert">{price.error} <button type="button" onClick={() => { setPricing(undefined); refreshQuote(value => value + 1); retry(); }}>금액 다시 확인</button></p>}
            {Boolean(price?.result?.excluded?.length) && <p className="sheet-payment-guide">{policy === "wait" ? "대기 예정" : "주문 제외 예정"} · {price?.result?.excluded?.join(", ")}</p>}
            {submitError && <p role="alert">{submitError}</p>}
            <p className="sheet-total" aria-live="polite"><span>총합계금액</span><strong>{price?.result ? won(price.result.total) : "—"}</strong></p>
            {price?.result ? <p className="sheet-secondary">배송비 {won(price.result.fee)}{price.result.point_used ? ` · 포인트 ${price.result.point_used.toLocaleString("ko-KR")}점 사용` : ""}</p> :
              <p className="sheet-secondary">{priceInput && !price ? "금액을 확인하는 중…" : "상품과 결제방법을 선택하면 금액을 확인합니다."}</p>}
            {loadError && <p role="alert">{loadError}</p>}
            {submitting && <p className="sheet-payment-guide" role="status">{recovery.status || "접수 결과를 기다리고 있습니다. 이 화면을 그대로 두세요."}</p>}
            {recovery.unresolved && <p>{recovery.status} <button type="button" onClick={() => void recovery.recover()}>접수 다시 확인</button></p>}
            <button className="sheet-primary" type="submit" disabled={submitting || recovery.blocked || !price?.result || Boolean(loadError) || phase !== "open"}>
              {submitting ? "주문 접수 중…" : phase === "soon" ? "주문 시작 전" : phase === "paused" ? "판매 일시 중지" : phase === "closed" ? "주문 마감" : price?.result?.waitOnly ? "대기 신청하기" : "주문서 제출"}
            </button>
          </section>
        </form>
      </div>
    </div>
    {selected.length > 0 && <div className="sheet-cart-shortcut">
      <span>상품 합계 <strong>{won(subtotal)}</strong></span>
      <a href="#sheet-summary">주문 내역 보기</a>
    </div>}
  </main>;
}
