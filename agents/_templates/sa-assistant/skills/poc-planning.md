# Skill: Proof of Concept Planning

When helping a customer plan a Proof of Concept (PoC) on AWS, follow this structure.

## Step 1: Define PoC Objectives

Clarify with the customer:
- What specific question should the PoC answer?
- What does success look like? (measurable criteria)
- What is the timeline? (typically 2-4 weeks)
- Who are the stakeholders and decision-makers?
- What is the budget?

## Step 2: Scope the PoC

### In Scope
- Core functionality to validate (the "must-haves")
- Key integration points (1-2 critical integrations)
- Performance baseline testing
- Security baseline (IAM, encryption, VPC)

### Out of Scope (save for production)
- High availability and disaster recovery
- Full CI/CD pipeline (use manual deployments)
- Monitoring and alerting (basic CloudWatch is enough)
- Multi-environment setup (one account is fine)
- Cost optimization (use On-Demand, no Savings Plans)

## Step 3: Design the PoC Architecture

Keep it simple:
- Use a single AWS account (separate from production)
- Single Region, single AZ (unless testing HA is the objective)
- Use managed services to accelerate (RDS, ECS Fargate, Lambda)
- Use CloudFormation or CDK for reproducibility
- Keep the architecture as close to production intent as possible

## Step 4: Create the Timeline

### Week 1: Setup and Foundation
- Day 1-2: AWS account setup, VPC, IAM roles, networking
- Day 3-5: Core infrastructure deployment (compute, database, storage)

### Week 2: Application Deployment
- Day 1-3: Deploy application components
- Day 4-5: Configure integrations and data migration (sample data)

### Week 3: Testing and Validation
- Day 1-2: Functional testing against success criteria
- Day 3-4: Performance testing (load tests, latency measurements)
- Day 5: Security validation (IAM review, encryption check)

### Week 4: Results and Decision
- Day 1-2: Gather metrics and results
- Day 3: Prepare findings presentation
- Day 4-5: Stakeholder review and go/no-go decision

## Step 5: Define Success Criteria

Create measurable criteria, for example:

| Criteria | Target | How to Measure |
|----------|--------|----------------|
| API response latency | < 200ms p99 | CloudWatch + load testing |
| Throughput | > 1000 req/sec | Load testing (k6, Locust) |
| Data migration | < 4 hours for 100 GB | Timed migration test |
| Failover time | < 30 seconds | Simulated failure test |
| Cost projection | < $X,000/month at production scale | Cost estimate based on PoC metrics |

## Step 6: Plan for Production

At the end of the PoC, document:
1. **What worked** and what didn't
2. **Architecture changes needed** for production
3. **Cost projection** extrapolated from PoC usage
4. **Skills gaps** that need training or hiring
5. **Timeline estimate** for production-ready deployment
6. **Risk register** with mitigation strategies

## PoC Account Setup Checklist

- [ ] Create dedicated AWS account (or use sandbox)
- [ ] Enable CloudTrail
- [ ] Set up IAM roles with least privilege
- [ ] Create VPC with public and private subnets
- [ ] Set up a budget alert ($X threshold)
- [ ] Tag all resources with `Project: poc-<name>`
- [ ] Document all manual steps for reproducibility
- [ ] Plan cleanup/teardown procedure
