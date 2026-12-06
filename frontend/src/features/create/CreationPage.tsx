import { useEffect, useRef, useState } from "react";
import { Icon } from "../../components/Icon";
import { useStudio } from "../../state/StudioContext";
import PromptComposer from "./PromptComposer";
import { usePromptComposer } from "./usePromptComposer";
import ResultStage from "./ResultStage";
import type {
  Generation,
  ImageAsset,
  Notify,
  PreviewImage,
} from "../../types";

interface Props {
  active: boolean;
  sessionIds: string[];
  onSessionTurn: (jobId: string) => void;
  onPreview: PreviewImage;
  onFolder: (imageIds: string[]) => void;
  notify: Notify;
  pendingAttachments: ImageAsset[] | null;
  onAttachmentHandled: () => void;
}
export default function CreationPage({
  active,
  sessionIds,
  onSessionTurn,
  onPreview,
  onFolder,
  notify,
  pendingAttachments,
  onAttachmentHandled,
}: Props) {
  const { data, currentUser, actions } = useStudio();
  const [deleting, setDeleting] = useState(false);
  const deleteLock = useRef(false);
  const promptInput = useRef<HTMLTextAreaElement>(null);
  const lastAttachment = useRef("");
  const composer = usePromptComposer({ mode: "create", notify, onAccepted: job => onSessionTurn(job.id) });
  const history = data.generations.filter((j) => j.userId === currentUser.id);
  const latest = history.reduce<Generation | undefined>((previous, next) =>
    !previous || Date.parse(next.createdAt) >= Date.parse(previous.createdAt) ? next : previous, undefined);
  // 会话流保留本次浏览的轮次顺序；刷新后回落到最近一轮，历史仍以图库为准。
  const sessionTurns = sessionIds
    .map(id => history.find(job => job.id === id))
    .filter((job): job is Generation => !!job);
  useEffect(() => {
    if (!sessionTurns.length && latest) onSessionTurn(latest.id);
  }, [latest?.id, sessionTurns.length]);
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
  // 详情左侧竖栏按会话顺序预览整个对话；改图只在末尾追加，源图保持原位。
  const collection = sessionTurns.flatMap(turn => turnImages(turn));
  const continueEditing = (images: ImageAsset[]) => {
    if (composer.saving) {
      notify("任务正在提交，请稍候再添加基础图。");
      return;
    }
    if (!composer.continueEditing(images)) return;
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
    if (deleteLock.current || composer.saving || !ids.length) return;
    deleteLock.current = true;
    setDeleting(true);
    try {
      await actions.trashImages(ids);
      composer.removeIds(ids);
      notify(`已移入回收站 ${ids.length} 张图片`, { label: "撤销", run: () => {
        void actions.restoreImages(ids).then(() => notify("已撤销移入回收站")).catch(error => notify(error instanceof Error ? error.message : "复原失败"));
      } });
    } catch (error) { notify(error instanceof Error ? error.message : "移入回收站失败"); }
    finally { deleteLock.current = false; setDeleting(false); }
  }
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
          collection={collection}
          active={active}
          busy={composer.saving || deleting}
          onTrash={ids => { void trashImages(ids); }}
          onPreview={onPreview}
          onEdit={continueEditing}
          onFolder={onFolder}
          onRestore={() => {
            composer.restore({ prompt: turn.prompt, options: turn.options, attachments: turn.attachments });
            requestAnimationFrame(() => promptInput.current?.focus({ preventScroll: true }));
          }}
        />)}
      </div>
      <PromptComposer composer={composer} active={active} placeholder="输入提示词以生成图片…" inputRef={promptInput} />
    </section>
  );
}
