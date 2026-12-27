import type {Metadata} from "next";
import { MarketDesk } from "./desk";
import "./desk.css";

export const metadata: Metadata = {title: "판매 상황판", robots: {index: false, follow: false}};

export default function Page() {
  return <MarketDesk />;
}
