/**
 * storage.js — Formato compacto, controle de tamanho e leitura/gravação no Trello.
 *
 * As funções de formato (serialize, deserialize, sizeInfo) são puras e testáveis.
 * `createStore(t)` é a única parte que depende do objeto `t` do Trello.
 *
 * Formato salvo em t.set('card', 'shared', 'nc', valor):
 *   { v: 1, n?: "título", i: [ [id, texto, flags?, [filhos...]?], ... ] }
 *   flags é bitmask: 1 = marcado, 2 = recolhido. Valores finais vazios são omitidos
 *   ([id, texto] = folha desmarcada e expandida) para economizar espaço.
 *   `n` (opcional) é o nome personalizado da checklist; ausente = DEFAULT_TITLE.
 *
 * A checklist "existe" no cartão enquanto a chave existir, mesmo com i: [].
 * Ela só é retirada do cartão pela ação "Excluir checklist" (t.remove).
 */

import { normalize, sanitizeText } from './tree.js';

export const FORMAT_VERSION = 1;
export const STORAGE_KEY = 'nc';
export const SIZE_LIMIT = 4096; // limite do Trello por escopo/visibilidade por cartão
export const WARN_RATIO = 0.8;
export const DEFAULT_TITLE = 'Checklist aninhada';
export const MAX_TITLE = 60;

/** Higieniza o nome da checklist; vazio ou igual ao padrão vira '' (usa o padrão). */
export function sanitizeTitle(value) {
  const chars = Array.from(sanitizeText(value));
  const title = chars.slice(0, MAX_TITLE).join('').trim();
  return title === DEFAULT_TITLE ? '' : title;
}

/** Nome a exibir para um título salvo (ou vazio). */
export function displayTitle(title) {
  return title || DEFAULT_TITLE;
}

const FLAG_CHECKED = 1;
const FLAG_COLLAPSED = 2;

/* ------------------------------------------------------------------ */
/* Formato                                                             */
/* ------------------------------------------------------------------ */

function encode(node) {
  const flags = (node.checked ? FLAG_CHECKED : 0) | (node.collapsed ? FLAG_COLLAPSED : 0);
  const out = [node.id, node.text];
  if (node.children.length) out.push(flags, node.children.map(encode));
  else if (flags) out.push(flags);
  return out;
}

function decode(entry) {
  if (!Array.isArray(entry)) return null;
  const flags = Number.isInteger(entry[2]) ? entry[2] : 0;
  return {
    id: entry[0],
    text: typeof entry[1] === 'string' ? entry[1] : '',
    checked: (flags & FLAG_CHECKED) !== 0,
    collapsed: (flags & FLAG_COLLAPSED) !== 0,
    children: Array.isArray(entry[3]) ? entry[3].map(decode).filter(Boolean) : [],
  };
}

/** Árvore (+ título opcional) → objeto compacto versionado. */
export function serialize(tree, { title = '' } = {}) {
  const out = { v: FORMAT_VERSION };
  const clean = sanitizeTitle(title);
  if (clean) out.n = clean;
  out.i = tree.map(encode);
  return out;
}

/**
 * Valor armazenado → { tree, title, exists, ok, error }.
 * - null/undefined: exists=false (o cartão não tem checklist).
 * - Versão mais nova que a suportada: ok=false, error='UNSUPPORTED_VERSION'
 *   (a interface entra em somente leitura para não sobrescrever dados).
 * - Estrutura inválida: árvore vazia com error='INVALID'.
 * Sempre passa por `normalize`, que corrige estados inválidos.
 */
export function deserialize(value) {
  const result = (extra) => ({ tree: [], title: '', exists: true, ok: true, error: null, ...extra });
  let data = value;
  if (data == null) return result({ exists: false });
  if (typeof data === 'string') {
    try {
      data = JSON.parse(data);
    } catch {
      return result({ error: 'INVALID' });
    }
  }
  if (!data || typeof data !== 'object' || Array.isArray(data)) {
    return result({ error: 'INVALID' });
  }
  if (typeof data.v === 'number' && data.v > FORMAT_VERSION) {
    return result({ ok: false, error: 'UNSUPPORTED_VERSION' });
  }
  if (data.v !== FORMAT_VERSION || !Array.isArray(data.i)) {
    return result({ error: 'INVALID' });
  }
  return result({
    tree: normalize(data.i.map(decode).filter(Boolean)),
    title: typeof data.n === 'string' ? sanitizeTitle(data.n) : '',
  });
}

