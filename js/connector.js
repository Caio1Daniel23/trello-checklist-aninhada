/**
 * connector.js — Registra as capabilities do Power-Up.
 * Carregado por index.html (URL do "Iframe Connector" no portal de administração).
 *
 * A checklist é adicionada sob demanda: o botão "Checklist aninhada" (card-buttons)
 * cria a checklist no cartão; só então a seção (card-back-section) aparece.
 * O botão "Opções" ao lado do título permite renomear ou excluir a checklist.
 */

import { createStore, deserialize, displayTitle, STORAGE_KEY } from './storage.js';
import { progress } from './tree.js';

// URL absoluta do ícone (cinza/monocromático, como a documentação exige).
const ICON = new URL('../img/icon.svg', import.meta.url).href;

function readState(t) {
  return t
    .get('card', 'shared', STORAGE_KEY, null)
    .then((raw) => {
      const data = deserialize(raw);
      return { exists: data.exists, title: displayTitle(data.title), ...progress(data.tree) };
    })
    .catch(() => ({ exists: false, title: displayTitle(''), done: 0, total: 0 }));
}

function canEdit(t) {
  try {
    return typeof t.memberCanWriteToModel !== 'function' || !!t.memberCanWriteToModel('card');
  } catch {
    return true;
  }
}

function addChecklist(t) {
  return createStore(t)
    .create()
    .catch(() =>
      t.alert({ message: 'Não foi possível adicionar a checklist. Tente novamente.', display: 'error' })
    );
}

function confirmDelete(t) {
  return t.popup({
    type: 'confirm',
    title: 'Excluir checklist?',
    message: 'Todos os itens e subitens desta checklist serão excluídos. Não é possível desfazer.',
    confirmText: 'Excluir checklist',
    confirmStyle: 'danger',
    cancelText: 'Cancelar',
    onConfirm: (t2) =>
      createStore(t2)
        .removeAll()
        .then(() => t2.closePopup())
        .catch(() => t2.alert({ message: 'Não foi possível excluir a checklist.', display: 'error' })),
  });
}

function openOptions(t) {
  return t.popup({
    title: 'Checklist aninhada',
    items: [
      {
        text: 'Renomear…',
        callback: (t2) => t2.popup({ title: 'Renomear checklist', url: './rename.html', height: 120 }),
      },
      { text: 'Excluir checklist…', callback: confirmDelete },
    ],
  });
}

window.TrelloPowerUp.initialize({
  'card-buttons': function (t) {
    // Botão só aparece enquanto o cartão ainda não tem a checklist.
    return readState(t).then(({ exists }) =>
      exists ? [] : [{ icon: ICON, text: 'Checklist aninhada', condition: 'edit', callback: addChecklist }]
    );
  },

  'card-back-section': function (t) {
    return readState(t).then(({ exists, title }) => {
      if (!exists) return undefined; // sem checklist neste cartão: sem seção
      const section = {
        title,
        icon: ICON,
        content: {
          type: 'iframe',
          url: t.signUrl('./section.html'),
          height: 120, // altura inicial; section.js ajusta com t.sizeTo (máx. 1500)
        },
      };
      if (canEdit(t)) section.action = { text: 'Opções', callback: openOptions };
      return section;
    });
  },

  'card-badges': function (t) {
    return readState(t).then(({ done, total }) => {
      if (!total) return []; // sem itens: sem selo
      return [{ text: `${done}/${total}`, icon: ICON, color: done === total ? 'green' : null }];
    });
  },

  'card-detail-badges': function (t) {
    return readState(t).then(({ title, done, total }) => {
      if (!total) return [];
      return [{ title, text: `${done}/${total}`, color: done === total ? 'green' : null }];
    });
  },
});
