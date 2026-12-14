/**
 * tree.js — Lógica pura da checklist aninhada.
 *
 * Sem DOM e sem Trello: tudo aqui é testável com `node --test`.
 *
 * Modelo de item:
 *   { id: string, text: string, checked: boolean, collapsed: boolean, children: Item[] }
 * A árvore é um array de itens raiz.
 *
 * Todas as funções de alteração são imutáveis: recebem uma árvore e devolvem
 * um resultado { tree, error } com uma NOVA árvore (a original não é alterada).
 * Quando há erro, `tree` é a árvore original, sem mudanças.
 *
 * Invariante (regras 4.2 e 4.3): um item marcado com filhos tem TODOS os filhos
 * diretos marcados. Como vale em cada nível, todos os descendentes estão concluídos.
 * Depois de qualquer alteração, `enforce` desmarca de baixo para cima os pais que
 * violarem a regra (a desmarcação se propaga até a raiz). Nunca marca nada (regra 4.4).
 */

export const MAX_TEXT = 300;
export const ID_ALPHABET = '0123456789abcdefghijklmnopqrstuvwxyz';
const ID_RE = /^[0-9a-z]{1,12}$/;

/** Códigos de erro devolvidos pelas operações. */
export const ERR = Object.freeze({
  NOT_FOUND: 'NOT_FOUND',
  BLOCKED: 'BLOCKED', // regra 4.2: pai com filhos pendentes
  EMPTY_TEXT: 'EMPTY_TEXT',
  DUPLICATE_ID: 'DUPLICATE_ID',
  NO_PREVIOUS_SIBLING: 'NO_PREVIOUS_SIBLING', // indent no primeiro item do nível
  ALREADY_ROOT: 'ALREADY_ROOT', // outdent no nível raiz
  EDGE: 'EDGE', // move além do início/fim
  CYCLE: 'CYCLE', // mover um item para dentro dele mesmo
  INVALID_OP: 'INVALID_OP',
});

/* ------------------------------------------------------------------ */
/* Texto                                                               */
/* ------------------------------------------------------------------ */

// Quebras de linha e tabulações viram espaço; demais caracteres de controle
// (C0, DEL, C1), separadores de linha Unicode e controles de direção bidi
// (usados para disfarçar texto) são removidos.
const WHITESPACE_CTRL_RE = /[\t\n\r\v\f\u2028\u2029]+/g;
const CONTROL_RE = /[\u0000-\u001F\u007F-\u009F\u202A-\u202E\u2066-\u2069]/g;

/** Remove caracteres de controle, apara espaços e limita a MAX_TEXT caracteres. */
export function sanitizeText(value) {
  if (value == null) return '';
  let s = String(value).replace(WHITESPACE_CTRL_RE, ' ').replace(CONTROL_RE, '');
  s = s.replace(/ {2,}/g, ' ').trim();
  // Limite por "code point" para não cortar emojis/surrogates ao meio.
  const chars = Array.from(s);
  if (chars.length > MAX_TEXT) s = chars.slice(0, MAX_TEXT).join('').trim();
  return s;
}

/* ------------------------------------------------------------------ */
/* IDs                                                                 */
/* ------------------------------------------------------------------ */

function defaultRandom() {
  const c = globalThis.crypto;
  if (c && typeof c.getRandomValues === 'function') {
    const a = new Uint32Array(1);
    c.getRandomValues(a);
    return a[0] / 4294967296;
  }
  return Math.random();
}

/**
 * Gera um id curto (base36) que não existe em `existing`.
 * Começa com 4 caracteres e aumenta se houver colisões repetidas.
 */
export function createId(existing = new Set(), random = defaultRandom) {
  for (let len = 4; len <= 12; len++) {
    for (let attempt = 0; attempt < 20; attempt++) {
      let id = '';
      for (let i = 0; i < len; i++) id += ID_ALPHABET[Math.floor(random() * 36) % 36];
      if (!existing.has(id)) return id;
    }
  }
  throw new Error('Não foi possível gerar um id único.');
}

/* ------------------------------------------------------------------ */
/* Utilitários de leitura                                              */
/* ------------------------------------------------------------------ */

