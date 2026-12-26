// Pure logic: command parsing, dates and money math. No DOM, no network.
(function (root) {
  'use strict';

  const MONTHS = ['january','february','march','april','may','june','july','august','september','october','november','december'];
  const DAYS = ['sunday','monday','tuesday','wednesday','thursday','friday','saturday'];

  // ---------- dates (YYYY-MM-DD strings) ----------
  const pad = n => String(n).padStart(2, '0');
  const iso = (y, m, d) => `${y}-${pad(m)}-${pad(d)}`;
  const parts = s => s.split('-').map(Number);
  const daysIn = (y, m) => new Date(Date.UTC(y, m, 0)).getUTCDate();
  const todayLocal = (d = new Date()) => iso(d.getFullYear(), d.getMonth() + 1, d.getDate());
  function addDays(s, n) {
    const [y, m, d] = parts(s);
    const x = new Date(Date.UTC(y, m - 1, d + n));
    return iso(x.getUTCFullYear(), x.getUTCMonth() + 1, x.getUTCDate());
  }
  function addMonth(s, anchorDay) {
    let [y, m] = parts(s);
    if (++m > 12) { m = 1; y++; }
    return iso(y, m, Math.min(anchorDay, daysIn(y, m)));
  }
  const weekday = s => { const [y, m, d] = parts(s); return new Date(Date.UTC(y, m - 1, d)).getUTCDay(); };
  const validDate = (y, m, d) => m >= 1 && m <= 12 && d >= 1 && d <= daysIn(y, m);
  const monthIndex = w => MONTHS.findIndex(n => n === w || n.slice(0, 3) === w || (w === 'sept' && n === 'september')) + 1;

  // Next (dir=1) or most recent (dir=-1) date with this day of the month.
  function dayOfMonth(today, day, dir) {
    let [y, m] = parts(today);
    let c = iso(y, m, Math.min(day, daysIn(y, m)));
    if ((dir > 0 && c < today) || (dir < 0 && c > today)) {
      m += dir;
      if (m > 12) { m = 1; y++; }
      if (m < 1) { m = 12; y--; }
      c = iso(y, m, Math.min(day, daysIn(y, m)));
    }
    return c;
  }

  // ---------- parsing ----------
  const AMOUNT = /(?<![a-z0-9.,])(?:(usd|gyd)\s*|(us\$|gy\$|g\$|\$)\s*)?(\d{1,3}(?:,\d{3})+|\d+)(\.\d+)?\s*([km](?![a-z]))?(?:\s*(usd|us dollars?|us(?![a-z$])|gyd|gy(?![a-z$])|dollars?(?![a-z])))?(?![a-z0-9%])/g;

  function findAmounts(text, defaultCurrency) {
    const out = [];
    for (const m of text.matchAll(AMOUNT)) {
      const [raw, pre, sym, int, dec, mult, post] = m;
      let value = parseFloat(int.replace(/,/g, '') + (dec || ''));
      if (mult === 'k') value *= 1e3;
      if (mult === 'm') value *= 1e6;
      const tag = `${pre || ''} ${sym || ''} ${post || ''}`;
      const currency = /\bus|usd/.test(tag) ? 'USD' : /gy|g\$/.test(tag) ? 'GYD' : defaultCurrency;
      out.push({ value, currency, raw, index: m.index });
    }
    return out;
  }

  const CATEGORIES = {
    Food: /\b(food|lunch|dinner|breakfast|snack|grocer\w*|market|restaurant|kfc|pizza|drink|coffee|chicken|rice)\b/,
    Transport: /\b(taxi|bus|fuel|gas|gasoline|diesel|transport|car|minibus|boat|speedboat|fare|uber)\b/,
    Bills: /\b(bill|bills|light|gpl|water|gwi|internet|gtt|digicel|phone|data|credit|electric\w*|subscription|netflix)\b/,
    Housing: /\b(rent|mortgage|house|repair)\b/,
    Health: /\b(doctor|medicine|pharmacy|drug|hospital|clinic|gym)\b/,
    Family: /\b(mom|mum|dad|family|kids?|school|gift for)\b/,
    Shopping: /\b(clothes|shoes|shopping|shirt|hair|barber)\b/,
    Fun: /\b(movie|party|game|fun|outing|bar|trip|lime|liming)\b/
  };
  const EXPENSE_CATEGORIES = [...Object.keys(CATEGORIES), 'Other'];
  const INCOME_CATEGORIES = {
    Salary: /\b(salary|pay ?check|wage\w*|work|job)\b/,
    Business: /\b(business|sale|sold|client|freelance|hustle)\b/,
    Gift: /\b(gift|present|remittance|western union|moneygram)\b/
  };
  function categorize(note, kind) {
    const table = kind === 'add' ? INCOME_CATEGORIES : CATEGORIES;
    for (const [name, re] of Object.entries(table)) if (re.test(note)) return name;
    return 'Other';
  }

  const WALLETS = { cash: 'Cash', bank: 'Bank', mmg: 'Mobile money' };
  const walletKey = w => (w === 'mobile money' ? 'mmg' : w);

  // "two thousand" -> "2000", for voice entry
  const ONES = 'zero one two three four five six seven eight nine ten eleven twelve thirteen fourteen fifteen sixteen seventeen eighteen nineteen'.split(' ');
  const TENS = 'twenty thirty forty fifty sixty seventy eighty ninety'.split(' ');
  const WORD = `(?:${[...ONES, ...TENS, 'hundred', 'thousand', 'million'].join('|')})`;
  const SCALE = { thousand: 1e3, million: 1e6 };
  function wordsToNumbers(text) {
    text = text.replace(/(\d+(?:\.\d+)?) (thousand|million)\b/g, (_, n, s) => String(Math.round(n * SCALE[s])));
    const hasDigits = /\d/.test(text);
    return text.replace(new RegExp(`\\b${WORD}(?:(?:[ -]| and )${WORD})*\\b`, 'g'), run => {
      // beside real digits, "one shirt" stays a word
      if (hasDigits && !/hundred|thousand|million/.test(run)) return run;
      let total = 0, part = 0;
      for (const w of run.split(/[ -]/)) {
        if (ONES.includes(w)) part += ONES.indexOf(w);
        else if (TENS.includes(w)) part += (TENS.indexOf(w) + 2) * 10;
        else if (w === 'hundred') part = (part || 1) * 100;
        else if (SCALE[w]) { total += (part || 1) * SCALE[w]; part = 0; }
      }
      return String(total + part);
    });
  }

  function extractWallets(text) {
    const found = {};
    const re = /\b(from|to|into|in|with|by|using|via)\s+(?:my\s+|the\s+)?(cash|bank|mmg|mobile money)\b(?!\s*(?:charge|fee))/g;
    text = text.replace(re, (_, prep, w) => {
      found[prep === 'from' ? 'from' : prep === 'to' || prep === 'into' ? 'to' : 'any'] = walletKey(w);
      return ' ';
    });
    const tail = text.trim().match(/\s(cash|mmg|mobile money)$/);
    if (tail) { found.any = walletKey(tail[1]); text = text.trim().slice(0, -tail[0].length); }
    return { found, text };
  }

  const VERBS = [
    ['move', /^(?:move|moved|transfer|transferred)\b/],
    ['bill', /^(?:bill|remind(?: me)?(?: to pay)?)\b/],
    ['repay', /^(?:repay|repaid|(?:pay|paid) back)\b/],
    ['repay', /^(?:pay|paid)(?= (?:[a-z']+ back|[\d,.]+k? back to)\b)/],
    ['collect', /^(?:collect|collected|got back|received back)\b/],
    ['lend', /^(?:lend|lent|loan|loaned)\b/],
    ['borrow', /^(?:borrow|borrowed)\b/],
    ['afford', /^(?:can i (?:afford|spend|buy)|afford)\b/],
    ['mtarget', /^(?:set (?:a |my )?)?(?:monthly (?:savings? )?(?:target|goal))\b/],
    ['goal', /^(?:set (?:a |an |my )?)?(?:new )?(?:savings? )?(?:goal|target)\b/],
    ['limit', /^(?:set (?:a |my )?)?(?:monthly )?(?:spending )?(?:limit|budget)\b/],
    ['save', /^(?:save|saved|put aside|stash)\b/],
    ['withdraw', /^(?:withdraw|unsave)\b/],
    ['take', /^(?:take out|take|took)\b/],
    ['spend', /^(?:spend|spent|pay|paid|buy|bought|remove|minus|subtract|used|use|-)(?![a-z])/],
    ['add', /^(?:add|added|got|get|received|receive|earned|earn|income|deposit|plus|\+)(?![a-z])/],
    ['salary', /^(?=(?:my )?(?:salary|wages?|pay ?check)\b)/]
  ];

  function extractDate(text, today, dir) {
    let date = null;
    const take = (re, fn) => {
      if (date) return;
      const m = text.match(re);
      if (!m) return;
      const d = fn(m);
      if (d) { date = d; text = text.replace(m[0], ' '); }
    };
    take(/\b(?:(?:on|from|starting)\s+)?(\d{4})-(\d{1,2})-(\d{1,2})\b/, m => validDate(+m[1], +m[2], +m[3]) ? iso(+m[1], +m[2], +m[3]) : null);
    take(/\byesterday\b/, () => addDays(today, -1));
    take(/\btomorrow\b/, () => addDays(today, 1));
    take(/\btoday\b/, () => today);
    take(/\b(?:(?:on|from|starting)\s+)?(?:the\s+)?(\d{1,2})(?:st|nd|rd|th)\b/, m => +m[1] >= 1 && +m[1] <= 31 ? dayOfMonth(today, +m[1], dir) : null);
    take(new RegExp(`\\b(?:(?:on|from|starting|last|next)\\s+)?(${DAYS.join('|')})\\b`), m => {
      const diff = (DAYS.indexOf(m[1]) - weekday(today) + 7) % 7;
      return addDays(today, dir > 0 ? diff : diff === 0 ? 0 : diff - 7);
    });
    return { date, text };
  }

  function extractDeadline(text, today) {
    let m = text.match(/\bby\s+(\d{4}-\d{2}-\d{2})\b/);
    if (m && validDate(...parts(m[1]))) return { deadline: m[1], text: text.replace(m[0], ' ') };
    const names = '(january|february|march|april|may|june|july|august|september|october|november|december|jan|feb|mar|apr|jun|jul|aug|sept|sep|oct|nov|dec)';
    m = text.match(new RegExp(`\\bby\\s+(?:(\\d{1,2})(?:st|nd|rd|th)?\\s+)?${names}(?:\\s+(\\d{1,2})(?:st|nd|rd|th)?(?![\\d,]))?(?:,?\\s+(20\\d\\d))?(?![a-z])`));
    if (!m) return { deadline: null, text };
    const month = monthIndex(m[2]);
    const day = +(m[1] || m[3] || 0);
    let year = m[4] ? +m[4] : parts(today)[0];
    const build = () => iso(year, month, day ? Math.min(day, daysIn(year, month)) : daysIn(year, month));
    if (!m[4] && build() < today) year++;
    return { deadline: build(), text: text.replace(m[0], ' ') };
  }

  const cleanName = s => s
    .replace(/\s+/g, ' ').trim()
    .replace(/^(?:(?:on|for|from|to|of|as|in|into|towards?|a|an|the|my)\b\s*)+/, '')
    .replace(/(?:\s*\b(?:on|for|from|to|of|by|as))+$/, '')
    .trim();

  function parse(input, opts = {}) {
    const today = opts.today || todayLocal();
    const def = opts.defaultCurrency || 'GYD';
    let text = String(input || '').toLowerCase().trim().replace(/\s+/g, ' ').replace(/[?!.]+$/, '');
    if (!text) return { action: 'empty' };
    text = wordsToNumbers(text);
    let box = text.match(/^(?:(?:i )?(?:paid|pay) (?:my |the )?box(?: ?hand)?|box(?: ?hand)? paid)(?: (.+))?$/);
    if (box) return { action: 'boxpay', name: box[1] || '' };
    box = text.match(/^(?:(?:i )?(?:got|received|collected) (?:my |the )?box(?: ?hand)?(?: draw)?|box(?: ?hand)? (?:draw|received))(?: (.+))?$/);
    if (box) return { action: 'boxget', name: box[1] || '' };
    if (/^undo( last)?$/.test(text)) return { action: 'undo' };
    if (/^(balance|how much (do i have|money)( left)?)$/.test(text)) return { action: 'balance' };
    if (/^(how much (did|have)\b|how much .*\b(spent|spend|earned|paid)\b|what did i\b|search\b|find\b|show me\b)/.test(text)) return { action: 'ask', query: text };
    text = text.replace(/^i\s+(?:just\s+)?/, '');

    let action = null;
    const paidMe = text.match(/^([a-z][a-z' -]*?) (?:paid|gave|sent|returned) me(?: back)?\b/);
    if (paidMe && !/^(add|spend|got|received)\b/.test(paidMe[1])) {
      action = 'paidme';
      text = `${text.slice(paidMe[0].length)} from ${paidMe[1]}`.trim();
    }
    if (!action) for (const [name, re] of VERBS) {
      const m = text.match(re);
      if (m) { action = name; text = text.slice(m[0].length).trim(); break; }
    }
    if (!action) return { action: 'error', message: 'Start with spend, add, save or goal. Example: spend 2000 lunch' };
    if (action === 'salary') action = 'add';

    const isBill = action === 'bill';
    if (isBill) { action = 'spend'; text = text.replace(/\bdue\b/, ' '); }
    let wallets = {};
    if (action !== 'goal' && action !== 'limit' && action !== 'mtarget') ({ found: wallets, text } = extractWallets(text));
    const DEBT = ['lend', 'borrow', 'repay', 'collect', 'paidme'];
    let frequency = null;
    if (action === 'spend' || action === 'add') {
      const FREQ = [
        ['biweekly', /\b(?:every (?:2|two) weeks|bi-?weekly|fortnightly|every fortnight)\b/],
        ['weekly', /\b(?:every week|weekly|a week|per week|each week)\b/],
        ['monthly', /\b(?:every month|monthly|a month|per month|each month)\b/]
      ];
      for (const [f, re] of FREQ) if (re.test(text)) { frequency = f; text = text.replace(re, ' '); break; }
      if (!frequency) {
        const m = text.match(new RegExp(`\\bevery (${DAYS.join('|')})\\b`));
        if (m) { frequency = 'weekly'; text = text.replace('every ', 'on '); }
      }
    }

    if (isBill && !frequency) frequency = 'monthly';
    let deadline = null, date = null;
    if (action === 'goal') ({ deadline, text } = extractDeadline(text, today));
    else if (action === 'spend' || action === 'add' || DEBT.includes(action)) ({ date, text } = extractDate(text, today, frequency ? 1 : -1));
    if (date && !frequency && date > today) return { action: 'error', message: 'That date is in the future. Use "every month" or "every week" for planned money.' };

    const amounts = findAmounts(text, def);
    if (!amounts.length) return { action: 'error', message: 'How much? Include a number, like 2000, 3k or 40 usd.' };
    const amt = action === 'goal' ? amounts.reduce((a, b) => (b.value > a.value ? b : a)) : amounts[0];
    if (!(amt.value > 0) || amt.value > 1e11) return { action: 'error', message: 'Enter an amount above zero (and below 100 billion).' };

    let note = cleanName(text.slice(0, amt.index) + ' ' + text.slice(amt.index + amt.raw.length));

    const base = { action, amount: amt.value, currency: amt.currency };
    const wallet = wallets.any || (action === 'add' || action === 'collect' || action === 'borrow' || action === 'paidme' ? wallets.to : wallets.from) || wallets.to || wallets.from || null;

    // Money moving between your own wallets
    const taking = action === 'take' || action === 'withdraw';
    const twoWallets = wallets.from && wallets.to;
    if (action === 'move' || (taking && wallets.from) || (action === 'add' && twoWallets)) {
      const from = wallets.from || wallets.any;
      const to = wallets.to || (taking ? 'cash' : wallets.from ? wallets.any : null);
      if (!from || !to || from === to) return { action: 'error', message: 'Say both wallets. Example: move 5000 from bank to cash' };
      return { ...base, action: 'move', from, to };
    }
    if (action === 'take') base.action = action = /\bfrom\b/.test(text) ? 'withdraw' : 'spend';

    if (DEBT.includes(action)) {
      const person = cleanName(note.replace(/\b(?:back|me)\b/g, ' '));
      if (!person) return { action: 'error', message: 'Who? Example: lend 5000 to John' };
      return { ...base, person, wallet, date: date || today };
    }
    if (action === 'save' || action === 'withdraw') {
      note = cleanName(note.replace(/\bsavings?\b/g, ' '));
      return { ...base, goalName: note };
    }
    if (action === 'goal') {
      if (!note) return { action: 'error', message: 'Name the goal. Example: goal laptop 150000 by june' };
      return { ...base, goalName: note, deadline };
    }
    if (action === 'limit') {
      const category = EXPENSE_CATEGORIES.find(c => new RegExp(`\\b${c.toLowerCase()}\\b`).test(note));
      return category ? { ...base, action: 'budget', category } : base;
    }
    if (action === 'mtarget') return base;
    if (action === 'afford') return { ...base, note };
    if (/\bbox ?hand\b/.test(note) && !frequency) return { action: action === 'add' ? 'boxget' : 'boxpay', name: '' };

    const category = isBill ? 'Bills' : categorize(note, action);
    if (frequency) return { action: 'recurring', kind: action, auto: !isBill, amount: amt.value, currency: amt.currency, note, category, frequency, wallet, startDate: date || today };
    return { ...base, note, category, wallet, date: date || today };
  }

  // ---------- money ----------
  // Everything is stored as whole GYD cents.
  const toMinor = (amount, currency, rate) => Math.round(amount * (currency === 'USD' ? rate : 1) * 100);

  // How each entry type changes your available money.
  const FLOW = { add: 1, spend: -1, save: -1, withdraw: 1, move: 0, lend: -1, collect: 1, borrow: 1, repay: -1, box_pay: -1, box_get: 1, open: 1 };

  function summarize(transactions, today) {
    const month = today.slice(0, 7);
    const s = { available: 0, saved: 0, monthIn: 0, monthOut: 0, goals: {}, categories: {}, wallets: { cash: 0, bank: 0, mmg: 0 }, people: {} };
    for (const t of transactions) {
      const a = Number(t.amount_minor);
      const thisMonth = t.occurred_on.slice(0, 7) === month;
      const wallet = t.wallet || 'cash';
      s.available += FLOW[t.kind] * a;
      // Savings are set aside, not moved, so they stay in their wallet
      if (t.kind === 'move') { s.wallets[wallet] -= a; s.wallets[t.to_wallet] += a; }
      else if (t.kind !== 'save' && t.kind !== 'withdraw') s.wallets[wallet] += FLOW[t.kind] * a;

      if (t.kind === 'add' && thisMonth) s.monthIn += a;
      if (t.kind === 'spend' && thisMonth) {
        s.monthOut += a;
        const c = t.category || 'Other';
        s.categories[c] = (s.categories[c] || 0) + a;
      }
      if (t.kind === 'save' || t.kind === 'withdraw') {
        const v = t.kind === 'save' ? a : -a;
        s.saved += v;
        s.goals[t.goal_id] = (s.goals[t.goal_id] || 0) + v;
      }
      if (t.person) {
        const p = (s.people[t.person] = s.people[t.person] || { owesMe: 0, iOwe: 0 });
        if (t.kind === 'lend') p.owesMe += a;
        if (t.kind === 'collect') p.owesMe -= a;
        if (t.kind === 'borrow') p.iOwe += a;
        if (t.kind === 'repay') p.iOwe -= a;
      }
    }
    return s;
  }

  function report(transactions, month) {
    const r = { income: 0, spent: 0, saved: 0, box: 0, categories: {} };
    for (const t of transactions) {
      if (t.occurred_on.slice(0, 7) !== month) continue;
      const a = Number(t.amount_minor);
      if (t.kind === 'add') r.income += a;
      if (t.kind === 'spend') { r.spent += a; const c = t.category || 'Other'; r.categories[c] = (r.categories[c] || 0) + a; }
      if (t.kind === 'save') r.saved += a;
      if (t.kind === 'withdraw') r.saved -= a;
      if (t.kind === 'box_pay') r.box += a;
    }
    return r;
  }

  // Days in a row without everyday spending. Bills and automatic payments do not break it.
  function streak(transactions, today) {
    if (!transactions.length) return { current: 0, best: 0 };
    const spent = new Set(transactions.filter(t => t.kind === 'spend' && !t.is_bill && !t.recurring_id).map(t => t.occurred_on));
    let day = transactions.reduce((min, t) => (t.occurred_on < min ? t.occurred_on : min), today);
    let current = 0, best = 0;
    for (; day <= today; day = addDays(day, 1)) {
      current = spent.has(day) ? 0 : current + 1;
      best = Math.max(best, current);
    }
    return { current, best };
  }

  function boxStatus(box, transactions) {
    const mine = transactions.filter(t => t.box_id === box.id);
    const paid = box.paid_before + mine.filter(t => t.kind === 'box_pay').length;
    const dates = [box.start_date];
    while (dates.length < box.members) dates.push(nextDate(dates[dates.length - 1], box.frequency, Number(box.start_date.slice(8))));
    return {
      paid, nextDue: paid < box.members ? dates[paid] : null, drawDate: dates[box.my_turn - 1],
      drawn: box.drawn_before || mine.some(t => t.kind === 'box_get'), pot: Number(box.amount_minor) * box.members
    };
  }

  // A calendar file gives phone reminders even when the app is closed.
  function calendarFile(rule) {
    const day = rule.next_date.replace(/-/g, '');
    const repeat = rule.frequency === 'weekly' ? 'FREQ=WEEKLY'
      : rule.frequency === 'biweekly' ? 'FREQ=WEEKLY;INTERVAL=2'
      : rule.anchor_day > 28 // the 29th-31st fall back to the last day of short months
        ? `FREQ=MONTHLY;BYMONTHDAY=${Array.from({ length: rule.anchor_day - 27 }, (_, i) => 28 + i).join(',')};BYSETPOS=-1`
        : `FREQ=MONTHLY;BYMONTHDAY=${rule.anchor_day}`;
    const title = `Pay ${rule.note || 'bill'}: ${rule.currency} ${rule.amount}`.replace(/[\\;,]/g, '\\$&').replace(/[\r\n]+/g, ' ');
    return ['BEGIN:VCALENDAR', 'VERSION:2.0', 'PRODID:-//Penny Bank//EN', 'BEGIN:VEVENT', `UID:${rule.id}@pennybank`,
      `DTSTAMP:${day}T000000Z`, `DTSTART;VALUE=DATE:${day}`, `RRULE:${repeat}`, `SUMMARY:${title}`,
      'BEGIN:VALARM', 'ACTION:DISPLAY', `DESCRIPTION:${title}`, 'TRIGGER:-PT15H', 'END:VALARM', 'END:VEVENT', 'END:VCALENDAR', ''].join('\r\n');
  }

  // ---------- saving over time ----------
  const prevMonth = m => { const [y, n] = parts(m); return n === 1 ? `${y - 1}-12` : `${y}-${pad(n - 1)}`; };

  // Net money put into goals, per month
  function savedByMonth(transactions) {
    const out = {};
    for (const t of transactions) {
      if (t.kind !== 'save' && t.kind !== 'withdraw') continue;
      const m = t.occurred_on.slice(0, 7);
      out[m] = (out[m] || 0) + (t.kind === 'save' ? 1 : -1) * Number(t.amount_minor);
    }
    return out;
  }

  // targets = { '2026-12': minor }: each applies from that month until the next change
  function targetFor(targets, month) {
    const key = Object.keys(targets || {}).filter(k => k <= month).sort().pop();
    return key ? targets[key] : 0;
  }

  function targetStreak(transactions, targets, today) {
    const saved = savedByMonth(transactions);
    const hit = m => targetFor(targets, m) > 0 && (saved[m] || 0) >= targetFor(targets, m);
    let month = today.slice(0, 7), count = 0;
    if (!hit(month)) month = prevMonth(month); // this month is still open
    while (hit(month)) { count++; month = prevMonth(month); }
    return count;
  }

  // Average of the last three finished months; this month so far if there are none
  function savingPace(transactions, today) {
    const saved = savedByMonth(transactions), now = today.slice(0, 7);
    const first = Object.keys(saved).sort()[0];
    const done = [];
    if (first) for (let m = prevMonth(now); m >= first && done.length < 3; m = prevMonth(m)) done.push(saved[m] || 0);
    const value = done.length ? done.reduce((a, b) => a + b, 0) / done.length : saved[now] || 0;
    return { value: Math.max(0, Math.round(value)), months: done.length };
  }

  const monthsToReach = (remaining, pace) => (remaining <= 0 ? 0 : pace > 0 ? Math.ceil(remaining / pace) : null);
  const PER_YEAR = { weekly: 52, biweekly: 26, monthly: 12 };
  const yearlyCost = (rule, rate) => toMinor(Number(rule.amount), rule.currency, rate) * PER_YEAR[rule.frequency];

  const daysBetween = (a, b) => Math.round((Date.parse(b) - Date.parse(a)) / 864e5);

  // The first payday after today: your setting, else your next recurring income, else the 1st
  function nextPayday(payday, rules, today) {
    const roll = (date, frequency, anchor) => { while (date <= today) date = nextDate(date, frequency, anchor); return date; };
    if (payday && payday.next) return { date: roll(payday.next, payday.frequency, payday.anchor), source: 'payday' };
    const pay = rules.filter(r => r.kind === 'add').map(r => roll(r.next_date, r.frequency, r.anchor_day)).sort()[0];
    if (pay) return { date: pay, source: 'income' };
    return { date: addMonth(today.slice(0, 8) + '01', 1), source: 'month' };
  }

  // What is left per day after bills, box hand and savings still owed before payday
  function safeToSpend({ available, rules, boxes, transactions, targets, payday, rate, today }) {
    const pay = nextPayday(payday, rules, today);
    let bills = 0, box = 0;
    for (const r of rules) {
      if (r.kind !== 'spend') continue;
      for (let d = r.next_date, i = 0; d < pay.date && i < 120; d = nextDate(d, r.frequency, r.anchor_day), i++) bills += toMinor(Number(r.amount), r.currency, rate);
    }
    for (const b of boxes) {
      let due = b.start_date;
      const paid = boxStatus(b, transactions).paid;
      for (let i = 0; i < b.members; i++, due = nextDate(due, b.frequency, Number(b.start_date.slice(8)))) {
        if (i >= paid && due < pay.date) box += Number(b.amount_minor);
      }
    }
    const month = today.slice(0, 7);
    const savings = Math.max(0, targetFor(targets, month) - (savedByMonth(transactions)[month] || 0));
    const left = available - bills - box - savings;
    const days = Math.max(1, daysBetween(today, pay.date));
    return { left, perDay: Math.max(0, Math.floor(left / days)), days, date: pay.date, source: pay.source, bills, box, savings };
  }

  // Rebuild a backup file field by field, rejecting anything that could break the app
  function checkBackup(input) {
    const bad = () => { throw new Error('That is not a Penny Bank backup, or the file is damaged.'); };
    const need = ok => ok || bad();
    need(input && input.app === 'penny-bank');
    const id = v => (typeof v === 'string' && /^[\w-]{1,64}$/.test(v) ? v : bad());
    const link = v => (v == null ? null : id(v));
    const text = v => (typeof v === 'string' ? v.slice(0, 200) : '');
    const date = v => (typeof v === 'string' && /^(19|20)\d\d-\d\d-\d\d$/.test(v) && validDate(...parts(v)) ? v : bad());
    const num = (v, min, max = 1e15) => (Number.isFinite(Number(v)) && Number(v) >= min && Number(v) <= max ? Number(v) : bad());
    const one = (v, list) => (list.includes(v) ? v : bad());
    const wallet = v => (v == null ? null : one(v, Object.keys(WALLETS)));
    const currency = v => one(v, ['GYD', 'USD']), every = v => one(v, ['weekly', 'biweekly', 'monthly']);
    const rows = (list, fn) => (Array.isArray(list) && list.length <= 50000 ? list.map(r => { need(r && typeof r === 'object'); return { id: id(r.id), created_at: text(r.created_at), ...fn(r) }; }) : bad());
    const s = input.settings || {}, targets = {};
    for (const [k, v] of Object.entries(s.targets || {})) if (/^\d{4}-\d\d$/.test(k)) targets[k] = num(v, 0);
    const settings = {
      defaultCurrency: s.defaultCurrency === 'USD' ? 'USD' : 'GYD', defaultWallet: Object.keys(WALLETS).includes(s.defaultWallet) ? s.defaultWallet : 'cash',
      manualRate: num(s.manualRate || 0, 0), monthlyLimit: num(s.monthlyLimit || 0, 0), autoPercent: num(s.autoPercent || 0, 0, 100),
      autoGoal: typeof s.autoGoal === 'string' ? s.autoGoal : '', targets, setupDone: true,
      budgets: Object.fromEntries(EXPENSE_CATEGORIES.filter(c => (s.budgets || {})[c]).map(c => [c, num(s.budgets[c], 0)])),
      quick: (Array.isArray(s.quick) ? s.quick.slice(0, 12) : []).map(q => ({ id: id(q && q.id), name: text(q.name).slice(0, 30), amount: num(q.amount, 0.01, 1e11), currency: currency(q.currency) })),
      payday: s.payday && s.payday.next ? { next: date(s.payday.next), frequency: every(s.payday.frequency), anchor: num(s.payday.anchor, 1, 31) } : null
    };
    return {
      settings,
      transactions: rows(input.transactions, t => ({
        kind: one(t.kind, Object.keys(FLOW)), amount_minor: num(t.amount_minor, 0), orig_amount: num(t.orig_amount, 0), orig_currency: currency(t.orig_currency),
        rate: num(t.rate, 0), note: text(t.note), category: t.category == null ? null : text(t.category), goal_id: link(t.goal_id), recurring_id: link(t.recurring_id),
        parent_id: link(t.parent_id), wallet: wallet(t.wallet) || 'cash', to_wallet: t.kind === 'move' ? need(wallet(t.to_wallet)) : null,
        person: t.person == null ? null : text(t.person), box_id: link(t.box_id), is_bill: !!t.is_bill, occurred_on: date(t.occurred_on) })),
      goals: rows(input.goals, g => ({ name: text(g.name), target_minor: num(g.target_minor, 0), deadline: g.deadline ? date(g.deadline) : null })),
      recurring: rows(input.recurring, r => ({
        kind: one(r.kind, ['add', 'spend']), amount: num(r.amount, 0.001), currency: currency(r.currency), note: text(r.note), category: r.category == null ? null : text(r.category),
        frequency: every(r.frequency), anchor_day: num(r.anchor_day, 1, 31), next_date: date(r.next_date), auto: r.auto !== false, wallet: wallet(r.wallet) })),
      boxes: rows(input.boxes, b => ({
        name: text(b.name), amount_minor: num(b.amount_minor, 1), frequency: every(b.frequency), members: num(b.members, 2, 200), my_turn: num(b.my_turn, 1, 200),
        start_date: date(b.start_date), paid_before: num(b.paid_before, 0, 200), drawn_before: !!b.drawn_before }))
    };
  }

  function nextDate(date, frequency, anchorDay) {
    if (frequency === 'weekly') return addDays(date, 7);
    if (frequency === 'biweekly') return addDays(date, 14);
    return addMonth(date, anchorDay);
  }

  function dueDates(rule, today) {
    const dates = [];
    let next = rule.next_date;
    while (next <= today && dates.length < 120) {
      dates.push(next);
      next = nextDate(next, rule.frequency, rule.anchor_day);
    }
    return { dates, next };
  }

  function monthlyNeeded(remaining, deadline, today) {
    if (!deadline || remaining <= 0) return null;
    const [y1, m1] = parts(today), [y2, m2] = parts(deadline);
    const months = Math.max(1, (y2 - y1) * 12 + (m2 - m1) + 1);
    return Math.ceil(remaining / months);
  }

  function perDayLeft(limit, spent, today) {
    const [y, m, d] = parts(today);
    return Math.max(0, Math.floor((limit - spent) / (daysIn(y, m) - d + 1)));
  }

  // ---------- reports over any period ----------
  const weekStart = d => addDays(d, -((weekday(d) + 6) % 7)); // Monday
  const monthEnd = m => { const [y, n] = parts(m + '-01'); return iso(y, n, daysIn(y, n)); };

  function rangeReport(transactions, from, to) {
    const r = { income: 0, spent: 0, saved: 0, box: 0, categories: {}, expenses: [] };
    for (const t of transactions) {
      if (t.occurred_on < from || t.occurred_on > to) continue;
      const a = Number(t.amount_minor);
      if (t.kind === 'add') r.income += a;
      if (t.kind === 'spend') { r.spent += a; const c = t.category || 'Other'; r.categories[c] = (r.categories[c] || 0) + a; r.expenses.push(t); }
      if (t.kind === 'save') r.saved += a;
      if (t.kind === 'withdraw') r.saved -= a;
      if (t.kind === 'box_pay') r.box += a;
    }
    r.expenses.sort((a, b) => Number(b.amount_minor) - Number(a.amount_minor));
    return r;
  }

  // Days for short periods, then weeks, then months. Each has money in, spent and available at its end.
  function timeline(transactions, from, to) {
    const days = daysBetween(from, to) + 1;
    const size = days <= 14 ? 'day' : days <= 120 ? 'week' : 'month';
    const sorted = [...transactions].sort((a, b) => a.occurred_on.localeCompare(b.occurred_on));
    const out = [];
    let i = 0, available = 0;
    for (; i < sorted.length && sorted[i].occurred_on < from; i++) available += FLOW[sorted[i].kind] * Number(sorted[i].amount_minor);
    for (let start = from; start <= to && out.length < 240;) {
      let end = size === 'day' ? start : size === 'week' ? addDays(weekStart(start), 6) : monthEnd(start.slice(0, 7));
      if (end > to) end = to;
      const b = { from: start, to: end, size, income: 0, spent: 0 };
      for (; i < sorted.length && sorted[i].occurred_on <= end; i++) {
        const t = sorted[i], a = Number(t.amount_minor);
        available += FLOW[t.kind] * a;
        if (t.kind === 'add') b.income += a;
        if (t.kind === 'spend') b.spent += a;
      }
      b.available = available;
      out.push(b);
      start = addDays(end, 1);
    }
    return out;
  }

  // ---------- searching history ----------
  function searchPeriod(text, today) {
    const [y, m] = parts(today), month = today.slice(0, 7), before = m === 1 ? `${y - 1}-12` : `${y}-${pad(m - 1)}`;
    const options = [
      [/\btoday\b/, () => [today, today, 'today']],
      [/\byesterday\b/, () => [addDays(today, -1), addDays(today, -1), 'yesterday']],
      [/\bthis week\b/, () => [weekStart(today), today, 'this week']],
      [/\blast week\b/, () => [addDays(weekStart(today), -7), addDays(weekStart(today), -1), 'last week']],
      [/\bthis month\b/, () => [month + '-01', today, 'this month']],
      [/\blast month\b/, () => [before + '-01', monthEnd(before), 'last month']],
      [/\bthis year\b/, () => [`${y}-01-01`, today, 'this year']],
      [/\blast year\b/, () => [`${y - 1}-01-01`, `${y - 1}-12-31`, 'last year']],
      [/\b(?:in the )?(?:last|past) (\d{1,3}) days\b/, x => [addDays(today, 1 - Math.max(1, +x[1])), today, `in the last ${x[1]} days`]],
      [/\b(?:in |during )?(january|february|march|april|june|july|august|september|october|november|december)\b|\b(?:in|during) (may)\b/, x => {
        const n = monthIndex(x[1] || x[2]), year = n > m ? y - 1 : y, key = `${year}-${pad(n)}`, name = x[1] || x[2];
        return [key + '-01', monthEnd(key), `in ${name[0].toUpperCase() + name.slice(1)} ${year}`];
      }]
    ];
    for (const [re, make] of options) {
      const x = text.match(re);
      if (x) { const [from, to, label] = make(x); return { from, to, label, text: text.replace(x[0], ' ') }; }
    }
    return { from: null, to: null, label: '', text };
  }

  const FILLER = new Set('how much many did do does i ive have has my me the a an on for of to from in at with and or all what show search find list was were is are it money total spend spent spending pay paid cost earn earned income add added got get receive received make made save saved saving savings bought buy entries so far ever'.split(' '));

  // "how much did i spend on taxis last month" -> matching entries and their totals
  function search(transactions, query, today, goals = []) {
    let text = String(query || '').toLowerCase().replace(/[?!.,’']/g, '').replace(/\s+/g, ' ').trim();
    const period = searchPeriod(text, today);
    text = period.text;
    const kind = /\b(spend|spent|spending|pay|paid|cost|bought|buy)\b/.test(text) ? 'spend'
      : /\b(earn|earned|income|added|got|received|receive|make|made)\b/.test(text) ? 'add'
      : /\b(save|saved|saving|savings)\b/.test(text) ? 'save' : null;
    const terms = text.split(' ').filter(w => w && !FILLER.has(w));
    const forms = w => [...new Set([w, w.replace(/ies$/, 'y'), w.replace(/es$/, ''), w.replace(/s$/, '')])]
      .filter(x => x.length > 1 || x === w).map(x => x.replace(/[^a-z0-9]/g, '\\$&'));
    const tests = terms.map(w => new RegExp(`(?:^|[^a-z0-9])(?:${forms(w).join('|')})(?:s|es)?(?![a-z0-9])`));
    const matches = transactions.filter(t => {
      if (period.from && (t.occurred_on < period.from || t.occurred_on > period.to)) return false;
      if (kind && t.kind !== kind && !(kind === 'spend' && t.kind === 'box_pay' && terms.includes('box'))) return false;
      const goal = goals.find(g => g.id === t.goal_id);
      const hay = [t.note, t.category, t.person, goal && goal.name, L_WORDS[t.kind], WALLETS[t.wallet || 'cash']].join(' ').toLowerCase();
      return tests.every(re => re.test(hay));
    }).sort((a, b) => b.occurred_on.localeCompare(a.occurred_on) || String(b.created_at).localeCompare(String(a.created_at)));
    const sum = list => matches.filter(t => list.includes(t.kind)).reduce((n, t) => n + Number(t.amount_minor), 0);
    return { matches, kind, terms, period: period.label, spent: sum(['spend', 'box_pay']), income: sum(['add']), saved: sum(['save']) - sum(['withdraw']) };
  }
  const L_WORDS = { lend: 'lent loan', borrow: 'borrowed loan', repay: 'paid back', collect: 'repaid', box_pay: 'box hand', box_get: 'box draw', move: 'moved transfer', save: 'saved', withdraw: 'withdrawn', open: 'starting balance' };

  const api = { EXPENSE_CATEGORIES, weekStart, monthEnd, rangeReport, timeline, search, daysBetween, nextPayday, safeToSpend, checkBackup, savedByMonth, targetFor, targetStreak, savingPace, monthsToReach, yearlyCost, WALLETS, FLOW, report, streak, boxStatus, calendarFile, parse, toMinor, summarize, nextDate, dueDates, monthlyNeeded, perDayLeft, todayLocal, addDays, categorize };
  if (typeof module !== 'undefined') module.exports = api;
  else root.Logic = api;
})(this);

