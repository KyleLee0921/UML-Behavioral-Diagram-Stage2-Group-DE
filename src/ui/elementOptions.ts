/** Names of the UML elements offered by the toolbar and the inspector. */
import type { ElementChoice, VertexChoice } from '../editor/editorActions';
import type { StateNode } from '../types/graph';

export const VERTEX_OPTIONS: { value: VertexChoice; label: string }[] = [
  { value: 'state', label: 'State' },
  { value: 'submachine', label: 'Submachine State' },
  { value: 'final', label: 'Final State' },
  { value: 'initial', label: 'Initial' },
  { value: 'choice', label: 'Choice' },
  { value: 'junction', label: 'Junction' },
  { value: 'fork', label: 'Fork' },
  { value: 'join', label: 'Join' },
  { value: 'shallowHistory', label: 'Shallow History (H)' },
  { value: 'deepHistory', label: 'Deep History (H*)' },
  { value: 'entryPoint', label: 'Entry Point' },
  { value: 'exitPoint', label: 'Exit Point' },
  { value: 'terminate', label: 'Terminate' },
];

export const ELEMENT_OPTIONS: { value: ElementChoice; label: string }[] = [
  ...VERTEX_OPTIONS.slice(0, 3),
  { value: 'composite', label: 'Composite State' },
  ...VERTEX_OPTIONS.slice(3),
];

export function vertexChoiceOf(node: Pick<StateNode, 'umlKind' | 'pseudostateKind'>): VertexChoice {
  if (node.umlKind === 'pseudostate') return node.pseudostateKind ?? 'initial';
  return node.umlKind ?? 'state';
}

export function vertexFields(choice: VertexChoice): Pick<StateNode, 'umlKind' | 'pseudostateKind'> {
  return choice === 'state' || choice === 'submachine' || choice === 'final'
    ? { umlKind: choice, pseudostateKind: undefined }
    : { umlKind: 'pseudostate', pseudostateKind: choice };
}
