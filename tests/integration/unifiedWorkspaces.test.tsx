import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { App } from '../../src/App';

const activityScripts = import.meta.glob<string>('/public/activity-lib/**/*.js', {
  query: '?raw',
  import: 'default',
  eager: true,
});

describe('Stage 2 Unified App Shell & Static Asset Integrity', () => {
  it('renders unified header, all three diagram tabs, Smart Open button, and workspace slots', () => {
    const html = renderToStaticMarkup(<App />);
    expect(html).toContain('UML Behavioral Diagram Studio');
    expect(html).toContain('State Machine Diagram');
    expect(html).toContain('Sequence Diagram');
    expect(html).toContain('Activity Diagram');
    expect(html).toContain('Open File (Smart)');
    expect(html).toContain('aria-label="State machine toolbar"');
    expect(html).toContain('aria-label="Sequence diagram toolbar"');
    expect(html).toContain('aria-label="Activity diagram toolbar"');
    expect(html.match(/data-save-json/g)).toHaveLength(3);
    expect(html.match(/Save to Browser/g)?.length).toBeGreaterThanOrEqual(3);
  });

  it('verifies every public/activity-lib script parses cleanly in strict JS without SyntaxError', () => {
    const entries = Object.entries(activityScripts);
    expect(entries.length).toBeGreaterThanOrEqual(16);

    for (const [path, source] of entries) {
      expect(() => new Function(source), `SyntaxError in ${path}`).not.toThrow();
    }

    const editorEntry = entries.find(([path]) => path.endsWith('/editor.js'));
    expect(editorEntry).toBeDefined();
    const editorSource = editorEntry![1];
    expect(editorSource).toContain('window.mountActivityEditor');
    expect(editorSource).not.toMatch(/function\s+mountActivityEditor\([^)]*=[^)]*\)\s*\{\s*['"]use strict['"]/);
  });
});
