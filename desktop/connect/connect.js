// The connect page: the one page with access to the app's commands (connect, saved_box, forget_box).
'use strict';
(function () {
  const invoke = (cmd, args) => window.__TAURI_INTERNALS__.invoke(cmd, args || {});
  const form = document.getElementById('connect');
  const input = document.getElementById('url');
  const error = document.getElementById('error');
  const forget = document.getElementById('forget');

  invoke('saved_box').then((saved) => {
    if (saved) {
      input.value = saved.replace(/\/$/, '');
      forget.hidden = false;
    }
  }).catch(() => undefined);

  form.addEventListener('submit', (e) => {
    e.preventDefault();
    error.textContent = '';
    invoke('connect', { url: input.value }).catch((msg) => {
      error.textContent = String(msg);
    });
  });

  forget.addEventListener('click', () => {
    invoke('forget_box').then(() => {
      input.value = '';
      forget.hidden = true;
    }).catch((msg) => {
      error.textContent = String(msg);
    });
  });
})();
