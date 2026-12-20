import { DynamoDBClient, GetItemCommand, PutItemCommand, UpdateItemCommand } from "@aws-sdk/client-dynamodb";
import { GetObjectCommand, S3Client } from "@aws-sdk/client-s3";
import crypto from "node:crypto";
import { fromItem, toItem } from "../shared/ddb_helpers";
import { syncPersistedArtifacts } from "../shared/plan_sync";
import { buildOptimisticVersionCondition } from "../shared/rsvp_batching";

const ddb = new DynamoDBClient({});
const s3 = new S3Client({});

export const handler = async (event: {
  runId: string;
  eventId: string;
  s3Bucket: string;
  planKey: string;
  problemKey?: string;
  source: "SOLVE" | "REPAIR" | "MANUAL";
}) => {
  const eventTbl = process.env.EVENT_TABLE!;
  const planTbl = process.env.PLAN_VERSION_TABLE!;
  const runTbl = process.env.SOLVE_RUN_TABLE!;
  const now = new Date().toISOString();

  const obj = await s3.send(new GetObjectCommand({ Bucket: event.s3Bucket, Key: event.planKey }));
  const planJson = JSON.parse(await obj.Body!.transformToString("utf-8"));

  // Never persist any plan with HARD violations
  const hardV = (planJson.violations || []).filter((v: any) => v.severity === "HARD");
  if (hardV.length > 0 || planJson.status === "INFEASIBLE") {
    throw new Error("Refusing to persist plan that failed independent hard-constraint validator.");
  }

  const evtRes = await ddb.send(new GetItemCommand({ TableName: eventTbl, Key: { id: { S: event.eventId } } }));
  const evt = fromItem(evtRes.Item);
  const currentVer = Number(evt.activeVersion ?? 0);
  const nextVer = currentVer + 1;
  const optLock = buildOptimisticVersionCondition(currentVer);

  await ddb.send(
    new PutItemCommand({
      TableName: planTbl,
      Item: toItem({
        id: `pv_${crypto.randomUUID()}`,
        __typename: "PlanVersion",
        eventId: event.eventId,
        versionNumber: nextVer,
        parentVersion: currentVer > 0 ? currentVer : null,
        source: event.source,
        assignmentsJson: JSON.stringify(planJson.assignments || {}),
        scoreBreakdownJson: JSON.stringify({ ...planJson.scoreBreakdown, status: planJson.status, wallTimeSeconds: planJson.wallTimeSeconds, warmRequestsUnmet: planJson.warmRequestsUnmet, warmRequestLowerBound: planJson.warmRequestLowerBound }),
        violationsJson: JSON.stringify(planJson.violations || []),
        explanationsJson: planJson.explanations ? JSON.stringify(planJson.explanations) : null,
        diffJson: planJson.diff ? JSON.stringify(planJson.diff) : null,
        planS3Key: `runs/${event.eventId}/latest/plan.json`,
        ...(evt.owner ? { owner: String(evt.owner) } : {}),
        createdAt: now,
        updatedAt: now,
      }),
    })
  );

  // Optimistic lock on baseVersion + release activeRunId conditional lock
  await ddb.send(
    new UpdateItemCommand({
      TableName: eventTbl,
      Key: { id: { S: event.eventId } },
      UpdateExpression: "SET activeVersion = :nv, activeRunId = :empty, updatedAt = :u",
      ConditionExpression: optLock.ConditionExpression,
      ExpressionAttributeValues: {
        ...optLock.ExpressionAttributeValues,
        ":nv": { N: String(nextVer) },
        ":empty": { S: "" },
        ":u": { S: now },
      },
    })
  );

  await syncPersistedArtifacts({
    ddb,
    s3,
    eventId: event.eventId,
    s3Bucket: event.s3Bucket,
    planKey: event.planKey,
    planJson,
    problemKey: event.problemKey,
    source: event.source,
    owner: evt.owner ? String(evt.owner) : null,
    now,
  });

  await ddb.send(
    new UpdateItemCommand({
      TableName: runTbl,
      Key: { id: { S: event.runId } },
      UpdateExpression: "SET stage = :st, #s = :status, taskToken = :empty, updatedAt = :u",
      ExpressionAttributeNames: { "#s": "status" },
      ExpressionAttributeValues: {
        ":st": { S: "COMPLETED" },
        ":status": { S: "SUCCEEDED" },
        ":empty": { S: "" },
        ":u": { S: now },
      },
    })
  );

  return { ok: true, versionNumber: nextVer };
};
