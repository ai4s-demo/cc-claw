# ClaudeClaw Enterprise Improvement Roadmap

> Version: 1.0 | Date: 2026-03-12 | Status: Draft

---

## Overview

ClaudeClaw is a Configuration-as-Agent platform wrapping Claude Code CLI + Amazon Bedrock. This roadmap covers the work needed to bring it from current MVP to enterprise-grade production readiness.

**Current State**: Single-node deployment, in-memory sessions, basic Feishu integration, admin UI with SSE streaming, multi-agent routing via slash commands and interactive cards.

---

## Phase 1: Security & Stability Foundation (P0)

**Goal**: Meet minimum enterprise security requirements, prevent data loss.
**Duration**: 3 weeks
**Dependency**: None — must be completed before any enterprise pilot.

### 1.1 Authentication & RBAC (Week 1-2)

| Task | Module | Description |
|------|--------|-------------|
| 1.1.1 | gateway | Replace single `ADMIN_API_KEY` with JWT-based auth (issue/verify tokens) |
| 1.1.2 | gateway | Add role model: `admin`, `operator`, `viewer` with permission matrix |
| 1.1.3 | admin | Login page with username/password, token storage, auto-refresh |
| 1.1.4 | gateway | Per-agent access control — operators can only manage assigned agents |
| 1.1.5 | gateway | Rate limiting per user/IP (e.g. 60 req/min for API, 20 msg/min for chat) |

### 1.2 Session Persistence (Week 1-2)

| Task | Module | Description |
|------|--------|-------------|
| 1.2.1 | runtime | Abstract `SessionManager` behind `SessionStore` interface |
| 1.2.2 | runtime | Implement `RedisSessionStore` (Redis/ElastiCache backend) |
| 1.2.3 | runtime | Implement `DynamoSessionStore` as alternative for serverless deployments |
| 1.2.4 | runtime | Session migration script for zero-downtime store switching |

### 1.3 Secret Management (Week 2)

| Task | Module | Description |
|------|--------|-------------|
| 1.3.1 | shared | Create `SecretProvider` interface with `get(key)` method |
| 1.3.2 | shared | Implement `AwsSecretsManagerProvider` |
| 1.3.3 | shared | Implement `EnvFileProvider` for local dev (current behavior) |
| 1.3.4 | all | Migrate all secret reads (Feishu appSecret, API keys) to use provider |

### 1.4 Input Sanitization & Safety (Week 2-3)

| Task | Module | Description |
|------|--------|-------------|
| 1.4.1 | runtime | Add prompt injection detection layer before CLI invocation |
| 1.4.2 | runtime | Implement `--allowedTools` whitelist per agent (from agent config) |
| 1.4.3 | gateway | Sanitize all webhook inputs; reject oversized payloads (>10KB) |
| 1.4.4 | runtime | Add output filtering — strip file paths, internal errors from user-facing replies |
| 1.4.5 | runtime | Token budget enforcement: `--max-turns` per agent config |

### 1.5 HTTPS & Network Security (Week 3)

| Task | Module | Description |
|------|--------|-------------|
| 1.5.1 | gateway | TLS termination support (direct or via ALB/nginx) |
| 1.5.2 | gateway | CORS configuration for admin UI |
| 1.5.3 | gateway | Webhook signature verification hardening (Feishu encrypt_key support) |
| 1.5.4 | infra | Document recommended network architecture (VPC, security groups) |

---

## Phase 2: Operational Readiness (P1)

**Goal**: Production monitoring, multi-tenant support, reliable message delivery.
**Duration**: 4 weeks
**Dependency**: Phase 1 complete.

### 2.1 Observability & Logging (Week 4-5)

| Task | Module | Description |
|------|--------|-------------|
| 2.1.1 | shared | Structured JSON logging with correlation IDs (request → session → CLI) |
| 2.1.2 | shared | CloudWatch / OpenTelemetry integration for metrics export |
| 2.1.3 | runtime | Per-request metrics: CLI spawn time, Bedrock latency, total duration, token count |
| 2.1.4 | gateway | Request/response logging with PII masking |
| 2.1.5 | admin | Health dashboard page: active sessions, queue depth, error rate, p95 latency |
| 2.1.6 | infra | CloudWatch alarms: error rate > 5%, p95 > 30s, CLI spawn failures |

### 2.2 Audit Trail (Week 5)

