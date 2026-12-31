import { useEffect, useRef, useState } from "react";
import { DEFAULT_OPTIONS, normalizeOptions } from "../../config/models";
import { MAX_ATTACHMENTS } from "../../config/attachments";
import { readImageFile } from "../../lib/images";
import { useStudio } from "../../state/StudioContext";
import type { Attachment, Generation, GenerationOptions, ImageAsset, Notify } from "../../types";
import type { DialogAttachmentItem } from "./DialogAttachments";

export type PromptComposerMode = "create" | "edit";

const countPreferenceKey = (userId: string) => `imggen-generation-count:${userId}`;

function rememberedCount(userId: string): number {
  try {
    const count = Number(localStorage.getItem(countPreferenceKey(userId)));
    return Number.isInteger(count) && count >= 1 && count <= 4 ? count : 1;
  } catch { return 1; }
}
function fileSourceKey(file: File): string {
  return JSON.stringify([file.name, file.size, file.lastModified, file.type]);
}
function isReadyAttachment(item: DialogAttachmentItem): item is DialogAttachmentItem & Attachment {
  return item.status !== "uploading" && item.status !== "failed" &&
    typeof item.url === "string" && typeof item.width === "number" && typeof item.height === "number";
}

interface Config {
  mode: PromptComposerMode;
  /** 修改模式下固定作为底图的那张图，不进附件条也不可移除。 */
  baseImage?: ImageAsset;
  notify: Notify;
  /** 变化时清空草稿与附件，例如详情里切换到另一张图。 */
  resetKey?: string;
  onAccepted?: (job: Generation) => void;
}