export function makeItem(id, text, opts = {}) {
  return {
    id,
    text: sanitizeText(text),
    checked: !!opts.checked,
    collapsed: !!opts.collapsed,
    children: opts.children || [],
  };
}

export function cloneTree(tree) {
  return tree.map((n) => ({ ...n, children: cloneTree(n.children) }));
}

/** Percorre a árvore em pré-ordem: fn(item, depth, parent, index). */
export function walk(tree, fn, depth = 1, parent = null) {
  tree.forEach((n, i) => {
    fn(n, depth, parent, i);
    walk(n.children, fn, depth + 1, n);
  });
}

export function collectIds(tree) {
  const ids = new Set();
  walk(tree, (n) => ids.add(n.id));
  return ids;
}

/**
 * Localiza um item. Devolve { node, siblings, index, parent, depth } ou null.
 * `siblings` é o array que contém o item (raiz ou children do pai).
 */
export function locate(tree, id, parent = null, depth = 1) {
  for (let i = 0; i < tree.length; i++) {
    const node = tree[i];
    if (node.id === id) return { node, siblings: tree, index: i, parent, depth };
    const found = locate(node.children, id, node, depth + 1);
    if (found) return found;
  }
  return null;
}

export function countDescendants(node) {
  let n = 0;
  walk(node.children, () => n++);
  return n;
}

/** Regra 4.2: folhas sempre podem ser marcadas; pais só com todos os filhos diretos marcados. */
export function canCheck(node) {
  return node.children.every((c) => c.checked);
}

/** Progresso dos filhos diretos de um item (exibido como "x/y"). */
export function childProgress(node) {
  let done = 0;
  for (const c of node.children) if (c.checked) done++;
  return { done, total: node.children.length };
}

/** Regra 4.7: itens marcados / total, contando todos os níveis. */
export function progress(tree) {
  let done = 0;
  let total = 0;
  walk(tree, (n) => {
    total++;
    if (n.checked) done++;
  });
  return { done, total };
}

/**
 * Lista "achatada" para exibição e navegação. Calcula a numeração (1, 1.1, 1.1.1),
 * que nunca é salva. Com includeCollapsed=false, omite filhos de itens recolhidos.
 */
export function flatten(tree, { includeCollapsed = false } = {}) {
  const rows = [];
  const visit = (list, depth, prefix, parentId) => {
    list.forEach((node, i) => {
      const number = prefix ? `${prefix}.${i + 1}` : String(i + 1);
      rows.push({ node, depth, number, parentId, index: i });
      if (node.children.length && (includeCollapsed || !node.collapsed)) {
        visit(node.children, depth + 1, number, node.id);
      }
    });
  };
  visit(tree, 1, '', null);
  return rows;
}

/** Mapa id → numeração ("1.2.3"). */
export function numbering(tree) {
  const map = new Map();
  for (const row of flatten(tree, { includeCollapsed: true })) map.set(row.node.id, row.number);
  return map;
}

/* ------------------------------------------------------------------ */
/* Invariante                                                          */
/* ------------------------------------------------------------------ */

/** Desmarca (in place, pós-ordem) os pais que violam a regra 4.2. Propaga até a raiz. */
function enforce(list) {
  for (const n of list) {
    enforce(n.children);
    if (n.checked && n.children.length && !canCheck(n)) n.checked = false;
  }
  return list;
}

/* ------------------------------------------------------------------ */
/* Resultado                                                           */
/* ------------------------------------------------------------------ */

function ok(tree, extra = {}) {
  return { tree, error: null, ...extra };
}

function fail(tree, code, extra = {}) {
  return { tree, error: { code, ...extra } };
}

/* ------------------------------------------------------------------ */
/* Operações                                                           */
/* ------------------------------------------------------------------ */

function insertNode(tree, parentId, index, node) {
  const next = cloneTree(tree);
  let list = next;
  if (parentId != null) {
    const loc = locate(next, parentId);
    if (!loc) return fail(tree, ERR.NOT_FOUND, { id: parentId });
    loc.node.collapsed = false; // mostra o item recém-criado
    list = loc.node.children;
  }
  const at = index == null ? list.length : Math.max(0, Math.min(index, list.length));
  list.splice(at, 0, node);
  return ok(enforce(next), { id: node.id });
}

