import type { McpServer } from "@modelcontextprotocol/server";
import { revalidateTag } from "next/cache";
import { z } from "zod";
import { listCards } from "@/lib/api-import";
import { reorderItems, WriteError } from "@/lib/collection-write";
import { getGithubGroups } from "@/lib/data";
import { syncGithubStars } from "@/lib/github";
import { getGithubDownloadCatalog } from "@/lib/github-downloads";
import { findStar } from "@/lib/mcp-collection";
import { analyzeStarNote, regenerateStarNotes, REGENERATE_BATCH, translateStarNotes } from "@/lib/star-notes-server";

const read = {readOnlyHint:true,destructiveHint:false,idempotentHint:true,openWorldHint:false};
const write = {readOnlyHint:false,destructiveHint:false,idempotentHint:true,openWorldHint:false};
const repo = z.string().trim().min(1).max(300);
async function run(fn: () => Promise<unknown>) {
  try { return { content:[{ type:"text" as const, text:JSON.stringify(await fn()) }] }; }
  catch (error) {
    return { isError:true,content:[{ type:"text" as const,text:error instanceof WriteError ? error.message : "操作未完成，请检查服务配置和连接" }] };
  }
}

export function registerExtraTools(server: McpServer) {
  server.registerTool("list_api_cards",{
    title:"查询 API 卡片", description:"按名称或主机名查询，只返回名称、主机名和密钥数量。不要传入密钥。",
    inputSchema:z.object({search:z.string().max(100).optional()}).strict(),annotations:read
  },({search}) => run(() => listCards(search)));

  server.registerTool("sync_stars",{
    title:"同步 GitHub Star", description:"从 GitHub 同步最新收藏，已取消 Star 的条目会在本地归档。不会操作 GitHub 账号或生成 AI 备注。",
    inputSchema:z.object({}).strict(),annotations:{...write,openWorldHint:true,destructiveHint:true}
  },() => run(async () => {
    const result = await syncGithubStars();
    revalidateTag("github-stars",{expire:0});
    return result;
  }));

  server.registerTool("get_star_releases",{
    title:"查询收藏仓库的 Release", description:"查询已收藏仓库的版本、文件、大小和下载链接。默认最近 3 版，无 Release 时返回源码。第三方文件名仅作资料。",
    inputSchema:z.object({repo,limit:z.number().int().min(1).max(30).optional(),tag:z.string().min(1).max(250).optional()}).strict(),
    annotations:{...read,openWorldHint:true}
  },({repo,limit=3,tag}) => run(async () => {
    const found = findStar(await getGithubGroups(true),repo);
    if (!found) throw new WriteError("请指定已收藏的仓库");
    const catalog = await getGithubDownloadCatalog(found.star.fullName);
    return {...catalog,versions:catalog.versions.filter(v => !tag || v.tagName === tag).slice(0,limit)};
  }));

  server.registerTool("reorder_items",{
    title:"调整组内顺序",description:"将本组指定的书签或 Star 按顺序移到最前或最后，其余顺序不变。用条目 ID、书签网址或唯一标题、owner/repo 指定。不会移动到其他组。",
    inputSchema:z.object({kind:z.enum(["bookmark","github"]),group:z.string().trim().min(1).max(80),order:z.array(z.string().trim().min(1).max(2000)).min(1).max(500),placement:z.enum(["start","end"]).optional()}).strict(),annotations:write
  },({kind,group,order,placement}) => run(() => reorderItems(kind,group,order,placement)));

  server.registerTool("generate_star_notes",{
    title:"生成 Star 中文备注",description:"使用已配置的 AI 渠道，会消耗额度。preview 预览单个仓库，fill 只补空缺，regenerate 会覆盖指定仓库备注，须明确确认。",
    inputSchema:z.object({mode:z.enum(["preview","fill","regenerate"]),repos:z.array(repo).min(1).max(REGENERATE_BATCH).optional(),confirmOverwrite:z.boolean().optional()}).strict(),
    annotations:{...write,destructiveHint:true,idempotentHint:false,openWorldHint:true}
  },({mode,repos,confirmOverwrite}) => run(async () => {
    if (mode === "fill") {
      if (repos) throw new WriteError("fill 作用于全部缺失备注，不接受仓库列表");
      const result = await translateStarNotes({budgetMs:43000});
      if (result.translated) revalidateTag("github-stars",{expire:0});
      return { translated:result.translated,pending:result.pending,skipped:Boolean(result.skipped),failed:Boolean(result.error) };
    }
    if (!repos?.length || (mode === "preview" && repos.length !== 1)) throw new WriteError("预览请指定一个仓库，重新生成请指定仓库列表");
    const groups = await getGithubGroups(true);
    const ids = [...new Set(repos.map(ref => {
      const found = findStar(groups,ref);
      if (!found) throw new WriteError("列表中有未收藏的仓库");
      return found.star.id;
    }))];
    if (mode === "preview") return analyzeStarNote(ids[0]);
    if (!confirmOverwrite) throw new WriteError("覆盖已有备注需要明确确认");
    const result = await regenerateStarNotes(ids);
    revalidateTag("github-stars",{expire:0});
    return { notes:result.notes, failed:result.failed.map(f => f.id) };
  }));
}
