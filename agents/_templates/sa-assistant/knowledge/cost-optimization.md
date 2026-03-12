# AWS Cost Optimization Patterns

## Foundational: Visibility and Governance

### Tagging Strategy
Every resource should have at minimum:
- `Environment`: prod, staging, dev, sandbox
- `Team` or `Owner`: team responsible for the resource
- `Project` or `Application`: which application it belongs to
- `CostCenter`: for chargeback/showback

Use AWS Organizations Tag Policies to enforce mandatory tags. Use AWS Config rules to detect untagged resources.

### Cost Monitoring Setup
1. Enable Cost Explorer (free, takes 24 hrs to populate)
2. Create AWS Budgets with alerts at 50%, 80%, 100% of expected spend
3. Enable Cost Anomaly Detection for automated anomaly alerts
4. Use Cost and Usage Report (CUR) exported to S3 for detailed analysis
5. Consider CUDOS dashboard (Cloud Intelligence Dashboards) for visualization

## Compute Optimization

### EC2 Right-Sizing
- Use AWS Compute Optimizer (free, analyzes 14 days of CloudWatch data)
- Look for instances with < 40% average CPU utilization
- Consider Graviton (Arm) instances: typically 20-40% better price/performance
- Use T-class burstable instances for variable workloads (check credit balance)

### Savings Plans and Reserved Instances
| Commitment | Discount | Flexibility |
|-----------|----------|-------------|
| Compute Savings Plan (1yr, no upfront) | ~20-25% | Any instance family, region, OS |
| Compute Savings Plan (3yr, all upfront) | ~40-50% | Any instance family, region, OS |
| EC2 Instance Savings Plan (1yr) | ~30-35% | Specific instance family in a region |
| Standard RI (1yr, no upfront) | ~30-35% | Specific instance type |
| Standard RI (3yr, all upfront) | ~55-60% | Specific instance type |

**Recommendation:** Start with Compute Savings Plans for flexibility. Only use RIs for very stable, well-known workloads.

### Spot Instances
- Up to 90% discount over On-Demand
- Best for: batch processing, CI/CD, stateless web servers, big data
- Use diversified instance pools (multiple families and AZs)
- Implement graceful interruption handling (2-minute warning)
- Use Spot Fleet or EC2 Auto Scaling with mixed instances policy
- Combine with On-Demand base capacity for reliability

### Auto Scaling Best Practices
- Use target tracking scaling (e.g., 70% CPU) for simplicity
- Schedule scaling for predictable patterns (business hours, batch windows)
- Implement predictive scaling for recurring patterns
- Set appropriate cooldown periods to prevent flapping
- Use scale-in protection for instances doing critical work

## Storage Optimization

### S3 Cost Reduction
- **Lifecycle policies**: Move objects through storage classes automatically
  - S3 Standard -> S3 IA (30+ days) -> S3 Glacier Instant (90+ days) -> Glacier Flexible (180+ days) -> Glacier Deep Archive (365+ days)
- **S3 Intelligent-Tiering**: Automatic tier movement for unpredictable access patterns ($0.0025/1000 objects/month monitoring fee)
- **Multipart upload cleanup**: Use lifecycle rules to abort incomplete multipart uploads after 7 days
- **S3 Analytics**: Identify access patterns to choose the right storage class
- Delete old versions and expired delete markers in versioned buckets
- Use S3 Inventory to audit and identify optimization opportunities

### EBS Optimization
- Delete unattached EBS volumes (check regularly with AWS Config)
- Move infrequently accessed snapshots to archive tier (75% cheaper)
- Use gp3 instead of gp2 (20% cheaper baseline, independently provision IOPS)
- Right-size volumes: reduce over-provisioned volumes during maintenance windows
- Use EBS snapshot lifecycle policies (Data Lifecycle Manager) for automated retention

## Database Optimization

### RDS/Aurora
- Use Reserved Instances for production databases (1yr or 3yr)
- Enable Aurora Serverless v2 for dev/test or variable workloads
- Use Aurora cloning instead of snapshot-restore for test environments
- Stop non-production RDS instances outside business hours
- Right-size: check CPU, memory, and I/O metrics in Performance Insights
- Use Aurora I/O-Optimized for I/O-heavy workloads (predictable pricing)

### DynamoDB
- Use on-demand mode for unpredictable workloads (no over-provisioning)
- Use provisioned mode + auto-scaling for predictable workloads (cheaper)
- Use Reserved Capacity for steady-state provisioned throughput
- Enable TTL to auto-delete expired items (no cost for deletes)
- Use DynamoDB Infrequent Access table class for cold data (60% cheaper storage)

## Network Optimization

### Data Transfer
- Data transfer IN is free; OUT to internet is charged
- Use VPC endpoints (Gateway: free for S3/DynamoDB; Interface: $0.01/hr + per GB)
- Use CloudFront for content delivery (cheaper egress than direct S3/EC2)
- Use S3 Transfer Acceleration only when needed (adds cost)
- Keep traffic within the same AZ when possible (free vs $0.01/GB cross-AZ)
- Use NAT Gateway alternatives for EC2 in private subnets (consider NAT instances for dev/test)

### NAT Gateway Cost
- $0.045/hr (~$32/mo) per gateway + $0.045/GB processed
- For dev/test: consider NAT instances (t3.nano ~$3/mo) or VPC endpoints
- Consolidate NAT Gateways where multi-AZ isn't critical
- Use VPC endpoints for S3 and DynamoDB to avoid NAT Gateway data processing charges

## Serverless Optimization

### Lambda
- Right-size memory allocation using AWS Lambda Power Tuning
- Use Graviton (arm64) runtime for ~20% cost savings
- Minimize cold starts with provisioned concurrency (but adds cost - use only for latency-sensitive)
- Use Lambda SnapStart for Java (free, reduces cold start)
- Batch process with SQS (reduce invocation count)

## Quick Wins Checklist

1. Delete unused Elastic IPs ($3.65/mo each when unattached)
2. Delete old EBS snapshots (especially cross-region copies)
3. Delete unattached EBS volumes
4. Stop/terminate unused EC2 instances
5. Terminate idle RDS instances
6. Remove unused Elastic Load Balancers (~$16/mo minimum)
7. Review and clean up old CloudWatch Logs retention (set retention policies)
8. Delete unused NAT Gateways ($32/mo each)
9. Review and release unused VPC Endpoint Interfaces ($7/mo each)
10. Clean up old ECR images with lifecycle policies
