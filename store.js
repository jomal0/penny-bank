// Two interchangeable stores: this browser (localStorage) or your Supabase database.
(function () {
  'use strict';
  const TABLES = ['transactions', 'goals', 'recurring', 'boxes'];
  const KEY = 'penny-bank-data-v1';

  const blank = () => ({ transactions: [], goals: [], recurring: [], boxes: [], settings: {} });

  function LocalStore() {
    const read = () => {
      const raw = localStorage.getItem(KEY);
      return raw ? { ...blank(), ...JSON.parse(raw) } : blank();
    };
    const write = d => localStorage.setItem(KEY, JSON.stringify(d));

    // Mirrors the database rules in supabase/schema.sql
    function removeRow(d, table, id) {
      d[table] = d[table].filter(r => r.id !== id);
      if (table === 'transactions') d.transactions = d.transactions.filter(r => r.parent_id !== id);
      if (table === 'goals') d.transactions = d.transactions.filter(r => r.goal_id !== id);
      if (table === 'recurring') d.transactions.forEach(r => { if (r.recurring_id === id) r.recurring_id = null; });
      if (table === 'boxes') d.transactions.forEach(r => { if (r.box_id === id) r.box_id = null; });
    }

    return {
      mode: 'local',
      async load() { return read(); },
      async insert(table, rows) {
        const d = read();
        const added = rows.filter(r => !(r.recurring_id && d.transactions.some(
          t => t.recurring_id === r.recurring_id && t.occurred_on === r.occurred_on)));
        d[table].push(...added);
        write(d);
        return added;
      },
      async update(table, id, patch) {
        const d = read();
        Object.assign(d[table].find(r => r.id === id) || {}, patch);
        write(d);
      },
      async remove(table, id) { const d = read(); removeRow(d, table, id); write(d); },
      async saveSettings(settings) { const d = read(); d.settings = settings; write(d); },
      async replace(d) { write(d); }
    };
  }

  function CloudStore(client, userId) {
    const check = ({ data, error }) => { if (error) throw new Error(error.message); return data; };

    async function all(table) {
      const rows = [];
      for (let from = 0; ; from += 1000) { // Supabase returns at most 1000 rows per request
        const page = check(await client.from(table).select('*').order('created_at').order('id').range(from, from + 999));
        rows.push(...page);
        if (page.length < 1000) return rows;
      }
    }

    return {
      mode: 'cloud',
      async load() {
        const [transactions, goals, recurring, boxes] = await Promise.all(TABLES.map(all));
        const s = check(await client.from('settings').select('data').maybeSingle());
        return { transactions, goals, recurring, boxes, settings: s ? s.data : {} };
      },
      async insert(table, rows) {
        const withUser = rows.map(r => ({ ...r, user_id: userId }));
        const q = table === 'transactions'
          // ignoreDuplicates stops two devices posting the same recurring payment twice
          ? client.from(table).upsert(withUser, { onConflict: 'recurring_id,occurred_on', ignoreDuplicates: true })
          : client.from(table).insert(withUser);
        return check(await q.select());
      },
      async update(table, id, patch) { check(await client.from(table).update(patch).eq('id', id)); },
      async remove(table, id) { check(await client.from(table).delete().eq('id', id)); },
      async saveSettings(data) { check(await client.from('settings').upsert({ user_id: userId, data })); },
      async replace(next) {
        const put = async (table, rows) => { if (rows.length) check(await client.from(table).upsert(rows.map(r => ({ ...r, user_id: userId })))); };
        const prune = async table => {
          const keep = new Set(next[table].map(r => r.id));
          const extra = (await all(table)).map(r => r.id).filter(id => !keep.has(id));
          for (let i = 0; i < extra.length; i += 100) check(await client.from(table).delete().in('id', extra.slice(i, i + 100)));
        };
        for (const table of ['goals', 'recurring', 'boxes']) await put(table, next[table]);
        await prune('transactions');
        await put('transactions', [...next.transactions].sort((a, b) => !!a.parent_id - !!b.parent_id));
        for (const table of ['goals', 'recurring', 'boxes']) await prune(table);
        check(await client.from('settings').upsert({ user_id: userId, data: next.settings }));
      }
    };
  }

  window.Stores = { LocalStore, CloudStore };
})();

