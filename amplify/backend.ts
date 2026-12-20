import { defineBackend } from "@aws-amplify/backend";
import { Duration, Stack } from "aws-cdk-lib";
import * as cloudwatch from "aws-cdk-lib/aws-cloudwatch";
import * as iam from "aws-cdk-lib/aws-iam";
import * as lambda from "aws-cdk-lib/aws-lambda";
import * as path from "node:path";
import { fileURLToPath } from "node:url";

import { auth } from "./auth/resource";
import { data } from "./data/resource";
import { approveRepairFn } from "./functions/approve-repair/resource";
import { chooseRelaxationFn } from "./functions/choose-relaxation/resource";
import { exportPlanFn } from "./functions/export-plan/resource";
import { loadBaseAndApplyFn } from "./functions/load-base-and-apply/resource";
import { markRunFailedFn } from "./functions/mark-run-failed/resource";
import { parseRulesFn } from "./functions/parse-rules/resource";
import { persistPlanFn } from "./functions/persist-plan/resource";
import { rebalanceDisruptionFn } from "./functions/rebalance-disruption/resource";
import { recordProgressFn } from "./functions/record-progress/resource";
import { seedDemoFn } from "./functions/seed-demo/resource";
import { startSolveFn } from "./functions/start-solve/resource";
import { stepTokenBridgeFn } from "./functions/step-token-bridge/resource";
import { submitRsvpFn } from "./functions/submit-rsvp/resource";
import { validatePlanFn } from "./functions/validate-plan/resource";
import { storage } from "./storage/resource";
import { ShaadiWorkflowsConstruct } from "./workflows/state_machines";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const backend = defineBackend({
  auth,
  data,
  storage,
  startSolveFn,
  submitRsvpFn,
  approveRepairFn,
  chooseRelaxationFn,
  validatePlanFn,
  parseRulesFn,
  exportPlanFn,
  seedDemoFn,
  rebalanceDisruptionFn,
  recordProgressFn,
  persistPlanFn,
  markRunFailedFn,
  loadBaseAndApplyFn,
  stepTokenBridgeFn,
});

const orchStack = backend.createStack("ShaadiStepFunctionsStack");
const bucket = backend.storage.resources.bucket;
const tables = backend.data.resources.tables;

const workflows = new ShaadiWorkflowsConstruct(orchStack, "ShaadiWorkflows", {
  artifactsBucket: bucket,
  pythonCodeDir: path.resolve(__dirname, "../services/seating_core"),
  recordProgressFn: backend.recordProgressFn.resources.lambda,
  persistPlanFn: backend.persistPlanFn.resources.lambda,
  markRunFailedFn: backend.markRunFailedFn.resources.lambda,
  proposeRelaxationsFn: backend.stepTokenBridgeFn.resources.lambda,
  requestApprovalFn: backend.stepTokenBridgeFn.resources.lambda,
  loadBaseAndApplyFn: backend.loadBaseAndApplyFn.resources.lambda,
});

// Helper to wire common DynamoDB + S3 environment variables to TS glue Lambdas
const tableEnv: Record<string, string> = {
  EVENT_TABLE: tables.Event.tableName,
  VENUE_TABLE: tables.Venue.tableName,
  PARTY_TABLE: tables.Party.tableName,
  GUEST_TABLE: tables.Guest.tableName,
  RULESET_TABLE: tables.RuleSet.tableName,
  SOLVE_RUN_TABLE: tables.SolveRun.tableName,
  PLAN_VERSION_TABLE: tables.PlanVersion.tableName,
  RSVP_CHANGE_TABLE: tables.RsvpChange.tableName,
  INVITE_TOKEN_TABLE: tables.GuestInviteToken.tableName,
  ARTIFACTS_BUCKET: bucket.bucketName,
  SOLVE_STATE_MACHINE_ARN: workflows.solveStateMachine.stateMachineArn,
  REPAIR_STATE_MACHINE_ARN: workflows.repairStateMachine.stateMachineArn,
};

const glueLambdas = [
  backend.startSolveFn.resources.lambda as lambda.Function,
  backend.submitRsvpFn.resources.lambda as lambda.Function,
  backend.approveRepairFn.resources.lambda as lambda.Function,
  backend.chooseRelaxationFn.resources.lambda as lambda.Function,
  backend.validatePlanFn.resources.lambda as lambda.Function,
  backend.exportPlanFn.resources.lambda as lambda.Function,
  backend.seedDemoFn.resources.lambda as lambda.Function,
  backend.rebalanceDisruptionFn.resources.lambda as lambda.Function,
  backend.recordProgressFn.resources.lambda as lambda.Function,
  backend.persistPlanFn.resources.lambda as lambda.Function,
  backend.markRunFailedFn.resources.lambda as lambda.Function,
  backend.loadBaseAndApplyFn.resources.lambda as lambda.Function,
  backend.stepTokenBridgeFn.resources.lambda as lambda.Function,
];

