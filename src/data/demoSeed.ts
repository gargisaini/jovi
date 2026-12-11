import { db as defaultDb, META_KEYS, type JoviDatabase } from "./db";

/** Tables copied from a real local session into public/demo-trips.json. */
const TABLES = ["trips", "chats", "extractions", "plans", "placeCache"] as const;
type Dump = Partial<Record<(typeof TABLES)[number], unknown[]>> & { tripOrder?: string[] };

const SEEDED = "demoSeeded";

/** First visit with an empty database: load the bundled demo trips so a
 *  visitor sees a finished plan. Runs once per browser, so deleting a demo
 *  trip keeps it deleted. */
export async function seedDemoTrips(
  database: JoviDatabase = defaultDb,
  load: () => Promise<Dump | null> = fetchDump,
): Promise<void> {
  if (await database.meta.get(SEEDED)) return;
  if ((await database.trips.count()) === 0) {
    const dump = await load();
    if (!dump) return; // try again next visit
    await database.transaction("rw", [...TABLES.map((t) => database[t]), database.meta], async () => {
      for (const t of TABLES) if (dump[t]?.length) await database.table(t).bulkPut(dump[t]!);
      if (dump.tripOrder) await database.meta.put({ key: META_KEYS.tripOrder, value: dump.tripOrder });
    });
  }
  await database.meta.put({ key: SEEDED, value: true });
}

async function fetchDump(): Promise<Dump | null> {
  const res = await fetch(`${import.meta.env.BASE_URL}demo-trips.json`).catch(() => null);
  return res?.ok ? ((await res.json()) as Dump) : null;
}
