// Executar com: node --test tests/
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';

import * as T from '../js/tree.js';
import {
  serialize,
  deserialize,
  measure,
  sizeInfo,
  sanitizeTitle,
  displayTitle,
  MAX_TITLE,
  SIZE_LIMIT,
  createStore,
} from '../js/storage.js';

describe('título da checklist', () => {
  test('serialize/deserialize com título; sem título usa o padrão', () => {
    const tree = build([['a', 'A']]);
    const withTitle = serialize(tree, { title: 'Etapas' });
    assert.deepEqual(withTitle, { v: 1, n: 'Etapas', i: [['a', 'A']] });
    assert.equal(deserialize(withTitle).title, 'Etapas');
    assert.equal(displayTitle(deserialize(serialize(tree)).title), 'Checklist aninhada');
  });

  test('sanitizeTitle limpa controles, limita tamanho e trata o nome padrão como vazio', () => {
    assert.equal(sanitizeTitle('  A\u0000B  '), 'AB');
    assert.equal(Array.from(sanitizeTitle('x'.repeat(200))).length, MAX_TITLE);
    assert.equal(sanitizeTitle('Checklist aninhada'), '');
    assert.equal(deserialize({ v: 1, n: 42, i: [] }).title, '', 'título inválido é ignorado');
  });
});

/* Monta árvore a partir de uma descrição curta: ['id', 'texto', checked?, [filhos]] */
function build(spec) {
  return spec.map(([id, text, checked = false, children = []]) =>
    T.makeItem(id, text, { checked, children: build(children) })
  );
}

const find = (tree, id) => T.locate(tree, id).node;

/* Árvore de 3 níveis toda marcada: a > a1 > a11, a12 ; b */
function allDone() {
  return build([
    ['a', 'A', true, [['a1', 'A1', true, [['a11', 'A11', true], ['a12', 'A12', true]]]]],
    ['b', 'B', true],
  ]);
}

describe('regra 4.2 — pai só pode ser marcado com todos os filhos diretos marcados', () => {
  test('bloqueia e informa progresso dos filhos', () => {
    const tree = build([['p', 'Pai', false, [['c1', 'C1', true], ['c2', 'C2'], ['c3', 'C3']]]]);
    const res = T.toggleItem(tree, 'p');
    assert.equal(res.error.code, T.ERR.BLOCKED);
    assert.equal(res.error.done, 1);
    assert.equal(res.error.total, 3);
    assert.equal(res.tree, tree, 'árvore original devolvida sem mudança');
    assert.equal(find(tree, 'p').checked, false);
  });

  test('permite marcar quando todos os filhos diretos estão marcados', () => {
    const tree = build([['p', 'Pai', false, [['c1', 'C1', true], ['c2', 'C2', true]]]]);
    const res = T.toggleItem(tree, 'p');
    assert.equal(res.error, null);
    assert.equal(find(res.tree, 'p').checked, true);
  });

  test('canCheck: folha sempre pode; pai depende dos filhos', () => {
    const tree = build([['p', 'P', false, [['c', 'C']]], ['f', 'Folha']]);
    assert.equal(T.canCheck(find(tree, 'f')), true);
    assert.equal(T.canCheck(find(tree, 'p')), false);
  });

  test('regra 4.5 — folhas podem ser marcadas e desmarcadas livremente', () => {
    let tree = build([['f', 'Folha']]);
    tree = T.toggleItem(tree, 'f').tree;
    assert.equal(find(tree, 'f').checked, true);
    tree = T.toggleItem(tree, 'f').tree;
    assert.equal(find(tree, 'f').checked, false);
  });

  test('imutabilidade: a árvore original não muda', () => {
    const tree = build([['f', 'Folha']]);
    T.toggleItem(tree, 'f', true);
    assert.equal(find(tree, 'f').checked, false);
  });
});

