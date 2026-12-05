import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { Icon } from "../../components/Icon";
import { DEFAULT_OPTIONS, MODELS, normalizeOptions } from "../../config/models";
import { MAX_ATTACHMENTS, MAX_BASE_IMAGES } from "../../config/attachments";
import { readImageFile } from "../../lib/images";
import { useStudio } from "../../state/StudioContext";
import DialogAttachments, { type DialogAttachmentItem } from "./DialogAttachments";
import { DialogArrow, DialogButton, DialogCoins, DialogSelect } from "./DialogControls";
import ResultStage from "./ResultStage";
import type {
  Attachment,
  Generation,
  GenerationOptions,
  ImageAsset,
  Notify,
  PreviewImage,
} from "../../types";

const dialogModelNames: Record<string, string> = {
  "gpt-image-2": "GPT Image 2",
  "gpt-image-1.5": "GPT Image 1.5",
  "gpt-image-2.5-sunburst": "GPT Image 2.5S",
  "gemini-3.1-flash-image": "Gemini Image 3.1F",
  "gemini-3-pro-image": "Gemini Image 3Pro",
};
const imageDragType = "application/x-img-gen-image-id";
const countPreferenceKey = (userId: string) => `imggen-generation-count:${userId}`;
const sessionTurnsKey = (userId: string) => `imggen-session-turns:${userId}`;
const sessionTurnLimit = 20;
function readSessionTurns(userId: string): string[] {
  try {
    const stored = JSON.parse(localStorage.getItem(sessionTurnsKey(userId)) ?? "[]");
    return Array.isArray(stored) ? stored.filter((id): id is string => typeof id === "string") : [];
  } catch { return []; }
}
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

