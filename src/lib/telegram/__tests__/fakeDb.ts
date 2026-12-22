/** Tiny in-memory stand-in for the service-role client: only the chain calls the bot uses. */
type Row = Record<string, unknown>;

export function createFakeDb() {
  const tables: Record<string, Row[]> = {};
  const calls: string[] = [];
  let nextId = 0;
  const id = () => `00000000-0000-4000-8000-${String(++nextId).padStart(12, "0")}`;

  function from(table: string) {
    calls.push(table);
    const rows = (tables[table] ??= []);
    const filters: ((r: Row) => boolean)[] = [];
    let op: "select" | "insert" | "update" | "upsert" | "delete" = "select";
    let payload: Row = {};
    let window: [number, number] = [0, 999];

    const run = () => {
      if (op === "insert") {
        const duplicate = payload.external_id && rows.some((r) => r.user_id === payload.user_id && r.external_id === payload.external_id);
        if (duplicate) return { data: null, error: { code: "23505" } };
        const row = { id: id(), ...payload };
        rows.push(row);
        return { data: [row], error: null };
      }
      if (op === "upsert") {
        const hit = rows.find((r) => r.user_id === payload.user_id);
        if (hit) Object.assign(hit, payload);
        else rows.push({ alert_keys: {}, ...payload });
        return { data: null, error: null };
      }
      const hits = rows.filter((r) => filters.every((f) => f(r)));
      if (op === "update") hits.forEach((r) => Object.assign(r, payload));
      if (op === "delete") tables[table] = rows.filter((r) => !hits.includes(r));
      return { data: hits.slice(window[0], window[1] + 1).map((r) => ({ ...r })), error: null };
    };
    const one = () => {
      const res = run();
      return Promise.resolve({ data: res.data?.[0] ?? null, error: res.error });
    };
    const write = (kind: typeof op) => (value: Row | Row[]) => {
      op = kind;
      payload = Array.isArray(value) ? value[0] : value;
      return chain;
    };
    const where = (test: (r: Row) => boolean) => {
      filters.push(test);
      return chain;
    };
    const chain = {
      select: () => chain,
      order: () => chain,
      insert: write("insert"),
      update: write("update"),
      upsert: write("upsert"),
      delete: () => {
        op = "delete";
        return chain;
      },
      eq: (k: string, v: unknown) => where((r) => r[k] === v),
      neq: (k: string, v: unknown) => where((r) => r[k] !== v),
      // Prefix patterns only ("abc%").
      like: (k: string, v: string) => where((r) => String(r[k] ?? "").startsWith(v.slice(0, -1))),
      gt: (k: string, v: string) => where((r) => String(r[k] ?? "") > v),
      range: (a: number, b: number) => {
        window = [a, b];
        return chain;
      },
      limit: () => chain,
      single: one,
      maybeSingle: one,
      then: (resolve: (value: unknown) => unknown) => Promise.resolve(run()).then(resolve),
    };
    return chain;
  }

  return { tables, calls, from };
}
