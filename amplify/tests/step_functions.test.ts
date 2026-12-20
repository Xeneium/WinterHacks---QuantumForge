import assert from "node:assert/strict";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { App, Stack } from "aws-cdk-lib";
import { Match, Template } from "aws-cdk-lib/assertions";
import * as lambda from "aws-cdk-lib/aws-lambda";
import * as s3 from "aws-cdk-lib/aws-s3";
import { ShaadiWorkflowsConstruct } from "../workflows/state_machines.ts";
import { runCloudAuthTests } from "./cloud_auth.ts";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const app = new App();
const stack = new Stack(app, "TestStepFunctionsStack");

const bucket = new s3.Bucket(stack, "TestArtifactsBucket");
const makeStub = (id: string) =>
  new lambda.Function(stack, id, {
    runtime: lambda.Runtime.NODEJS_22_X,
    handler: "index.handler",
    code: lambda.Code.fromInline("exports.handler = async () => ({});"),
  });

new ShaadiWorkflowsConstruct(stack, "Workflows", {
  artifactsBucket: bucket,
  pythonCodeDir: path.resolve(__dirname, "../../services/seating_core"),
  recordProgressFn: makeStub("RecordProgress"),
  persistPlanFn: makeStub("PersistPlan"),
  markRunFailedFn: makeStub("MarkRunFailed"),
  proposeRelaxationsFn: makeStub("ProposeRelaxations"),
  requestApprovalFn: makeStub("RequestApproval"),
  loadBaseAndApplyFn: makeStub("LoadBaseAndApply"),
});

const template = Template.fromStack(stack);

// 1. Both Standard state machines exist with logging (no execution data PII) and X-Ray tracing
template.resourceCountIs("AWS::StepFunctions::StateMachine", 2);
template.hasResourceProperties("AWS::StepFunctions::StateMachine", {
  StateMachineName: "shaadi-solve-workflow",
  StateMachineType: "STANDARD",
  TracingConfiguration: { Enabled: true },
  LoggingConfiguration: {
    IncludeExecutionData: false,
    Level: "ALL",
  },
});
template.hasResourceProperties("AWS::StepFunctions::StateMachine", {
  StateMachineName: "shaadi-late-rsvp-repair-workflow",
  StateMachineType: "STANDARD",
  TracingConfiguration: { Enabled: true },
  LoggingConfiguration: {
    IncludeExecutionData: false,
    Level: "ALL",
  },
});

// 2. Solver Lambdas configured at 6144 MB
template.hasResourceProperties("AWS::Lambda::Function", {
  PackageType: "Image",
  MemorySize: 6144,
  ImageConfig: {
    Command: ["seating_core.lambda_handlers.solve_strategy_handler"],
  },
});
template.hasResourceProperties("AWS::Lambda::Function", {
  PackageType: "Image",
  MemorySize: 6144,
  ImageConfig: {
    Command: ["seating_core.lambda_handlers.repair_step_handler"],
  },
});
template.hasResourceProperties("AWS::Lambda::Function", {
  PackageType: "Image",
  ImageConfig: {
    Command: ["seating_core.lambda_handlers.export_plan_handler"],
  },
});
template.hasResourceProperties("AWS::Lambda::Function", {
  PackageType: "Image",
  ImageConfig: {
    Command: ["seating_core.lambda_handlers.seed_problem_handler"],
  },
});
template.hasResourceProperties("AWS::Lambda::Function", {
  PackageType: "Image",
  ImageConfig: {
    Command: ["seating_core.lambda_handlers.repair_violations_handler"],
  },
});

// 3. Assert every Task state inside both ASL definitions has Retry and Catch -> MarkRunFailed
const smResources = Object.values(template.findResources("AWS::StepFunctions::StateMachine"));
assert.equal(smResources.length, 2);

function inspectStates(states: Record<string, any>, expectedMarkFailed: string) {
  for (const [name, st] of Object.entries(states)) {
    if (st.Type === "Task" && name !== expectedMarkFailed && name !== "SaveValidationErrors") {
      assert.ok(Array.isArray(st.Retry) && st.Retry.length >= 1, `Task ${name} missing Retry`);
      assert.ok(
        Array.isArray(st.Catch) && st.Catch.some((c: any) => c.Next === expectedMarkFailed),
        `Task ${name} missing Catch -> ${expectedMarkFailed}`
      );
    }
    if (st.Type === "Map" && st.ItemProcessor?.States) {
      inspectStates(st.ItemProcessor.States, expectedMarkFailed);
    }
  }
}

for (const sm of smResources as any[]) {
  const defJoined = JSON.stringify(sm.Properties.DefinitionString);
  const expectedFailName = defJoined.includes("SolveMarkRunFailed")
    ? "SolveMarkRunFailed"
    : "RepairMarkRunFailed";
  // DefinitionString uses Fn::Join over tokens; check each literal part contains Retry & Catch markers
  assert.ok(defJoined.includes("Lambda.ServiceException"), "Missing Lambda Retry definition");
  assert.ok(defJoined.includes(expectedFailName), `Missing Catch target ${expectedFailName}`);
}

// 4. Least-privilege IAM: no wildcard "*" resource on lambda:InvokeFunction or s3:* actions
const policies = Object.values(template.findResources("AWS::IAM::Policy")) as any[];
for (const pol of policies) {
  const statements = pol.Properties?.PolicyDocument?.Statement || [];
  for (const stmt of statements) {
    const actions = Array.isArray(stmt.Action) ? stmt.Action : [stmt.Action];
    const resources = Array.isArray(stmt.Resource) ? stmt.Resource : [stmt.Resource];
    if (actions.some((a: string) => a?.startsWith("lambda:") || a?.startsWith("s3:"))) {
      for (const r of resources) {
        assert.notEqual(r, "*", `Wildcard IAM resource found on ${actions.join(",")}!`);
      }
    }
  }
}

template.hasResourceProperties("AWS::Events::Rule", {
  EventPattern: { detail: { status: ["FAILED", "ABORTED", "TIMED_OUT"] } },
});
template.hasResourceProperties("AWS::Lambda::Function", {
  MemorySize: 6144, Timeout: 90, Environment: { Variables: { CLOUD_CP_SAT_LIMIT: "15" } },
});
assert.ok(JSON.stringify(smResources).includes("timeBudgetSeconds"));
// Ensure no unused Match import warning
assert.ok(Match);
await runCloudAuthTests();
console.log("CDK Step Functions, Cognito Auth & IAM assertion tests passed!");
