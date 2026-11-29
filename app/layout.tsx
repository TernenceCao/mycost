import type { Metadata, Viewport } from "next";
import "./style.css";

export const metadata: Metadata = {
  title: "资产账本",
  description: "管理账户、日常收支和股票交易。",
  appleWebApp: { capable: true, title: "资产账本", statusBarStyle: "default" },
};

export const viewport: Viewport = { width: "device-width", initialScale: 1, themeColor: "#101b39" };

export default function Layout({ children }: Readonly<{ children: React.ReactNode }>) {
  // Dark Reader can set its mode and scheme on the root element before React loads.
  return <html lang="zh-CN" suppressHydrationWarning><body>{children}</body></html>;
}
