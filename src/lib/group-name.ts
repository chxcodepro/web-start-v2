// 分组名的规范化和比较，MCP 写入工具按名称找分组时使用，不依赖其他模块

// 去掉引号书名号、合并空白、限制长度，用作显示和保存的名称
export function normalizeGroupName(value: string) {
  return value.replace(/[「」『』《》"“”'‘’]/g, "").replace(/\s+/g, " ").trim().slice(0, 20).trim();
}

// 比较时再忽略空格和大小写：「AI 工具」和「ai工具」视为同一个分组
export function groupNameKey(value: string) {
  return normalizeGroupName(value).replace(/\s+/g, "").toLowerCase();
}