/**
 * Tamanho estimado que o Trello vai contar. O Trello serializa todos os dados do
 * Power-Up nesse escopo/visibilidade como um objeto { chave: valor }; por isso a
 * medição inclui a chave (estimativa conservadora).
 */
export function measure(tree, { key = STORAGE_KEY, title = '' } = {}) {
  return JSON.stringify({ [key]: serialize(tree, { title }) }).length;
}

export function sizeInfo(
  tree,
  { limit = SIZE_LIMIT, warnRatio = WARN_RATIO, key = STORAGE_KEY, title = '' } = {}
) {
  const chars = measure(tree, { key, title });
  const ratio = chars / limit;
  return {
    chars,
    limit,
    ratio,
    percent: Math.round(ratio * 100),
    warn: ratio > warnRatio,
    over: chars > limit,
  };
}

/* ------------------------------------------------------------------ */
/* Acesso ao Trello                                                    */
/* ------------------------------------------------------------------ */

export class StoreError extends Error {
  constructor(code, message, cause) {
    super(message);
    this.code = code; // 'SIZE' | 'SAVE_FAILED' | 'READ_ONLY'
    this.cause = cause;
  }
}

function isSizeError(err) {
  return /PluginData length/i.test(String(err && (err.message || err)));
}

/**
 * Cria o acesso ao armazenamento do cartão.
 *   read()            → { tree, title, exists, ok, error }
 *   commit(transform) → relê o valor atual, aplica `transform(arvoreAtual)` e grava
 *                        (preservando o título). Se a gravação falhar (ex.: 409), relê
 *                        e tenta mais uma vez. Resolve { tree, changed } ou rejeita
 *                        com StoreError. Uma árvore vazia continua salva (a checklist
 *                        segue no cartão até ser excluída).
 *   create()          → adiciona uma checklist vazia ao cartão, se ainda não houver.
 *   setTitle(título)  → renomeia (relê e preserva os itens).
 *   removeAll()       → exclui a checklist do cartão (a seção some).
 */
export function createStore(t, { key = STORAGE_KEY, limit = SIZE_LIMIT } = {}) {
  async function read() {
    const raw = await t.get('card', 'shared', key, null);
    return deserialize(raw);
  }

  async function commit(transform) {
    let lastError = null;
    for (let attempt = 0; attempt < 2; attempt++) {
      let current;
      try {
        current = await read();
      } catch (err) {
        lastError = err;
        continue;
      }
      if (!current.ok) {
        throw new StoreError('READ_ONLY', 'Dados em formato mais novo; edição bloqueada.');
      }
      const next = transform(current.tree);
      const title = current.title;
      const before = JSON.stringify(serialize(current.tree, { title }));
      const after = JSON.stringify(serialize(next, { title }));
      if (current.exists && before === after) return { tree: next, title, changed: false };

      const size = sizeInfo(next, { limit, key, title });
      if (size.over) throw new StoreError('SIZE', 'Limite de espaço do cartão excedido.');

      try {
        await t.set('card', 'shared', key, serialize(next, { title }));
        return { tree: next, title, changed: true };
      } catch (err) {
        if (isSizeError(err)) throw new StoreError('SIZE', 'Limite de espaço do cartão excedido.', err);
        lastError = err; // tenta de novo uma vez, relendo o valor atual
      }
    }
    throw new StoreError('SAVE_FAILED', 'Não foi possível salvar.', lastError);
  }

  async function create() {
    const current = await read();
    if (current.exists) return false;
    await t.set('card', 'shared', key, serialize([]));
    return true;
  }

  async function setTitle(newTitle) {
    const current = await read();
    if (!current.ok) throw new StoreError('READ_ONLY', 'Dados em formato mais novo; edição bloqueada.');
    const title = sanitizeTitle(newTitle);
    if (sizeInfo(current.tree, { limit, key, title }).over) {
      throw new StoreError('SIZE', 'Limite de espaço do cartão excedido.');
    }
    await t.set('card', 'shared', key, serialize(current.tree, { title }));
    return title;
  }

  async function removeAll() {
    await t.remove('card', 'shared', key);
  }

  return { read, commit, create, setTitle, removeAll };
}
