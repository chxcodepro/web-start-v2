// 收藏页（书签 / GitHub Star）在前端使用的数据结构

export type BoardKind = "bookmark" | "github";

export type BoardItem = {
  id: string;
  groupId: string | null;
  title: string;
  canonicalTitle?: string;
  href: string;
  description: string;
  note: string;
  tags: string[];
  isPublic: boolean;
  iconUrl?: string | null;
  language?: string | null;
  updatedAt?: string | null;
};

export type BoardGroup = {
  id: string;
  name: string;
  isPublic: boolean;
  items: BoardItem[];
};
