import type { LayoutComparison, LayoutMetrics } from '../types/graph';

export interface MetricsPanelProps {
  current: LayoutMetrics | null;
  comparison: LayoutComparison | null;
}

const ROWS: { key: keyof LayoutMetrics; label: string }[] = [
  { key: 'edgeCrossings', label: 'Edge crossings' },
  { key: 'nodeOverlaps', label: 'Node overlaps' },
  { key: 'totalEdgeLength', label: 'Total edge length' },
  { key: 'totalBends', label: 'Bends' },
];

function reductionSummary({ crossingReductionCount: count, crossingReductionPercent: percent }: LayoutComparison) {
  const direction = count < 0 ? 'increased' : 'decreased';
  return `Crossings ${direction} by ${Math.abs(count)} (${Math.abs(percent).toFixed(1)}%)`;
}

export function MetricsPanel({ current, comparison }: MetricsPanelProps) {
  return (
    <aside className="metrics-panel" aria-label="Layout metrics">
      <h2>Current diagram</h2>
      {current ? (
        <table>
          <tbody>
            {ROWS.map(({ key, label }) => (
              <tr key={key}>
                <th scope="row">{label}</th>
                <td data-metric={key}>{Math.round(current[key])}</td>
              </tr>
            ))}
          </tbody>
        </table>
      ) : (
        <p className="hint">No diagram loaded.</p>
      )}

      <h2>Baseline vs. Sugiyama Optimized</h2>
      {comparison ? (
        <>
          <table>
            <thead>
              <tr>
                <th />
                <th scope="col">Baseline</th>
                <th scope="col">Optimized</th>
              </tr>
            </thead>
            <tbody>
              {ROWS.map(({ key, label }) => (
                <tr key={key}>
                  <th scope="row">{label}</th>
                  <td>{Math.round(comparison.baseline[key])}</td>
                  <td>{Math.round(comparison.optimized[key])}</td>
                </tr>
              ))}
            </tbody>
          </table>
          <p className="reduction">{reductionSummary(comparison)}</p>
          <p className="hint">This comparison reflects the automatic layout before manual edits.</p>
        </>
      ) : (
        <p className="hint">Layout comparisons appear after automatic layout runs.</p>
      )}
    </aside>
  );
}
