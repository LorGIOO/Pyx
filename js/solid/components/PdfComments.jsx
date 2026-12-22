// The comments of the PDF as a list beside it, like Acrobat's comments pane:
// by page, with their author and date; a click takes the viewer to one. They
// can be answered, edited, marked as done, deleted, or hidden from the pages.
import { createEffect, createMemo, createSignal, For, Show } from 'solid-js';
import { t } from '../../core/i18n.js';
import { goToOutline } from '../../pdf/preview.js';
import { comments, editComment, deleteComment, focusComment, hideComments, signature } from '../../pdf/annotate.js';
import { noteHeader } from '../../pdf/annot-geom.js';
import { annotRev, commentFocus, commentsHidden, setCommentsOpen } from '../stores/previewStore.js';
import { icons as ICO } from './ribbon/icons.js';

const EYE = '<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.2"><path d="M1.5 8S4 3.6 8 3.6 14.5 8 14.5 8 12 12.4 8 12.4 1.5 8 1.5 8z"/><circle cx="8" cy="8" r="2"/>';
const eye = (off) => `${EYE}${off ? '<path d="m3 13 10-10"/>' : ''}</svg>`;

// What is being written, kept out of the rows: a change to any comment (or a
// recompile) redraws the list. { id, reply, text }
const [draft, setDraft] = createSignal(null);

function send() {
  const d = draft();
  setDraft(null);
  const text = d.text.trim();
  if (!text) return;
  if (!d.reply) { editComment(d.id, { str: text }); return; }
  const c = comments().find((x) => x.a.id === d.id);
  if (c) editComment(d.id, { re: [...(c.a.re || []), { str: text, ...signature() }] });
}

function Row(p) {
  const a = () => p.item.a;
  let row;
  const goTo = () => {
    focusComment(a().id);
    const y = a().rects ? a().rects[0][1] : a().y;
    goToOutline({ at: { idx: p.item.n - 1, top: (a().ph || 842) - Math.max(0, y - 90) } });
  };
  const act = (fn) => (e) => { e.stopPropagation(); fn(); };
  const write = (reply) => act(() => setDraft({ id: a().id, reply, text: reply ? '' : a().str }));
  createEffect(() => { if (commentFocus() === a().id) row.scrollIntoView({ block: 'nearest' }); });
  return (
    <div class="pdfc" classList={{ current: commentFocus() === a().id, done: !!a().done }} style={{ '--note': a().c }} ref={row} onClick={goTo}>
      <div class="pdfc-head">{noteHeader(a()) || t('Comentario', 'Comment')}</div>
      <Show when={a().txt}><div class="pdfc-quote">{a().txt}</div></Show>
      <div class="pdfc-text">{a().str}</div>
      <For each={a().re}>
        {(r) => <div class="pdfc-reply"><div class="pdfc-head">{noteHeader(r)}</div>{r.str}</div>}
      </For>
      <Show when={draft() && draft().id === a().id} fallback={
        <div class="pdfc-acts">
          <button onClick={write(true)}>{t('Responder', 'Reply')}</button>
          <button onClick={write(false)}>{t('Editar', 'Edit')}</button>
          <button onClick={act(() => editComment(a().id, { done: a().done ? undefined : true }))}>{a().done ? t('Reabrir', 'Reopen') : t('Hecho', 'Done')}</button>
          <button onClick={act(() => deleteComment(a().id))}>{t('Borrar', 'Delete')}</button>
        </div>
      }>
        <textarea rows="3" value={draft().text} placeholder={t('Ctrl+Intro termina, Esc cancela', 'Ctrl+Enter finishes, Esc cancels')}
          ref={(el) => requestAnimationFrame(() => el.focus())}
          onClick={(e) => e.stopPropagation()}
          onInput={(e) => { draft().text = e.target.value; }}
          onKeyDown={(e) => {
            e.stopPropagation();
            if (e.key === 'Escape') setDraft(null);
            else if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) send();
          }}
          onBlur={() => { if (draft() && draft().id === a().id) send(); }} />
      </Show>
    </div>
  );
}

export default function PdfComments() {
  const list = createMemo(() => { annotRev(); return comments().map(({ n, a }) => ({ n, a: { ...a } })); });
  return (
    <div class="pdfc-pane">
      <div class="pdfc-bar">
        <span class="pdfo-title">{t('Comentarios', 'Comments')} ({list().length})</span>
        <button class={`pv-btn${commentsHidden() ? ' active' : ''}`} innerHTML={eye(commentsHidden())}
          title={commentsHidden() ? t('Mostrar los comentarios en las páginas', 'Show the comments on the pages') : t('Ocultar los comentarios de las páginas', 'Hide the comments from the pages')}
          onClick={() => hideComments(!commentsHidden())}></button>
        <button class="pv-btn" innerHTML={ICO.close} title={t('Cerrar', 'Close')} onClick={() => setCommentsOpen(false)}></button>
      </div>
      <Show when={list().length} fallback={
        <div class="pdfo-empty">{t('Con la herramienta «Comentario», selecciona un texto para comentarlo o haz clic en cualquier punto de la página.', 'With the “Comment” tool, select some text to comment on it, or click anywhere on the page.')}</div>
      }>
        <For each={list()}>
          {(item, i) => (
            <>
              <Show when={!i() || list()[i() - 1].n !== item.n}><div class="pdfc-page">{t('Página', 'Page')} {item.n}</div></Show>
              <Row item={item} />
            </>
          )}
        </For>
      </Show>
    </div>
  );
}
