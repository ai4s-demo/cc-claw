# Skill: Cost Estimation

When estimating AWS costs for a customer, follow this structured approach.

## Step 1: Gather Requirements

Ask for or identify:
- Region(s) for deployment
- Expected workload characteristics (requests/sec, data volume, user count)
- Availability requirements (single-AZ, multi-AZ, multi-Region)
- Data transfer patterns (ingress, egress, cross-region, cross-AZ)
- Growth projections (monthly/yearly)

## Step 2: Estimate by Service Category

### Compute
- **EC2**: Instance type x hours/month x count. Apply Savings Plans discount if applicable.
  - Formula: `hourly_rate x 730 hrs/mo x instance_count`
  - Add EBS storage: `volume_size_GB x $0.08/GB/mo (gp3)`
- **Lambda**: `(requests x $0.20/1M) + (GB-seconds x $0.0000166667)`
  - Free tier: 1M requests + 400,000 GB-seconds/month
- **Fargate**: `(vCPU x $0.04048/hr + GB_memory x $0.004445/hr) x hours/month`
- **ECS on EC2**: Same as EC2 pricing (no ECS surcharge)

### Database
- **RDS**: Instance type x hours + storage + I/O (Aurora) + backup storage over free allowance
- **DynamoDB On-Demand**: `write_requests x $1.25/1M + read_requests x $0.25/1M + storage_GB x $0.25/mo`
- **DynamoDB Provisioned**: `WCU x $0.00065/hr + RCU x $0.00013/hr + storage`
- **ElastiCache**: Instance type x hours x node count

### Storage
- **S3 Standard**: `storage_GB x $0.023/mo + requests (GET $0.0004/1K, PUT $0.005/1K)`
- **EBS gp3**: `$0.08/GB/mo` (baseline 3000 IOPS, 125 MB/s included)
- **EFS**: `$0.30/GB/mo (Standard) or $0.016/GB/mo (IA)`

### Networking
- **Data transfer out**: First 10 TB at $0.09/GB, next 40 TB at $0.085/GB
- **NAT Gateway**: `$0.045/hr + $0.045/GB processed`
- **ALB**: `$0.0225/hr + LCU charges`
- **NLB**: `$0.0225/hr + NLCU charges`
- **CloudFront**: `$0.085/GB (first 10 TB, US/EU)`

### Other Common Services
- **CloudWatch**: Logs ingestion $0.50/GB, storage $0.03/GB/mo, dashboards $3/mo
- **Secrets Manager**: $0.40/secret/mo + $0.05/10K API calls
- **KMS**: $1/key/mo + $0.03/10K requests
- **Route 53**: $0.50/hosted zone + $0.40/1M queries

## Step 3: Present the Estimate

Use a table format:

| Service | Configuration | Monthly Cost | Notes |
|---------|--------------|-------------|-------|
| EC2 | 3x m6g.large (On-Demand) | $XXX | Consider Savings Plans |
| RDS Aurora | 1x db.r6g.large Multi-AZ | $XXX | + storage |
| S3 | 500 GB Standard | $XXX | + requests |
| ALB | 1x ALB | $XXX | + LCU |
| CloudFront | 1 TB/mo transfer | $XXX | |
| Data Transfer | 500 GB/mo out | $XXX | |
| **Total** | | **$X,XXX** | |

### Include:
- Monthly and annual totals
- Savings Plans/RI potential savings
- Cost range (low/medium/high based on growth)
- Top 3 cost drivers and optimization suggestions

## Step 4: Optimization Recommendations

Always include:
1. Savings Plans recommendation for steady-state compute
2. Storage tier optimization (S3 lifecycle, EBS right-sizing)
3. Right-sizing opportunities (Compute Optimizer)
4. Architecture changes that could reduce costs (e.g., caching, serverless)
