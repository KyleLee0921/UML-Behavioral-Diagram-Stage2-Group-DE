/** Unified Activity Diagram workspace (Groups Q&T Stage 1 3813259 + scoped mount + UI bugfixes). */
import { forwardRef, useEffect, useImperativeHandle, useRef, useState } from 'react';
import { loadActivityEngine, type ActivityEditorInstance } from '../activity/loadActivityEngine';
import type { DiagramWorkspaceHandle } from '../shared/diagramContract';
import './activity.css';

export interface ActivityWorkspaceProps {
  isActive?: boolean;
}

export const ActivityWorkspace = forwardRef<DiagramWorkspaceHandle, ActivityWorkspaceProps>(
  function ActivityWorkspace({ isActive = true }, ref) {
    const rootRef = useRef<HTMLDivElement>(null);
    const instanceRef = useRef<ActivityEditorInstance | null>(null);
    const pendingImportRef = useRef<{ text: string; filename: string } | null>(null);
    const isActiveRef = useRef(isActive);
    isActiveRef.current = isActive;

    const [loadError, setLoadError] = useState<string | null>(null);
    const [ready, setReady] = useState(false);

    useEffect(() => {
      let cancelled = false;
      loadActivityEngine()
        .then(() => {
          if (cancelled || !rootRef.current) return;
          if (typeof window.mountActivityEditor !== 'function') {
            throw new Error('Activity editor entry point was not registered.');
          }
          const instance = window.mountActivityEditor(rootRef.current, {
            isActive: () => isActiveRef.current,
          });
          instanceRef.current = instance;
          setReady(true);

          if (pendingImportRef.current) {
            const { text, filename } = pendingImportRef.current;
            pendingImportRef.current = null;
            instance.importJsonText(text, filename);
          }
        })
        .catch((err: unknown) => {
          if (!cancelled) {
            setLoadError(err instanceof Error ? err.message : String(err));
          }
        });

      return () => {
        cancelled = true;
        instanceRef.current?.destroy();
        instanceRef.current = null;
      };
    }, []);

    useEffect(() => {
      if (isActive && ready && instanceRef.current) {
        const raf = requestAnimationFrame(() => {
          instanceRef.current?.render();
          instanceRef.current?.fit();
        });
        return () => cancelAnimationFrame(raf);
      }
    }, [isActive, ready]);

    useImperativeHandle(
      ref,
      () => ({
        importJsonText(text: string, filename: string) {
          if (instanceRef.current) {
            instanceRef.current.importJsonText(text, filename);
            requestAnimationFrame(() => instanceRef.current?.fit());
          } else {
            pendingImportRef.current = { text, filename };
          }
        },
        fitToView() {
          instanceRef.current?.fit();
        },
      }),
      [],
    );

    return (
      <div ref={rootRef} className="workspace activity-workspace">
        <nav className="toolbar" role="toolbar" aria-label="Activity diagram toolbar">
          <div className="toolbar-group">
            <select
              id="sample-select"
              aria-label="Activity diagram preset"
              title="Load a preset with automatic or structured layout"
            />
            <button
              type="button"
              data-action="process-algebra"
              title="Create a diagram from process algebra and interaction definitions"
            >
              Process Algebra…
            </button>
            <button type="button" data-action="random" title="Generate a random graph with 30 nodes, 40 edges, and 4 swimlanes">
              Random Graph
            </button>
          </div>

          <div className="toolbar-group">
            <button type="button" data-action="save" className="btn-accent" title="Save to browser storage">
              Save to Browser
            </button>
            <button type="button" data-action="open" title="Open an activity diagram from browser storage">
              Open Browser Save
            </button>
            <button type="button" data-action="import" title="Open JSON and restore saved positions or apply automatic layout">
              Open JSON
            </button>
            <button type="button" data-save-json data-action="export-json" title="Download activity diagram JSON (Ctrl+S)">
              Save JSON
            </button>
            <button type="button" data-action="export-svg" title="Download SVG">
              Export SVG
            </button>
            <button type="button" data-action="export-png" title="Download PNG">
              PNG
            </button>
          </div>

          <div className="toolbar-group">
            <button type="button" data-action="auto-layout" title="Apply swimlane-aware Sugiyama layout again">
              Auto Layout
            </button>
            <button
              type="button"
              data-action="structured-layout"
              title="Apply PrettyAD structured layout from the original process algebra"
              hidden
            >
              Structured Layout
            </button>
            <label className="act-check" title="Find the best swimlane order during automatic layout">
              <input type="checkbox" id="opt-lanes" defaultChecked /> Optimize swimlanes
            </label>
          </div>

          <div className="toolbar-group">
            <button type="button" data-action="mode-add-node" data-mode="addNode" title="Click a swimlane to place a node">
              + Node
            </button>
            <button type="button" data-action="mode-connect" data-mode="connect" title="Click the source node, then the target node">
              + Edge
            </button>
            <button type="button" data-action="add-lane" title="Add swimlane">
              + Swimlane
            </button>
            <button type="button" data-action="add-note" title="Add note">
              + Note
            </button>
            <button type="button" data-action="delete" title="Delete selection (Delete)">
              Delete
            </button>
          </div>

          <div className="toolbar-group">
            <button type="button" data-action="undo" title="Undo (Ctrl+Z)">
              Undo
            </button>
            <button type="button" data-action="redo" title="Redo (Ctrl+Y)">
              Redo
            </button>
          </div>

          <div className="toolbar-group">
            <button type="button" data-action="zoom-out" title="Zoom out">
              −
            </button>
            <span id="zoom-label" className="zoom-badge" aria-label="Activity diagram zoom level">
              100%
            </span>
            <button type="button" data-action="zoom-in" title="Zoom in">
              +
            </button>
            <button type="button" data-action="fit" title="Fit the diagram to the viewport">
              Fit to View
            </button>
          </div>
        </nav>

        <main className="act-main">
          <div id="canvas-wrap">
            <svg
              id="canvas"
              xmlns="http://www.w3.org/2000/svg"
              tabIndex={0}
              aria-label="Activity diagram canvas"
            />
            <div id="mode-hint" hidden />
            <div id="toast" role="status" aria-live="polite" />
            {loadError && <div className="act-load-error">Could not load the activity engine: {loadError}</div>}
          </div>

          <aside id="sidebar">
            <section>
              <h2>Activity Diagram Document</h2>
              <div className="row">
                <label htmlFor="doc-name">Name</label>
                <input id="doc-name" type="text" spellCheck={false} />
              </div>
              <div id="doc-status" className="muted small" />
            </section>
            <section id="props" />
            <section>
              <h2>Layout Metrics</h2>
              <table id="metrics" className="metrics" />
              <div id="layout-info" className="muted small" />
            </section>
            <section className="help">
              <h2>Controls</h2>
              <ul>
                <li>Drag a <b>node</b> to move it or assign it to a different swimlane.</li>
                <li>Drag a <b>swimlane header</b> to reorder it or drag its right edge to resize it.</li>
                <li>Select an <b>edge</b> and drag its square handles to reroute it. Drag from the circle beneath a node to connect it.</li>
                <li>Use the properties panel to edit UML node types, pins, guards, and edge types.</li>
                <li>Use Ctrl+S to download JSON, Ctrl+Z or Ctrl+Y to undo or redo, and Delete to remove the selection.</li>
              </ul>
            </section>
          </aside>
        </main>

        <footer className="status-bar">
          <span role="status" className={loadError ? 'error' : undefined}>
            {loadError
              ? `Load failed: ${loadError}`
              : ready
                ? 'Activity diagram editor ready.'
                : 'Loading the activity diagram editor…'}
          </span>
          <span className="mode-hint">
            33 presets, process algebra import, undo and redo, and JSON, SVG, or PNG export
          </span>
        </footer>

        <dialog id="open-dialog">
          <form method="dialog">
            <h2>Saved Activity Diagrams</h2>
            <ul id="saved-list" />
            <div className="dialog-actions">
              <button value="cancel">Close</button>
            </div>
          </form>
        </dialog>

        <dialog id="pa-dialog">
          <form method="dialog" className="pa-form">
            <h2>Create Activity Diagram from Process Algebra</h2>
            <div className="row wide">
              <label htmlFor="pa-example">Preset</label>
              <select id="pa-example" />
            </div>
            <label htmlFor="pa-source">Process algebra</label>
            <textarea id="pa-source" rows={6} spellCheck={false} />
            <label htmlFor="pa-context">Interaction definitions (JSON)</label>
            <textarea id="pa-context" rows={8} spellCheck={false} />
            <fieldset>
              <legend>Initial layout</legend>
              <label>
                <input type="radio" name="pa-layout" value="structured" defaultChecked /> Structured layout (PrettyAD: loops, regions, and object flows)
              </label>
              <label>
                <input type="radio" name="pa-layout" value="smart" /> Automatic layout (swimlane-aware Sugiyama)
              </label>
            </fieldset>
            <div id="pa-error" className="error" role="alert" />
            <div className="dialog-actions">
              <button value="cancel">Cancel</button>
              <button type="button" id="pa-load" className="primary">
                Create
              </button>
            </div>
          </form>
        </dialog>

        <input type="file" id="file-input" accept=".json,application/json" hidden />
      </div>
    );
  },
);
