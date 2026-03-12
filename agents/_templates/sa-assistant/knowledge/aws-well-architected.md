# AWS Well-Architected Framework

The AWS Well-Architected Framework describes key concepts, design principles, and architectural best practices for designing and running workloads in the cloud. It is organized into six pillars.

## 1. Operational Excellence

Design principles:
- Perform operations as code (IaC with CloudFormation, CDK, Terraform)
- Make frequent, small, reversible changes
- Refine operations procedures frequently
- Anticipate failure and learn from all operational events
- Use managed services to reduce operational burden

Key services: CloudFormation, CDK, AWS Config, CloudWatch, Systems Manager, X-Ray

Best practices:
- Use runbooks and playbooks for standard and incident procedures
- Implement observability with metrics, logs, and traces
- Automate deployments with CI/CD pipelines (CodePipeline, CodeDeploy)
- Use feature flags for progressive rollouts
- Conduct post-incident reviews and document lessons learned

## 2. Security

Design principles:
- Implement a strong identity foundation (least privilege via IAM)
- Enable traceability with logging and monitoring
- Apply security at all layers (network, host, application, data)
- Automate security best practices
- Protect data in transit and at rest
- Keep people away from data (automate data processing)
- Prepare for security events with incident response plans

Key services: IAM, Organizations, Control Tower, GuardDuty, Security Hub, KMS, WAF, Shield, Macie, Inspector

Best practices:
- Use AWS Organizations with SCPs for multi-account governance
- Enable CloudTrail in all regions, all accounts
- Use IAM Identity Center (SSO) for human access
- Use IAM roles (not long-lived keys) for machine access
- Encrypt everything: EBS, S3, RDS, Secrets Manager for secrets
- Use VPC endpoints for private connectivity to AWS services
- Enable GuardDuty and Security Hub across the organization

## 3. Reliability

Design principles:
- Automatically recover from failure
- Test recovery procedures
- Scale horizontally to increase aggregate workload availability
- Stop guessing capacity (use Auto Scaling)
- Manage change in automation

Key services: Route 53, ELB, Auto Scaling, CloudWatch, S3, RDS Multi-AZ, DynamoDB Global Tables

Best practices:
- Design for multi-AZ at minimum; multi-Region for critical workloads
- Use health checks and automatic failover
- Implement circuit breakers and retry with exponential backoff
- Define and test RTO/RPO for each workload
- Use chaos engineering (AWS Fault Injection Simulator)
- Implement backup strategies with automated testing of restores
- Use loosely coupled, stateless architectures

## 4. Performance Efficiency

Design principles:
- Democratize advanced technologies (use managed services)
- Go global in minutes (CloudFront, Global Accelerator, multi-Region)
- Use serverless architectures where possible
- Experiment more often
- Consider mechanical sympathy (understand how services are consumed)

Key services: Auto Scaling, Lambda, ECS/EKS, ElastiCache, CloudFront, Global Accelerator, RDS Read Replicas

Best practices:
- Right-size instances using AWS Compute Optimizer
- Use caching at every layer (CloudFront, ElastiCache, DAX)
- Choose the right database for the workload (purpose-built databases)
- Use async processing with SQS, SNS, EventBridge where possible
- Monitor and alert on performance metrics
- Load test before going to production

## 5. Cost Optimization

Design principles:
- Implement Cloud Financial Management
- Adopt a consumption model (pay for what you use)
- Measure overall efficiency
- Stop spending money on undifferentiated heavy lifting
- Analyze and attribute expenditure

Key services: Cost Explorer, Budgets, Savings Plans, Reserved Instances, Spot Instances, S3 Intelligent-Tiering

Best practices:
- Use AWS Organizations consolidated billing
- Tag all resources for cost allocation
- Right-size instances regularly (Compute Optimizer, Trusted Advisor)
- Use Savings Plans or Reserved Instances for steady-state workloads
- Use Spot Instances for fault-tolerant workloads
- Implement auto-scaling to match demand
- Use S3 lifecycle policies and Intelligent-Tiering
- Delete unused resources (EBS volumes, old snapshots, idle load balancers)

## 6. Sustainability

Design principles:
- Understand your impact
- Establish sustainability goals
- Maximize utilization
- Anticipate and adopt new, more efficient offerings
- Use managed services to share infrastructure
- Reduce downstream impact of cloud workloads

Key services: Graviton instances, Lambda, S3 Intelligent-Tiering, Auto Scaling, Customer Carbon Footprint Tool

Best practices:
- Use Graviton-based instances for better price/performance and lower energy
- Right-size resources to maximize utilization
- Use serverless and managed services to improve resource efficiency
- Optimize data storage with lifecycle policies and compression
- Choose Regions with lower carbon intensity where possible