function prepareNewNode(tree, text, id) {
  const clean = sanitizeText(text);
  if (!clean) return { error: ERR.EMPTY_TEXT };
  const ids = collectIds(tree);
  if (id != null) {
    if (!ID_RE.test(id)) return { error: ERR.INVALID_OP };
    if (ids.has(id)) return { error: ERR.DUPLICATE_ID };
  }
  return { node: makeItem(id ?? createId(ids), clean) };
}

/**
 * Adiciona um item no nível raiz (no fim) ou, com `afterId`, como irmão logo abaixo dele.
 * Um item novo nasce desmarcado; se o pai estava marcado, é desmarcado (regra 4.3).
 */
export function addItem(tree, text, { id, afterId } = {}) {
  const prep = prepareNewNode(tree, text, id);
  if (prep.error) return fail(tree, prep.error);
  if (afterId != null) {
    const loc = locate(tree, afterId);
    if (!loc) return fail(tree, ERR.NOT_FOUND, { id: afterId });
    return insertNode(tree, loc.parent ? loc.parent.id : null, loc.index + 1, prep.node);
  }
  return insertNode(tree, null, null, prep.node);
}

/** Adiciona um subitem (no fim, ou na posição `index`). Desmarca o pai e ancestrais (regra 4.3). */
export function addChild(tree, parentId, text, { id, index } = {}) {
  const prep = prepareNewNode(tree, text, id);
  if (prep.error) return fail(tree, prep.error);
  return insertNode(tree, parentId, index, prep.node);
}

/** Regra 4.6: exclui o item e todos os descendentes e reavalia a regra 4.2/4.3. */
export function removeItem(tree, id) {
  const next = cloneTree(tree);
  const loc = locate(next, id);
  if (!loc) return fail(tree, ERR.NOT_FOUND, { id });
  loc.siblings.splice(loc.index, 1);
  return ok(enforce(next));
}

/**
 * Marca/desmarca. `value` omitido inverte o estado atual.
 * Erro BLOCKED (com done/total dos filhos diretos) quando a regra 4.2 impede marcar.
 * Desmarcar propaga a desmarcação para cima (regra 4.3). Marcar não marca filhos (4.4).
 */
export function toggleItem(tree, id, value) {
  const loc = locate(tree, id);
  if (!loc) return fail(tree, ERR.NOT_FOUND, { id });
  const target = value == null ? !loc.node.checked : !!value;
  if (target && !canCheck(loc.node)) {
    return fail(tree, ERR.BLOCKED, { id, ...childProgress(loc.node) });
  }
  const next = cloneTree(tree);
  locate(next, id).node.checked = target;
  return ok(enforce(next));
}

export function setText(tree, id, text) {
  const clean = sanitizeText(text);
  if (!clean) return fail(tree, ERR.EMPTY_TEXT);
  const next = cloneTree(tree);
  const loc = locate(next, id);
  if (!loc) return fail(tree, ERR.NOT_FOUND, { id });
  loc.node.text = clean;
  return ok(next);
}

export function setCollapsed(tree, id, value) {
  const next = cloneTree(tree);
  const loc = locate(next, id);
  if (!loc) return fail(tree, ERR.NOT_FOUND, { id });
  loc.node.collapsed = !!value;
  return ok(next);
}

/**
 * Move o item para `parentId` (null = raiz) na posição `index`, contada na lista de
 * destino DEPOIS de retirar o item. Operação idempotente: reaplicar dá o mesmo resultado.
 */
export function placeItem(tree, id, parentId, index) {
  const next = cloneTree(tree);
  const loc = locate(next, id);
  if (!loc) return fail(tree, ERR.NOT_FOUND, { id });
  if (parentId != null && (parentId === id || locate(loc.node.children, parentId))) {
    return fail(tree, ERR.CYCLE, { id });
  }
  const [node] = loc.siblings.splice(loc.index, 1);
  let list = next;
  if (parentId != null) {
    const ploc = locate(next, parentId);
    if (!ploc) return fail(tree, ERR.NOT_FOUND, { id: parentId });
    ploc.node.collapsed = false;
    list = ploc.node.children;
  }
  const at = index == null ? list.length : Math.max(0, Math.min(index, list.length));
  list.splice(at, 0, node);
  return ok(enforce(next), { place: { parentId: parentId ?? null, index: at } });
}

