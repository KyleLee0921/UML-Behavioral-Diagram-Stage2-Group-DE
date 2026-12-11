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
import { useDiagramInteraction } from '../editor/useDiagramInteraction';
import {
  defaultView,
  DOCUMENT_STORAGE_PREFIX,
  documentForSave,
  makeSubmachineWindowUrl,
  parseStoredView,
  persistSharedDocument,
  persistWindowView,
  readWindowBootstrap,
  VIEW_STORAGE_PREFIX,
  type WindowBootstrap,
} from '../editor/windowSession';
import type { DiagramWorkspaceHandle } from '../shared/diagramContract';
import { downloadFile } from '../shared/download';
import type { LayoutComparison, LayoutDirection, LayoutMetrics, StateMachineDocument } from '../types/graph';
import { DiagnosticsPanel } from './DiagnosticsPanel';
import { DisplayMenu } from './DisplayMenu';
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

function initBootstrap(): WindowBootstrap {
  if (typeof window === 'undefined') {
    return {
      sessionId: 'ssr',
      viewId: 'main-ssr',
      document: null,
      view: defaultView(),
      hasStoredView: false,
    };
  }
  return readWindowBootstrap(window.location.search, window.localStorage);
}

export const StateMachineWorkspace = forwardRef<DiagramWorkspaceHandle, StateMachineWorkspaceProps>(
  function StateMachineWorkspace({ isActive = true }, ref) {
    const [bootstrap] = useState<WindowBootstrap>(initBootstrap);
    const [doc, setDocState] = useState<StateMachineDocument | null>(bootstrap.document);
    const [docName, setDocName] = useState<string>(presets[DEFAULT_PRESET_INDEX]?.name ?? 'state-machine');
    const [selectedPreset, setSelectedPreset] = useState<number>(DEFAULT_PRESET_INDEX);
    const [comparison, setComparison] = useState<LayoutComparison | null>(null);
    const [status, setStatus] = useState({ text: '載入狀態機範例中…', isError: false });
    const [direction, setDirection] = useState<LayoutDirection>('LR');
    const [savedModalOpen, setSavedModalOpen] = useState(false);
    const [savedList, setSavedList] = useState<SavedStateMachineEntry[]>([]);

    const notify = useCallback((text: string) => setStatus({ text, isError: false }), []);

    const setDoc = useCallback(
      (next: StateMachineDocument) => {
        setDocState(next);
        if (typeof window !== 'undefined') {
          try {
            persistSharedDocument(window.localStorage, bootstrap.sessionId, next);
          } catch {
            // Storage may be unavailable or full
          }
        }
      },
      [bootstrap.sessionId],
    );

    const persistView = useCallback(
      (view: WindowBootstrap['view']) => {
        if (typeof window !== 'undefined') {
          try {
            persistWindowView(window.localStorage, bootstrap.sessionId, bootstrap.viewId, view);
          } catch {
            // Ignore storage restrictions
          }
        }
      },
      [bootstrap.sessionId, bootstrap.viewId],
    );

    const openSubmachine = useCallback(
      (regionId: string) => {
        if (typeof window === 'undefined') return;
        if (doc) setDoc(doc);
        const childViewId = `view-${globalThis.crypto?.randomUUID?.() ?? Date.now().toString(36)}`;
        const url = makeSubmachineWindowUrl(window.location.href, bootstrap.sessionId, childViewId, regionId);
        window.open(url, '_blank', 'popup,width=1120,height=780,noopener,noreferrer');
      },
      [bootstrap.sessionId, doc, setDoc],
    );

    const editor = useDiagramInteraction(doc, setDoc, notify, direction, isActive, {
      initialView: bootstrap.view,
      focusedSubmachineId: bootstrap.focusedSubmachineId,
      persistView,
      onOpenSubmachine: openSubmachine,
    });
    const lastMetrics = useRef<LayoutMetrics | null>(null);
    const didInit = useRef(false);

    useEffect(() => {
      if (typeof window === 'undefined') return;
      const url = new URL(window.location.href);
      let changed = false;
      if (!url.searchParams.has('smdDoc')) {
        url.searchParams.set('smdDoc', bootstrap.sessionId);
        changed = true;
      }
      if (!url.searchParams.has('smdView')) {
        url.searchParams.set('smdView', bootstrap.viewId);
        changed = true;
      }
      if (changed) window.history.replaceState(window.history.state, '', url);
    }, [bootstrap.sessionId, bootstrap.viewId]);

    useEffect(() => {
      if (typeof window === 'undefined') return;
      const onStorage = (event: StorageEvent) => {
        if (event.key !== `${DOCUMENT_STORAGE_PREFIX}${bootstrap.sessionId}` || !event.newValue) return;
        try {
          setDocState(backend.loadSavedDocument(event.newValue));
        } catch {
          // Ignore malformed cross-window updates
        }
      };
      window.addEventListener('storage', onStorage);
      return () => window.removeEventListener('storage', onStorage);
    }, [bootstrap.sessionId]);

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

    const open = useCallback(
      (action: string, produce: () => OpenedDocument, nextName?: string) => {
        try {
          const opened = produce();
          setDoc(opened.doc);
          if (nextName) setDocName(sanitizeDiagramName(nextName));
          setComparison(opened.comparison);
          editor.reset();
          const pres = opened.doc.presentation;
          const savedView =
            pres?.views[bootstrap.viewId] ??
            (pres?.activeViewId ? pres.views[pres.activeViewId] : undefined) ??
            (pres ? Object.values(pres.views)[0] : undefined);
          const nextView = savedView ?? defaultView();
          editor.setViewState(nextView);
          if (!savedView) {
            requestAnimationFrame(() => editor.fitToView(opened.doc, nextView));
          }
          notify(opened.notice ?? `${action}完成。`);
        } catch (error) {
          fail(action, error);
        }
      },
      [editor, fail, notify],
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
      if (bootstrap.document) {
        if (bootstrap.focusedSubmachineId && !bootstrap.hasStoredView) {
          requestAnimationFrame(() => editor.fitToView(bootstrap.document!, bootstrap.view));
        }
        notify(
          bootstrap.focusedSubmachineId
            ? `已開啟子機視窗：${bootstrap.focusedSubmachineId}`
            : '已載入共享狀態機文件。',
        );
        return;
      }
      loadPreset(DEFAULT_PRESET_INDEX);
    }, [bootstrap, editor, loadPreset, notify]);

    // Refit nicely when returning to an active tab after resize/load
    useEffect(() => {
      if (isActive && doc) {
        const raf = requestAnimationFrame(() => {
          if (editor.viewport.scale === 1 && editor.viewport.x === 0 && editor.viewport.y === 0) {
            editor.fitToView(doc);
          }
        });
        return () => cancelAnimationFrame(raf);
      }
    }, [isActive, doc, editor]);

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

    const handleSaveBrowser = () => {
      if (!doc) return;
      try {
        const entry = saveStateMachineLayout(docName, doc);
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
        setDoc(loaded);
        setDocName(name);
        setComparison(null);
        editor.reset();
        requestAnimationFrame(() => editor.fitToView(loaded));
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
      const otherViews: Record<string, typeof editor.viewState> = {};
      if (typeof window !== 'undefined') {
        const prefix = `${VIEW_STORAGE_PREFIX}${bootstrap.sessionId}:`;
        for (let i = 0; i < window.localStorage.length; i++) {
          const key = window.localStorage.key(i);
          if (!key?.startsWith(prefix)) continue;
          try {
            const view = parseStoredView(JSON.parse(window.localStorage.getItem(key) ?? 'null'), doc);
            if (view) otherViews[key.slice(prefix.length)] = view;
          } catch {
            // Ignore malformed views from sibling windows
          }
        }
      }
      otherViews[bootstrap.viewId] = editor.viewState;
      const withPresentation = documentForSave(doc, otherViews, bootstrap.viewId);
      const filename = `${sanitizeDiagramName(docName) || SAVE_FILE_NAME.replace('.json', '')}.json`;
      downloadFile(filename, backend.exportDocument(withPresentation), 'application/json');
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
          : '拖曳節點或空白處、滾輪縮放；點選後在右側改屬性，按 Delete 刪除；點連線後可拖轉折點，雙擊新增，右鍵刪除；區域按右鍵收合';

    return (
      <div className="workspace">
        <Toolbar
          presetNames={presets.map((preset) => preset.name)}
          selectedPreset={selectedPreset}
          hasDocument={doc !== null}
          mode={editor.mode}
          element={editor.element}
          direction={direction}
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
          onAutoLayout={() => doc && open('自動排版', () => runAutoLayout(doc, { direction }))}
          onFitView={() => doc && editor.fitToView(doc)}
          onZoomIn={() => editor.zoomBy(1.2)}
          onZoomOut={() => editor.zoomBy(1 / 1.2)}
          onModeChange={editor.setMode}
          onElementChange={editor.setElement}
          onDirectionChange={setDirection}
          hierarchyDepth={editor.viewState.hierarchyDepth}
          onHierarchyDepthChange={editor.setHierarchyDepth}
          focusedSubmachine={Boolean(editor.focusedSubmachineId)}
          showExternalConnections={editor.showExternalConnections}
          onToggleExternalConnections={editor.toggleExternalConnections}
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
            {editor.menu && <DisplayMenu menu={editor.menu} onAction={editor.runMenuAction} />}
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
            <Inspector
              doc={doc}
              selection={editor.selection}
              direction={direction}
              onChange={setDoc}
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
