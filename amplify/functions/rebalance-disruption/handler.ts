import {
  DynamoDBClient,
  GetItemCommand,
  PutItemCommand,
  ScanCommand,
  UpdateItemCommand,
} from "@aws-sdk/client-dynamodb";
import { InvokeCommand, LambdaClient } from "@aws-sdk/client-lambda";
import { GetObjectCommand, PutObjectCommand, S3Client } from "@aws-sdk/client-s3";
import crypto from "node:crypto";
import type { Schema } from "../../data/resource";
import { assertEventAccess } from "../shared/auth_helpers";
import { fromItem, toItem } from "../shared/ddb_helpers";
import { syncPersistedArtifacts } from "../shared/plan_sync";
import { buildOptimisticVersionCondition } from "../shared/rsvp_batching";

const ddb = new DynamoDBClient({});
const s3 = new S3Client({});
const lambdaClient = new LambdaClient({});

async function scanByEvent(tableName: string, eventId: string): Promise<Record<string, unknown>[]> {
  const items: Record<string, unknown>[] = [];
  let exclusiveStartKey: Record<string, any> | undefined;
  do {
    const res = await ddb.send(
      new ScanCommand({
        TableName: tableName,
        FilterExpression: "eventId = :eid",
        ExpressionAttributeValues: { ":eid": { S: eventId } },
        ExclusiveStartKey: exclusiveStartKey,
      })
    );
    for (const item of res.Items || []) items.push(fromItem(item));
    exclusiveStartKey = res.LastEvaluatedKey;
  } while (exclusiveStartKey);
  return items;
}

