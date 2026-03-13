import { PlatformAdapter, PlatformMessage, Logger, AuditEntry, CircuitBreakerState } from '@claw/shared';
import { ClaudeClient, QueryOptions, StreamChunk, SessionManager, TokenTracker, sanitizeUserInput, filterOutput, checkGuardrails } from '@claw/runtime';
import { MessageRouter } from './router';
import { RateLimiter } from './rate-limiter';

const log = new Logger('message-handler');
const auditLog = new Logger('audit');

const CIRCUIT_BREAKER_THRESHOLD = 5;
const CIRCUIT_BREAKER_WINDOW_MS = 10 * 60 * 1000;
const CIRCUIT_BREAKER_RESET_MS = 5 * 60 * 1000;
const STREAM_UPDATE_INTERVAL_MS = 2000; // Throttle progressive updates to IM channels

export class MessageHandler {
  private readonly claudeClient: ClaudeClient;
  private readonly router: MessageRouter;
  private readonly rateLimiter: RateLimiter;
  private readonly sessionManager: SessionManager;
  private readonly circuitBreakers = new Map<string, CircuitBreakerState>();
  private readonly recentQueries = new Map<string, { text: string; timestamp: number }>();
  private readonly REPEAT_WINDOW_MS = 5 * 60 * 1000;
  private readonly enableStreaming: boolean;
  private readonly tokenTracker?: TokenTracker;

  constructor(
    claudeClient: ClaudeClient,
    router: MessageRouter,
    sessionManager: SessionManager,
    rateLimiter?: RateLimiter,
    enableStreaming = false,
    tokenTracker?: TokenTracker,
  ) {
    this.claudeClient = claudeClient;
    this.router = router;
    this.sessionManager = sessionManager;
    this.rateLimiter = rateLimiter || new RateLimiter();
    this.enableStreaming = enableStreaming;
    this.tokenTracker = tokenTracker;
    log.info('MessageHandler initialized', { streaming: enableStreaming });
  }

