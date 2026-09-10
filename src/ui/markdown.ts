/**
 * A very small markdown renderer for the queue intro (design 7.1).
 *
 * No dependency: the intro is owner-authored text shown to reviewers, and a
 * markdown library would be the biggest thing in the bundle.
 *
 * Safety: the whole source is HTML-escaped *before* any transform runs, so the
 * only tags in the output are the ones this file emits. That is what makes the
 * result safe to hand to `dangerouslySetInnerHTML`. Never move the escape
 * step, and never emit raw source anywhere.
 *
 * Supported: paragraphs (single newlines become line breaks), `#`/`##`/`###`
 * headings, `**bold**`, `*italic*`, `` `code` ``, fenced code blocks,
 * `-`/`*` bullet lists, `1.` numbered lists, and `[text](https://...)` links.
 * Anything else stays literal text.
 */

/** Escape the five HTML-significant characters. Runs before everything else. */
function escapeHtml(src: string): string {
  return src
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

/**
 * Inline spans, applied to already-escaped text.
 *
 * Code spans are lifted out into `<cN>` placeholders first so their contents
 * survive the link and emphasis passes untouched. A placeholder can never
 * collide with author text, because escaping has already removed every literal
 * `<` from the string.
 */
function inline(escaped: string): string {
  const codes: string[] = [];
  let s = escaped.replace(/`([^`\n]+)`/g, (_m, code: string) => {
    codes.push(code);
    return `<c${codes.length - 1}>`;
  });

  // Links: http(s) only. Anything else (javascript:, data:, relative) is left
  // as the literal characters the author typed.
  s = s.replace(/\[([^\]\n]*)\]\(([^()\s]+)\)/g, (whole: string, text: string, href: string) => {
    if (!/^https?:\/\//i.test(href)) return whole;
    return `<a href="${href}" rel="noopener noreferrer" target="_blank">${text}</a>`;
  });

  s = s.replace(/\*\*(\S|\S[^*]*\S)\*\*/g, '<strong>$1</strong>');
  s = s.replace(/(^|[^*])\*(\S|\S[^*]*\S)\*(?!\*)/g, '$1<em>$2</em>');

  s = s.replace(/<c(\d+)>/g, (_m, i: string) => `<code>${codes[Number(i)] ?? ''}</code>`);

  return s;
}

/** Render markdown to an HTML string that is safe to inject. */
export function renderMarkdown(source: string): string {
  const lines = escapeHtml(source.replace(/\r\n?/g, '\n')).split('\n');

  const out: string[] = [];
  let para: string[] = [];
  let list: { tag: 'ul' | 'ol'; items: string[] } | null = null;

  const flushPara = (): void => {
    if (para.length === 0) return;
    out.push(`<p>${para.map(inline).join('<br />')}</p>`);
    para = [];
  };
  const flushList = (): void => {
    if (list === null) return;
    const body = list.items.map((li) => `<li>${inline(li)}</li>`).join('');
    out.push(`<${list.tag}>${body}</${list.tag}>`);
    list = null;
  };
  const flushAll = (): void => {
    flushPara();
    flushList();
  };

  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i] ?? '';

    // Fenced code block: everything up to the closing fence stays literal.
    if (/^\s*(?:```|~~~)/.test(line)) {
      flushAll();
      const body: string[] = [];
      i += 1;
      for (; i < lines.length; i += 1) {
        if (/^\s*(?:```|~~~)\s*$/.test(lines[i] ?? '')) break;
        body.push(lines[i] ?? '');
      }
      out.push(`<pre><code>${body.join('\n')}</code></pre>`);
      continue;
    }

    if (line.trim() === '') {
      flushAll();
      continue;
    }

    const heading = /^(#{1,3})\s+(.*)$/.exec(line);
    if (heading) {
      flushAll();
      const level = (heading[1] ?? '#').length;
      out.push(`<h${level}>${inline((heading[2] ?? '').trim())}</h${level}>`);
      continue;
    }

    const bullet = /^\s*[-*]\s+(.*)$/.exec(line);
    if (bullet) {
      flushPara();
      if (list === null || list.tag !== 'ul') {
        flushList();
        list = { tag: 'ul', items: [] };
      }
      list.items.push((bullet[1] ?? '').trim());
      continue;
    }

    const numbered = /^\s*\d+[.)]\s+(.*)$/.exec(line);
    if (numbered) {
      flushPara();
      if (list === null || list.tag !== 'ol') {
        flushList();
        list = { tag: 'ol', items: [] };
      }
      list.items.push((numbered[1] ?? '').trim());
      continue;
    }

    // A plain line ends any open list and continues the paragraph.
    flushList();
    para.push(line.trim());
  }

  flushAll();
  return out.join('\n');
}
