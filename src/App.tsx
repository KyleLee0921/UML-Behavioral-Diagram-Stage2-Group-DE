import { useEffect, useRef, useState } from 'react';
import {
  detectDiagramKind,
  type DiagramKind,
  type DiagramWorkspaceHandle,
} from './shared/diagramContract';
import { ActivityWorkspace } from './ui/ActivityWorkspace';
import { FileButton } from './ui/FileButton';
import { SequenceWorkspace } from './ui/SequenceWorkspace';
import { StateMachineWorkspace } from './ui/StateMachineWorkspace';

const TABS: Array<{ id: DiagramKind; label: string }> = [
  { id: 'state-machine', label: 'State Machine Diagram' },
  { id: 'sequence', label: 'Sequence Diagram' },
  { id: 'activity', label: 'Activity Diagram' },
];

const KIND_LABELS: Record<DiagramKind, string> = {
  'state-machine': 'State Machine Diagram',
  sequence: 'Sequence Diagram',
  activity: 'Activity Diagram',
};

/** Unified Stage 2 behavioral-diagram application built on the State Machine base. */
export function App() {
  const [activeTab, setActiveTab] = useState<DiagramKind>('state-machine');
  const [globalNotice, setGlobalNotice] = useState<{ text: string; isError: boolean } | null>(null);

  const shellRef = useRef<HTMLDivElement>(null);
  const smRef = useRef<DiagramWorkspaceHandle>(null);
  const seqRef = useRef<DiagramWorkspaceHandle>(null);
  const actRef = useRef<DiagramWorkspaceHandle>(null);

  useEffect(() => {
    const onSaveActive = (event: KeyboardEvent) => {
      if (!(event.ctrlKey || event.metaKey) || event.altKey || event.shiftKey || event.key.toLowerCase() !== 's') {
        return;
      }
      const saveBtn = shellRef.current?.querySelector<HTMLButtonElement>(
        '.workspace-slot:not([hidden]) [data-save-json]',
      );
      if (!saveBtn || saveBtn.disabled) return;
      event.preventDefault();
      event.stopImmediatePropagation();
      saveBtn.click();
    };
    window.addEventListener('keydown', onSaveActive, true);
    return () => window.removeEventListener('keydown', onSaveActive, true);
  }, []);

  const showNotice = (text: string, isError = false) => {
    setGlobalNotice({ text, isError });
    window.setTimeout(() => {
      setGlobalNotice((prev) => (prev?.text === text ? null : prev));
    }, 4500);
  };

  const handleSmartOpen = async (file: File) => {
    try {
      const text = await file.text();
      let parsed: unknown;
      try {
        parsed = JSON.parse(text);
      } catch {
        showNotice(`Cannot open "${file.name}": invalid JSON.`, true);
        return;
      }

      const kind = detectDiagramKind(parsed);
      if (!kind) {
        showNotice(`Could not identify the diagram type for "${file.name}".`, true);
        return;
      }

      setActiveTab(kind);
      const targetRef = kind === 'state-machine' ? smRef : kind === 'sequence' ? seqRef : actRef;
      requestAnimationFrame(() => {
        targetRef.current?.importJsonText(text, file.name);
      });
      showNotice(`Smart Open routed "${file.name}" to ${KIND_LABELS[kind]}.`);
    } catch (err) {
      showNotice(`Could not read file: ${err instanceof Error ? err.message : String(err)}`, true);
    }
  };

  return (
    <div className="app-shell" ref={shellRef}>
      <header className="app-header">
        <div className="app-brand">
          <h1>UML Behavioral Diagram Studio</h1>
          <span className="brand-badge">Stage 2 Unified</span>
        </div>

        <nav className="diagram-tabs" role="tablist" aria-label="Diagram type">
          {TABS.map((tab) => {
            const selected = activeTab === tab.id;
            return (
              <button
                key={tab.id}
                type="button"
                role="tab"
                aria-selected={selected}
                className={selected ? 'diagram-tab is-active' : 'diagram-tab'}
                onClick={() => setActiveTab(tab.id)}
              >
                <span>{tab.label}</span>
              </button>
            );
          })}
        </nav>

        <div className="header-actions">
          <FileButton
            label="Open File (Smart)"
            className="btn-smart-open"
            title="Open a UML JSON or .smd.json file and switch to its workspace"
            onFile={handleSmartOpen}
          />
        </div>
      </header>

      {globalNotice && (
        <div
          className={globalNotice.isError ? 'global-banner is-error' : 'global-banner'}
          role="status"
          aria-live="polite"
        >
          <span>{globalNotice.text}</span>
          <button type="button" onClick={() => setGlobalNotice(null)} aria-label="Dismiss notification">
            ×
          </button>
        </div>
      )}

      <div className="workspace-slot" hidden={activeTab !== 'state-machine'}>
        <StateMachineWorkspace ref={smRef} isActive={activeTab === 'state-machine'} />
      </div>
      <div className="workspace-slot" hidden={activeTab !== 'sequence'}>
        <SequenceWorkspace ref={seqRef} isActive={activeTab === 'sequence'} />
      </div>
      <div className="workspace-slot" hidden={activeTab !== 'activity'}>
        <ActivityWorkspace ref={actRef} isActive={activeTab === 'activity'} />
      </div>
    </div>
  );
}
