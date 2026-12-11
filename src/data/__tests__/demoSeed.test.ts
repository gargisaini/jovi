import "fake-indexeddb/auto";
import { it, expect } from "vitest";
import { JoviDatabase } from "../db";
import { seedDemoTrips } from "../demoSeed";

const dump = { trips: [{ id: "goa", phase: "done", updatedAt: 1 }], tripOrder: ["goa"] };

it("seeds an empty database once, and never re-adds a deleted demo trip", async () => {
  const db = new JoviDatabase("seed-test");
  await seedDemoTrips(db, async () => dump);
  expect(await db.trips.count()).toBe(1);
  expect((await db.meta.get("tripOrder"))?.value).toEqual(["goa"]);

  await db.trips.clear();
  await seedDemoTrips(db, async () => dump);
  expect(await db.trips.count()).toBe(0);
});

it("leaves a browser that already has trips alone", async () => {
  const db = new JoviDatabase("seed-test-2");
  await db.trips.put({ id: "mine", phase: "draft", updatedAt: 1 } as never);
  await seedDemoTrips(db, async () => dump);
  expect((await db.trips.toArray()).map((t) => t.id)).toEqual(["mine"]);
});
