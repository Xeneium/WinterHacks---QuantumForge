"""Provision Cognito demo users (Planner & FamilyViewer) from Amplify outputs and verify AWS setup."""
from __future__ import annotations

import argparse
import json
import sys
from pathlib import Path


def _find_outputs(explicit: str | None) -> Path:
    candidates = [
        Path(explicit) if explicit else None,
        Path("web/src/amplify_outputs.json"),
        Path("amplify_outputs.json"),
    ]
    for c in candidates:
        if c and c.exists():
            return c
    raise FileNotFoundError(
        "Could not find amplify_outputs.json (checked web/src/amplify_outputs.json and ./amplify_outputs.json). "
        "Run `npm run ampx:sandbox` first."
    )


def _ensure_user(
    cognito,
    user_pool_id: str,
    email: str,
    password: str,
    group_name: str,
) -> str:
    try:
        cognito.admin_create_user(
            UserPoolId=user_pool_id,
            Username=email,
            UserAttributes=[
                {"Name": "email", "Value": email},
                {"Name": "email_verified", "Value": "true"},
            ],
            MessageAction="SUPPRESS",
        )
        status = "CREATED"
    except cognito.exceptions.UsernameExistsException:
        status = "EXISTS"

    cognito.admin_set_user_password(
        UserPoolId=user_pool_id,
        Username=email,
        Password=password,
        Permanent=True,
    )
    cognito.admin_add_user_to_group(
        UserPoolId=user_pool_id,
        Username=email,
        GroupName=group_name,
    )
    return status


def main() -> int:
    parser = argparse.ArgumentParser(description="Provision Cognito Planner & FamilyViewer demo users.")
    parser.add_argument("--outputs", default=None, help="Path to amplify_outputs.json")
    parser.add_argument("--planner-email", default="planner@baithak.app")
    parser.add_argument("--viewer-email", default="family@baithak.app")
    parser.add_argument("--password", default="BaithakDemo#2026")
    args = parser.parse_args()

    out_path = _find_outputs(args.outputs)
    outputs = json.loads(out_path.read_text(encoding="utf-8"))
    auth_cfg = outputs.get("auth") or {}
    custom_cfg = outputs.get("custom") or {}
    user_pool_id = auth_cfg.get("user_pool_id")
    region = auth_cfg.get("aws_region") or custom_cfg.get("region")

    if not user_pool_id or not region:
        print("Error: auth.user_pool_id or region missing in amplify_outputs.json", file=sys.stderr)
        return 1

    import boto3

    cognito = boto3.client("cognito-idp", region_name=region)
    p_status = _ensure_user(cognito, user_pool_id, args.planner_email, args.password, "Planner")
    v_status = _ensure_user(cognito, user_pool_id, args.viewer_email, args.password, "FamilyViewer")

    print("\nBaithak Cognito Users Ready")
    print("=" * 48)
    print(f"Region          : {region}")
    print(f"User Pool       : {user_pool_id}")
    print(f"Planner         : {args.planner_email} ({p_status}, group=Planner)")
    print(f"FamilyViewer    : {args.viewer_email} ({v_status}, group=FamilyViewer)")
    print(f"Password        : {args.password}")
    if custom_cfg.get("dashboardName"):
        print(f"CloudWatch Dash : {custom_cfg['dashboardName']}")
    if custom_cfg.get("artifactsBucketName"):
        print(f"Artifacts S3    : {custom_cfg['artifactsBucketName']}")
    print("\nNext step:")
    print("  1. Start frontend: npm run dev --prefix web")
    print("  2. Open http://localhost:5173 and sign in with Planner credentials above.")
    print("     (Your 56-table Winter Hall demo seeds automatically on first Planner login!)\n")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
