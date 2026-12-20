# Deploying Baithak (Shaadi Seating Solver) on AWS

Complete turnkey deployment guide for **Option A**: full AWS Amplify Gen 2 backend (`Cognito`, `AppSync + DynamoDB`, `S3`), AWS Step Functions (`SolveWorkflow` + `LateRsvpRepairWorkflow`), and Python 3.12 Docker container Lambdas running Google OR-Tools `CP-SAT`.

---

## Architecture Overview

| Layer | AWS Service | Deployed From |
| --- | --- | --- |
| Auth | Amazon Cognito (`Planner`, `FamilyViewer` groups) | `amplify/auth/resource.ts` |
| API & Database | AppSync GraphQL + 9 DynamoDB Tables | `amplify/data/resource.ts` |
| Artifacts Storage | Private S3 Bucket (`runs/*`, `imports/*`, `exports/*`) | `amplify/storage/resource.ts` |
| Orchestration | Step Functions Standard (`shaadi-solve-workflow`, `shaadi-late-rsvp-repair-workflow`) | `amplify/workflows/state_machines.ts` |
| Compute (Python) | 10 Python 3.12 Container-Image Lambdas (`seating_core`, up to 6144 MB) | `services/seating_core/Dockerfile` |
| Compute (TS Glue) | 13 Node 22 Lambdas (`startSolve`, `submitRsvpChange`, `exportPlan`, `seedDemoEvent`, `rebalanceDisruption`, etc.) | `amplify/functions/*` |
| Observability | CloudWatch Dashboard (`Baithak-Shaadi-Seating-Ops`) + 4 Alarms | `amplify/backend.ts` |

---

## Prerequisites

1. **AWS Account** with an IAM user/profile (AdministratorAccess or Amplify/CDK deploy permissions) — **do not use root credentials**.
2. **AWS CLI v2** configured:
   ```bash
   aws configure
   # Enter AWS Access Key ID, Secret Access Key, default region (e.g. ap-south-1 or us-east-1), output: json
   aws sts get-caller-identity
   ```
3. **Node.js 20+** and **npm 10+** (`node -v`).
4. **Python 3.12** (`python --version`) with `boto3` installed (`pip install boto3`).
5. **Docker Desktop** (or Docker Engine) **running locally**.
   > **Important:** The OR-Tools CP-SAT Lambdas build from `services/seating_core/Dockerfile` (`linux/amd64`). Docker MUST be running when deploying the backend.

---

## Step 1: Clone & Install Dependencies

```bash
git clone https://github.com/Xeneium/WinterHacks---QuantumForge.git
cd WinterHacks---QuantumForge

npm ci
npm ci --prefix web
```

*(Optional verification before deploying)*:
```bash
npm run typecheck:amplify
npm run test:amplify
npm run test:cdk
```

---

## Step 2: Bootstrap CDK (First Time in AWS Account/Region Only)

Set your target region (replace `ap-south-1` if using another region such as `us-east-1`):

```bash
# PowerShell:
$env:AWS_REGION="ap-south-1"
# Bash/zsh:
export AWS_REGION="ap-south-1"

npx cdk bootstrap
```

---

## Step 3: Deploy the Full AWS Sandbox

Make sure **Docker Desktop is running**, then deploy the entire Amplify Gen 2 + Step Functions + Container Lambda stack:

```bash
npm run ampx:sandbox
```

What this does automatically:
- Builds the Python 3.12 + OR-Tools + ReportLab container image from `services/seating_core/Dockerfile` and pushes it to ECR.
- Creates Cognito User Pool, AppSync API, DynamoDB tables, private S3 bucket, both Step Functions state machines, all 23 Lambdas, and the CloudWatch Dashboard.
- Writes gitignored `web/src/amplify_outputs.json` directly into the frontend.

Leave that terminal running while developing, or press `Ctrl+C` once deployment finishes and outputs are written. (Never delete the sandbox stack if you want the cloud backend to stay live.)

*(Optional custom security key)*: Before running `ampx:sandbox`, you can optionally override the guest RSVP HMAC token signing key via `RSVP_TOKEN_SECRET`, or leave default environment behavior.

---

## Step 4: Create Demo Cognito Users (`Planner` & `FamilyViewer`)

In a second terminal (with the same AWS credentials configured):

```bash
python scripts/provision_aws.py
```

By default this creates confirmed Cognito users ready for immediate login:
- **Planner (full edit / solve / RSVP / disruption / export):** `planner@baithak.app` / `BaithakDemo#2026`
- **FamilyViewer (read-only + export):** `family@baithak.app` / `BaithakDemo#2026`

*(Pass `--planner-email`, `--viewer-email`, `--password` to customize.)*

---

## Step 5: Launch the Frontend Against AWS

```bash
npm run dev --prefix web
```

