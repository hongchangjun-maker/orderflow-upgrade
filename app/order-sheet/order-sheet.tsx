"use client";

import { useEffect, useRef, useState, type FormEvent } from "react";
import Link from "next/link";
import { operationId } from "../modules/live-client/client";
import { getQuote, getSheet, sheetProfile, submitSheet, type Profile, type Quote, type Sheet } from "../modules/live-client/order-sheet";
import { forgetSheetAddress, recallSheetAddress, rememberSheetAddress, type Address } from "../modules/live-client/sheet-address";
import { Catalog, won } from "./catalog";
import { PostcodePicker } from "./postcode-picker";

const emptyAddress: Address = { name: "", mobile: "", postal: "", address: "", detail: "" };
const deliveryNames: Record<string, string> = { direct: "배달", pickup: "방문 수령", parcel: "택배" };
const phonePattern = "01[016789][0-9]{7,8}";
const digits = (value: string) => value.replace(/\D/gu, "").slice(0, 11);
const message = (reason: unknown, fallback: string) => reason instanceof Error ? reason.message : fallback;

export function OrderSheet({ token, demo }: { token: string; demo: boolean }) {
  const [sheet, setSheet] = useState<Sheet | null>(null);
  const [loadError, setLoadError] = useState("");
  const [catalogNotice, setCatalogNotice] = useState("");
  const [reload, setReload] = useState(0);
  const [cart, setCart] = useState<Record<number, number>>({});
  const [recipient, setRecipient] = useState<Address>(emptyAddress);
  const [remember, setRemember] = useState(false);
  const [recallStatus, setRecallStatus] = useState("");
  const [delivery, setDelivery] = useState("");
  const [payment, setPayment] = useState("");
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
  const inFlight = useRef(false);
  const attempts = useRef(new Map<string, string>());
  const detail = useRef<HTMLInputElement>(null);

  function updateAddress(key: keyof Address, value: string) {
    setRecipient((current) => ({ ...current, [key]: value }));
  }

  useEffect(() => {
    const controller = new AbortController();
    let previous = "";
    let loading = false;
    async function refresh() {
      if (loading || document.hidden || inFlight.current) return;
      loading = true;
      try {
        const result = await getSheet(token, controller.signal);
        if (controller.signal.aborted) return;
        const snapshot = JSON.stringify(result);
        setLoadError("");
        if (snapshot === previous) return;
        if (previous) {
          setCatalogNotice("매장 정보가 변경되었습니다. 상품 수량과 결제 금액을 확인해 주세요.");
          setCart(current => {
            const next: Record<number, number> = {};
            for (const item of result.items) {
              const quantity = Math.min(current[item.id] ?? 0, item.stock, item.maxQty || 999);
              if (quantity > 0 && quantity >= item.minQty) next[item.id] = quantity;
            }
            return next;
          });
          setPayment(current => result.paymentOptions.some(option => option.value === current) ? current : "");
          setPricing(undefined);
          refreshQuote(value => value + 1);
        }
        previous = snapshot;
        setSheet(result);
        setDelivery(current => result.deliveryOptions.includes(current) ? current : result.deliveryOptions[0] ?? "");
      } catch (reason) {
        if (!controller.signal.aborted) setLoadError(message(reason, "주문서를 불러오지 못했습니다."));
      } finally {
        loading = false;
      }
    }
    void refresh();
    document.addEventListener("visibilitychange", refresh);
    const timer = setInterval(refresh, 30000);
    return () => {
      controller.abort();
      clearInterval(timer);
      document.removeEventListener("visibilitychange", refresh);
    };
  }, [token, reload]);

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
  const priceInput = sheet && items.length && payment && delivery ? JSON.stringify({
    items, ...destination, pay_gbn: payment, point_used: requestedPoints,
    mobile: new RegExp(`^${phonePattern}$`, "u").test(buyerMobile) ? buyerMobile : undefined,
  }) : "";

  useEffect(() => {
    if (!priceInput) return;
    const controller = new AbortController();
    const timer = setTimeout(() => {
      getQuote(token, JSON.parse(priceInput), controller.signal).then((result) => {
        if (!controller.signal.aborted) setPricing({ input: priceInput, result });
      }).catch((reason) => {
        if (!controller.signal.aborted) setPricing({ input: priceInput, error: message(reason, "주문 금액을 확인하지 못했습니다.") });
      });
    }, 250);
    return () => { clearTimeout(timer); controller.abort(); };
  }, [token, priceInput, quoteRefresh]);

  const price = priceInput && pricing?.input === priceInput ? pricing : undefined;

  async function placeOrder(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (inFlight.current || !price?.result || loadError) return;
    const fields = new FormData(event.currentTarget);
    const buyerName = gift ? String(fields.get("sender_name") ?? "") : recipient.name;
    const cashReceipt = String(fields.get("cash_receipt_no") ?? "").replace(/\D/gu, "");
    const payload = {
      ...destination, items, cust_name: buyerName, mobile: buyerMobile, pay_gbn: payment, point_used: requestedPoints, max_total: price.result.total,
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
    const idempotencyKey = attempts.current.get(fingerprint) ?? operationId();
    attempts.current.set(fingerprint, idempotencyKey);
    inFlight.current = true;
    setSubmitting(true);
    setSubmitError("");
    try {
      const order = await submitSheet(token, { ...payload, idempotencyKey });
      if (!/^[a-f\d-]{36}$/u.test(order.key)) throw new Error("주문 확인 링크를 읽지 못했습니다.");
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
    }
  }

  if (!sheet) return <main className="order-sheet">
    <header className="sheet-header"><p>ORDERFLOW</p><h1>상품 주문서</h1></header>
    <section className="sheet-panel">
      {loadError ? <><p role="alert">{loadError}</p><button type="button" onClick={() => { setLoadError(""); setReload((value) => value + 1); }}>다시 불러오기</button></> : <p role="status">주문서를 불러오는 중…</p>}
      {demo && <Link className="sheet-link" href="/order-sheet">테스트 주문서 열기</Link>}
    </section>
  </main>;

  const configuredPayments = sheet.paymentOptions;

  return <main className="order-sheet">
    <header className="sheet-header">
      <p>{sheet.shopName}</p>
      <h1>{sheet.title}</h1>
      {demo && <Link href="/replica/orders" prefetch={false}>테스트 매장 주문 관리</Link>}
    </header>
    {loadError && <p role="alert">{loadError}</p>}
    {catalogNotice && <p role="status">{catalogNotice}</p>}
    {sheet.notice && <section className="sheet-notice" aria-labelledby="sheet-notice">
      <h2 id="sheet-notice">공지사항</h2><p>{sheet.notice}</p>
    </section>}
    <div className="sheet-layout">
      <Catalog items={sheet.items} cart={cart} setQuantity={(id, quantity) => setCart((current) => ({ ...current, [id]: quantity }))} />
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
            {selected.length ? <ul className="sheet-cart">{selected.map((item) =>
              <li key={item.id}><span>{item.name} × {cart[item.id]}</span><strong>{won(item.price * cart[item.id])}</strong></li>)}</ul> : <p className="sheet-secondary">선택한 상품이 여기에 표시됩니다.</p>}
            <p className="sheet-total"><span>상품 합계</span><strong>{won(subtotal)}</strong></p>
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
            {price?.error && <p role="alert">{price.error}</p>}
            {submitError && <p role="alert">{submitError}</p>}
            <p className="sheet-total" aria-live="polite"><span>총합계금액</span><strong>{price?.result ? won(price.result.total) : "—"}</strong></p>
            {price?.result ? <p className="sheet-secondary">배송비 {won(price.result.fee)}{price.result.point_used ? ` · 포인트 ${price.result.point_used.toLocaleString("ko-KR")}점 사용` : ""}</p> :
              <p className="sheet-secondary">{priceInput && !price ? "금액을 확인하는 중…" : "상품과 결제방법을 선택하면 금액을 확인합니다."}</p>}
            {loadError && <p role="alert">{loadError}</p>}
            <button className="sheet-primary" type="submit" disabled={submitting || !price?.result || Boolean(loadError)}>{submitting ? "주문 접수 중…" : "주문서 제출"}</button>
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
