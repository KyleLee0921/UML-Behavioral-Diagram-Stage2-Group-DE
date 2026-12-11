/** Property editor for the selected vertex, transition or region. Edits apply as you type. */
import { useState } from 'react';
import { addOrthogonalRegion, updateEdge, updateNode, updateRegion, type ElementKind } from '../editor/editorActions';
import type { Selection } from '../editor/useDiagramInteraction';
import type {
  InternalTransition,
  LayoutDirection,
  RegionNode,
  RegionRole,
  StateBehaviors,
  StateMachineDocument,
  StateNode,
  SubmachineDisplayMode,
  TransitionEdge,
} from '../types/graph';
import { VERTEX_OPTIONS, vertexChoiceOf, vertexFields } from './elementOptions';

export interface InspectorProps {
  doc: StateMachineDocument | null;
  selection: Selection | null;
  direction: LayoutDirection;
  onChange: (doc: StateMachineDocument) => void;
  regionMode?: (id: string) => SubmachineDisplayMode | undefined;
  onToggleCollapse: (regionId: string, collapsed: boolean) => void;
  /** Absent where elements cannot be removed. */
  onDelete?: (kind: ElementKind, id: string) => void;
}

function TextField(props: { label: string; value: string | undefined; onChange: (value: string | undefined) => void }) {
  return (
    <label className="field">
      <span>{props.label}</span>
      <input
        type="text"
        value={props.value ?? ''}
        onChange={(event) => props.onChange(event.target.value || undefined)}
      />
    </label>
  );
}

/**
 * Several values in one box, one per line or comma separated. The box keeps what
 * was typed, so a half-finished line is not tidied away while typing.
 */
function ListField(props: {
  label: string;
  value: string[] | undefined;
  separator: '\n' | ',';
  onChange: (value: string[] | undefined) => void;
}) {
  const lines = props.separator === '\n';
  const [draft, setDraft] = useState(() => props.value?.join(lines ? '\n' : ', ') ?? '');
  const edit = (text: string) => {
    setDraft(text);
    const items = text
      .split(props.separator)
      .map((item) => item.trim())
      .filter(Boolean);
    props.onChange(items.length > 0 ? items : undefined);
  };
  return (
    <label className="field">
      <span>{props.label}</span>
      {lines ? (
        <textarea rows={2} value={draft} onChange={(event) => edit(event.target.value)} />
      ) : (
        <input type="text" value={draft} onChange={(event) => edit(event.target.value)} />
      )}
    </label>
  );
}

function Hidden(props: { checked: boolean | undefined; onChange: (value: true | undefined) => void }) {
  return (
    <label className="field-check">
      <input
        type="checkbox"
        checked={props.checked ?? false}
        onChange={(event) => props.onChange(event.target.checked || undefined)}
      />
      Hide name
    </label>
  );
}

function DeleteButton(props: Pick<InspectorProps, 'onDelete'> & { kind: ElementKind; id: string; label: string }) {
  const { onDelete, kind, id, label } = props;
  return onDelete ? (
    <button type="button" className="danger" onClick={() => onDelete(kind, id)}>
      {label}
    </button>
  ) : null;
}

const BEHAVIOR_LISTS = [
  { key: 'entry', label: 'entry (one per line)' },
  { key: 'do', label: 'do (one per line)' },
  { key: 'exit', label: 'exit (one per line)' },
  { key: 'defer', label: 'defer (one per line)' },
] as const;

function BehaviorFields(props: {
  value: StateBehaviors | undefined;
  onChange: (value: StateBehaviors | undefined) => void;
}) {
  const set = (changes: StateBehaviors) => {
    const next = Object.fromEntries(
      Object.entries({ ...props.value, ...changes }).filter(([, item]) => item !== undefined),
    ) as StateBehaviors;
    props.onChange(Object.keys(next).length > 0 ? next : undefined);
  };
  return (
    <fieldset>
      <legend>Behaviors</legend>
      {BEHAVIOR_LISTS.map(({ key, label }) => (
        <ListField
          key={key}
          label={label}
          separator={'\n'}
          value={props.value?.[key]}
          onChange={(items) => set({ [key]: items })}
        />
      ))}
      <TextField label="invariant" value={props.value?.invariant} onChange={(invariant) => set({ invariant })} />
    </fieldset>
  );
}

