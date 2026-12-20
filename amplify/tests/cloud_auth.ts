import assert from "node:assert/strict";
import { assertCreateEventCaller, assertEventAccess, parseCognitoIdentity } from "../functions/shared/auth_helpers.ts";

export async function runCloudAuthTests(): Promise<void> {
  // 1. Parse groups from claims["cognito:groups"] fallback as well as top-level groups
  const c1 = parseCognitoIdentity({
    sub: "u-123",
    username: "planner@baithak.app",
    claims: { "cognito:groups": "[Planner]" },
  });
  assert.deepEqual(c1.groups, ["Planner"]);

  // 2. Reject unauthenticated / missing identity
  assert.throws(() => assertCreateEventCaller(null), /Unauthorized/);

  // 3. Reject FamilyViewer-only caller creating/seeding an event
  assert.throws(
    () => assertCreateEventCaller({ sub: "u-v", username: "fam@baithak.app", groups: ["FamilyViewer"] }),
    /Forbidden/
  );

  // 4. Allow Planner caller to seed/create events
  const createdCaller = assertCreateEventCaller({
    sub: "u-p",
    username: "planner@baithak.app",
    groups: ["Planner"],
  });
  assert.equal(createdCaller.sub, "u-p");

  const fakeEventStore = async (id: string) =>
    id === "evt-1" ? { id: "evt-1", owner: "u-owner::owner@baithak.app", name: "Test Wedding" } : null;

  // 5. Reject unauthorized caller (neither owner, Planner, nor FamilyViewer)
  await assert.rejects(
    () =>
      assertEventAccess({
        eventTable: "Event",
        eventId: "evt-1",
        identity: { sub: "u-stranger", username: "stranger@example.com", groups: [] },
        requirePlanner: false,
        getEventFn: fakeEventStore,
      }),
    /Forbidden/
  );

  // 6. FamilyViewer can read/export, but CANNOT mutate (requirePlanner: true)
  await assertEventAccess({
    eventTable: "Event",
    eventId: "evt-1",
    identity: { sub: "u-v", username: "fam@baithak.app", groups: ["FamilyViewer"] },
    requirePlanner: false,
    getEventFn: fakeEventStore,
  });

  await assert.rejects(
    () =>
      assertEventAccess({
        eventTable: "Event",
        eventId: "evt-1",
        identity: { sub: "u-v", username: "fam@baithak.app", groups: ["FamilyViewer"] },
        requirePlanner: true,
        getEventFn: fakeEventStore,
      }),
    /Forbidden/
  );

  // 7. Event owner can mutate even without Planner group
  await assertEventAccess({
    eventTable: "Event",
    eventId: "evt-1",
    identity: { sub: "u-owner", username: "owner@baithak.app", groups: [] },
    requirePlanner: true,
    getEventFn: fakeEventStore,
  });
}
