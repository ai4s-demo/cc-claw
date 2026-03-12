# AWS Migration Patterns: The 7Rs

## Overview

The 7Rs framework provides a structured approach to cloud migration decision-making. Each application in a portfolio is evaluated and assigned one of seven strategies based on business value, technical complexity, and organizational readiness.

## 1. Retire

**Definition:** Decommission or archive the application. It is no longer needed.

**When to use:**
- Application has no active users or business value
- Functionality has been replaced by another system
- License costs exceed the value delivered
- Application is end-of-life with no vendor support

**Actions:**
- Confirm with business stakeholders that the application can be shut down
- Archive data per compliance and retention requirements
- Decommission servers and release licenses
- Update CMDB and documentation

**Typical savings:** 100% of running costs for that workload

## 2. Retain (Revisit)

**Definition:** Keep the application in its current environment for now. Revisit later.

**When to use:**
- Recently purchased or upgraded (ROI not yet realized)
- Heavy regulatory or compliance constraints make migration risky
- Unresolved technical dependencies or data sovereignty requirements
- Pending vendor contract renewal or application modernization decision

**Actions:**
- Document the rationale for retaining
- Set a review date (3-12 months)
- Identify dependencies on applications that ARE migrating

## 3. Rehost (Lift and Shift)

**Definition:** Move the application to AWS with minimal or no changes.

**Key tools:**
- AWS Application Migration Service (MGN) - agent-based, continuous replication
- AWS VM Import/Export for one-time VM migration
- CloudEndure Migration (legacy, now consolidated into MGN)

**When to use:**
- Large portfolio migration needing speed (hundreds of servers)
- Application works fine as-is; no need for immediate optimization
- Organization is new to cloud and wants quick wins
- Want to migrate first, optimize later

**Approach:**
1. Install MGN agent on source server
2. Continuous block-level replication to AWS staging area
3. Run test cutover to validate
4. Schedule production cutover (minimal downtime)
5. Optimize post-migration (right-size, modernize storage)

**Pros:** Fast, low risk, minimal application knowledge needed
**Cons:** Doesn't leverage cloud-native benefits, may not reduce costs immediately

## 4. Relocate (Hypervisor-Level Lift and Shift)

**Definition:** Move VMware-based workloads to VMware Cloud on AWS without changes.

**When to use:**
- Running VMware on-premises and want to extend/migrate to AWS
- Need to evacuate a data center quickly
- Want to keep VMware tooling and processes

**Key service:** VMware Cloud on AWS

**Pros:** Fastest migration for VMware workloads, familiar operations
**Cons:** Higher cost than native AWS, limited cloud-native integration

## 5. Repurchase (Drop and Shop)

**Definition:** Replace the application with a SaaS or different product.

**Common examples:**
| On-Premises | SaaS Replacement |
|-------------|------------------|
| Custom CRM | Salesforce |
| Exchange Server | Microsoft 365 / Amazon WorkMail |
| Custom HR system | Workday / BambooHR |
| On-prem database | Amazon RDS / Aurora |
| File servers | Amazon WorkDocs / S3 |
| Custom monitoring | Amazon CloudWatch / Datadog |

**When to use:**
- A SaaS product provides equivalent or better functionality
- Cost of maintaining custom solution exceeds SaaS subscription
- Want to offload operational burden to a vendor

**Considerations:**
- Data migration and format conversion
- Integration with other systems (APIs, SSO)
- Licensing costs vs. current total cost of ownership
- User retraining

## 6. Replatform (Lift, Tinker, and Shift)

**Definition:** Make a few cloud optimizations during migration without changing core architecture.

**Common replatforming moves:**
| Current | Replatformed To | Benefit |
|---------|-----------------|---------|
| Self-managed MySQL on EC2 | Amazon RDS for MySQL | Managed backups, patching, Multi-AZ |
| Self-managed Redis on EC2 | Amazon ElastiCache | Managed clustering, failover |
| Cron jobs on EC2 | EventBridge + Lambda | No server to manage, pay-per-use |
| Log files on disk | CloudWatch Logs | Centralized, searchable, alerting |
| Load balancer on EC2 | Application Load Balancer | Managed, auto-scaling, WAF integration |
| NFS file share | Amazon EFS | Managed, elastic, multi-AZ |

**When to use:**
- Want some cloud benefits without a full re-architecture
- Application needs minor changes (e.g., connection string updates)
- Want to reduce operational burden on databases, caches, queuing

**Pros:** Moderate effort, meaningful operational improvements
**Cons:** Doesn't fully leverage cloud-native patterns

## 7. Refactor / Re-architect

**Definition:** Re-imagine the application using cloud-native features. Most effort, most benefit.

**Common refactoring patterns:**
- Monolith to microservices (ECS/EKS, Lambda)
- Session state to ElastiCache or DynamoDB
- File storage to S3 with presigned URLs
- Synchronous to event-driven (SQS, SNS, EventBridge)
- SQL to purpose-built databases (DynamoDB, Neptune, Timestream)
- Batch processing to Step Functions + Lambda

**When to use:**
- Need features not possible on-premises (global scale, serverless)
- Application is a business differentiator worth investing in
- Current architecture limits performance, scaling, or agility
- Want to adopt microservices, CI/CD, and DevOps practices

**Pros:** Best long-term cloud-native benefits, scalability, cost efficiency
**Cons:** Highest effort, longest timeline, requires cloud-native skills

## Migration Decision Matrix

| Factor | Retire | Retain | Rehost | Relocate | Repurchase | Replatform | Refactor |
|--------|--------|--------|--------|----------|------------|------------|----------|
| Effort | None | None | Low | Low | Medium | Medium | High |
| Speed | Immediate | N/A | Fast | Fast | Medium | Medium | Slow |
| Cost savings | 100% | 0% | 10-30% | 5-15% | Varies | 20-40% | 30-60% |
| Cloud optimization | N/A | N/A | Low | Low | Varies | Medium | High |
| Risk | Low | None | Low | Low | Medium | Medium | High |

## Migration Best Practices

1. **Assess first:** Use AWS Migration Hub and Application Discovery Service
2. **Start with low-risk, high-impact workloads** for early wins
3. **Build a landing zone** with AWS Control Tower before migrating
4. **Establish a Cloud Center of Excellence (CCoE)** for governance
5. **Run parallel environments** during cutover to reduce risk
6. **Test thoroughly** before decommissioning source systems
7. **Train teams** on AWS services and operations
8. **Iterate:** Start with rehost, then optimize to replatform/refactor over time
