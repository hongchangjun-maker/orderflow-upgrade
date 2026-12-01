import { notFound } from "next/navigation";
import { publicTestEnabled } from "../modules/live/test-mode";
import { SheetEntry } from "./sheet-entry";
import "./sheet.css";

export const metadata = { title: "새 주문서", robots: { index: false, follow: false } };

export default function Page() {
  if (!publicTestEnabled()) notFound();
  return <SheetEntry />;
}