  async handleMessage(adapter: PlatformAdapter, msg: PlatformMessage): Promise<void> {
    // Parse slash commands first
    const cmd = this.router.parseCommand(msg);

    if (cmd.type === 'help' || cmd.type === 'agents') {
      const agents = this.router.getAvailableAgents();
      const currentAgent = this.router.route(msg);
      // Try sending interactive card (Feishu), fall back to text
      if (typeof (adapter as any).sendAgentCard === 'function') {
        await (adapter as any).sendAgentCard(msg, agents, currentAgent);
      } else {
        const agentList = agents.map(a => a === currentAgent ? `• **${a}** (current)` : `• ${a}`).join('\n');
        await adapter.sendReply(msg,
          `Available agents:\n${agentList}\n\nSwitch: \`/<agent-name> <question>\`\nNew conversation: \`/new\``,
        ).catch(() => {});
      }
      return;
    }

    if (cmd.type === 'new') {
      const agentId = this.router.route(msg);
      await this.sessionManager.expire(msg.platform, msg.userId, agentId);
      this.router.clearUserAgent(msg.platform, msg.userId);
      await adapter.sendReply(msg, '🔄 New conversation started.').catch(() => {});
      log.info('Session reset by user', { userId: msg.userId, agentId });
      return;
    }

    if (cmd.type === 'switch') {
      // Switch agent and optionally send the remaining text
      this.router.setUserAgent(msg.platform, msg.userId, cmd.agentId!);
      if (!cmd.text) {
        await adapter.sendReply(msg, `✅ Switched to **${cmd.agentId}**`).catch(() => {});
        return;
      }
      // Override message text with the remaining part, set agentId
      msg.text = cmd.text;
      msg.agentId = cmd.agentId!;
    }

    if (cmd.type === 'remember') {
      const agentId = this.router.route(msg);
      const agentConfig = this.claudeClient.getAgentConfig(agentId);
      if (agentConfig?.memory?.enabled && cmd.key) {
        try {
          const memoryStore = this.claudeClient.getMemoryStore(agentId);
          memoryStore.setUserContext(`${msg.platform}:${msg.userId}`, cmd.key, cmd.text);
          await adapter.sendReply(msg, `Remembered: **${cmd.key}** = ${cmd.text}`).catch(() => {});
        } catch (err) {
          log.warn('Failed to set user context', { error: String(err) });
          await adapter.sendReply(msg, 'Failed to save memory.').catch(() => {});
        }
      } else {
        await adapter.sendReply(msg, 'Memory is not enabled for this agent.').catch(() => {});
      }
      return;
    }

    if (cmd.type === 'forget') {
      const agentId = this.router.route(msg);
      const agentConfig = this.claudeClient.getAgentConfig(agentId);
      if (agentConfig?.memory?.enabled) {
        try {
          const memoryStore = this.claudeClient.getMemoryStore(agentId);
          memoryStore.clearUserMemory(`${msg.platform}:${msg.userId}`);
          await adapter.sendReply(msg, 'Your personal memory has been cleared.').catch(() => {});
        } catch (err) {
          log.warn('Failed to clear user memory', { error: String(err) });
          await adapter.sendReply(msg, 'Failed to clear memory.').catch(() => {});
        }
      } else {
        await adapter.sendReply(msg, 'Memory is not enabled for this agent.').catch(() => {});
      }
      return;
    }

    const startMs = Date.now();
    const agentId = this.router.route(msg);

    log.info('Message received', {
      platform: msg.platform,
      userId: msg.userId,
      userName: msg.userName,
      conversationId: msg.conversationId,
      agentId,
      textLength: msg.text.length,
      textPreview: msg.text.substring(0, 100),
    });

    // Rate limit check: per-user
    const retryAfter = this.rateLimiter.checkUserLimit(msg.userId);
    if (retryAfter !== null) {
      await adapter.sendReply(
        msg,
        `You are sending requests too quickly. Please wait ${retryAfter} seconds and try again.`,
      ).catch(() => {});
      return;
    }

    // Rate limit check: per-agent concurrency
    if (!this.rateLimiter.checkAgentConcurrency(agentId)) {
      await adapter.sendReply(
        msg,
        'This agent is currently busy handling other requests. Please try again in a moment.',
      ).catch(() => {});
      return;
    }

    // Input sanitization
    const sanitized = sanitizeUserInput(msg.text);
    msg.text = sanitized.clean;
    if (sanitized.warnings.length > 0) {
      log.warn('Input sanitization triggered', { userId: msg.userId, agentId, warnings: sanitized.warnings });
    }

    // Token budget check
    if (this.tokenTracker?.isBudgetExceeded(agentId)) {
      log.warn('Token budget exceeded', { agentId, userId: msg.userId });
      await adapter.sendReply(
        msg,
        'This agent has reached its daily usage limit. Please try again tomorrow or contact an administrator.',
      ).catch(() => {});
      return;
    }

    // Circuit breaker check
    if (this.isCircuitOpen(agentId)) {
      log.warn('Circuit breaker open, rejecting request', { agentId, userId: msg.userId });
      await adapter.sendReply(
        msg,
        'This agent is temporarily unavailable due to recent errors. Please try again in a few minutes.',
      ).catch(() => {});
      return;
    }

    // Send processing indicator
    try {
      await adapter.sendTyping(msg);
      await adapter.sendReply(msg, 'Processing your query, this may take a few minutes...');
      log.debug('Processing indicator sent', { userId: msg.userId });
    } catch (e) {
      log.warn('Failed to send processing indicator', { error: String(e), userId: msg.userId });
    }

    const queryOpts: QueryOptions = {
      userMessage: msg.text,
      platform: msg.platform,
      userId: msg.userId,
      userName: msg.userName,
      agentId,
    };

    // Check for repeated question (feedback loop trigger 4)
    const isRepeat = this.checkForRepeatQuestion(msg.userId, agentId, msg.text);
    if (isRepeat) {
      log.info('Repeated question detected', { userId: msg.userId, agentId });
    }

    this.rateLimiter.acquireAgent(agentId);

    // Use streaming path if adapter supports updateReply
    if (this.enableStreaming && adapter.updateReply) {
      try {
        await this.handleStreamingQuery(adapter, msg, queryOpts, agentId, startMs);
      } finally {
        this.rateLimiter.releaseAgent(agentId);
      }
      return;
    }

    try {
      const result = await this.executeWithRetry(queryOpts, agentId);

      // Reset circuit breaker on success
      this.recordSuccess(agentId);

      log.info('Query completed', {
        platform: msg.platform,
        userId: msg.userId,
        agentId,
        durationMs: result.durationMs,
        responseLength: result.text.length,
        sessionId: result.sessionId,
      });

      // Emit audit log
      const audit = this.claudeClient.buildAuditEntry(queryOpts, result, true);
      this.emitAudit(audit);

      // Filter output before sending
      const agentWorkDir = this.claudeClient.getAgentWorkDir(agentId);
      result.text = filterOutput(result.text, agentWorkDir);

      // Guardrail check
      const agentConfig = this.claudeClient.getAgentConfig(agentId);
      if (agentConfig?.guardrails && result.text) {
        const guardrailResult = checkGuardrails(result.text, agentConfig.guardrails);
        if (!guardrailResult.passed) {
          const action = agentConfig.guardrails.onViolation;

          log.warn('Guardrail violation', {
            agentId,
            userId: msg.userId,
            action,
            violations: guardrailResult.violations,
          });

          // Feedback loop: record guardrail violation to memory (trigger 3)
          const violationSummary = guardrailResult.violations.map(v => v.message).join('; ');
          this.recordFailureToMemory(agentId, {
            pattern: `Guardrail violation: ${guardrailResult.violations[0].ruleType}`,
            lesson: `Output violated guardrails: ${violationSummary}. Ensure responses comply with configured output constraints.`,
          });

          if (action === 'block') {
            await adapter.sendReply(msg,
              'The response was blocked by a guardrail policy. Please rephrase your question.'
            ).catch(() => {});
            return;
          }

          if (action === 'retry') {
            const retryMessage = `${msg.text}\n\n[System: Previous response violated guardrails: ${guardrailResult.violations.map(v => v.message).join('; ')}. Please adjust your response.]`;
            const retryOpts = { ...queryOpts, userMessage: retryMessage };
            try {
              const retryResult = await this.claudeClient.query(retryOpts);
              retryResult.text = filterOutput(retryResult.text, agentWorkDir);
              const retryCheck = checkGuardrails(retryResult.text, agentConfig.guardrails);
              if (!retryCheck.passed) {
                result.text += `\n\n---\n⚠️ Warning: ${retryCheck.violations.map(v => v.message).join('; ')}`;
              } else {
                result.text = retryResult.text;
              }
            } catch {
              result.text += `\n\n---\n⚠️ Warning: ${guardrailResult.violations.map(v => v.message).join('; ')}`;
            }
          }

          if (action === 'warn') {
            result.text += `\n\n---\n⚠️ Warning: ${guardrailResult.violations.map(v => v.message).join('; ')}`;
          }
        }
      }

      if (!result.text) {
        await adapter.sendReply(msg, 'Query completed but returned no results.').catch(() => {});
        log.warn('Empty response from agent', { agentId, userId: msg.userId });
        return;
      }

      await adapter.sendReply(msg, result.text).catch((err) => {
        log.error('Failed to send reply', { error: String(err), userId: msg.userId });
      });

      log.info('Reply sent', {
        platform: msg.platform,
        userId: msg.userId,
        agentId,
        totalDurationMs: Date.now() - startMs,
      });

      // Send feedback card after successful reply (non-blocking)
      if (adapter.sendFeedbackCard) {
        try {
          const feedbackQueryId = await adapter.sendFeedbackCard(msg, result.text);
          log.debug('Feedback card sent', { agentId, userId: msg.userId, feedbackQueryId });
        } catch (err) {
          log.warn('Failed to send feedback card', { error: String(err) });
        }
      }

      // Record repeated question to agent memory (feedback loop trigger 4)
      if (isRepeat) {
        this.recordFailureToMemory(agentId, {
          pattern: `Repeated question within 5min: ${this.classifyQuery(msg.text)}`,
          lesson: `Users are re-asking about "${msg.text.substring(0, 60)}..." shortly after receiving an answer. The previous response may have been incomplete or unclear. Provide more thorough answers for this type of query.`,
        });
      }

      // Update user memory stats
      const memConfig = this.claudeClient.getAgentConfig(agentId)?.memory;
      if (memConfig?.enabled) {
        try {
          const memoryStore = this.claudeClient.getMemoryStore(agentId);
          memoryStore.updateUserStats(
            `${msg.platform}:${msg.userId}`,
            msg.userName,
            result.durationMs,
          );
        } catch (err) {
          log.warn('Failed to update user stats', { error: String(err) });
        }
      }
    } catch (error: unknown) {
      const durationMs = Date.now() - startMs;
      const errMsg = error instanceof Error ? error.message : String(error);

      // Record failure for circuit breaker
      this.recordFailure(agentId);

      // Feedback loop: record timeout to memory (trigger 1)
      if (errMsg.includes('timed out')) {
        this.recordFailureToMemory(agentId, {
          pattern: `Timeout on query type: ${this.classifyQuery(msg.text)}`,
          lesson: `Queries like "${msg.text.substring(0, 80)}..." tend to timeout. Break into smaller steps or use filters to limit output.`,
        });
      }

      log.error('Query failed', {
        platform: msg.platform,
        userId: msg.userId,
        agentId,
        durationMs,
        error: errMsg,
      });

      // Emit audit log for failure
      const audit: AuditEntry = {
        platform: msg.platform,
        agentId,
        userId: msg.userId,
        userName: msg.userName,
        query: msg.text.substring(0, 200),
        responseLength: 0,
        durationMs,
        success: false,
        error: errMsg,
      };
      this.emitAudit(audit);

      // User-friendly error
      const userMsg = errMsg.includes('timed out')
        ? 'Your query timed out. Please try a simpler query or break it into smaller parts.'
        : `Error processing your query: ${errMsg}`;

      await adapter.sendReply(msg, userMsg).catch(() => {});
    } finally {
      this.rateLimiter.releaseAgent(agentId);
    }
  }

