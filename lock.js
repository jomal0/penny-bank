// Code lock for this device. It keeps out casual snooping; it does not encrypt the records.
(function () {
  'use strict';
  const KEY = 'penny-bank-lock';
  const RELOCK_MS = 60000;
  const read = () => { try { return JSON.parse(localStorage.getItem(KEY)) || {}; } catch { return {}; } };
  const write = v => localStorage.setItem(KEY, JSON.stringify(v));
  const hex = buf => [...new Uint8Array(buf)].map(b => b.toString(16).padStart(2, '0')).join('');
  async function hash(code, salt) {
    const key = await crypto.subtle.importKey('raw', new TextEncoder().encode(code), 'PBKDF2', false, ['deriveBits']);
    return hex(await crypto.subtle.deriveBits({ name: 'PBKDF2', hash: 'SHA-256', salt: new TextEncoder().encode(salt), iterations: 200000 }, key, 256));
  }

  const box = document.createElement('dialog');
  box.id = 'lock';
  box.setAttribute('aria-labelledby', 'lock-title');
  box.innerHTML = `<form novalidate>
    <h2 id="lock-title"></h2><p id="lock-text"></p>
    <label><span id="lock-label">Code</span><input id="lock-code" type="password" inputmode="numeric" autocomplete="off" maxlength="8"></label>
    <label id="lock-again-row">Type it again<input id="lock-again" type="password" inputmode="numeric" autocomplete="off" maxlength="8"></label>
    <p id="lock-error" class="spend" role="alert"></p>
    <button id="lock-go"></button>
    <button type="button" id="lock-other" class="link"></button>
  </form>`;
  document.body.append(box);
  const $ = id => box.querySelector('#' + id);

  let mode = '', done = null, busy = false, erasing = false;
  const finish = () => { mode = ''; box.close(); if (done) done(); done = null; refreshCard(); };

  function show(next) {
    mode = next;
    erasing = false;
    const create = next === 'create';
    $('lock-title').textContent = { create: 'Create a code', unlock: 'Enter your code', off: 'Turn off the code' }[next];
    $('lock-text').textContent = create ? '4 to 8 numbers. You will need it each time you open the app.' : '';
    $('lock-label').textContent = create ? 'New code' : 'Code';
    $('lock-again-row').hidden = !create;
    $('lock-go').textContent = { create: 'Save code', unlock: 'Unlock', off: 'Turn off' }[next];
    $('lock-other').textContent = { create: 'Not now', unlock: 'Forgot code?', off: 'Cancel' }[next];
    $('lock-code').value = $('lock-again').value = $('lock-error').textContent = '';
    // anything else open would sit on top of the lock or block it
    document.querySelectorAll('dialog[open]').forEach(d => { if (d !== box) d.close(); });
    if (!box.open) box.showModal();
    $('lock-code').focus();
  }

  async function check(code) {
    const saved = read(), wait = Math.ceil(((saved.until || 0) - Date.now()) / 1000);
    if (wait > 0) { $('lock-error').textContent = `Too many tries. Wait ${wait} seconds.`; return false; }
    if (await hash(code, saved.salt) === saved.hash) { write({ salt: saved.salt, hash: saved.hash }); return true; }
    const fails = (saved.fails || 0) + 1;
    write({ ...saved, fails: fails % 5, until: fails >= 5 ? Date.now() + 30000 : 0 });
    $('lock-error').textContent = fails >= 5 ? 'Too many tries. Wait 30 seconds.' : 'Wrong code.';
    $('lock-code').value = '';
    return false;
  }

  box.querySelector('form').addEventListener('submit', async e => {
    e.preventDefault();
    if (busy) return;
    busy = true;
    try {
      const code = $('lock-code').value;
      if (mode === 'create') {
        if (!/^\d{4,8}$/.test(code)) $('lock-error').textContent = 'Use 4 to 8 numbers.';
        else if (code !== $('lock-again').value) $('lock-error').textContent = 'The two codes do not match.';
        else {
          const salt = hex(crypto.getRandomValues(new Uint8Array(16)));
          write({ salt, hash: await hash(code, salt) });
          finish();
        }
      } else if (await check(code)) {
        if (mode === 'off') write({ skipped: true });
        finish();
      }
    } finally { busy = false; }
  });

  $('lock-other').addEventListener('click', () => {
    if (mode === 'create') { if (!read().hash) write({ skipped: true }); finish(); }
    else if (mode === 'off') finish();
    else if (!erasing) {
      erasing = true;
      $('lock-error').textContent = 'The only way back is to erase this app’s data on this device. You can then restore a backup.';
      $('lock-other').textContent = 'Erase my data and remove the code';
    } else {
      // only this app's keys: other sites on the same address keep theirs
      Object.keys(localStorage).filter(k => k.startsWith('penny-bank') || k.startsWith('sb-')).forEach(k => localStorage.removeItem(k));
      location.reload();
    }
  });
  // the Escape or Back key must not get past the lock
  box.addEventListener('cancel', e => e.preventDefault());
  box.addEventListener('close', () => { if (mode === 'unlock') show('unlock'); });

  let hiddenAt = 0;
  document.addEventListener('visibilitychange', () => {
    if (document.hidden) hiddenAt = Date.now();
    else if (read().hash && hiddenAt && Date.now() - hiddenAt > RELOCK_MS) show('unlock');
  });

  function refreshCard() {
    const on = !!read().hash;
    const set = document.getElementById('lock-set'), off = document.getElementById('lock-off');
    if (!set) return;
    set.textContent = on ? 'Change code' : 'Set a code';
    off.hidden = !on;
    document.getElementById('lock-now').hidden = !on;
  }

  const panel = document.querySelector('[data-panel="more"]');
  panel.insertAdjacentHTML('afterbegin', `<section class="card"><h2>Code lock</h2>
    <div class="buttons"><button type="button" id="lock-set"></button><button type="button" id="lock-now" class="ghost">Lock now</button></div>
    <button type="button" id="lock-off" class="link">Turn off the code</button></section>`);
  let allowChange = false;
  document.getElementById('lock-set').addEventListener('click', () => {
    if (!read().hash || allowChange) return show('create');
    show('unlock'); // prove you know the old code first
    done = () => setTimeout(() => show('create'));
  });
  document.getElementById('lock-now').addEventListener('click', () => show('unlock'));
  document.getElementById('lock-off').addEventListener('click', () => show('off'));
  refreshCard();

  // The app waits for this before showing any records
  const ready = new Promise(resolve => {
    const state = read();
    if (state.skipped) return resolve();
    done = resolve;
    show(state.hash ? 'unlock' : 'create');
  });
  window.PinLock = { ready };
})();
