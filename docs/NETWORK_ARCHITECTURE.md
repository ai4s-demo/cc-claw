# ClaudeClaw Network Architecture

## Recommended Deployment (AWS)

```
                    Internet
                       |
               +-------+-------+
               | ALB (HTTPS)   |  <-- TLS terminated here
               | Port 443      |
               +-------+-------+
                       |
              +--------+--------+
              | Security Group: |
              | Allow ALB only  |
              +--------+--------+
                       |
               +-------+-------+
               | ECS Fargate    |
               | ClaudeClaw     |
               | Port 3978      |
               +-------+-------+
                       |
              +--------+--------+
              | Private Subnet  |
              +--------+--------+
                       |
               +-------+-------+
               | ElastiCache    |
               | Redis (6379)   |
               +---------------+
```

## Security Group Rules

### ALB Security Group

| Direction | Port | Source       | Description                    |
|-----------|------|-------------|--------------------------------|
| Inbound   | 443  | 0.0.0.0/0  | HTTPS from internet            |
| Outbound  | 3978 | ECS SG      | Forward to application         |

### ECS Security Group

| Direction | Port | Source       | Description                    |
|-----------|------|-------------|--------------------------------|
| Inbound   | 3978 | ALB SG      | Traffic from ALB only          |
| Outbound  | 443  | 0.0.0.0/0  | Outbound HTTPS (Bedrock, Feishu, Slack APIs) |
| Outbound  | 6379 | Redis SG    | Redis connection               |

### Redis Security Group

| Direction | Port | Source       | Description                    |
|-----------|------|-------------|--------------------------------|
| Inbound   | 6379 | ECS SG      | Redis from ECS only            |

## TLS Configuration

- TLS is terminated at the ALB using an ACM certificate.
- The ALB forwards traffic to ECS over HTTP on port 3978 (private network).
- Enforce HTTPS by redirecting HTTP (port 80) to HTTPS (port 443) at the ALB.
- Use TLS 1.2+ minimum policy on the ALB listener (`ELBSecurityPolicy-TLS13-1-2-2021-06` or newer).

## Feishu Webhook Security

- Feishu sends webhooks from a known set of IP ranges. Configure the ALB or WAF to restrict `/api/messages/feishu` to Feishu IP ranges when available.
- Set `FEISHU_VERIFICATION_TOKEN` to validate webhook authenticity.
- Set `FEISHU_ENCRYPT_KEY` to enable AES-256-CBC decryption of encrypted webhook payloads.
- Both verification token and encrypt key are configured in the Feishu Open Platform console.

## Slack Webhook Security

- Slack signs webhooks with HMAC-SHA256 using the signing secret. The SlackAdapter verifies this automatically.
- Restrict `/api/messages/slack` to Slack IP ranges if additional hardening is needed.

## CORS Configuration

- Set `CORS_ALLOWED_ORIGINS` environment variable to a comma-separated list of allowed origins (e.g., `https://admin.example.com,https://app.example.com`).
- If not set, CORS defaults to `*` (open to all origins) -- suitable for development only.
- In production, always set `CORS_ALLOWED_ORIGINS` to restrict cross-origin access to the admin API and SSE streaming endpoints.

## Redis

- Deploy Redis (ElastiCache) in a private subnet with no public access.
- Enable encryption in transit (TLS) and at rest.
- Use AUTH token for Redis authentication (`REDIS_PASSWORD` env var).
- Redis is used for session persistence; data loss results in session resets but no data corruption.

## Environment Variables (Network/Security)

| Variable                  | Description                                      |
|---------------------------|--------------------------------------------------|
| `CORS_ALLOWED_ORIGINS`    | Comma-separated list of allowed CORS origins     |
| `FEISHU_VERIFICATION_TOKEN` | Feishu webhook verification token             |
| `FEISHU_ENCRYPT_KEY`      | Feishu webhook AES-256-CBC encryption key        |
| `SLACK_SIGNING_SECRET`    | Slack webhook HMAC signing secret                |
| `REDIS_URL`               | Redis connection URL (e.g., `redis://host:6379`) |
| `REDIS_PASSWORD`          | Redis AUTH password                              |
| `JWT_SECRET`              | Secret for JWT token signing (HS256)             |
| `ADMIN_API_KEY`           | Legacy API key for admin endpoints               |
