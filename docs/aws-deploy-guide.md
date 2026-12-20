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