describe('regra 4.3 — desmarcação em cascata para cima', () => {
  test('desmarcar folha no 3º nível desmarca pai, avô e mantém irmãos', () => {
    const res = T.toggleItem(allDone(), 'a11', false);
    assert.equal(res.error, null);
    assert.equal(find(res.tree, 'a11').checked, false);
    assert.equal(find(res.tree, 'a1').checked, false);
    assert.equal(find(res.tree, 'a').checked, false);
    assert.equal(find(res.tree, 'a12').checked, true, 'irmão não é afetado');
    assert.equal(find(res.tree, 'b').checked, true, 'outro ramo não é afetado');
  });

  test('4 níveis: cascata chega à raiz', () => {
    const tree = build([['r', 'R', true, [['x', 'X', true, [['y', 'Y', true, [['z', 'Z', true]]]]]]]]);
    const res = T.toggleItem(tree, 'z', false);
    for (const id of ['z', 'y', 'x', 'r']) assert.equal(find(res.tree, id).checked, false, id);
  });

  test('novo filho não marcado em pai marcado desmarca pai e ancestrais', () => {
    const res = T.addChild(allDone(), 'a1', 'Novo', { id: 'nw' });
    assert.equal(res.error, null);
    assert.equal(find(res.tree, 'nw').checked, false);
    assert.equal(find(res.tree, 'a1').checked, false);
    assert.equal(find(res.tree, 'a').checked, false);
    assert.equal(find(res.tree, 'b').checked, true);
  });

  test('novo irmão (addItem afterId) dentro de pai marcado desmarca ancestrais', () => {
    const res = T.addItem(allDone(), 'Irmão', { id: 'ir', afterId: 'a12' });
    assert.deepEqual(
      find(res.tree, 'a1').children.map((c) => c.id),
      ['a11', 'a12', 'ir']
    );
    assert.equal(find(res.tree, 'a1').checked, false);
    assert.equal(find(res.tree, 'a').checked, false);
  });
});

describe('regra 4.4 — marcar pai não marca filhos', () => {
  test('desmarcar e remarcar pai não altera filhos; filhos desmarcados não são marcados', () => {
    let tree = allDone();
    tree = T.toggleItem(tree, 'a', false).tree;
    assert.equal(find(tree, 'a').checked, false);
    assert.equal(find(tree, 'a1').checked, true, 'desmarcar pai não desmarca filho');
    tree = T.toggleItem(tree, 'a', true).tree;
    assert.equal(find(tree, 'a').checked, true);

    const pend = build([['p', 'P', false, [['c', 'C']]]]);
    const res = T.toggleItem(pend, 'p', true);
    assert.equal(res.error.code, T.ERR.BLOCKED);
    assert.equal(find(res.tree, 'c').checked, false);
  });
});

describe('regra 4.6 — exclusão com reavaliação', () => {
  test('exclui item e descendentes', () => {
    const res = T.removeItem(allDone(), 'a1');
    assert.equal(T.locate(res.tree, 'a1'), null);
    assert.equal(T.locate(res.tree, 'a11'), null);
    assert.equal(T.locate(res.tree, 'a12'), null);
    assert.deepEqual(T.progress(res.tree), { done: 2, total: 2 });
  });

  test('excluir o último filho pendente libera o pai, sem marcá-lo automaticamente', () => {
    const tree = build([['p', 'P', false, [['c1', 'C1', true], ['c2', 'C2']]]]);
    assert.equal(T.canCheck(find(tree, 'p')), false);
    const res = T.removeItem(tree, 'c2');
    assert.equal(T.canCheck(find(res.tree, 'p')), true);
    assert.equal(find(res.tree, 'p').checked, false);
  });

  test('id inexistente devolve NOT_FOUND', () => {
    assert.equal(T.removeItem(allDone(), 'zz').error.code, T.ERR.NOT_FOUND);
  });
});

