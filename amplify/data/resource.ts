import { type ClientSchema, a, defineData } from "@aws-amplify/backend";
import { approveRepairFn } from "../functions/approve-repair/resource";
import { chooseRelaxationFn } from "../functions/choose-relaxation/resource";
import { exportPlanFn } from "../functions/export-plan/resource";
import { parseRulesFn } from "../functions/parse-rules/resource";
import { rebalanceDisruptionFn } from "../functions/rebalance-disruption/resource";
import { seedDemoFn } from "../functions/seed-demo/resource";
import { startSolveFn } from "../functions/start-solve/resource";
import { submitRsvpFn } from "../functions/submit-rsvp/resource";
import { validatePlanFn } from "../functions/validate-plan/resource";

const schema = a.schema({
  Event: a
    .model({
      name: a.string().required(),
      activeVersion: a.integer().default(0),
      activeRunId: a.string(),
      lastRsvpWindowAt: a.integer(),
      venues: a.hasMany("Venue", "eventId"),
      parties: a.hasMany("Party", "eventId"),
      guests: a.hasMany("Guest", "eventId"),
      ruleSets: a.hasMany("RuleSet", "eventId"),
      solveRuns: a.hasMany("SolveRun", "eventId"),
      planVersions: a.hasMany("PlanVersion", "eventId"),
      rsvpChanges: a.hasMany("RsvpChange", "eventId"),
      inviteTokens: a.hasMany("GuestInviteToken", "eventId"),
    })
    .authorization((allow) => [
      allow.owner(),
      allow.groups(["Planner"]),
      allow.groups(["FamilyViewer"]).to(["read"]),
    ]),

  Venue: a
    .model({
      eventId: a.id().required(),
      event: a.belongsTo("Event", "eventId"),
      widthMeters: a.float().required(),
      heightMeters: a.float().required(),
      tablesJson: a.json().required(),
      featuresJson: a.json().required(),
      routesJson: a.json(),
    })
    .authorization((allow) => [
      allow.owner(),
      allow.groups(["Planner"]),
      allow.groups(["FamilyViewer"]).to(["read"]),
    ]),

  Party: a
    .model({
      eventId: a.id().required(),
      event: a.belongsTo("Event", "eventId"),
      partyCode: a.string().required(),
      name: a.string().required(),
      side: a.enum(["bride", "groom", "both"]),
      closeness: a.integer().required(),
      keepTogether: a.boolean().default(true),
      maxSplit: a.integer().default(2),
    })
    .authorization((allow) => [
      allow.owner(),
      allow.groups(["Planner"]),
      allow.groups(["FamilyViewer"]).to(["read"]),
    ]),

  Guest: a
    .model({
      eventId: a.id().required(),
      event: a.belongsTo("Event", "eventId"),
      guestCode: a.string().required(),
      partyId: a.string().required(),
      name: a.string().required(),
      age: a.integer().required(),
      wheelchair: a.boolean().default(false),
      walker: a.boolean().default(false),
      lowMobility: a.boolean().default(false),
      infant: a.boolean().default(false),
      prefersWarm: a.boolean().default(false),
      needsConfirmedByOrganizer: a.boolean().default(false),
      coldSensitive: a.boolean().default(false),
      needsRestroomAccess: a.boolean().default(false),
      isParent: a.boolean().default(false),
      meal: a.string().default("VEG"),
      pinnedTable: a.string(),
    })
    .authorization((allow) => [
      allow.owner(),
      allow.groups(["Planner"]),
      allow.groups(["FamilyViewer"]).to(["read"]),
    ]),

  RuleSet: a
    .model({
      eventId: a.id().required(),
      event: a.belongsTo("Event", "eventId"),
      keepApartJson: a.json(),
      mustSitTogetherJson: a.json(),
      pinsJson: a.json(),
      closedTablesJson: a.json(),
    })
    .authorization((allow) => [
      allow.owner(),
      allow.groups(["Planner"]),
      allow.groups(["FamilyViewer"]).to(["read"]),
    ]),

  SolveRun: a
    .model({
      eventId: a.id().required(),
      event: a.belongsTo("Event", "eventId"),
      runType: a.enum(["SOLVE", "REPAIR"]),
      status: a.enum(["PENDING", "RUNNING", "WAITING_APPROVAL", "WAITING_RELAXATION", "SUCCEEDED", "FAILED"]),
      stage: a.string().required(),
      executionArn: a.string(),
      profileScoresJson: a.json(),
      taskToken: a.string(),
      pendingDiffJson: a.json(),
      pendingDiagnosisJson: a.json(),
      errorMessage: a.string(),
    })
    .authorization((allow) => [
      allow.owner(),
      allow.groups(["Planner"]),
      allow.groups(["FamilyViewer"]).to(["read"]),
    ]),

  PlanVersion: a
    .model({
      eventId: a.id().required(),
      event: a.belongsTo("Event", "eventId"),
      versionNumber: a.integer().required(),
      parentVersion: a.integer(),
      source: a.enum(["SOLVE", "REPAIR", "MANUAL"]),
      assignmentsJson: a.json().required(),
      scoreBreakdownJson: a.json().required(),
      violationsJson: a.json().required(),
      explanationsJson: a.json(),
      diffJson: a.json(),
      planS3Key: a.string(),
    })
    .authorization((allow) => [
      allow.owner(),
      allow.groups(["Planner"]),
      allow.groups(["FamilyViewer"]).to(["read"]),
    ]),

  RsvpChange: a
    .model({
      eventId: a.id().required(),
      event: a.belongsTo("Event", "eventId"),
      changeType: a.enum(["ADD_PARTY", "CHANGE_HEADCOUNT", "CANCEL_PARTY", "ADD_WHEELCHAIR", "ADD_ELDER"]),
      payloadJson: a.json().required(),
      status: a.enum(["QUEUED", "PROCESSING", "APPLIED", "REJECTED"]),
      windowBucket: a.integer().required(),
    })
    .authorization((allow) => [
      allow.owner(),
      allow.groups(["Planner"]),
      allow.groups(["FamilyViewer"]).to(["read"]),
    ]),

  GuestInviteToken: a
    .model({
      eventId: a.id().required(),
      event: a.belongsTo("Event", "eventId"),
      tokenHash: a.string().required(),
      partyId: a.string().required(),
      expiresAt: a.string().required(),
      used: a.boolean().default(false),
    })
    .authorization((allow) => [allow.owner(), allow.groups(["Planner"])]),

  StartRunOutput: a.customType({
    runId: a.id().required(),
    executionArn: a.string(),
    status: a.string().required(),
    batched: a.boolean().default(false),
  }),

  TaskDecisionOutput: a.customType({
    runId: a.id().required(),
    ok: a.boolean().required(),
    message: a.string().required(),
  }),

  ValidatePlanOutput: a.customType({
    valid: a.boolean().required(),
    violationsJson: a.string().required(),
    versionNumber: a.integer(),
  }),

  ExportPlanOutput: a.customType({
    url: a.string().required(),
    filename: a.string().required(),
    s3Key: a.string().required(),
    expiresInSeconds: a.integer().required(),
  }),

  SeedDemoOutput: a.customType({
    eventId: a.id().required(),
    problemKey: a.string().required(),
    partyCount: a.integer().required(),
    guestCount: a.integer().required(),
    tableCount: a.integer().required(),
  }),

  RebalanceOutput: a.customType({
    feasible: a.boolean().required(),
    versionNumber: a.integer().required(),
    violationsJson: a.string().required(),
  }),

  startSolve: a
    .mutation()
    .arguments({
      eventId: a.id().required(),
      weightProfile: a.string(),
    })
    .returns(a.ref("StartRunOutput"))
    .handler(a.handler.function(startSolveFn))
    .authorization((allow) => [allow.authenticated(), allow.groups(["Planner"])]),

  submitRsvpChange: a
    .mutation()
    .arguments({
      eventId: a.id().required(),
      changeType: a.string().required(),
      payloadJson: a.string().required(),
      rsvpToken: a.string(),
    })
    .returns(a.ref("StartRunOutput"))
    .handler(a.handler.function(submitRsvpFn))
    .authorization((allow) => [allow.authenticated(), allow.groups(["Planner"]), allow.publicApiKey()]),

  approveRepair: a
    .mutation()
    .arguments({
      eventId: a.id().required(),
      runId: a.id().required(),
      baseVersion: a.integer().required(),
      approved: a.boolean().required(),
    })
    .returns(a.ref("TaskDecisionOutput"))
    .handler(a.handler.function(approveRepairFn))
    .authorization((allow) => [allow.authenticated(), allow.groups(["Planner"])]),

  chooseRelaxation: a
    .mutation()
    .arguments({
      eventId: a.id().required(),
      runId: a.id().required(),
      relaxationJson: a.string().required(),
    })
    .returns(a.ref("TaskDecisionOutput"))
    .handler(a.handler.function(chooseRelaxationFn))
    .authorization((allow) => [allow.authenticated(), allow.groups(["Planner"])]),

  validatePlan: a
    .mutation()
    .arguments({
      eventId: a.id().required(),
      planJson: a.string().required(),
      persistIfValid: a.boolean(),
    })
    .returns(a.ref("ValidatePlanOutput"))
    .handler(a.handler.function(validatePlanFn))
    .authorization((allow) => [allow.authenticated(), allow.groups(["Planner"])]),

  parseRulesWithBedrock: a
    .mutation()
    .arguments({
      eventId: a.id().required(),
      promptText: a.string().required(),
    })
    .returns(a.string())
    .handler(a.handler.function(parseRulesFn))
    .authorization((allow) => [allow.authenticated(), allow.groups(["Planner"])]),

  exportPlan: a
    .mutation()
    .arguments({
      eventId: a.id().required(),
      exportType: a.string().required(),
    })
    .returns(a.ref("ExportPlanOutput"))
    .handler(a.handler.function(exportPlanFn))
    .authorization((allow) => [allow.authenticated(), allow.groups(["Planner", "FamilyViewer"])]),

  seedDemoEvent: a
    .mutation()
    .arguments({
      eventId: a.id(),
      eventName: a.string(),
    })
    .returns(a.ref("SeedDemoOutput"))
    .handler(a.handler.function(seedDemoFn))
    .authorization((allow) => [allow.authenticated(), allow.groups(["Planner"])]),

  rebalanceDisruption: a
    .mutation()
    .arguments({
      eventId: a.id().required(),
      venueJson: a.string(),
      closedTablesJson: a.string(),
    })
    .returns(a.ref("RebalanceOutput"))
    .handler(a.handler.function(rebalanceDisruptionFn))
    .authorization((allow) => [allow.authenticated(), allow.groups(["Planner"])]),
});

export type Schema = ClientSchema<typeof schema>;

export const data = defineData({
  schema,
  authorizationModes: {
    defaultAuthorizationMode: "userPool",
    apiKeyAuthorizationMode: {
      expiresInDays: 7,
    },
  },
});