interface Props {
  active: boolean;
  onPreview: PreviewImage;
  onFolder: (imageIds: string[]) => void;
  notify: Notify;
  pendingAttachments: ImageAsset[] | null;
  onAttachmentHandled: () => void;
}
export default function CreationPage({
  active,
  onPreview,
  onFolder,
  notify,
  pendingAttachments,
  onAttachmentHandled,
}: Props) {
  const { data, currentUser, actions } = useStudio();
  const [prompt, setPrompt] = useState("");
  const [attachmentItems, setAttachmentItems] = useState<DialogAttachmentItem[]>([]);
  const [baseAttachmentIds, setBaseAttachmentIds] = useState<string[]>([]);
  const baseAttachmentIdsRef = useRef<string[]>([]);
  const updateBaseAttachmentIds = (ids: string[]) => {
    baseAttachmentIdsRef.current = ids;
    setBaseAttachmentIds(ids);
  };
  const [sessionIds, setSessionIds] = useState<string[]>(() => readSessionTurns(currentUser.id));
  const [options, setOptions] = useState<GenerationOptions>(() => ({
    ...DEFAULT_OPTIONS, count: rememberedCount(currentUser.id),
  }));
  const [uploading, setUploading] = useState(false);
  const [sending, setSending] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const deleteLock = useRef(false);
  const [openMenu, setOpenMenu] = useState<string | null>(null);
  const fileInput = useRef<HTMLInputElement>(null);
  const promptInput = useRef<HTMLTextAreaElement>(null);
  const uploadLock = useRef(false);
  const removedUploads = useRef(new Set<string>());
  const attachmentSources = useRef(new Map<string, string>());
  const attachmentItemsRef = useRef(attachmentItems);
  attachmentItemsRef.current = attachmentItems;
  const composing = useRef(false);
  const lastAttachment = useRef("");
  const model = MODELS.find((m) => m.id === options.modelId)!;
  const attachments = attachmentItems.filter(isReadyAttachment);
  const editing = attachmentItems.length > 0;
  const incompleteAttachments = attachmentItems.some(item => !isReadyAttachment(item));
  useEffect(() => {
    try { localStorage.setItem(countPreferenceKey(currentUser.id), String(options.count)); }
    catch { /* The current choice still works when browser storage is unavailable. */ }
  }, [currentUser.id, options.count]);
  useEffect(() => {
    setOptions(previous => normalizeOptions(previous, editing));
  }, [editing]);
  useEffect(() => {
    if (!active) setOpenMenu(null);
  }, [active]);
  useLayoutEffect(() => {
    const input = promptInput.current;
    if (!input || !active) return;
    const resize = () => {
      if (!input.clientWidth) return;
      const lineHeight = Number.parseFloat(getComputedStyle(input).lineHeight);
      if (!Number.isFinite(lineHeight) || lineHeight <= 0) return;
      const minHeight = lineHeight * 2;
      const maxHeight = lineHeight * 8;
      input.style.overflowY = "hidden";
      input.style.height = `${minHeight}px`;
      const height = Math.max(minHeight, Math.min(maxHeight, Math.ceil(input.scrollHeight / lineHeight) * lineHeight));
      input.style.height = `${height}px`;
      input.style.overflowY = input.scrollHeight > maxHeight ? "auto" : "hidden";
    };
    resize();
    let resizeFrame = 0;
    let previousWidth = input.clientWidth;
    const observer = new ResizeObserver(([entry]) => {
      const width = entry.contentRect.width;
      if (width <= 0 || Math.abs(width - previousWidth) < .1) return;
      previousWidth = width;
      cancelAnimationFrame(resizeFrame);
      resizeFrame = requestAnimationFrame(resize);
    });
    observer.observe(input.parentElement!);
    return () => { observer.disconnect(); cancelAnimationFrame(resizeFrame); };
  }, [prompt, active]);
  const history = data.generations.filter((j) => j.userId === currentUser.id);
  const latest = history.reduce<Generation | undefined>((previous, next) =>
    !previous || Date.parse(next.createdAt) >= Date.parse(previous.createdAt) ? next : previous, undefined);
  // 会话流保留本次浏览的轮次顺序；刷新后回落到最近一轮，历史仍以图库为准。
  const sessionTurns = sessionIds
    .map(id => history.find(job => job.id === id))
    .filter((job): job is Generation => !!job);
  useEffect(() => {
    if (!sessionTurns.length && latest) setSessionIds([latest.id]);
  }, [latest?.id, sessionTurns.length]);
  useEffect(() => {
    try { localStorage.setItem(sessionTurnsKey(currentUser.id), JSON.stringify(sessionIds)); }
    catch { /* 浏览器存储不可用时仅保留本次浏览。 */ }
  }, [currentUser.id, sessionIds]);
  // 新轮追加在会话流末尾，滚到可见位置；首屏不滚动。
  const conversation = useRef<HTMLDivElement>(null);
  const turnCount = useRef(0);
  useEffect(() => {
    if (turnCount.current > 0 && sessionTurns.length > turnCount.current) {
      const behavior = "auto";
      const scroll = () => conversation.current?.scrollTo({ top: conversation.current.scrollHeight, behavior });
      scroll();
      // 新回合的图片区在布局测量后才撑开高度，稍后再对齐一次底部。
      const frame = requestAnimationFrame(scroll);
      const timer = window.setTimeout(scroll, 180);
      turnCount.current = sessionTurns.length;
      return () => { cancelAnimationFrame(frame); window.clearTimeout(timer); };
    }
    turnCount.current = sessionTurns.length;
  }, [sessionTurns.length]);

  // 图片和结果区高度是异步撑开的：只要原本就贴着底部，就继续跟到底部。
  useEffect(() => {
    const node = conversation.current;
    if (!node) return;
    let forcePin = false;
    const pin = () => {
      if (!forcePin && node.scrollHeight - node.scrollTop - node.clientHeight >= 160) return;
      forcePin = false;
      node.scrollTop = node.scrollHeight;
    };
    const resize = new ResizeObserver(entries => {
      if (entries.some(entry => entry.target === node)) {
        // 视口或侧栏变化时，优先保证多选工具条仍在视野内；否则照常跟到底部。
        const toolbar = node.querySelector<HTMLElement>(".image-selection-toolbar");
        if (toolbar) { toolbar.scrollIntoView({ block: "nearest" }); return; }
      }
      pin();
    });
    const observe = () => Array.from(node.children).forEach(child => resize.observe(child));
    resize.observe(node);
    observe();
    const mutations = new MutationObserver(() => { observe(); forcePin = true; });
    mutations.observe(node, { childList: true });
    return () => { resize.disconnect(); mutations.disconnect(); };
  }, []);
  const turnImages = (job: Generation) => job.imageIds
    .map(id => data.assets.find(image => image.id === id))
    .filter((image): image is ImageAsset => !!image && !image.trashedAt);
  const cost = data.prices[options.modelId] * options.count;
  const quoteReady = Number.isFinite(cost) && cost >= 0;
  const insufficientCredits = quoteReady && cost > currentUser.balance;
  const costLabel = quoteReady ? cost.toLocaleString("zh-CN") : "…";
  const suppressTooltips = !active || openMenu !== null;
  const generationHint = uploading ? "参考图上传中，请稍候。" : incompleteAttachments
    ? "请先移除上传失败的参考图。" : !quoteReady ? "正在获取报价…" : insufficientCredits
    ? "积分不足，请调整张数或联系管理员。" : "开始生成图片";
  const addAttachment = (image: Attachment) => {
    if (attachmentItems.some(item => item.id === image.id)) return;
    if (attachmentItems.length >= MAX_ATTACHMENTS) {
      notify("最多添加 6 张图片");
      return;
    }
    setAttachmentItems((previous) =>
      previous.some((a) => a.id === image.id) || previous.length >= MAX_ATTACHMENTS
        ? previous
        : [...previous, { ...image, status: "ready" }],
    );
  };
  const continueEditing = (images: ImageAsset[]) => {
    if (sending) {
      notify("任务正在提交，请稍候再添加基础图。");
      return;
    }
    const incoming = [...new Map(images.filter(image => !image.trashedAt).map(image => [image.id, image])).values()];
    if (!incoming.length) return;
    const current = attachmentItemsRef.current;
    const itemsById = new Map(current.map(item => [item.id, item]));
    const nextBaseIds = baseAttachmentIdsRef.current.filter(id => itemsById.has(id));
    for (const image of incoming) {
      if (!nextBaseIds.includes(image.id)) nextBaseIds.push(image.id);
      itemsById.set(image.id, { ...image, status: "ready" });
    }
    if (nextBaseIds.length > MAX_BASE_IMAGES) {
      notify(`最多添加 ${MAX_BASE_IMAGES} 张基础图，请先移除一张基础图。`);
      return;
    }
    if (itemsById.size > MAX_ATTACHMENTS) {
      notify(`最多添加 ${MAX_ATTACHMENTS} 张图片，请先移除一张参考图。`);
      return;
    }
    const bases = new Set(nextBaseIds);
    const next = [
      ...nextBaseIds.map(id => itemsById.get(id)!),
      ...current.filter(item => !bases.has(item.id)),
    ];
    attachmentItemsRef.current = next;
    setAttachmentItems(next);
    updateBaseAttachmentIds(nextBaseIds);
    setOpenMenu(null);
    notify("已设为基础图，输入你想修改的内容。", undefined, { durationMs: 2000, dismissible: false });
    requestAnimationFrame(() => promptInput.current?.focus({ preventScroll: true }));
  };
  useEffect(() => {
    if (pendingAttachments?.length) {
      const key = JSON.stringify(pendingAttachments.map(image => image.id));
      if (lastAttachment.current !== key) {
        lastAttachment.current = key;
        continueEditing(pendingAttachments);
        onAttachmentHandled();
      }
    } else lastAttachment.current = "";
  }, [pendingAttachments]);
  async function trashImages(ids: string[]) {
    if (deleteLock.current || sending || !ids.length) return;
    deleteLock.current = true;
    setDeleting(true);
    try {
      await actions.trashImages(ids);
      const keep = attachmentItemsRef.current.filter(item => !ids.includes(item.id));
      attachmentItemsRef.current = keep;
      setAttachmentItems(keep);
      updateBaseAttachmentIds(baseAttachmentIdsRef.current.filter(id => !ids.includes(id)));
      notify(`已移入回收站 ${ids.length} 张图片`, { label: "撤销", run: () => {
        void actions.restoreImages(ids).then(() => notify("已撤销移入回收站")).catch(error => notify(error instanceof Error ? error.message : "复原失败"));
      } });
    } catch (error) { notify(error instanceof Error ? error.message : "移入回收站失败"); }
    finally { deleteLock.current = false; setDeleting(false); }
  }
  const submit = async () => {
    if (sending || uploading || incompleteAttachments || !quoteReady || insufficientCredits || !prompt.trim()) return;
    setOpenMenu(null);
    setSending(true);
    try {
      // The accepted generation joins the feed immediately so the new turn is
      // visible while its images are still processing.
      const accept = (job: Generation) => setSessionIds(previous => previous.includes(job.id)
        ? previous
        : [...previous, job.id].slice(-sessionTurnLimit));
      const accepted = await actions.generate(prompt, attachments, normalizeOptions(options, editing), accept);
      accept(accepted);
      setPrompt("");
      attachmentSources.current.clear();
      setAttachmentItems([]);
      updateBaseAttachmentIds([]);
    } catch (error) {
      notify(error instanceof Error ? error.message : "生成失败，请重试");
    } finally {
      setSending(false);
    }
  };
  async function upload(files: FileList | null) {
    if (!files?.length || sending || uploadLock.current) return;
    const selected = Array.from(files);
    if (fileInput.current) fileInput.current.value = "";
    const sources = new Set(attachmentItems.filter(item => item.status !== "failed")
      .map(item => attachmentSources.current.get(item.id)).filter((source): source is string => !!source));
    const failedSources = new Map(attachmentItems.filter(item => item.status === "failed")
      .map(item => [attachmentSources.current.get(item.id), item.id]));
    let capacity = MAX_ATTACHMENTS - attachmentItems.length;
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
      if (!failedId && capacity <= 0) {
        overLimit = true;
        continue;
      }
      sources.add(source);
      if (!failedId) capacity--;
      pending.push({ file, id: failedId ?? crypto.randomUUID(), source, retry: !!failedId });
    }
    if (overLimit) notify("最多添加 6 张图片");
    else if (duplicates) notify("已忽略重复图片");
    if (!pending.length) return;
    uploadLock.current = true;
    setUploading(true);
    setOpenMenu(null);
    for (const { id, source } of pending) attachmentSources.current.set(id, source);
    const retryIds = new Set(pending.filter(item => item.retry).map(item => item.id));
    setAttachmentItems(previous => [
      ...previous.map(item => retryIds.has(item.id)
        ? { ...item, status: "uploading" as const, error: undefined } : item),
      ...pending.filter(item => !item.retry).map(({ file, id }) => ({
        id, name: file.name, status: "uploading" as const,
      })),
    ]);
    try {
      for (const { file, id, source } of pending) {
        if (removedUploads.current.delete(id)) continue;
        try {
          const image = await readImageFile(file);
          if (removedUploads.current.has(id)) continue;
          attachmentSources.current.delete(id);
          attachmentSources.current.set(image.id, source);
          setAttachmentItems(previous => previous.map(item => item.id === id
            ? { ...image, status: "ready" } : item));
        } catch (e) {
          const message = e instanceof Error ? e.message : "上传失败";
          setAttachmentItems(previous => previous.map(item => item.id === id
            ? { ...item, status: "failed", error: message } : item));
          if (!removedUploads.current.has(id)) notify(message);
        } finally {
          removedUploads.current.delete(id);
        }
      }
    } finally {
      uploadLock.current = false;
      setUploading(false);
      if (fileInput.current) fileInput.current.value = "";
    }
  }
  const updateOption = (patch: Partial<GenerationOptions>) =>
    setOptions((previous) => normalizeOptions({ ...previous, ...patch }, editing));
  return (
    <section className="creation-page" hidden={!active} aria-label="图像创作">
      <div className="conversation" ref={conversation}>
        {!sessionTurns.length && (
          <div className="creation-empty">
            <div className="creation-empty-mark"><Icon name="image" size={32} /></div>
            <h2>从一个想法开始</h2>
            <p>描述画面，或添加一张图片继续创作</p>
          </div>
        )}
        {sessionTurns.map(turn => <ResultStage
          key={turn.id}
          job={turn}
          images={turnImages(turn)}
          active={active}
          busy={sending || deleting}
          onTrash={ids => { void trashImages(ids); }}
          onPreview={onPreview}
          onEdit={continueEditing}
          onFolder={onFolder}
          onRestore={() => {
            setPrompt(turn.prompt);
            setOptions(previous => normalizeOptions({ ...turn.options, count: previous.count }));
            attachmentSources.current.clear();
            setAttachmentItems(turn.attachments.map(item => ({ ...item, status: "ready" })));
            updateBaseAttachmentIds([]);
            requestAnimationFrame(() => promptInput.current?.focus({ preventScroll: true }));
          }}
        />)}
      </div>
      <div className="composer-area dialog-composer-scope">
        <DialogAttachments
          items={attachmentItems}
          baseIds={baseAttachmentIds}
          disabled={sending}
          active={active}
          onRemove={id => {
            attachmentSources.current.delete(id);
            updateBaseAttachmentIds(baseAttachmentIdsRef.current.filter(baseId => baseId !== id));
            if (attachmentItems.some(item => item.id === id && item.status === "uploading")) {
              removedUploads.current.add(id);
            }
            attachmentItemsRef.current = attachmentItemsRef.current.filter(item => item.id !== id);
            setAttachmentItems(items => items.filter(item => item.id !== id));
          }}
        />
        <div
          className="composer dialog-composer"
          onDragOver={event => event.preventDefault()}
          onDrop={event => {
            event.preventDefault();
            if (sending) return;
            const imageId = event.dataTransfer.getData(imageDragType);
            if (imageId) {
              const image = data.assets.find(item => item.id === imageId);
              if (image && !image.trashedAt) addAttachment(image);
              return;
            }
            void upload(event.dataTransfer.files);
          }}
        >
          <div className="prompt-area dialog-prompt-area">
            <textarea
              ref={promptInput}
              className="dialog-prompt-input"
              aria-label="提示词"
              placeholder="输入提示词以生成图片…"
              value={prompt}
              disabled={sending}
              onFocus={() => setOpenMenu(null)}
              onChange={event => setPrompt(event.target.value)}
              onCompositionStart={() => { composing.current = true; }}
              onCompositionEnd={() => { composing.current = false; }}
              onKeyDown={event => {
                if (event.key === "Enter" && !event.shiftKey && data.preferences.enterToSend &&
                    !composing.current && !event.nativeEvent.isComposing && event.keyCode !== 229) {
                  event.preventDefault();
                  void submit();
                }
              }}
            />
          </div>
          <div className="composer-toolbar dialog-composer-toolbar">
            <input
              ref={fileInput}
              type="file"
              accept="image/png,image/jpeg,image/webp,image/gif"
              multiple
              hidden
              aria-label="上传图片文件"
              onChange={event => void upload(event.target.files)}
            />
            <DialogButton
              className="dialog-button-icon dialog-upload-button"
              surfaceIcon="plus"
              aria-label="上传图片"
              tooltip="添加图片，也可拖入图片到对话框。"
              tooltipAlign="start"
              tooltipDisabled={suppressTooltips}
              disabled={uploading || sending || attachmentItems.length >= MAX_ATTACHMENTS}
              onClick={() => { setOpenMenu(null); fileInput.current?.click(); }}
            />
            <DialogSelect
              label="模型"
              value={options.modelId}
              options={MODELS.map(item => ({ value: item.id, label: dialogModelNames[item.id] ?? item.name }))}
              onChange={modelId => updateOption({ modelId })}
              disabled={sending}
              variant="model"
              tooltip="选择生成模型"
              tooltipDisabled={!active}
              openMenu={openMenu}
              onOpenChange={setOpenMenu}
            />
            {!editing && model.qualities.length > 0 && <DialogSelect
              label="档位"
              value={options.quality ?? model.qualities[0]}
              options={model.qualities.map(value => ({ value, label: value }))}
              onChange={quality => updateOption({ quality })}
              disabled={sending}
              tooltip="图像质量"
              tooltipDisabled={!active}
              openMenu={openMenu}
              onOpenChange={setOpenMenu}
            />}
            {!editing && <DialogSelect
              label="图像比例"
              value={options.ratio}
              options={model.ratios.map(value => ({ value, label: value }))}
              onChange={ratio => updateOption({ ratio })}
              disabled={sending}
              tooltip="画面比例"
              tooltipDisabled={!active}
              openMenu={openMenu}
              onOpenChange={setOpenMenu}
            />}
            {!editing && model.resolutions.length > 0 && <DialogSelect
              label="清晰度"
              value={options.resolution ?? "1K"}
              options={model.resolutions.map(value => ({ value, label: value }))}
              onChange={resolution => updateOption({ resolution })}
              disabled={sending}
              tooltip="图像分辨率"
              tooltipDisabled={!active}
              openMenu={openMenu}
              onOpenChange={setOpenMenu}
            />}
            <DialogSelect
              label="生成数量"
              value={String(options.count)}
              options={[1, 2, 3, 4].map(value => ({ value: String(value), label: `${value}张` }))}
              onChange={count => updateOption({ count: Number(count) })}
              disabled={sending}
              tooltip="生成张数"
              tooltipDisabled={!active}
              openMenu={openMenu}
              onOpenChange={setOpenMenu}
            />
            <DialogButton
              className="dialog-button-credits"
              wrapperClassName="dialog-credit-anchor"
              style={{ width: Math.max(58, 30 + costLabel.length * 9) }}
              aria-label={quoteReady ? `预计 ${cost} 积分` : "报价未就绪"}
              tooltip={quoteReady ? `预计消耗 ${costLabel} 积分` : "正在获取报价…"}
              tooltipDisabled={suppressTooltips}
              onClick={() => {
                setOpenMenu(null);
              }}
            >
              <DialogCoins />
              <span>{costLabel}</span>
            </DialogButton>
            <DialogButton
              className="dialog-button-generate"
              accent
              tooltip={generationHint}
              tooltipDisabled={suppressTooltips}
              disabled={!prompt.trim() || sending || uploading || incompleteAttachments || !quoteReady || insufficientCredits}
              onClick={() => void submit()}
            >
              <span className="dialog-generate-label">{sending ? "生成中" : "生成"}</span>
              <DialogArrow submit />
            </DialogButton>
          </div>
        </div>
      </div>
    </section>
  );
}