| Task | Module | Description |
|------|--------|-------------|
| 2.2.1 | shared | Define `AuditEvent` schema (who, what, when, agentId, platform, result) |
| 2.2.2 | gateway | Log all admin operations (agent CRUD, config changes, routing changes) |
| 2.2.3 | runtime | Log all user conversations (userId, agentId, input summary, output summary, tokens) |
| 2.2.4 | shared | Implement `AuditStore` with DynamoDB backend (queryable by time, user, agent) |
| 2.2.5 | admin | Audit log viewer page with filters |

### 2.3 Message Queue & Reliability (Week 5-6)

| Task | Module | Description |
|------|--------|-------------|
| 2.3.1 | gateway | Replace direct CLI spawn with SQS/Redis queue for message processing |
| 2.3.2 | runtime | Worker process: dequeue message → spawn CLI → stream results back |
| 2.3.3 | gateway | Deduplication: track Feishu `event_id` to prevent double processing |
| 2.3.4 | gateway | Retry with exponential backoff for failed CLI invocations |
| 2.3.5 | gateway | Dead letter queue for messages that fail after max retries |

### 2.4 Multi-Tenant Isolation (Week 6-7)

| Task | Module | Description |
|------|--------|-------------|
| 2.4.1 | shared | Add `tenantId` to all data models (sessions, agents, audit) |
| 2.4.2 | gateway | Tenant resolution from webhook source or API token |
| 2.4.3 | runtime | Per-tenant agent directory isolation (`agents/{tenantId}/{agentId}/`) |
| 2.4.4 | runtime | Per-tenant CLI concurrency limits |
| 2.4.5 | admin | Tenant selector in admin UI (super-admin can switch tenants) |

### 2.5 Agent Versioning (Week 7)

| Task | Module | Description |
|------|--------|-------------|
| 2.5.1 | runtime | Git-based agent config versioning (each save = commit) |
| 2.5.2 | admin | Version history page: diff view, rollback button |
| 2.5.3 | runtime | Canary deployment: route X% of traffic to new agent version |
| 2.5.4 | admin | A/B comparison: run same prompt against two agent versions |

---

## Phase 3: Scale & Performance (P1-P2)

**Goal**: Handle 100+ concurrent users, horizontal scaling, reduce latency.
**Duration**: 3 weeks
**Dependency**: Phase 2.3 (message queue) must be complete.

### 3.1 Horizontal Scaling (Week 8-9)

| Task | Module | Description |
|------|--------|-------------|
| 3.1.1 | infra | Containerize gateway + runtime (Docker, ECS Fargate) |
| 3.1.2 | infra | Auto-scaling based on queue depth and CPU |
| 3.1.3 | gateway | Stateless gateway: all state in Redis/DynamoDB |
| 3.1.4 | runtime | CLI process pool: pre-warm N idle processes to reduce spawn latency |
| 3.1.5 | infra | CDN for admin UI static assets (CloudFront) |

### 3.2 Performance Optimization (Week 9-10)

| Task | Module | Description |
|------|--------|-------------|
| 3.2.1 | runtime | Knowledge pre-compilation: generate embeddings at deploy time, not per-request |
| 3.2.2 | runtime | Response caching: cache identical prompts within TTL (configurable per agent) |
| 3.2.3 | runtime | Parallel tool execution hints in CLAUDE.md to reduce turn count |
| 3.2.4 | gateway | WebSocket support for admin UI (replace SSE for bidirectional streaming) |
| 3.2.5 | runtime | CLI startup optimization: investigate `--resume` session pooling |

---

## Phase 4: Enterprise Features (P2)

**Goal**: Differentiated capabilities for enterprise customers.
**Duration**: 4 weeks
**Dependency**: Phase 1-2 complete; Phase 3 in parallel.

### 4.1 Platform Integrations (Week 10-12)

| Task | Module | Description |
|------|--------|-------------|
| 4.1.1 | gateway | Slack adapter (Bot Events API, slash commands, interactive blocks) |
| 4.1.2 | gateway | DingTalk adapter (webhook + outgoing robot) |
| 4.1.3 | gateway | Microsoft Teams adapter (Bot Framework) |
| 4.1.4 | gateway | Generic webhook adapter (configurable payload mapping) |
| 4.1.5 | shared | Platform adapter test harness (mock webhook sender) |

### 4.2 Knowledge Management (Week 11-12)