function InternalTransitionFields(props: {
  doc: StateMachineDocument;
  value: InternalTransition[] | undefined;
  onChange: (value: InternalTransition[] | undefined) => void;
}) {
  const items = props.value ?? [];
  const set = (id: string, changes: Partial<InternalTransition>) =>
    props.onChange(
      items.map((item) => {
        if (item.id !== id) return item;
        // Typing a part replaces the imported wording, which would otherwise hide it.
        const next = { ...item, ...changes, sourceText: undefined };
        return Object.fromEntries(Object.entries(next).filter(([, v]) => v !== undefined)) as unknown as InternalTransition;
      }),
    );
  const add = () => {
    const taken = new Set(
      [...props.doc.nodes, ...props.doc.regions].flatMap((item) => item.internalTransitions ?? []).map((t) => t.id),
    );
    let n = 1;
    while (taken.has(`user-internal-${n}`)) n++;
    props.onChange([...items, { id: `user-internal-${n}`, triggers: ['event'] }]);
  };
  return (
    <fieldset>
      <legend>Internal Transitions</legend>
      {items.map((item) => (
        <div key={item.id} className="internal-transition">
          <ListField
            label="Triggers"
            separator=","
            value={item.triggers}
            onChange={(triggers) => set(item.id, { triggers })}
          />
          <TextField label="Guard" value={item.guard} onChange={(guard) => set(item.id, { guard })} />
          <TextField label="Effect" value={item.effect} onChange={(effect) => set(item.id, { effect })} />
          <button
            type="button"
            onClick={() => {
              const rest = items.filter((other) => other.id !== item.id);
              props.onChange(rest.length > 0 ? rest : undefined);
            }}
          >
            Delete internal transition
          </button>
        </div>
      ))}
      <button type="button" onClick={add}>
        Add internal transition
      </button>
    </fieldset>
  );
}

function VertexForm({
  doc,
  node,
  direction,
  onChange,
  onDelete,
}: InspectorProps & { doc: StateMachineDocument; node: StateNode }) {
  const set = (patch: Parameters<typeof updateNode>[2]) => onChange(updateNode(doc, node.id, patch, direction));
  const choice = vertexChoiceOf(node);
  return (
    <>
      <h2>State Properties</h2>
      <label className="field">
        <span>Type</span>
        <select
          value={choice}
          onChange={(event) => {
            const next = VERTEX_OPTIONS.find((option) => option.value === event.target.value);
            if (next) set(vertexFields(next.value));
          }}
        >
          {VERTEX_OPTIONS.map((option) => (
            <option key={option.value} value={option.value}>
              {option.label}
            </option>
          ))}
        </select>
      </label>
      <TextField label="Name" value={node.label} onChange={(label) => set({ label })} />
      <Hidden checked={node.anonymous} onChange={(anonymous) => set({ anonymous })} />
      {choice === 'submachine' && (
        <>
          <TextField
            label="Submachine name"
            value={node.submachine?.displayName}
            onChange={(displayName) =>
              set({ submachine: { id: node.submachine?.id ?? `${node.id}-ref`, displayName } })
            }
          />
          <TextField
            label="Reference ID"
            value={node.submachine?.id}
            onChange={(id) => set({ submachine: { ...node.submachine, id: id ?? `${node.id}-ref` } })}
          />
        </>
      )}
      {(choice === 'state' || choice === 'submachine') && (
        <>
          <BehaviorFields value={node.behaviors} onChange={(behaviors) => set({ behaviors })} />
          <InternalTransitionFields
            doc={doc}
            value={node.internalTransitions}
            onChange={(internalTransitions) => set({ internalTransitions })}
          />
        </>
      )}
      <DeleteButton onDelete={onDelete} kind="node" id={node.id} label="Delete state" />
    </>
  );
}

