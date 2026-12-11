/**
 * Member A Graph Model & Serialization public API.
 *
 * Note: `moveNode(doc, id, x, y)` accepts either a `StateNode` id or a collapsed
 * `RegionNode` id (where `(x, y)` is the top-left corner of the circular proxy's
 * bounding box) and automatically expands any enclosing expanded ancestor regions
 * without moving other nodes.
 */
export {
  addRegion,
  updateNodeProperties,
  updateRegionProperties,
  updateEdgeProperties,
  removeElement,
  addEdge,
  addNode,
  captureLocalLayouts,
  getRegionDisplayMode,
  moveNode,
  setRegionDisplayMode,
  toggleRegionCollapse,
  updateEdgeWaypoints,
} from './graphModel';
export { validateUmlDocument } from './umlValidation';
export { projectVisibleGraph } from './visibleProjection';
export { exportDocument, importExternalGraph, loadSavedDocument } from './serialization';