export const handler: Schema["rebalanceDisruption"]["functionHandler"] = async (event) => {
  const { eventId, venueJson, closedTablesJson } = event.arguments;
  const eventTbl = process.env.EVENT_TABLE!;
  const venueTbl = process.env.VENUE_TABLE!;
  const partyTbl = process.env.PARTY_TABLE!;
  const guestTbl = process.env.GUEST_TABLE!;
  const ruleTbl = process.env.RULESET_TABLE!;
  const planTbl = process.env.PLAN_VERSION_TABLE!;
  const bucket = process.env.ARTIFACTS_BUCKET!;
  const repairPyArn = process.env.REPAIR_VIOLATIONS_LAMBDA_ARN!;

  const { eventItem } = await assertEventAccess({
    ddb,
    eventTable: eventTbl,
    eventId,
    identity: event.identity,
    requirePlanner: true,
  });

  const venues = await scanByEvent(venueTbl, eventId);
  const parties = await scanByEvent(partyTbl, eventId);
  const guests = await scanByEvent(guestTbl, eventId);
  const rulesets = await scanByEvent(ruleTbl, eventId);

  const v0 = venues[0] || {};
  const r0 = rulesets[0] || {};
  const parseJson = (val: unknown, fb: unknown) =>
    typeof val === "string" ? JSON.parse(val) : val ?? fb;

  const venueObj = venueJson ? JSON.parse(venueJson) : {
    widthMeters: Number(v0.widthMeters || 30),
    heightMeters: Number(v0.heightMeters || 24),
    tables: parseJson(v0.tablesJson, []),
    features: parseJson(v0.featuresJson, []),
  };
  const closedTables = closedTablesJson ? JSON.parse(closedTablesJson) : parseJson(r0.closedTablesJson, []);

  // Refresh latest problem in S3 with the active venue disruption state
  const latestProblemKey = `runs/${eventId}/latest/problem.json`;
  const existingProbObj = await s3.send(new GetObjectCommand({ Bucket: bucket, Key: latestProblemKey }));
  const existingProb = JSON.parse(await existingProbObj.Body!.transformToString("utf-8"));

  const problemPayload = {
    ...existingProb,
    eventId,
    eventName: String(eventItem.name || existingProb.eventName || "Shaadi Event"),
    venue: venueObj,
    parties:
      parties.length > 0
        ? parties.map((p) => ({
            id: p.partyCode || p.id,
            name: p.name,
            side: p.side || "both",
            closeness: Number(p.closeness ?? 1),
            keepTogether: p.keepTogether ?? true,
            maxSplit: Number(p.maxSplit ?? 2),
          }))
        : existingProb.parties,
    guests:
      guests.length > 0
        ? guests.map((g) => ({
            id: g.guestCode || g.id,
            partyId: g.partyId,
            name: g.name,
            age: Number(g.age ?? 30),
            wheelchair: Boolean(g.wheelchair),
            walker: Boolean(g.walker),
            lowMobility: Boolean(g.lowMobility),
            infant: Boolean(g.infant),
            coldSensitive: Boolean(g.coldSensitive),
            needsRestroomAccess: Boolean(g.needsRestroomAccess),
            isParent: Boolean(g.isParent),
            meal: g.meal || "VEG",
            pinnedTable: g.pinnedTable || null,
          }))
        : existingProb.guests,
    rules: {
      keepApart: parseJson(r0.keepApartJson, existingProb.rules?.keepApart || []),
      mustSitTogether: parseJson(r0.mustSitTogetherJson, existingProb.rules?.mustSitTogether || []),
      pins: parseJson(r0.pinsJson, existingProb.rules?.pins || []),
      closedTables,
    },
  };

  const problemDisruptKey = `runs/${eventId}/disruption/problem.json`;
  await s3.send(
    new PutObjectCommand({
      Bucket: bucket,
      Key: problemDisruptKey,
      Body: JSON.stringify(problemPayload),
      ContentType: "application/json",
      ServerSideEncryption: "AES256",
    })
  );

  const resp = await lambdaClient.send(
    new InvokeCommand({
      FunctionName: repairPyArn,
      Payload: Buffer.from(
        JSON.stringify({
          s3Bucket: bucket,
          eventId,
          problemKey: problemDisruptKey,
          planKey: `runs/${eventId}/latest/plan.json`,
        })
      ),
    })
  );
  if (resp.FunctionError) {
    const errText = resp.Payload ? Buffer.from(resp.Payload).toString("utf8") : resp.FunctionError;
    throw new Error(`Disruption rebalance failed: ${errText}`);
  }

  const parsed = resp.Payload ? JSON.parse(Buffer.from(resp.Payload).toString("utf8")) : { feasible: false };
  const hardV = (parsed.violations || []).filter((v: any) => v.severity === "HARD");
  if (!parsed.feasible || hardV.length > 0 || !parsed.plan) {
    return {
      feasible: false,
      versionNumber: Number(eventItem.activeVersion ?? 0),
      violationsJson: JSON.stringify(parsed.violations || []),
    };
  }

  const now = new Date().toISOString();
  const evtFreshRes = await ddb.send(new GetItemCommand({ TableName: eventTbl, Key: { id: { S: eventId } } }));
  const evtFresh = fromItem(evtFreshRes.Item);
  const currentVer = Number(evtFresh.activeVersion ?? 0);
  const nextVer = currentVer + 1;
  const optLock = buildOptimisticVersionCondition(currentVer);

  await ddb.send(
    new PutItemCommand({
      TableName: planTbl,
      Item: toItem({
        id: `pv_${crypto.randomUUID()}`,
        __typename: "PlanVersion",
        eventId,
        versionNumber: nextVer,
        parentVersion: currentVer > 0 ? currentVer : null,
        source: "REPAIR",
        assignmentsJson: JSON.stringify(parsed.plan.assignments || {}),
        scoreBreakdownJson: JSON.stringify(parsed.plan.scoreBreakdown || {}),
        violationsJson: JSON.stringify(parsed.plan.violations || []),
        explanationsJson: parsed.plan.explanations ? JSON.stringify(parsed.plan.explanations) : null,
        diffJson: parsed.plan.diff ? JSON.stringify(parsed.plan.diff) : null,
        planS3Key: `runs/${eventId}/latest/plan.json`,
        ...(evtFresh.owner ? { owner: String(evtFresh.owner) } : {}),
        createdAt: now,
        updatedAt: now,
      }),
    })
  );

  await ddb.send(
    new UpdateItemCommand({
      TableName: eventTbl,
      Key: { id: { S: eventId } },
      UpdateExpression: "SET activeVersion = :nv, updatedAt = :u",
      ConditionExpression: optLock.ConditionExpression,
      ExpressionAttributeValues: {
        ...optLock.ExpressionAttributeValues,
        ":nv": { N: String(nextVer) },
        ":u": { S: now },
      },
    })
  );

  await syncPersistedArtifacts({
    ddb,
    s3,
    eventId,
    s3Bucket: bucket,
    planKey: String(parsed.planKey || `runs/${eventId}/disruption/repair_plan.json`),
    planJson: parsed.plan,
    problemKey: problemDisruptKey,
    source: "MANUAL", // Do not clear unrelated queued RSVPs during live disruption repair
    owner: evtFresh.owner ? String(evtFresh.owner) : null,
    now,
  });

  return {
    feasible: true,
    versionNumber: nextVer,
    violationsJson: JSON.stringify(parsed.plan.violations || []),
  };
};
