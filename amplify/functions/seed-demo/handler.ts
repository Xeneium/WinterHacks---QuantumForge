import {
  BatchWriteItemCommand,
  DynamoDBClient,
  PutItemCommand,
  ScanCommand,
} from "@aws-sdk/client-dynamodb";
import { InvokeCommand, LambdaClient } from "@aws-sdk/client-lambda";
import type { Schema } from "../../data/resource";
import { assertCreateEventCaller, formatAmplifyOwner } from "../shared/auth_helpers";
import { fromItem, toItem } from "../shared/ddb_helpers";

const ddb = new DynamoDBClient({});
const lambdaClient = new LambdaClient({});

async function batchPutItems(tableName: string, items: Record<string, unknown>[]) {
  for (let i = 0; i < items.length; i += 25) {
    const chunk = items.slice(i, i + 25);
    let pending = chunk.map((it) => ({ PutRequest: { Item: toItem(it) } }));
    let attempts = 0;
    while (pending.length > 0 && attempts < 5) {
      const res = await ddb.send(new BatchWriteItemCommand({ RequestItems: { [tableName]: pending } }));
      const unprocessed = res.UnprocessedItems?.[tableName] || [];
      pending = unprocessed as typeof pending;
      attempts += 1;
      if (pending.length > 0) {
        await new Promise((r) => setTimeout(r, 50 * attempts));
      }
    }
    if (pending.length) throw new Error("Demo seed incomplete: DynamoDB writes still pending");
  }
}

async function deleteByEvent(tableName: string, eventId: string) {
  let startKey: Record<string, any> | undefined;
  const ids: string[] = [];
  do {
    const res = await ddb.send(
      new ScanCommand({
        TableName: tableName,
        FilterExpression: "eventId = :eid",
        ExpressionAttributeValues: { ":eid": { S: eventId } },
        ProjectionExpression: "id",
        ExclusiveStartKey: startKey,
      })
    );
    for (const raw of res.Items || []) {
      const parsed = fromItem(raw);
      if (parsed.id) ids.push(String(parsed.id));
    }
    startKey = res.LastEvaluatedKey;
  } while (startKey);

  for (let i = 0; i < ids.length; i += 25) {
    const batch = ids.slice(i, i + 25).map((id) => ({ DeleteRequest: { Key: { id: { S: id } } } }));
    await ddb.send(new BatchWriteItemCommand({ RequestItems: { [tableName]: batch } }));
  }
}