describe('indent / outdent / move nas bordas', () => {
  const flat = () => build([['a', 'A'], ['b', 'B'], ['c', 'C']]);

  test('indent no primeiro item do nível falha', () => {
    assert.equal(T.indent(flat(), 'a').error.code, T.ERR.NO_PREVIOUS_SIBLING);
  });

  test('indent vira último filho do irmão anterior', () => {
    let tree = flat();
    tree = T.indent(tree, 'b').tree;
    tree = T.indent(tree, 'c').tree; // c vira filho de a (irmão anterior agora é a)
    assert.deepEqual(tree.map((n) => n.id), ['a']);
    assert.deepEqual(find(tree, 'a').children.map((n) => n.id), ['b', 'c']);
  });

  test('indent em pai marcado com item pendente desmarca o novo pai (4.3)', () => {
    const tree = build([['a', 'A', true], ['b', 'B']]);
    const res = T.indent(tree, 'b');
    assert.equal(find(res.tree, 'a').checked, false);
  });

  test('indent no último nível (item mais profundo) funciona e cria novo nível', () => {
    const tree = build([['a', 'A', false, [['x', 'X', false, [['y', 'Y'], ['z', 'Z']]]]]]);
    const res = T.indent(tree, 'z');
    assert.equal(res.error, null);
    assert.equal(T.locate(res.tree, 'z').depth, 4);
    assert.equal(T.numbering(res.tree).get('z'), '1.1.1.1');
  });

  test('outdent no nível raiz falha', () => {
    assert.equal(T.outdent(flat(), 'a').error.code, T.ERR.ALREADY_ROOT);
  });

  test('outdent coloca logo abaixo do pai', () => {
    const tree = build([['a', 'A', false, [['x', 'X'], ['y', 'Y']]], ['b', 'B']]);
    const res = T.outdent(tree, 'x');
    assert.deepEqual(res.tree.map((n) => n.id), ['a', 'x', 'b']);
    assert.deepEqual(find(res.tree, 'a').children.map((n) => n.id), ['y']);
  });

  test('outdent do único filho pendente libera o pai', () => {
    const tree = build([['a', 'A', false, [['x', 'X', true], ['y', 'Y']]]]);
    const res = T.outdent(tree, 'y');
    assert.equal(T.canCheck(find(res.tree, 'a')), true);
  });

  test('move nas bordas falha; no meio troca posição', () => {
    assert.equal(T.move(flat(), 'a', -1).error.code, T.ERR.EDGE);
    assert.equal(T.move(flat(), 'c', 1).error.code, T.ERR.EDGE);
    assert.deepEqual(T.move(flat(), 'a', 1).tree.map((n) => n.id), ['b', 'a', 'c']);
    assert.deepEqual(T.move(flat(), 'c', -1).tree.map((n) => n.id), ['a', 'c', 'b']);
  });

  test('placeItem impede mover item para dentro de si mesmo', () => {
    const tree = build([['a', 'A', false, [['x', 'X']]]]);
    assert.equal(T.placeItem(tree, 'a', 'x', 0).error.code, T.ERR.CYCLE);
    assert.equal(T.placeItem(tree, 'a', 'a', 0).error.code, T.ERR.CYCLE);
  });

  test('place é idempotente (reaplicar dá o mesmo resultado)', () => {
    const r1 = T.indent(flat(), 'b');
    const op = { type: 'place', id: 'b', parentId: r1.place.parentId, index: r1.place.index };
    const once = T.applyOp(flat(), op).tree;
    const twice = T.applyOp(once, op).tree;
    assert.deepEqual(twice, once);
  });
});

describe('progresso e numeração (4.7)', () => {
  test('progress conta todos os níveis; childProgress só filhos diretos', () => {
    const tree = build([['p', 'P', false, [['c1', 'C1', true, [['g', 'G', true]]], ['c2', 'C2']]], ['f', 'F', true]]);
    assert.deepEqual(T.progress(tree), { done: 3, total: 5 });
    assert.deepEqual(T.childProgress(find(tree, 'p')), { done: 1, total: 2 });
  });

  test('numeração 1, 1.1, 1.1.1, 2', () => {
    const tree = build([['a', 'A', false, [['b', 'B', false, [['c', 'C']]]]], ['d', 'D']]);
    const nums = T.numbering(tree);
    assert.equal(nums.get('a'), '1');
    assert.equal(nums.get('b'), '1.1');
    assert.equal(nums.get('c'), '1.1.1');
    assert.equal(nums.get('d'), '2');
  });

  test('flatten omite filhos de itens recolhidos', () => {
    const tree = build([['a', 'A', false, [['b', 'B']]]]);
    tree[0].collapsed = true;
    assert.deepEqual(T.flatten(tree).map((r) => r.node.id), ['a']);
    assert.deepEqual(T.flatten(tree, { includeCollapsed: true }).map((r) => r.node.id), ['a', 'b']);
  });
});

describe('texto e ids', () => {
  test('sanitizeText remove controles, bidi e limita a 300 caracteres', () => {
    assert.equal(T.sanitizeText('  a\u0000b\u202Ec\nd\te  '), 'abc d e');
    assert.equal(Array.from(T.sanitizeText('x'.repeat(500))).length, T.MAX_TEXT);
    assert.equal(Array.from(T.sanitizeText('😀'.repeat(301))).length, 300, 'não corta emoji ao meio');
    assert.equal(T.sanitizeText(null), '');
  });

  test('texto vazio é rejeitado', () => {
    assert.equal(T.addItem([], '   ').error.code, T.ERR.EMPTY_TEXT);
    assert.equal(T.setText(build([['a', 'A']]), 'a', '\u0001').error.code, T.ERR.EMPTY_TEXT);
  });

  test('createId gera id curto e evita colisão', () => {
    let calls = 0;
    const seq = [0, 0, 0, 0, 0.5, 0.5, 0.5, 0.5]; // 1º = "0000" (existe), 2º diferente
    const rnd = () => seq[calls++ % seq.length];
    const id = T.createId(new Set(['0000']), rnd);
    assert.notEqual(id, '0000');
    assert.match(id, /^[0-9a-z]{4}$/);
  });

  test('id duplicado é recusado', () => {
    assert.equal(T.addItem(build([['a', 'A']]), 'X', { id: 'a' }).error.code, T.ERR.DUPLICATE_ID);
  });
});

