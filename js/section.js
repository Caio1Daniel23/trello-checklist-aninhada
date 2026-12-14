/**
 * section.js — Interface da checklist aninhada (iframe da card-back-section).
 *
 * DECISÃO DE ACESSIBILIDADE: listas aninhadas (<ul>/<li>) com checkboxes NATIVOS
 * rotulados, em vez de role="tree".
 *   - O padrão ARIA "tree" exige foco itinerante (roving tabindex) e não prevê vários
 *     controles interativos dentro de cada treeitem (checkbox, texto editável, botões
 *     de subitem/excluir). Isso confunde leitores de tela e é frágil de implementar.
 *   - Listas aninhadas são anunciadas com nível e quantidade de itens por todos os
 *     leitores de tela; checkboxes nativos trazem estado, rótulo e "indisponível" sem
 *     ARIA extra. O botão de recolher usa aria-expanded + aria-controls.
 *   - A navegação com ↑/↓, Espaço etc. é um atalho adicional; Tab continua percorrendo
 *     todos os controles normalmente.
 *
 * DECISÃO DE GRAVAÇÃO (documentação do Trello): "card-back-section iframes are reloaded
 * whenever pluginData is changed on the card via t.set()". Por isso:
 *   - toda alteração é uma operação idempotente (ver tree.js/applyOp), aplicada na tela
 *     e enfileirada; ao gravar, o valor atual é relido e a fila é reaplicada sobre ele;
 *   - foco, item em edição (com o texto digitado) e operações pendentes são guardados
 *     no sessionStorage e restaurados quando o iframe é recarregado;
 *   - o texto é gravado ao confirmar a edição (Enter, Tab, ↑/↓, sair do campo), não a
 *     cada pausa na digitação, para o recarregamento não interromper quem digita.
 *     Para gravar também durante a digitação, mude AUTOSAVE_WHILE_TYPING para true.
 *
 * SEGURANÇA: nenhum texto do usuário é inserido com innerHTML — só textContent,
 * createElement e setAttribute.
 */

import * as T from './tree.js';
import { createStore, sizeInfo } from './storage.js';

const SAVE_DEBOUNCE_MS = 400; // agrupa gravações de texto e de mudanças estruturais
const AUTOSAVE_WHILE_TYPING = false; // ver comentário no topo
const UI_RESTORE_MAX_AGE_MS = 10_000; // foco/edição: só logo após o recarregamento
const PENDING_MAX_AGE_MS = 120_000; // operações não gravadas
const MESSAGE_TIMEOUT_MS = 8_000;
const BLOCKED_HINT_MS = 4_000; // tempo que a dica "Conclua os subitens primeiro" fica visível

const MESSAGES = {
  [T.ERR.EMPTY_TEXT]: 'O texto do item não pode ficar vazio.',
  [T.ERR.NO_PREVIOUS_SIBLING]: 'Não há item acima, no mesmo nível, para virar subitem.',
  [T.ERR.ALREADY_ROOT]: 'O item já está no primeiro nível.',
  [T.ERR.EDGE]: 'O item já está no limite da lista.',
  [T.ERR.NOT_FOUND]: 'Este item não existe mais (pode ter sido excluído por outra pessoa).',
  [T.ERR.CYCLE]: 'Um item não pode ser movido para dentro dele mesmo.',
};

function blockedMessage(done, total) {
  return `Conclua os subitens primeiro (${done}/${total})`;
}

function errorMessage(error) {
  if (!error) return '';
  if (error.code === T.ERR.BLOCKED) return `${blockedMessage(error.done, error.total)}.`;
  return MESSAGES[error.code] || 'Não foi possível concluir a ação.';
}

/* ------------------------------------------------------------------ */
/* Utilidades de DOM                                                   */
/* ------------------------------------------------------------------ */

/** Cria um elemento. Texto sempre via textContent / nós de texto. */
function h(tag, opts = {}, children = []) {
  const e = document.createElement(tag);
  if (opts.cls) e.className = opts.cls;
  if (opts.text != null) e.textContent = opts.text;
  if (opts.attrs) {
    for (const [k, v] of Object.entries(opts.attrs)) {
      if (v === null || v === undefined || v === false) continue;
      e.setAttribute(k, v === true ? '' : String(v));
    }
  }
  if (opts.props) Object.assign(e, opts.props);
  if (opts.role) e.dataset.role = opts.role;
  if (opts.id != null) e.dataset.id = opts.id;
  for (const c of children) if (c) e.append(c);
  return e;
}

/** Ícone de seta (chevron para baixo); o CSS gira quando o item está recolhido. */
function chevronIcon() {
  const NS = 'http://www.w3.org/2000/svg';
  const svg = document.createElementNS(NS, 'svg');
  svg.setAttribute('viewBox', '0 0 16 16');
  svg.setAttribute('width', '16');
  svg.setAttribute('height', '16');
  svg.setAttribute('aria-hidden', 'true');
  svg.setAttribute('focusable', 'false');
  const path = document.createElementNS(NS, 'path');
  path.setAttribute('d', 'M4 6l4 4 4-4');
  path.setAttribute('fill', 'none');
  path.setAttribute('stroke', 'currentColor');
  path.setAttribute('stroke-width', '2');
  path.setAttribute('stroke-linecap', 'round');
  path.setAttribute('stroke-linejoin', 'round');
  svg.append(path);
  return svg;
}

function safeSessionStorage() {
  try {
    const s = window.sessionStorage;
    const probe = '__nc_probe__';
    s.setItem(probe, '1');
    s.removeItem(probe);
    return s;
  } catch {
    return null; // armazenamento bloqueado: segue sem restauração
  }
}

/* ------------------------------------------------------------------ */
/* Montagem                                                            */
/* ------------------------------------------------------------------ */

/**
 * Monta a checklist em `root` usando o objeto `t` do Trello (ou um mock com
 * get/set/remove/render/sizeTo/getContext).
 */
