// Fake Supabase admin client recording writes in globalThis.__db.
export const createClient = () => ({
  from: (table) => ({
    select: () => ({
      eq: () => ({
        single: async () => ({ data: { id: 'user-1' }, error: null })
      })
    }),
    upsert: async (rows) => {
      globalThis.__db.calls.push({ table, op: 'upsert', rows });
      return { error: globalThis.__db.upsertError ?? null };
    },
    update: (values) => ({
      eq: async () => {
        globalThis.__db.calls.push({ table, op: 'update', values });
        return { error: null };
      }
    })
  })
});
