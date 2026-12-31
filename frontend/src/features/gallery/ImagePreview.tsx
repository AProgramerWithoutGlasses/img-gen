import { useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import Lightbox from "yet-another-react-lightbox";
import Inline from "yet-another-react-lightbox/plugins/inline";
import Zoom from "yet-another-react-lightbox/plugins/zoom";
import type { ContainerRect } from "yet-another-react-lightbox";
import "yet-another-react-lightbox/styles.css";
import { Icon } from "../../components/Icon";
import { RenditionImage } from "../../components/RenditionImage";
import { PreviewThumbnails } from "./PreviewThumbnails";
import PromptComposer from "../create/PromptComposer";
import { usePromptComposer } from "../create/usePromptComposer";
import { useStudio } from "../../state/StudioContext";
import { normalizeOptions } from "../../config/models";
import { downloadImage } from "../../lib/images";
import type { ImageAsset, Notify } from "../../types";
import type { SyntheticEvent } from "react";
import "./image-preview.css";

interface Props {
  selectedImage: ImageAsset;
  collection?: ImageAsset[];
  previewIndex: number;
  total: number;
  switchPreview: (step: number) => void;
  onClose: () => void;
  notify: Notify;
  onGenerated: (images: ImageAsset[]) => void;
  /** 改图提交成功后把它作为新的一轮追加到主页信息流。 */
  onSessionTurn?: (jobId: string) => void;
  hasMore?: boolean;
  loadingMore?: boolean;
  loadError?: string;
  onLoadMore?: () => void;
  onRetryMore?: () => void;
}

type OriginalStatus = "idle" | "loading" | "loaded" | "failed";
interface OriginalResource {
  status: OriginalStatus;
  attempt: number;
}
interface PendingEdit {
  jobId: string;
  sourceId: string;
}
function isOriginalURL(candidate: string, original: string) {
  if (!candidate) return false;
  try { return new URL(candidate, location.href).href === new URL(original, location.href).href; }
  catch { return candidate === original; }
}

// Preserve authenticated rendition selection and report originals that were
// loaded through the shared rendition fallback as well as explicit requests.
function PreviewPhoto({ image, rect, originalStatus, onOriginalLoaded, onOriginalFailed }: {
  image: ImageAsset;
  rect: ContainerRect;
  originalStatus: OriginalStatus;
  onOriginalLoaded: () => void;
  onOriginalFailed: () => void;
}) {
  const [failed, setFailed] = useState(false);
  const alive = useRef(true);
  const displayVersion = useRef(0);
  useEffect(() => {
    alive.current = true;
    return () => { alive.current = false; displayVersion.current++; };
  }, []);
  async function loaded(event: SyntheticEvent<HTMLImageElement>) {
    const element = event.currentTarget;
    const source = element.currentSrc || element.src;
    if (!isOriginalURL(source, image.url)) return;
    const version = ++displayVersion.current;
    try { await element.decode(); }
    catch {
      if (alive.current && version === displayVersion.current && element.currentSrc === source) onOriginalFailed();
      return;
    }
    if (alive.current && version === displayVersion.current && element.currentSrc === source) onOriginalLoaded();
  }
  const fit = Math.min(rect.width / image.width, rect.height / image.height);
  const width = Math.max(0, image.width * fit);
  const height = Math.max(0, image.height * fit);
  const originalReady = originalStatus === "loaded";
  const source = originalReady ? { url: image.url, width: image.width, height: image.height } : image;
  return (
    <div className="preview-photo" style={{ width, height }}>
      {failed && !originalReady ? (
        <div className="preview-load-error" role="status"><Icon name="image" size={28} /><span>图片暂时无法显示</span></div>
      ) : (
        <RenditionImage source={source} alt={image.name} width={image.width} height={image.height}
          displayWidth={width || undefined} displayHeight={height || undefined} decoding="async" draggable={false}
          onLoad={event => { void loaded(event); }} onError={event => {
            displayVersion.current++;
            if (isOriginalURL(event.currentTarget.currentSrc || event.currentTarget.src, image.url)) {
              onOriginalFailed();
              if (!originalReady) setFailed(true);
            }
            else setFailed(true);
          }} />
      )}
      {originalStatus === "loading" && !failed && (
        <span className="preview-resolution-status" role="status">原图加载中…</span>
      )}
    </div>
  );
}

export function ImagePreview({ selectedImage, collection, previewIndex, total, switchPreview, onClose, notify, onGenerated, onSessionTurn,
  hasMore, loadingMore, loadError, onLoadMore, onRetryMore }: Props) {
  const { data, actions } = useStudio();
  const dialog = useRef<HTMLDialogElement>(null);
  const close = useRef(onClose);
  close.current = onClose;
  const titleId = useId();
  const [pending, setPending] = useState<PendingEdit[]>([]);
  const [regenerating, setRegenerating] = useState(false);
  const [originals, setOriginals] = useState<Record<string, OriginalResource>>({});
  const originalsRef = useRef(originals);
  originalsRef.current = originals;
  const resourceKey = `${selectedImage.id}\n${selectedImage.url}`;
  const selectedResource = useRef(resourceKey);
  selectedResource.current = resourceKey;
  const alive = useRef(true);
  const originalState = originals[resourceKey] ?? { status: "idle" as const, attempt: 0 };
  const [reduceMotion, setReduceMotion] = useState(() => matchMedia("(prefers-reduced-motion: reduce)").matches);
  const [closing, setClosing] = useState(false);
  const closeTimer = useRef(0);
  // 先播 140ms 淡出再真正关闭；Esc 与关闭按钮走同一条路径。
  const requestClose = () => {
    if (closing) return;
    if (reduceMotion) { close.current(); return; }
    setClosing(true);
    closeTimer.current = window.setTimeout(() => close.current(), 140);
  };
  useEffect(() => () => window.clearTimeout(closeTimer.current), []);
  const slides = useMemo(() => [{ src: selectedImage.previewUrl || selectedImage.url, alt: selectedImage.name,
    width: selectedImage.width, height: selectedImage.height }],
  [selectedImage.id, selectedImage.url, selectedImage.previewUrl, selectedImage.name, selectedImage.width, selectedImage.height]);
  const generation = data.generations.find(record => record.id === selectedImage.batchId);
  const generating = pending.some(item => item.sourceId === selectedImage.id);
  // 修改模式共用主页输入条：眼前这张图是固定底图，切换图片时草稿与附件随之清空。
  const composer = usePromptComposer({ mode: "edit", baseImage: selectedImage, notify,
    resetKey: selectedImage.id, onAccepted: job => { track(job.id); onSessionTurn?.(job.id); } });

  useLayoutEffect(() => {
    const element = dialog.current!;
    const previous = document.activeElement as HTMLElement | null;
    element.showModal();
    return () => { element.close(); if (previous?.isConnected) previous.focus(); };
  }, []);
  useEffect(() => {
    const media = matchMedia("(prefers-reduced-motion: reduce)");
    const update = () => setReduceMotion(media.matches);
    media.addEventListener("change", update);
    return () => media.removeEventListener("change", update);
  }, []);
  useEffect(() => {
    alive.current = true;
    return () => { alive.current = false; };
  }, []);
  useEffect(() => {
    const state = originalsRef.current[resourceKey];
    if (state?.status !== "loading") return;
    const attempt = state.attempt;
    let current = true;
    const original = new Image();
    original.decoding = "async";
    const update = (status: "loaded" | "failed") => {
      if (!current || !alive.current || selectedResource.current !== resourceKey) return;
      setOriginals(previous => {
        const latest = previous[resourceKey];
        if (latest?.attempt !== attempt || latest.status !== "loading") return previous;
        return { ...previous, [resourceKey]: { status, attempt } };
      });
    };
    original.onload = () => {
      void original.decode().then(() => update("loaded"), () => update("failed"));
    };
    original.onerror = () => update("failed");
    original.src = selectedImage.url;
    return () => {
      current = false;
      original.onload = null;
      original.onerror = null;
      original.removeAttribute("src");
      if (alive.current && selectedResource.current !== resourceKey) setOriginals(previous => {
        const latest = previous[resourceKey];
        return latest?.attempt === attempt && latest.status === "loading"
          ? { ...previous, [resourceKey]: { status: "idle" as const, attempt } } : previous;
      });
    };
  }, [resourceKey, originalState.attempt, selectedImage.url]);

  // An edit keeps running after the dialog closes; once its batch settles the
  // new pictures join the collection and the first one becomes the new target.
  useEffect(() => {
    if (!pending.length) return;
    for (const item of pending) {
      const record = data.generations.find(job => job.id === item.jobId);
      if (!record || record.status === "processing") continue;
      const created = data.assets
        .filter(image => image.batchId === item.jobId && !image.trashedAt)
        .sort((a, b) => a.outputIndex - b.outputIndex);
      setPending(previous => previous.filter(entry => entry.jobId !== item.jobId));
      if (created.length) {
        onGenerated(created);
        notify(`已生成 ${created.length} 张新图片`);
      } else {
        notify(record.error || "生成失败，请重试");
      }
    }
  }, [data.assets, data.generations, pending, onGenerated, notify]);

  const requestOriginal = (retry = false) => {
    if (selectedResource.current !== resourceKey) return;
    setOriginals(previous => {
      const state: OriginalResource = previous[resourceKey] ?? { status: "idle", attempt: 0 };
      if (state.status === "loading" || state.status === "loaded" || (state.status === "failed" && !retry)) return previous;
      return { ...previous, [resourceKey]: { status: "loading" as const, attempt: state.attempt + 1 } };
    });
  };
  const reportDisplayedOriginal = (status: "loaded" | "failed") => {
    if (selectedResource.current !== resourceKey) return;
    setOriginals(previous => {
      const state = previous[resourceKey] ?? { status: "idle" as const, attempt: 0 };
      return state.status === status ? previous : { ...previous, [resourceKey]: { ...state, status } };
    });
  };
  function track(jobId: string) {
    setPending(previous => previous.some(item => item.jobId === jobId)
      ? previous : [...previous, { jobId, sourceId: selectedImage.id }]);
  }
  const disabled = regenerating || composer.saving || generating || !!selectedImage.trashedAt;
  async function regenerate() {
    if (disabled) return;
    setRegenerating(true);
    const attachments = generation?.attachments ?? [];
    try {
      await actions.generate(generation?.prompt ?? selectedImage.prompt, attachments,
        normalizeOptions(generation?.options ?? selectedImage.options, attachments.length > 0),
        job => track(job.id));
    } catch (error) {
      notify(error instanceof Error ? error.message : "生成失败，请重试");
    } finally {
      setRegenerating(false);
    }
  }
  async function trashImage() {
    const id = selectedImage.id;
    try {
      await actions.trashImages([id]);
      notify("已移入回收站", { label: "撤销", run: () => {
        void actions.restoreImages([id]).then(() => notify("已撤销移入回收站"))
          .catch(error => notify(error instanceof Error ? error.message : "复原失败"));
      } });
    } catch (error) { notify(error instanceof Error ? error.message : "移入回收站失败"); }
  }
  async function restoreImage() {
    try { await actions.restoreImages([selectedImage.id]); notify("已复原"); }
    catch (error) { notify(error instanceof Error ? error.message : "复原失败"); }
  }

  return createPortal(
    <dialog ref={dialog} className="image-preview" aria-labelledby={titleId} data-closing={closing || undefined}
      onCancel={event => { event.preventDefault(); requestClose(); }}
      onKeyDownCapture={event => {
        if ((event.target as HTMLElement).closest("input, textarea, select, [contenteditable=true]")) return;
        if (event.key === "ArrowLeft" && previewIndex > 0) { event.preventDefault(); event.stopPropagation(); switchPreview(-1); }
        if (event.key === "ArrowRight" && previewIndex < total - 1) { event.preventDefault(); event.stopPropagation(); switchPreview(1); }
      }}>
      <h2 id={titleId} className="preview-title">图片预览</h2>
      <button className="preview-close" aria-label="关闭" onClick={requestClose}><Icon name="close" size={24} /></button>
      <div className="preview-canvas">
        <PreviewThumbnails images={collection ?? [selectedImage]} selectedIndex={previewIndex} switchPreview={switchPreview}
          hasMore={hasMore} loadingMore={loadingMore} loadError={loadError} onLoadMore={onLoadMore} onRetryMore={onRetryMore} />
        <div className="preview-column">
          <div className="preview-stage">
            <Lightbox key={selectedImage.id} plugins={[Inline, Zoom]} slides={slides} className="preview-lightbox"
              carousel={{ finite: true, preload: 0, padding: 0, spacing: 0, imageFit: "contain" }} toolbar={{ buttons: [] }}
              controller={{ focus: false, closeOnEscape: false, disableSwipeNavigation: true }}
              zoom={{ maxZoomPixelRatio: 2, scrollToZoom: true, zoomInMultiplier: 1.5 }}
              animation={{ fade: reduceMotion ? 0 : 140, swipe: 0, navigation: 0, zoom: reduceMotion ? 0 : 160 }}
              render={{ buttonPrev: () => null, buttonNext: () => null, buttonClose: () => null, buttonZoom: () => null,
                slide: ({ rect }) => <PreviewPhoto key={resourceKey} image={selectedImage} rect={rect} originalStatus={originalState.status}
                  onOriginalLoaded={() => reportDisplayedOriginal("loaded")} onOriginalFailed={() => reportDisplayedOriginal("failed")} /> }}
              on={{ zoom: ({ zoom: value }) => { if (value > 1.001) requestOriginal(); } }}
              labels={{ Lightbox: "图片查看器", Slide: "图片", Carousel: "图片", "Photo gallery": "图片查看器" }} />
          </div>
          <div className="preview-image-actions" role="group" aria-label="图片操作">
            <button type="button" className="preview-action" disabled={disabled} onClick={() => void regenerate()}>
              <Icon name={regenerating ? "loader" : "refresh"} size={16}
                className={regenerating ? "preview-spin" : undefined} /><span>再次生成</span>
            </button>
            <button type="button" className="preview-action" onClick={() => downloadImage(selectedImage)}>
              <Icon name="download" size={16} /><span>下载</span>
            </button>
            {selectedImage.trashedAt
              ? <button type="button" className="preview-action" onClick={() => void restoreImage()}>
                  <Icon name="restore" size={16} /><span>复原</span>
                </button>
              : <button type="button" className="preview-action" onClick={() => void trashImage()}>
                  <Icon name="trash" size={16} /><span>移入回收站</span>
                </button>}
          </div>
          <PromptComposer composer={composer} active className="preview-composer-area"
            placeholder="描述你想修改的地方…" disabled={generating || !!selectedImage.trashedAt}
            status={generating ? "正在生成新图片…" : undefined} />
        </div>
      </div>
    </dialog>, document.body,
  );
}
