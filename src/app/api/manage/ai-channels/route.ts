import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { AiRequestError } from "@/lib/ai";
import { ChannelError, REASONING_EFFORTS, activateChannel, createChannel, deleteChannel, listChannels, testChannel, updateChannel } from "@/lib/ai-channels";
import { requireOwner } from "@/lib/owner";

export const runtime = "nodejs";
// 测试连接要等 AI 回复
export const maxDuration = 30;

// 网页上的 AI 渠道设置，只有管理员能用；返回的数据里不含密钥，只有末尾几位
const channelFields = {
  name: z.string().trim().min(1).max(40),
  provider: z.enum(["auto", "deepseek", "openai", "anthropic", "gemini", "compatible"]),
  baseUrl: z.string().trim().min(1).max(500),
  apiKey: z.string().max(500).optional(),
  model: z.string().max(120).optional(),
  reasoningEffort: z.enum(REASONING_EFFORTS).optional()
};

const postSchema = z.discriminatedUnion("action", [
  z.object({ action: z.literal("create"), ...channelFields }),
  z.object({ action: z.literal("test"), id: z.string().uuid().optional(), ...channelFields }),
  z.object({ action: z.literal("activate"), id: z.string().uuid().nullable() })
]);
const patchSchema = z.object({ id: z.string().uuid(), ...channelFields });
const deleteSchema = z.object({ id: z.string().uuid() });

function fail(error: unknown, scope: string) {
  if (error instanceof Error && error.message === "UNAUTHORIZED") return NextResponse.json({ error: "请先登录" }, { status: 401 });
  if (error instanceof z.ZodError) return NextResponse.json({ error: "填写的内容不正确" }, { status: 400 });
  if (error instanceof ChannelError) return NextResponse.json({ error: error.message }, { status: error.status });
  if (error instanceof AiRequestError) return NextResponse.json({ error: error.message }, { status: error.status });
  console.error(`[ai-channels] ${scope}`, error);
  return NextResponse.json({ error: "操作失败，请稍后重试" }, { status: 500 });
}

export async function GET() {
  try {
    await requireOwner();
    return NextResponse.json(await listChannels());
  } catch (error) {
    return fail(error, "读取失败");
  }
}

export async function POST(request: NextRequest) {
  try {
    await requireOwner();
    const body = postSchema.parse(await request.json());
    if (body.action === "test") return NextResponse.json(await testChannel(body));
    if (body.action === "create") await createChannel(body);
    else await activateChannel(body.id);
    return NextResponse.json(await listChannels());
  } catch (error) {
    return fail(error, "保存失败");
  }
}

export async function PATCH(request: NextRequest) {
  try {
    await requireOwner();
    const { id, ...input } = patchSchema.parse(await request.json());
    await updateChannel(id, input);
    return NextResponse.json(await listChannels());
  } catch (error) {
    return fail(error, "保存失败");
  }
}

export async function DELETE(request: NextRequest) {
  try {
    await requireOwner();
    await deleteChannel(deleteSchema.parse(await request.json()).id);
    return NextResponse.json(await listChannels());
  } catch (error) {
    return fail(error, "删除失败");
  }
}
