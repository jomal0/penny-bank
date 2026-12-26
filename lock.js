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

  // ---------- Face ID / fingerprint ----------
  // The phone does the check. The app only hears "yes, it was verified" and never sees a face or finger.
  const bytes = n => crypto.getRandomValues(new Uint8Array(n));
  const b64 = buf => btoa(String.fromCharCode(...new Uint8Array(buf)));
  const unb64 = text => Uint8Array.from(atob(text), c => c.charCodeAt(0));
  const bioSupported = async () => !!window.PublicKeyCredential && !!(await PublicKeyCredential.isUserVerifyingPlatformAuthenticatorAvailable().catch(() => false));

  async function bioCreate() {
    const made = await navigator.credentials.create({ publicKey: {
      challenge: bytes(32), rp: { name: 'Penny Bank' },
      user: { id: bytes(16), name: 'Penny Bank', displayName: 'Penny Bank' },
      pubKeyCredParams: [{ type: 'public-key', alg: -7 }, { type: 'public-key', alg: -257 }],
      authenticatorSelection: { authenticatorAttachment: 'platform', userVerification: 'required' },
      timeout: 60000
    } });
    return b64(made.rawId);
  }

  async function bioCheck(id) {
    const challenge = bytes(32);
    const got = await navigator.credentials.get({ publicKey: {
      challenge, timeout: 60000, userVerification: 'required',
      allowCredentials: [{ type: 'public-key', id: unb64(id), transports: ['internal'] }]
    } });
    const client = JSON.parse(new TextDecoder().decode(got.response.clientDataJSON));
    const data = new Uint8Array(got.response.authenticatorData);
    const site = hex(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(location.hostname)));
    const sent = b64(challenge).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
    // for this request, on this site, and the person was verified (not merely present)
    return client.type === 'webauthn.get' && client.challenge === sent && client.origin === location.origin
      && hex(data.slice(0, 32)) === site && (data[32] & 5) === 5;
  }

  const box = document.createElement('dialog');
  box.id = 'lock';
  box.setAttribute('aria-labelledby', 'lock-title');
  box.innerHTML = `<form novalidate>
    <h2 id="lock-title"></h2><p id="lock-text"></p>
    <label><span id="lock-label">Code</span><input id="lock-code" type="password" inputmode="numeric" autocomplete="off" maxlength="8"></label>
    <label id="lock-again-row">Type it again<input id="lock-again" type="password" inputmode="numeric" autocomplete="off" maxlength="8"></label>
    <output id="lock-key"></output>
    <button type="button" id="lock-copy" class="ghost">Copy</button>
    <p id="lock-error" class="spend" role="alert"></p>
    <button type="button" id="lock-bio">Unlock with Face ID or fingerprint</button>
    <button id="lock-go"></button>
    <button type="button" id="lock-other" class="link"></button>
  </form>`;
  document.body.append(box);
  const $ = id => box.querySelector('#' + id);

  let mode = '', done = null, start = null, busy = false, erasing = false;
  let pending = null, recovering = false; // a new code not yet saved; resetting a forgotten one
  const finish = () => {
    mode = ''; pending = null; recovering = false; box.close();
    if (start) { start(); start = null; } // lets the app load, once
    const next = done; done = null; if (next) next();
    refreshCard();
  };
  const ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  const newKey = () => [...crypto.getRandomValues(new Uint8Array(12))].map(b => ALPHABET[b % 32]).join('').replace(/(.{4})(?=.)/g, '$1-');
  const clean = key => key.toUpperCase().replace(/[^A-Z0-9]/g, '');

  async function showKey(record) {
    const key = newKey();
    const bio = recovering ? undefined : read().bio;
    pending = { ...record, bio, rhash: await hash(clean(key), record.salt) };
    show('key');
    $('lock-key').textContent = key;
  }

  function show(next) {
    mode = next;
    erasing = false;
    const create = next === 'create';
    const text = {
      create: ['Create a code', '4 to 8 numbers. You will need it each time you open the app.', 'Save code', recovering ? 'Turn off the code' : 'Not now'],
      unlock: ['Enter your code', '', 'Unlock', 'Forgot code?'],
      off: ['Turn off the code', '', 'Turn off', 'Cancel'],
      recover: ['Reset your code', 'Type the recovery code you saved. Your records stay.', 'Reset code', 'I don’t have it'],
      key: ['Save your recovery code', 'This resets your code if you forget it. Keep it somewhere private. It is shown only once.', 'I have saved it', '']
    }[next];
    ['lock-title', 'lock-text', 'lock-go', 'lock-other'].forEach((id, i) => { $(id).textContent = text[i]; });
    $('lock-label').textContent = create ? 'New code' : next === 'recover' ? 'Recovery code' : 'Code';
    $('lock-code').closest('label').hidden = next === 'key';
    $('lock-again-row').hidden = !create;
    $('lock-key').hidden = $('lock-copy').hidden = next !== 'key';
    $('lock-other').hidden = next === 'key';
    $('lock-copy').textContent = 'Copy';
    $('lock-bio').hidden = !(next === 'unlock' && read().bio);
    $('lock-go').classList.toggle('ghost', !$('lock-bio').hidden);
    $('lock-code').inputMode = next === 'recover' ? 'text' : 'numeric';
    $('lock-code').type = next === 'recover' ? 'text' : 'password';
    $('lock-code').maxLength = next === 'recover' ? 20 : 8;
    $('lock-code').value = $('lock-again').value = $('lock-error').textContent = $('lock-key').textContent = '';
    // anything else open would sit on top of the lock or block it
    document.querySelectorAll('dialog[open]').forEach(d => { if (d !== box) d.close(); });
    if (!box.open) box.showModal();
    $('lock-code').focus();
  }

  async function check(code, field = 'hash') {
    const saved = read(), wait = Math.ceil(((saved.until || 0) - Date.now()) / 1000);
    if (wait > 0) { $('lock-error').textContent = `Too many tries. Wait ${wait} seconds.`; return false; }
    if (saved[field] && await hash(code, saved.salt) === saved[field]) { write({ salt: saved.salt, hash: saved.hash, rhash: saved.rhash, bio: saved.bio }); return true; }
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
          await showKey({ salt, hash: await hash(code, salt) });
        }
      } else if (mode === 'key') {
        write(pending);
        finish();
      } else if (mode === 'recover') {
        if (await check(clean(code), 'rhash')) { recovering = true; done = null; show('create'); }
      } else if (await check(code)) {
        if (mode === 'off') write({ skipped: true });
        finish();
      }
    } finally { busy = false; }
  });

  $('lock-bio').addEventListener('click', async () => {
    if (busy) return;
    busy = true;
    $('lock-error').textContent = '';
    try {
      if (await bioCheck(read().bio)) finish();
      else $('lock-error').textContent = 'That did not verify. Use your code.';
    } catch {
      $('lock-error').textContent = 'Face ID or fingerprint was cancelled or is not available. Use your code.';
    } finally { busy = false; }
  });
  $('lock-other').addEventListener('click', () => {
    if (mode === 'create') { if (recovering || !read().hash) write({ skipped: true }); finish(); }
    else if (mode === 'off') finish();
    else if (mode === 'unlock' && read().rhash) show('recover');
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
  box.addEventListener('close', () => { if (mode === 'unlock' || mode === 'recover') show('unlock'); });
  $('lock-copy').addEventListener('click', () => {
    Promise.resolve(navigator.clipboard && navigator.clipboard.writeText($('lock-key').textContent))
      .then(() => { $('lock-copy').textContent = 'Copied'; }, () => { $('lock-error').textContent = 'Could not copy. Write it down instead.'; });
  });

  let hiddenAt = 0;
  document.addEventListener('visibilitychange', () => {
    if (document.hidden) hiddenAt = Date.now();
    // not while the recovery code is up: you may be away saving it
    else if (mode !== 'key' && mode !== 'recover' && read().hash && hiddenAt && Date.now() - hiddenAt > RELOCK_MS) show('unlock');
  });

  async function refreshCard() {
    const on = !!read().hash;
    const set = document.getElementById('lock-set'), off = document.getElementById('lock-off');
    if (!set) return;
    set.textContent = on ? 'Change code' : 'Set a code';
    off.hidden = !on;
    const bio = document.getElementById('lock-bio-set');
    bio.textContent = read().bio ? 'Turn off Face ID or fingerprint' : 'Turn on Face ID or fingerprint';
    bio.hidden = !on || (!read().bio && !(await bioSupported()));
    document.getElementById('lock-now').hidden = document.getElementById('lock-key-new').hidden = !on;
  }

  const panel = document.querySelector('[data-panel="more"]');
  panel.insertAdjacentHTML('afterbegin', `<section class="card"><h2>Code lock</h2>
    <div class="buttons"><button type="button" id="lock-set"></button><button type="button" id="lock-now" class="ghost">Lock now</button></div>
    <button type="button" id="lock-bio-set" class="ghost" hidden></button>
    <button type="button" id="lock-bio-add" hidden>Scan now to finish</button>
    <small id="lock-bio-note" role="status"></small>
    <div class="buttons"><button type="button" id="lock-key-new" class="link">New recovery code</button><button type="button" id="lock-off" class="link">Turn off the code</button></div></section>`);
  let allowChange = false;
  document.getElementById('lock-set').addEventListener('click', () => {
    if (!read().hash || allowChange) return show('create');
    show('unlock'); // prove you know the old code first
    done = () => setTimeout(() => show('create'));
  });
  document.getElementById('lock-key-new').addEventListener('click', () => {
    show('unlock');
    done = () => { const { salt, hash: h } = read(); setTimeout(() => showKey({ salt, hash: h })); };
  });
  const note = text => { document.getElementById('lock-bio-note').textContent = text; };
  document.getElementById('lock-bio-set').addEventListener('click', () => {
    note('');
    if (read().bio) { const { bio, ...rest } = read(); write(rest); note('Turned off. Your code still works.'); return refreshCard(); }
    show('unlock'); // only someone who knows the code can add their face or finger
    done = () => { document.getElementById('lock-bio-add').hidden = false; };
  });
  // a second tap, because phones only allow the Face ID prompt straight after one
  document.getElementById('lock-bio-add').addEventListener('click', async e => {
    try {
      const bio = await bioCreate();
      write({ ...read(), bio });
      note('Turned on. Your code still works too.');
      e.target.hidden = true;
      refreshCard();
    } catch { note('It was not turned on. Try again, or keep using your code.'); }
  });
  document.getElementById('lock-now').addEventListener('click', () => show('unlock'));
  document.getElementById('lock-off').addEventListener('click', () => show('off'));
  refreshCard();

  // The app waits for this before showing any records
  const ready = new Promise(resolve => {
    const state = read();
    if (state.skipped) return resolve();
    start = resolve;
    show(state.hash ? 'unlock' : 'create');
  });
  window.PinLock = { ready };
})();
