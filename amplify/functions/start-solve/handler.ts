import { handler as failRun } from "../mark-run-failed/handler";
import { DynamoDBClient, GetItemCommand, PutItemCommand, ScanCommand, UpdateItemCommand } from "@aws-sdk/client-dynamodb";
import { PutObjectCommand, S3Client } from "@aws-sdk/client-s3";
import { SFNClient, StartExecutionCommand } from "@aws-sdk/client-sfn";
import crypto from "node:crypto";
import type { Schema } from "../../data/resource";
import { fromItem, toItem } from "../shared/ddb_helpers";
import { buildEventLockCondition } from "../shared/rsvp_batching";

const ddb = new DynamoDBClient({});
const s3 = new S3Client({});
const sfn = new SFNClient({});

async function scanByEvent(tableName: string, eventId: string): Promise<Record<string, unknown>[]> {
  const out: Record<string, unknown>[] = [];
  let exclusiveStartKey: Record<string, any> | undefined;
  do {
    const res = await ddb.send(
      new ScanCommand({
        TableName: tableName,
        ConsistentRead: true,
        FilterExpression: "eventId = :eid",
        ExpressionAttributeValues: { ":eid": { S: eventId } },
        ExclusiveStartKey: exclusiveStartKey,
      })
    );
    for (const item of res.Items || []) out.push(fromItem(item));
    exclusiveStartKey = res.LastEvaluatedKey;
  } while (exclusiveStartKey);
  return out;
}

export const handler: Schema["startSolve"]["functionHandler"] = async (event) => {
  const { eventId, weightProfile } = event.arguments;
  const runId = `run_${crypto.randomUUID()}`;
  const now = new Date().toISOString();

  const eventTbl = process.env.EVENT_TABLE!;
  const venueTbl = process.env.VENUE_TABLE!;
  const partyTbl = process.env.PARTY_TABLE!;
  const guestTbl = process.env.GUEST_TABLE!;
  const ruleTbl = process.env.RULESET_TABLE!;
  const runTbl = process.env.SOLVE_RUN_TABLE!;
  const bucket = process.env.ARTIFACTS_BUCKET!;
  const smArn = process.env.SOLVE_STATE_MACHINE_ARN!;

  // 1. Conditional run lock: one active run per event
  const lock = buildEventLockCondition();
  try {
    await ddb.send(
      new UpdateItemCommand({
        TableName: eventTbl,
        Key: { id: { S: eventId } },
        UpdateExpression: "SET activeRunId = :rid, updatedAt = :u",
        ConditionExpression: lock.ConditionExpression,
        ExpressionAttributeValues: {
          ...lock.ExpressionAttributeValues,
          ":rid": { S: runId },
          ":u": { S: now },
        },
      })
    );
  } catch (err: any) {
    if (err?.name === "ConditionalCheckFailedException") {
      throw new Error(`Event ${eventId} already has an active solve/repair run in progress.`);
    }
    throw err;
  }

  // 2. Assemble raw problem JSON and store in private S3 bucket (S3 pointer pattern)
  const evtRes = await ddb.send(new GetItemCommand({ TableName: eventTbl, Key: { id: { S: eventId } } }));
  const evtObj = fromItem(evtRes.Item);
  let executionArn = "";
  try {
    await ddb.send(
      new PutItemCommand({
        TableName: runTbl,
        Item: toItem({
          id: runId,
          eventId,
          runType: "SOLVE",
          status: "PENDING",
          stage: "STARTING",
          __typename: "SolveRun",
          owner: evtObj.owner,
          createdAt: now,
          updatedAt: now,
        }),
      })
    );

    const venues = await scanByEvent(venueTbl, eventId);
    const parties = await scanByEvent(partyTbl, eventId);
    const guests = await scanByEvent(guestTbl, eventId);
    const rulesets = await scanByEvent(ruleTbl, eventId);

    const v0 = venues[0] || {};
    const r0 = rulesets[0] || {};
    const parseJson = (val: unknown, fb: unknown) =>
      typeof val === "string" ? JSON.parse(val) : val ?? fb;

    const rawProblem = {
      eventId,
      activeVersion: Number(evtObj.activeVersion || 0),
      eventName: String(evtObj.name || "Shaadi Event"),
      weightProfile: weightProfile || "balanced",
      venue: {
        widthMeters: Number(v0.widthMeters || 30),
        heightMeters: Number(v0.heightMeters || 24),
        tables: parseJson(v0.tablesJson, []),
        features: parseJson(v0.featuresJson, []),
      },
      parties: parties.map((p) => ({
        id: p.partyCode || p.id,
        name: p.name,
        side: p.side || "both",
        closeness: Number(p.closeness ?? 1),
        keepTogether: p.keepTogether ?? true,
        maxSplit: Number(p.maxSplit ?? 2),
      })),
      guests: guests.map((g) => ({
        id: g.guestCode || g.id,
        partyId: g.partyId,
        name: g.name,
        age: Number(g.age ?? 30),
        wheelchair: Boolean(g.wheelchair),
        walker: Boolean(g.walker),
        lowMobility: Boolean(g.lowMobility),
        infant: Boolean(g.infant),
        coldSensitive: Boolean(g.coldSensitive),
        prefersWarm: Boolean(g.prefersWarm),
        needsConfirmedByOrganizer: Boolean(g.needsConfirmedByOrganizer),
        needsRestroomAccess: Boolean(g.needsRestroomAccess),
        isParent: Boolean(g.isParent),
        meal: g.meal || "VEG",
        pinnedTable: g.pinnedTable || null,
      })),
      rules: {
        keepApart: parseJson(r0.keepApartJson, []),
        mustSitTogether: parseJson(r0.mustSitTogetherJson, []),
        pins: parseJson(r0.pinsJson, []),
        closedTables: parseJson(r0.closedTablesJson, []),
      },
    };

    const rawProblemKey = `runs/${eventId}/${runId}/raw_problem.json`;
    await s3.send(
      new PutObjectCommand({
        Bucket: bucket,
        Key: rawProblemKey,
        Body: JSON.stringify(rawProblem),
        ContentType: "application/json",
        ServerSideEncryption: "AES256",
      })
    );

    // Start only after the owner-readable row exists.
    const exec = await sfn.send(
      new StartExecutionCommand({
        stateMachineArn: smArn,
        name: runId,
        input: JSON.stringify({ runId, eventId, s3Bucket: bucket, rawProblemKey }),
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
    status: "PENDING",
    batched: false,
  };
};
