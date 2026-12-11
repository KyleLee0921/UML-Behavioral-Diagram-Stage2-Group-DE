/** The whole state machine editor, adapted for the Stage 2 unified shell. */
import { forwardRef, useCallback, useEffect, useImperativeHandle, useMemo, useRef, useState } from 'react';
import { backend } from '../editor/backend';
import {
  deleteSavedStateMachine,
  listSavedStateMachines,
  loadStateMachineLayout,
  sanitizeDiagramName,
  saveStateMachineLayout,
  type SavedStateMachineEntry,
} from '../editor/browserStorage';
import { DiagramCanvas } from '../editor/DiagramCanvas';
import { openPreset, presets } from '../editor/presets';
import {
  openExternalGraph,
  openSavedDocument,
  runAutoLayout,
  trackLatestRequest,
  type OpenedDocument,
} from '../editor/session';
import {
  collectViews, defaultView, documentForSave, DOCUMENT_STORAGE_PREFIX, getBrowserStorage,
  makeSubmachineWindowUrl, newId, persistSharedDocument, persistWindowView, readWindowBootstrap,
  sanitizeView,
} from '../editor/windowSession';
import { useDiagramInteraction } from '../editor/useDiagramInteraction';
import type { DiagramWorkspaceHandle } from '../shared/diagramContract';
import { downloadFile } from '../shared/download';
import type { DiagramViewState, LayoutComparison, LayoutDirection, LayoutMetrics, StateMachineDocument } from '../types/graph';
import { DisplayMenu } from './DisplayMenu';
import { Hierarchy } from './Hierarchy';
import { DiagnosticsPanel } from './DiagnosticsPanel';
import { ELEMENT_OPTIONS } from './elementOptions';
import { Inspector } from './Inspector';
import { MetricsPanel } from './MetricsPanel';
import { Toolbar } from './Toolbar';

const SAVE_FILE_NAME = 'state-machine-layout.json';
const SVG_FILE_NAME = 'state-machine-diagram.svg';

export interface StateMachineWorkspaceProps {
  isActive?: boolean;
}

const DEFAULT_PRESET_INDEX = Math.max(
  0,
  presets.findIndex((p) => p.name.includes('uml-nested-orthogonal')),
);

