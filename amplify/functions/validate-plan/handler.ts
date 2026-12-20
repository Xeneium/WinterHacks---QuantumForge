import {
  DynamoDBClient,
  GetItemCommand,
  PutItemCommand,
  UpdateItemCommand,
} from "@aws-sdk/client-dynamodb";
import { InvokeCommand, LambdaClient } from "@aws-sdk/client-lambda";
import { PutObjectCommand, S3Client } from "@aws-sdk/client-s3";
import crypto from "node:crypto";
import type { Schema } from "../../data/resource";
import { assertEventAccess } from "../shared/auth_helpers";
import { fromItem, toItem } from "../shared/ddb_helpers";
import { buildOptimisticVersionCondition } from "../shared/rsvp_batching";

const ddb = new DynamoDBClient({});
const lambdaClient = new LambdaClient({});
const s3 = new S3Client({});

export const handler: Schema["validatePlan"]["functionHandler"] = async (event) => {
  const { eventId, planJson, persistIfValid } = event.arguments;
  const bucket = process.env.ARTIFACTS_BUCKET!;
  const pickBestArn = process.env.PICK_BEST_LAMBDA_ARN!;
  const eventTbl = process.env.EVENT_TABLE;
  const planTbl = process.env.PLAN_VERSION_TABLE;
  const latestProblemKey = `runs/${eventId}/latest/problem.json`;

  if (event.identity && eventTbl) {
    await assertEventAccess({
      ddb,
      eventTable: eventTbl,
      eventId,
      identity: event.identity,
      requirePlanner: Boolean(persistIfValid),
    });
  }

  const candidateKey = `runs/${eventId}/manual_check_${crypto.randomUUID()}.json`;
  await s3.send(
    new PutObjectCommand({
      Bucket: bucket,
      Key: candidateKey,
      Body: planJson,
      ContentType: "application/json",
      ServerSideEncryption: "AES256",
    })
  );

  const resp = await lambdaClient.send(
    new InvokeCommand({
      FunctionName: pickBestArn,
      Payload: Buffer.from(
        JSON.stringify({
          s3Bucket: bucket,
          problemKey: latestProblemKey,
          candidates: [{ profile: "manual", planKey: candidateKey }],
        })
      ),
    })
  );

  const parsed = resp.Payload ? JSON.parse(Buffer.from(resp.Payload).toString("utf8")) : { feasible: false };
  const violations = parsed.violations || [];
  const valid = Boolean(parsed.feasible) && !violations.some((v: any) => v.severity === "HARD");

  let persistedVersion: number | null = null;
  if (persistIfValid && valid && eventTbl && planTbl) {
    const parsedPlan = JSON.parse(planJson);
    const now = new Date().toISOString();
    const evtRes = await ddb.send(new GetItemCommand({ TableName: eventTbl, Key: { id: { S: eventId } } }));
    const evt = fromItem(evtRes.Item);
    const currentVer = Number(evt.activeVersion ?? 0);
    const nextVer = currentVer + 1;
    const optLock = buildOptimisticVersionCondition(currentVer);

    const updatedPlan = {
      ...parsedPlan,
      versionNumber: nextVer,
      parentVersion: currentVer > 0 ? currentVer : null,
      source: "MANUAL",
    };

    await s3.send(
      new PutObjectCommand({
        Bucket: bucket,
        Key: `runs/${eventId}/latest/plan.json`,
        Body: JSON.stringify(updatedPlan),
        ContentType: "application/json",
        ServerSideEncryption: "AES256",
      })
    );

    await ddb.send(
      new PutItemCommand({
        TableName: planTbl,
        Item: toItem({
          id: `pv_${crypto.randomUUID()}`,
          __typename: "PlanVersion",
          eventId,
          versionNumber: nextVer,
          parentVersion: currentVer > 0 ? currentVer : null,
          source: "MANUAL",
          assignmentsJson: JSON.stringify(updatedPlan.assignments || {}),
          scoreBreakdownJson: JSON.stringify(updatedPlan.scoreBreakdown || {}),
          violationsJson: JSON.stringify(updatedPlan.violations || []),
          explanationsJson: updatedPlan.explanations ? JSON.stringify(updatedPlan.explanations) : null,
          diffJson: updatedPlan.diff ? JSON.stringify(updatedPlan.diff) : null,
          planS3Key: `runs/${eventId}/latest/plan.json`,
          ...(evt.owner ? { owner: String(evt.owner) } : {}),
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
    persistedVersion = nextVer;
  }

  return {
    valid,
    violationsJson: JSON.stringify(violations),
    ...(persistedVersion !== null ? { versionNumber: persistedVersion } : {}),
  };
};
