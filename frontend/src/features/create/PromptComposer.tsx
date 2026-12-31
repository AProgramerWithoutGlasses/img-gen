import { useLayoutEffect, useRef, useState } from "react";
import type { ReactNode, RefObject } from "react";
import { MODELS } from "../../config/models";
import { useStudio } from "../../state/StudioContext";
import DialogAttachments from "./DialogAttachments";
import { DialogArrow, DialogButton, DialogCoins, DialogSelect } from "./DialogControls";
import type { PromptComposerApi } from "./usePromptComposer";

const dialogModelNames: Record<string, string> = {
  "gpt-image-2": "GPT Image 2",
  "gpt-image-1.5": "GPT Image 1.5",
  "gpt-image-2.5-sunburst": "GPT Image 2.5S",
  "gpt-image-2.6-sunburst": "GPT Image 2.6S",
  "gpt-image-2.6-flare": "GPT Image 2.6F",
  "gemini-3.1-flash-image": "Gemini Image 3.1F",
  "gemini-3-pro-image": "Gemini Image 3Pro",
};
const imageDragType = "application/x-img-gen-image-id";

interface Props {
  composer: PromptComposerApi;
  active: boolean;
  placeholder: string;
  disabled?: boolean;
  /** 定位与宽度由外层决定：主页浮在信息流上，详情里跟在操作行下面。 */
  className?: string;
  status?: ReactNode;
  inputRef?: RefObject<HTMLTextAreaElement | null>;
}