  /**
   * Handle a query using streaming, progressively updating the IM message.
   */
  private async handleStreamingQuery(
    adapter: PlatformAdapter,
    msg: PlatformMessage,
    queryOpts: QueryOptions,
    agentId: string,
    startMs: number,
  ): Promise<void> {
    let fullText = '';
    let messageId: string | undefined;
    let lastUpdateAt = 0;

    try {
      const stream = this.claudeClient.queryStream(queryOpts);
      let statusText = ''; // Progressive status shown to user

      for await (const chunk of stream) {
        if (chunk.type === 'thinking') {
          statusText = `🤔 Thinking... (turn ${(chunk.turn ?? 0) + 1})`;
        } else if (chunk.type === 'tool_use') {
          statusText = `🔧 Using ${chunk.toolName}...`;
        } else if (chunk.type === 'text') {
          fullText += chunk.content;
          statusText = fullText;
        }

        // Throttle progressive updates to IM platforms
        if (adapter.updateReply && (chunk.type === 'thinking' || chunk.type === 'tool_use' || chunk.type === 'text')) {
          const now = Date.now();
          if (now - lastUpdateAt > STREAM_UPDATE_INTERVAL_MS) {
            try {
              messageId = await adapter.updateReply(msg, statusText + ' ▍', messageId);
              lastUpdateAt = now;
            } catch (e) {
              log.warn('Failed to update streaming reply', { error: String(e) });
            }
          }
        }

        if (chunk.type === 'done') {
          this.recordSuccess(agentId);

          // Filter output before sending
          const agentWorkDir = this.claudeClient.getAgentWorkDir(agentId);
          let finalText = filterOutput(fullText || chunk.content, agentWorkDir);

          // Guardrail check on final streamed output
          const agentConfig = this.claudeClient.getAgentConfig(agentId);
          if (agentConfig?.guardrails && finalText) {
            const guardrailResult = checkGuardrails(finalText, agentConfig.guardrails);
            if (!guardrailResult.passed) {
              const action = agentConfig.guardrails.onViolation;
              log.warn('Guardrail violation (streaming)', {
                agentId, userId: msg.userId, action,
                violations: guardrailResult.violations,
              });

              if (action === 'block') {
                finalText = 'The response was blocked by a guardrail policy. Please rephrase your question.';
              } else {
                // For streaming, retry is not practical. Treat retry same as warn.
                finalText += `\n\n---\n⚠️ Warning: ${guardrailResult.violations.map(v => v.message).join('; ')}`;
              }
            }
          }

          // Final update without cursor
          if (adapter.updateReply && messageId) {
            try {
              await adapter.updateReply(msg, finalText, messageId);
            } catch (e) {
              log.warn('Failed to send final streaming update', { error: String(e) });
            }
          } else if (finalText) {
            await adapter.sendReply(msg, finalText).catch(() => {});
          }

          const durationMs = Date.now() - startMs;
          log.info('Stream query completed', {
            platform: msg.platform,
            userId: msg.userId,
            agentId,
            durationMs,
            responseLength: fullText.length,
            sessionId: chunk.sessionId,
          });

          const audit: import('@claw/shared').AuditEntry = {
            platform: msg.platform,
            agentId,
            userId: msg.userId,
            userName: msg.userName,
            query: msg.text.substring(0, 200),
            responseLength: fullText.length,
            durationMs,
            success: true,
            sessionId: chunk.sessionId ?? undefined,
          };
          this.emitAudit(audit);

          // Send feedback card after successful streaming reply (non-blocking)
          if (adapter.sendFeedbackCard && finalText) {
            try {
              const feedbackQueryId = await adapter.sendFeedbackCard(msg, finalText);
              log.debug('Feedback card sent (streaming)', { agentId, userId: msg.userId, feedbackQueryId });
            } catch (err) {
              log.warn('Failed to send feedback card (streaming)', { error: String(err) });
            }
          }
        } else if (chunk.type === 'error') {
          this.recordFailure(agentId);
          await adapter.sendReply(msg, `Error: ${chunk.content}`).catch(() => {});
        }
      }
    } catch (error) {
      const errMsg = error instanceof Error ? error.message : String(error);
      this.recordFailure(agentId);

      // Feedback loop: record timeout to memory (trigger 1, streaming path)
      if (errMsg.includes('timed out')) {
        this.recordFailureToMemory(agentId, {
          pattern: `Timeout on query type: ${this.classifyQuery(msg.text)}`,
          lesson: `Queries like "${msg.text.substring(0, 80)}..." tend to timeout. Break into smaller steps or use filters to limit output.`,
        });
      }

      log.error('Stream query failed', { agentId, error: errMsg });
      await adapter.sendReply(msg, `Error processing your query: ${errMsg}`).catch(() => {});
    }
  }