for (const fn of glueLambdas) {
  for (const [k, v] of Object.entries(tableEnv)) {
    fn.addEnvironment(k, v);
  }
}

// Least-privilege DynamoDB grants
const startSolveL = backend.startSolveFn.resources.lambda;
tables.Event.grantReadWriteData(startSolveL);
tables.Venue.grantReadData(startSolveL);
tables.Party.grantReadData(startSolveL);
tables.Guest.grantReadData(startSolveL);
tables.RuleSet.grantReadData(startSolveL);
tables.SolveRun.grantReadWriteData(startSolveL);
bucket.grantReadWrite(startSolveL, "runs/*");
workflows.solveStateMachine.grantStartExecution(startSolveL);

const submitRsvpL = backend.submitRsvpFn.resources.lambda;
tables.GuestInviteToken.grantReadWriteData(submitRsvpL);
tables.RsvpChange.grantReadWriteData(submitRsvpL);
tables.Event.grantReadWriteData(submitRsvpL);
tables.SolveRun.grantReadWriteData(submitRsvpL);
workflows.repairStateMachine.grantStartExecution(submitRsvpL);

const approveL = backend.approveRepairFn.resources.lambda;
tables.Event.grantReadData(approveL);
tables.SolveRun.grantReadData(approveL);
approveL.addToRolePolicy(
  new iam.PolicyStatement({
    actions: ["states:SendTaskSuccess", "states:SendTaskFailure"],
    resources: [
      workflows.solveStateMachine.stateMachineArn,
      workflows.repairStateMachine.stateMachineArn,
    ],
  })
);

const relaxL = backend.chooseRelaxationFn.resources.lambda;
tables.SolveRun.grantReadData(relaxL);
relaxL.addToRolePolicy(
  new iam.PolicyStatement({
    actions: ["states:SendTaskSuccess", "states:SendTaskFailure"],
    resources: [
      workflows.solveStateMachine.stateMachineArn,
      workflows.repairStateMachine.stateMachineArn,
    ],
  })
);

const validateL = backend.validatePlanFn.resources.lambda as lambda.Function;
const pickBestPyFn = workflows.pythonFunctions[3];
validateL.addEnvironment("PICK_BEST_LAMBDA_ARN", pickBestPyFn.functionArn);
bucket.grantReadWrite(validateL, "runs/*");
tables.Event.grantReadWriteData(validateL);
tables.PlanVersion.grantReadWriteData(validateL);
pickBestPyFn.grantInvoke(validateL);

const exportL = backend.exportPlanFn.resources.lambda as lambda.Function;
exportL.addEnvironment("EXPORT_PLAN_LAMBDA_ARN", workflows.exportPlanPyFn.functionArn);
tables.Event.grantReadData(exportL);
workflows.exportPlanPyFn.grantInvoke(exportL);

const seedL = backend.seedDemoFn.resources.lambda as lambda.Function;
seedL.addEnvironment("SEED_PROBLEM_LAMBDA_ARN", workflows.seedProblemPyFn.functionArn);
tables.Event.grantReadWriteData(seedL);
tables.Venue.grantReadWriteData(seedL);
tables.Party.grantReadWriteData(seedL);
tables.Guest.grantReadWriteData(seedL);
tables.RuleSet.grantReadWriteData(seedL);
tables.PlanVersion.grantReadWriteData(seedL);
tables.RsvpChange.grantReadWriteData(seedL);
workflows.seedProblemPyFn.grantInvoke(seedL);

const rebalanceL = backend.rebalanceDisruptionFn.resources.lambda as lambda.Function;
rebalanceL.addEnvironment("REPAIR_VIOLATIONS_LAMBDA_ARN", workflows.repairViolationsPyFn.functionArn);
tables.Event.grantReadWriteData(rebalanceL);
tables.Venue.grantReadData(rebalanceL);
tables.Party.grantReadWriteData(rebalanceL);
tables.Guest.grantReadWriteData(rebalanceL);
tables.RuleSet.grantReadData(rebalanceL);
tables.PlanVersion.grantReadWriteData(rebalanceL);
bucket.grantReadWrite(rebalanceL, "runs/*");
workflows.repairViolationsPyFn.grantInvoke(rebalanceL);

tables.SolveRun.grantReadWriteData(backend.recordProgressFn.resources.lambda);
tables.Event.grantReadWriteData(backend.persistPlanFn.resources.lambda);
tables.PlanVersion.grantReadWriteData(backend.persistPlanFn.resources.lambda);
tables.SolveRun.grantReadWriteData(backend.persistPlanFn.resources.lambda);
tables.RsvpChange.grantReadWriteData(backend.persistPlanFn.resources.lambda);
tables.Party.grantReadWriteData(backend.persistPlanFn.resources.lambda);
tables.Guest.grantReadWriteData(backend.persistPlanFn.resources.lambda);
bucket.grantReadWrite(backend.persistPlanFn.resources.lambda, "runs/*");

