import { DynamoDBClient, GetItemCommand, UpdateItemCommand } from "@aws-sdk/client-dynamodb";

const ddb = new DynamoDBClient({});

export const handler = async (event: {
  detail?: { name: string; status: string; error?: string; cause?: string };
  runId?: string;
  eventId?: string;
  error?: unknown;
  errors?: string[];
}) => {
  const runTbl = process.env.SOLVE_RUN_TABLE!;
  const eventTbl = process.env.EVENT_TABLE!;
  const now = new Date().toISOString();
  if (event.detail) {
    const d = event.detail;
    const { Item } = await ddb.send(new GetItemCommand({
      TableName: runTbl, Key: { id: { S: d.name } }, ConsistentRead: true,
    }));
    if (!Item?.eventId?.S || Item.status?.S === "SUCCEEDED") return;
    event.runId = d.name;
    event.eventId = Item.eventId.S;
    event.errors = [Item.errorMessage?.S || [d.status, d.error, d.cause].filter(Boolean).join(" ")];
  }
  if (!event.runId || !event.eventId) throw new Error("Missing run or event identity");
  const msg = event.errors ? event.errors.join("; ") : JSON.stringify(event.error || "Unknown workflow failure");

  await ddb.send(
    new UpdateItemCommand({
      TableName: runTbl,
      Key: { id: { S: event.runId } },
      UpdateExpression: "SET stage = :st, #s = :status, errorMessage = if_not_exists(errorMessage, :msg), taskToken = :empty, updatedAt = :u",
      ExpressionAttributeNames: { "#s": "status" },
      ExpressionAttributeValues: {
        ":st": { S: "FAILED" },
        ":status": { S: "FAILED" },
        ":msg": { S: msg.slice(0, 1000) },
        ":empty": { S: "" },
        ":u": { S: now },
      },
    })
  );

  // Release event run lock so subsequent solves/repairs can proceed
  await ddb.send(
    new UpdateItemCommand({
      TableName: eventTbl,
      Key: { id: { S: event.eventId } },
      ConditionExpression: "activeRunId = :rid",
      UpdateExpression: "SET activeRunId = :empty, updatedAt = :u",
      ExpressionAttributeValues: {
        ":rid": { S: event.runId },
        ":empty": { S: "" },
        ":u": { S: now },
      },
    })
  ).catch(err => { if (err.name !== "ConditionalCheckFailedException") throw err; });

  return { failedRecorded: true };
};
