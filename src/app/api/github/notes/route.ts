import { revalidateTag } from "next/cache";
import { NextResponse } from "next/server";
import { z } from "zod";
import { AiRequestError } from "@/lib/ai";
import { requireOwner } from "@/lib/owner";
import { NoteError, REGENERATE_BATCH, regenerateStarNotes, translateStarNotes } from "@/lib/star-notes-server";

export const runtime = "nodejs";
// 每次最多处理约 45 秒；还有剩余时前端会接着请求
export const maxDuration = 60;

const bodySchema = z.object({ ids: z.array(z.string().uuid()).min(1).max(REGENERATE_BATCH).optional() });

// 不带 ids：补全还没有备注的项目（手动同步后、「AI 备注」按钮没勾选时）
// 带 ids：给这几个项目重新生成备注，覆盖原来的（「AI 备注」按钮勾选了项目时，前端分批发）
export async function POST(request: Request) {
  try {
    await requireOwner();
    const text = await request.text();
    const { ids } = bodySchema.parse(text ? JSON.parse(text) : {});
    if (ids) {
      const result = await regenerateStarNotes(ids);
      if (Object.keys(result.notes).length) revalidateTag("github-stars", "max");
      return NextResponse.json(result);
    }
    const result = await translateStarNotes({ budgetMs: 45_000 });
    if (result.translated) revalidateTag("github-stars", "max");
    return NextResponse.json(result);
  } catch (error) {
    if (error instanceof Error && error.message === "UNAUTHORIZED") return NextResponse.json({ error: "请先登录" }, { status: 401 });
    if (error instanceof z.ZodError || error instanceof SyntaxError) return NextResponse.json({ error: "请求参数不正确" }, { status: 400 });
    if (error instanceof NoteError) return NextResponse.json({ error: error.message }, { status: error.status });
    if (error instanceof AiRequestError) return NextResponse.json({ error: error.message }, { status: error.status });
    console.error("[github-notes]", error);
    return NextResponse.json({ error: "生成备注失败，请稍后重试" }, { status: 500 });
  }
}
