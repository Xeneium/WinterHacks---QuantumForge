import * as events from "aws-cdk-lib/aws-events";
import * as targets from "aws-cdk-lib/aws-events-targets";
import { Duration, RemovalPolicy } from "aws-cdk-lib";
import { Platform } from "aws-cdk-lib/aws-ecr-assets";
import * as lambda from "aws-cdk-lib/aws-lambda";
import * as logs from "aws-cdk-lib/aws-logs";
import * as s3 from "aws-cdk-lib/aws-s3";
import * as sfn from "aws-cdk-lib/aws-stepfunctions";
import * as tasks from "aws-cdk-lib/aws-stepfunctions-tasks";
import { Construct } from "constructs";

export interface ShaadiWorkflowsProps {
  artifactsBucket: s3.IBucket;
  pythonCodeDir: string;
  recordProgressFn: lambda.IFunction;
  persistPlanFn: lambda.IFunction;
  markRunFailedFn: lambda.IFunction;
  proposeRelaxationsFn: lambda.IFunction;
  requestApprovalFn: lambda.IFunction;
  loadBaseAndApplyFn: lambda.IFunction;
}

export class ShaadiWorkflowsConstruct extends Construct {
  public readonly solveStateMachine: sfn.StateMachine;
  public readonly repairStateMachine: sfn.StateMachine;
  public readonly pythonFunctions: lambda.DockerImageFunction[];
  public readonly exportPlanPyFn: lambda.DockerImageFunction;
  public readonly seedProblemPyFn: lambda.DockerImageFunction;
  public readonly repairViolationsPyFn: lambda.DockerImageFunction;

