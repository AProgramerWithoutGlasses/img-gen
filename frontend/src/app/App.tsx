import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Toast } from "../components/Toast";
import { Sidebar } from "./Sidebar";
import { settingsLabels } from "./navigation";
import { Modal } from "../components/Modal";
import CreationPage from "../features/create/CreationPage";
import LoginPage from "../features/auth/LoginPage";
import GalleryPage from "../features/gallery/GalleryPage";
import { FolderPicker } from "../features/gallery/FolderPicker";
import { ImagePreview } from "../features/gallery/ImagePreview";
import SettingsPage from "../features/settings/SettingsPage";
import { StudioProvider, useStudio } from "../state/StudioContext";
import type { ImageAsset, Notify, NotifyOptions, PreviewCollectionOptions, SettingsSection } from "../types";

function routeFromHash() {
  return location.hash.replace(/^#/, "") || "/create";
}
const sessionTurnsKey = (userId: string) => `imggen-session-turns:${userId}`;
const sessionTurnLimit = 20;
function readSessionTurns(userId: string): string[] {
  try {
    const stored = JSON.parse(localStorage.getItem(sessionTurnsKey(userId)) ?? "[]");
    return Array.isArray(stored) ? stored.filter((id): id is string => typeof id === "string") : [];
  } catch { return []; }
}
function StudioApp() {
  const { data, currentUser, actions } = useStudio();
  const [route, setRoute] = useState(routeFromHash);
  const [collapsed, setCollapsed] = useState(() => localStorage.getItem("imggen-sidebar-collapsed") === "true");
  const [folderModal, setFolderModal] = useState(false);
  const [folderName, setFolderName] = useState("");
  const [folderError, setFolderError] = useState("");
  const [savingFolder, setSavingFolder] = useState(false);
  const [requestUserFilter, setRequestUserFilter] = useState<string>();
  const [preview, setPreview] = useState<{
    images: ImageAsset[];
    activeId: string;
    options?: PreviewCollectionOptions;
    loading?: boolean;
    loadError?: string;
  } | null>(null);
  const previewRef = useRef(preview);
  previewRef.current = preview;
  const previewEpoch = useRef(0);
  const previewRead = useRef<{ controller: AbortController; promise: Promise<ImageAsset[] | undefined> } | null>(null);
  const [previewFolder, setPreviewFolder] = useState<string[] | null>(null);
  // 本次会话的轮次顺序：主页生成和详情里改图都追加一轮，两处共用同一份。
  // 轮次跟着 userId 存：换账号时按新账号重读，避免子组件的首次追加被覆盖。
  const [sessionState, setSessionState] = useState(() => ({ userId: currentUser.id, ids: readSessionTurns(currentUser.id) }));
  const sessionIds = sessionState.userId === currentUser.id ? sessionState.ids : readSessionTurns(currentUser.id);
  const addSessionTurn = useCallback((jobId: string) => setSessionState(previous => {
    const ids = previous.userId === currentUser.id ? previous.ids : readSessionTurns(currentUser.id);
    return { userId: currentUser.id, ids: ids.includes(jobId) ? ids : [...ids, jobId].slice(-sessionTurnLimit) };
  }), [currentUser.id]);
  useEffect(() => {
    if (!sessionState.userId) return;
    try { localStorage.setItem(sessionTurnsKey(sessionState.userId), JSON.stringify(sessionState.ids)); }
    catch { /* 浏览器存储不可用时仅保留本次浏览。 */ }
  }, [sessionState]);
  const [pendingAttachments, setPendingAttachments] = useState<ImageAsset[] | null>(
    null,
  );
  const [toast, setToast] = useState<{
    text: string;
    action?: { label: string; run: () => void };
    options?: NotifyOptions;
  } | null>(null);
  const [guardTarget, setGuardTarget] = useState<string | null>(null);
  const dirty = useRef(false);
  const routeRef = useRef(route);
  routeRef.current = route;
  const notify = useCallback<Notify>(
    (text, action, options) => setToast({ text, action, options }),
    [],
  );
  const isSettings = route.startsWith("/settings");
  useEffect(() => { localStorage.setItem("imggen-sidebar-collapsed", String(collapsed)); }, [collapsed]);
  useEffect(() => {
    const handler = (event: Event) =>
      notify((event as CustomEvent<string>).detail);
    addEventListener("studio:error", handler);
    return () => removeEventListener("studio:error", handler);
  }, [notify]);
  const isGallery = route.startsWith("/gallery");
  const sectionKey = route.split("/")[2] || "account";
  const settingsSection = (
    sectionKey in settingsLabels ? sectionKey : "account"
  ) as SettingsSection;
  const activeFolder = isGallery ? route.split("/")[2] || "all" : "all";
  const navigate = (target: string) => {
    if (target === route) return;
    if (dirty.current) {
      setGuardTarget(target);
      return;
    }
    location.hash = target;
    setRoute(target);
  };
  useEffect(() => {
    const handle = () => {
      const next = routeFromHash();
      if (dirty.current && next !== routeRef.current) {
        history.replaceState(null, "", "#" + routeRef.current);
        setGuardTarget(next);
      } else setRoute(next);
    };
    addEventListener("hashchange", handle);
    return () => removeEventListener("hashchange", handle);
  }, []);
  useEffect(() => {
    if (!toast) return;
    const t = setTimeout(() => setToast(null), toast.options?.durationMs ?? (toast.action ? 6000 : 3000));
    return () => clearTimeout(t);
  }, [toast]);
  useEffect(() => {
    const media = matchMedia("(prefers-color-scheme: dark)");
    const apply = () => {
      document.documentElement.dataset.theme =
        data.preferences.theme === "system"
          ? media.matches
            ? "dark"
            : "light"
          : data.preferences.theme;
    };
    apply();
    media.addEventListener("change", apply);
    return () => media.removeEventListener("change", apply);
  }, [data.preferences.theme]);
  const closePreview = useCallback(() => {
    previewEpoch.current++;
    previewRead.current?.controller.abort();
    previewRead.current = null;
    previewRef.current = null;
    setPreview(null);
  }, []);
  useEffect(() => {
    closePreview();
    setPreviewFolder(null);
    return () => { previewRead.current?.controller.abort(); };
  }, [currentUser.id, closePreview]);
  const openPreview = (image: ImageAsset, collection: ImageAsset[], options?: PreviewCollectionOptions) => {
    closePreview();
    const next = { images: collection, activeId: image.id, options };
    previewRef.current = next;
    setPreview(next);
  };
  const assetsById = useMemo(() => new Map(data.assets.map(image => [image.id, image])), [data.assets]);
  const previewImages = useMemo(() => preview?.images.map(image => assetsById.get(image.id))
    .filter((image): image is ImageAsset => !!image && !!image.trashedAt === (preview?.options?.view === "trash")) ?? [], [preview?.images, preview?.options?.view, assetsById]);
  const selectedImage = preview
    ? previewImages.find(image => image.id === preview.activeId)
    : undefined;
  const previewIndex = previewImages.findIndex(image => image.id === preview?.activeId);
  useEffect(() => {
    const current = previewRef.current;
    if (!current) return;
    if (!previewImages.some(image => image.id === current.activeId)) { closePreview(); return; }
    if (previewImages.length !== current.images.length) {
      const next = { ...current, images: previewImages, options: current.options ? { ...current.options,
        total: Math.max(previewImages.length, (current.options.total ?? current.images.length) - current.images.length + previewImages.length) } : undefined };
      previewRef.current = next;
      setPreview(next);
    }
  }, [previewImages, closePreview]);
  const loadMorePreview = (manual = false): Promise<ImageAsset[] | undefined> => {
    if (previewRead.current) return previewRead.current.promise;
    const current = previewRef.current;
    const cursor = current?.options?.nextCursor;
    if (!current || !cursor || !actions.listImages || (current.loadError && !manual)) return Promise.resolve(undefined);
    const session = previewEpoch.current;
    const controller = new AbortController();
    setPreview(previous => previous ? { ...previous, loading: true, loadError: undefined } : previous);
    const promise = actions.listImages({ view: current.options?.view, folderId: current.options?.folderId, cursor, signal: controller.signal })
      .then(page => {
        if (controller.signal.aborted || session !== previewEpoch.current) return undefined;
        const latest = previewRef.current;
        if (!latest) return undefined;
        const merged = new Map(latest.images.map(image => [image.id, image]));
        for (const image of page.images) merged.set(image.id, image);
        const images = [...merged.values()];
        const next = { ...latest, images, loading: false, loadError: undefined,
          options: { ...latest.options, total: page.total, nextCursor: page.nextCursor } };
        previewRef.current = next;
        setPreview(next);
        return images;
      }).catch((error: unknown) => {
        if (!controller.signal.aborted && session === previewEpoch.current) {
          const message = error instanceof Error ? error.message : "图片加载失败";
          const latest = previewRef.current;
          if (latest) { previewRef.current = { ...latest, loading: false, loadError: message }; setPreview(previewRef.current); }
        }
        return undefined;
      }).finally(() => { if (previewRead.current?.controller === controller) previewRead.current = null; });
    previewRead.current = { controller, promise };
    return promise;
  };
  const switchPreview = (step: number) => {
    const current = previewRef.current;
    if (!current) return;
    const target = current.images.findIndex(image => image.id === current.activeId) + step;
    const select = (images?: ImageAsset[]) => {
      const latest = previewRef.current;
      const image = images?.[target];
      if (!latest || !image) return;
      previewRef.current = { ...latest, activeId: image.id };
      setPreview(previewRef.current);
    };
    if (target >= 0 && target < current.images.length) select(current.images);
    else if (target >= current.images.length) void loadMorePreview().then(select);
  };
  // 详情页原地修改生成的新图直接进入当前集合末尾，并立即切到新图。
  const selectGenerated = useCallback((images: ImageAsset[]) => {
    if (!images.length) return;
    setPreview(current => {
      if (!current) return current;
      const merged = new Map(current.images.map(image => [image.id, image]));
      for (const image of images) merged.set(image.id, image);
      return { ...current, images: [...merged.values()], activeId: images[0].id,
        options: current.options ? { ...current.options,
          total: (current.options.total ?? current.images.length) + images.length } : undefined };
    });
  }, []);
  const newFolder = () => {
    setFolderName("");
    setFolderError("");
    setFolderModal(true);
  };
  async function createFolder() {
    if (savingFolder) return;
    setSavingFolder(true);
    try {
      const f = await actions.createFolder(folderName);
      setFolderModal(false);
      navigate("/gallery/" + f.id);
      notify("文件夹已创建");
    } catch (e) {
      setFolderError(e instanceof Error ? e.message : "创建失败");
    } finally {
      setSavingFolder(false);
    }
  }
  if (!currentUser.id || route === "/login")
    return (
      <LoginPage
        onRegister={async (username, password) => {
          await actions.register(username, password);
          navigate("/create");
        }}
        onLogin={async (username, password) => {
          await actions.signIn(username, password);
          navigate(route === "/login" ? "/create" : route);
        }}
      />
    );
  return (
    <div
      className={`app-shell ${collapsed && !isSettings ? "sidebar-collapsed" : ""}`}
    >
      <Sidebar
        isSettings={isSettings}
        isGallery={isGallery}
        collapsed={collapsed}
        setCollapsed={setCollapsed}
        settingsSection={settingsSection}
        activeFolder={activeFolder}
        navigate={navigate}
        newFolder={newFolder}
        signOut={() => {
          if (dirty.current) setGuardTarget("__logout");
          else actions.signOut();
        }}
        notify={notify}
      />
      <main className={`workspace${!isGallery && !isSettings ? " workbench-workspace" : ""}`}>
        <CreationPage
          key={currentUser.id}
          active={!isGallery && !isSettings}
          sessionIds={sessionIds}
          onSessionTurn={addSessionTurn}
          onPreview={openPreview}
          onFolder={setPreviewFolder}
          notify={notify}
          pendingAttachments={pendingAttachments}
          onAttachmentHandled={() => setPendingAttachments(null)}
        />
        {isGallery && (
          <GalleryPage
            activeFolder={activeFolder}
            onChangeFolder={(f) =>
              navigate("/gallery" + (f === "all" ? "" : "/" + f))
            }
            onCreateFolder={newFolder}
            onCreate={() => navigate("/create")}
            onEdit={images => {
              setPendingAttachments(images);
              navigate("/create");
            }}
            onPreview={openPreview}
            notify={notify}
          />
        )}
        {isSettings && (
          <SettingsPage
            section={settingsSection}
            onNavigate={(s, f) => {
              setRequestUserFilter(f);
              navigate("/settings/" + s);
            }}
            requestUserFilter={requestUserFilter}
            notify={notify}
            onPreview={openPreview}
            onDirtyChange={(d) => {
              dirty.current = d;
            }}
          />
        )}
      </main>
      {folderModal && (
        <Modal
          title="新建文件夹"
          onClose={() => !savingFolder && setFolderModal(false)}
          footer={
            <>
              <button
                className="btn"
                disabled={savingFolder}
                onClick={() => setFolderModal(false)}
              >
                取消
              </button>
              <button
                className="btn btn-primary"
                disabled={!folderName.trim() || savingFolder}
                onClick={() => void createFolder()}
              >
                创建
              </button>
            </>
          }
        >
          <label className="form-field">
            文件夹名称
            <input
              autoFocus
              value={folderName}
              maxLength={60}
              onChange={(e) => {
                setFolderName(e.target.value);
                setFolderError("");
              }}
              onKeyDown={(e) => {
                if (
                  e.key === "Enter" &&
                  !e.nativeEvent.isComposing &&
                  folderName.trim()
                )
                  void createFolder();
              }}
            />
          </label>
          {folderError && (
            <p role="alert" className="field-error">
              {folderError}
            </p>
          )}
        </Modal>
      )}
      {preview && selectedImage && (
        <ImagePreview
          selectedImage={selectedImage}
          previewIndex={previewIndex}
          total={preview.options?.total ?? preview.images.length}
          switchPreview={switchPreview}
          onClose={closePreview}
          notify={notify}
          onGenerated={selectGenerated}
          onSessionTurn={addSessionTurn}
          collection={previewImages}
          hasMore={!!preview.options?.nextCursor}
          loadingMore={preview.loading}
          loadError={preview.loadError}
          onLoadMore={() => { void loadMorePreview(); }}
          onRetryMore={() => { void loadMorePreview(true); }}
        />
      )}
      {previewFolder && (
        <FolderPicker
          imageIds={previewFolder}
          onClose={() => setPreviewFolder(null)}
          notify={notify}
        />
      )}
      {guardTarget && (
        <Modal
          title="放弃未保存的修改？"
          onClose={() => setGuardTarget(null)}
          footer={
            <>
              <button className="btn" onClick={() => setGuardTarget(null)}>
                继续编辑
              </button>
              <button
                className="btn btn-primary"
                onClick={() => {
                  dirty.current = false;
                  const target = guardTarget;
                  setGuardTarget(null);
                  if (target === "__logout") {
                    actions.signOut();
                    location.hash = "/create";
                    setRoute("/create");
                  } else {
                    location.hash = target;
                    setRoute(target);
                  }
                }}
              >
                放弃修改
              </button>
            </>
          }
        >
          <p>尚未保存的价格将不会生效。</p>
        </Modal>
      )}
      {toast && (
        <Toast text={toast.text} action={toast.action} dismissible={toast.options?.dismissible} onClose={() => setToast(null)} />
      )}
    </div>
  );
}
export default function App() {
  return (
    <StudioProvider>
      <StudioApp />
    </StudioProvider>
  );
}