// 主页与图片详情共用同一个输入条，只有提交语义不同：新建一轮，或以眼前这张图为底图改一张。
export function usePromptComposer({ mode, baseImage, notify, resetKey, onAccepted }: Config) {
  const { data, currentUser, actions } = useStudio();
  const editing = mode === "edit";
  const freshOptions = (): GenerationOptions => editing && baseImage
    ? normalizeOptions({ ...baseImage.options, count: 1 })
    : { ...DEFAULT_OPTIONS, count: rememberedCount(currentUser.id) };
  const [prompt, setPrompt] = useState("");
  const [options, setOptions] = useState<GenerationOptions>(freshOptions);
  const [attachmentItems, setAttachmentItems] = useState<DialogAttachmentItem[]>([]);
  const [baseAttachmentIds, setBaseAttachmentIds] = useState<string[]>([]);
  const [uploading, setUploading] = useState(false);
  const [saving, setSaving] = useState(false);
  const baseAttachmentIdsRef = useRef<string[]>([]);
  const attachmentItemsRef = useRef(attachmentItems);
  attachmentItemsRef.current = attachmentItems;
  const attachmentSources = useRef(new Map<string, string>());
  const removedUploads = useRef(new Set<string>());
  const uploadLock = useRef(false);

  const updateBaseAttachmentIds = (ids: string[]) => {
    baseAttachmentIdsRef.current = ids;
    setBaseAttachmentIds(ids);
  };

  useEffect(() => {
    setPrompt("");
    setOptions(freshOptions());
    attachmentSources.current.clear();
    attachmentItemsRef.current = [];
    setAttachmentItems([]);
    updateBaseAttachmentIds([]);
  }, [resetKey]);

  useEffect(() => {
    if (editing) return;
    try { localStorage.setItem(countPreferenceKey(currentUser.id), String(options.count)); }
    catch { /* 浏览器存储不可用时仍保留本次选择。 */ }
  }, [editing, currentUser.id, options.count]);

  const attachments = attachmentItems.filter(isReadyAttachment);
  const incompleteAttachments = attachmentItems.some(item => !isReadyAttachment(item));
  const capacity = MAX_ATTACHMENTS - attachmentItems.length - (editing && baseImage ? 1 : 0);
  const atAttachmentLimit = capacity <= 0;
  const count = options.count;
  const cost = data.prices[options.modelId] * count;
  const quoteReady = Number.isFinite(cost) && cost >= 0;
  const insufficientCredits = quoteReady && cost > currentUser.balance;
  const costLabel = quoteReady ? cost.toLocaleString("zh-CN") : "…";
  const generationHint = uploading ? "参考图上传中，请稍候。"
    : incompleteAttachments ? "请先移除上传失败的参考图。"
    : !quoteReady ? "正在获取报价…"
    : insufficientCredits ? "积分不足，请调整张数或联系管理员。"
    : editing ? "根据这张图生成新图片" : "开始生成图片";

  const updateOption = (patch: Partial<GenerationOptions>) =>
    setOptions(previous => normalizeOptions({ ...previous, ...patch }));
  const addAttachment = (image: Attachment) => {
    if (attachmentItemsRef.current.some(item => item.id === image.id)) return;
    if (editing && baseImage?.id === image.id) return;
    if (attachmentItemsRef.current.length + (editing && baseImage ? 1 : 0) >= MAX_ATTACHMENTS) {
      notify("最多添加 6 张图片");
      return;
    }
    const next = [...attachmentItemsRef.current, { ...image, status: "ready" as const }];
    attachmentItemsRef.current = next;
    setAttachmentItems(next);
  };
  // 从结果区把图片设为基础图：基础图排在前面，其余图片继续作为参考图。
  const continueEditing = (images: ImageAsset[]) => {
    if (editing) return false;
    const incoming = [...new Map(images.filter(image => !image.trashedAt).map(image => [image.id, image])).values()];
    if (!incoming.length) return false;
    const current = attachmentItemsRef.current;
    const itemsById = new Map(current.map(item => [item.id, item]));
    const nextBaseIds = baseAttachmentIdsRef.current.filter(id => itemsById.has(id));
    for (const image of incoming) {
      if (!nextBaseIds.includes(image.id)) nextBaseIds.push(image.id);
      itemsById.set(image.id, { ...image, status: "ready" });
    }
    if (itemsById.size > MAX_ATTACHMENTS) {
      notify(`最多添加 ${MAX_ATTACHMENTS} 张图片，请先移除一张参考图。`);
      return false;
    }
    const bases = new Set(nextBaseIds);
    const next = [
      ...nextBaseIds.map(id => itemsById.get(id)!),
      ...current.filter(item => !bases.has(item.id)),
    ];
    attachmentItemsRef.current = next;
    setAttachmentItems(next);
    updateBaseAttachmentIds(nextBaseIds);
    notify("已设为基础图，输入你想修改的内容。", undefined, { durationMs: 2000, dismissible: false });
    return true;
  };
  const removeAttachment = (id: string) => {
    attachmentSources.current.delete(id);
    updateBaseAttachmentIds(baseAttachmentIdsRef.current.filter(baseId => baseId !== id));
    if (attachmentItemsRef.current.some(item => item.id === id && item.status === "uploading")) {
      removedUploads.current.add(id);
    }
    const next = attachmentItemsRef.current.filter(item => item.id !== id);
    attachmentItemsRef.current = next;
    setAttachmentItems(next);
  };
  const removeIds = (ids: string[]) => {
    const keep = attachmentItemsRef.current.filter(item => !ids.includes(item.id));
    attachmentItemsRef.current = keep;
    setAttachmentItems(keep);
    updateBaseAttachmentIds(baseAttachmentIdsRef.current.filter(id => !ids.includes(id)));
  };
  // 失败一轮“重新编辑”：回填提示词、参数与参考图，但保留当前张数选择。
  const restore = (payload: { prompt: string; options: GenerationOptions; attachments: Attachment[] }) => {
    setPrompt(payload.prompt);
    setOptions(previous => normalizeOptions({ ...payload.options, count: previous.count }));
    attachmentSources.current.clear();
    const items = payload.attachments.map(item => ({ ...item, status: "ready" as const }));
    attachmentItemsRef.current = items;
    setAttachmentItems(items);
    updateBaseAttachmentIds([]);
  };

  async function upload(files: FileList | null) {
    if (!files?.length || saving || uploadLock.current) return;
    const selected = Array.from(files);
    const ready = attachmentItemsRef.current.filter(item => item.status !== "failed")
      .map(item => attachmentSources.current.get(item.id)).filter((source): source is string => !!source);
    const sources = new Set(ready);
    const failedSources = new Map(attachmentItemsRef.current.filter(item => item.status === "failed")
      .map(item => [attachmentSources.current.get(item.id), item.id]));
    let room = MAX_ATTACHMENTS - attachmentItemsRef.current.length - (editing && baseImage ? 1 : 0);
    let duplicates = false;
    let overLimit = false;
    const pending: { file: File; id: string; source: string; retry: boolean }[] = [];
    for (const file of selected) {
      const source = fileSourceKey(file);
      if (sources.has(source)) {
        duplicates = true;
        continue;
      }
      const failedId = failedSources.get(source);
      if (!failedId && room <= 0) {
        overLimit = true;
        continue;
      }
      sources.add(source);
      if (!failedId) room--;
      pending.push({ file, id: failedId ?? crypto.randomUUID(), source, retry: !!failedId });
    }
    if (overLimit) notify("最多添加 6 张图片");
    else if (duplicates) notify("已忽略重复图片");
    if (!pending.length) return;
    uploadLock.current = true;
    setUploading(true);
    for (const { id, source } of pending) attachmentSources.current.set(id, source);
    const retryIds = new Set(pending.filter(item => item.retry).map(item => item.id));
    setAttachmentItems(previous => {
      const next = [
        ...previous.map(item => retryIds.has(item.id)
          ? { ...item, status: "uploading" as const, error: undefined } : item),
        ...pending.filter(item => !item.retry).map(({ file, id }) => ({
          id, name: file.name, status: "uploading" as const,
        })),
      ];
      attachmentItemsRef.current = next;
      return next;
    });
    try {
      for (const { file, id, source } of pending) {
        if (removedUploads.current.delete(id)) continue;
        try {
          const image = await readImageFile(file);
          if (removedUploads.current.has(id)) continue;
          attachmentSources.current.delete(id);
          attachmentSources.current.set(image.id, source);
          setAttachmentItems(previous => {
            const next = previous.map(item => item.id === id ? { ...image, status: "ready" as const } : item);
            attachmentItemsRef.current = next;
            return next;
          });
        } catch (error) {
          const message = error instanceof Error ? error.message : "上传失败";
          setAttachmentItems(previous => {
            const next = previous.map(item => item.id === id ? { ...item, status: "failed" as const, error: message } : item);
            attachmentItemsRef.current = next;
            return next;
          });
          if (!removedUploads.current.has(id)) notify(message);
        } finally {
          removedUploads.current.delete(id);
        }
      }
    } finally {
      uploadLock.current = false;
      setUploading(false);
    }
  }

  async function submit() {
    const text = prompt.trim();
    if (saving || uploading || incompleteAttachments || !quoteReady || insufficientCredits || !text) return;
    if (editing && (!baseImage || baseImage.trashedAt)) return;
    setSaving(true);
    try {
      // 修改模式：眼前这张图固定作为第一张底图，其余附件作为参考图。
      const payload = editing && baseImage ? [baseImage, ...attachments] : attachments;
      const requestOptions = normalizeOptions(options, payload.length > 0);
      const accepted = await actions.generate(text, payload, requestOptions, job => onAccepted?.(job));
      onAccepted?.(accepted);
      setPrompt("");
      attachmentSources.current.clear();
      attachmentItemsRef.current = [];
      setAttachmentItems([]);
      updateBaseAttachmentIds([]);
    } catch (error) {
      notify(error instanceof Error ? error.message : "生成失败，请重试");
    } finally {
      setSaving(false);
    }
  }

  return {
    mode, editing,
    prompt, setPrompt,
    options, setOptions, updateOption,
    attachments, attachmentItems, baseIds: baseAttachmentIds,
    uploading, saving, atAttachmentLimit, incompleteAttachments,
    cost, costLabel, quoteReady, insufficientCredits, generationHint,
    addAttachment, continueEditing, upload, removeAttachment, removeIds, restore, submit,
  };
}

export type PromptComposerApi = ReturnType<typeof usePromptComposer>;
