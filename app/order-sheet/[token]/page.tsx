import { notFound } from "next/navigation";
import { publicTestEnabled } from "../../modules/live/test-mode";
import { OrderSheet } from "../order-sheet";
import "../sheet.css";

export const metadata = { title: "상품 주문서", robots: { index: false, follow: false } };

export default async function Page({ params }: { params: Promise<{ token: string }> }) {
  const { token } = await params;
  if (!/^[a-f\d]{32}$/u.test(token)) notFound();
  return <OrderSheet key={token} token={token} demo={publicTestEnabled()} />;
}
