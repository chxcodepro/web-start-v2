import { Github, LogIn } from "lucide-react";
import { signIn } from "@/auth";
import { isAuthConfigured, requireOwner } from "@/lib/owner";
import { redirect } from "next/navigation";

export default async function LoginPage({ searchParams }: { searchParams: Promise<{ next?: string }> }) {
  const ready = isAuthConfigured();
  const destination = (await searchParams).next === "/apis" ? "/apis" : "/";
  if (ready && await requireOwner().catch(() => null)) redirect(destination);
  return <main className="page-shell auth-page">
    <section className={`auth-card glass ${destination === "/apis" ? "api-login" : ""}`}>
      <span className="auth-icon"><Github size={28} /></span>
      {destination === "/" && <p className="eyebrow">Owner access</p>}
      <h1>{destination === "/apis" ? "登录后查看 API" : "登录后管理收藏"}</h1>
      {destination === "/" && <p>访客无需登录即可浏览。管理入口只允许配置的 GitHub 账号进入。</p>}
      {ready ? <form action={async () => { "use server"; await signIn("github", { redirectTo: destination }); }}><button className="primary-button wide-button" type="submit"><LogIn size={18} />使用 GitHub 登录</button></form> : <div className="config-notice">演示模式尚未配置 GitHub OAuth。请先按 README 设置环境变量。</div>}
    </section>
  </main>;
}