tables.SolveRun.grantReadWriteData(backend.markRunFailedFn.resources.lambda);
tables.Event.grantReadWriteData(backend.markRunFailedFn.resources.lambda);

tables.Event.grantReadData(backend.loadBaseAndApplyFn.resources.lambda);
tables.PlanVersion.grantReadData(backend.loadBaseAndApplyFn.resources.lambda);
tables.RsvpChange.grantReadData(backend.loadBaseAndApplyFn.resources.lambda);

tables.SolveRun.grantReadWriteData(backend.stepTokenBridgeFn.resources.lambda);
bucket.grantRead(backend.stepTokenBridgeFn.resources.lambda, "runs/*");

// Optional Stretch: Bedrock rule parsing scoped to foundation models in current region
const parseRulesL = backend.parseRulesFn.resources.lambda as lambda.Function;
const region = Stack.of(orchStack).region;
parseRulesL.addToRolePolicy(
  new iam.PolicyStatement({
    actions: ["bedrock:InvokeModel"],
    resources: [`arn:aws:bedrock:${region}::foundation-model/anthropic.claude-3-5-sonnet-*`],
  })
);

// CloudWatch Alarms on failed executions and solver timeouts / high duration
const solveFailAlarm = new cloudwatch.Alarm(orchStack, "SolveFailedExecutionAlarm", {
  alarmName: "shaadi-solve-workflow-failed",
  metric: workflows.solveStateMachine.metricFailed({ period: Duration.minutes(5) }),
  threshold: 1,
  evaluationPeriods: 1,
});

const repairFailAlarm = new cloudwatch.Alarm(orchStack, "RepairFailedExecutionAlarm", {
  alarmName: "shaadi-repair-workflow-failed",
  metric: workflows.repairStateMachine.metricFailed({ period: Duration.minutes(5) }),
  threshold: 1,
  evaluationPeriods: 1,
});

const solverTimeoutAlarm = new cloudwatch.Alarm(orchStack, "SolverTimeoutAlarm", {
  alarmName: "shaadi-solver-duration-high",
  metric: new cloudwatch.Metric({
    namespace: "ShaadiSeatingSolver",
    metricName: "SolverWallTimeSeconds",
    statistic: "Maximum",
    period: Duration.minutes(5),
  }),
  threshold: 60,
  evaluationPeriods: 1,
});

const eventLockHeldAlarm = new cloudwatch.Alarm(orchStack, "EventLockHeldAlarm", {
  alarmName: "shaadi-event-lock-held",
  metric: workflows.solveStateMachine.metricTime({
    period: Duration.minutes(5),
    statistic: "Maximum",
  }),
  threshold: 180000,
  evaluationPeriods: 1,
});

const dashboard = new cloudwatch.Dashboard(orchStack, "ShaadiSeatingDashboard", {
  dashboardName: "Baithak-Shaadi-Seating-Ops",
});
dashboard.addWidgets(
  new cloudwatch.GraphWidget({
    title: "Step Functions Executions (Solve & Repair)",
    left: [
      workflows.solveStateMachine.metricSucceeded({ period: Duration.minutes(5) }),
      workflows.solveStateMachine.metricFailed({ period: Duration.minutes(5) }),
      workflows.repairStateMachine.metricSucceeded({ period: Duration.minutes(5) }),
      workflows.repairStateMachine.metricFailed({ period: Duration.minutes(5) }),
    ],
  }),
  new cloudwatch.GraphWidget({
    title: "Solver Duration & Execution Latency",
    left: [
      new cloudwatch.Metric({
        namespace: "ShaadiSeatingSolver",
        metricName: "SolverWallTimeSeconds",
        statistic: "p95",
        period: Duration.minutes(5),
      }),
    ],
    right: [
      workflows.solveStateMachine.metricTime({ period: Duration.minutes(5), statistic: "p95" }),
      workflows.repairStateMachine.metricTime({ period: Duration.minutes(5), statistic: "p95" }),
    ],
  }),
  new cloudwatch.GraphWidget({
    title: "OR-Tools Conflicts & Repair Escalation",
    left: [
      new cloudwatch.Metric({
        namespace: "ShaadiSeatingSolver",
        metricName: "SolverHardConflicts",
        statistic: "Sum",
        period: Duration.minutes(5),
      }),
    ],
  })
);

backend.addOutput({
  custom: {
    region,
    solveStateMachineArn: workflows.solveStateMachine.stateMachineArn,
    repairStateMachineArn: workflows.repairStateMachine.stateMachineArn,
    artifactsBucketName: bucket.bucketName,
    dashboardName: dashboard.dashboardName,
    alarms: [
      solveFailAlarm.alarmName,
      repairFailAlarm.alarmName,
      solverTimeoutAlarm.alarmName,
      eventLockHeldAlarm.alarmName,
    ],
  },
});