| Task | Module | Description |
|------|--------|-------------|
| 4.2.1 | runtime | Auto-sync knowledge from S3/Confluence/Notion via scheduled jobs |
| 4.2.2 | runtime | Chunking & embedding pipeline for large documents |
| 4.2.3 | runtime | RAG integration: vector search → inject relevant chunks into context |
| 4.2.4 | admin | Knowledge upload UI: drag-and-drop, preview, chunk visualization |
| 4.2.5 | admin | Knowledge freshness indicator (last synced, source URL) |

### 4.3 Analytics & Insights (Week 12-13)

| Task | Module | Description |
|------|--------|-------------|
| 4.3.1 | admin | Usage dashboard: messages/day, tokens/day, cost estimate per agent |
| 4.3.2 | admin | User satisfaction tracking (thumbs up/down on responses) |
| 4.3.3 | admin | Agent performance comparison: response time, token usage, user ratings |
| 4.3.4 | shared | Export audit data to S3 for offline analytics (Athena/QuickSight) |
| 4.3.5 | admin | Cost allocation reports by tenant/agent/user |

### 4.4 Workflow & Orchestration (Week 13-14)

| Task | Module | Description |
|------|--------|-------------|
| 4.4.1 | runtime | Agent chaining: output of agent A → input of agent B |
| 4.4.2 | runtime | Approval workflows: human-in-the-loop before executing certain tools |
| 4.4.3 | runtime | Scheduled agent runs (cron-based: daily report generation, etc.) |
| 4.4.4 | admin | Visual workflow builder (drag-and-drop agent pipeline) |

---

## Phase 5: Advanced Capabilities (P2-P3)

**Goal**: Long-term competitive advantages.
**Duration**: Ongoing
**Dependency**: Phase 1-3 complete.

| Task | Module | Description | Priority |
|------|--------|-------------|----------|
| 5.1 | runtime | Multi-model fallback: Bedrock → OpenAI → local model | P2 |
| 5.2 | runtime | Fine-tuning data collection: flag good conversations for training | P3 |
| 5.3 | admin | Agent marketplace: share/import agent configs across tenants | P3 |
| 5.4 | runtime | MCP server integration: connect agents to external tool servers | P2 |
| 5.5 | gateway | Voice message support (Feishu audio → STT → agent → TTS → reply) | P3 |
| 5.6 | runtime | Image/file understanding (multimodal input via Feishu file messages) | P2 |
| 5.7 | admin | Prompt playground: test & iterate prompts with version comparison | P2 |
| 5.8 | infra | Multi-region deployment with session affinity | P3 |

---

## Summary Timeline

```
Week  1-3   ████████████  Phase 1: Security & Stability (P0)
Week  4-7   ████████████████  Phase 2: Operational Readiness (P1)
Week  8-10  ████████████  Phase 3: Scale & Performance (P1-P2)
Week 10-14  ████████████████████  Phase 4: Enterprise Features (P2)
Week 14+    ░░░░░░░░░░░░░░░░  Phase 5: Advanced (Ongoing)
```

## Resource Estimate

| Phase | Effort (person-weeks) | Key Skills Needed |
|-------|----------------------|-------------------|
| Phase 1 | 6-8 | Backend security, AWS |
| Phase 2 | 8-10 | Backend, DevOps, Frontend |
| Phase 3 | 6-8 | DevOps, Performance engineering |
| Phase 4 | 8-12 | Full-stack, Platform API expertise |
| Phase 5 | Ongoing | ML, Full-stack |
| **Total** | **28-38** | |

## Risk Register

| Risk | Impact | Mitigation |
|------|--------|------------|
| Claude Code CLI deprecation or breaking changes | High | Abstract CLI interaction behind interface; monitor release notes |
| Bedrock API rate limits under load | Medium | Request limit increase early; implement queue-based throttling |
| Feishu API changes (card format, webhook schema) | Medium | Version-pin API calls; adapter pattern isolates changes |
| Session data loss during scaling events | High | Phase 2 persistence must precede Phase 3 scaling |
| Token cost explosion from uncontrolled agents | High | Phase 1.4.5 budget enforcement is critical path |

---

## Decision Log

| Decision | Date | Rationale |
|----------|------|-----------|
| Use Claude Code CLI (not SDK) | 2026-03 | No programmatic SDK available; CLI with `--output-format stream-json` provides sufficient control |
| In-memory sessions for MVP | 2026-03 | Simplicity; Phase 2 adds persistence |
| SSE over WebSocket for streaming | 2026-03 | Simpler implementation; EventSource API widely supported; upgrade to WS in Phase 3 |
| Feishu-first platform support | 2026-03 | Primary customer requirement; other platforms in Phase 4 |
