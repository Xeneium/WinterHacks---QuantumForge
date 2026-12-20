import { handler as failRun } from "../mark-run-failed/handler";
import { DynamoDBClient, GetItemCommand, PutItemCommand, ScanCommand, UpdateItemCommand } from "@aws-sdk/client-dynamodb";
import { SFNClient, StartExecutionCommand } from "@aws-sdk/client-sfn";
import crypto from "node:crypto";
import type { Schema } from "../../data/resource";
import { fromItem, toItem } from "../shared/ddb_helpers";
import { buildEventLockCondition, computeRsvpWindowBucket } from "../shared/rsvp_batching";
import { hashTokenId, verifySignedRsvpToken } from "../shared/token_crypto";

const ddb = new DynamoDBClient({});
const sfn = new SFNClient({});

export const handler: Schema["submitRsvpChange"]["functionHandler"] = async (event) => {
  const { eventId, changeType, payloadJson, rsvpToken } = event.arguments;
  const nowMs = Date.now();
  const nowIso = new Date(nowMs).toISOString();

  const tokenTbl = process.env.INVITE_TOKEN_TABLE!;
  const rsvpTbl = process.env.RSVP_CHANGE_TABLE!;
  const eventTbl = process.env.EVENT_TABLE!;
  const runTbl = process.env.SOLVE_RUN_TABLE!;
  const smArn = process.env.REPAIR_STATE_MACHINE_ARN!;
  const tokenSecret = process.env.RSVP_TOKEN_SECRET || "shaadi-dev-hmac-secret";

  // Guest-facing token validation when invoked via expiring signed RSVP link
  if (rsvpToken) {
    const check = verifySignedRsvpToken(rsvpToken, tokenSecret, nowMs);
    if (!check.valid || !check.payload || check.payload.eventId !== eventId) {
      throw new Error(check.reason || "Unauthorized RSVP token");
    }
    const tokenHash = hashTokenId(check.payload.tokenId);
    try {
      await ddb.send(
        new UpdateItemCommand({
          TableName: tokenTbl,
          Key: { id: { S: check.payload.tokenId } },
          UpdateExpression: "SET used = :t, updatedAt = :u",
          ConditionExpression: "attribute_exists(id) AND used = :f AND tokenHash = :h",
          ExpressionAttributeValues: {
            ":t": { BOOL: true },
            ":f": { BOOL: false },
            ":h": { S: tokenHash },
            ":u": { S: nowIso },
          },
        })
      );
    } catch {
      throw new Error("RSVP token already used or invalid.");
    }
  } else if (!event.identity) {
    throw new Error("Authentication or signed RSVP token is required.");
  }

  const windowBucket = computeRsvpWindowBucket(nowMs, 60_000);
  const changeId = `rsvp_${crypto.randomUUID()}`;
  await ddb.send(
    new PutItemCommand({
      TableName: rsvpTbl,
      Item: toItem({
        id: changeId,
        eventId,
        changeType,
        payloadJson,
        status: "QUEUED",
        windowBucket,
        createdAt: nowIso,
        updatedAt: nowIso,
      }),
    })
  );

  // 60s batching window: check if a REPAIR run already covers this windowBucket
  const evtRes = await ddb.send(new GetItemCommand({ TableName: eventTbl, Key: { id: { S: eventId } } }));
  const evt = fromItem(evtRes.Item);
  if (Number(evt.lastRsvpWindowAt || -1) === windowBucket && evt.activeRunId) {
    return {
      runId: String(evt.activeRunId),
      executionArn: "",
      status: "BATCHED",
      batched: true,
    };
  }

  // Acquire event lock and start LateRsvpRepairWorkflow
  const runId = `rep_${crypto.randomUUID()}`;
  const lock = buildEventLockCondition();
  try {
    await ddb.send(
      new UpdateItemCommand({
        TableName: eventTbl,
        Key: { id: { S: eventId } },
        UpdateExpression: "SET activeRunId = :rid, lastRsvpWindowAt = :wb, updatedAt = :u",
        ConditionExpression: lock.ConditionExpression,
        ExpressionAttributeValues: {
          ...lock.ExpressionAttributeValues,
          ":rid": { S: runId },
          ":wb": { N: String(windowBucket) },
          ":u": { S: nowIso },
        },
      })
    );
  } catch (err: any) {
    if (err?.name === "ConditionalCheckFailedException") {
      return { runId: String(evt.activeRunId || "queued"), executionArn: "", status: "BATCHED", batched: true };
    }
    throw err;
  }

  let executionArn = "";
  try {
    await ddb.send(
      new PutItemCommand({
        TableName: runTbl,
        Item: toItem({
          id: runId,
          eventId,
          runType: "REPAIR",
          status: "RUNNING",
          stage: "REPAIR_LADDER",
          __typename: "SolveRun",
          owner: evt.owner,
          createdAt: nowIso,
          updatedAt: nowIso,
        }),
      })
    );

    // Gather all QUEUED changes in this batch
    const queued = await ddb.send(
      new ScanCommand({
        TableName: rsvpTbl,
        FilterExpression: "eventId = :eid AND #st = :q",
        ExpressionAttributeNames: { "#st": "status" },
        ExpressionAttributeValues: { ":eid": { S: eventId }, ":q": { S: "QUEUED" } },
      })
    );
    const changeIds = (queued.Items || []).map((it) => String(fromItem(it).id));
    if (!changeIds.includes(changeId)) changeIds.push(changeId);

    const exec = await sfn.send(
      new StartExecutionCommand({
        stateMachineArn: smArn,
        name: runId,
        input: JSON.stringify({ runId, eventId, changeIds, approvalThreshold: 4 }),
      })
    );

    executionArn = exec.executionArn || "";
  } catch (error) {
    await failRun({ runId, eventId, errors: [String(error)] });
    throw error;
  }
  await ddb.send(new UpdateItemCommand({
    TableName: runTbl, Key: { id: { S: runId } },
    UpdateExpression: "SET executionArn = :arn",
    ExpressionAttributeValues: { ":arn": { S: executionArn } },
  }));
  return {
    runId,
    executionArn,
    status: "RUNNING",
    batched: false,
  };
};