  /**
   * Execute query with one retry on transient errors.
   */
  private async executeWithRetry(queryOpts: QueryOptions, agentId: string) {
    try {
      return await this.claudeClient.query(queryOpts);
    } catch (error: unknown) {
      const errMsg = error instanceof Error ? error.message : String(error);
      const isTransient = errMsg.includes('exited with code')
        || errMsg.includes('timed out')
        || errMsg.includes('spawn error');

      if (isTransient) {
        log.warn('Transient error, retrying once', { agentId, error: errMsg });
        return await this.claudeClient.query(queryOpts);
      }

      throw error;
    }
  }

  private isCircuitOpen(agentId: string): boolean {
    const state = this.circuitBreakers.get(agentId);
    if (!state || !state.isOpen) return false;

    // Check if enough time has passed to try again (half-open)
    if (Date.now() - state.lastFailureAt > CIRCUIT_BREAKER_RESET_MS) {
      log.info('Circuit breaker half-open, allowing one test request', { agentId });
      // Mark as half-open: keep isOpen true but allow one request through.
      // If it succeeds, recordSuccess will close it. If it fails,
      // recordFailure will update lastFailureAt keeping it open.
      state.isOpen = false;
      // Keep failures at threshold-1 so a single failure re-opens immediately
      state.failures = CIRCUIT_BREAKER_THRESHOLD - 1;
      return false;
    }

    return true;
  }

