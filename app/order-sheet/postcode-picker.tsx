"use client";

import { useEffect, useRef, useState } from "react";

const lookupOrigin = "https://orderflow-korea-postcode-staging.hhongcjun.workers.dev";

export function PostcodePicker({ onSelect }: { onSelect: (postal: string, address: string) => void }) {
  const [open, setOpen] = useState(false);
  const iframe = useRef<HTMLIFrameElement>(null);
  useEffect(() => {
    if (!open) return;
    function receive(event: MessageEvent) {
      if (event.source !== iframe.current?.contentWindow || event.origin !== lookupOrigin) return;
      const result = event.data;
      if (result?.type !== "orderflow-postcode" ||
          typeof result.postal !== "string" || !/^\d{5}$/u.test(result.postal) ||
          typeof result.address !== "string" || !result.address || result.address.length > 400) return;
      onSelect(result.postal, result.address);
      setOpen(false);
    }
    window.addEventListener("message", receive);
    return () => window.removeEventListener("message", receive);
  }, [open, onSelect]);

  return <div className="sheet-postcode">
    <button type="button" aria-expanded={open} onClick={() => setOpen(!open)}>{open ? "우편번호 검색 닫기" : "우편번호 찾기"}</button>
    {open && <iframe title="우편번호 검색" ref={iframe} src={lookupOrigin} sandbox="allow-scripts allow-forms allow-same-origin" referrerPolicy="no-referrer" />}
  </div>;
}
