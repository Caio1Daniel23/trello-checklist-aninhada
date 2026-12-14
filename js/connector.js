/**
 * connector.js — Registra as capabilities do Power-Up.
 * Carregado por index.html (URL do "Iframe Connector" no portal de administração).
 */

import { deserialize, STORAGE_KEY } from './storage.js';
import { progress } from './tree.js';

// URL absoluta do ícone (cinza/monocromático, como a documentação exige na card-back-section).
const ICON = new URL('../img/icon.svg', import.meta.url).href;

function readProgress(t) {
  return t
    .get('card', 'shared', STORAGE_KEY, null)
    .then((raw) => progress(deserialize(raw).tree))
    .catch(() => ({ done: 0, total: 0 }));
}

window.TrelloPowerUp.initialize({
  'card-back-section': function (t) {
    return {
      title: 'Checklist aninhada',
      icon: ICON,
      content: {
        type: 'iframe',
        url: t.signUrl('./section.html'),
        height: 120, // altura inicial; section.js ajusta com t.sizeTo (máx. 1500)
      },
    };
  },

  'card-badges': function (t) {
    return readProgress(t).then(({ done, total }) => {
      if (!total) return []; // sem itens: sem selo
      return [
        {
          text: `${done}/${total}`,
          icon: ICON,
          color: done === total ? 'green' : null,
        },
      ];
    });
  },

  'card-detail-badges': function (t) {
    return readProgress(t).then(({ done, total }) => {
      if (!total) return [];
      return [
        {
          title: 'Checklist aninhada',
          text: `${done}/${total}`,
          color: done === total ? 'green' : null,
        },
      ];
    });
  },
});
