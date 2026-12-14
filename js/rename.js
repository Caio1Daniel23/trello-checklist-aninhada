/**
 * rename.js — Popup "Renomear checklist" (aberto pelo botão Opções da seção).
 * Nome vazio volta ao padrão "Checklist aninhada".
 */

import { createStore, displayTitle, StoreError } from './storage.js';

const t = window.TrelloPowerUp.iframe();
const store = createStore(t);
const form = document.getElementById('rename');
const input = document.getElementById('rename-input');
const msg = document.getElementById('rename-msg');
let loaded = false;

function resize() {
  try {
    t.sizeTo('#rename');
  } catch {
    /* fora do Trello */
  }
}

t.render(() => {
  if (loaded) return resize();
  return store
    .read()
    .then((data) => {
      loaded = true;
      input.value = displayTitle(data.title);
      input.focus();
      input.select();
    })
    .catch(() => {
      msg.className = 'nc-msg nc-msg-error';
      msg.textContent = 'Não foi possível carregar o nome atual.';
    })
    .finally(resize);
});

form.addEventListener('submit', async (e) => {
  e.preventDefault();
  msg.textContent = '';
  try {
    await store.setTitle(input.value);
    t.closePopup();
  } catch (err) {
    msg.className = 'nc-msg nc-msg-error';
    msg.textContent =
      err instanceof StoreError && err.code === 'SIZE'
        ? 'Sem espaço no cartão para um nome maior. Use um nome mais curto.'
        : 'Não foi possível salvar o nome. Tente novamente.';
    resize();
  }
});
