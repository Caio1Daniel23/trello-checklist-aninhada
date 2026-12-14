/**
 * storage.js — Formato compacto, controle de tamanho e leitura/gravação no Trello.
 *
 * As funções de formato (serialize, deserialize, sizeInfo) são puras e testáveis.
 * `createStore(t)` é a única parte que depende do objeto `t` do Trello.
 *
 * Formato salvo em t.set('card', 'shared', 'nc', valor):
 *   { v: 1, i: [ [id, texto, flags?, [filhos...]?], ... ] }
 *   flags é bitmask: 1 = marcado, 2 = recolhido. Valores finais vazios são omitidos
 *   ([id, texto] = folha desmarcada e expandida) para economizar espaço.
 */

import { normalize } from './tree.js';

export const FORMAT_VERSION = 1;
export const STORAGE_KEY = 'nc';
export const SIZE_LIMIT = 4096; // limite do Trello por escopo/visibilidade por cartão
export const WARN_RATIO = 0.8;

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

/** Árvore → objeto compacto versionado. */
export function serialize(tree) {
  return { v: FORMAT_VERSION, i: tree.map(encode) };
}

/**
 * Valor armazenado → { tree, ok, error }.
 * - null/undefined: árvore vazia (cartão sem checklist).
 * - Versão mais nova que a suportada: ok=false, error='UNSUPPORTED_VERSION'
 *   (a interface entra em somente leitura para não sobrescrever dados).
 * - Estrutura inválida: árvore vazia com error='INVALID'.
 * Sempre passa por `normalize`, que corrige estados inválidos.
 */
export function deserialize(value) {
  let data = value;
  if (data == null) return { tree: [], ok: true, error: null };
  if (typeof data === 'string') {
    try {
      data = JSON.parse(data);
    } catch {
      return { tree: [], ok: true, error: 'INVALID' };
    }
  }
  if (!data || typeof data !== 'object' || Array.isArray(data)) {
    return { tree: [], ok: true, error: 'INVALID' };
  }
  if (typeof data.v === 'number' && data.v > FORMAT_VERSION) {
    return { tree: [], ok: false, error: 'UNSUPPORTED_VERSION' };
  }
  if (data.v !== FORMAT_VERSION || !Array.isArray(data.i)) {
    return { tree: [], ok: true, error: 'INVALID' };
  }
  return { tree: normalize(data.i.map(decode).filter(Boolean)), ok: true, error: null };
}

/**
 * Tamanho estimado que o Trello vai contar. O Trello serializa todos os dados do
 * Power-Up nesse escopo/visibilidade como um objeto { chave: valor }; por isso a
 * medição inclui a chave (estimativa conservadora).
 */
export function measure(tree, key = STORAGE_KEY) {
  if (!tree.length) return 0;
  return JSON.stringify({ [key]: serialize(tree) }).length;
}

export function sizeInfo(tree, { limit = SIZE_LIMIT, warnRatio = WARN_RATIO, key = STORAGE_KEY } = {}) {
  const chars = measure(tree, key);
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
 *   read()            → { tree, ok, error }
 *   commit(transform) → relê o valor atual, aplica `transform(arvoreAtual)` e grava.
 *                        Se a gravação falhar (ex.: 409), relê e tenta mais uma vez.
 *                        Resolve { tree, changed } ou rejeita com StoreError.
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
      const before = JSON.stringify(serialize(current.tree));
      const after = JSON.stringify(serialize(next));
      if (before === after) return { tree: next, changed: false };

      const size = sizeInfo(next, { limit, key });
      if (size.over) throw new StoreError('SIZE', 'Limite de espaço do cartão excedido.');

      try {
        if (next.length) await t.set('card', 'shared', key, serialize(next));
        else await t.remove('card', 'shared', key);
        return { tree: next, changed: true };
      } catch (err) {
        if (isSizeError(err)) throw new StoreError('SIZE', 'Limite de espaço do cartão excedido.', err);
        lastError = err; // tenta de novo uma vez, relendo o valor atual
      }
    }
    throw new StoreError('SAVE_FAILED', 'Não foi possível salvar.', lastError);
  }

  return { read, commit };
}
