// The IASP editor's elements, for any application's pages (docs/editor-and-resolved-document.md, "The editor").
// Served as it is, from the application's own origin. No imports.
//
// <iasp-changes>: what differs between two versions of a source, read-only.
//
//   <iasp-changes compare-endpoint="/admin/iasp/compare">
//     <textarea data-before readonly>…the earlier source…</textarea>
//     <textarea data-after readonly>…the later source…</textarea>
//   </iasp-changes>
//
// `compare-endpoint` is the application's own route. The element posts {before, after} to it, with `stage` when that
// attribute is set; the route adds the included files it may supply, forwards the request to iasp-mcp's
// POST /api/editor/compare and returns the answer as it is. An application that already has the answer puts it in a
// `comparison` attribute, as JSON, and no request is made.
//
// The two texts stay readable without this: they show when the script doesn't load, and when there is no answer.

export const CHANGES_TAG = 'iasp-changes';

export function escapeHtml(value) {
  return String(value ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
}

// Translucent colours, so that the page's own background and text colours hold in light and dark.
export const CHANGES_STYLE = `
  :host { display: block; font: inherit; color: inherit; }
  .summary { margin: 0 0 12px; }
  .note { margin: 4px 0; opacity: 0.8; font-size: 0.9em; }
  .change { margin: 0 0 14px; padding: 8px 12px; border: 1px solid rgba(128, 128, 128, 0.4); border-radius: 4px; }
  .where { margin: 0 0 6px; font-size: 0.85em; opacity: 0.8; }
  .touch { display: inline-block; margin-left: 6px; padding: 0 8px; border: 1px solid rgba(217, 119, 6, 0.8); border-radius: 999px;
    background: rgba(245, 158, 11, 0.18); font-weight: 600; }
  .text { margin: 0; white-space: pre-wrap; overflow-wrap: anywhere; line-height: 1.5; }
  del { background: rgba(220, 38, 38, 0.16); text-decoration: line-through; }
  ins { background: rgba(22, 163, 74, 0.18); text-decoration: underline; }
`;

export const UNAVAILABLE = "The comparison isn't available right now, so here are the two versions.";

const count = (n, one, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;
const KINDS = { changed: 'Changed', added: 'Added', removed: 'Removed' };

function linesOf(place) {
  return place.start_line === place.end_line ? `line ${place.start_line}` : `lines ${place.start_line}–${place.end_line}`;
}

function changeHtml(change) {
  // Lines are the later version's, where the passage is in it.
  const place = change.after ?? change.before ?? {};
  const where = [
    KINDS[change.kind] ?? change.kind,
    `${linesOf(place)}${change.after ? '' : ' of the earlier version'}`,
    ...(place.heading ? [`under “${place.heading}”`] : []),
    ...(change.hidden ? ['not in this output'] : []),
  ].map(escapeHtml).join(' · ');
  const segments = change.segments ?? [
    ...(change.old_text ? [{ op: 'removed', text: change.old_text }] : []),
    ...(change.new_text ? [{ op: 'added', text: change.new_text }] : []),
  ];
  const tag = { removed: 'del', added: 'ins' };
  const text = segments.map(({ op, text }) => (tag[op] ? `<${tag[op]}>${escapeHtml(text)}</${tag[op]}>` : escapeHtml(text))).join('');
  return `<li class="change" part="change" data-kind="${escapeHtml(change.kind)}">
    <p class="where">${where}${(change.touches ?? []).map(t => `<span class="touch" part="touch">${escapeHtml(t)}</span>`).join('')}</p>
    <p class="text" part="text">${text}</p>
    ${change.white_space_only ? '<p class="note">Only white space differs here.</p>' : ''}</li>`;
}

/** A comparison, as iasp-mcp's compare endpoint returns it, as HTML. */
export function renderChanges(comparison) {
  const changes = comparison.changes ?? [];
  const blank = comparison.blank_lines_changed_at ?? [];
  const missing = comparison.missing_files ?? [];
  const of = kind => changes.filter(c => c.kind === kind).length;
  const marked = changes.filter(c => c.touches?.length).length;
  const summary = comparison.identical ? 'The two versions are the same.'
    : !changes.length ? 'No passage differs.'
    : `${[['changed', of('changed')], ['added', of('added')], ['removed', of('removed')]].filter(([, n]) => n)
      .map(([what, n], i) => (i ? `${n} ${what}` : `${count(n, 'passage')} ${what}`)).join(', ')}. ${
      marked ? `${marked} of ${changes.length} ${marked === 1 ? 'touches' : 'touch'} a number, quotation, citation or link.` : 'None touches a number, quotation, citation or link.'}`;
  const notes = [
    ...(blank.length ? [`Blank lines were added or removed before ${blank.length === 1 ? 'line' : 'lines'} ${blank.join(', ')}. This can change how the text reads.`] : []),
    ...(comparison.line_endings_changed ? ['Line endings differ.'] : []),
    ...(!comparison.identical && !changes.length && !blank.length && !comparison.line_endings_changed ? ['Only white space differs.'] : []),
    ...(missing.length ? [`These files weren't looked at, so changes in what they hold aren't marked: ${missing.join(', ')}.`] : []),
  ];
  return `<style>${CHANGES_STYLE}</style>
  <p class="summary" part="summary" role="status">${escapeHtml(summary)}</p>
  ${notes.map(n => `<p class="note" part="note">${escapeHtml(n)}</p>`).join('')}
  ${changes.length ? `<ol style="list-style: none; margin: 0; padding: 0">${changes.map(changeHtml).join('')}</ol>` : ''}`;
}

/** What shows without a comparison: why, and the two texts the page gave. */
export function renderNoChanges(message = UNAVAILABLE) {
  return `<style>${CHANGES_STYLE}</style><p class="note" part="note" role="status">${escapeHtml(message)}</p><slot></slot>`;
}

const Base = globalThis.HTMLElement ?? class {};

export class IaspChanges extends Base {
  static observedAttributes = ['compare-endpoint', 'comparison', 'stage'];

  constructor() {
    super();
    this.attachShadow({ mode: 'open' });
    this.sequence = 0;
  }

  connectedCallback() { this.refresh(); }
  attributeChangedCallback() { if (this.isConnected) this.refresh(); }

  /** Compare again, for a page that has put other texts in. */
  async refresh() {
    const mine = ++this.sequence;
    const comparison = this.given() ?? await this.ask();
    if (mine !== this.sequence) return;
    this.shadowRoot.innerHTML = comparison ? renderChanges(comparison) : renderNoChanges(this.getAttribute('unavailable-message') || undefined);
  }

  given() {
    try {
      const comparison = JSON.parse(this.getAttribute('comparison') || 'null');
      return Array.isArray(comparison?.changes) ? comparison : null;
    } catch {
      return null;
    }
  }

  async ask() {
    const endpoint = this.getAttribute('compare-endpoint');
    const before = this.querySelector('[data-before]');
    const after = this.querySelector('[data-after]');
    if (!endpoint || !before || !after) return null;
    const text = el => el.value ?? el.textContent;
    const stage = this.getAttribute('stage');
    this.shadowRoot.innerHTML = renderNoChanges('Comparing…');
    try {
      const response = await fetch(endpoint, { method: 'POST', headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ before: text(before), after: text(after), ...(stage ? { stage } : {}) }) });
      const answer = response.ok ? await response.json() : null;
      return Array.isArray(answer?.changes) ? answer : null;
    } catch {
      return null;
    }
  }
}

if (globalThis.customElements && !globalThis.customElements.get(CHANGES_TAG)) globalThis.customElements.define(CHANGES_TAG, IaspChanges);