describe('normalize com dados inválidos', () => {
  test('corrige estrutura, ids, textos e regra 4.2', () => {
    const raw = [
      null,
      42,
      'texto solto',
      [1, 2],
      { id: 'ok1', text: 'Válido', checked: true },
      { id: 'ok1', text: 'Id repetido' },
      { id: 'BAD ID!', text: 'Id inválido', checked: 'sim' },
      { text: '', children: [] },
      { text: '', children: [{ id: 'k1', text: 'Filho' }] },
      { id: 'pai', text: 'Pai marcado com filho pendente', checked: true, children: [{ id: 'f1', text: 'F' }] },
      { id: 'x', text: 'children inválido', children: 'nope' },
      { id: 'av', text: 'Avô', checked: true, children: [{ id: 'mae', text: 'Mãe', checked: true, children: [{ id: 'net', text: 'Neto', checked: false }] }] },
    ];
    const tree = T.normalize(raw);
    const ids = [];
    T.walk(tree, (n) => ids.push(n.id));
    assert.equal(new Set(ids).size, ids.length, 'ids únicos');
    for (const id of ids) assert.match(id, /^[0-9a-z]+$/);

    assert.deepEqual(
      tree.map((n) => n.text),
      ['Válido', 'Id repetido', 'Id inválido', '(sem texto)', 'Pai marcado com filho pendente', 'children inválido', 'Avô']
    );
    assert.equal(tree[0].id, 'ok1');
    assert.notEqual(tree[1].id, 'ok1');
    assert.equal(tree[2].checked, false, '"sim" não é true');
    assert.equal(find(tree, 'pai').checked, false, 'regra 4.2 aplicada');
    assert.equal(find(tree, 'mae').checked, false, 'cascata: mãe desmarcada');
    assert.equal(find(tree, 'av').checked, false, 'cascata: avô desmarcado');
    assert.deepEqual(find(tree, 'x').children, []);
  });

  test('entrada que não é array vira árvore vazia', () => {
    assert.deepEqual(T.normalize(undefined), []);
    assert.deepEqual(T.normalize({ a: 1 }), []);
  });
});

describe('colar texto (parseOutline)', () => {
  test('converte recuo de 2 espaços e Tab em níveis, remove marcadores', () => {
    const nodes = T.parseOutline('- Um\n  - Um.um\n    Um.um.um\n\tTab nível 1\n2. Dois\n\n        salto grande');
    assert.equal(nodes.length, 2);
    assert.equal(nodes[0].text, 'Um');
    assert.deepEqual(nodes[0].children.map((n) => n.text), ['Um.um', 'Tab nível 1']);
    assert.equal(nodes[0].children[0].children[0].text, 'Um.um.um');
    assert.equal(nodes[1].text, 'Dois');
    assert.equal(nodes[1].children[0].text, 'salto grande', 'salto de nível ajustado para +1');
  });

  test('insert por operação atribui ids e é idempotente', () => {
    const items = T.assignIds(T.parseOutline('A\n  B'), new Set());
    const op = { type: 'insert', parentId: null, items };
    const once = T.applyOp([], op).tree;
    const twice = T.applyOp(once, op).tree;
    assert.deepEqual(T.progress(once), { done: 0, total: 2 });
    assert.deepEqual(twice, once);
  });
});

