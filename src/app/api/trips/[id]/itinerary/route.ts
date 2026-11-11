import { NextResponse } from "next/server";
import { getTrip, getPreferences, getPlaces, getLatestVersion, saveVersion } from "@/lib/repo";
import { planItinerary } from "@/lib/plan";
import { fail, bad, missing } from "@/lib/http";

export const maxDuration = 60;

export async function GET(_req: Request, ctx: { params: Promise<{ id: string }> }) {
  const { id } = await ctx.params;
  if (!(await getTrip(id))) return missing();
  const latest = await getLatestVersion(id);
  if (!latest) return NextResponse.json({ itinerary: null });
  return NextResponse.json({
    version: latest.version,
    ...JSON.parse(latest.itinerary_json),
    validation: JSON.parse(latest.validation_json),
    reconciliation: latest.reconciliation_json ? JSON.parse(latest.reconciliation_json) : null,
  });
}

export async function POST(_req: Request, ctx: { params: Promise<{ id: string }> }) {
  try {
    const { id } = await ctx.params;
    const trip = await getTrip(id);
    if (!trip) return missing();

    const prefs = await getPreferences(id);
    if (prefs.length === 0) return bad("Add at least one member's preferences first.");

    const shortlisted = await getPlaces(id, true);
    const pool = shortlisted.length > 0 ? shortlisted : await getPlaces(id);
    if (pool.length === 0) return bad("Research activities before generating an itinerary.");

    const { draft, itinerary, validation, reconciliation, repairAttempted } = await planItinerary(
      {
        destination: trip.destination,
        durationDays: trip.duration_days ?? 3,
        budgetTotal: trip.budget_total,
        groupSize: trip.group_size,
        pace: trip.travel_pace,
        places: pool,
        members: prefs.map((p) => ({ id: p.member_id, name: p.member_name, pref: p.pref })),
      },
      id,
    );

    const row = await saveVersion({
      tripId: id,
      draft,
      validated: itinerary,
      validation,
      reconciliation,
      summary: repairAttempted ? "Generated, then repaired once after validation." : "Generated.",
    });

    return NextResponse.json({
      version: row.version,
      draft,
      validated: itinerary,
      validation,
      reconciliation,
      repair_attempted: repairAttempted,
    });
  } catch (err) {
    return fail(err);
  }
}