/** Tab: o item vira o último filho do irmão anterior. */
export function indent(tree, id) {
  const loc = locate(tree, id);
  if (!loc) return fail(tree, ERR.NOT_FOUND, { id });
  if (loc.index === 0) return fail(tree, ERR.NO_PREVIOUS_SIBLING, { id });
  const newParent = loc.siblings[loc.index - 1];
  return placeItem(tree, id, newParent.id, newParent.children.length);
}

/** Shift+Tab: o item vira irmão do pai, logo abaixo dele. */
export function outdent(tree, id) {
  const loc = locate(tree, id);
  if (!loc) return fail(tree, ERR.NOT_FOUND, { id });
  if (!loc.parent) return fail(tree, ERR.ALREADY_ROOT, { id });
  const ploc = locate(tree, loc.parent.id);
  return placeItem(tree, id, ploc.parent ? ploc.parent.id : null, ploc.index + 1);
}

/** Move o item entre os irmãos (delta -1 = sobe, +1 = desce). */
export function move(tree, id, delta) {
  const loc = locate(tree, id);
  if (!loc) return fail(tree, ERR.NOT_FOUND, { id });
  const target = loc.index + delta;
  if (!Number.isInteger(delta) || target < 0 || target >= loc.siblings.length) {
    return fail(tree, ERR.EDGE, { id });
  }
  return placeItem(tree, id, loc.parent ? loc.parent.id : null, target);
}

/* ------------------------------------------------------------------ */
/* Colar texto como árvore                                             */
/* ------------------------------------------------------------------ */

/**
 * Converte texto com várias linhas em nós { text, children }.
 * Cada Tab ou cada 2 espaços de recuo = 1 nível. Saltos de mais de um nível são
 * ajustados para o nível seguinte. Remove marcadores comuns ("-", "*", "•", "1.", "1.2").
 */
export function parseOutline(text) {
  const roots = [];
  const stack = [];
  const lines = String(text ?? '').replace(/\r\n?/g, '\n').split('\n');
  for (const line of lines) {
    if (!line.trim()) continue;
    const lead = /^[\t ]*/.exec(line)[0];
    let tabs = 0;
    let spaces = 0;
    for (const ch of lead) ch === '\t' ? tabs++ : spaces++;
    let level = tabs + Math.floor(spaces / 2);
    const content = line
      .slice(lead.length)
      .replace(/^(?:[-*•+]\s+|\d+(?:\.\d+)*[.)]\s+|\d+(?:\.\d+)+\s+)/, '');
    const clean = sanitizeText(content);
    if (!clean) continue;
    level = Math.min(level, stack.length);
    const node = { text: clean, children: [] };
    (level === 0 ? roots : stack[level - 1].children).push(node);
    stack.length = level;
    stack.push(node);
  }
  return roots;
}

/** Atribui ids únicos a nós vindos de parseOutline, gerando itens desmarcados. */
export function assignIds(nodes, existing = new Set(), random = defaultRandom) {
  const used = new Set(existing);
  const build = (list) =>
    list.map((n) => {
      const id = createId(used, random);
      used.add(id);
      return makeItem(id, n.text, { children: build(n.children || []) });
    });
  return build(nodes);
}

/** Insere itens prontos (com ids) em `parentId`/`index`. Ignora itens cujo id já existe. */
export function insertItems(tree, items, { parentId = null, index } = {}) {
  const existing = collectIds(tree);
  const fresh = items.filter((it) => !existing.has(it.id));
  if (!fresh.length) return ok(tree);
  const next = cloneTree(tree);
  let list = next;
  if (parentId != null) {
    const loc = locate(next, parentId);
    if (!loc) return fail(tree, ERR.NOT_FOUND, { id: parentId });
    loc.node.collapsed = false;
    list = loc.node.children;
  }
  const at = index == null ? list.length : Math.max(0, Math.min(index, list.length));
  list.splice(at, 0, ...cloneTree(fresh));
  return ok(normalize(next));
}