Open `http://localhost:5173`:
- Because `web/src/amplify_outputs.json` exists, Baithak automatically switches from local FastAPI mode into **AWS Amplify Cloud mode** (`VITE_BACKEND=amplify` by default when configured; use `VITE_BACKEND=local` to force local FastAPI mode).
- Sign in with `planner@baithak.app` / `BaithakDemo#2026`.
- On first Planner sign-in, Baithak automatically seeds the **56-table, 400-guest Winter Hall** demo into DynamoDB + S3 (`seedDemoEvent`), ready to:
  1. Click **Generate plan** -> triggers `startSolve` -> runs **Step Functions `SolveWorkflow`** (3 OR-Tools profiles in parallel!) with live progress via `observeQuery`.
  2. Drag & drop any guest -> calls real Python validator (`validatePlan`) and persists only zero-violation plans.
  3. Trigger a live **Heater outage** or **Main gate open** -> updates `Venue` in DynamoDB and rebalances minimally via `rebalanceDisruption` Lambda.
  4. Paste a WhatsApp / Hinglish RSVP -> calls `submitRsvpChange` -> runs **`LateRsvpRepairWorkflow`** L0-L3 escalation -> approve/reject via Step Functions task token (`approveRepair`).
  5. Download **PDF seating chart, caterer CSV, usher sheet, and table cards** -> generated by Python `ExportPlanPyFn` into S3 `exports/*` with 5-minute presigned URLs.

---

## Production Hosting Note (Docker Requirement)

Standard AWS Amplify Hosting build containers do **not** run a privileged Docker daemon inside managed frontend builds. For production multi-branch deploys:
1. Build & deploy the backend from a CI runner that has Docker (e.g., GitHub Actions / CodeBuild privileged image running `npx ampx pipeline-deploy --branch main --app-id <APP_ID> --outputs-out-dir web/src`), or deploy via `ampx sandbox` / CDK CI.
2. See [`amplify.yml`](../amplify.yml) at the repository root for the full Gen 2 pipeline-deploy + Vite build specification.

---

## Troubleshooting

- **`Could not find amplify_outputs.json`:** Ensure `npm run ampx:sandbox` finished step 3 without Docker errors and wrote `web/src/amplify_outputs.json`.
- **Docker build fails on Apple Silicon (`arm64`):** `state_machines.ts` pins `Platform.LINUX_AMD64` (`linux/amd64`) to match AWS Lambda x86_64. Enable Rosetta / QEMU emulation in Docker Desktop settings.
- **Want to run completely offline/local without AWS?** Set `VITE_BACKEND=local` (or delete `web/src/amplify_outputs.json`), start `uvicorn seating_core.api_server:app --port 8010`, and start `npm run dev --prefix web`.

## Demo timeout diagnosis and deployment

The deployed frontend asset index-CaSpaU9c.js used a 120-second wait. The old
client retried failed reads silently. The owner-authorized SolveRun model also
received direct DynamoDB puts without owner after StartExecution. Both missing
access and a racing put could conceal a terminal state. Confirm the failed run
from execution history before attributing the incident to either.

The startup handlers now write the owner-scoped record before starting Standard
workflows. Direct DynamoDB writes do not publish AppSync subscriptions. The UI
therefore reads SolveRun by ID immediately and every 1.8 seconds after a response.
PENDING is displayed as QUEUED. Approval and relaxation waits require human action.
A 120-second browser deadline reports the last status and read error. It does
not cancel a workflow or mark a live execution failed. Task catches record FAILED.
An EventBridge rule also handles execution failure, abort and timeout. Delivery
is best effort. Check the event lock and execution if a run stalls before launch.

The solve and repair containers use 6144 MB and 90 seconds. CP-SAT uses seed 42,
four workers and a 15-second cloud budget per solve. Multiple repair levels,
container startup, validation and storage add time. Time-limited runs can vary.
The precomputed version comes from validated local Winter Hall plan-abd70771.
The seed Lambda checks guest IDs and hard rules, writes latest/problem.json and
latest/plan.json, and the seed mutation persists PlanVersion 1. Existing plans
are preserved. A legacy empty demo gets a separate account-specific event.
Use an isolated test account for verification. Do not reset a live event.

### Read-only incident evidence

In the Amplify console select app d6n9n36f9kpdf, Hosting, the demo domain and
its connected backend branch. Confirm the region, commit and deployment job ID.
In that region open Step Functions, State machines, shaadi-solve-workflow and
shaadi-late-rsvp-repair-workflow, Executions. For the latest runs and matching
run ID record name, status, start/end UTC, duration and the failed state's
Error and redacted Cause. In the Lambda console follow the task's function ARN,
Configuration, General configuration and copy memory and timeout. Under Monitor,
View CloudWatch logs, find the same interval and supply request ID, REPORT
duration, init time, max memory, solver status, solver wall time and redacted
error text. In DynamoDB Explore items inspect SolveRun by id for status, stage,
updatedAt, errorMessage and whether owner exists. Compare Event.activeRunId.
Never paste task tokens, cookies, keys, full payloads or guest details.

### Release gate

After approval only, verify the actual connected branch and remote history.
The repository currently advertises main and no demo branch. If demo is
connected to main, commit reviewed files and use git push origin HEAD:main.
For a separate demo backend use a Docker-enabled authenticated runner from
the repo root with the approved commit:

    npm ci
    npx ampx pipeline-deploy --branch demo --app-id d6n9n36f9kpdf --outputs-out-dir web/src
    npm ci --prefix web
    npm run build --prefix web

Publish web/dist through the confirmed Amplify Hosting branch. The pipeline
command only deploys backend resources. amplify.yml runs the backend and frontend
steps on a connected build with Docker available. A personal sandbox does not
update this deployment. Do not commit generated outputs or credentials.

At the deployed URL check precomputed baseline, 400 assignments and no initial
startSolve. Add four, cancel that family, then close T03. Stop at first failure.
Record run ID, status, added/moved/removed, mandatory violations, elapsed browser
time and Step Functions start-to-finish duration for each operation. T03 uses
the solve workflow with the closure repair strategy. Never substitute local
solver wall time for either deployed timing.
