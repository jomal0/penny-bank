(function () {
  'use strict';
  const L = window.Logic;
  const $ = id => document.getElementById(id);
  const RATE_KEY = 'penny-bank-rate';
  const FALLBACK_RATE = 209;

  let store, data, client, liveRate = null, busy = false;
  const undoStack = [];

  // ---------- helpers ----------
  const uid = () => (crypto.randomUUID ? crypto.randomUUID()
    : '10000000-1000-4000-8000-100000000000'.replace(/[018]/g, c => (+c ^ (crypto.getRandomValues(new Uint8Array(1))[0] & (15 >> (+c / 4)))).toString(16)));
  const today = () => L.todayLocal();
  const settings = () => ({ defaultCurrency: 'GYD', manualRate: 0, monthlyLimit: 0, autoPercent: 0, autoGoal: '', defaultWallet: 'cash', targets: {}, budgets: {}, quick: [], ...data.settings });
  const rate = () => Number(settings().manualRate) || (liveRate && liveRate.value) || FALLBACK_RATE;
  const fmt = (minor, cur = 'GY') => {
    const n = minor / 100;
    return `${n < 0 ? '−' : ''}${cur}$${Math.abs(n).toLocaleString('en-US', { minimumFractionDigits: 0, maximumFractionDigits: 2 })}`;
  };
  const usd = minor => fmt(Math.round(minor / rate()), 'US');
  const typed = (amount, currency) => currency === 'USD'
    ? `US$${amount.toLocaleString('en-US')} → ${fmt(L.toMinor(amount, 'USD', rate()))}`
    : fmt(Math.round(amount * 100));
  const niceDate = s => new Date(s + 'T12:00:00').toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric' });
  const summary = () => L.summarize(data.transactions, today());

  function el(tag, attrs = {}, ...children) {
    const node = document.createElement(tag);
    for (const [k, v] of Object.entries(attrs)) {
      if (k.startsWith('on')) node.addEventListener(k.slice(2), v);
      else node.setAttribute(k, v);
    }
    node.append(...children.filter(c => c !== null && c !== false)); // strings become text, never HTML
    return node;
  }

  function say(message, tone = 'ok', canUndo = false) {
    const box = $('toast');
    box.className = `toast ${tone}`;
    box.replaceChildren(el('span', {}, message));
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => box.replaceChildren(), 7000);
    if (canUndo) box.append(el('button', { type: 'button', onclick: () => run('undo') }, 'Undo'));
  }

  async function refresh() { data = await store.load(); render(); }

  // ---------- exchange rate ----------
  async function loadRate() {
    try { liveRate = JSON.parse(localStorage.getItem(RATE_KEY)); } catch { liveRate = null; }
    if (liveRate && Date.now() - liveRate.at < 12 * 3600e3) return;
    try {
      const json = await (await fetch('https://open.er-api.com/v6/latest/USD', { signal: AbortSignal.timeout(6000) })).json();
      if (json.result === 'success' && json.rates.GYD > 0) {
        liveRate = { value: json.rates.GYD, at: Date.now() };
        localStorage.setItem(RATE_KEY, JSON.stringify(liveRate));
      }
    } catch { /* offline: keep the last known rate */ }
  }

  // ---------- money actions ----------
  function makeTx(kind, amount, currency, extra) {
    return {
      id: uid(), kind,
      amount_minor: L.toMinor(amount, currency, rate()),
      orig_amount: amount, orig_currency: currency,
      rate: currency === 'USD' ? rate() : 1,
      note: '', category: null, goal_id: null, recurring_id: null, parent_id: null,
      wallet: settings().defaultWallet, to_wallet: null, person: null, box_id: null, is_bill: false,
      occurred_on: today(), created_at: new Date().toISOString(),
      ...extra
    };
  }

  async function autoSave(income) {
    const s = settings();
    const goal = data.goals.find(g => g.id === s.autoGoal);
    const minor = Math.round(income.amount_minor * Math.min(100, s.autoPercent) / 100);
    if (!goal || minor <= 0) return '';
    await store.insert('transactions', [makeTx('save', minor / 100, 'GYD', {
      goal_id: goal.id, parent_id: income.id, wallet: income.wallet, note: 'Auto-save', occurred_on: income.occurred_on })]);
    return ` ${fmt(minor)} auto-saved to ${goal.name}.`;
  }

  async function postRecurring() {
    let count = 0;
    for (const rule of data.recurring.filter(r => r.auto !== false)) {
      const { dates, next } = L.dueDates(rule, today());
      for (const date of dates) {
        const [tx] = await store.insert('transactions', [makeTx(rule.kind, Number(rule.amount), rule.currency, {
          note: rule.note, category: rule.category, recurring_id: rule.id, occurred_on: date,
          ...(rule.wallet && { wallet: rule.wallet }) })]);
        if (!tx) continue;
        count++;
        if (rule.kind === 'add') await autoSave(tx);
      }
      if (dates.length) await store.update('recurring', rule.id, { next_date: next });
    }
    if (count) await refresh();
    return count;
  }

  function findGoal(name) {
    if (!name) return data.goals.find(g => g.name.toLowerCase() === 'general savings');
    const exact = data.goals.find(g => g.name.toLowerCase() === name);
    if (exact) return exact;
    const near = data.goals.filter(g => g.name.toLowerCase().includes(name));
    return near.length === 1 ? near[0] : null;
  }

  async function createGoal(name, targetMinor, deadline) {
    const goal = { id: uid(), name: name.charAt(0).toUpperCase() + name.slice(1), target_minor: targetMinor, deadline, created_at: new Date().toISOString() };
    await store.insert('goals', [goal]);
    return goal;
  }

  const parse = text => L.parse(text, { today: today(), defaultCurrency: settings().defaultCurrency });

  function affordAnswer(c) {
    const need = L.toMinor(c.amount, c.currency, rate());
    const s = summary(), limit = L.toMinor(settings().monthlyLimit, 'GYD', 1);
    if (need > s.available) return ['warn', `No. You are ${fmt(need - s.available)} short, without touching your savings.`];
    const bills = data.recurring.filter(r => r.auto === false && r.next_date.slice(0, 7) <= today().slice(0, 7))
      .reduce((sum, r) => sum + L.toMinor(Number(r.amount), r.currency, rate()), 0);
    if (bills && s.available - need < bills) return ['warn', `You have it, but then you would not cover ${fmt(bills)} of bills due this month.`];
    if (limit && s.monthOut + need > limit) return ['warn', `You have the money, but it puts you ${fmt(s.monthOut + need - limit)} over this month's limit.`];
    return ['ok', `Yes. You would have ${fmt(s.available - need)} left to use.`];
  }

  async function execute(c) {
    const s = summary();
    const minor = c.amount ? L.toMinor(c.amount, c.currency, rate()) : 0;

    if (c.action === 'error') return say(c.message, 'warn'), false;
    if (c.action === 'balance') return say(`Available ${fmt(s.available)} (${usd(s.available)}). Saved ${fmt(s.saved)}.`), true;
    if (c.action === 'afford') { const [tone, msg] = affordAnswer(c); return say(msg, tone), true; }
    if (c.action === 'ask') {
      showTab('home');
      $('search').value = c.query;
      renderHistory();
      $('search').scrollIntoView({ block: 'center' });
      return say($('search-answer').textContent), true;
    }
    if (c.action === 'budget') {
      const before = settings();
      await store.saveSettings({ ...before, budgets: { ...before.budgets, [c.category]: minor / 100 } });
      undoStack.push(() => store.saveSettings(before));
      await refresh();
      return say(`${c.category} budget set to ${fmt(minor)} a month.`, 'ok', true), true;
    }

    if (c.action === 'undo') {
      const step = undoStack.pop();
      if (step) await step();
      else {
        const last = data.transactions.filter(t => !t.parent_id).sort((a, b) => b.created_at.localeCompare(a.created_at))[0];
        if (!last) return say('Nothing to undo.', 'warn'), false;
        await store.remove('transactions', last.id);
      }
      await refresh();
      return say('Undone.'), true;
    }

    if (c.action === 'spend' || c.action === 'add') {
      const tx = makeTx(c.action, c.amount, c.currency, { note: c.note, category: c.category, occurred_on: c.date, ...(c.wallet && { wallet: c.wallet }) });
      await store.insert('transactions', [tx]);
      undoStack.push(() => store.remove('transactions', tx.id));
      const extra = c.action === 'add' ? await autoSave(tx) : '';
      await refresh();
      const now = summary(), limit = L.toMinor(settings().monthlyLimit, 'GYD', 1);
      let tone = 'ok', warn = '';
      if (c.action === 'spend' && now.available < 0) { tone = 'warn'; warn = ' Your available money is now below zero.'; }
      else if (c.action === 'spend' && limit && now.monthOut > limit) { tone = 'warn'; warn = ` You are ${fmt(now.monthOut - limit)} over this month's limit.`; }
      else if (c.action === 'spend' && limit && now.monthOut > limit * 0.8) { tone = 'warn'; warn = ` ${fmt(limit - now.monthOut)} left in this month's limit.`; }
      if (c.action === 'spend' && now.wallets[tx.wallet] < 0) { tone = 'warn'; warn += ` Your ${L.WALLETS[tx.wallet]} wallet is below zero.`; }
      const budget = c.action === 'spend' && tx.occurred_on.slice(0, 7) === today().slice(0, 7) ? (settings().budgets[tx.category] || 0) * 100 : 0;
      if (budget) {
        const used = now.categories[tx.category] || 0;
        if (used > budget) { tone = 'warn'; warn += ` ${tx.category} is ${fmt(used - budget)} over budget.`; }
        else if (used >= budget * 0.8) { tone = 'warn'; warn += used === budget ? ` Your ${tx.category} budget is used up.` : ` Only ${fmt(budget - used)} left in your ${tx.category} budget.`; }
      }
      say(`${c.action === 'add' ? 'Added' : 'Spent'} ${typed(c.amount, c.currency)}.${extra}${warn}`, tone, true);
      return true;
    }

    // record one entry, remember how to undo it, and report
    const record = async (tx, message, tone = 'ok') => {
      await store.insert('transactions', [tx]);
      undoStack.push(() => store.remove('transactions', tx.id));
      await refresh();
      say(message, tone, true);
      return true;
    };
    const walletExtra = c.wallet ? { wallet: c.wallet } : {};

    if (c.action === 'move') {
      const has = s.wallets[c.from];
      return record(makeTx('move', c.amount, c.currency, { wallet: c.from, to_wallet: c.to }),
        `Moved ${typed(c.amount, c.currency)} from ${L.WALLETS[c.from]} to ${L.WALLETS[c.to]}.${minor > has ? ` ${L.WALLETS[c.from]} is now below zero.` : ''}`,
        minor > has ? 'warn' : 'ok');
    }

    if (['lend', 'borrow', 'repay', 'collect', 'paidme'].includes(c.action)) {
      const person = c.person.replace(/\b[a-z]/g, x => x.toUpperCase());
      const owed = s.people[person] || { owesMe: 0, iOwe: 0 };
      let kind = c.action;
      if (kind === 'paidme') {
        if (owed.owesMe <= 0) return execute({ ...c, action: 'add', note: c.person, category: L.categorize(c.person, 'add') });
        kind = 'collect';
      }
      if (kind === 'collect' && minor > owed.owesMe) return say(`${person} only owes you ${fmt(owed.owesMe)}. Record any extra with "add".`, 'warn'), false;
      if (kind === 'repay' && minor > owed.iOwe) return say(`You only owe ${person} ${fmt(owed.iOwe)}.`, 'warn'), false;
      const words = { lend: `Lent ${person}`, borrow: `Borrowed from ${person}`, repay: `Paid back ${person}`, collect: `${person} paid you back` };
      const short = (kind === 'lend' || kind === 'repay') && minor > s.available;
      return record(makeTx(kind, c.amount, c.currency, { person, occurred_on: c.date, ...walletExtra }),
        `${words[kind]}: ${typed(c.amount, c.currency)}.${short ? ' Your available money is now below zero.' : ''}`, short ? 'warn' : 'ok');
    }

    if (c.action === 'boxpay' || c.action === 'boxget') {
      const matches = data.boxes.filter(b => b.name.toLowerCase().includes(c.name));
      if (matches.length !== 1) return say(data.boxes.length ? 'Which box hand? Use the buttons on the Box & people tab.' : 'Add your box hand first on the Box & people tab.', 'warn'), false;
      const boxRow = matches[0], st = L.boxStatus(boxRow, data.transactions);
      if (c.action === 'boxpay') {
        if (st.paid >= boxRow.members) return say(`${boxRow.name} is fully paid.`, 'warn'), false;
        return record(makeTx('box_pay', Number(boxRow.amount_minor) / 100, 'GYD', { box_id: boxRow.id, note: boxRow.name }),
          `Paid ${fmt(Number(boxRow.amount_minor))} to ${boxRow.name} (${st.paid + 1} of ${boxRow.members}).`);
      }
      if (st.drawn) return say(`You already received the ${boxRow.name} draw.`, 'warn'), false;
      return record(makeTx('box_get', st.pot / 100, 'GYD', { box_id: boxRow.id, note: boxRow.name }), `Received your ${fmt(st.pot)} draw from ${boxRow.name}.`);
    }

    if (c.action === 'save') {
      if (minor > s.available) return say(`You only have ${fmt(s.available)} available to save.`, 'warn'), false;
      let goal = findGoal(c.goalName), created = false;
      if (!goal) {
        if (c.goalName && data.goals.some(g => g.name.toLowerCase().includes(c.goalName)))
          return say(`More than one goal matches "${c.goalName}". Type its full name.`, 'warn'), false;
        goal = await createGoal(c.goalName || 'general savings', 0, null);
        created = true;
      }
      const tx = makeTx('save', c.amount, c.currency, { goal_id: goal.id });
      await store.insert('transactions', [tx]);
      undoStack.push(() => created ? store.remove('goals', goal.id) : store.remove('transactions', tx.id));
      await refresh();
      return say(`Saved ${typed(c.amount, c.currency)} to ${goal.name}.`, 'ok', true), true;
    }

    if (c.action === 'withdraw') {
      const goal = findGoal(c.goalName);
      if (!goal) return say(c.goalName ? `No single goal matches "${c.goalName}".` : 'Which goal? Example: take 2000 from laptop', 'warn'), false;
      const has = s.goals[goal.id] || 0;
      if (minor > has) return say(`${goal.name} only holds ${fmt(has)}.`, 'warn'), false;
      const tx = makeTx('withdraw', c.amount, c.currency, { goal_id: goal.id });
      await store.insert('transactions', [tx]);
      undoStack.push(() => store.remove('transactions', tx.id));
      await refresh();
      return say(`Moved ${typed(c.amount, c.currency)} from ${goal.name} back to available.`, 'ok', true), true;
    }

    if (c.action === 'goal') {
      const existing = data.goals.find(g => g.name.toLowerCase() === c.goalName);
      if (existing) {
        const before = { target_minor: existing.target_minor, deadline: existing.deadline };
        await store.update('goals', existing.id, { target_minor: minor, deadline: c.deadline || existing.deadline });
        undoStack.push(() => store.update('goals', existing.id, before));
      } else {
        const goal = await createGoal(c.goalName, minor, c.deadline);
        undoStack.push(() => store.remove('goals', goal.id));
      }
      await refresh();
      return say(`Goal set: ${c.goalName}, ${fmt(minor)}${c.deadline ? ' by ' + niceDate(c.deadline) : ''}.`, 'ok', true), true;
    }

    if (c.action === 'limit') {
      const before = settings();
      await store.saveSettings({ ...before, monthlyLimit: minor / 100 });
      undoStack.push(() => store.saveSettings(before));
      await refresh();
      return say(`Monthly spending limit set to ${fmt(minor)}.`, 'ok', true), true;
    }

    if (c.action === 'mtarget') {
      const before = settings();
      await setTarget(minor);
      undoStack.push(() => store.saveSettings(before));
      await refresh();
      return say(`Monthly savings target set to ${fmt(minor)}.`, 'ok', true), true;
    }

    if (c.action === 'recurring') {
      const rule = {
        id: uid(), kind: c.kind, auto: c.auto, wallet: c.wallet, amount: c.amount, currency: c.currency, note: c.note, category: c.category,
        frequency: c.frequency, anchor_day: Number(c.startDate.slice(8)), next_date: c.startDate, created_at: new Date().toISOString()
      };
      await store.insert('recurring', [rule]);
      undoStack.push(async () => {
        for (const t of data.transactions.filter(t => t.recurring_id === rule.id)) await store.remove('transactions', t.id);
        await store.remove('recurring', rule.id);
      });
      await refresh();
      await postRecurring();
      return say(`${c.auto ? `Recurring ${c.kind === 'add' ? 'income' : 'payment'}` : 'Bill reminder'} saved: ${typed(c.amount, c.currency)} ${c.frequency}, starting ${niceDate(c.startDate)}.`, 'ok', true), true;
    }
    return false;
  }

  // One action at a time, so double taps never record twice.
  async function guard(fn) {
    if (busy) return;
    busy = true;
    try { return await fn(); }
    catch (e) { say(`That did not save: ${e.message}`, 'warn'); }
    finally { busy = false; }
  }
  const run = text => guard(() => {
    const c = parse(text);
    if (!['error', 'empty', 'balance', 'afford', 'ask'].includes(c.action)) say('Saving…');
    return execute(c);
  });

  function preview() {
    const c = parse($('command').value);
    const out = $('preview');
    const money = () => typed(c.amount, c.currency);
    const text = {
      empty: () => '',
      error: () => c.message,
      undo: () => 'Undo your last entry',
      balance: () => 'Show your balance',
      afford: () => `Check if you can afford ${money()}`,
      spend: () => `Spend ${money()} · ${c.category}${c.wallet ? ' · ' + L.WALLETS[c.wallet] : ''}${c.date !== today() ? ' · ' + niceDate(c.date) : ''}`,
      add: () => `Add ${money()} · ${c.category}${c.date !== today() ? ' · ' + niceDate(c.date) : ''}`,
      save: () => `Save ${money()} to ${c.goalName || 'General savings'}`,
      withdraw: () => `Take ${money()} out of ${c.goalName || 'General savings'}`,
      goal: () => `Goal "${c.goalName}": ${money()}${c.deadline ? ' by ' + niceDate(c.deadline) : ''}`,
      limit: () => `Monthly spending limit: ${money()}`,
      budget: () => `${c.category} budget: ${money()} a month`,
      ask: () => 'Search your history',
      mtarget: () => `Monthly savings target: ${money()}`,
      recurring: () => `${c.kind === 'add' ? 'Income' : c.auto ? 'Automatic payment' : 'Bill reminder'} of ${money()} ${c.frequency}, starting ${niceDate(c.startDate)}`,
      move: () => `Move ${money()} from ${L.WALLETS[c.from]} to ${L.WALLETS[c.to]}`,
      lend: () => `Lend ${money()} to ${c.person}`,
      borrow: () => `Borrow ${money()} from ${c.person}`,
      repay: () => `Pay back ${money()} to ${c.person}`,
      collect: () => `${c.person} pays you back ${money()}`,
      paidme: () => `${money()} received from ${c.person}`,
      boxpay: () => 'Record a box hand payment',
      boxget: () => 'Record your box hand draw'
    }[c.action];
    out.textContent = text ? text() : '';
    out.classList.toggle('warn', c.action === 'error');
  }

  // ---------- screen ----------
  const empty = text => el('li', { class: 'empty' }, text);
  const delButton = (label, question, table, id) => el('button', {
    type: 'button', class: 'x', 'aria-label': label,
    onclick: () => { if (confirm(question)) guard(async () => { await store.remove(table, id); await refresh(); }); }
  }, '✕');
  const bar = (fraction, tone = '') => {
    const fill = el('i', {});
    fill.style.width = `${Math.max(0, Math.min(1, fraction)) * 100}%`;
    return el('div', { class: `bar ${tone}` }, fill);
  };

  function render() {
    const s = summary(), set = settings();
    $('available').textContent = fmt(s.available);
    $('available').classList.toggle('neg', s.available < 0);
    $('available-usd').textContent = `about ${usd(s.available)}`;
    $('saved').textContent = fmt(s.saved);
    $('month-in').textContent = fmt(s.monthIn);
    $('month-out').textContent = fmt(s.monthOut);

    const limit = set.monthlyLimit * 100;
    $('limit').hidden = !limit;
    if (limit) {
      $('limit').replaceChildren(
        el('p', {}, s.monthOut > limit
          ? `Over your monthly limit by ${fmt(s.monthOut - limit)}`
          : `${fmt(limit - s.monthOut)} left this month, about ${fmt(L.perDayLeft(limit, s.monthOut, today()))} a day`),
        bar(s.monthOut / limit, s.monthOut > limit * 0.8 ? 'hot' : ''));
    }

    $('goals').replaceChildren(...(data.goals.length ? data.goals.map(g => {
      const has = s.goals[g.id] || 0, target = Number(g.target_minor);
      const need = L.monthlyNeeded(target - has, g.deadline, today());
      let hint = target ? (has >= target ? 'Reached 🎉' : `${fmt(target - has)} to go`) : 'No target yet';
      if (need) hint += g.deadline < today() ? ` · was due ${niceDate(g.deadline)}` : ` · ${fmt(need)} a month to make ${niceDate(g.deadline)}`;
      return el('li', {},
        el('div', { class: 'row' }, el('strong', {}, g.name), el('span', {}, target ? `${fmt(has)} of ${fmt(target)}` : fmt(has)),
          delButton(`Delete goal ${g.name}`, `Delete "${g.name}"? Its saved money returns to available.`, 'goals', g.id)),
        target ? bar(has / target) : null,
        el('small', {}, hint));
    }) : [empty('No goals yet. Type: goal laptop 150000 by june')]));

    $('recurring').replaceChildren(...(data.recurring.length ? data.recurring.map(r => el('li', {},
      el('div', { class: 'row' }, el('strong', {}, r.note || (r.kind === 'add' ? 'Income' : 'Bill')),
        el('span', { class: r.kind }, `${r.kind === 'add' ? '+' : '−'}${r.currency === 'USD' ? 'US' : 'GY'}$${Number(r.amount).toLocaleString('en-US')}`),
        delButton('Stop this recurring entry', 'Stop this recurring entry? Past entries stay.', 'recurring', r.id)),
      el('small', {}, `${r.auto === false ? 'bill reminder' : 'automatic'} · ${r.frequency} · next ${niceDate(r.next_date)}`),
      r.auto === false ? el('button', { type: 'button', class: 'link', onclick: () => calendar(r) }, 'Add to phone calendar') : null
    )) : [empty('None yet. Type: add 150000 salary every month on 25th')]));

    renderHistory();

    renderExtras(s);

    $('rate-line').textContent = `US$1 = GY$${rate().toFixed(2)}${Number(set.manualRate) ? ' (your rate)' : liveRate ? '' : ' (offline estimate)'}`;

    const form = $('settings-form');
    if (!form.contains(document.activeElement)) {
      form.defaultCurrency.value = set.defaultCurrency;
      form.defaultWallet.value = set.defaultWallet;
      form.manualRate.value = set.manualRate || '';
      form.monthlyLimit.value = set.monthlyLimit || '';
      form.autoPercent.value = set.autoPercent || '';
      form.autoGoal.replaceChildren(el('option', { value: '' }, 'Choose a goal'), ...data.goals.map(g => el('option', { value: g.id }, g.name)));
      form.autoGoal.value = data.goals.some(g => g.id === set.autoGoal) ? set.autoGoal : '';
    }
  }
  function answer(f) {
    const about = f.terms.length ? ` on ${f.terms.join(' ')}` : '';
    const when = f.period ? ` ${f.period}` : '';
    const count = `${f.matches.length} ${f.matches.length === 1 ? 'entry' : 'entries'}`;
    if (!f.matches.length) return `Nothing found${about}${when}.`;
    if (f.kind === 'spend') return `You spent ${fmt(f.spent)}${about}${when} (${count}).`;
    if (f.kind === 'add') return `You received ${fmt(f.income)}${f.terms.length ? ` from ${f.terms.join(' ')}` : ''}${when} (${count}).`;
    if (f.kind === 'save') return `You saved ${fmt(f.saved)}${f.terms.length ? ` for ${f.terms.join(' ')}` : ''}${when} (${count}).`;
    const totals = [f.spent && `spent ${fmt(f.spent)}`, f.income && `received ${fmt(f.income)}`, f.saved && `saved ${fmt(f.saved)}`].filter(Boolean).join(', ');
    return `${count}${about}${when}${totals ? `: ${totals}` : ''}.`;
  }

  function renderHistory() {
    const query = $('search').value.trim();
    const found = query ? L.search(data.transactions, query, today(), data.goals) : null;
    const sorted = found ? found.matches
      : [...data.transactions].sort((a, b) => b.occurred_on.localeCompare(a.occurred_on) || b.created_at.localeCompare(a.created_at));
    $('search-answer').textContent = found ? answer(found) : '';
    const label = t => {
      const goal = data.goals.find(g => g.id === t.goal_id);
      if (t.kind === 'save') return `Saved to ${goal ? goal.name : 'goal'}`;
      if (t.kind === 'withdraw') return `Taken from ${goal ? goal.name : 'goal'}`;
      if (t.kind === 'open') return 'Starting balance';
      const who = { lend: 'Lent to', borrow: 'Borrowed from', repay: 'Paid back', collect: 'Repaid by' }[t.kind];
      if (who) return `${who} ${t.person}`;
      if (t.kind === 'move') return `${L.WALLETS[t.wallet]} → ${L.WALLETS[t.to_wallet]}`;
      if (t.kind === 'box_pay') return `Box hand: ${t.note}`;
      if (t.kind === 'box_get') return `Box draw: ${t.note}`;
      return t.note || t.category || (t.kind === 'add' ? 'Income' : 'Spending');
    };
    $('history').replaceChildren(...(sorted.length ? sorted.slice(0, shown).map(t => el('li', { class: 'entry' }, entryIcon(t), el('div', {},
      el('div', { class: 'row' }, el('strong', {}, label(t)),
        el('span', { class: L.FLOW[t.kind] > 0 ? 'add' : L.FLOW[t.kind] < 0 ? 'spend' : '' }, `${t.kind === 'save' ? '→ ' : t.kind === 'withdraw' ? '← ' : L.FLOW[t.kind] > 0 ? '+' : L.FLOW[t.kind] < 0 ? '−' : ''}${fmt(Number(t.amount_minor))}`),
        delButton('Delete entry', 'Delete this entry?', 'transactions', t.id)),
      el('small', {}, niceDate(t.occurred_on) + (t.kind === 'move' ? '' : ` · ${L.WALLETS[t.wallet || 'cash']}`) + (t.orig_currency === 'USD' ? ` · US$${Number(t.orig_amount)} at ${Number(t.rate).toFixed(2)}` : '')),
      el('button', { type: 'button', class: 'link edit', onclick: () => openEdit(t) }, 'Edit')
    ))) : [empty(found ? 'Try a shorter word, like taxi or food.' : 'Start with: add 50000 salary')]));
    $('more').hidden = sorted.length <= shown;

  }

  function entryIcon(t) {
    const flow = L.FLOW[t.kind];
    const path = t.kind === 'save' || t.kind === 'withdraw' ? 'M5 11a7 6 0 0 1 14 0v3l-2 2v3h-3v-2h-4v2H7v-3l-2-2zM10 8h4' : t.kind === 'move' ? 'M5 8h13l-3-3M19 16H6l3 3' : flow > 0 ? 'M17 7 7 17M15 17H7V9' : 'M7 17 17 7M9 7h8v8';
    const ns = 'http://www.w3.org/2000/svg';
    const svg = document.createElementNS(ns, 'svg'), p = document.createElementNS(ns, 'path');
    svg.setAttribute('class', 'i'); svg.setAttribute('viewBox', '0 0 24 24'); svg.setAttribute('aria-hidden', 'true');
    p.setAttribute('d', path); svg.append(p);
    return el('span', { class: `ico ${t.kind === 'save' || t.kind === 'withdraw' || t.kind === 'move' ? '' : flow > 0 ? 'add' : 'spend'}` }, svg);
  }

  let toastTimer;
  let shown = 30;

  function download(name, text, type) {
    const url = URL.createObjectURL(new Blob([text], { type }));
    el('a', { href: url, download: name }).click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }
  const calendar = r => download('bill-reminder.ics', L.calendarFile(r), 'text/calendar');

  // Mark a bill paid (or skip it) and move it to the next due date
  const settleBill = (r, pay) => guard(async () => {
    const before = r.next_date;
    let tx = null;
    if (pay) {
      tx = makeTx('spend', Number(r.amount), r.currency, { note: r.note, category: r.category, is_bill: true, ...(r.wallet && { wallet: r.wallet }) });
      await store.insert('transactions', [tx]);
    }
    await store.update('recurring', r.id, { next_date: L.nextDate(before, r.frequency, r.anchor_day) });
    undoStack.push(async () => {
      if (tx) await store.remove('transactions', tx.id);
      await store.update('recurring', r.id, { next_date: before });
    });
    await refresh();
    say(pay ? `Paid ${r.note || 'bill'}.` : `Skipped ${r.note || 'bill'} this time.`, 'ok', true);
  });

  const button = (text, onclick, cls = 'ghost small') => el('button', { type: 'button', class: cls, onclick }, text);
  const line = (name, value, cls = '') => el('li', {}, el('div', { class: 'row' }, el('span', {}, name), el('strong', { class: cls }, value)));

  const setTarget = minor => store.saveSettings({ ...settings(), targets: { ...settings().targets, [today().slice(0, 7)]: minor } });
  let paceOverride = null, extraMinor = 500000;

  const plural = (n, word) => `${n} ${word}${n === 1 ? '' : 's'}`;
  const monthAhead = n => { const d = new Date(today().slice(0, 8) + '01T12:00:00'); d.setMonth(d.getMonth() + n); return d.toLocaleDateString('en-GB', { month: 'short', year: 'numeric' }); };

  function renderTarget() {
    const targets = settings().targets, month = today().slice(0, 7);
    const target = L.targetFor(targets, month), saved = L.savedByMonth(data.transactions)[month] || 0;
    const run = L.targetStreak(data.transactions, targets, today());
    const view = () => target ? [
      el('p', { class: 'big' }, `${fmt(saved)} of ${fmt(target)}`), bar(saved / target),
      el('small', {}, saved >= target ? 'Target hit this month.' : `${fmt(target - saved)} to go this month.`),
      el('p', { class: 'streakline' }, run ? `🔥 ${plural(run, 'month')} in a row` : 'Hit it this month to start your streak.')
    ] : [el('small', {}, 'Set an amount to save each month and track it here.')];
    $('target-view').replaceChildren(...view());
    $('home-target').hidden = !target;
    $('home-target-view').replaceChildren(...(target ? view() : []));
    const input = $('target-form').amount;
    if (document.activeElement !== input) input.value = target ? target / 100 : '';
  }

  function chart(saved, pace, extra) {
    const W = 320, H = 170, L0 = 8, R = 8, T = 22, B = 22;
    const max = Math.max(saved + (pace + extra) * 12, 1);
    const x = n => L0 + (W - L0 - R) * n / 12, y = v => T + (H - T - B) * (1 - v / max);
    const ns = 'http://www.w3.org/2000/svg';
    const node = (tag, attrs, text) => {
      const e = document.createElementNS(ns, tag);
      for (const [k, v] of Object.entries(attrs)) e.setAttribute(k, v);
      if (text) e.textContent = text;
      return e;
    };
    const svg = node('svg', { viewBox: `0 0 ${W} ${H}`, class: 'chart', role: 'img', 'aria-label': `Savings forecast from ${fmt(saved)} now to ${fmt(saved + pace * 12)} in 12 months, or ${fmt(saved + (pace + extra) * 12)} if you save more` });
    for (const n of [0, 6, 12]) {
      svg.append(node('line', { x1: x(n), x2: x(n), y1: T, y2: H - B, class: 'grid' }),
        node('text', { x: x(n), y: H - 6, 'text-anchor': n === 0 ? 'start' : n === 12 ? 'end' : 'middle' }, n ? `${n} months` : 'Now'));
    }
    const line = (rateEach, cls) => {
      svg.append(node('path', { d: `M${x(0)} ${y(saved)} L${x(12)} ${y(saved + rateEach * 12)}`, class: cls }));
      for (const n of [6, 12]) svg.append(node('circle', { cx: x(n), cy: y(saved + rateEach * n), r: 4, class: `${cls} dot` }));
    };
    if (extra) line(pace + extra, 'more');
    line(pace, 'now');
    return svg;
  }

  function renderForecast(s) {
    const found = L.savingPace(data.transactions, today());
    const pace = paceOverride === null ? found.value : paceOverride;
    const paceInput = $('pace'), extraInput = $('extra');
    if (document.activeElement !== paceInput) paceInput.value = pace / 100;
    if (document.activeElement !== extraInput) extraInput.value = extraMinor / 100;
    $('pace-note').textContent = paceOverride !== null ? 'Using your own figure.'
      : found.months ? `Average of your last ${plural(found.months, 'month')}.`
      : found.value ? 'Based on this month so far. Change it if that is not typical.' : 'No savings yet. Type a figure to try it out.';
    $('chart').replaceChildren(chart(s.saved, pace, extraMinor));
    const row = (name, a, b) => el('tr', {}, el('th', {}, name), el('td', {}, fmt(a)), el('td', {}, fmt(b)));
    $('forecast').replaceChildren(
      el('tr', {}, el('th', {}, ''), el('td', {}, el('span', { class: 'key now' }), 'At this pace'), el('td', {}, el('span', { class: 'key more' }), 'Saving more')),
      row('In 6 months', s.saved + pace * 6, s.saved + (pace + extraMinor) * 6),
      row('In 12 months', s.saved + pace * 12, s.saved + (pace + extraMinor) * 12));

    const open = data.goals.filter(g => Number(g.target_minor) > (s.goals[g.id] || 0));
    $('sooner').replaceChildren(...(open.length ? open.map(g => {
      const left = Number(g.target_minor) - (s.goals[g.id] || 0);
      const a = L.monthsToReach(left, pace), b = L.monthsToReach(left, pace + extraMinor);
      let text = a === null ? (b === null ? 'Add a monthly figure to see a date.' : `Saving more gets you there by ${monthAhead(b)}.`)
        : `At this pace: ${monthAhead(a)}.`;
      if (a !== null && extraMinor) text += a > b ? ` Saving more: ${monthAhead(b)}, ${plural(a - b, 'month')} sooner.` : ' Saving more does not change the month.';
      return el('li', {}, el('div', { class: 'row' }, el('strong', {}, g.name), el('span', {}, `${fmt(left)} to go`)), el('small', {}, text));
    }) : [empty('Give a goal a target to see when you will reach it.')]));
  }

  function renderSubscriptions() {
    const fees = data.recurring.filter(r => r.kind === 'spend').map(r => ({ r, year: L.yearlyCost(r, rate()) })).sort((a, b) => b.year - a.year);
    const total = fees.reduce((sum, f) => sum + f.year, 0);
    $('subs-total').replaceChildren(...(fees.length ? [el('p', { class: 'big' }, `${fmt(total)} a year`), el('small', {}, `About ${fmt(Math.round(total / 12))} a month across ${plural(fees.length, 'fee')}.`)] : []));
    $('subs').replaceChildren(...(fees.length ? fees.map(({ r, year }) => el('li', {},
      el('div', { class: 'row' }, el('strong', {}, r.note || 'Fee'), el('span', { class: 'spend' }, `${fmt(year)} a year`)),
      el('small', {}, `${r.currency === 'USD' ? 'US' : 'GY'}$${Number(r.amount).toLocaleString('en-US')} ${r.frequency}`)
    )) : [empty('No fees yet. Type: spend 5000 netflix monthly on 5th')]));
  }

  // ---------- edit an entry ----------
  let editing = null;
  function openEdit(t) {
    editing = t;
    const f = $('edit-form');
    f.reset();
    f.amount.value = Number(t.orig_amount);
    f.currency.value = t.orig_currency;
    f.date.value = t.occurred_on;
    f.note.value = t.note || '';
    const spendLike = t.kind === 'add' || t.kind === 'spend';
    $('edit-category-row').hidden = !spendLike;
    const cats = t.kind === 'add' ? ['Salary', 'Business', 'Gift', 'Other'] : ['Food', 'Transport', 'Bills', 'Housing', 'Health', 'Family', 'Shopping', 'Fun', 'Other'];
    f.category.replaceChildren(...cats.map(c => el('option', { value: c }, c)));
    f.category.value = cats.includes(t.category) ? t.category : 'Other';
    f.wallet.value = t.wallet || 'cash';
    $('edit-to-row').hidden = t.kind !== 'move';
    f.to.value = t.to_wallet || 'bank';
    $('edit-error').textContent = '';
    $('edit-dialog').showModal();
  }

  async function saveEdit() {
    const f = $('edit-form'), old = editing;
    const amount = Number(f.amount.value), currency = f.currency.value, date = f.date.value;
    const fail = m => { $('edit-error').textContent = m; };
    if (!(amount > 0) || amount > 1e11) return fail('Enter an amount above zero.');
    if (!date || date > today()) return fail('Pick a date that is today or earlier.');
    if (old.kind === 'move' && f.wallet.value === f.to.value) return fail('Pick two different wallets.');
    const useRate = currency !== 'USD' ? 1 : old.orig_currency === 'USD' ? Number(old.rate) : rate();
    const patch = {
      orig_amount: amount, orig_currency: currency, rate: useRate, amount_minor: Math.round(amount * useRate * 100),
      occurred_on: date, note: f.note.value.trim(), wallet: f.wallet.value, to_wallet: old.kind === 'move' ? f.to.value : null,
      category: old.kind === 'add' || old.kind === 'spend' ? f.category.value : old.category
    };
    // money auto-saved from an income follows the income
    const changes = [{ row: old, patch }, ...data.transactions.filter(t => t.parent_id === old.id).map(t => {
      const minor = Math.round(Number(t.amount_minor) * patch.amount_minor / Number(old.amount_minor || 1));
      return { row: t, patch: { amount_minor: minor, orig_amount: minor / 100, occurred_on: date, wallet: patch.wallet } };
    })];
    const next = L.summarize(data.transactions.map(t => ({ ...t, ...(changes.find(c => c.row.id === t.id) || {}).patch })), today());
    if (Object.values(next.goals).some(v => v < 0)) return fail('That would take more out of a goal than it holds.');
    if (Object.values(next.people).some(p => p.owesMe < 0 || p.iOwe < 0)) return fail('That would make a loan repayment bigger than the loan.');
    const before = changes.map(c => ({ id: c.row.id, patch: Object.fromEntries(Object.keys(c.patch).map(k => [k, c.row[k]])) }));
    await guard(async () => {
      for (const c of changes) await store.update('transactions', c.row.id, c.patch);
      undoStack.push(async () => { for (const b of before) await store.update('transactions', b.id, b.patch); });
      $('edit-dialog').close();
      await refresh();
      say('Entry updated.', 'ok', true);
    });
  }

  // ---------- safe to spend ----------
  function renderSafe(s) {
    const r = L.safeToSpend({ available: s.available, rules: data.recurring, boxes: data.boxes, transactions: data.transactions,
      targets: settings().targets, payday: settings().payday, rate: rate(), today: today() });
    const until = r.source === 'month' ? 'the month ends' : 'payday';
    const rows = [['Available now', s.available], ['Bills and fees due', -r.bills], ['Box hand due', -r.box], ['Still to save this month', -r.savings]]
      .filter(([, v], i) => i === 0 || v);
    $('safe-view').replaceChildren(
      el('p', { class: 'big' }, `${fmt(r.perDay)} a day`),
      el('small', {}, r.left > 0 ? `${fmt(r.left)} to last ${plural(r.days, 'day')}, until ${until} on ${niceDate(r.date)}.`
        : `Nothing spare until ${until} on ${niceDate(r.date)}. You are ${fmt(-r.left)} short of what is planned.`),
      el('details', {}, el('summary', {}, 'How this is worked out'),
        el('ul', {}, ...rows.map(([n, v]) => el('li', {}, el('div', { class: 'row' }, el('span', {}, n), el('strong', {}, fmt(v)))))),
        el('small', {}, r.source === 'month' ? 'Run setup under More to add your payday.' : 'Money you owe people is not taken off.')));
  }

  // ---------- first-time setup ----------
  let step = 0, offered = false;
  function showStep(n) {
    const steps = [...document.querySelectorAll('[data-step]')].filter(x => !(x.dataset.step === 'balances' && data.transactions.length));
    step = Math.max(0, Math.min(n, steps.length - 1));
    document.querySelectorAll('[data-step]').forEach(x => { x.hidden = x !== steps[step]; });
    $('setup-count').textContent = `Step ${step + 1} of ${steps.length}`;
    $('setup-back').hidden = step === 0;
    $('setup-next').textContent = step === steps.length - 1 ? 'Finish' : 'Next';
    return steps.length;
  }
  function openSetup() {
    const f = $('setup-form'), set = settings();
    f.reset();
    if (set.payday) { f.payday.value = L.nextPayday(set.payday, [], today()).date; f.frequency.value = set.payday.frequency; }
    const target = L.targetFor(set.targets, today().slice(0, 7));
    if (target) f.target.value = target / 100;
    $('pay-amount-row').hidden = data.recurring.some(r => r.kind === 'add');
    $('setup-error').textContent = '';
    showStep(0);
    $('setup-dialog').showModal();
  }
  const closeSetup = () => guard(async () => {
    $('setup-dialog').close();
    await store.saveSettings({ ...settings(), setupDone: true });
    await refresh();
  });
  async function finishSetup() {
    const f = $('setup-form');
    const value = n => Math.max(0, Number(f[n].value) || 0);
    const payday = f.payday.value;
    await guard(async () => {
      if (!data.transactions.length) {
        const rows = Object.keys(L.WALLETS).filter(w => value(w) > 0).map(w => makeTx('open', value(w), 'GYD', { wallet: w }));
        if (rows.length) await store.insert('transactions', rows);
      }
      const set = { ...settings(), setupDone: true };
      if (payday) set.payday = { next: payday, frequency: f.frequency.value, anchor: Number(payday.slice(8)) };
      if (value('target')) set.targets = { ...set.targets, [today().slice(0, 7)]: Math.round(value('target') * 100) };
      await store.saveSettings(set);
      if (payday && value('pay') && !data.recurring.some(r => r.kind === 'add')) {
        // start with the next pay, so money already counted in your balances is not added twice
        const start = L.nextPayday(set.payday, [], today()).date;
        await store.insert('recurring', [{ id: uid(), kind: 'add', auto: true, wallet: set.defaultWallet, amount: value('pay'), currency: 'GYD', note: 'salary',
          category: 'Salary', frequency: f.frequency.value, anchor_day: set.payday.anchor, next_date: start, created_at: new Date().toISOString() }]);
      }
      $('setup-dialog').close();
      await refresh();
      say('You are set up.');
    });
  }

  // ---------- backup and restore ----------
  const backup = () => download(`penny-bank-backup-${today()}.json`, JSON.stringify({ app: 'penny-bank', version: 1, ...data }));
  let pending = null;
  async function pickBackup(file) {
    pending = null;
    $('restore-confirm').hidden = true;
    if (!file) return;
    try {
      if (file.size > 5e6) throw new Error('That file is too large to be a backup.');
      pending = L.checkBackup(JSON.parse(await file.text()));
    } catch (e) {
      return say(e instanceof SyntaxError ? 'That is not a backup file.' : e.message, 'warn');
    }
    $('restore-info').textContent = `This backup has ${plural(pending.transactions.length, 'entry').replace('entrys', 'entries')} and ${plural(pending.goals.length, 'goal')}. Restoring replaces everything in the app now.`;
    $('restore-confirm').hidden = false;
  }
  const restore = () => guard(async () => {
    if (!pending) return;
    const before = JSON.parse(JSON.stringify(data));
    await store.replace(pending);
    undoStack.length = 0;
    undoStack.push(() => store.replace(before));
    pending = null;
    $('restore-confirm').hidden = true;
    $('restore-file').value = '';
    await refresh();
    say('Backup restored.', 'ok', true);
  });

  // ---------- quick buttons ----------
  const quickText = q => `${q.name} ${q.currency === 'USD' ? 'US$' : ''}${Number(q.amount).toLocaleString('en-US')}`;
  const tapQuick = q => guard(() => {
    say('Saving…');
    return execute({ action: 'spend', amount: Number(q.amount), currency: q.currency, note: q.name.toLowerCase(),
      category: L.categorize(q.name.toLowerCase(), 'spend'), wallet: null, date: today() });
  });
  const saveQuick = list => guard(async () => { await store.saveSettings({ ...settings(), quick: list }); await refresh(); });
  function renderQuick() {
    const list = settings().quick;
    $('quick').replaceChildren(...(list.length ? list.map(q => button(quickText(q), () => tapQuick(q), 'quick'))
      : [button('+ Add a button', () => $('quick-dialog').showModal(), 'quick')]));
    $('quick-list').replaceChildren(...list.map(q => el('li', {}, el('div', { class: 'row' }, el('span', {}, quickText(q)),
      el('button', { type: 'button', class: 'x', 'aria-label': `Remove ${q.name}`, onclick: () => saveQuick(settings().quick.filter(x => x.id !== q.id)) }, '✕')))));
  }

  // ---------- category budgets ----------
  function renderBudgets(s) {
    const set = Object.entries(settings().budgets).filter(([, v]) => v > 0);
    $('budgets').replaceChildren(...(set.length ? set.map(([name, v]) => {
      const budget = Math.round(v * 100), used = s.categories[name] || 0, over = used > budget, near = used >= budget * 0.8;
      return el('li', {},
        el('div', { class: 'row' }, el('strong', {}, name), el('span', {}, `${fmt(used)} of ${fmt(budget)}`)),
        bar(used / budget, near ? 'hot' : ''),
        el('small', { class: near ? 'spend' : '' }, over ? `⚠️ Over by ${fmt(used - budget)}` : used === budget ? '⚠️ Used up' : near ? `⚠️ Close: ${fmt(budget - used)} left` : `${fmt(budget - used)} left this month`));
    }) : [empty('Set a monthly limit for food, transport and more.')]));
  }
  function openBudgets() {
    const budgets = settings().budgets;
    $('budget-fields').replaceChildren(...L.EXPENSE_CATEGORIES.map(c =>
      el('label', {}, c, el('input', { name: c, type: 'number', min: '0', step: 'any', inputmode: 'decimal', value: budgets[c] || '' }))));
    $('budget-dialog').showModal();
  }

  // ---------- reports ----------
  let period = 'month', offset = 0;
  const dayName = (d, options) => new Date(d + 'T12:00:00').toLocaleDateString('en-GB', options);
  function periodRange() {
    if (period === 'week') {
      const from = L.addDays(L.weekStart(today()), offset * 7), to = L.addDays(from, 6);
      return { from, to, name: offset === 0 ? 'This week' : offset === -1 ? 'Last week' : `${dayName(from, { day: 'numeric', month: 'short' })} to ${niceDate(to)}` };
    }
    if (period === 'month') {
      const d = new Date(today().slice(0, 8) + '01T12:00:00');
      d.setMonth(d.getMonth() + offset);
      const key = L.todayLocal(d).slice(0, 7);
      return { from: key + '-01', to: L.monthEnd(key), name: d.toLocaleDateString('en-GB', { month: 'long', year: 'numeric' }) };
    }
    let from = $('from').value || today().slice(0, 8) + '01', to = $('to').value || today();
    if (from > to) [from, to] = [to, from];
    return { from, to, name: `${niceDate(from)} to ${niceDate(to)}` };
  }

  function renderReport() {
    const range = periodRange();
    const length = L.daysBetween(range.from, range.to) + 1;
    const prevTo = L.addDays(range.from, -1);
    const prevFrom = period === 'month' ? prevTo.slice(0, 8) + '01' : L.addDays(prevTo, 1 - length);
    const now = L.rangeReport(data.transactions, range.from, range.to), prev = L.rangeReport(data.transactions, prevFrom, prevTo);
    $('period-name').textContent = range.name;
    $('period-step').hidden = period === 'custom';
    $('period-custom').hidden = period !== 'custom';
    $('period-next').disabled = offset >= 0;

    const stat = (name, key) => {
      const d = now[key] - prev[key];
      return el('li', {}, el('div', { class: 'row' }, el('span', {}, name), el('strong', {}, fmt(now[key]))),
        el('small', {}, d === 0 ? 'same as the period before' : `${fmt(Math.abs(d))} ${d > 0 ? 'more' : 'less'} than the period before`));
    };
    const daysSoFar = Math.max(1, L.daysBetween(range.from, range.to < today() ? range.to : today()) + 1);
    $('report').replaceChildren(stat('Money in', 'income'), stat('Spent', 'spent'), stat('Put into savings', 'saved'), ...(now.box || prev.box ? [stat('Paid into box hand', 'box')] : []),
      line('Spent per day', fmt(Math.round(now.spent / daysSoFar))),
      line('Savings rate', now.income > 0 ? `${Math.round((now.saved + now.box) / now.income * 100)}% of money in` : 'no income yet'));

    const points = L.timeline(data.transactions, range.from, range.to).map(p => ({ ...p,
      name: p.size === 'month' ? dayName(p.from, { month: 'short' }) : p.size === 'week' ? dayName(p.from, { day: 'numeric', month: 'short' })
        : dayName(p.from, length <= 7 ? { weekday: 'short' } : { day: 'numeric' }) }));
    $('bars').replaceChildren(now.income || now.spent ? window.Charts.bars(points, `Money in ${fmt(now.income)} and spent ${fmt(now.spent)}, ${range.name}`)
      : el('p', { class: 'empty' }, 'No money in or out in this period.'));
    const past = points.filter(p => p.from <= today());
    $('trend').replaceChildren(past.length && data.transactions.length ? window.Charts.line(past, `Available money, ${range.name}`)
      : el('p', { class: 'empty' }, 'Nothing to show yet.'));

    const cats = Object.entries(now.categories).sort((a, b) => b[1] - a[1]);
    $('donut').replaceChildren(...(cats.length ? [window.Charts.donut(cats, window.Charts.short(now.spent), `Spending by category, ${range.name}`)] : []));
    $('categories').replaceChildren(...(cats.length ? cats.map(([name, v], i) => {
      const key = el('span', { class: 'key' });
      key.style.background = window.Charts.COLOURS[i % window.Charts.COLOURS.length];
      return el('li', {}, el('div', { class: 'row' }, el('strong', {}, key, name), el('span', {}, `${fmt(v)} · ${Math.round(v / now.spent * 100)}%`)));
    }) : [empty('Nothing spent in this period.')]));
    $('top').replaceChildren(...(now.expenses.length ? now.expenses.slice(0, 5).map(t => el('li', {},
      el('div', { class: 'row' }, el('span', {}, t.note || t.category || 'Spending'), el('strong', {}, fmt(Number(t.amount_minor)))),
      el('small', {}, niceDate(t.occurred_on)))) : [empty('Nothing spent in this period.')]));
  }

  function renderExtras(s) {
    renderQuick();
    renderBudgets(s);
    renderSafe(s);
    renderTarget();
    renderForecast(s);
    renderSubscriptions();
    $('wallets').replaceChildren(...Object.entries(L.WALLETS).map(([k, name]) =>
      el('div', {}, el('dt', {}, name), el('dd', { class: s.wallets[k] < 0 ? 'spend' : '' }, fmt(s.wallets[k])))));

    const run_ = L.streak(data.transactions, today());
    $('streak').textContent = data.transactions.length
      ? `🔥 No-spend streak: ${run_.current} ${run_.current === 1 ? 'day' : 'days'} (best ${run_.best})` : '';

    const soon = L.addDays(today(), 7);
    const due = data.recurring.filter(r => r.auto === false && r.next_date <= soon).sort((a, b) => a.next_date.localeCompare(b.next_date));
    $('due-card').hidden = !due.length;
    $('due').replaceChildren(...due.map(r => el('li', {},
      el('div', { class: 'row' }, el('strong', {}, r.note || 'Bill'), el('span', {}, typed(Number(r.amount), r.currency))),
      el('small', { class: r.next_date < today() ? 'spend' : '' },
        r.next_date < today() ? `Overdue since ${niceDate(r.next_date)}` : r.next_date === today() ? 'Due today' : `Due ${niceDate(r.next_date)}`),
      el('div', { class: 'buttons' }, button('Paid', () => settleBill(r, true)), button('Skip', () => settleBill(r, false))))));

    const people = Object.entries(s.people).filter(([, p]) => p.owesMe > 0 || p.iOwe > 0);
    $('people').replaceChildren(...(people.length ? people.flatMap(([name, p]) => [
      p.owesMe > 0 ? line(`${name} owes you`, fmt(p.owesMe), 'add') : null,
      p.iOwe > 0 ? line(`You owe ${name}`, fmt(p.iOwe), 'spend') : null
    ].filter(Boolean)) : [empty('Nobody owes anybody. Type: lend 5000 to John')]));

    $('boxes').replaceChildren(...(data.boxes.length ? data.boxes.map(b => {
      const st = L.boxStatus(b, data.transactions);
      const act = action => guard(() => execute({ action, name: b.name.toLowerCase() }));
      return el('li', {},
        el('div', { class: 'row' }, el('strong', {}, b.name), el('span', {}, `${fmt(Number(b.amount_minor))} ${b.frequency}`),
          delButton(`Delete box hand ${b.name}`, `Delete "${b.name}"? Past payments stay in your history.`, 'boxes', b.id)),
        bar(st.paid / b.members),
        el('small', {}, `Paid ${st.paid} of ${b.members}${st.nextDue ? ` · next due ${niceDate(st.nextDue)}` : ' · finished'}`), el('br'),
        el('small', {}, st.drawn ? `Draw of ${fmt(st.pot)} received` : `Your draw: ${fmt(st.pot)} on ${niceDate(st.drawDate)}`),
        el('div', { class: 'buttons' },
          st.nextDue ? button('Record payment', () => act('boxpay')) : null,
          st.drawn ? null : button('I got my draw', () => act('boxget'))));
    }) : [empty('No box hand yet. Add one below.')]));

    renderReport();
  }

  function showTab(name) {
    document.querySelectorAll('[data-tab]').forEach(b => b.setAttribute('aria-pressed', b.dataset.tab === name));
    document.querySelectorAll('[data-panel]').forEach(p => { p.hidden = p.dataset.panel !== name; });
    window.scrollTo(0, 0);
  }

  function setupVoice() {
    const Speech = window.SpeechRecognition || window.webkitSpeechRecognition;
    if (!Speech) return;
    const mic = $('mic');
    mic.hidden = false;
    let rec = null;
    mic.addEventListener('click', () => {
      if (rec) return rec.stop();
      rec = new Speech();
      rec.lang = 'en-US';
      rec.onresult = e => { $('command').value = e.results[0][0].transcript; preview(); say('Check it, then press Go.'); };
      rec.onerror = e => say(e.error === 'not-allowed' ? 'Allow the microphone to use voice.' : 'I did not catch that. Try again.', 'warn');
      rec.onend = () => { rec = null; mic.classList.remove('live'); };
      mic.classList.add('live');
      rec.start();
    });
  }

  function exportCsv(from = '', to = '9999') {
    // A leading quote stops spreadsheet apps treating a note as a formula
    const cell = v => `"${String(v ?? '').replace(/^(?=[=+\-@])/, "'").replace(/"/g, '""')}"`;
    const rows = [['date', 'type', 'amount_gyd', 'original_amount', 'original_currency', 'category', 'note', 'goal', 'wallet', 'to_wallet', 'person']];
    for (const t of data.transactions.filter(t => t.occurred_on >= from && t.occurred_on <= to)) rows.push([t.occurred_on, t.kind, t.amount_minor / 100, t.orig_amount, t.orig_currency, t.category, t.note,
      (data.goals.find(g => g.id === t.goal_id) || {}).name, t.wallet, t.to_wallet, t.person]);
    download(from ? `report-${from}-to-${to}.csv` : `money-${today()}.csv`, rows.map(r => r.map(cell).join(',')).join('\n'), 'text/csv');
  }

  // ---------- start ----------
  function wire() {
    document.querySelectorAll('[data-tab]').forEach(b => b.addEventListener('click', () => showTab(b.dataset.tab)));
    document.querySelectorAll('[data-period]').forEach(b => b.addEventListener('click', () => {
      period = b.dataset.period;
      offset = 0;
      document.querySelectorAll('[data-period]').forEach(x => x.setAttribute('aria-pressed', x === b));
      if (period === 'custom' && !$('from').value) { $('from').value = today().slice(0, 8) + '01'; $('to').value = today(); }
      renderReport();
    }));
    $('period-prev').addEventListener('click', () => { offset--; renderReport(); });
    $('period-next').addEventListener('click', () => { offset = Math.min(0, offset + 1); renderReport(); });
    $('from').addEventListener('change', renderReport);
    $('to').addEventListener('change', renderReport);
    $('search').addEventListener('input', () => { shown = 30; renderHistory(); });
    $('search-form').addEventListener('submit', e => { e.preventDefault(); $('search').blur(); });
    $('quick-edit').addEventListener('click', () => $('quick-dialog').showModal());
    $('quick-close').addEventListener('click', () => $('quick-dialog').close());
    $('quick-form').addEventListener('submit', e => {
      e.preventDefault();
      const f = e.target, name = f.what.value.trim(), amount = Number(f.amount.value);
      if (!name || !(amount > 0) || amount > 1e11) return;
      if (settings().quick.length >= 12) return say('You can have up to 12 buttons. Remove one first.', 'warn');
      saveQuick([...settings().quick, { id: uid(), name, amount, currency: f.currency.value }]).then(() => { f.reset(); f.what.focus(); });
    });
    $('budget-edit').addEventListener('click', openBudgets);
    $('budget-cancel').addEventListener('click', () => $('budget-dialog').close());
    $('budget-form').addEventListener('submit', e => {
      e.preventDefault();
      const budgets = {};
      for (const c of L.EXPENSE_CATEGORIES) { const v = Number(e.target.elements[c].value); if (v > 0 && v <= 1e11) budgets[c] = v; }
      guard(async () => {
        await store.saveSettings({ ...settings(), budgets });
        $('budget-dialog').close();
        await refresh();
        say('Budgets saved.');
      });
    });
    $('box-form').addEventListener('submit', e => {
      e.preventDefault();
      const f = e.target;
      const members = Number(f.members.value), myTurn = Number(f.myTurn.value), paidBefore = Number(f.paidBefore.value) || 0;
      if (myTurn > members) return say('Your turn cannot be higher than the number of hands.', 'warn');
      if (paidBefore > members) return say('Payments already made cannot be more than the number of hands.', 'warn');
      guard(async () => {
        const row = {
          id: uid(), name: f.boxName.value.trim(), amount_minor: Math.round(Number(f.amount.value) * 100), frequency: f.frequency.value,
          members, my_turn: myTurn, start_date: f.start.value, paid_before: paidBefore, drawn_before: f.drawn.checked, created_at: new Date().toISOString()
        };
        await store.insert('boxes', [row]);
        undoStack.push(() => store.remove('boxes', row.id));
        f.reset();
        await refresh();
        say(`Box hand "${row.name}" added.`, 'ok', true);
      });
    });
    setupVoice();
    $('edit-form').addEventListener('submit', e => { e.preventDefault(); saveEdit(); });
    $('edit-cancel').addEventListener('click', () => $('edit-dialog').close());
    $('setup-open').addEventListener('click', openSetup);
    $('setup-skip').addEventListener('click', closeSetup);
    $('setup-back').addEventListener('click', () => showStep(step - 1));
    $('setup-form').addEventListener('submit', e => {
      e.preventDefault();
      const count = showStep(step);
      if (step < count - 1) showStep(step + 1); else finishSetup();
    });
    $('backup').addEventListener('click', backup);
    $('restore-file').addEventListener('change', e => pickBackup(e.target.files[0]));
    $('restore-go').addEventListener('click', restore);
    const amount = v => Math.min(1e13, Math.max(0, Math.round((Number(v) || 0) * 100)));
    $('pace').addEventListener('input', e => { paceOverride = e.target.value === '' ? null : amount(e.target.value); renderForecast(summary()); });
    $('extra').addEventListener('input', e => { extraMinor = amount(e.target.value); renderForecast(summary()); });
    $('target-form').addEventListener('submit', e => {
      e.preventDefault();
      const minor = amount(e.target.amount.value);
      guard(async () => {
        await setTarget(minor);
        document.activeElement.blur();
        await refresh();
        say(minor ? `Monthly savings target set to ${fmt(minor)}.` : 'Monthly target removed.');
      });
    });
    $('command-form').addEventListener('submit', async e => {
      e.preventDefault();
      const input = $('command');
      if (await run(input.value)) { input.value = ''; preview(); }
    });
    $('command').addEventListener('input', preview);
    document.querySelectorAll('[data-fill]').forEach(b => b.addEventListener('click', () => {
      $('command').value = b.dataset.fill;
      $('command').focus();
      preview();
    }));
    $('settings-form').addEventListener('submit', e => {
      e.preventDefault();
      const f = e.target;
      const num = v => Math.max(0, Number(v) || 0);
      guard(async () => {
        await store.saveSettings({ ...settings(),
          defaultCurrency: f.defaultCurrency.value, manualRate: num(f.manualRate.value), monthlyLimit: num(f.monthlyLimit.value),
          autoPercent: Math.min(100, num(f.autoPercent.value)), autoGoal: f.autoGoal.value, defaultWallet: f.defaultWallet.value
        });
        document.activeElement.blur();
        await refresh();
        say('Settings saved.');
      });
    });
    $('export').addEventListener('click', () => exportCsv());
    $('report-csv').addEventListener('click', () => { const r = periodRange(); exportCsv(r.from, r.to); });
    $('more').addEventListener('click', () => { shown += 50; render(); });
    $('signout').addEventListener('click', async () => { await client.auth.signOut(); location.reload(); });
    // Catch up recurring entries when the app is reopened on a later day
    document.addEventListener('visibilitychange', () => {
      if (!document.hidden && data) guard(async () => { await refresh(); await postRecurring(); });
    });
  }

  async function open(chosen) {
    store = chosen;
    await loadRate();
    await refresh();
    $('auth').hidden = true;
    $('app').hidden = false;
    $('signout').hidden = store.mode !== 'cloud';
    $('local-note').hidden = store.mode !== 'local';
    const posted = await postRecurring();
    if (!offered && !settings().setupDone && !data.transactions.length && !data.goals.length && !data.recurring.length) { offered = true; openSetup(); }
    if (posted) say(`${posted} recurring ${posted === 1 ? 'entry' : 'entries'} recorded.`);
  }

  const loadScript = src => new Promise((ok, no) => document.head.append(el('script', { src, onload: ok, onerror: () => no(new Error('Could not load ' + src)) })));

  async function startCloud(cfg) {
    await loadScript('https://cdn.jsdelivr.net/npm/@supabase/supabase-js@2/dist/umd/supabase.js');
    client = window.supabase.createClient(cfg.url, cfg.key);
    const note = msg => { $('auth-msg').textContent = msg; };
    const form = $('auth-form');
    const site = location.origin + location.pathname;
    let opened = false, recovering = false;

    const enter = session => {
      if (opened || recovering || !session) return;
      opened = true;
      open(window.Stores.CloudStore(client, session.user.id)).catch(e => {
        opened = false;
        $('auth').hidden = false;
        note(`Could not load your data: ${e.message}. Did you run supabase/schema.sql?`);
      });
    };

    client.auth.onAuthStateChange((event, session) => setTimeout(async () => {
      if (event === 'PASSWORD_RECOVERY') {
        recovering = true;
        const password = prompt('Type a new password (at least 8 characters)');
        if (password) {
          const { error } = await client.auth.updateUser({ password });
          if (error) alert(error.message);
        }
        recovering = false;
      }
      enter(session);
    }, 0));

    form.addEventListener('submit', async e => {
      e.preventDefault();
      const creds = { email: form.email.value.trim(), password: form.password.value };
      const signup = e.submitter && e.submitter.value === 'signup';
      note('Working…');
      const { data: res, error } = signup
        ? await client.auth.signUp({ ...creds, options: { emailRedirectTo: site } })
        : await client.auth.signInWithPassword(creds);
      if (error) note(error.message);
      else if (signup && !res.session) note('Check your email and tap the confirmation link, then sign in.');
      else note('');
    });
    $('forgot').addEventListener('click', async () => {
      if (!form.email.value) return note('Type your email first.');
      const { error } = await client.auth.resetPasswordForEmail(form.email.value.trim(), { redirectTo: site });
      note(error ? error.message : 'Password reset email sent.');
    });

    const { data: { session } } = await client.auth.getSession();
    if (session) enter(session);
    else $('auth').hidden = false;
  }

  (async function start() {
    wire();
    await window.PinLock.ready;
    $('today').textContent = new Date().toLocaleDateString('en-GB', { weekday: 'short', day: 'numeric', month: 'short' });
    const cfg = window.APP_CONFIG || {};
    try {
      if (cfg.url && cfg.key) await startCloud(cfg);
      else await open(window.Stores.LocalStore());
    } catch (e) {
      $('auth').hidden = false;
      $('auth-msg').textContent = e.message;
    }
    if ('serviceWorker' in navigator && location.protocol === 'https:') navigator.serviceWorker.register('sw.js');
  })();
})();