export const handler: Schema["seedDemoEvent"]["functionHandler"] = async (event) => {
  const caller = assertCreateEventCaller(event.identity);
  const owner = formatAmplifyOwner(caller);
  const eventId = event.arguments.eventId || "demo-winter-hall-56";
  const eventName = event.arguments.eventName || "Winter Hall · 400 guest demo";

  const bucket = process.env.ARTIFACTS_BUCKET!;
  const seedPyArn = process.env.SEED_PROBLEM_LAMBDA_ARN!;
  const eventTbl = process.env.EVENT_TABLE!;
  const venueTbl = process.env.VENUE_TABLE!;
  const partyTbl = process.env.PARTY_TABLE!;
  const guestTbl = process.env.GUEST_TABLE!;
  const ruleTbl = process.env.RULESET_TABLE!;
  const planTbl = process.env.PLAN_VERSION_TABLE!;
  const rsvpTbl = process.env.RSVP_CHANGE_TABLE!;

  const resp = await lambdaClient.send(
    new InvokeCommand({
      FunctionName: seedPyArn,
      Payload: Buffer.from(JSON.stringify({ s3Bucket: bucket, eventId, eventName })),
    })
  );
  if (resp.FunctionError) {
    const errText = resp.Payload ? Buffer.from(resp.Payload).toString("utf8") : resp.FunctionError;
    throw new Error(`Seed generator failed: ${errText}`);
  }
  const seeded = resp.Payload ? JSON.parse(Buffer.from(resp.Payload).toString("utf8")) : {};
  const problem = seeded.problem;
  if (!problem) {
    throw new Error("Seed generator returned no problem payload");
  }

  const now = new Date().toISOString();

  // Clear previous event children for idempotent demo resets
  await Promise.all([
    deleteByEvent(venueTbl, eventId),
    deleteByEvent(partyTbl, eventId),
    deleteByEvent(guestTbl, eventId),
    deleteByEvent(ruleTbl, eventId),
    deleteByEvent(planTbl, eventId),
    deleteByEvent(rsvpTbl, eventId),
  ]);

  await ddb.send(
    new PutItemCommand({
      TableName: eventTbl,
      Item: toItem({
        id: eventId,
        __typename: "Event",
        name: eventName,
        activeVersion: 1,
        activeRunId: "",
        lastRsvpWindowAt: 0,
        ...(owner ? { owner } : {}),
        createdAt: now,
        updatedAt: now,
      }),
    })
  );

  await ddb.send(
    new PutItemCommand({
      TableName: venueTbl,
      Item: toItem({
        id: `${eventId}__venue`,
        __typename: "Venue",
        eventId,
        widthMeters: Number(problem.venue?.widthMeters || 30),
        heightMeters: Number(problem.venue?.heightMeters || 24),
        tablesJson: JSON.stringify(problem.venue?.tables || []),
        featuresJson: JSON.stringify(problem.venue?.features || []),
        routesJson: JSON.stringify(problem.venue?.stepFreeRoutes || []),
        ...(owner ? { owner } : {}),
        createdAt: now,
        updatedAt: now,
      }),
    })
  );

  await ddb.send(
    new PutItemCommand({
      TableName: ruleTbl,
      Item: toItem({
        id: `${eventId}__rules`,
        __typename: "RuleSet",
        eventId,
        keepApartJson: JSON.stringify(problem.rules?.keepApart || []),
        mustSitTogetherJson: JSON.stringify(problem.rules?.mustSitTogether || []),
        pinsJson: JSON.stringify(problem.rules?.pins || []),
        closedTablesJson: JSON.stringify(problem.rules?.closedTables || []),
        ...(owner ? { owner } : {}),
        createdAt: now,
        updatedAt: now,
      }),
    })
  );

  const partyRows = (problem.parties || []).map((p: any) => ({
    id: `${eventId}__${p.id}`,
    __typename: "Party",
    eventId,
    partyCode: String(p.id),
    name: String(p.name),
    side: String(p.side || "both"),
    closeness: Number(p.closeness ?? 1),
    keepTogether: p.keepTogether ?? true,
    maxSplit: Number(p.maxSplit ?? 2),
    ...(owner ? { owner } : {}),
    createdAt: now,
    updatedAt: now,
  }));

  const guestRows = (problem.guests || []).map((g: any) => ({
    id: `${eventId}__${g.id}`,
    __typename: "Guest",
    eventId,
    guestCode: String(g.id),
    partyId: String(g.partyId),
    name: String(g.name),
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
    meal: String(g.meal || "VEG"),
    pinnedTable: g.pinnedTable ? String(g.pinnedTable) : null,
    ...(owner ? { owner } : {}),
    createdAt: now,
    updatedAt: now,
  }));

  await batchPutItems(partyTbl, partyRows);
  await batchPutItems(guestTbl, guestRows);
  const plan = seeded.baseline;
  await ddb.send(new PutItemCommand({
    TableName: planTbl,
    Item: toItem({
      id: eventId + "__baseline", __typename: "PlanVersion", eventId,
      versionNumber: 1, source: "SOLVE", owner, planS3Key: seeded.planKey,
      assignmentsJson: JSON.stringify(plan.assignments),
      violationsJson: JSON.stringify(plan.violations),
      scoreBreakdownJson: JSON.stringify({ ...plan.scoreBreakdown, baseline: true,
        status: plan.status, wallTimeSeconds: plan.wallTimeSeconds,
        warmRequestsUnmet: plan.warmRequestsUnmet, warmRequestLowerBound: plan.warmRequestLowerBound }),
      createdAt: now, updatedAt: now,
    }),
  }));

  return {
    eventId,
    problemKey: String(seeded.problemKey || `runs/${eventId}/latest/problem.json`),
    partyCount: partyRows.length,
    guestCount: guestRows.length,
    tableCount: Array.isArray(problem.venue?.tables) ? problem.venue.tables.length : 0,
  };
};