  private recordFailure(agentId: string): void {
    let state = this.circuitBreakers.get(agentId);
    const now = Date.now();

    if (!state) {
      state = { failures: 0, lastFailureAt: 0, isOpen: false };
      this.circuitBreakers.set(agentId, state);
    }

    // Reset counter if outside the window (and not in half-open)
    if (now - state.lastFailureAt > CIRCUIT_BREAKER_WINDOW_MS && state.failures < CIRCUIT_BREAKER_THRESHOLD - 1) {
      state.failures = 0;
    }

    state.failures++;
    state.lastFailureAt = now;

    if (state.failures >= CIRCUIT_BREAKER_THRESHOLD && !state.isOpen) {
      state.isOpen = true;
      log.error('Circuit breaker OPENED for agent', {
        agentId,
        failures: state.failures,
        windowMs: CIRCUIT_BREAKER_WINDOW_MS,
      });

      // Feedback loop: record circuit breaker activation to memory (trigger 2)
      this.recordFailureToMemory(agentId, {
        pattern: `Circuit breaker opened: ${state.failures} consecutive failures`,
        lesson: `Agent experienced ${state.failures} consecutive failures at ${new Date().toISOString()}. Recent queries may be hitting a systemic issue.`,
      });
    }
  }

  private recordSuccess(agentId: string): void {
    const state = this.circuitBreakers.get(agentId);
    if (state) {
      state.failures = 0;
      state.isOpen = false;
      log.info('Circuit breaker closed after successful request', { agentId });
    }
  }

