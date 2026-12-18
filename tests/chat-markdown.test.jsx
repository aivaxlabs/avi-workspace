import { afterEach, beforeAll, expect, test } from 'bun:test';
import { Window } from 'happy-dom';
import { act } from 'preact/test-utils';
import { h, render } from 'preact';

const window = new Window({ url: 'http://localhost/' });
window.document.write('<!doctype html><html><head></head><body></body></html>');
Object.assign(globalThis, { window, document: window.document, navigator: window.navigator, HTMLElement: window.HTMLElement, Node: window.Node });
let ChatMarkdown;
let RichMessage;
let root;
beforeAll(async () => {
  ({ ChatMarkdown } = await import('../src/components/ChatMarkdown.jsx'));
  ({ RichMessage } = await import('../src/components/RichMessage.jsx'));
});
afterEach(() => { if (root) act(() => render(null, root)); document.body.replaceChildren(); });

function show(text) {
  if (!root?.isConnected) { root = document.createElement('div'); document.body.append(root); }
  act(() => render(h(ChatMarkdown, { text }), root));
  return root;
}

test('copies and toggles hidden values and reveals only the selected message', async () => {
  show('');
  const message = (id, content) => h(RichMessage, { message: { id, role: 'assistant', status: 'completed', content, segments: [] } });
  act(() => render([
    message('first', 'Inline :secret[mock-inline] example.\n\n:::secret\nmock-line-one\nmock-line-two\n:::'),
    message('second', '::secret{value="mock-other"}'),
  ], root));
  const first = root.querySelector('[data-message-id="first"]');
  const second = root.querySelector('[data-message-id="second"]');
  expect(first.querySelector('span.chat-secret').tagName).toBe('SPAN');
  expect(first.querySelector('div.chat-secret').tagName).toBe('DIV');
  expect(root.innerHTML).not.toContain('mock-');

  const [copy, view, options] = first.querySelectorAll('.chat-secret button');
  const original = navigator.clipboard.writeText;
  try {
    const copied = [];
    navigator.clipboard.writeText = async (value) => copied.push(value);
    await act(async () => copy.click());
    expect(copied).toEqual(['mock-inline']);
    expect(first.textContent).not.toContain('mock-inline');
  } finally { navigator.clipboard.writeText = original; }

  act(() => view.click());
  expect(first.textContent).toContain('mock-inline');
  act(() => view.click());
  expect(first.textContent).not.toContain('mock-inline');
  act(() => options.click());
  act(() => first.querySelector('[role="menuitem"]').click());
  expect(first.textContent).toContain('mock-inline');
  expect(first.textContent).toContain('mock-line-one\nmock-line-two');
  expect(second.textContent).not.toContain('mock-other');
});

test('renders headings, copyable content, file references and diffs', async () => {
  show('::callout[Keep **backups**]{kind="warning"}\n\n::finding[Unsafe input]{level="P1"}\n\n::avi-copy{label="Command" value="bun test"}\n\nSee :fileref{path="./src/App.jsx" line-from="2" line-to="4"}.\n\n:::avi-diff{title="Change"}\n```diff\n-old\n+new\n```\n:::\n\n:::avi-file-mention{path="./src/App.jsx"}\n**Excerpt**\n:::');
  expect(root.querySelector('.callout-warning strong').textContent).toBe('backups');
  expect(root.querySelector('.finding-P1').textContent).toContain('P1');
  expect(root.querySelector('.visual-file-ref').textContent).toContain('./src/App.jsx:2–4');
  expect(root.querySelector('.visual-diff .added').textContent).toContain('+new');
  expect(root.querySelector('.visual-file-content strong').textContent).toBe('Excerpt');
  const original = navigator.clipboard.writeText;
  const copied = [];
  try {
    navigator.clipboard.writeText = async (text) => copied.push(text);
    await act(async () => root.querySelector('[aria-label="Copy Command"]').click());
    expect(copied).toEqual(['bun test']);
    expect(root.querySelector('[role="status"]').textContent).toBe('Copied');
    navigator.clipboard.writeText = async () => { throw new Error('denied'); };
    await act(async () => root.querySelector('[aria-label="Copy Command"]').click());
    expect(root.querySelector('[role="status"]').textContent).toContain('Could not copy');
  } finally { navigator.clipboard.writeText = original; }
});

test('repairs nested containers, renders tabs, inline callouts, mentions and empty file mentions', async () => {
  show('::::avi-tabs[Install]\n:::avi-tab[Windows]\nUse **bun**\n:::\n:::avi-tab[Linux]\n:::avi-diff{title="Patch"}\n```diff\n+a\n```\n:::\n:::\n::::');
  const tabs = [...root.querySelectorAll('[role="tab"]')];
  expect(tabs.map((tab) => tab.textContent)).toEqual(['Windows', 'Linux']);
  expect(root.querySelector('[role="tabpanel"]:not([hidden]) strong').textContent).toBe('bun');
  await act(async () => tabs[1].click());
  expect(root.querySelector('[role="tabpanel"]:not([hidden]) .visual-diff')).not.toBeNull();

  show(':::avi-tabs[Nested]\n:::avi-tab[One]\nFirst\n:::\n:::avi-tab[Two]\nSecond\n:::\n:::');
  expect(root.querySelectorAll('[role="tab"]').length).toBe(2);
  expect(root.textContent).not.toContain(':::');

  show('Build passed, but :callout[E2E not run]{kind="warning"}.\n\nAsk :mention{thread-id="abcdef1234567890"}.\n\n:::avi-file-mention{path="./src/App.jsx" line-from="3"}\n:::');
  expect(root.querySelector('.visual-inline-callout.callout-warning').textContent).toBe('E2E not run');
  expect(root.querySelector('.visual-mention').textContent).toBe('Thread abcdef12');
  expect(root.querySelector('.visual-file-ref').textContent).toContain('./src/App.jsx:3');
  expect(root.querySelector('.visual-panel')).toBeNull();
});

