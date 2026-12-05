import type { Metadata } from "next";
import "./globals.css";

export const metadata: Metadata = {
  title: "Blast Radius — Incident board",
  description:
    "One advisory. A coordinated response across every repo and owner.",
  robots: { index: false, follow: false },
};

export default function Layout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en">
      <body>{children}</body>
    </html>
  );
}
