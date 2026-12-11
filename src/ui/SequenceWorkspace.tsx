/** Unified Sequence Diagram workspace (Groups J&K latest ce23186 + Zoom/Fit + Smart Open). */
import { forwardRef, useCallback, useEffect, useImperativeHandle, useRef, useState } from 'react';
import { mountEditor } from '../sequence/editor/svgEditor.js';
import { computeInitialLayout } from '../sequence/layout/layoutEngine.js';
import {
  deleteSavedLayout,
  listSavedDiagramIds,
  loadLayout,
  loadOrComputeLayout,
  parseImportedJson,
  saveLayout,
  serializeLayout,
} from '../sequence/persistence/storage.js';
import { BUILTIN_DEMOS } from '../sequence/shared/demos.js';
import type {
  SequenceEditorHandle,
  SequenceLayoutModel,
  SequenceRawDiagram,
} from '../sequence/types';
import type { DiagramWorkspaceHandle } from '../shared/diagramContract';
import { downloadFile } from '../shared/download';
import { FileButton } from './FileButton';
import '../sequence/editor/editor.css';

export interface SequenceWorkspaceProps {
  isActive?: boolean;
}

export const SequenceWorkspace = forwardRef<DiagramWorkspaceHandle, SequenceWorkspaceProps>(
  function SequenceWorkspace({ isActive = true }, ref) {
    const canvasHostRef = useRef<HTMLDivElement>(null);
    const editorRef = useRef<SequenceEditorHandle | null>(null);
    const currentRawRef = useRef<SequenceRawDiagram | null>(null);
    const openedModelRef = useRef<SequenceLayoutModel | null>(null);
    const isActiveRef = useRef(isActive);
    isActiveRef.current = isActive;

    const [selectedPreset, setSelectedPreset] = useState(0);
    const [modelSummary, setModelSummary] = useState<SequenceLayoutModel | null>(null);
    const [zoomPercent, setZoomPercent] = useState(100);
    const [isDirty, setIsDirty] = useState(false);
    const [status, setStatus] = useState({ text: 'Loading sequence diagram preset…', isError: false });
    const [savedModalOpen, setSavedModalOpen] = useState(false);
    const [savedIds, setSavedIds] = useState<string[]>([]);

    const ensureEditor = useCallback((model: SequenceLayoutModel) => {
      if (editorRef.current) {
        editorRef.current.setModel(model);
      } else if (canvasHostRef.current) {
        editorRef.current = mountEditor(canvasHostRef.current, model, {
          isActive: () => isActiveRef.current,
          onScaleChange(nextScale) {
            setZoomPercent(Math.round(nextScale * 100));
          },
          onChange(nextModel) {
            setModelSummary(nextModel);
            setIsDirty(true);
            setStatus({ text: 'Unsaved changes. Use Save to Browser or Ctrl+S to download JSON.', isError: false });
          },
        });
      }
    }, []);

    const openPresetByIndex = useCallback(
      (index: number) => {
        const preset = BUILTIN_DEMOS[index] ?? BUILTIN_DEMOS[0];
        const rawCopy = JSON.parse(JSON.stringify(preset.raw)) as SequenceRawDiagram;
        currentRawRef.current = rawCopy;

        const { model, source } = loadOrComputeLayout(rawCopy, computeInitialLayout);
        openedModelRef.current = JSON.parse(JSON.stringify(model)) as SequenceLayoutModel;
        setSelectedPreset(index);
        setModelSummary(model);
        setIsDirty(false);
        ensureEditor(model);

        if (source === 'saved') {
          const savedTime = model.savedAt ? ` (${new Date(model.savedAt).toLocaleTimeString()})` : '';
          setStatus({ text: `Restored layout "${model.diagramId}"${savedTime}`, isError: false });
        } else {
          const unwanted = model.layoutMeta?.cost?.unwantedLifelines;
          const info = unwanted !== undefined ? `, unrelated lifelines: ${unwanted}` : '';
          setStatus({
            text: `Automatically laid out "${model.diagramId}" (${model.layoutMeta?.orderingMethod ?? 'auto'}${info})`,
            isError: false,
          });
        }
      },
      [ensureEditor],
    );

    const importJsonText = useCallback(
      (text: string, filename: string) => {
        try {
          const { model, source } = parseImportedJson(text, computeInitialLayout);
          currentRawRef.current = null;
          openedModelRef.current = JSON.parse(JSON.stringify(model)) as SequenceLayoutModel;
          ensureEditor(model);
          setModelSummary(model);
          setIsDirty(true);
          const kindMsg =
            source === 'imported-layout'
              ? `Restored sequence diagram "${model.diagramId}" without re-layout.`
              : source === 'imported-pretty'
                ? `Imported and laid out "${model.diagramId}" via the Pretty adapter (${filename})`
                : `Imported and automatically laid out "${model.diagramId}".`;
          setStatus({ text: kindMsg, isError: false });
        } catch (err) {
          setStatus({
            text: `Import failed: ${err instanceof Error ? err.message : String(err)}`,
            isError: true,
          });
        }
      },
      [ensureEditor],
    );

    useEffect(() => {
      openPresetByIndex(0);
      return () => {
        editorRef.current?.destroy();
        editorRef.current = null;
      };
    }, [openPresetByIndex]);

    useImperativeHandle(
      ref,
      () => ({
        importJsonText,
        fitToView() {
          editorRef.current?.fitToContainer();
        },
      }),
      [importJsonText],
    );

    const handleSaveBrowser = () => {
      if (!editorRef.current) return;
      const saved = saveLayout(editorRef.current.getModel());
      openedModelRef.current = JSON.parse(JSON.stringify(saved)) as SequenceLayoutModel;
      setModelSummary(saved);
      setIsDirty(false);
      setStatus({
        text: `Saved "${saved.diagramId}" to browser storage (${saved.savedAt ? new Date(saved.savedAt).toLocaleTimeString() : 'just now'})`,
        isError: false,
      });
    };

    const handleOpenSavedDrawer = () => {
      setSavedIds(listSavedDiagramIds());
      setSavedModalOpen(true);
    };

    const handleLoadSavedId = (diagramId: string) => {
      const loaded = loadLayout(diagramId);
      if (!loaded) {
        setStatus({ text: `No saved sequence diagram named "${diagramId}".`, isError: true });
        return;
      }
      const presetIdx = BUILTIN_DEMOS.findIndex((d) => d.id === diagramId);
      currentRawRef.current = presetIdx >= 0 ? (JSON.parse(JSON.stringify(BUILTIN_DEMOS[presetIdx].raw)) as SequenceRawDiagram) : null;
      if (presetIdx >= 0) setSelectedPreset(presetIdx);
      openedModelRef.current = JSON.parse(JSON.stringify(loaded)) as SequenceLayoutModel;
      ensureEditor(loaded);
      setModelSummary(loaded);
      setIsDirty(false);
      setSavedModalOpen(false);
      setStatus({ text: `Restored "${diagramId}" from browser storage without re-layout.`, isError: false });
    };

    const handleDeleteSavedId = (diagramId: string) => {
      deleteSavedLayout(diagramId);
      setSavedIds(listSavedDiagramIds());
    };

    const handleResetLayout = () => {
      if (!editorRef.current) return;
      if (currentRawRef.current) {
        deleteSavedLayout(currentRawRef.current.diagramId);
        const fresh = computeInitialLayout(currentRawRef.current);
        editorRef.current.setModel(fresh);
        openedModelRef.current = JSON.parse(JSON.stringify(fresh)) as SequenceLayoutModel;
        setModelSummary(fresh);
        setIsDirty(false);
        setStatus({ text: `Recalculated the lifeline order for "${fresh.diagramId}".`, isError: false });
      } else if (openedModelRef.current) {
        const reverted = JSON.parse(JSON.stringify(openedModelRef.current)) as SequenceLayoutModel;
        editorRef.current.setModel(reverted);
        setModelSummary(reverted);
        setIsDirty(false);
        setStatus({ text: `Restored the original layout of "${reverted.diagramId}".`, isError: false });
      }
    };

    const handleExportJson = () => {
      if (!editorRef.current) return;
      const model = editorRef.current.getModel();
      const filename = `${model.diagramId || 'sequence-diagram'}-layout.json`;
      downloadFile(filename, serializeLayout(model), 'application/json');
      setStatus({ text: `Exported ${filename}`, isError: false });
    };

    const handleExportSvg = () => {
      if (!editorRef.current) return;
      const model = editorRef.current.getModel();
      const filename = `${model.diagramId || 'sequence-diagram'}.svg`;
      downloadFile(filename, editorRef.current.exportSvg(), 'image/svg+xml;charset=utf-8');
      setStatus({ text: `Exported ${filename}`, isError: false });
    };

    const handleImportFile = (file: File) => {
      file.text().then(
        (text) => importJsonText(text, file.name),
        (err: unknown) =>
          setStatus({
            text: `Could not read file: ${err instanceof Error ? err.message : String(err)}`,
            isError: true,
          }),
      );
    };

    const handleZoomBy = (factor: number) => {
      if (!editorRef.current) return;
      editorRef.current.setScale(editorRef.current.getScale() * factor);
    };

    const cost = modelSummary?.layoutMeta?.cost;

    return (
      <div className="workspace sequence-workspace">
        <nav className="toolbar" aria-label="Sequence diagram toolbar">
          <div className="toolbar-group">
            <select
              aria-label="Sequence diagram preset"
              value={selectedPreset}
              onChange={(event) => openPresetByIndex(Number(event.target.value))}
            >
              {BUILTIN_DEMOS.map((demo, idx) => (
                <option key={demo.id} value={idx}>
                  {demo.name}
                </option>
              ))}
            </select>
          </div>

          <div className="toolbar-group">
            <button
              type="button"
              className={isDirty ? 'btn-accent is-dirty' : 'btn-accent'}
              onClick={handleSaveBrowser}
              title="Save the current layout to browser storage"
            >
              Save to Browser
            </button>
            <button type="button" onClick={handleOpenSavedDrawer} title="Open a sequence diagram from browser storage">
              Open Browser Save
            </button>
            <FileButton
              label="Open JSON"
              onFile={handleImportFile}
              title="Open Sequence LayoutModel, RawDiagram, or Pretty Sequence JSON"
            />
            <button type="button" data-save-json onClick={handleExportJson} title="Download sequence diagram JSON (Ctrl+S)">
              Save JSON
            </button>
            <button type="button" onClick={handleExportSvg} title="Export a standalone UML 2.5.1 SVG">
              Export SVG
            </button>
          </div>

          <div className="toolbar-group">
            <button type="button" onClick={handleResetLayout} title="Recalculate the lifeline order">
              Auto Layout
            </button>
          </div>

          <div className="toolbar-group">
            <button type="button" onClick={() => editorRef.current?.openAddLifeline()}>
              + Lifeline
            </button>
            <button type="button" onClick={() => editorRef.current?.openAddMessage()}>
              + Message
            </button>
            <button type="button" onClick={() => editorRef.current?.startDrawMode('alt')}>
              + Fragment
            </button>
            <button type="button" onClick={() => editorRef.current?.startDrawMode('ref')}>
              + Ref
            </button>
          </div>

          <div className="toolbar-group">
            <button type="button" onClick={() => handleZoomBy(1 / 1.15)} title="Zoom out">
              −
            </button>
            <span className="zoom-badge" aria-label="Sequence diagram zoom level">
              {zoomPercent}%
            </span>
            <button type="button" onClick={() => handleZoomBy(1.15)} title="Zoom in">
              +
            </button>
            <button type="button" onClick={() => editorRef.current?.fitToContainer()} title="Fit the diagram to the viewport">
              Fit to View
            </button>
          </div>
        </nav>

        <main className="app-main">
          <section className="canvas-area sequence-canvas-area">
            <div ref={canvasHostRef} className="sequence-canvas-host" />
          </section>

          <div className="side-panel">
            <section className="panel-card">
              <h2>Sequence Diagram Details</h2>
              {modelSummary ? (
                <dl className="summary-list">
                  <div>
                    <dt>ID</dt>
                    <dd>{modelSummary.diagramId}</dd>
                  </div>
                  {modelSummary.title && (
                    <div>
                      <dt>Title</dt>
                      <dd>{modelSummary.title}</dd>
                    </div>
                  )}
                  <div>
                    <dt>Lifelines</dt>
                    <dd>{modelSummary.lifelines.length}</dd>
                  </div>
                  <div>
                    <dt>Messages</dt>
                    <dd>{modelSummary.messages.length}</dd>
                  </div>
                  <div>
                    <dt>Fragments</dt>
                    <dd>{modelSummary.fragments.length}</dd>
                  </div>
                  <div>
                    <dt>Refs</dt>
                    <dd>{modelSummary.references?.length ?? 0}</dd>
                  </div>
                </dl>
              ) : (
                <p className="muted-note">No diagram loaded.</p>
              )}
            </section>

            {cost && (
              <section className="panel-card">
                <h2>Automatic Ordering Metrics</h2>
                <dl className="summary-list">
                  <div>
                    <dt>Optimization method</dt>
                    <dd>{modelSummary?.layoutMeta?.orderingMethod ?? 'auto'}</dd>
                  </div>
                  <div>
                    <dt>Total cost</dt>
                    <dd>{cost.total}</dd>
                  </div>
                  <div>
                    <dt>Total fragment width</dt>
                    <dd>{cost.fragmentWidth}</dd>
                  </div>
                  <div>
                    <dt>Total message span</dt>
                    <dd>{cost.messageLength}</dd>
                  </div>
                  <div>
                    <dt>Unrelated lifeline crossings</dt>
                    <dd>{cost.unwantedLifelines}</dd>
                  </div>
                </dl>
              </section>
            )}

            <section className="panel-card">
              <h2>Controls</h2>
              <ul className="hint-list">
                <li>Drag a <b>lifeline</b> horizontally to reorder it and resize fragments.</li>
                <li>Drag a <b>message</b> vertically to change its order. Double-click to edit its name and UML arrow type.</li>
                <li>Drag a <b>fragment</b> by its tab to move it, its lower-right corner to resize it, or a dashed line to move an operand boundary.</li>
                <li><b>Right-click</b> the canvas background to add a combined fragment or reference.</li>
                <li>Use the <b>mouse wheel</b> to zoom, drag the background to pan, or use the toolbar and <b>Fit to View</b>.</li>
              </ul>
            </section>
          </div>
        </main>

        <footer className="status-bar">
          <span role="status" className={status.isError ? 'error' : undefined}>
            {status.text}
          </span>
          <span className="mode-hint">
            Drag lifelines and messages to reposition them. Double-click to edit and right-click to add a fragment.
          </span>
        </footer>

        {savedModalOpen && (
          <div className="unified-modal-backdrop" role="dialog" aria-modal="true" aria-label="Saved Sequence Diagrams">
            <div className="unified-modal">
              <div className="unified-modal-head">
                <h3>Saved Sequence Diagrams</h3>
                <button type="button" onClick={() => setSavedModalOpen(false)}>
                  Close
                </button>
              </div>
              {savedIds.length === 0 ? (
                <p className="muted-note">No saved sequence diagrams. Select Save to Browser to add one.</p>
              ) : (
                <ul className="saved-items-list">
                  {savedIds.map((id) => (
                    <li key={id}>
                      <strong>{id}</strong>
                      <div className="saved-actions">
                        <button type="button" onClick={() => handleLoadSavedId(id)}>
                          Open
                        </button>
                        <button type="button" onClick={() => handleDeleteSavedId(id)}>
                          Delete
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
