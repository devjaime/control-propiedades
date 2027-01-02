import type { Metadata } from "next";
import { LegalCaseView } from "@/components/legal-case-view";

export const metadata: Metadata = {
  title: "Expediente legal privado | Control Propiedades",
  robots: { index: false, follow: false, noarchive: true, nocache: true },
};

export default async function LegalCasePage({ params }: { params: Promise<{ token: string }> }) {
  const { token } = await params;
  return <LegalCaseView token={token} />;
}
