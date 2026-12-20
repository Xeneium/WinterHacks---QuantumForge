import { DynamoDBClient } from "@aws-sdk/client-dynamodb";
import { InvokeCommand, LambdaClient } from "@aws-sdk/client-lambda";
import type { Schema } from "../../data/resource";
import { assertEventAccess } from "../shared/auth_helpers";

const ddb = new DynamoDBClient({});
const lambdaClient = new LambdaClient({});

export const handler: Schema["exportPlan"]["functionHandler"] = async (event) => {
  const { eventId, exportType } = event.arguments;
  const eventTbl = process.env.EVENT_TABLE!;
  const bucket = process.env.ARTIFACTS_BUCKET!;
  const exportPyArn = process.env.EXPORT_PLAN_LAMBDA_ARN!;

  await assertEventAccess({
    ddb,
    eventTable: eventTbl,
    eventId,
    identity: event.identity,
    requirePlanner: false,
  });

  const resp = await lambdaClient.send(
    new InvokeCommand({
      FunctionName: exportPyArn,
      Payload: Buffer.from(
        JSON.stringify({
          s3Bucket: bucket,
          eventId,
          exportType: exportType || "pdf",
        })
      ),
    })
  );

  if (resp.FunctionError) {
    const errText = resp.Payload ? Buffer.from(resp.Payload).toString("utf8") : resp.FunctionError;
    throw new Error(`Export failed: ${errText}`);
  }

  const parsed = resp.Payload ? JSON.parse(Buffer.from(resp.Payload).toString("utf8")) : {};
  if (!parsed.url) {
    throw new Error(parsed.errorMessage || "Export Lambda returned no presigned URL");
  }

  return {
    url: String(parsed.url),
    filename: String(parsed.filename || "export.bin"),
    s3Key: String(parsed.s3Key || ""),
    expiresInSeconds: Number(parsed.expiresInSeconds || 300),
  };
};
