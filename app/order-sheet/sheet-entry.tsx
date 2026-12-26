"use client";

import { useState, useSyncExternalStore } from "react";
import { openTestOrderSheet } from "../modules/live-client/order-sheet";

const subscribeToHydration = () => () => {};

export function SheetEntry() {
  const ready = useSyncExternalStore(subscribeToHydration, () => true, () => false);
  const [state, setState] = useState("");
  const [busy, setBusy] = useState(false);
  return <main className="order-sheet sheet-entry">
    <header className="sheet-header">
      <p>ORDERFLOW</p>
      <h1>식품 주문서</h1>
      <p>7개 카테고리 · 83개 상품 · 배달</p>
      <p>테스트 상품을 주문하고 OrderFlow 관리 화면에서 접수 결과를 확인하세요.</p>
    </header>
    <section className="sheet-panel">
      <p>브라우저별 테스트 매장을 사용합니다. 가상의 이름, 연락처, 배송지를 입력하세요.</p>
      <button className="sheet-primary" type="button" disabled={!ready || busy} onClick={async () => {
        setBusy(true);
        setState("");
        try {
          window.location.assign(await openTestOrderSheet());
        } catch (error) {
          setState(error instanceof Error ? error.message : "테스트 주문서를 준비하지 못했습니다.");
          setBusy(false);
        }
      }}>{busy ? "테스트 매장 준비 중…" : "테스트 주문서 열기"}</button>
      {state && <p role="alert">{state}</p>}
    </section>
  </main>;
}
