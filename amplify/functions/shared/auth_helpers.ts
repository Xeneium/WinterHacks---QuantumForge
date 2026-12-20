import { DynamoDBClient, GetItemCommand } from "@aws-sdk/client-dynamodb";
import { fromItem } from "./ddb_helpers.ts";

export interface CallerIdentity {
  sub: string | null;
  username: string | null;
  groups: string[];
}

export function parseCognitoIdentity(identity: any): CallerIdentity {
  if (!identity || typeof identity !== "object") {
    return { sub: null, username: null, groups: [] };
  }
  const sub = identity.sub ? String(identity.sub) : null;
  const username = identity.username ? String(identity.username) : null;
  const rawGroups = identity.groups ?? identity.claims?.["cognito:groups"];
  let groups: string[] = [];
  if (Array.isArray(rawGroups)) {
    groups = rawGroups.map((g) => String(g));
  } else if (typeof rawGroups === "string" && rawGroups.trim()) {
    groups = rawGroups
      .replace(/^\[|\]$/g, "")
      .split(",")
      .map((s) => s.trim())
      .filter(Boolean);
  }
  return { sub, username, groups };
}

export function formatAmplifyOwner(caller: CallerIdentity): string | null {
  if (caller.sub && caller.username) return `${caller.sub}::${caller.username}`;
  return caller.sub || caller.username || null;
}

export function assertCreateEventCaller(identity: unknown): CallerIdentity {
  const caller = parseCognitoIdentity(identity);
  if (!caller.sub && !caller.username && caller.groups.length === 0) {
    throw new Error("Unauthorized: Cognito identity required");
  }
  if (caller.groups.includes("FamilyViewer") && !caller.groups.includes("Planner")) {
    throw new Error("Forbidden: FamilyViewer role cannot seed or modify events");
  }
  return caller;
}

export async function assertEventAccess(params: {
  ddb?: DynamoDBClient;
  eventTable: string;
  eventId: string;
  identity: unknown;
  requirePlanner?: boolean;
  getEventFn?: (eventId: string) => Promise<Record<string, unknown> | null>;
}): Promise<{ caller: CallerIdentity; eventItem: Record<string, unknown> }> {
  const caller = parseCognitoIdentity(params.identity);
  if (!caller.sub && !caller.username && caller.groups.length === 0) {
    throw new Error("Unauthorized: Cognito identity required");
  }

  let evt: Record<string, unknown> | null = null;
  if (params.getEventFn) {
    evt = await params.getEventFn(params.eventId);
  } else {
    const client = params.ddb ?? new DynamoDBClient({});
    const res = await client.send(
      new GetItemCommand({
        TableName: params.eventTable,
        Key: { id: { S: params.eventId } },
      })
    );
    evt = res.Item ? fromItem(res.Item) : null;
  }

  if (!evt || !evt.id) {
    throw new Error(`Event not found: ${params.eventId}`);
  }

  const isPlanner = caller.groups.includes("Planner");
  const isViewer = caller.groups.includes("FamilyViewer");
  const evtOwner = evt.owner ? String(evt.owner) : "";
  const isOwner = Boolean(
    evtOwner &&
      ((caller.sub && (evtOwner === caller.sub || evtOwner.startsWith(`${caller.sub}::`))) ||
        (caller.username && (evtOwner === caller.username || evtOwner.endsWith(`::${caller.username}`))))
  );

  if (params.requirePlanner) {
    if (!isPlanner && !isOwner) {
      throw new Error("Forbidden: Planner group or event owner required");
    }
  } else if (!isPlanner && !isViewer && !isOwner) {
    throw new Error("Forbidden: caller does not have access to this event");
  }

  return { caller, eventItem: evt };
}