export function mount(t, root, { session = safeSessionStorage() } = {}) {
  const store = createStore(t);

  let cardId = 'card';
  try {
    cardId = (t.getContext && t.getContext().card) || 'card';
  } catch {
    /* sem contexto: usa chave genérica */
  }
  const SESSION_KEY = `nc:ui:${cardId}`;

  let canWrite = true;
  try {
    if (typeof t.memberCanWriteToModel === 'function') canWrite = !!t.memberCanWriteToModel('card');
  } catch {
    canWrite = true; // na dúvida, o Trello recusa a gravação e mostramos o erro
  }

  const state = {
    tree: [],
    loaded: false,
    readOnly: canWrite ? null : 'perm', // null | 'perm' | 'version'
    editing: null, // { kind: 'item', id, draft, original } | { kind: 'new', parentId, index, draft }
    confirmId: null,
    blockedFlash: null, // id do pai cuja dica de bloqueio está visível
    pasteOpen: false,
    pasteDraft: '',
    pending: [], // operações ainda não gravadas
    message: null, // { text, tone, until }
    title: '', // nome personalizado (só para o cálculo de espaço; o Trello exibe o título)
  };

  let inflight = 0; // quantas operações do início de `pending` estão sendo gravadas
  let saving = false;
  let saveTimer = null;
  let rendering = false;
  let pointerDown = false;
  let suppressClickUntil = 0;
  let msgTimer = null;
  let resizeFrame = 0;
  let lastFocus = null; // { role, id }
  let restoreFocusSpec = null;
  let restoredMessage = null;
  let blockedTimer = null;
  let destroyed = false;

  restoreSession();

  /* ---------------- Esqueleto fixo (regiões live não são recriadas) ---------------- */

  root.classList.add('nc');
  root.replaceChildren();

  const els = {};
  els.progressWrap = h('div', { cls: 'nc-progress' });
  els.progressPct = h('span', { cls: 'nc-progress-pct', attrs: { 'aria-hidden': 'true' } });
  els.progressFill = h('div', { cls: 'nc-progress-fill' });
  els.progressBar = h(
    'div',
    {
      cls: 'nc-progress-bar',
      attrs: { role: 'progressbar', 'aria-label': 'Progresso da checklist', 'aria-valuemin': '0' },
    },
    [els.progressFill]
  );
  els.progressWrap.append(els.progressPct, els.progressBar);

  els.size = h('p', { cls: 'nc-size', attrs: { hidden: true } });
  els.notice = h('p', { cls: 'nc-notice', attrs: { hidden: true } });
  els.msg = h('p', { cls: 'nc-msg', attrs: { role: 'status', 'aria-live': 'polite', 'aria-atomic': 'true' } });

  els.tree = h('ul', {
    cls: 'nc-tree',
    attrs: { 'aria-label': 'Checklist aninhada', 'aria-describedby': 'nc-tree-help' },
  });
  els.empty = h('p', {
    cls: 'nc-empty',
    text: 'Nenhum item ainda. Use “Adicionar item” ou cole uma lista com recuo para criar subníveis.',
  });

  els.addRoot = h('button', {
    cls: 'nc-btn nc-btn-primary',
    text: 'Adicionar item',
    role: 'add-root',
    attrs: { type: 'button' },
  });
  els.pasteToggle = h('button', {
    cls: 'nc-btn',
    text: 'Colar lista',
    role: 'paste-toggle',
    attrs: { type: 'button', 'aria-expanded': 'false', 'aria-controls': 'nc-paste' },
  });
  els.footer = h('div', { cls: 'nc-footer' }, [els.addRoot, els.pasteToggle]);

  els.pasteInput = h('textarea', {
    cls: 'nc-paste-input',
    role: 'paste-input',
    attrs: { id: 'nc-paste-input', rows: '5', 'aria-describedby': 'nc-paste-help', spellcheck: 'true' },
  });
  els.paste = h('div', { cls: 'nc-paste', attrs: { id: 'nc-paste', hidden: true } }, [
    h('label', { cls: 'nc-paste-label', text: 'Colar lista', attrs: { for: 'nc-paste-input' } }),
    h('p', {
      cls: 'nc-help',
      text: 'Um item por linha. Recue com 2 espaços ou Tab para criar subitens.',
      attrs: { id: 'nc-paste-help' },
    }),
    els.pasteInput,
    h('div', { cls: 'nc-paste-actions' }, [
      h('button', {
        cls: 'nc-btn nc-btn-primary',
        text: 'Adicionar itens',
        role: 'paste-apply',
        attrs: { type: 'button' },
      }),
      h('button', { cls: 'nc-btn', text: 'Cancelar', role: 'paste-cancel', attrs: { type: 'button' } }),
    ]),
  ]);

  // Os atalhos de teclado continuam funcionando, mas não são exibidos na tela.
  // Para leitores de tela, ficam descritos em texto oculto (nc-tree-help).
  els.treeHelp = h('span', {
    cls: 'nc-visually-hidden',
    text: 'Enter edita o item; Espaço marca ou desmarca; setas para cima e para baixo navegam; Alt com setas move o item; Delete exclui.',
    attrs: { id: 'nc-tree-help' },
  });
  els.srLive = h('span', {
    cls: 'nc-visually-hidden',
    attrs: { role: 'status', 'aria-live': 'polite', 'aria-atomic': 'true' },
  });
  els.inputHelp = h('span', {
    cls: 'nc-visually-hidden',
    text: 'Enter salva e cria um item abaixo; Esc cancela; Tab vira subitem; Shift+Tab volta um nível.',
    attrs: { id: 'nc-input-help' },
  });

  root.append(
    els.progressWrap,
    els.size,
    els.notice,
    els.msg,
    els.tree,
    els.empty,
    els.footer,
    els.paste,
    els.treeHelp,
    els.srLive,
    els.inputHelp
  );

  /* ---------------- Sessão (sobrevive ao recarregamento do iframe) ---------------- */

  function persistSession() {
    if (!session) return;
    try {
      session.setItem(
        SESSION_KEY,
        JSON.stringify({
          at: Date.now(),
          editing: state.editing,
          focus: lastFocus,
          pending: state.pending,
          paste: state.pasteOpen ? state.pasteDraft : null,
          message: state.message,
        })
      );
    } catch {
      /* cota cheia ou bloqueado: ignora */
    }
  }

  function restoreSession() {
    if (!session) return;
    let data;
    try {
      data = JSON.parse(session.getItem(SESSION_KEY) || 'null');
    } catch {
      data = null;
    }
    if (!data || typeof data !== 'object' || typeof data.at !== 'number') return;
    const age = Date.now() - data.at;
    if (age < PENDING_MAX_AGE_MS && Array.isArray(data.pending)) {
      state.pending = data.pending.filter((op) => op && typeof op === 'object' && typeof op.type === 'string');
    }
    if (age < UI_RESTORE_MAX_AGE_MS) {
      const ed = data.editing;
      if (ed && typeof ed === 'object' && typeof ed.draft === 'string') {
        if (ed.kind === 'item' && typeof ed.id === 'string') {
          state.editing = { kind: 'item', id: ed.id, draft: ed.draft, original: String(ed.original ?? '') };
        } else if (ed.kind === 'new') {
          state.editing = {
            kind: 'new',
            parentId: typeof ed.parentId === 'string' ? ed.parentId : null,
            index: Number.isInteger(ed.index) ? ed.index : null,
            draft: ed.draft,
          };
        }
      }
      if (data.focus && typeof data.focus.role === 'string') restoreFocusSpec = data.focus;
      if (typeof data.paste === 'string') {
        state.pasteOpen = true;
        state.pasteDraft = data.paste;
      }
    }
    const m = data.message;
    if (m && typeof m.text === 'string' && typeof m.until === 'number' && m.until > Date.now()) {
      restoredMessage = { text: m.text, tone: m.tone === 'error' ? 'error' : 'info', until: m.until };
    }
  }

  /* ---------------- Mensagens ---------------- */

  /**
   * Mostra uma mensagem na região aria-live. A mensagem também vai para a sessão,
   * para continuar visível se o Trello recarregar o iframe logo em seguida.
   */
  function announce(text, tone = 'info', duration = MESSAGE_TIMEOUT_MS) {
    clearTimeout(msgTimer);
    state.message = { text, tone, until: Date.now() + duration };
    persistSession();
    els.msg.textContent = '';
    els.msg.className = `nc-msg nc-msg-${tone}`;
    // Pequeno atraso para que o mesmo texto seja anunciado de novo pelo leitor de tela.
    setTimeout(() => {
      els.msg.textContent = text;
      requestResize();
    }, 30);
    msgTimer = setTimeout(() => {
      els.msg.textContent = '';
      state.message = null;
      persistSession();
      requestResize();
    }, duration);
  }

  function readOnlyText() {
    if (state.readOnly === 'version') {
      return 'Esta checklist foi salva por uma versão mais nova do Power-Up. A edição está bloqueada para não perder dados.';
    }
    return 'Você não tem permissão para editar este cartão.';
  }

  /* ---------------- Altura do iframe ---------------- */

  function requestResize() {
    if (resizeFrame) return;
    resizeFrame = requestAnimationFrame(() => {
      resizeFrame = 0;
      try {
        const p = t.sizeTo(root);
        if (p && typeof p.catch === 'function') p.catch(() => {});
      } catch {
        /* fora do Trello */
      }
    });
  }
  const resizeObserver = typeof ResizeObserver === 'function' ? new ResizeObserver(requestResize) : null;
  if (resizeObserver) resizeObserver.observe(root);

  /* ---------------- Renderização ---------------- */

  function draftIndexFor(parentId, length) {
    const ed = state.editing;
    if (!ed || ed.kind !== 'new' || (ed.parentId ?? null) !== parentId) return -1;
    return ed.index == null ? length : Math.max(0, Math.min(ed.index, length));
  }

  function buildDraft() {
    const ed = state.editing;
    const input = h('input', {
      cls: 'nc-input',
      role: 'draft',
      attrs: {
        type: 'text',
        maxlength: String(T.MAX_TEXT),
        'aria-label': 'Novo item',
        'aria-describedby': 'nc-input-help',
        placeholder: 'Novo item',
        autocomplete: 'off',
      },
      props: { value: ed.draft },
    });
    const row = h('div', { cls: 'nc-row nc-row-draft' }, [
      h('span', { cls: 'nc-twisty-spacer', attrs: { 'aria-hidden': 'true' } }),
      h('span', { cls: 'nc-check-placeholder', attrs: { 'aria-hidden': 'true' } }),
      h('div', { cls: 'nc-body' }, [input]),
    ]);
    return h('li', { cls: 'nc-item nc-item-draft' }, [row]);
  }

  function buildItems(list, parentId, nums) {
    const out = [];
    const draftAt = draftIndexFor(parentId, list.length);
    list.forEach((node, i) => {
      if (draftAt === i) out.push(buildDraft());
      out.push(buildItem(node, nums));
    });
    if (draftAt === list.length) out.push(buildDraft());
    return out;
  }

  function buildItem(node, nums) {
    const { id } = node;
    const num = nums.get(id);
    const hasKids = node.children.length > 0;
    const prog = T.childProgress(node);
    const blocked = !node.checked && !T.canCheck(node);
    const flashing = blocked && state.blockedFlash === id;
    const ro = !!state.readOnly;
    const editingThis = !!(state.editing && state.editing.kind === 'item' && state.editing.id === id);
    const draftInside = !!(state.editing && state.editing.kind === 'new' && state.editing.parentId === id);
    const expanded = !node.collapsed || draftInside;
    const groupId = `nc-g-${id}`;

    const parts = [];

    if (hasKids) {
      parts.push(
        h(
          'button',
          {
            cls: `nc-icon-btn nc-twisty${expanded ? '' : ' is-collapsed'}`,
            role: 'twisty',
            id,
            attrs: {
              type: 'button',
              'aria-expanded': String(expanded),
              'aria-controls': groupId,
              'aria-label': `${expanded ? 'Recolher' : 'Expandir'} subitens de ${num}`,
            },
          },
          [chevronIcon()]
        )
      );
    } else {
      parts.push(h('span', { cls: 'nc-twisty-spacer', attrs: { 'aria-hidden': 'true' } }));
    }

    const describedBy = [`nc-s-${id}`];
    if (hasKids) describedBy.push(`nc-h-${id}`);

    const check = h('input', {
      cls: 'nc-check',
      role: 'check',
      id,
      attrs: {
        type: 'checkbox',
        id: `nc-c-${id}`,
        'aria-labelledby': `nc-n-${id} nc-t-${id}`,
        'aria-describedby': hasKids ? `nc-h-${id}` : null,
        'aria-disabled': blocked || ro ? 'true' : null,
      },
      // Bloqueado pela regra 4.2: continua clicável (aria-disabled) para que a
      // tentativa mostre a dica; somente leitura usa disabled nativo.
      props: { checked: node.checked, disabled: ro },
    });
    parts.push(check);

    const body = h('div', { cls: 'nc-body' });
    body.append(h('span', { cls: 'nc-num', text: num, attrs: { id: `nc-n-${id}` } }));

    if (editingThis) {
      body.append(
        h('input', {
          cls: 'nc-input',
          role: 'input',
          id,
          attrs: {
            type: 'text',
            id: `nc-t-${id}`,
            maxlength: String(T.MAX_TEXT),
            'aria-label': `Editar item ${num}`,
            'aria-describedby': 'nc-input-help',
            autocomplete: 'off',
          },
          props: { value: state.editing.draft },
        })
      );
    } else {
      body.append(
        h('button', {
          cls: 'nc-text',
          role: 'text',
          id,
          text: node.text,
          attrs: {
            type: 'button',
            id: `nc-t-${id}`,
            'aria-describedby': describedBy.join(' '),
            'aria-disabled': ro ? 'true' : null,
          },
        })
      );
    }
    body.append(
      h('span', {
        cls: 'nc-visually-hidden',
        text: `Item ${num}, ${node.checked ? 'concluído' : 'pendente'}.`,
        attrs: { id: `nc-s-${id}` },
      })
    );
    if (hasKids) {
      body.append(
        h('span', {
          cls: `nc-hint${flashing ? ' nc-hint-blocked' : ''}${prog.done === prog.total ? ' nc-hint-done' : ''}`,
          text: flashing ? blockedMessage(prog.done, prog.total) : `${prog.done}/${prog.total}`,
          attrs: { id: `nc-h-${id}` },
        })
      );
    }
    parts.push(body);

    if (!ro) {
      parts.push(
        h('span', { cls: 'nc-actions' }, [
          h('button', {
            cls: 'nc-icon-btn',
            role: 'add-child',
            id,
            text: '+',
            attrs: { type: 'button', 'aria-label': `Adicionar subitem em ${num}`, title: 'Adicionar subitem' },
          }),
          h('button', {
            cls: 'nc-icon-btn nc-icon-danger',
            role: 'delete',
            id,
            text: '×',
            attrs: { type: 'button', 'aria-label': `Excluir item ${num}`, title: 'Excluir' },
          }),
        ])
      );
    }

    const li = h('li', { cls: 'nc-item', id }, [
      h('div', { cls: `nc-row${node.checked ? ' is-checked' : ''}` }, parts),
    ]);

    if (state.confirmId === id) {
      const n = T.countDescendants(node);
      const question = n
        ? `Excluir “${node.text}” e ${n} ${n === 1 ? 'subitem' : 'subitens'}?`
        : `Excluir “${node.text}”?`;
      li.append(
        h('div', { cls: 'nc-confirm', attrs: { role: 'group', 'aria-label': 'Confirmar exclusão' } }, [
          h('span', { cls: 'nc-confirm-text', text: question }),
          h('button', {
            cls: 'nc-btn nc-btn-danger',
            role: 'confirm-delete',
            id,
            text: 'Excluir',
            attrs: { type: 'button' },
          }),
          h('button', { cls: 'nc-btn', role: 'cancel-delete', id, text: 'Cancelar', attrs: { type: 'button' } }),
        ])
      );
    }

    if (hasKids || draftInside) {
      const group = h(
        'ul',
        { cls: 'nc-group', attrs: { id: groupId, hidden: !expanded } },
        buildItems(node.children, id, nums)
      );
      li.append(group);
    }
    return li;
  }

  function render() {
    rendering = true;
    try {
      const ro = !!state.readOnly;
      const { done, total } = T.progress(state.tree);
      const pct = total ? Math.round((done / total) * 100) : 0;

      els.progressWrap.hidden = total === 0;
      els.progressPct.textContent = `${pct}%`;
      els.progressFill.style.width = `${pct}%`;
      els.progressWrap.classList.toggle('is-complete', total > 0 && done === total);
      els.progressBar.setAttribute('aria-valuemax', String(total));
      els.progressBar.setAttribute('aria-valuenow', String(done));
      els.progressBar.setAttribute('aria-valuetext', `${done} de ${total} itens concluídos (${pct}%)`);

      const size = sizeInfo(state.tree, { title: state.title });
      els.size.hidden = !size.warn;
      els.size.classList.toggle('is-over', size.over);
      els.size.textContent = `Espaço do cartão: ${size.percent}% (limite do Trello: ${size.limit} caracteres)`;

      els.notice.hidden = !ro;
      els.notice.textContent = ro ? readOnlyText() : '';

      els.empty.hidden = !state.loaded || total > 0 || (state.editing && state.editing.kind === 'new');
      if (!state.loaded) els.tree.setAttribute('aria-busy', 'true');
      else els.tree.removeAttribute('aria-busy');

      els.footer.hidden = ro;
      els.paste.hidden = ro || !state.pasteOpen;
      els.pasteToggle.setAttribute('aria-expanded', String(state.pasteOpen && !ro));
      if (els.pasteInput.value !== state.pasteDraft) els.pasteInput.value = state.pasteDraft;

      els.tree.replaceChildren(...buildItems(state.tree, null, T.numbering(state.tree)));
    } finally {
      rendering = false;
    }
    requestResize();
  }

  /* ---------------- Foco ---------------- */

  function describeFocus(el) {
    if (!el || !root.contains(el) || !el.dataset || !el.dataset.role) return null;
    return { role: el.dataset.role, id: el.dataset.id ?? null };
  }

  function findEl(role, id) {
    for (const el of root.querySelectorAll('[data-role]')) {
      if (el.dataset.role === role && (id == null || el.dataset.id === id)) return el;
    }
    return null;
  }

  function focusEl(el, { caretEnd = false, selection = null } = {}) {
    if (!el) return false;
    el.focus({ preventScroll: false });
    if (el.tagName === 'INPUT' && el.type === 'text') {
      if (selection) el.setSelectionRange(selection[0], selection[1]);
      else if (caretEnd) el.setSelectionRange(el.value.length, el.value.length);
    }
    return document.activeElement === el;
  }

  /** Foca o elemento equivalente após renderizar; usa alternativas se ele sumiu. */
  function focusSpec(spec, opts) {
    if (!spec) return false;
    if (spec.role === 'draft') return focusEl(findEl('draft'), opts);
    const el = findEl(spec.role, spec.id);
    if (el && !el.disabled) return focusEl(el, opts);
    if (spec.id != null) {
      const fallback = findEl('input', spec.id) || findEl('text', spec.id);
      if (fallback) return focusEl(fallback, opts);
    }
    return false;
  }

  /** Renderiza mantendo o foco e a seleção do texto (ex.: atualização vinda do Trello). */
  function renderPreservingFocus() {
    const active = document.activeElement;
    const spec = describeFocus(active);
    const selection =
      active && active.tagName === 'INPUT' && active.type === 'text' && root.contains(active)
        ? [active.selectionStart, active.selectionEnd]
        : null;
    render();
    if (spec) focusSpec(spec, { selection });
  }

  /** Lista de alvos de navegação ↑/↓ visíveis, em ordem. */
  function navTargets() {
    return [...els.tree.querySelectorAll('[data-role="text"], [data-role="input"], [data-role="draft"]')].filter(
      (el) => !el.closest('[hidden]')
    );
  }

  function neighborSpec(fromEl, delta) {
    const list = navTargets();
    const i = list.indexOf(fromEl);
    const target = i >= 0 ? list[i + delta] : null;
    return target ? describeFocus(target) : null;
  }

  /* ---------------- Gravação ---------------- */

  function queueOp(op) {
    // Agrupa edições de texto/recolhimento do mesmo item que ainda não começaram a ser
    // gravadas. Marcações não são agrupadas: a ordem delas importa para a regra 4.2.
    if (op.type === 'text' || op.type === 'collapse') {
      for (let i = state.pending.length - 1; i >= inflight; i--) {
        const p = state.pending[i];
        if (p.type === op.type && p.id === op.id) {
          state.pending.splice(i, 1);
          break;
        }
      }
    }
    state.pending.push(op);
  }

  /** Aplica uma operação na tela e agenda a gravação. Devolve true se aplicada. */
  function dispatch(op, { immediate = false } = {}) {
    if (state.readOnly) {
      announce(readOnlyText(), 'error');
      return false;
    }
    const res = T.applyOp(state.tree, op);
    if (res.error) {
      announce(errorMessage(res.error), res.error.code === T.ERR.BLOCKED ? 'info' : 'error');
      return false;
    }
    const size = sizeInfo(res.tree, { title: state.title });
    if (size.over) {
      // A mudança não é aplicada: a tela continua como estava.
      announce(
        `Sem espaço no cartão: a alteração ultrapassaria o limite de ${size.limit} caracteres do Trello (${size.percent}%). Exclua ou encurte itens para continuar.`,
        'error'
      );
      return false;
    }
    state.tree = res.tree;
    queueOp(op);
    persistSession();
    if (immediate) flush();
    else scheduleSave();
    return true;
  }

  function scheduleSave(delay = SAVE_DEBOUNCE_MS) {
    clearTimeout(saveTimer);
    saveTimer = setTimeout(flush, delay);
  }

  async function flush() {
    clearTimeout(saveTimer);
    saveTimer = null;
    if (saving || !state.pending.length) return;
    saving = true;
    inflight = state.pending.length;
    const ops = state.pending.slice(0, inflight);
    root.classList.add('is-saving');
    try {
      const res = await store.commit((remote) => T.applyOps(remote, ops).tree);
      state.pending = state.pending.slice(inflight);
      inflight = 0;
      state.tree = T.applyOps(res.tree, state.pending).tree;
      persistSession();
      renderPreservingFocus();
    } catch (err) {
      state.pending = [];
      inflight = 0;
      persistSession();
      if (err && err.code === 'SIZE') {
        announce(
          'Sem espaço no cartão: o limite de 4096 caracteres do Trello seria ultrapassado. A alteração foi desfeita.',
          'error'
        );
      } else if (err && err.code === 'READ_ONLY') {
        state.readOnly = 'version';
      } else {
        announce(
          'Não foi possível salvar (o cartão pode ter sido alterado por outra pessoa). A checklist foi recarregada; refaça a última alteração.',
          'error'
        );
      }
      await refresh();
    } finally {
      saving = false;
      root.classList.remove('is-saving');
      if (state.pending.length && !destroyed) scheduleSave(0);
    }
  }

  /** Lê o armazenamento e redesenha, sem perder edição em andamento nem a fila pendente. */
  async function refresh() {
    let data;
    try {
      data = await store.read();
    } catch {
      announce('Não foi possível carregar a checklist. Feche e abra o cartão novamente.', 'error');
      return;
    }
    if (destroyed) return;
    if (!data.ok) state.readOnly = 'version';
    state.title = data.title;
    state.tree = T.applyOps(data.tree, state.pending).tree;
    state.loaded = true;

    const ed = state.editing;
    if (ed && ed.kind === 'item' && !T.locate(state.tree, ed.id)) state.editing = null;
    if (ed && ed.kind === 'new' && ed.parentId != null && !T.locate(state.tree, ed.parentId)) {
      state.editing = { ...ed, parentId: null, index: null };
    }
    if (state.confirmId && !T.locate(state.tree, state.confirmId)) state.confirmId = null;
    if (state.readOnly) state.editing = null;

    if (restoreFocusSpec) {
      const spec = restoreFocusSpec;
      restoreFocusSpec = null;
      render();
      focusSpec(spec, { caretEnd: true });
    } else {
      renderPreservingFocus();
    }
    if (state.pending.length && !saving) flush();
  }

  /* ---------------- Edição ---------------- */

  /** Encerra a edição atual. Com commit=true grava o texto/novo item. Não renderiza. */
  function finishEditing({ commit = true } = {}) {
    const ed = state.editing;
    if (!ed) return { ok: true };
    state.editing = null;
    if (!commit) {
      persistSession();
      return { ok: true };
    }
    const text = T.sanitizeText(ed.draft);
    if (ed.kind === 'item') {
      if (!text) {
        announce(MESSAGES[T.ERR.EMPTY_TEXT] + ' O texto anterior foi mantido.', 'error');
        persistSession();
        return { ok: false };
      }
      if (text !== ed.original && T.locate(state.tree, ed.id)) {
        dispatch({ type: 'text', id: ed.id, text });
      }
      persistSession();
      return { ok: true, text };
    }
    // Novo item (rascunho): vazio é simplesmente descartado.
    if (!text) {
      persistSession();
      return { ok: true, discarded: true };
    }
    const id = T.createId(T.collectIds(state.tree));
    const added = dispatch({ type: 'add', id, parentId: ed.parentId ?? null, index: ed.index, text });
    persistSession();
    return { ok: added, id, parentId: ed.parentId ?? null, index: ed.index };
  }

  function startEdit(id) {
    if (state.readOnly) return announce(readOnlyText(), 'error');
    finishEditing();
    const loc = T.locate(state.tree, id);
    if (!loc) return;
    state.confirmId = null;
    state.editing = { kind: 'item', id, draft: loc.node.text, original: loc.node.text };
    persistSession();
    render();
    focusEl(findEl('input', id), { caretEnd: true });
  }

  /** Abre o campo de novo item em `parentId` (null = raiz), na posição `index` (null = fim). */
  function openDraft(parentId, index = null) {
    if (state.readOnly) return announce(readOnlyText(), 'error');
    finishEditing();
    state.confirmId = null;
    if (parentId != null) {
      const loc = T.locate(state.tree, parentId);
      if (!loc) return;
      if (loc.node.collapsed) dispatch({ type: 'collapse', id: parentId, value: false });
    }
    state.editing = { kind: 'new', parentId, index, draft: '' };
    persistSession();
    render();
    focusEl(findEl('draft'));
  }

  /**
   * Mostra a dica "Conclua os subitens primeiro (x/y)" ao lado do item por alguns
   * segundos (só quando alguém tenta marcar um pai com subitens pendentes).
   */
  function flashBlocked(id) {
    const loc = T.locate(state.tree, id);
    if (!loc) return;
    const { done, total } = T.childProgress(loc.node);
    clearTimeout(blockedTimer);
    state.blockedFlash = id;
    // Anúncio só para leitores de tela; na tela, a dica aparece ao lado do item.
    els.srLive.textContent = '';
    setTimeout(() => {
      els.srLive.textContent = `${blockedMessage(done, total)}.`;
    }, 30);
    renderPreservingFocus();
    blockedTimer = setTimeout(() => {
      if (destroyed || state.blockedFlash !== id) return;
      state.blockedFlash = null;
      renderPreservingFocus();
    }, BLOCKED_HINT_MS);
  }

  function toggle(id, value) {
    const loc = T.locate(state.tree, id);
    if (!loc) return;
    const target = value == null ? !loc.node.checked : value;
    if (target && !T.canCheck(loc.node)) return flashBlocked(id);
    dispatch({ type: 'toggle', id, value: target }, { immediate: true });
  }

  function indentEditing(outdentMode) {
    const ed = state.editing;
    if (!ed) return;
    if (ed.kind === 'item') {
      const draft = ed.draft;
      const text = T.sanitizeText(draft);
      if (text && text !== ed.original) dispatch({ type: 'text', id: ed.id, text });
      const res = outdentMode ? T.outdent(state.tree, ed.id) : T.indent(state.tree, ed.id);
      if (res.error) {
        announce(errorMessage(res.error), 'info');
      } else {
        dispatch({ type: 'place', id: ed.id, parentId: res.place.parentId, index: res.place.index });
      }
      const node = T.locate(state.tree, ed.id);
      state.editing = { kind: 'item', id: ed.id, draft, original: node ? node.node.text : ed.original };
      persistSession();
      render();
      focusEl(findEl('input', ed.id), { caretEnd: true });
      return;
    }
    // Rascunho: muda apenas a posição onde o novo item será criado.
    const parentLoc = ed.parentId != null ? T.locate(state.tree, ed.parentId) : null;
    const siblings = parentLoc ? parentLoc.node.children : state.tree;
    const index = ed.index == null ? siblings.length : Math.min(ed.index, siblings.length);
    if (!outdentMode) {
      const prev = siblings[index - 1];
      if (!prev) return announce(MESSAGES[T.ERR.NO_PREVIOUS_SIBLING], 'info');
      if (prev.collapsed) dispatch({ type: 'collapse', id: prev.id, value: false });
      state.editing = { ...ed, parentId: prev.id, index: null };
    } else {
      if (!parentLoc) return announce(MESSAGES[T.ERR.ALREADY_ROOT], 'info');
      state.editing = { ...ed, parentId: parentLoc.parent ? parentLoc.parent.id : null, index: parentLoc.index + 1 };
    }
    persistSession();
    render();
    focusEl(findEl('draft'), { caretEnd: true });
  }

  function insertOutline(text, parentId, index) {
    const nodes = T.parseOutline(text);
    if (!nodes.length) {
      announce('Nada para adicionar: o texto colado está vazio.', 'info');
      return false;
    }
    const items = T.assignIds(nodes, T.collectIds(state.tree));
    let count = 0;
    T.walk(items, () => count++);
    const ok = dispatch({ type: 'insert', parentId, index, items });
    if (ok) announce(`${count} ${count === 1 ? 'item adicionado' : 'itens adicionados'}.`);
    return ok;
  }

  function nextFocusAfterRemoval(id) {
    const rows = T.flatten(state.tree);
    const i = rows.findIndex((r) => r.node.id === id);
    if (i < 0) return null;
    const depth = rows[i].depth;
    for (let j = i + 1; j < rows.length; j++) {
      if (rows[j].depth <= depth) return { role: 'text', id: rows[j].node.id };
    }
    if (i > 0) return { role: 'text', id: rows[i - 1].node.id };
    return { role: 'add-root', id: null };
  }

  /* ---------------- Eventos ---------------- */

  root.addEventListener('focusin', (e) => {
    const spec = describeFocus(e.target);
    if (spec) {
      lastFocus = spec;
      persistSession();
    }
  });

  root.addEventListener(
    'pointerdown',
    () => {
      pointerDown = true;
    },
    true
  );
  const onPointerUp = () => {
    pointerDown = false;
    // Depois do clique: se o campo em edição perdeu o foco, confirma a edição.
    setTimeout(() => {
      if (destroyed) return;
      const active = document.activeElement;
      const input = findEl('input') || findEl('draft');
      if (state.editing && input && active !== input) {
        finishEditing();
        renderPreservingFocus();
      }
    }, 0);
  };
  window.addEventListener('pointerup', onPointerUp, true);

  root.addEventListener('focusout', (e) => {
    if (rendering || destroyed) return;
    const role = e.target.dataset && e.target.dataset.role;
    if (role !== 'input' && role !== 'draft') return;
    // Com o ponteiro pressionado, o clique (ou o pointerup) confirma a edição;
    // renderizar agora destruiria o botão que está sendo clicado.
    if (pointerDown) return;
    if (!state.editing) return;
    const next = describeFocus(e.relatedTarget);
    finishEditing();
    render();
    if (next) focusSpec(next);
  });

  root.addEventListener('input', (e) => {
    const role = e.target.dataset.role;
    if (role === 'paste-input') {
      state.pasteDraft = e.target.value;
      persistSession();
      return;
    }
    if ((role === 'input' || role === 'draft') && state.editing) {
      state.editing.draft = e.target.value;
      persistSession();
      if (AUTOSAVE_WHILE_TYPING && state.editing.kind === 'item') {
        const text = T.sanitizeText(e.target.value);
        if (text && text !== state.editing.original) {
          const res = T.setText(state.tree, state.editing.id, text);
          if (!res.error && !sizeInfo(res.tree, { title: state.title }).over) {
            state.tree = res.tree;
            state.editing.original = text;
            queueOp({ type: 'text', id: state.editing.id, text });
            persistSession();
            scheduleSave();
          }
        }
      }
    }
  });

  root.addEventListener('paste', (e) => {
    if (e.target.dataset.role !== 'draft' || !state.editing || state.editing.kind !== 'new') return;
    const text = e.clipboardData ? e.clipboardData.getData('text/plain') : '';
    if (!/[\r\n]/.test(text)) return; // uma linha: comportamento normal
    e.preventDefault();
    const ed = state.editing;
    const pre = finishEditing(); // grava o que já estava digitado, se houver
    let index = ed.index;
    if (pre.id && index != null) index += 1;
    insertOutline(text, ed.parentId ?? null, index);
    render();
    focusEl(els.addRoot);
  });

  root.addEventListener('change', (e) => {
    if (e.target.dataset.role !== 'check') return;
    finishEditing();
    toggle(e.target.dataset.id, e.target.checked);
    renderPreservingFocus();
  });

  // Pai com subitens pendentes: o clique no checkbox é cancelado (não marca) e a
  // dica aparece. Cancelar o clique impede o evento "change".
  root.addEventListener('click', (e) => {
    const cb = e.target;
    if (!cb.dataset || cb.dataset.role !== 'check' || cb.getAttribute('aria-disabled') !== 'true') return;
    e.preventDefault();
    if (!state.readOnly) {
      finishEditing();
      flashBlocked(cb.dataset.id);
    }
  });

  root.addEventListener('click', (e) => {
    const btn = e.target.closest('[data-role]');
    if (!btn || !root.contains(btn) || btn.tagName !== 'BUTTON') return;
    const { role, id } = btn.dataset;

    if (role === 'text') {
      if (e.detail === 0 && Date.now() < suppressClickUntil) return; // Espaço já tratado
      return startEdit(id);
    }

    switch (role) {
      case 'twisty': {
        finishEditing();
        const loc = T.locate(state.tree, id);
        if (loc) dispatch({ type: 'collapse', id, value: !loc.node.collapsed });
        render();
        focusSpec({ role: 'twisty', id });
        break;
      }
      case 'add-child':
        openDraft(id, null);
        break;
      case 'delete':
        finishEditing();
        state.confirmId = id;
        render();
        focusSpec({ role: 'cancel-delete', id });
        break;
      case 'confirm-delete': {
        const next = nextFocusAfterRemoval(id);
        state.confirmId = null;
        if (dispatch({ type: 'remove', id })) announce('Item excluído.');
        render();
        if (!focusSpec(next)) focusEl(els.addRoot);
        break;
      }
      case 'cancel-delete':
        state.confirmId = null;
        render();
        focusSpec({ role: 'delete', id });
        break;
      case 'add-root':
        openDraft(null, null);
        break;
      case 'paste-toggle':
        finishEditing();
        state.pasteOpen = !state.pasteOpen;
        persistSession();
        render();
        if (state.pasteOpen) focusEl(els.pasteInput);
        break;
      case 'paste-apply':
        finishEditing();
        if (insertOutline(els.pasteInput.value, null, null)) {
          state.pasteOpen = false;
          state.pasteDraft = '';
          persistSession();
          render();
          focusEl(els.pasteToggle);
        } else {
          render();
        }
        break;
      case 'paste-cancel':
        state.pasteOpen = false;
        state.pasteDraft = '';
        persistSession();
        render();
        focusEl(els.pasteToggle);
        break;
      default:
        break;
    }
  });

  root.addEventListener('keydown', (e) => {
    const el = e.target;
    const role = el.dataset ? el.dataset.role : null;
    const id = el.dataset ? el.dataset.id : null;
    const noMods = !e.altKey && !e.ctrlKey && !e.metaKey;

    // Esc dentro da confirmação de exclusão cancela.
    if (e.key === 'Escape' && el.closest('.nc-confirm')) {
      e.preventDefault();
      const cid = state.confirmId;
      state.confirmId = null;
      render();
      focusSpec({ role: 'delete', id: cid });
      return;
    }

    if (role === 'input' || role === 'draft') {
      if (e.isComposing) return; // IME (ex.: acentos em alguns teclados)
      if (e.key === 'Enter' && noMods && !e.shiftKey) {
        e.preventDefault();
        const ed = state.editing;
        if (!ed) return;
        if (ed.kind === 'item') {
          const loc = T.locate(state.tree, ed.id);
          const res = finishEditing();
          if (!res.ok) {
            render();
            return focusSpec({ role: 'text', id: ed.id });
          }
          if (loc) {
            openDraft(loc.parent ? loc.parent.id : null, loc.index + 1);
          } else {
            render();
          }
          return;
        }
        // Rascunho
        const res = finishEditing();
        if (res.discarded) {
          render();
          const prev = ed.parentId != null ? { role: 'text', id: ed.parentId } : { role: 'add-root' };
          return focusSpec(prev) || focusEl(els.addRoot);
        }
        if (res.ok) {
          state.editing = {
            kind: 'new',
            parentId: ed.parentId ?? null,
            index: ed.index == null ? null : ed.index + 1,
            draft: '',
          };
        } else {
          state.editing = ed; // não coube: mantém o texto para o usuário ajustar
        }
        persistSession();
        render();
        return focusEl(findEl('draft'), { caretEnd: true });
      }
      if (e.key === 'Escape') {
        e.preventDefault();
        e.stopPropagation();
        const ed = state.editing;
        finishEditing({ commit: false });
        render();
        if (ed && ed.kind === 'item') return focusSpec({ role: 'text', id: ed.id });
        const back = ed && ed.parentId != null ? { role: 'text', id: ed.parentId } : null;
        return focusSpec(back) || focusEl(els.addRoot);
      }
      if (e.key === 'Tab' && !e.altKey && !e.ctrlKey && !e.metaKey) {
        e.preventDefault();
        return indentEditing(e.shiftKey);
      }
      if ((e.key === 'ArrowUp' || e.key === 'ArrowDown') && noMods && !e.shiftKey) {
        const target = neighborSpec(el, e.key === 'ArrowUp' ? -1 : 1);
        if (!target) return;
        e.preventDefault();
        finishEditing();
        render();
        return focusSpec(target);
      }
      return;
    }

    if (role === 'text') {
      if ((e.key === 'ArrowUp' || e.key === 'ArrowDown') && e.altKey && !e.ctrlKey && !e.metaKey) {
        e.preventDefault();
        const res = T.move(state.tree, id, e.key === 'ArrowUp' ? -1 : 1);
        if (res.error) return announce(errorMessage(res.error), 'info');
        dispatch({ type: 'place', id, parentId: res.place.parentId, index: res.place.index });
        render();
        return focusSpec({ role: 'text', id });
      }
      if ((e.key === 'ArrowUp' || e.key === 'ArrowDown') && noMods) {
        e.preventDefault();
        const target = neighborSpec(el, e.key === 'ArrowUp' ? -1 : 1);
        if (target) focusSpec(target);
        return;
      }
      if ((e.key === ' ' || e.key === 'Spacebar') && noMods) {
        e.preventDefault();
        suppressClickUntil = Date.now() + 500;
        toggle(id);
        render();
        return focusSpec({ role: 'text', id });
      }
      if (e.key === 'Delete' && noMods && !state.readOnly) {
        e.preventDefault();
        state.confirmId = id;
        render();
        return focusSpec({ role: 'cancel-delete', id });
      }
    }
  });

  // Evita que o Espaço tratado no keydown ative o botão (edição) no keyup.
  root.addEventListener('keyup', (e) => {
    if ((e.key === ' ' || e.key === 'Spacebar') && e.target.dataset && e.target.dataset.role === 'text') {
      e.preventDefault();
    }
  });

  /* ---------------- Início ---------------- */

  render();
  if (restoredMessage) {
    announce(restoredMessage.text, restoredMessage.tone, Math.max(1000, restoredMessage.until - Date.now()));
  }
  if (typeof t.render === 'function') t.render(() => refresh());
  else refresh();

  /** Desliga listeners globais e temporizadores (usado pelo dev.html ao remontar). */
  function destroy() {
    destroyed = true;
    window.removeEventListener('pointerup', onPointerUp, true);
    if (resizeObserver) resizeObserver.disconnect();
    clearTimeout(saveTimer);
    clearTimeout(msgTimer);
    clearTimeout(blockedTimer);
  }

  return { refresh, destroy, getState: () => state };
}

/* Inicialização automática dentro do Trello (o dev.html define __NC_DEV__ e monta com um mock). */
if (typeof window !== 'undefined' && !window.__NC_DEV__ && window.TrelloPowerUp) {
  const root = document.getElementById('app');
  if (root) mount(window.TrelloPowerUp.iframe(), root);
}
