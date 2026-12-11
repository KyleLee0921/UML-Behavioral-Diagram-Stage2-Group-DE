import type { ElementChoice } from '../editor/editorActions';
import type { Mode } from '../editor/useDiagramInteraction';
import type { DiagramViewState, LayoutDirection } from '../types/graph';
import { ELEMENT_OPTIONS } from './elementOptions';
import { FileButton } from './FileButton';

export interface ToolbarProps {
  presetNames: string[];
  selectedPreset: number;
  hasDocument: boolean;
  mode: Mode;
  element: ElementChoice;
  direction: LayoutDirection;
  zoomPercent: number;
  hierarchyDepth: DiagramViewState['hierarchyDepth'];
  onHierarchyDepth: (depth: DiagramViewState['hierarchyDepth']) => void;
  showExternalConnections?: boolean;
  onToggleExternalConnections: () => void;
  onSelectPreset: (index: number) => void;
  onLoadPreset: (index: number) => void;
  onSaveBrowser: () => void;
  onOpenSavedDrawer: () => void;
  onImportExternal: (file: File) => void;
  onSave: () => void;
  onLoadSaved: (file: File) => void;
  onExportSvg: () => void;
  onAutoLayout: () => void;
  onFitView: () => void;
  onZoomIn: () => void;
  onZoomOut: () => void;
  onModeChange: (mode: Mode) => void;
  onElementChange: (element: ElementChoice) => void;
  onDirectionChange: (direction: LayoutDirection) => void;
}

export function Toolbar(props: ToolbarProps) {
  const toggle = (mode: Mode) => props.onModeChange(props.mode === mode ? 'select' : mode);

  return (
    <nav className="toolbar" aria-label="State machine toolbar">
      <div className="toolbar-group">
        <select
          aria-label="State machine preset"
          value={props.selectedPreset}
          onChange={(event) => {
            const idx = Number(event.target.value);
            props.onSelectPreset(idx);
            props.onLoadPreset(idx);
          }}
        >
          {props.presetNames.map((name, index) => (
            <option key={name} value={index}>
              {name}
            </option>
          ))}
        </select>
        <button type="button" onClick={() => props.onLoadPreset(props.selectedPreset)}>
          Load Preset
        </button>
      </div>

      <div className="toolbar-group">
        <button
          type="button"
          className="btn-accent"
          onClick={props.onSaveBrowser}
          disabled={!props.hasDocument}
          title="Save the current layout to browser storage"
        >
          Save to Browser
        </button>
        <button type="button" onClick={props.onOpenSavedDrawer} title="Open a state machine layout from browser storage">
          Open Browser Save
        </button>
        <FileButton label="Import External JSON" onFile={props.onImportExternal} title="Import external graph JSON or .smd.json and apply automatic layout" />
        <button
          type="button"
          data-save-json
          onClick={props.onSave}
          disabled={!props.hasDocument}
          title="Download state machine JSON (Ctrl+S)"
        >
          Save JSON
        </button>
        <FileButton label="Open JSON" onFile={props.onLoadSaved} title="Restore a state machine JSON file with its saved layout" />
        <button type="button" onClick={props.onExportSvg} disabled={!props.hasDocument} title="Export a standalone UML SVG">
          Export SVG
        </button>
      </div>

      <div className="toolbar-group">
        <select
          aria-label="Layout direction"
          value={props.direction}
          onChange={(event) => props.onDirectionChange(event.target.value === 'TB' ? 'TB' : 'LR')}
        >
          <option value="LR">Left to right (LR)</option>
          <option value="TB">Top to bottom (TB)</option>
        </select>
        <button type="button" onClick={props.onAutoLayout} disabled={!props.hasDocument}>
          Auto Layout
        </button>
      </div>

      <div className="toolbar-group">
        <select
          aria-label="Element type"
          value={props.element}
          onChange={(event) => {
            const next = ELEMENT_OPTIONS.find((option) => option.value === event.target.value);
            if (next) props.onElementChange(next.value);
          }}
        >
          {ELEMENT_OPTIONS.map((option) => (
            <option key={option.value} value={option.value}>
              {option.label}
            </option>
          ))}
        </select>
        <button
          type="button"
          aria-pressed={props.mode === 'add-state'}
          onClick={() => toggle('add-state')}
          disabled={!props.hasDocument}
        >
          + Element
        </button>
        <button
          type="button"
          aria-pressed={props.mode === 'add-transition'}
          onClick={() => toggle('add-transition')}
          disabled={!props.hasDocument}
        >
          + Transition
        </button>
      </div>

      <div className="toolbar-group" role="group" aria-label="Hierarchy depth">
        <span>Hierarchy</span>
        {([1, 2, 3] as const).map(depth => (
          <button key={depth} type="button" aria-pressed={props.hierarchyDepth === depth}
            disabled={!props.hasDocument} onClick={() => props.onHierarchyDepth(depth)}>
            {depth}
          </button>
        ))}
        {props.showExternalConnections !== undefined && (
          <button type="button" aria-pressed={props.showExternalConnections}
            onClick={props.onToggleExternalConnections}>External Connections</button>
        )}
      </div>

      <div className="toolbar-group">
        <button type="button" onClick={props.onZoomOut} disabled={!props.hasDocument} title="Zoom out">
          −
        </button>
        <span className="zoom-badge" aria-label="Zoom level">
          {props.zoomPercent}%
        </span>
        <button type="button" onClick={props.onZoomIn} disabled={!props.hasDocument} title="Zoom in">
          +
        </button>
        <button type="button" onClick={props.onFitView} disabled={!props.hasDocument}>
          Fit to View
        </button>
      </div>
    </nav>
  );
}
