# Common AWS Query Patterns

## EC2 Instances
```bash
aws ec2 describe-instances --query 'Reservations[].Instances[].{ID:InstanceId,Type:InstanceType,State:State.Name,Name:Tags[?Key==`Name`]|[0].Value}' --output table
```

## EKS Clusters
```bash
aws eks list-clusters --output json
aws eks describe-cluster --name <cluster-name> --output json
```

## S3 Buckets
```bash
aws s3 ls
aws s3api get-bucket-location --bucket <bucket-name>
```

## IAM Roles
```bash
aws iam list-roles --query 'Roles[].{Name:RoleName,Arn:Arn}' --output table
```

## Cross-Account Queries
Use `./scripts/foreach-account.sh` to run commands across all Organization accounts:
```bash
./scripts/foreach-account.sh aws eks list-clusters --output json
./scripts/foreach-account.sh aws s3 ls
```
