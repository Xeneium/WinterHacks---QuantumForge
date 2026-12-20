import {
  DeleteItemCommand,
  DynamoDBClient,
  PutItemCommand,
  ScanCommand,
  UpdateItemCommand,
} from "@aws-sdk/client-dynamodb";
import { GetObjectCommand, PutObjectCommand, S3Client } from "@aws-sdk/client-s3";
import { fromItem, toItem } from "./ddb_helpers.ts";

// Bound concurrent writes so large repairs do not serialize hundreds of network trips.
async function writeRows<T>(rows: T[], write: (row: T) => Promise<void>) {
  for (let i = 0; i < rows.length; i += 12) {
    await Promise.all(rows.slice(i, i + 12).map(write));
  }
}

export async function syncPersistedArtifacts(params: {
  ddb: DynamoDBClient;
  s3: S3Client;
  eventId: string;
  s3Bucket: string;
  planKey: string;
  planJson: Record<string, unknown>;
  problemKey?: string;
  source: "SOLVE" | "REPAIR" | "MANUAL";
  owner?: string | null;
  now: string;
}): Promise<void> {
  const { ddb, s3, eventId, s3Bucket, problemKey, planJson, source, owner, now } = params;

  // Always keep runs/{eventId}/latest/plan.json current for downstream validators & exporters
  await s3.send(
    new PutObjectCommand({
      Bucket: s3Bucket,
      Key: `runs/${eventId}/latest/plan.json`,
      Body: JSON.stringify(planJson),
      ContentType: "application/json",
      ServerSideEncryption: "AES256",
    })
  );

  if (!problemKey) return;

  const probObj = await s3.send(new GetObjectCommand({ Bucket: s3Bucket, Key: problemKey }));
  const probStr = await probObj.Body!.transformToString("utf-8");
  const probJson = JSON.parse(probStr) as {
    parties?: Array<Record<string, unknown>>;
    guests?: Array<Record<string, unknown>>;
  };

  await s3.send(
    new PutObjectCommand({
      Bucket: s3Bucket,
      Key: `runs/${eventId}/latest/problem.json`,
      Body: probStr,
      ContentType: "application/json",
      ServerSideEncryption: "AES256",
    })
  );

  if (source !== "REPAIR") return;

  // Mark pending RSVP changes as APPLIED after a successful persisted repair
  const rsvpTbl = process.env.RSVP_CHANGE_TABLE;
  if (rsvpTbl) {
    const rsvpRes = await ddb.send(
      new ScanCommand({
        TableName: rsvpTbl,
        FilterExpression: "eventId = :eid AND (#st = :q OR #st = :p)",
        ExpressionAttributeNames: { "#st": "status" },
        ExpressionAttributeValues: {
          ":eid": { S: eventId },
          ":q": { S: "QUEUED" },
          ":p": { S: "PROCESSING" },
        },
      })
    );
    for (const raw of rsvpRes.Items || []) {
      const item = fromItem(raw);
      if (!item.id) continue;
      await ddb.send(
        new UpdateItemCommand({
          TableName: rsvpTbl,
          Key: { id: { S: String(item.id) } },
          UpdateExpression: "SET #st = :a, updatedAt = :u",
          ExpressionAttributeNames: { "#st": "status" },
          ExpressionAttributeValues: {
            ":a": { S: "APPLIED" },
            ":u": { S: now },
          },
        })
      );
    }
  }

  // Upsert repaired Party & Guest rows in DynamoDB so AppSync UI queries match latest/problem.json
  const partyTbl = process.env.PARTY_TABLE;
  const guestTbl = process.env.GUEST_TABLE;
  if (partyTbl && Array.isArray(probJson.parties)) {
    const existingParties = await scanByEvent(ddb, partyTbl, eventId);
    const byCode = new Map<string, string>();
    for (const p of existingParties) {
      byCode.set(String(p.partyCode || p.id), String(p.id));
    }
    const nextPartyCodes = new Set(probJson.parties.map((p) => String(p.id)));
    for (const [code, ddbId] of byCode.entries()) {
      if (!nextPartyCodes.has(code)) {
        await ddb.send(new DeleteItemCommand({ TableName: partyTbl, Key: { id: { S: ddbId } } }));
      }
    }
    await writeRows(probJson.parties, async (p) => {
      const code = String(p.id);
      const ddbId = byCode.get(code) || `${eventId}__${code}`;
      await ddb.send(
        new PutItemCommand({
          TableName: partyTbl,
          Item: toItem({
            id: ddbId,
            __typename: "Party",
            eventId,
            partyCode: code,
            name: String(p.name || code),
            side: String(p.side || "both"),
            closeness: Number(p.closeness ?? 1),
            keepTogether: p.keepTogether ?? true,
            maxSplit: Number(p.maxSplit ?? 2),
            ...(owner ? { owner } : {}),
            createdAt: now,
            updatedAt: now,
          }),
        })
      );
    });
  }

  if (guestTbl && Array.isArray(probJson.guests)) {
    const existingGuests = await scanByEvent(ddb, guestTbl, eventId);
    const byCode = new Map<string, string>();
    for (const g of existingGuests) {
      byCode.set(String(g.guestCode || g.id), String(g.id));
    }
    const nextGuestCodes = new Set(probJson.guests.map((g) => String(g.id)));
    for (const [code, ddbId] of byCode.entries()) {
      if (!nextGuestCodes.has(code)) {
        await ddb.send(new DeleteItemCommand({ TableName: guestTbl, Key: { id: { S: ddbId } } }));
      }
    }
    await writeRows(probJson.guests, async (g) => {
      const code = String(g.id);
      const ddbId = byCode.get(code) || `${eventId}__${code}`;
      await ddb.send(
        new PutItemCommand({
          TableName: guestTbl,
          Item: toItem({
            id: ddbId,
            __typename: "Guest",
            eventId,
            guestCode: code,
            partyId: String(g.partyId),
            name: String(g.name || code),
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
          }),
        })
      );
    });
  }
}

async function scanByEvent(
  ddb: DynamoDBClient,
  tableName: string,
  eventId: string
): Promise<Record<string, unknown>[]> {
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
