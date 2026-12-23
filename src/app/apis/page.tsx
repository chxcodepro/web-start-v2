import type { Metadata } from "next";
import { redirect } from "next/navigation";
import { ApiCards } from "@/components/api-cards";
import { isAuthConfigured, requireOwner } from "@/lib/owner";

export const metadata: Metadata = { title: "API 管理", robots: { index: false, follow: false } };
export const dynamic = "force-dynamic";

export default async function ApisPage() {
  if (!isAuthConfigured() || !await requireOwner().catch(() => null)) redirect("/login?next=/apis");
  return <ApiCards />;
}
