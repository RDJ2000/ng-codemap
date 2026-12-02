import { describe, expect, it } from 'vitest';
import { renderArchitectureHtml } from '../src/view/render.js';

const hostile = '</script><script>window.pwned = 1</script>';

describe('architecture page', () => {
  const html = renderArchitectureHtml(
    {
      nodes: [{ id: 'a', kind: 'component', label: hostile, file: 'src/a.ts', line: 1 }],
      links: [],
    },
    { title: '<b>demo</b>', mapDir: '.codemap' },
  );

  it('is one self-contained file that is not allowed to use the network', () => {
    expect(html).toContain("default-src 'none'");
    expect(html).not.toMatch(/<script[^>]+src=/i);
    expect(html).not.toMatch(/<link[^>]+href=/i);
    expect(html).toContain('cytoscapeDagre');
  });

  it('escapes project data so a hostile name cannot inject markup or script', () => {
    expect(html).not.toContain(hostile);
    expect(html).toContain('&lt;b&gt;demo&lt;/b&gt;');
    const data = /<script type="application\/json" id="graph-data">([\s\S]*?)<\/script>/.exec(html)![1]!;
    expect(JSON.parse(data).nodes[0].label).toBe(hostile);
    expect(JSON.parse(data).mapDir).toBe('.codemap');
  });
});