function TransitionForm({
  doc,
  edge,
  onChange,
  onDelete,
}: InspectorProps & { doc: StateMachineDocument; edge: TransitionEdge }) {
  const set = (patch: Parameters<typeof updateEdge>[2]) => onChange(updateEdge(doc, edge.id, patch));
  return (
    <>
      <h2>Transition Properties</h2>
      <p className="hint">
        {edge.source} → {edge.target}
      </p>
      <ListField
        label="Triggers (comma separated)"
        separator=","
        value={edge.triggers}
        onChange={(triggers) => set({ triggers })}
      />
      <TextField label="Guard" value={edge.guard} onChange={(guard) => set({ guard })} />
      <TextField label="Effect" value={edge.effect} onChange={(effect) => set({ effect })} />
      <TextField label="Label" value={edge.label} onChange={(label) => set({ label })} />
      <p className="hint">Triggers, guard, and effect take precedence over the custom label.</p>
      {edge.sourceText !== undefined && (
        <>
          <TextField label="Source text" value={edge.sourceText} onChange={(sourceText) => set({ sourceText })} />
          <p className="hint">Imported source text takes precedence. Editing triggers, guard, or effect replaces it.</p>
        </>
      )}
      <DeleteButton onDelete={onDelete} kind="edge" id={edge.id} label="Delete transition" />
    </>
  );
}

function RegionForm({
  doc,
  region,
  direction,
  onChange,
  onToggleCollapse,
  regionMode,
  onDelete,
}: InspectorProps & { doc: StateMachineDocument; region: RegionNode }) {
  const set = (patch: Parameters<typeof updateRegion>[2]) => onChange(updateRegion(doc, region.id, patch));
  const mode = regionMode?.(region.id) ?? (region.collapsed ? 'collapsed' : 'expanded');
  const orthogonal = region.role === 'orthogonal-region';
  // A state that already has parallel regions stays a composite state.
  const split = doc.regions.some((item) => item.parentId === region.id && item.role === 'orthogonal-region');
  return (
    <>
      <h2>Region Properties</h2>
      <label className="field">
        <span>Type</span>
        {/* A region without a role is drawn, and listed, as a composite state. */}
        <select value={region.role ?? 'composite'} onChange={(event) => set({ role: event.target.value as RegionRole })}>
          <option value="composite">Composite State</option>
          {/* An imported machine can have parallel regions at the top level, with no parent. */}
          {(orthogonal || (region.parentId !== null && !split)) && <option value="orthogonal-region">Orthogonal Region</option>}
        </select>
      </label>
      <TextField label="Name" value={region.label} onChange={(label) => set({ label })} />
      <Hidden checked={region.anonymous} onChange={(anonymous) => set({ anonymous })} />
      {!orthogonal && (
        <>
          <div className="inspector-actions">
            <button type="button" onClick={() => onToggleCollapse(region.id, mode === 'expanded')}>
              {mode === 'expanded' ? 'Collapse' : 'Expand'}
            </button>
            {mode === 'expanded' && (
              <button type="button" onClick={() => onChange(addOrthogonalRegion(doc, region.id, direction).doc)}>
                Add orthogonal region
              </button>
            )}
          </div>
          <BehaviorFields value={region.behaviors} onChange={(behaviors) => set({ behaviors })} />
          <InternalTransitionFields
            doc={doc}
            value={region.internalTransitions}
            onChange={(internalTransitions) => set({ internalTransitions })}
          />
        </>
      )}
      <DeleteButton onDelete={onDelete} kind="region" id={region.id} label="Delete region" />
    </>
  );
}

function selectedForm(props: InspectorProps) {
  const { doc, selection } = props;
  if (!doc || !selection) return null;
  if (selection.type === 'edge') {
    const edge = doc.edges.find((item) => item.id === selection.id);
    return edge ? <TransitionForm key={edge.id} {...props} doc={doc} edge={edge} /> : null;
  }
  const node = selection.type === 'node' ? doc.nodes.find((item) => item.id === selection.id) : undefined;
  if (node) return <VertexForm key={node.id} {...props} doc={doc} node={node} />;
  // A selected region, or the circle standing for a collapsed one.
  const region = doc.regions.find((item) => item.id === selection.id);
  return region ? <RegionForm key={region.id} {...props} doc={doc} region={region} /> : null;
}

export function Inspector(props: InspectorProps) {
  return (
    <aside className="inspector" aria-label="Properties">
      {selectedForm(props) ?? <p className="hint">Select a node, transition, or region to edit its properties.</p>}
    </aside>
  );
}