  constructor(scope: Construct, id: string, props: ShaadiWorkflowsProps) {
    super(scope, id);

    const makePythonFn = (
      fnId: string,
      handlerCmd: string,
      memorySize: number,
      timeoutSeconds: number
    ): lambda.DockerImageFunction => {
      const fn = new lambda.DockerImageFunction(this, fnId, {
        code: lambda.DockerImageCode.fromImageAsset(props.pythonCodeDir, {
          platform: Platform.LINUX_AMD64,
          cmd: [handlerCmd],
        }),
        memorySize,
        timeout: Duration.seconds(timeoutSeconds),
        tracing: lambda.Tracing.ACTIVE,
        environment: {
          CLOUD_CP_SAT_LIMIT: "15",
          ARTIFACTS_BUCKET: props.artifactsBucket.bucketName,
        },
      });
      props.artifactsBucket.grantReadWrite(fn, "runs/*");
      return fn;
    };

    const validateEventFn = makePythonFn(
      "ValidateEventPyFn",
      "seating_core.lambda_handlers.validate_event_handler",
      1024,
      30
    );
    const buildProblemFn = makePythonFn(
      "BuildProblemPyFn",
      "seating_core.lambda_handlers.build_problem_handler",
      1024,
      30
    );
    const solveStrategyFn = makePythonFn(
      "SolveStrategyPyFn",
      "seating_core.lambda_handlers.solve_strategy_handler",
      6144,
      90
    );
    const pickBestFn = makePythonFn(
      "PickBestPyFn",
      "seating_core.lambda_handlers.pick_best_handler",
      2048,
      30
    );
    const diagnoseFn = makePythonFn(
      "DiagnoseInfeasibilityPyFn",
      "seating_core.lambda_handlers.diagnose_infeasibility_handler",
      1024,
      30
    );
    const applyRelaxFn = makePythonFn(
      "ApplyRelaxationsPyFn",
      "seating_core.lambda_handlers.apply_relaxations_handler",
      1024,
      30
    );
    const repairStepFn = makePythonFn(
      "RepairStepPyFn",
      "seating_core.lambda_handlers.repair_step_handler",
      6144,
      90
    );

    this.exportPlanPyFn = makePythonFn(
      "ExportPlanPyFn",
      "seating_core.lambda_handlers.export_plan_handler",
      2048,
      30
    );
    props.artifactsBucket.grantReadWrite(this.exportPlanPyFn, "exports/*");

    this.seedProblemPyFn = makePythonFn(
      "SeedProblemPyFn",
      "seating_core.lambda_handlers.seed_problem_handler",
      1024,
      30
    );

    this.repairViolationsPyFn = makePythonFn(
      "RepairViolationsPyFn",
      "seating_core.lambda_handlers.repair_violations_handler",
      6144,
      60
    );

    this.pythonFunctions = [
      validateEventFn,
      buildProblemFn,
      solveStrategyFn,
      pickBestFn,
      diagnoseFn,
      applyRelaxFn,
      repairStepFn,
      this.exportPlanPyFn,
      this.seedProblemPyFn,
      this.repairViolationsPyFn,
    ];

    const lambdaRetry: sfn.RetryProps = {
      errors: [
        "Lambda.ServiceException",
        "Lambda.AWSLambdaException",
        "Lambda.SdkClientException",
        "Lambda.TooManyRequestsException",
      ],
      interval: Duration.seconds(2),
      maxAttempts: 3,
      backoffRate: 2.0,
    };

    const attachGuards = (
      task: tasks.LambdaInvoke,
      failTarget: sfn.IChainable
    ): tasks.LambdaInvoke => {
      task.addRetry(lambdaRetry);
      task.addCatch(failTarget, {
        errors: ["States.ALL"],
        resultPath: "$.error",
      });
      return task;
    };

    // =========================================================================
    // 1. SolveWorkflow (Standard Step Function)
    // =========================================================================
    const solveFailEnd = new sfn.Fail(this, "SolveFailedState", {
      error: "SolveWorkflowFailed",
      cause: "Solve workflow failed or timed out",
    });

    const solveMarkFailed = new tasks.LambdaInvoke(this, "SolveMarkRunFailed", {
      lambdaFunction: props.markRunFailedFn,
      payload: sfn.TaskInput.fromObject({
        runId: sfn.JsonPath.stringAt("$.runId"),
        eventId: sfn.JsonPath.stringAt("$.eventId"),
        error: sfn.JsonPath.objectAt("$.error"),
      }),
      payloadResponseOnly: true,
    });
    solveMarkFailed.next(solveFailEnd);

    const recordValidating = attachGuards(
      new tasks.LambdaInvoke(this, "RecordValidating", {
        lambdaFunction: props.recordProgressFn,
        payload: sfn.TaskInput.fromObject({
          runId: sfn.JsonPath.stringAt("$.runId"),
          eventId: sfn.JsonPath.stringAt("$.eventId"),
          stage: "VALIDATING",
          status: "RUNNING",
        }),
        payloadResponseOnly: true,
        resultPath: "$.progress",
      }),
      solveMarkFailed
    );

    const validateEvent = attachGuards(
      new tasks.LambdaInvoke(this, "ValidateEvent", {
        lambdaFunction: validateEventFn,
        payload: sfn.TaskInput.fromObject({
          s3Bucket: sfn.JsonPath.stringAt("$.s3Bucket"),
          rawProblemKey: sfn.JsonPath.stringAt("$.rawProblemKey"),
        }),
        payloadResponseOnly: true,
        resultPath: "$.validation",
      }),
      solveMarkFailed
    );

    const buildProblem = attachGuards(
      new tasks.LambdaInvoke(this, "BuildProblem", {
        lambdaFunction: buildProblemFn,
        payload: sfn.TaskInput.fromObject({
          s3Bucket: sfn.JsonPath.stringAt("$.s3Bucket"),
          rawProblemKey: sfn.JsonPath.stringAt("$.rawProblemKey"),
          runId: sfn.JsonPath.stringAt("$.runId"),
        }),
        payloadResponseOnly: true,
        resultPath: "$.built",
      }),
      solveMarkFailed
    );

    const solveSingleProfile = new tasks.LambdaInvoke(this, "SolveSingleProfile", {
      lambdaFunction: solveStrategyFn,
      payload: sfn.TaskInput.fromObject({
        timeBudgetSeconds: 15,
        s3Bucket: sfn.JsonPath.stringAt("$.s3Bucket"),
        problemKey: sfn.JsonPath.stringAt("$.problemKey"),
        runId: sfn.JsonPath.stringAt("$.runId"),
        profile: sfn.JsonPath.stringAt("$.profile"),
      }),
      payloadResponseOnly: true,
    });
    solveSingleProfile.addRetry(lambdaRetry);

    const solveStrategiesMap = new sfn.Map(this, "SolveStrategies", {
      maxConcurrency: 3,
      itemsPath: sfn.JsonPath.stringAt("$.built.profiles"),
      itemSelector: {
        s3Bucket: sfn.JsonPath.stringAt("$.built.s3Bucket"),
        problemKey: sfn.JsonPath.stringAt("$.built.problemKey"),
        runId: sfn.JsonPath.stringAt("$.built.runId"),
        "profile.$": "$$.Map.Item.Value",
      },
      resultPath: "$.candidates",
    });
    solveStrategiesMap.itemProcessor(solveSingleProfile);
    solveStrategiesMap.addCatch(solveMarkFailed, {
      errors: ["States.ALL"],
      resultPath: "$.error",
    });

    const pickBest = attachGuards(
      new tasks.LambdaInvoke(this, "PickBest", {
        lambdaFunction: pickBestFn,
        payload: sfn.TaskInput.fromObject({
          s3Bucket: sfn.JsonPath.stringAt("$.built.s3Bucket"),
          problemKey: sfn.JsonPath.stringAt("$.built.problemKey"),
          candidates: sfn.JsonPath.objectAt("$.candidates"),
        }),
        payloadResponseOnly: true,
        resultPath: "$.picked",
      }),
      solveMarkFailed
    );

    const persistSolvedPlan = attachGuards(
      new tasks.LambdaInvoke(this, "PersistSolvedPlan", {
        lambdaFunction: props.persistPlanFn,
        payload: sfn.TaskInput.fromObject({
          runId: sfn.JsonPath.stringAt("$.runId"),
          eventId: sfn.JsonPath.stringAt("$.eventId"),
          s3Bucket: sfn.JsonPath.stringAt("$.picked.s3Bucket"),
          planKey: sfn.JsonPath.stringAt("$.picked.planKey"),
          problemKey: sfn.JsonPath.stringAt("$.built.problemKey"),
          source: "SOLVE",
        }),
        payloadResponseOnly: true,
        resultPath: "$.persisted",
      }),
      solveMarkFailed
    );

    const diagnoseSolve = attachGuards(
      new tasks.LambdaInvoke(this, "DiagnoseInfeasibility", {
        lambdaFunction: diagnoseFn,
        payload: sfn.TaskInput.fromObject({
          s3Bucket: sfn.JsonPath.stringAt("$.built.s3Bucket"),
          problemKey: sfn.JsonPath.stringAt("$.built.problemKey"),
          runId: sfn.JsonPath.stringAt("$.runId"),
        }),
        payloadResponseOnly: true,
        resultPath: "$.diagnosed",
      }),
      solveMarkFailed
    );

    const proposeRelaxations = attachGuards(
      new tasks.LambdaInvoke(this, "ProposeRelaxations", {
        lambdaFunction: props.proposeRelaxationsFn,
        integrationPattern: sfn.IntegrationPattern.WAIT_FOR_TASK_TOKEN,
        taskTimeout: sfn.Timeout.duration(Duration.hours(24)),
        payload: sfn.TaskInput.fromObject({
          taskToken: sfn.JsonPath.taskToken,
          runId: sfn.JsonPath.stringAt("$.runId"),
          eventId: sfn.JsonPath.stringAt("$.eventId"),
          s3Bucket: sfn.JsonPath.stringAt("$.diagnosed.s3Bucket"),
          diagnosisKey: sfn.JsonPath.stringAt("$.diagnosed.diagnosisKey"),
        }),
        resultPath: "$.relaxationChoice",
      }),
      solveMarkFailed
    );

    const applyRelaxations = attachGuards(
      new tasks.LambdaInvoke(this, "ApplyRelaxations", {
        lambdaFunction: applyRelaxFn,
        payload: sfn.TaskInput.fromObject({
          s3Bucket: sfn.JsonPath.stringAt("$.built.s3Bucket"),
          problemKey: sfn.JsonPath.stringAt("$.built.problemKey"),
          runId: sfn.JsonPath.stringAt("$.runId"),
          relaxation: sfn.JsonPath.objectAt("$.relaxationChoice"),
        }),
        payloadResponseOnly: true,
        resultPath: "$.relaxed",
      }),
      solveMarkFailed
    );

    const promoteRelaxedKey = new sfn.Pass(this, "PromoteRelaxedProblem", {
      parameters: {
        s3Bucket: sfn.JsonPath.stringAt("$.relaxed.s3Bucket"),
        problemKey: sfn.JsonPath.stringAt("$.relaxed.problemKey"),
        runId: sfn.JsonPath.stringAt("$.runId"),
        profiles: sfn.JsonPath.objectAt("$.built.profiles"),
      },
      resultPath: "$.built",
    });

    const saveInvalidErrors = attachGuards(
      new tasks.LambdaInvoke(this, "SaveValidationErrors", {
        lambdaFunction: props.markRunFailedFn,
        payload: sfn.TaskInput.fromObject({
          runId: sfn.JsonPath.stringAt("$.runId"),
          eventId: sfn.JsonPath.stringAt("$.eventId"),
          errors: sfn.JsonPath.objectAt("$.validation.errors"),
        }),
        payloadResponseOnly: true,
      }),
      solveMarkFailed
    );
    saveInvalidErrors.next(solveFailEnd);

    const solveStrategiesLoop = solveStrategiesMap.next(pickBest);
    applyRelaxations.next(promoteRelaxedKey).next(solveStrategiesLoop);

    const checkFeasible = new sfn.Choice(this, "CheckFeasiblePlan")
      .when(sfn.Condition.booleanEquals("$.picked.feasible", true), persistSolvedPlan)
      .otherwise(diagnoseSolve.next(proposeRelaxations).next(applyRelaxations));

    pickBest.next(checkFeasible);

    const solveDef = recordValidating
      .next(validateEvent)
      .next(
        new sfn.Choice(this, "CheckValidEvent")
          .when(sfn.Condition.booleanEquals("$.validation.valid", true), buildProblem.next(solveStrategiesLoop))
          .otherwise(saveInvalidErrors)
      );

    const solveLogGroup = new logs.LogGroup(this, "SolveWorkflowLogGroup", {
      retention: logs.RetentionDays.TWO_WEEKS,
      removalPolicy: RemovalPolicy.DESTROY,
    });

    this.solveStateMachine = new sfn.StateMachine(this, "SolveWorkflow", {
      stateMachineName: "shaadi-solve-workflow",
      definitionBody: sfn.DefinitionBody.fromChainable(solveDef),
      stateMachineType: sfn.StateMachineType.STANDARD,
      tracingEnabled: true,
      logs: {
        destination: solveLogGroup,
        level: sfn.LogLevel.ALL,
        includeExecutionData: false,
      },
      removalPolicy: RemovalPolicy.DESTROY,
    });

    // =========================================================================
    // 2. LateRsvpRepairWorkflow (Standard Step Function)
    // =========================================================================
    const repairFailEnd = new sfn.Fail(this, "RepairFailedState", {
      error: "LateRsvpRepairFailed",
      cause: "Late RSVP repair workflow failed",
    });

    const repairMarkFailed = new tasks.LambdaInvoke(this, "RepairMarkRunFailed", {
      lambdaFunction: props.markRunFailedFn,
      payload: sfn.TaskInput.fromObject({
        runId: sfn.JsonPath.stringAt("$.runId"),
        eventId: sfn.JsonPath.stringAt("$.eventId"),
        error: sfn.JsonPath.objectAt("$.error"),
      }),
      payloadResponseOnly: true,
    });
    repairMarkFailed.next(repairFailEnd);

    const loadBaseAndApply = attachGuards(
      new tasks.LambdaInvoke(this, "LoadBaseAndApplyChange", {
        lambdaFunction: props.loadBaseAndApplyFn,
        payload: sfn.TaskInput.fromObject({
          runId: sfn.JsonPath.stringAt("$.runId"),
          eventId: sfn.JsonPath.stringAt("$.eventId"),
          changeIds: sfn.JsonPath.objectAt("$.changeIds"),
          approvalThreshold: sfn.JsonPath.numberAt("$.approvalThreshold"),
        }),
        payloadResponseOnly: true,
        resultPath: "$.repairState",
      }),
      repairMarkFailed
    );

    const runRepairStep = attachGuards(
      new tasks.LambdaInvoke(this, "RunRepairLadderStep", {
        lambdaFunction: repairStepFn,
        payload: sfn.TaskInput.fromObject({
          s3Bucket: sfn.JsonPath.stringAt("$.repairState.s3Bucket"),
          preChangeProblemKey: sfn.JsonPath.stringAt("$.repairState.preChangeProblemKey"),
          basePlanKey: sfn.JsonPath.stringAt("$.repairState.basePlanKey"),
          changes: sfn.JsonPath.objectAt("$.repairState.changes"),
          levelIndex: sfn.JsonPath.numberAt("$.repairState.levelIndex"),
          approvalThreshold: sfn.JsonPath.numberAt("$.repairState.approvalThreshold"),
          runId: sfn.JsonPath.stringAt("$.runId"),
        }),
        payloadResponseOnly: true,
        resultPath: "$.stepResult",
      }),
      repairMarkFailed
    );

    const advanceLevel = new sfn.Pass(this, "AdvanceRepairLevel", {
      parameters: {
        s3Bucket: sfn.JsonPath.stringAt("$.repairState.s3Bucket"),
        preChangeProblemKey: sfn.JsonPath.stringAt("$.repairState.preChangeProblemKey"),
        basePlanKey: sfn.JsonPath.stringAt("$.repairState.basePlanKey"),
        changes: sfn.JsonPath.objectAt("$.repairState.changes"),
        approvalThreshold: sfn.JsonPath.numberAt("$.repairState.approvalThreshold"),
        levelIndex: sfn.JsonPath.numberAt("$.stepResult.nextLevelIndex"),
      },
      resultPath: "$.repairState",
    });

    const persistRepairedPlan = attachGuards(
      new tasks.LambdaInvoke(this, "PersistRepairedPlan", {
        lambdaFunction: props.persistPlanFn,
        payload: sfn.TaskInput.fromObject({
          runId: sfn.JsonPath.stringAt("$.runId"),
          eventId: sfn.JsonPath.stringAt("$.eventId"),
          s3Bucket: sfn.JsonPath.stringAt("$.stepResult.s3Bucket"),
          planKey: sfn.JsonPath.stringAt("$.stepResult.planKey"),
          problemKey: sfn.JsonPath.stringAt("$.stepResult.problemKey"),
          source: "REPAIR",
        }),
        payloadResponseOnly: true,
        resultPath: "$.persisted",
      }),
      repairMarkFailed
    );

    const requestHostApproval = attachGuards(
      new tasks.LambdaInvoke(this, "RequestHostApproval", {
        lambdaFunction: props.requestApprovalFn,
        integrationPattern: sfn.IntegrationPattern.WAIT_FOR_TASK_TOKEN,
        taskTimeout: sfn.Timeout.duration(Duration.hours(24)),
        payload: sfn.TaskInput.fromObject({
          taskToken: sfn.JsonPath.taskToken,
          runId: sfn.JsonPath.stringAt("$.runId"),
          eventId: sfn.JsonPath.stringAt("$.eventId"),
          s3Bucket: sfn.JsonPath.stringAt("$.stepResult.s3Bucket"),
          planKey: sfn.JsonPath.stringAt("$.stepResult.planKey"),
          diff: sfn.JsonPath.objectAt("$.stepResult.diff"),
        }),
        resultPath: "$.approval",
      }),
      repairMarkFailed
    );

    const repairRejected = new sfn.Succeed(this, "RepairRejectedByHost");

    const diagnoseRepair = attachGuards(
      new tasks.LambdaInvoke(this, "DiagnoseRepairInfeasibility", {
        lambdaFunction: diagnoseFn,
        payload: sfn.TaskInput.fromObject({
          s3Bucket: sfn.JsonPath.stringAt("$.repairState.s3Bucket"),
          problemKey: sfn.JsonPath.stringAt("$.repairState.preChangeProblemKey"),
          runId: sfn.JsonPath.stringAt("$.runId"),
        }),
        payloadResponseOnly: true,
        resultPath: "$.diagnosed",
      }),
      repairMarkFailed
    );

    const proposeRepairRelax = attachGuards(
      new tasks.LambdaInvoke(this, "ProposeRepairRelaxations", {
        lambdaFunction: props.proposeRelaxationsFn,
        integrationPattern: sfn.IntegrationPattern.WAIT_FOR_TASK_TOKEN,
        taskTimeout: sfn.Timeout.duration(Duration.hours(24)),
        payload: sfn.TaskInput.fromObject({
          taskToken: sfn.JsonPath.taskToken,
          runId: sfn.JsonPath.stringAt("$.runId"),
          eventId: sfn.JsonPath.stringAt("$.eventId"),
          s3Bucket: sfn.JsonPath.stringAt("$.diagnosed.s3Bucket"),
          diagnosisKey: sfn.JsonPath.stringAt("$.diagnosed.diagnosisKey"),
        }),
        resultPath: "$.relaxationChoice",
      }),
      repairMarkFailed
    );

    const applyRepairRelax = attachGuards(
      new tasks.LambdaInvoke(this, "ApplyRepairRelaxations", {
        lambdaFunction: applyRelaxFn,
        payload: sfn.TaskInput.fromObject({
          s3Bucket: sfn.JsonPath.stringAt("$.repairState.s3Bucket"),
          problemKey: sfn.JsonPath.stringAt("$.repairState.preChangeProblemKey"),
          runId: sfn.JsonPath.stringAt("$.runId"),
          relaxation: sfn.JsonPath.objectAt("$.relaxationChoice"),
        }),
        payloadResponseOnly: true,
        resultPath: "$.relaxed",
      }),
      repairMarkFailed
    );

    const resetRepairLevel = new sfn.Pass(this, "ResetRepairLevel", {
      parameters: {
        s3Bucket: sfn.JsonPath.stringAt("$.relaxed.s3Bucket"),
        preChangeProblemKey: sfn.JsonPath.stringAt("$.relaxed.problemKey"),
        basePlanKey: sfn.JsonPath.stringAt("$.repairState.basePlanKey"),
        changes: sfn.JsonPath.objectAt("$.repairState.changes"),
        approvalThreshold: sfn.JsonPath.numberAt("$.repairState.approvalThreshold"),
        levelIndex: 0,
      },
      resultPath: "$.repairState",
    });

    const checkHostApproval = new sfn.Choice(this, "CheckHostApprovalDecision")
      .when(sfn.Condition.booleanEquals("$.approval.approved", true), persistRepairedPlan)
      .otherwise(repairRejected);

    const checkApprovalRequired = new sfn.Choice(this, "CheckApprovalThreshold")
      .when(
        sfn.Condition.booleanEquals("$.stepResult.approvalNeeded", true),
        requestHostApproval.next(checkHostApproval)
      )
      .otherwise(persistRepairedPlan);

    const repairLoop = runRepairStep.next(
      new sfn.Choice(this, "CheckRepairStepOutcome")
        .when(sfn.Condition.booleanEquals("$.stepResult.valid", true), checkApprovalRequired)
        .when(
          sfn.Condition.booleanEquals("$.stepResult.hasMoreLevels", true),
          advanceLevel.next(runRepairStep)
        )
        .otherwise(
          diagnoseRepair
            .next(proposeRepairRelax)
            .next(applyRepairRelax)
            .next(resetRepairLevel)
            .next(runRepairStep)
        )
    );

    const repairDef = loadBaseAndApply.next(repairLoop);

    const repairLogGroup = new logs.LogGroup(this, "RepairWorkflowLogGroup", {
      retention: logs.RetentionDays.TWO_WEEKS,
      removalPolicy: RemovalPolicy.DESTROY,
    });

    this.repairStateMachine = new sfn.StateMachine(this, "LateRsvpRepairWorkflow", {
      stateMachineName: "shaadi-late-rsvp-repair-workflow",
      definitionBody: sfn.DefinitionBody.fromChainable(repairDef),
      stateMachineType: sfn.StateMachineType.STANDARD,
      tracingEnabled: true,
      logs: {
        destination: repairLogGroup,
        level: sfn.LogLevel.ALL,
        includeExecutionData: false,
      },
      removalPolicy: RemovalPolicy.DESTROY,
    });
    // Execution-level timeouts and runtime errors bypass task catches.
    new events.Rule(this, "TerminalWorkflowErrors", {
      eventPattern: {
        source: ["aws.states"], detailType: ["Step Functions Execution Status Change"],
        detail: {
          stateMachineArn: [this.solveStateMachine.stateMachineArn, this.repairStateMachine.stateMachineArn],
          status: ["FAILED", "ABORTED", "TIMED_OUT"],
        },
      },
      targets: [new targets.LambdaFunction(props.markRunFailedFn)],
    });
  }
}
