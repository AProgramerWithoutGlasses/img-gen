import { DEFAULT_OPTIONS } from "../config/models";
import type { ImageAsset, StudioData } from "../types";

// 预览用真实成图样例（public/seed 下本地文件），让信息流看到接近上线观感。
const photos = [
  { file: "/seed/photo-1.jpg", width: 900, height: 634,
    prompt: "极简护肤品产品图：白色圆柱瓶、浅灰背景、柔和侧光。保持主体完整，使用横向构图。" },
  { file: "/seed/photo-2.jpg", width: 900, height: 846,
    prompt: "抽象 3D 静物：铬金属球体与弯曲玻璃飘带，柔和渐变背景，棚拍质感。" },
  { file: "/seed/photo-3.jpg", width: 900, height: 1128,
    prompt: "咖啡馆窗边人像，午后暖光，浅景深，85mm 镜头，自然肤色。" },
  { file: "/seed/photo-4.jpg", width: 900, height: 476,
    prompt: "清晨的山谷，薄雾、松林与远山，日出逆光，电影感风光摄影。" },
];

export function createSeed(): StudioData {
  // Seed history must precede tasks created during the preview session.
  const today = new Date(Date.now() - 60000);
  const date = today.toISOString();
  const yesterday = new Date(today.getTime() - 86400000).toISOString();
  const assets: ImageAsset[] = Array.from({ length: 12 }, (_, index) => {
    const photo = photos[index % photos.length]!;
    const label = `图片 ${String(index + 1).padStart(2, "0")}`;
    return {
      id: `image-${index + 1}`,
      userId: "admin",
      name: `${label}.jpg`,
      url: photo.file,
      width: photo.width,
      height: photo.height,
      createdAt: index < 8 ? date : yesterday,
      batchId: index < 2 ? "seed-request" : "history-" + index,
      outputIndex: index,
      prompt: photo.prompt,
      options: { ...DEFAULT_OPTIONS, count: 2, ratio: `${photo.width}:${photo.height}` },
      folderIds: [
        ...(index < 6 ? ["inspiration"] : []),
        ...([0, 1, 4, 6].includes(index) ? ["poster"] : []),
      ],
    };
  });
  return {
    version: 1,
    assets,
    folders: [
      { id: "inspiration", userId: "admin", name: "项目灵感", createdAt: date },
      { id: "poster", userId: "admin", name: "海报探索", createdAt: date },
      { id: "pending", userId: "admin", name: "待整理", createdAt: date },
    ],
    generations: [
      {
        id: "seed-request",
        userId: "admin",
        username: "admin",
        prompt: photos[0]!.prompt,
        attachments: [],
        options: { ...DEFAULT_OPTIONS, count: 2 },
        status: "completed",
        imageIds: ["image-1", "image-2"],
        outputs: [0, 1].map(outputIndex => ({ outputIndex, status: "succeeded" as const, startedAt: new Date(today.getTime() - 12800).toISOString(), finishedAt: date })),
        createdAt: new Date(today.getTime() - 12800).toISOString(),
        completedAt: date,
        durationMs: 12800,
        cost: 6,
      },
      {
        id: "failed-request",
        userId: "user1",
        username: "user1",
        prompt: "一张安静的海边照片",
        attachments: [],
        options: { ...DEFAULT_OPTIONS, count: 1 },
        status: "failed",
        imageIds: [],
        outputs: [{ outputIndex: 0, status: "failed", startedAt: new Date(today.getTime() - 1000).toISOString(), finishedAt: date }],
        createdAt: new Date(today.getTime() - 1000).toISOString(),
        completedAt: date,
        cost: 0,
        error: "生成服务暂时不可用，请稍后重试。",
      },
    ],
    users: [
      {
        id: "admin",
        username: "admin",
        role: "admin",
        status: "enabled",
        balance: 991,
        createdAt: "2026-11-03T08:00:00.000Z",
      },
      {
        id: "user1",
        username: "user1",
        role: "user",
        status: "enabled",
        balance: 200,
        createdAt: "2026-11-04T08:00:00.000Z",
      },
      {
        id: "user2",
        username: "user2",
        role: "user",
        status: "disabled",
        balance: 0,
        createdAt: "2026-11-05T08:00:00.000Z",
      },
    ],
    currentUserId: "",
    prices: {
      "gpt-image-2": 2,
      "gpt-image-1.5": 2,
      "gpt-image-2.5-sunburst": 3,
      "gpt-image-2.6-sunburst": 1,
      "gpt-image-2.6-flare": 1,
      "gemini-3.1-flash-image": 1,
      "gemini-3-pro-image": 1,
    },
    priceUpdatedAt: {},
    preferences: { theme: "dark", enterToSend: false },
  };
}
