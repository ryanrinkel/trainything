/**
 * The intro renderer is the one place the reviewer UI injects HTML, so its
 * escaping is a security test, not a formatting test.
 */
import { describe, expect, it } from 'vitest';
import { renderMarkdown } from '../../src/ui/markdown.js';

describe('renderMarkdown', () => {
  it('escapes HTML before anything else runs', () => {
    const html = renderMarkdown('<script>alert("x")</script> & <b>bold</b>');
    expect(html).not.toContain('<script>');
    expect(html).not.toContain('<b>');
    expect(html).toContain('&lt;script&gt;');
    expect(html).toContain('&amp;');
    expect(html).toContain('&quot;');
  });

  it('escapes HTML inside code fences and code spans', () => {
    expect(renderMarkdown('```\n<img onerror=x>\n```')).toBe(
      '<pre><code>&lt;img onerror=x&gt;</code></pre>',
    );
    expect(renderMarkdown('use `<div>` here')).toContain('<code>&lt;div&gt;</code>');
  });

  it('renders headings at three levels', () => {
    expect(renderMarkdown('# One')).toBe('<h1>One</h1>');
    expect(renderMarkdown('## Two')).toBe('<h2>Two</h2>');
    expect(renderMarkdown('### Three')).toBe('<h3>Three</h3>');
    expect(renderMarkdown('#### Four')).toBe('<p>#### Four</p>');
  });

  it('renders bold, italic and inline code', () => {
    expect(renderMarkdown('**red** bob')).toBe('<p><strong>red</strong> bob</p>');
    expect(renderMarkdown('a *green* scarf')).toBe('<p>a <em>green</em> scarf</p>');
    expect(renderMarkdown('the `ref` field')).toBe('<p>the <code>ref</code> field</p>');
    expect(renderMarkdown('`**not bold**`')).toBe('<p><code>**not bold**</code></p>');
  });

  it('renders bullet and numbered lists', () => {
    expect(renderMarkdown('- one\n- two')).toBe('<ul><li>one</li><li>two</li></ul>');
    expect(renderMarkdown('* one\n* two')).toBe('<ul><li>one</li><li>two</li></ul>');
    expect(renderMarkdown('1. one\n2. two')).toBe('<ol><li>one</li><li>two</li></ol>');
    expect(renderMarkdown('- **hair** wrong')).toBe('<ul><li><strong>hair</strong> wrong</li></ul>');
  });

  it('links http(s) urls and nothing else', () => {
    expect(renderMarkdown('[ref](https://example.com/a)')).toBe(
      '<p><a href="https://example.com/a" rel="noopener noreferrer" target="_blank">ref</a></p>',
    );
    expect(renderMarkdown('[ref](http://example.com)')).toContain('<a href="http://example.com"');

    const evil = renderMarkdown('[click](javascript:alert(1))');
    expect(evil).not.toContain('<a ');
    expect(evil).not.toContain('href');
    expect(evil).toContain('[click](javascript:alert(1))');

    const data = renderMarkdown('[click](data:text/html;base64,PHNjcmlwdD4=)');
    expect(data).not.toContain('<a ');

    const relative = renderMarkdown('[click](/etc/passwd)');
    expect(relative).not.toContain('<a ');
  });

  it('keeps paragraphs apart and joins their lines with breaks', () => {
    expect(renderMarkdown('one\ntwo\n\nthree')).toBe('<p>one<br />two</p>\n<p>three</p>');
  });

  it('handles a realistic intro end to end', () => {
    const html = renderMarkdown(
      [
        '# Batch 07',
        '',
        'Reference: Mira, **red bob**, green scarf.',
        '',
        '- Reject anything off-model',
        '- Notes go in the box',
        '',
        'Details: [the doc](https://example.com/mira).',
      ].join('\n'),
    );
    expect(html).toBe(
      [
        '<h1>Batch 07</h1>',
        '<p>Reference: Mira, <strong>red bob</strong>, green scarf.</p>',
        '<ul><li>Reject anything off-model</li><li>Notes go in the box</li></ul>',
        '<p>Details: <a href="https://example.com/mira" rel="noopener noreferrer" target="_blank">the doc</a>.</p>',
      ].join('\n'),
    );
  });

  it('returns an empty string for empty input', () => {
    expect(renderMarkdown('')).toBe('');
    expect(renderMarkdown('   \n\n  ')).toBe('');
  });
});
