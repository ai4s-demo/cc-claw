# Cross-Account Query Skill

## Overview
Use the `foreach-account.sh` script to execute AWS CLI commands across all accounts in an AWS Organization.

## Usage
```bash
./scripts/foreach-account.sh <command> [args...]
```

## How It Works
1. Lists all active accounts in the AWS Organization
2. For each account, assumes the role specified by `OPS_AGENT_ROLE_NAME` (default: `OpsAgentReadOnly`)
3. Executes the given command with the assumed credentials
4. Prints output prefixed with the account name and ID

## Environment Variables
- `OPS_AGENT_ROLE_NAME`: IAM role to assume in each account (default: `OpsAgentReadOnly`)

## Examples
```bash
# List EKS clusters in all accounts
./scripts/foreach-account.sh aws eks list-clusters --output json

# List S3 buckets in all accounts
./scripts/foreach-account.sh aws s3 ls

# Describe EC2 instances in all accounts
./scripts/foreach-account.sh aws ec2 describe-instances --query 'Reservations[].Instances[].{ID:InstanceId,State:State.Name}' --output table
```

## Prerequisites
- AWS CLI configured with credentials that can call `organizations:ListAccounts`
- The target role (e.g., `OpsAgentReadOnly`) must exist in each account
- `jq` must be installed
