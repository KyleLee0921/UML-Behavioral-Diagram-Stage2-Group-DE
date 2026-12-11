/** Live UML 2.5.1 checks. They only inform: nothing here blocks editing or saving. */
import { useMemo } from 'react';
import { backend } from '../editor/backend';
import type { Selection } from '../editor/useDiagramInteraction';
import type { StateMachineDocument } from '../types/graph';
import { diagnosticTarget } from './diagnosticTarget';

const TARGET_KINDS = { node: 'Node', edge: 'Transition', region: 'Region' } as const;

export interface DiagnosticsPanelProps {
  doc: StateMachineDocument | null;
  /** Show the element a message is about. */
  onSelect: (target: Selection) => void;
}

export function DiagnosticsPanel({ doc, onSelect }: DiagnosticsPanelProps) {
  const issues = useMemo(() => (doc ? backend.validateUmlDocument(doc) : []), [doc]);
  return (
    <aside className="diagnostics" aria-label="UML Diagnostics">
      <h2>UML Diagnostics{issues.length > 0 ? ` (${issues.length})` : ''}</h2>
      {issues.length === 0 ? (
        <p className="hint">{doc ? 'No issues found.' : 'No diagram loaded.'}</p>
      ) : (
        <ul>
          {issues.map((issue, index) => {
            const target = doc && diagnosticTarget(doc, issue);
            return (
              <li key={`${issue.code}-${issue.elementId}-${index}`} className={issue.severity}>
                <button type="button" onClick={() => target && onSelect(target)}>
                  <strong>{issue.severity === 'error' ? 'Error' : 'Warning'}</strong>
                  {issue.message}
                  <span className="diagnostic-target">
                    {target ? `${TARGET_KINDS[target.type]} ${target.id}` : issue.elementId}
                  </span>
                </button>
              </li>
            );
          })}
        </ul>
      )}
    </aside>
  );
}
