# AWS Service Comparisons

## Container Orchestration: ECS vs EKS

| Feature | ECS | EKS |
|---------|-----|-----|
| Orchestrator | AWS-proprietary | Kubernetes (CNCF) |
| Learning curve | Lower | Higher (Kubernetes knowledge required) |
| Pricing | No control plane charge | $0.10/hr per cluster (~$73/mo) |
| Launch types | EC2, Fargate | EC2, Fargate, Outposts, Anywhere |
| Service mesh | AWS App Mesh | Any (Istio, Linkerd, App Mesh) |
| Package format | Task Definition (JSON) | Kubernetes manifests / Helm charts |
| Multi-cloud | No | Yes (EKS Anywhere, standard K8s) |
| Ecosystem | AWS-native integrations | Vast Kubernetes ecosystem |
| IAM integration | Task roles (native) | IRSA / Pod Identity |
| Auto Scaling | Service Auto Scaling | HPA, VPA, Karpenter, Cluster Autoscaler |
| Logging | CloudWatch (native) | FluentBit/Fluentd + any backend |

**When to choose ECS:**
- Team is new to containers and wants simplicity
- Workload is AWS-only, no multi-cloud requirement
- Want deep native integration with ALB, CloudMap, CodeDeploy
- Smaller teams without dedicated platform engineering

**When to choose EKS:**
- Team already knows Kubernetes
- Need multi-cloud or hybrid portability
- Want to leverage the Kubernetes ecosystem (Helm, ArgoCD, etc.)
- Complex microservices needing advanced networking (service mesh, network policies)

## Database: RDS vs Aurora vs DynamoDB

| Feature | RDS | Aurora | DynamoDB |
|---------|-----|--------|----------|
| Type | Relational (managed) | Relational (cloud-native) | NoSQL (key-value/document) |
| Engines | MySQL, PostgreSQL, MariaDB, Oracle, SQL Server | MySQL-compatible, PostgreSQL-compatible | Proprietary |
| Storage | EBS-backed, up to 64 TB | Distributed, auto-grows up to 128 TB | Unlimited (managed) |
| Replication | Multi-AZ standby, up to 5 read replicas | 6-way replication, up to 15 read replicas | Multi-Region with Global Tables |
| Failover time | 60-120 seconds | < 30 seconds | Instant (no failover needed) |
| Scaling | Vertical (change instance) | Vertical + Aurora Serverless v2 | On-demand or provisioned capacity |
| Pricing | Instance + storage + I/O | Instance + storage + I/O (10-20% more than RDS) | Per request or provisioned WCU/RCU |
| Backups | Automated snapshots, up to 35 days | Automated snapshots, backtrack up to 72 hrs | Point-in-time recovery, on-demand backups |
| Query model | SQL | SQL | Key-value, scan, PartiQL |
| Schema | Fixed schema | Fixed schema | Schemaless |

**When to choose RDS:**
- Need specific engine features (Oracle, SQL Server)
- Migrating existing relational workloads with minimal changes
- Budget-conscious and Aurora premium not justified

**When to choose Aurora:**
- Need high availability and fast failover for relational data
- Read-heavy workloads benefiting from 15 read replicas
- Want Aurora Serverless v2 for variable/unpredictable workloads
- Need cloning for dev/test environments

**When to choose DynamoDB:**
- Consistent single-digit millisecond latency at any scale
- Simple key-value or document access patterns
- Need global multi-Region active-active (Global Tables)
- Serverless-first architecture
- Known and well-defined access patterns

## Load Balancing: ALB vs NLB

| Feature | ALB (Application) | NLB (Network) |
|---------|-------------------|----------------|
| OSI layer | Layer 7 (HTTP/HTTPS) | Layer 4 (TCP/UDP/TLS) |
| Protocol support | HTTP, HTTPS, gRPC, WebSocket | TCP, UDP, TLS |
| Routing | Path-based, host-based, header-based, query string | Port-based |
| SSL termination | Yes (with ACM integration) | Yes (TLS) or pass-through |
| Static IP | No (use Global Accelerator for static IPs) | Yes (Elastic IP per AZ) |
| Latency | Higher (L7 processing) | Ultra-low (millions of requests/sec) |
| Health checks | HTTP/HTTPS with response code matching | TCP, HTTP, HTTPS |
| WAF integration | Yes | No (use ALB behind NLB if needed) |
| Sticky sessions | Yes (cookie-based) | Yes (source IP-based) |
| Pricing | ~$0.0225/hr + LCU | ~$0.0225/hr + NLCU |

**When to choose ALB:**
- HTTP/HTTPS workloads (web apps, APIs, microservices)
- Need content-based routing (path, host, headers)
- Want WAF integration for security
- gRPC or WebSocket support needed

**When to choose NLB:**
- Need ultra-low latency or extreme throughput
- TCP/UDP protocols (databases, gaming, IoT)
- Need static IP addresses or PrivateLink
- Real-time streaming workloads

## Compute: Lambda vs Fargate

| Feature | Lambda | Fargate |
|---------|--------|---------|
| Unit of work | Function (event-driven) | Container (long-running) |
| Max duration | 15 minutes | Unlimited |
| Memory | 128 MB - 10 GB | 0.5 - 120 GB |
| vCPU | Proportional to memory (up to 6) | 0.25 - 16 vCPU |
| Scaling | Instant (concurrent executions) | Minutes (new task launch) |
| Min cost | $0 (free tier: 1M requests) | Pay per second while running |
| Cold start | Yes (100ms - 10s depending on runtime) | Yes (image pull time, 30-60s) |
| Networking | VPC optional (adds cold start) | Always in VPC |
| State | Stateless (use external storage) | Ephemeral storage up to 200 GB |
| Deployment | ZIP or container image | Container image |

**When to choose Lambda:**
- Event-driven, short-duration processing
- Sporadic or unpredictable traffic patterns
- Want zero cost when idle
- Simple API backends (API Gateway + Lambda)
- Data transformation, file processing, scheduled tasks

**When to choose Fargate:**
- Long-running services (web servers, API servers)
- Need more than 15 minutes of processing time
- Existing containerized applications
- Need sidecar containers or complex networking
- Workloads needing more than 10 GB memory