describe('operações serializáveis (applyOp/applyOps)', () => {
  test('add é idempotente e respeita posição', () => {
    const tree = build([['a', 'A'], ['c', 'C']]);
    const op = { type: 'add', id: 'b', parentId: null, index: 1, text: 'B' };
    const once = T.applyOp(tree, op).tree;
    assert.deepEqual(once.map((n) => n.id), ['a', 'b', 'c']);
    assert.deepEqual(T.applyOp(once, op).tree, once);
  });

  test('reaplicar fila sobre versão mais recente (outra pessoa adicionou item)', () => {
    const local = [{ type: 'toggle', id: 'a', value: true }, { type: 'text', id: 'a', text: 'A editado' }];
    const remote = build([['a', 'A'], ['z', 'Item de outra pessoa']]);
    const { tree, errors } = T.applyOps(remote, local);
    assert.deepEqual(errors, []);
    assert.equal(find(tree, 'a').checked, true);
    assert.equal(find(tree, 'a').text, 'A editado');
    assert.ok(T.locate(tree, 'z'));
  });

  test('operação sobre item removido por outra pessoa é ignorada e listada', () => {
    const { tree, errors } = T.applyOps(build([['a', 'A']]), [{ type: 'toggle', id: 'sumiu', value: true }]);
    assert.equal(errors.length, 1);
    assert.equal(errors[0].error.code, T.ERR.NOT_FOUND);
    assert.equal(tree.length, 1);
  });

  test('toggle bloqueado na reaplicação respeita regra 4.2', () => {
    const remote = build([['p', 'P', false, [['c', 'C']]]]);
    const { errors } = T.applyOps(remote, [{ type: 'toggle', id: 'p', value: true }]);
    assert.equal(errors[0].error.code, T.ERR.BLOCKED);
  });
});

describe('serialize / deserialize', () => {
  test('ida e volta preserva árvore (inclui recolhido e texto com aspas/unicode)', () => {
    const tree = build([
      ['a', 'Texto "com aspas" e <tags>', false, [['a1', 'Açúcar 😀', true], ['a2', 'B\\barra']]],
      ['b', 'B', true],
    ]);
    tree[0].collapsed = true;
    const back = deserialize(serialize(tree));
    assert.equal(back.ok, true);
    assert.deepEqual(back.tree, tree);
    // também aceita string JSON
    assert.deepEqual(deserialize(JSON.stringify(serialize(tree))).tree, tree);
  });

  test('formato compacto: folha sem flags = [id, texto]', () => {
    const s = serialize(build([['a', 'A', false, [['b', 'B', true], ['c', 'C']]]]));
    assert.deepEqual(s, { v: 1, i: [['a', 'A', 0, [['b', 'B', 1], ['c', 'C']]]] });
  });

  test('flags como bitmask: 1 marcado, 2 recolhido, 3 ambos', () => {
    const back = deserialize({ v: 1, i: [['a', 'A', 3, [['b', 'B', 1]]]] }).tree;
    assert.equal(back[0].checked, true);
    assert.equal(back[0].collapsed, true);
  });

  test('dados inválidos e versão futura', () => {
    assert.deepEqual(deserialize(null), { tree: [], title: '', exists: false, ok: true, error: null });
    assert.equal(deserialize('{não é json').error, 'INVALID');
    assert.equal(deserialize([1, 2]).error, 'INVALID');
    assert.equal(deserialize({ v: 1, i: 'x' }).error, 'INVALID');
    const future = deserialize({ v: 2, i: [] });
    assert.equal(future.ok, false);
    assert.equal(future.error, 'UNSUPPORTED_VERSION');
  });

  test('deserialize normaliza estados inválidos', () => {
    const back = deserialize({ v: 1, i: [['p', 'P', 1, [['c', 'C', 0]]], 'lixo', ['', '', 0]] }).tree;
    assert.equal(back.length, 1);
    assert.equal(back[0].checked, false);
  });
});

describe('cálculo de tamanho', () => {
  test('measure = tamanho do JSON { nc: valor }, incluindo o título', () => {
    const tree = build([['a', 'A']]);
    assert.equal(measure(tree), JSON.stringify({ nc: serialize(tree) }).length);
    assert.equal(measure([]), JSON.stringify({ nc: { v: 1, i: [] } }).length);
    assert.equal(measure(tree, { title: 'Nome' }), measure(tree) + ',"n":"Nome"'.length);
  });

  test('sizeInfo marca aviso acima de 80% e excesso acima de 100%', () => {
    const make = (n, len) => build(Array.from({ length: n }, (_, i) => [`i${i}`, 'x'.repeat(len)]));
    const small = sizeInfo(make(1, 10));
    assert.equal(small.warn, false);
    assert.equal(small.over, false);

    // cada item ~ ["iN","xxx..."], ≈ len + 10 caracteres
    const warn = sizeInfo(make(12, 280));
    assert.ok(warn.ratio > 0.8 && warn.ratio <= 1, `ratio ${warn.ratio}`);
    assert.equal(warn.warn, true);
    assert.equal(warn.over, false);

    const over = sizeInfo(make(15, 290));
    assert.equal(over.over, true);
    assert.ok(over.chars > SIZE_LIMIT);
    assert.equal(over.percent, Math.round((over.chars / SIZE_LIMIT) * 100));
  });
});

