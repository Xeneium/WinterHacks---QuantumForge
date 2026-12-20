import { DynamoDBClient, GetItemCommand } from "@aws-sdk/client-dynamodb";
import { handler as markFailed } from "../functions/mark-run-failed/handler.ts";
import assert from "node:assert/strict";
import { buildEventLockCondition, buildOptimisticVersionCondition, computeRsvpWindowBucket } from "../functions/shared/rsvp_batching.ts";
import { deterministicParseRuleText } from "../functions/shared/rule_parser.ts";
import { createSignedRsvpToken, hashTokenId, verifySignedRsvpToken } from "../functions/shared/token_crypto.ts";

// 1. Signed expiring RSVP token verification & expiry check
const secret = "unit-test-secret";
const now = 1_700_000_000_000;
const validTok = createSignedRsvpToken(
  {
    tokenId: "tok_1",
    eventId: "evt_1",
    partyId: "P010",
    expiresAtIso: new Date(now + 3600_000).toISOString(),
  },
  secret
);
const resOk = verifySignedRsvpToken(validTok, secret, now);
assert.equal(resOk.valid, true);
assert.equal(resOk.payload?.partyId, "P010");
assert.equal(hashTokenId("tok_1").length, 64);

const resExpired = verifySignedRsvpToken(validTok, secret, now + 7200_000);
assert.equal(resExpired.valid, false);

const resTampered = verifySignedRsvpToken(validTok + "x", secret, now);
assert.equal(resTampered.valid, false);

// 2. 60-second RSVP batching & DynamoDB conditional / optimistic lock assertions
assert.equal(computeRsvpWindowBucket(60_000 * 5 + 12_000), 5);
assert.equal(computeRsvpWindowBucket(60_000 * 5 + 59_000), 5);
assert.equal(computeRsvpWindowBucket(60_000 * 6 + 1_000), 6);

const evtLock = buildEventLockCondition();
assert.ok(evtLock.ConditionExpression.includes("activeRunId"));

const verLock = buildOptimisticVersionCondition(3);
assert.equal(verLock.ExpressionAttributeValues[":baseVer"].N, "3");

// 3. Deterministic Bedrock fallback rule parser
const parsed = deterministicParseRuleText(
  "keep Ramesh uncle and Suresh uncle apart, put dadi near the heater but away from the door"
);
assert.equal(parsed.requiresHumanConfirmation, true);
assert.equal(parsed.keepApart.length, 1);
assert.equal(parsed.keepApart[0].minTableDistance, 2);
assert.equal(parsed.comfortRequests.length, 1);
assert.equal(parsed.comfortRequests[0].nearHeater, true);
assert.equal(parsed.comfortRequests[0].awayFromDoor, true);

// Exercise both the task Catch and execution timeout fallback without AWS access.
const writes: any[] = [];
const originalSend = DynamoDBClient.prototype.send;
try {
  DynamoDBClient.prototype.send = (async (cmd: any) => {
    if (cmd instanceof GetItemCommand) return { Item: { eventId: { S: "event-a" }, status: { S: "RUNNING" } } };
    writes.push(cmd.input);
    return {};
  }) as typeof originalSend;
  await markFailed({ runId: "run-a", eventId: "event-a", error: { Error: "Lambda.Timeout" } });
  await markFailed({ detail: { name: "run-b", status: "TIMED_OUT" } });
  assert.equal(writes.length, 4);
  for (const i of [0, 2]) {
    assert.equal(writes[i].ExpressionAttributeValues[":status"].S, "FAILED");
    assert.match(writes[i].ExpressionAttributeValues[":msg"].S, i ? /TIMED_OUT/ : /Lambda.Timeout/);
    assert.equal(writes[i+1].ConditionExpression, "activeRunId = :rid");
    assert.equal(writes[i+1].ExpressionAttributeValues[":rid"].S, writes[i].Key.id.S);
  }
} finally {
  DynamoDBClient.prototype.send = originalSend;
}

console.log("Phase 3 Amplify backend glue & security unit tests passed!");