  /**
   * Record a failure to agent memory (non-blocking, never throws).
   */
  private recordFailureToMemory(
    agentId: string,
    failure: { pattern: string; lesson: string },
  ): void {
    try {
      const agentConfig = this.claudeClient.getAgentConfig(agentId);
      if (agentConfig?.memory?.enabled) {
        const memoryStore = this.claudeClient.getMemoryStore(agentId);
        memoryStore.addFailure(failure.pattern, failure.lesson);
      }
    } catch (err) {
      log.warn('Failed to record failure to memory', {
        agentId,
        error: String(err),
      });
    }
  }

  /**
   * Classify a query into a general category for deduplication.
   */
  private classifyQuery(text: string): string {
    const lower = text.toLowerCase();
    if (lower.includes('cost') || lower.includes('billing') || lower.includes('spend')) return 'cost-query';
    if (lower.includes('eks') || lower.includes('kubernetes') || lower.includes('k8s')) return 'eks-operation';
    if (lower.includes('security') || lower.includes('iam') || lower.includes('policy')) return 'security-query';
    if (lower.includes('deploy') || lower.includes('release') || lower.includes('pipeline')) return 'deployment';
    return 'general';
  }

  /**
   * Check if this looks like a repeated question (user unsatisfied with previous answer).
   */
  private checkForRepeatQuestion(userId: string, agentId: string, text: string): boolean {
    const key = `${userId}:${agentId}`;
    const previous = this.recentQueries.get(key);

    // Always update the record for next comparison
    this.recentQueries.set(key, { text, timestamp: Date.now() });

    if (!previous) return false;
    if (Date.now() - previous.timestamp > this.REPEAT_WINDOW_MS) return false;

    return this.isSimilarQuery(previous.text, text);
  }

  /**
   * Simple keyword-based similarity check.
   * Returns true if the two queries share > 50% of their significant words.
   */
  private isSimilarQuery(a: string, b: string): boolean {
    const extractWords = (s: string): Set<string> => {
      const words = s.toLowerCase()
        .replace(/[^a-z0-9\u4e00-\u9fff\s]/g, ' ')
        .split(/\s+/)
        .filter(w => w.length > 2);
      return new Set(words);
    };

    const wordsA = extractWords(a);
    const wordsB = extractWords(b);
    if (wordsA.size === 0 || wordsB.size === 0) return false;

    let overlap = 0;
    for (const w of wordsA) {
      if (wordsB.has(w)) overlap++;
    }

    const similarity = overlap / Math.min(wordsA.size, wordsB.size);
    return similarity > 0.5;
  }

  /**
   * Clean up entries older than REPEAT_WINDOW_MS to prevent memory leaks.
   */
  cleanupRecentQueries(): void {
    const now = Date.now();
    for (const [key, entry] of this.recentQueries) {
      if (now - entry.timestamp > this.REPEAT_WINDOW_MS) {
        this.recentQueries.delete(key);
      }
    }
  }

  private emitAudit(entry: AuditEntry): void {
    auditLog.info('AUDIT', {
      ...entry,
    });

    // CloudWatch EMF
    auditLog.emf(
      'ClaudeClaw',
      [['Platform', 'AgentId']],
      [
        { Name: 'QueryCount', Unit: 'Count' },
        { Name: 'QueryDuration', Unit: 'Milliseconds' },
        ...(entry.success ? [] : [{ Name: 'QueryErrors', Unit: 'Count' }]),
      ],
      {
        Platform: entry.platform,
        AgentId: entry.agentId,
        QueryCount: 1,
        QueryDuration: entry.durationMs,
        ...(entry.success ? {} : { QueryErrors: 1 }),
      },
    );
  }
}