/* ------------------------------------------------------------------ */
/* Operações serializáveis (para fila de gravação e reaplicação)        */
/* ------------------------------------------------------------------ */

/**
 * Aplica uma operação descrita como dado. Todas são idempotentes, para poderem ser
 * reaplicadas sobre a versão mais recente do armazenamento (outra pessoa pode ter
 * alterado o cartão) ou depois de o iframe ser recarregado pelo Trello.
 *
 *   { type: 'add', id, parentId, index, text }
 *   { type: 'insert', parentId, index, items }
 *   { type: 'toggle', id, value }
 *   { type: 'text', id, text }
 *   { type: 'collapse', id, value }
 *   { type: 'remove', id }
 *   { type: 'place', id, parentId, index }
 */
export function applyOp(tree, op) {
  if (!op || typeof op !== 'object') return fail(tree, ERR.INVALID_OP);
  switch (op.type) {
    case 'add': {
      if (locate(tree, op.id)) return ok(tree); // já aplicada
      if (op.parentId == null) {
        const prep = prepareNewNode(tree, op.text, op.id);
        if (prep.error) return fail(tree, prep.error);
        return insertNode(tree, null, op.index, prep.node);
      }
      return addChild(tree, op.parentId, op.text, { id: op.id, index: op.index });
    }
    case 'insert':
      return insertItems(tree, Array.isArray(op.items) ? op.items : [], op);
    case 'toggle':
      return toggleItem(tree, op.id, !!op.value);
    case 'text':
      return setText(tree, op.id, op.text);
    case 'collapse':
      return setCollapsed(tree, op.id, op.value);
    case 'remove':
      return locate(tree, op.id) ? removeItem(tree, op.id) : ok(tree);
    case 'place':
      return placeItem(tree, op.id, op.parentId ?? null, op.index);
    default:
      return fail(tree, ERR.INVALID_OP);
  }
}

/** Aplica várias operações em sequência; as que falham são ignoradas e listadas. */
export function applyOps(tree, ops) {
  let current = tree;
  const errors = [];
  for (const op of ops) {
    const res = applyOp(current, op);
    if (res.error) errors.push({ op, error: res.error });
    else current = res.tree;
  }
  return { tree: current, errors };
}

/* ------------------------------------------------------------------ */
/* Normalização de dados vindos do armazenamento                       */
/* ------------------------------------------------------------------ */

/**
 * Corrige qualquer entrada para uma árvore válida:
 * - ignora entradas que não são objetos;
 * - ids inválidos ou repetidos recebem um id novo;
 * - texto higienizado; item sem texto e sem filhos é descartado;
 *   item sem texto com filhos recebe "(sem texto)";
 * - booleans coeridos; children não-array vira [];
 * - aplica a regra 4.2 (pais marcados com filhos pendentes são desmarcados).
 */
export function normalize(input, { random = defaultRandom } = {}) {
  const seen = new Set();
  const missing = [];
  const fix = (list) => {
    if (!Array.isArray(list)) return [];
    const out = [];
    for (const raw of list) {
      if (!raw || typeof raw !== 'object' || Array.isArray(raw)) continue;
      const children = fix(raw.children);
      let text = sanitizeText(typeof raw.text === 'string' ? raw.text : '');
      if (!text && !children.length) continue;
      if (!text) text = '(sem texto)';
      const item = {
        id: null,
        text,
        checked: raw.checked === true,
        collapsed: raw.collapsed === true,
        children,
      };
      // Pré-ordem para ids: o primeiro a aparecer fica com o id.
      out.push(item);
      item._rawId = raw.id;
    }
    return out;
  };
  const tree = fix(input);
  // Ids em pré-ordem (pai antes dos filhos), mantendo o primeiro uso de cada id.
  walk(tree, (n) => {
    const rid = n._rawId;
    delete n._rawId;
    if (typeof rid === 'string' && ID_RE.test(rid) && !seen.has(rid)) {
      n.id = rid;
      seen.add(rid);
    } else {
      missing.push(n);
    }
  });
  for (const n of missing) {
    n.id = createId(seen, random);
    seen.add(n.id);
  }
  return enforce(tree);
}
