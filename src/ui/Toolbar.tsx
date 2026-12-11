import type { ElementChoice } from '../editor/editorActions';
import type { Mode } from '../editor/useDiagramInteraction';
import type { LayoutDirection } from '../types/graph';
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
  hierarchyDepth: 1 | 2 | 3;
  onHierarchyDepthChange: (depth: 1 | 2 | 3) => void;
  focusedSubmachine: boolean;
  showExternalConnections: boolean;
  onToggleExternalConnections: () => void;
}

export function Toolbar(props: ToolbarProps) {
  const toggle = (mode: Mode) => props.onModeChange(props.mode === mode ? 'select' : mode);

  return (
    <nav className="toolbar" aria-label="狀態機工具列">
      <div className="toolbar-group">
        <select
          aria-label="狀態機範例"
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
          title="將目前排版儲存至瀏覽器 localStorage"
        >
          Save to Browser
        </button>
        <button type="button" onClick={props.onOpenSavedDrawer} title="開啟瀏覽器中已儲存的狀態機排版">
          開啟瀏覽器存檔
        </button>
        <FileButton label="Import External JSON" onFile={props.onImportExternal} title="匯入外部邏輯圖 JSON 或 *.smd.json 並自動排版" />
        <button
          type="button"
          data-save-json
          onClick={props.onSave}
          disabled={!props.hasDocument}
          title="下載狀態機 JSON 存檔 (Ctrl+S)"
        >
          Save JSON
        </button>
        <FileButton label="Open JSON" onFile={props.onLoadSaved} title="原樣還原先前儲存的狀態機 JSON 檔案" />
        <button type="button" onClick={props.onExportSvg} disabled={!props.hasDocument} title="匯出獨立 UML SVG 圖片">
          Export SVG
        </button>
      </div>

      <div className="toolbar-group">
        <select
          aria-label="排版方向"
          value={props.direction}
          onChange={(event) => props.onDirectionChange(event.target.value === 'TB' ? 'TB' : 'LR')}
        >
          <option value="LR">左→右 (LR)</option>
          <option value="TB">上→下 (TB)</option>
        </select>
        <button type="button" onClick={props.onAutoLayout} disabled={!props.hasDocument}>
          Auto Layout
        </button>
      </div>

      <div className="toolbar-group">
        <select
          aria-label="元件類型"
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
          + 元件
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

      <div className="toolbar-group">
        <button type="button" onClick={props.onZoomOut} disabled={!props.hasDocument} title="縮小">
          −
        </button>
        <span className="zoom-badge" aria-label="縮放比例">
          {props.zoomPercent}%
        </span>
        <button type="button" onClick={props.onZoomIn} disabled={!props.hasDocument} title="放大">
          +
        </button>
        <button type="button" onClick={props.onFitView} disabled={!props.hasDocument}>
          Fit to View
        </button>
      </div>

      <div className="toolbar-group" role="group" aria-label="階層深度">
        {([1, 2, 3] as const).map((depth) => (
          <button
            key={depth}
            type="button"
            aria-pressed={props.hierarchyDepth === depth}
            onClick={() => props.onHierarchyDepthChange(depth)}
            disabled={!props.hasDocument}
            title={`顯示至第 ${depth} 層階層（快捷鍵 ${depth}）`}
          >
            Depth {depth}
          </button>
        ))}
        {props.focusedSubmachine && (
          <button
            type="button"
            aria-pressed={props.showExternalConnections}
            onClick={props.onToggleExternalConnections}
            title="切換獨立視窗中的外部連線佔位節點"
          >
            {props.showExternalConnections ? 'Hide External Connections' : 'Show External Connections'}
          </button>
        )}
      </div>
    </nav>
  );
}
