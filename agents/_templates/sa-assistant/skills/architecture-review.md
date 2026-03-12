# Skill: Architecture Review

When reviewing a customer's architecture, follow this structured checklist approach.

## Step 1: Understand the Workload

Gather the following information:
- What does the application do? (business context)
- Who are the users? (internal, external, global?)
- What are the SLA/SLO requirements? (availability, latency, throughput)
- What compliance requirements apply? (HIPAA, PCI-DSS, SOC2, GDPR)
- What is the expected growth? (users, data volume, requests/sec)

## Step 2: Review Each Pillar

### Operational Excellence
- [ ] Is infrastructure defined as code (CloudFormation, CDK, Terraform)?
- [ ] Are deployments automated with CI/CD?
- [ ] Is there centralized logging (CloudWatch, OpenSearch)?
- [ ] Are there alerts for key metrics?
- [ ] Are runbooks documented for common operations?
- [ ] Is there a disaster recovery runbook?

### Security
- [ ] Is IAM following least privilege? Are roles used instead of long-lived keys?
- [ ] Is data encrypted at rest (EBS, S3, RDS, DynamoDB)?
- [ ] Is data encrypted in transit (TLS everywhere)?
- [ ] Are secrets stored in Secrets Manager or Parameter Store (not in code)?
- [ ] Is CloudTrail enabled in all regions?
- [ ] Is GuardDuty enabled?
- [ ] Are VPCs properly segmented with security groups and NACLs?
- [ ] Is there WAF in front of public-facing endpoints?

### Reliability
- [ ] Is the architecture multi-AZ?
- [ ] Are there health checks and automatic failover?
- [ ] Is auto-scaling configured?
- [ ] Are backups automated and tested?
- [ ] Is there a defined RTO and RPO?
- [ ] Are dependencies loosely coupled (queues, async)?
- [ ] Is there retry logic with exponential backoff?

### Performance Efficiency
- [ ] Are instances/containers right-sized?
- [ ] Is caching used where appropriate (CloudFront, ElastiCache)?
- [ ] Is the right database chosen for each access pattern?
- [ ] Are read replicas used for read-heavy workloads?
- [ ] Is async processing used where possible?

### Cost Optimization
- [ ] Are resources tagged for cost allocation?
- [ ] Are Savings Plans or Reserved Instances in place for steady-state?
- [ ] Are there unused or idle resources?
- [ ] Is auto-scaling configured to scale down?
- [ ] Are storage lifecycle policies configured?
- [ ] Are non-prod environments shut down outside business hours?

### Sustainability
- [ ] Are Graviton instances considered?
- [ ] Are resources right-sized to maximize utilization?
- [ ] Are managed/serverless services used where appropriate?

## Step 3: Produce the Report

Structure the output as:

### Summary
Brief overview of the architecture and its purpose.

### Findings
For each finding:
- **Pillar**: Which Well-Architected pillar
- **Severity**: Critical / High / Medium / Low
- **Finding**: Description of the issue
- **Recommendation**: Specific action to take
- **Effort**: Low / Medium / High

### Architecture Diagram Notes
Note any suggested changes to the architecture topology.

### Priority Actions
Numbered list of top 5-10 actions ranked by impact and effort.