test('renders only relative file references and excerpts without opening host files', () => {
  for (const path of ['src/App.jsx', './src/App.jsx', '../src/App.jsx', 'src\\App.jsx']) {
    const normalized = path.replaceAll('\\', '/');
    show(`:fileref{path="${path}" line-from="2"}`);
    expect(root.querySelector('.visual-file-ref').textContent).toBe(`${normalized}:2`);
    expect(root.querySelector('a')).toBeNull();

    show(`:::avi-file-mention{path="${path}"}\nExcerpt\n:::`);
    expect(root.querySelector('.visual-panel').textContent).toContain(normalized);
    expect(root.querySelector('.visual-file-content').textContent).toBe('Excerpt');
  }

  for (const path of ['/etc/passwd', '\\server\\share', 'C:\\file', 'https://example.com/file', 'git+ssh:repo', 'src/\u0001file']) {
    for (const text of [
      `:fileref{path="${path}"}`,
      `:::avi-file-mention{path="${path}"}\nExcerpt\n:::`,
    ]) {
      show(text);
      expect(root.querySelector('.visual-file-ref, .visual-panel')).toBeNull();
    }
  }
});

test('renders all chart types with accessible values', () => {
  for (const type of ['bar', 'line', 'pie', 'progress']) {
    show(`::avi-chart{type="${type}" title="Counts" data='[{"label":"A","value":2,"max":4},{"label":"B","value":1,"max":4}]'}`);
    expect(root.querySelector('figure').getAttribute('aria-label')).toBe('Counts');
    expect(root.querySelectorAll('li').length).toBe(2);
    if (type === 'line' || type === 'pie') expect(root.querySelector('svg')).not.toBeNull();
    else expect(root.querySelector('progress').value).toBe(2);
  }
});

test('keeps invalid, incomplete and fenced directives literal, then renders completed streams', () => {
  for (const text of [
    '::avi-chart{type="bar" data=\'[{"label":"A","value":-1}]\'}',
    '::avi-chart{type="bar" data=\'[{"label":"A","value":1},{"label":"A","value":2}]\'}',
    '::finding[Bad]{level="P9"}',
    ':fileref{path="/etc/passwd"}',
    ':fileref{path="./file" line-from="4" line-to="2"}',
    '```markdown\n::callout[Literal]{kind="info"}\n```',
    ':::avi-diff\n```diff\n-old\n+new\n```',
  ]) {
    show(text);
    expect(root.querySelector('figure, .visual-heading, .visual-panel, .visual-file-ref')).toBeNull();
    expect(root.textContent).toContain(text.includes('fileref') ? 'fileref' : text.includes('avi-chart') ? 'avi-chart' : text.includes('finding') ? 'finding' : text.includes('callout') ? 'callout' : 'avi-diff');
  }
  show(':::avi-diff\n```diff\n-old\n+new\n```\n:::');
  expect(root.querySelector('.visual-diff')).not.toBeNull();
});

test('does not turn HTML, URLs or directive attributes into executable elements', () => {
  show('<script>alert(1)</script>\n\n<img src=x onerror="alert(1)">\n\n[bad](javascript:alert%281%29)\n\n::avi-copy{label="Safe" value="<img onerror=alert(1)>" onclick="alert(1)"}\n\n::callout[Safe]{kind="info" style="color:red"}');
  expect(root.querySelector('script, img, [onclick], [onerror], [style], [href^="javascript:"]')).toBeNull();
  expect(root.querySelector('.visual-panel pre').textContent).toBe('<img onerror=alert(1)>');
});

test('renders local MathML and rejects invalid equations', async () => {
  await import('katex');
  show('::latex[E = mc^2]');
  await act(async () => { await new Promise((resolve) => setTimeout(resolve, 20)); });
  expect(root.querySelector('math')).not.toBeNull();
  expect(root.querySelector('[style]')).toBeNull();
  show('::latex[\\\\unknowncommand{x}]');
  await act(async () => { await new Promise((resolve) => setTimeout(resolve, 20)); });
  expect(root.querySelector('math')).toBeNull();
  expect(root.querySelector('.visual-async').textContent).toContain('could not be rendered');
});

test('blocked Mermaid content falls back to source without rendering HTML', async () => {
  show(':::mermaid-diagram\n```mermaid\nflowchart LR\nA-->B\nclick A "https://example.com"\n```\n:::');
  await act(async () => { await Promise.resolve(); });
  expect(root.querySelector('.visual-async').textContent).toContain('could not be rendered');
  expect(root.querySelector('img, a')).toBeNull();
});