export const StateMachineWorkspace = forwardRef<DiagramWorkspaceHandle, StateMachineWorkspaceProps>(
  function StateMachineWorkspace({ isActive = true }, ref) {
    const [storage] = useState(getBrowserStorage);
    const [initial] = useState(() => readWindowBootstrap(typeof window === 'undefined' ? '' : window.location.search, storage));
    const [session, setSession] = useState({ id: initial.sessionId, viewId: initial.viewId });
    const [doc, setDocState] = useState(initial.document);
    const dirty = useRef(false);
    const setDoc = useCallback((next: StateMachineDocument) => {
      dirty.current = true;
      setDocState(next);
    }, []);
    const [docName, setDocName] = useState<string>(initial.document?.meta?.name ?? presets[DEFAULT_PRESET_INDEX]?.name ?? 'state-machine');
    const [selectedPreset, setSelectedPreset] = useState<number>(DEFAULT_PRESET_INDEX);
    const [comparison, setComparison] = useState<LayoutComparison | null>(null);
    const [status, setStatus] = useState({ text: '載入狀態機範例中…', isError: false });
    const [direction, setDirection] = useState<LayoutDirection>('LR');
    const [savedModalOpen, setSavedModalOpen] = useState(false);
    const [savedList, setSavedList] = useState<SavedStateMachineEntry[]>([]);

    const notify = useCallback((text: string) => setStatus({ text, isError: false }), []);
    const editor = useDiagramInteraction(doc, setDoc, notify, direction, isActive, initial.view);
    const lastMetrics = useRef<LayoutMetrics | null>(null);
    const didInit = useRef(false);

    const metrics = useMemo(() => {
      if (!doc) {
        lastMetrics.current = null;
        return null;
      }
      if (editor.isDragging && lastMetrics.current) {
        return lastMetrics.current;
      }
      const evaluated = backend.evaluateLayout(doc);
      lastMetrics.current = evaluated;
      return evaluated;
    }, [doc, editor.isDragging]);

    const fail = useCallback(
      (action: string, error: unknown) =>
        setStatus({ text: `${action}失敗：${error instanceof Error ? error.message : String(error)}`, isError: true }),
      [],
    );

    useEffect(() => {
      if (!storage || !doc || editor.isDragging || !dirty.current) return;
      try {
        persistSharedDocument(storage, session.id, doc);
        dirty.current = false;
      } catch (error) {
        fail('同步狀態機', error);
      }
    }, [doc, editor.isDragging, fail, session.id, storage]);

    useEffect(() => {
      if (!storage || !doc) return;
      try {
        persistWindowView(storage, session.id, session.viewId, sanitizeView(editor.viewState, doc));
      } catch {
        // The explicit file save remains available when browser storage is full.
      }
      const url = new URL(location.href);
      url.searchParams.set('smdDoc', session.id);
      url.searchParams.set('smdView', session.viewId);
      if (editor.viewState.focusedSubmachineId) url.searchParams.set('submachine', editor.viewState.focusedSubmachineId);
      else url.searchParams.delete('submachine');
      if (url.href !== location.href) history.replaceState(history.state, '', url);
    }, [doc, editor.viewState, session, storage]);

    useEffect(() => {
      const sync = (event: StorageEvent) => {
        if (event.storageArea !== storage || event.key !== DOCUMENT_STORAGE_PREFIX + session.id ||
          !event.newValue || dirty.current) return;
        try {
          const next = backend.loadSavedDocument(event.newValue);
          setDocState(next);
          setComparison(null);
          editor.reset();
          editor.setViewState(sanitizeView(editor.viewState, next));
        } catch (error) {
          fail('同步狀態機', error);
        }
      };
      window.addEventListener('storage', sync);
      return () => window.removeEventListener('storage', sync);
    }, [editor.reset, editor.setViewState, editor.viewState, fail, session.id, storage]);

    const openSubmachine = (regionId: string) => {
      if (!doc || !storage) {
        fail('開啟新視窗', '瀏覽器儲存空間無法使用。');
        return;
      }
      try {
        if (dirty.current || !storage.getItem(DOCUMENT_STORAGE_PREFIX + session.id)) {
          persistSharedDocument(storage, session.id, doc);
          dirty.current = false;
        }
        const url = makeSubmachineWindowUrl(location.href, session.id, newId(), regionId);
        const popup = window.open(url, '_blank', 'popup,width=1100,height=780');
        if (!popup) throw new Error('請允許彈出式視窗，或在階層導覽中切換視圖。');
        popup.opener = null;
      } catch (error) {
        fail('開啟新視窗', error);
      }
    };

    const open = useCallback(
      (action: string, produce: () => OpenedDocument, nextName?: string, replace = true) => {
        try {
          const opened = produce();
          if (replace) {
            const presentation = opened.doc.presentation;
            const activeId = presentation?.activeViewId ?? Object.keys(presentation?.views ?? {})[0];
            const savedView = activeId ? presentation?.views[activeId] : undefined;
            const id = newId();
            setSession({ id, viewId: activeId ?? 'main-' + id });
            const view = savedView ?? defaultView();
            editor.setViewState(view);
            if (!savedView) requestAnimationFrame(() => editor.fitToView(opened.doc, view));
          }
          const model = nextName ? { ...opened.doc, meta: { ...opened.doc.meta, name: sanitizeDiagramName(nextName) } } : opened.doc;
          setDoc(model);
          if (nextName) setDocName(sanitizeDiagramName(nextName));
          setComparison(opened.comparison);
          editor.reset();
          if (!replace) requestAnimationFrame(() => editor.fitToView(opened.doc));
          notify(opened.notice ?? `${action}完成。`);
        } catch (error) {
          fail(action, error);
        }
      },
      [editor, fail, notify, setDoc],
    );

    const [startOpenRequest] = useState(trackLatestRequest);

    const openFile = (action: string, file: File, parse: (text: string) => OpenedDocument) => {
      const isLatest = startOpenRequest();
      file.text().then(
        (text) => {
          if (isLatest()) open(action, () => parse(text), file.name.replace(/(\.smd)?\.json$/i, ''));
        },
        (error: unknown) => {
          if (isLatest()) fail(action, error);
        },
      );
    };

    const loadPreset = useCallback(
      (index: number) => {
        startOpenRequest();
        const preset = presets[index] ?? presets[0];
        setSelectedPreset(index);
        open(
          '載入範例',
          () => {
            const opened = openPreset(preset);
            return direction === 'TB' && opened.comparison ? runAutoLayout(opened.doc, { direction }) : opened;
          },
          preset.name.replace(/(\.smd)?\.json$/i, ''),
        );
      },
      [direction, open, startOpenRequest],
    );

    useEffect(() => {
      if (didInit.current) return;
      didInit.current = true;
      if (initial.document) {
        notify('已還原狀態機視窗。');
        if (!initial.hasSavedView) requestAnimationFrame(() => editor.fitToView(initial.document!, initial.view));
      } else {
        loadPreset(DEFAULT_PRESET_INDEX);
      }
    }, [editor, initial, loadPreset, notify]);

    useImperativeHandle(
      ref,
      () => ({
        importJsonText(text: string, filename: string) {
          startOpenRequest();
          const baseName = filename.replace(/(\.smd)?\.json$/i, '') || 'imported-state-machine';
          open(
            'Smart Open 匯入狀態機',
            () => {
              const parsed = JSON.parse(text) as { layoutApplied?: unknown; schemaVersion?: unknown };
              if (parsed.layoutApplied === true && (parsed.schemaVersion === '1.0' || parsed.schemaVersion === '1.1')) {
                return openSavedDocument(text);
              }
              return openExternalGraph(text, { direction });
            },
            baseName,
          );
        },
        fitToView() {
          if (doc) editor.fitToView(doc);
        },
      }),
      [direction, doc, editor, open, startOpenRequest],
    );

    const prepareSave = (target: StateMachineDocument) => documentForSave(
      target,
      { ...collectViews(storage, session.id, target), [session.viewId]: sanitizeView(editor.viewState, target) },
      session.viewId,
    );

    const restoreView = (view: DiagramViewState) => {
      if (!doc) return;
      editor.reset();
      editor.setViewState(sanitizeView(view, doc));
    };

    const focusRegion = (id?: string) => {
      if (!doc) return;
      const view = { ...editor.viewState, focusedSubmachineId: id };
      restoreView(view);
      editor.fitToView(doc, view);
    };

    const handleSaveBrowser = () => {
      if (!doc) return;
      try {
        const entry = saveStateMachineLayout(docName, prepareSave(doc));
        notify(`已儲存「${entry.name}」至瀏覽器 (${new Date(entry.savedAt).toLocaleTimeString()})。`);
      } catch (error) {
        fail('瀏覽器儲存', error);
      }
    };

    const handleOpenSavedDrawer = () => {
      setSavedList(listSavedStateMachines());
      setSavedModalOpen(true);
    };

    const handleLoadBrowserEntry = (name: string) => {
      try {
        const loaded = loadStateMachineLayout(name);
        if (!loaded) {
          fail('讀取瀏覽器存檔', new Error(`找不到存檔「${name}」`));
          return;
        }
        startOpenRequest();
        open('讀取瀏覽器存檔', () => ({ doc: loaded, comparison: null }), name);
        setSavedModalOpen(false);
        notify(`已從瀏覽器原樣還原「${name}」（未重新排版）。`);
      } catch (error) {
        fail('讀取瀏覽器存檔', error);
      }
    };

    const handleDeleteBrowserEntry = (name: string) => {
      deleteSavedStateMachine(name);
      setSavedList(listSavedStateMachines());
    };

    const save = () => {
      if (!doc) return;
      const filename = `${sanitizeDiagramName(docName) || SAVE_FILE_NAME.replace('.json', '')}.json`;
      downloadFile(filename, backend.exportDocument(prepareSave(doc)), 'application/json');
      notify(`已匯出 ${filename}。`);
    };

    const exportImage = async () => {
      if (!doc) return;
      const graph = editor.graph;
      try {
        const { exportSvg } = await import('../editor/exportSvg');
        const filename = `${sanitizeDiagramName(docName) || SVG_FILE_NAME.replace('.svg', '')}.svg`;
        downloadFile(filename, exportSvg(graph), 'image/svg+xml;charset=utf-8');
        notify(`已匯出 ${filename}。`);
      } catch (error) {
        fail('匯出 SVG', error);
      }
    };

    const elementName = ELEMENT_OPTIONS.find((option) => option.value === editor.element)?.label;
    const modeHint =
      editor.mode === 'add-state'
        ? `點畫布放置「${elementName}」（Esc 取消）`
        : editor.mode === 'add-transition'
          ? editor.pendingSource
            ? '再點目標狀態或複合狀態；點同一個會建立自環（Esc 取消）'
            : '先點來源狀態或複合狀態（Esc 取消）'
          : '拖曳節點或空白處、滾輪縮放；點選後在右側改屬性，按 Delete 刪除；點連線後可拖轉折點，雙擊新增，右鍵刪除；區域按右鍵切換顯示模式，畫布聚焦時可按 1、2、3 切換階層';

    return (
      <div className="workspace">
        <Toolbar
          presetNames={presets.map((preset) => preset.name)}
          selectedPreset={selectedPreset}
          hasDocument={doc !== null}
          mode={editor.mode}
          element={editor.element}
          direction={direction}
          hierarchyDepth={editor.viewState.hierarchyDepth}
          onHierarchyDepth={editor.setHierarchyDepth}
          showExternalConnections={editor.viewState.focusedSubmachineId ? editor.viewState.showExternalConnections : undefined}
          onToggleExternalConnections={editor.toggleExternalConnections}
          zoomPercent={Math.round(editor.viewport.scale * 100)}
          onSelectPreset={setSelectedPreset}
          onLoadPreset={loadPreset}
          onSaveBrowser={handleSaveBrowser}
          onOpenSavedDrawer={handleOpenSavedDrawer}
          onImportExternal={(file) =>
            openFile('匯入外部 JSON', file, (text) => openExternalGraph(text, { direction }))
          }
          onSave={save}
          onLoadSaved={(file) => openFile('載入儲存檔', file, openSavedDocument)}
          onExportSvg={exportImage}
          onAutoLayout={() => doc && open('自動排版', () => runAutoLayout(doc, { direction }), undefined, false)}
          onFitView={() => doc && editor.fitToView(doc)}
          onZoomIn={() => editor.zoomBy(1.2)}
          onZoomOut={() => editor.zoomBy(1 / 1.2)}
          onModeChange={editor.setMode}
          onElementChange={editor.setElement}
          onDirectionChange={setDirection}
        />
        <main className="app-main">
          <section className="canvas-area">
            <DiagramCanvas
              svgRef={editor.svgRef}
              graph={editor.graph}
              viewport={editor.viewport}
              selection={editor.selection}
              mode={editor.mode}
              pendingSource={editor.pendingSource}
              handlers={editor.handlers}
            />
            {!doc && <p className="canvas-hint">載入範例或匯入外部 JSON 開始</p>}
            {editor.menu && (
              <DisplayMenu menu={editor.menu} onClose={editor.closeMenu}
                onAction={action => editor.runMenuAction(action, openSubmachine)} />
            )}
          </section>
          <div className="side-panel">
            <section className="panel-card">
              <h2>狀態機文件</h2>
              <label className="inline-field">
                <span>名稱</span>
                <input
                  type="text"
                  value={docName}
                  onChange={(e) => setDocName(e.target.value)}
                  spellCheck={false}
                />
              </label>
            </section>
            {doc && <Hierarchy doc={doc} graph={editor.graph} focus={editor.viewState.focusedSubmachineId}
              onFocus={focusRegion} onOpen={openSubmachine} onRestore={restoreView} />}
            <Inspector
              doc={doc}
              selection={editor.selection}
              direction={direction}
              onChange={setDoc}
              regionMode={editor.regionMode}
              onToggleCollapse={editor.toggleCollapse}
              onDelete={editor.remove}
            />
            <DiagnosticsPanel doc={doc} onSelect={editor.reveal} />
            <MetricsPanel current={metrics} comparison={comparison} />
          </div>
        </main>
        <footer className="status-bar">
          <span role="status" className={status.isError ? 'error' : undefined}>
            {status.text}
          </span>
          <span className="mode-hint">{modeHint}</span>
        </footer>

        {savedModalOpen && (
          <div className="unified-modal-backdrop" role="dialog" aria-modal="true" aria-label="開啟已儲存的狀態機">
            <div className="unified-modal">
              <div className="unified-modal-head">
                <h3>開啟已儲存的狀態機（瀏覽器）</h3>
                <button type="button" onClick={() => setSavedModalOpen(false)}>
                  關閉
                </button>
              </div>
              {savedList.length === 0 ? (
                <p className="muted-note">尚未儲存任何狀態機排版。請先點擊「Save to Browser」。</p>
              ) : (
                <ul className="saved-items-list">
                  {savedList.map((item) => (
                    <li key={item.name}>
                      <div>
                        <strong>{item.name}</strong>
                        <div className="saved-meta">
                          {item.savedAt ? new Date(item.savedAt).toLocaleString() : ''}
                        </div>
                      </div>
                      <div className="saved-actions">
                        <button type="button" onClick={() => handleLoadBrowserEntry(item.name)}>
                          開啟
                        </button>
                        <button type="button" onClick={() => handleDeleteBrowserEntry(item.name)}>
                          刪除
                        </button>
                      </div>
                    </li>
                  ))}
                </ul>
              )}
            </div>
          </div>
        )}
      </div>
    );
  },
);