// 主页和图片详情共用的输入条：同一套外框、两行结构、自动增高与工具栏。
export default function PromptComposer({
  composer, active, placeholder, disabled = false, className = "composer-area", status, inputRef,
}: Props) {
  const { data } = useStudio();
  const [openMenu, setOpenMenu] = useState<string | null>(null);
  const localInput = useRef<HTMLTextAreaElement>(null);
  const field = inputRef ?? localInput;
  const fileInput = useRef<HTMLInputElement>(null);
  const composing = useRef(false);
  const model = MODELS.find(item => item.id === composer.options.modelId) ?? MODELS[0];
  const blocked = composer.saving || composer.uploading || disabled;
  const parametersLocked = composer.editing || composer.attachmentItems.length > 0;
  const suppressTooltips = !active || openMenu !== null;

  useLayoutEffect(() => {
    const input = field.current;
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
  }, [composer.prompt, active, field]);

  return (
    <form className={`dialog-composer-scope ${className}`}
      onSubmit={event => { event.preventDefault(); if (!blocked) void composer.submit(); }}>
      <DialogAttachments items={composer.attachmentItems} baseIds={composer.baseIds} disabled={composer.saving}
        active={active} onRemove={composer.removeAttachment} />
      <div
        className="composer dialog-composer"
        onDragOver={event => event.preventDefault()}
        onDrop={event => {
          event.preventDefault();
          if (blocked) return;
          const imageId = event.dataTransfer.getData(imageDragType);
          if (imageId) {
            const image = data.assets.find(item => item.id === imageId);
            if (image && !image.trashedAt) composer.addAttachment(image);
            return;
          }
          void composer.upload(event.dataTransfer.files);
        }}
      >
        <div className="prompt-area dialog-prompt-area">
          <textarea
            ref={field}
            className="dialog-prompt-input"
            aria-label={composer.mode === "edit" ? "修改提示词" : "提示词"}
            placeholder={placeholder}
            value={composer.prompt}
            disabled={blocked}
            onFocus={() => setOpenMenu(null)}
            onChange={event => composer.setPrompt(event.target.value)}
            onCompositionStart={() => { composing.current = true; }}
            onCompositionEnd={() => { composing.current = false; }}
            onKeyDown={event => {
              if (event.key === "Enter" && !event.shiftKey && data.preferences.enterToSend &&
                  !composing.current && !event.nativeEvent.isComposing && event.keyCode !== 229) {
                event.preventDefault();
                if (!blocked) void composer.submit();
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
            onChange={event => {
              void composer.upload(event.target.files);
              if (fileInput.current) fileInput.current.value = "";
            }}
          />
          <DialogButton
            className="dialog-button-icon dialog-upload-button"
            surfaceIcon="plus"
            aria-label="上传图片"
            tooltip="添加图片，也可拖入图片到对话框。"
            tooltipAlign="start"
            tooltipDisabled={suppressTooltips}
            disabled={composer.uploading || composer.saving || composer.atAttachmentLimit}
            onClick={() => { setOpenMenu(null); fileInput.current?.click(); }}
          />
          <DialogSelect
            label="模型"
            value={composer.options.modelId}
            options={MODELS.map(item => ({ value: item.id, label: dialogModelNames[item.id] ?? item.name }))}
            onChange={modelId => composer.updateOption({ modelId })}
            disabled={composer.saving}
            variant="model"
            tooltip="选择生成模型"
            tooltipDisabled={!active}
            openMenu={openMenu}
            onOpenChange={setOpenMenu}
          />
          {!parametersLocked && model.qualities.length > 0 && <DialogSelect
            label="档位"
            value={composer.options.quality ?? model.qualities[0]}
            options={model.qualities.map(value => ({ value, label: value }))}
            onChange={quality => composer.updateOption({ quality })}
            disabled={composer.saving}
            tooltip="图像质量"
            tooltipDisabled={!active}
            openMenu={openMenu}
            onOpenChange={setOpenMenu}
          />}
          {!parametersLocked && <DialogSelect
            label="图像比例"
            value={composer.options.ratio}
            options={model.ratios.map(value => ({ value, label: value }))}
            onChange={ratio => composer.updateOption({ ratio })}
            disabled={composer.saving}
            tooltip="画面比例"
            tooltipDisabled={!active}
            openMenu={openMenu}
            onOpenChange={setOpenMenu}
          />}
          {!parametersLocked && model.resolutions.length > 0 && <DialogSelect
            label="清晰度"
            value={composer.options.resolution ?? "1K"}
            options={model.resolutions.map(value => ({ value, label: value }))}
            onChange={resolution => composer.updateOption({ resolution })}
            disabled={composer.saving}
            tooltip="图像分辨率"
            tooltipDisabled={!active}
            openMenu={openMenu}
            onOpenChange={setOpenMenu}
          />}
          <DialogSelect
            label="生成数量"
            value={String(composer.options.count)}
            options={[1, 2, 3, 4].map(value => ({ value: String(value), label: `${value}张` }))}
            onChange={count => composer.updateOption({ count: Number(count) })}
            disabled={composer.saving}
            tooltip="生成张数"
            tooltipDisabled={!active}
            openMenu={openMenu}
            onOpenChange={setOpenMenu}
          />
          <DialogButton
            className="dialog-button-credits"
            wrapperClassName="dialog-credit-anchor"
            style={{ width: Math.max(58, 30 + composer.costLabel.length * 9) }}
            aria-label={composer.quoteReady ? `预计 ${composer.cost} 积分` : "报价未就绪"}
            tooltip={composer.quoteReady ? `预计消耗 ${composer.costLabel} 积分` : "正在获取报价…"}
            tooltipDisabled={suppressTooltips}
            onClick={() => { setOpenMenu(null); }}
          >
            <DialogCoins />
            <span>{composer.costLabel}</span>
          </DialogButton>
          <DialogButton
            className="dialog-button-generate"
            accent
            tooltip={composer.generationHint}
            tooltipDisabled={suppressTooltips}
            disabled={!composer.prompt.trim() || blocked || composer.incompleteAttachments
              || !composer.quoteReady || composer.insufficientCredits}
            onClick={() => void composer.submit()}
          >
            <span className="dialog-generate-label">{composer.saving ? "生成中" : "生成"}</span>
            <DialogArrow submit />
          </DialogButton>
        </div>
      </div>
      {status && <p className="dialog-composer-status" role="status">{status}</p>}
    </form>
  );
}