describe('createStore (com mock de t)', () => {
  function mockT({ failures = 0, initial = null } = {}) {
    const data = { nc: initial };
    let remaining = failures;
    return {
      data,
      sets: 0,
      get: async (scope, vis, key, def) => (data[key] == null ? def : structuredClone(data[key])),
      async set(scope, vis, key, value) {
        this.sets++;
        if (remaining-- > 0) throw new Error('409 Conflict');
        data[key] = structuredClone(value);
      },
      remove: async (scope, vis, key) => {
        delete data[key];
      },
    };
  }

  test('relê antes de gravar e aplica a transformação sobre o valor atual', async () => {
    const t = mockT({ initial: serialize(build([['z', 'Remoto']])) });
    const store = createStore(t);
    const res = await store.commit((tree) => T.addItem(tree, 'Local', { id: 'l1' }).tree);
    assert.equal(res.changed, true);
    assert.deepEqual(deserialize(t.data.nc).tree.map((n) => n.id), ['z', 'l1']);
  });

  test('falha uma vez (409) e tenta novamente com sucesso', async () => {
    const t = mockT({ failures: 1 });
    const res = await createStore(t).commit((tree) => T.addItem(tree, 'A', { id: 'a' }).tree);
    assert.equal(res.changed, true);
    assert.equal(t.sets, 2);
  });

  test('falha duas vezes → StoreError SAVE_FAILED', async () => {
    const t = mockT({ failures: 2 });
    await assert.rejects(
      createStore(t).commit((tree) => T.addItem(tree, 'A', { id: 'a' }).tree),
      (err) => err.code === 'SAVE_FAILED'
    );
  });

  test('acima do limite → StoreError SIZE sem chamar t.set', async () => {
    const t = mockT();
    const big = build(Array.from({ length: 20 }, (_, i) => [`i${i}`, 'x'.repeat(290)]));
    await assert.rejects(createStore(t).commit(() => big), (err) => err.code === 'SIZE');
    assert.equal(t.sets, 0);
  });

  test('sem mudança não grava; árvore vazia mantém a checklist no cartão', async () => {
    const t = mockT({ initial: serialize(build([['a', 'A']])) });
    const store = createStore(t);
    const same = await store.commit((tree) => tree);
    assert.equal(same.changed, false);
    assert.equal(t.sets, 0);
    await store.commit(() => []);
    assert.deepEqual(t.data.nc, { v: 1, i: [] });
    assert.equal(deserialize(t.data.nc).exists, true);
  });

  test('create adiciona checklist vazia só se ainda não existir', async () => {
    const t = mockT();
    const store = createStore(t);
    assert.equal(await store.create(), true);
    assert.deepEqual(t.data.nc, { v: 1, i: [] });
    await store.commit((tree) => T.addItem(tree, 'A', { id: 'a' }).tree);
    assert.equal(await store.create(), false, 'não sobrescreve checklist existente');
    assert.equal(deserialize(t.data.nc).tree.length, 1);
  });

  test('setTitle renomeia preservando itens; commit preserva o título', async () => {
    const t = mockT({ initial: serialize(build([['a', 'A']])) });
    const store = createStore(t);
    assert.equal(await store.setTitle('  Etapas do projeto  '), 'Etapas do projeto');
    await store.commit((tree) => T.toggleItem(tree, 'a', true).tree);
    const back = deserialize(t.data.nc);
    assert.equal(back.title, 'Etapas do projeto');
    assert.equal(back.tree[0].checked, true);
    await store.setTitle('');
    assert.equal(deserialize(t.data.nc).title, '', 'vazio volta ao padrão');
    assert.equal('n' in t.data.nc, false);
  });

  test('removeAll exclui a checklist do cartão', async () => {
    const t = mockT({ initial: serialize(build([['a', 'A']])) });
    await createStore(t).removeAll();
    assert.equal('nc' in t.data, false);
    assert.equal(deserialize(t.data.nc).exists, false);
  });

  test('versão futura bloqueia gravação', async () => {
    const t = mockT({ initial: { v: 99, i: [] } });
    await assert.rejects(createStore(t).commit((x) => x), (err) => err.code === 'READ_ONLY');
  });
});
