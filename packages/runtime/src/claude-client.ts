import { spawn } from 'child_process';
import * as fs from 'fs';
import * as path from 'path';
import { Logger, AgentConfig, AuditEntry } from '@claw/shared';
import { SessionManager } from './session-manager';
import { buildClaudeMd } from './claudemd-builder';
import { loadMcpConfig } from './mcp-loader';
import { ToolTemplateManager } from './tool-templates';

const log = new Logger('claude-client');

export interface QueryOptions {
  userMessage: string;
  platform: string;
  userId: string;
  userName: string;
  agentId: string;
}

export interface QueryResult {
  text: string;
  sessionId: string | null;
  durationMs: number;
}

export interface StreamChunk {
  /** Event types from Claude CLI stream-json */
  type: 'init' | 'thinking' | 'text' | 'tool_use' | 'tool_result' | 'done' | 'error';
  content: string;
  sessionId?: string | null;
  /** Tool name for tool_use events */
  toolName?: string;
  /** Tool input for tool_use events */
  toolInput?: Record<string, unknown>;
  /** Turn number */
  turn?: number;
  /** Duration in ms for done events */
  durationMs?: number;
}

export class ClaudeClient {
  private readonly sessions: SessionManager;
  private readonly agents: Map<string, AgentConfig>;
  private readonly toolTemplateManager: ToolTemplateManager;

  constructor(agents: Map<string, AgentConfig>, sessions: SessionManager) {
    this.agents = agents;
    this.sessions = sessions;
    this.toolTemplateManager = new ToolTemplateManager();
    log.info('ClaudeClient initialized', { agentCount: agents.size });
  }

  async query(opts: QueryOptions): Promise<QueryResult> {
    const startMs = Date.now();
    const { userMessage, platform, userId, agentId } = opts;

    const agentConfig = this.agents.get(agentId);
    if (!agentConfig) {
      log.error('Agent not found', { agentId, availableAgents: Array.from(this.agents.keys()) });
      throw new Error(`Agent "${agentId}" not found`);
    }

    log.info('Query started', {
      agentId,
      platform,
      userId,
      messagePreview: userMessage.substring(0, 100),
      model: agentConfig.model,
    });

    // Prepare agent workDir
    fs.mkdirSync(agentConfig.workDir, { recursive: true });

    // Build CLAUDE.md dynamically
    const agentDir = this.resolveAgentDir(agentConfig);
    buildClaudeMd(agentDir, agentConfig.workDir);

    // Load MCP config if present
    if (agentConfig.mcpConfigPath) {
      loadMcpConfig(agentDir, agentConfig.workDir);
    }

    // Deploy tool templates (Level 2 tools from YAML configs)
    log.info('Deploying tool templates', { agentId, agentDir });
    this.toolTemplateManager.deployTools(agentDir, agentConfig.workDir);

    // Check for existing session
    const existingSessionId = await this.sessions.get(platform, userId, agentId);

    const args = this.buildArgs(agentConfig, userMessage, existingSessionId);

    log.info('Spawning claude CLI', {
      agentId,
      args: args.filter(a => a !== userMessage),
      resuming: !!existingSessionId,
      sessionId: existingSessionId,
    });

    const rawOutput = await this.spawnClaude(args, agentConfig);
    const { text, sessionId } = this.parseJsonOutput(rawOutput);

    // Store session
    if (sessionId) {
      await this.sessions.set(platform, userId, agentId, sessionId);
    } else {
      await this.sessions.touch(platform, userId, agentId);
    }

    const durationMs = Date.now() - startMs;

    log.info('Query completed', {
      agentId,
      platform,
      userId,
      durationMs,
      responseLength: text.length,
      sessionId,
    });

    return { text, sessionId, durationMs };
  }

  /**
   * Streaming query — yields text chunks as they arrive from Claude CLI.
   * Uses --output-format stream-json which emits JSONL lines.
   */
  async *queryStream(opts: QueryOptions): AsyncGenerator<StreamChunk> {
    const { userMessage, platform, userId, agentId } = opts;

    const agentConfig = this.agents.get(agentId);
    if (!agentConfig) {
      throw new Error(`Agent "${agentId}" not found`);
    }

    log.info('Stream query started', { agentId, platform, userId });

    // Prepare agent workDir
    fs.mkdirSync(agentConfig.workDir, { recursive: true });
    const agentDir = this.resolveAgentDir(agentConfig);
    buildClaudeMd(agentDir, agentConfig.workDir);
    if (agentConfig.mcpConfigPath) {
      loadMcpConfig(agentDir, agentConfig.workDir);
    }
    this.toolTemplateManager.deployTools(agentDir, agentConfig.workDir);

    const existingSessionId = await this.sessions.get(platform, userId, agentId);
    const args = this.buildStreamArgs(agentConfig, userMessage, existingSessionId);

    log.info('Spawning claude CLI (stream)', { agentId, resuming: !!existingSessionId });

    yield* this.spawnClaudeStream(args, agentConfig, platform, userId, agentId);
  }

  /**
   * Build an AuditEntry from a completed query for the audit logger.
   */
  buildAuditEntry(opts: QueryOptions, result: QueryResult, success: boolean, error?: string): AuditEntry {
    return {
      platform: opts.platform,
      agentId: opts.agentId,
      userId: opts.userId,
      userName: opts.userName,
      query: opts.userMessage.substring(0, 200),
      responseLength: result.text.length,
      durationMs: result.durationMs,
      success,
      error,
      sessionId: result.sessionId ?? undefined,
    };
  }

  getAgentWorkDir(agentId: string): string {
    const config = this.agents.get(agentId);
    return config?.workDir || '';
  }

  private resolveAgentDir(config: AgentConfig): string {
    // The agentDir is the parent of the workDir (workDir is typically <agentDir>/.work)
    const workDir = path.resolve(config.workDir);
    if (workDir.endsWith('.work')) {
      return path.dirname(workDir);
    }
    return workDir;
  }

  private buildArgs(config: AgentConfig, message: string, resumeSessionId: string | null): string[] {
    const args = [
      '-p', message,
      '--allowedTools', config.allowedTools,
      '--output-format', 'json',
      '--max-turns', String(config.maxTurns ?? 20),
      '--model', config.model,
    ];

    if (config.dangerouslySkipPermissions) {
      args.push('--dangerously-skip-permissions');
    }

    if (resumeSessionId) {
      args.push('--resume', resumeSessionId);
    }

    return args;
  }

  private buildStreamArgs(config: AgentConfig, message: string, resumeSessionId: string | null): string[] {
    const args = [
      '-p', message,
      '--allowedTools', config.allowedTools,
      '--output-format', 'stream-json',
      '--verbose',
      '--max-turns', String(config.maxTurns ?? 20),
      '--model', config.model,
    ];

    if (config.dangerouslySkipPermissions) {
      args.push('--dangerously-skip-permissions');
    }

    if (resumeSessionId) {
      args.push('--resume', resumeSessionId);
    }

    return args;
  }

  private async *spawnClaudeStream(
    args: string[],
    config: AgentConfig,
    platform: string,
    userId: string,
    agentId: string,
  ): AsyncGenerator<StreamChunk> {
    const child = spawn('claude', args, {
      cwd: config.workDir,
      stdio: ['ignore', 'pipe', 'pipe'],
      env: {
        ...process.env,
        CLAUDE_CODE_USE_BEDROCK: '1',
        CLAUDECODE: '',
      },
    });

    log.info('Claude stream process spawned', { pid: child.pid, workDir: config.workDir });

    let stderr = '';
    let sessionId: string | null = null;
    let fullText = '';
    let buffer = '';

    child.stderr.on('data', (data: Buffer) => { stderr += data.toString(); });

    const timer = setTimeout(() => {
      child.kill('SIGTERM');
      log.error('Claude stream timed out', { pid: child.pid, timeoutMs: config.timeoutMs });
    }, config.timeoutMs);

    // Create an async iterator from stdout chunks
    const chunks = this.childStdoutIterator(child);

    let turn = 0;

    try {
      for await (const raw of chunks) {
        buffer += raw;
        const lines = buffer.split('\n');
        buffer = lines.pop() || '';

        for (const line of lines) {
          if (!line.trim()) continue;

          try {
            const event = JSON.parse(line);

            // stream-json event types:
            // system    → init (session_id, tools, model)
            // assistant → message with content blocks (thinking, text, tool_use)
            // user      → tool results returned to agent
            // result    → final summary
            if (event.type === 'system' && event.subtype === 'init') {
              sessionId = event.session_id || null;
              yield { type: 'init', content: '', sessionId, turn: 0 };
            } else if (event.type === 'assistant' && event.message?.content) {
              for (const block of event.message.content) {
                if (block.type === 'thinking' && block.thinking) {
                  yield { type: 'thinking', content: block.thinking.substring(0, 200), turn };
                } else if (block.type === 'text' && block.text) {
                  fullText += block.text;
                  yield { type: 'text', content: block.text, turn };
                } else if (block.type === 'tool_use') {
                  yield {
                    type: 'tool_use',
                    content: `Using ${block.name}`,
                    toolName: block.name,
                    toolInput: block.input,
                    turn,
                  };
                }
              }
              turn++;
            } else if (event.type === 'result') {
              sessionId = event.session_id || sessionId;
              const durationMs = event.duration_ms || 0;
              // Use result text if we didn't capture it from assistant events
              if (event.result && !fullText) {
                fullText = typeof event.result === 'string'
                  ? event.result
                  : JSON.stringify(event.result);
                yield { type: 'text', content: fullText, turn };
              }
              // Store session
              if (sessionId) {
                await this.sessions.set(platform, userId, agentId, sessionId);
              } else {
                await this.sessions.touch(platform, userId, agentId);
              }
              yield { type: 'done', content: fullText, sessionId, turn, durationMs };
              log.info('Stream query completed', {
                agentId, platform, userId,
                responseLength: fullText.length,
                sessionId, turns: turn, durationMs,
              });
            }
          } catch {
            log.debug('Non-JSON stream line', { lineLength: line.length });
          }
        }
      }

      // Process remaining buffer (last line may not end with \n)
      if (buffer.trim()) {
        try {
          const event = JSON.parse(buffer);
          if (event.type === 'result') {
            sessionId = event.session_id || sessionId;
            const durationMs = event.duration_ms || 0;
            if (event.result && !fullText) {
              fullText = typeof event.result === 'string'
                ? event.result
                : JSON.stringify(event.result);
              yield { type: 'text', content: fullText, turn };
            }
            if (sessionId) {
              await this.sessions.set(platform, userId, agentId, sessionId);
            } else {
              await this.sessions.touch(platform, userId, agentId);
            }
            yield { type: 'done', content: fullText, sessionId, turn, durationMs };
            log.info('Stream query completed (from buffer)', {
              agentId, platform, userId,
              responseLength: fullText.length,
              sessionId, turns: turn, durationMs,
            });
          }
        } catch {
          // ignore parse errors
        }
      }
    } catch (error) {
      const errMsg = error instanceof Error ? error.message : String(error);
      log.error('Stream query error', { agentId, error: errMsg, stderr: stderr.substring(0, 500) });
      yield { type: 'error', content: errMsg };
    } finally {
      clearTimeout(timer);
      if (!child.killed) {
        child.kill('SIGTERM');
      }
    }
  }

  private childStdoutIterator(child: ReturnType<typeof spawn>): AsyncIterable<string> {
    const stdout = child.stdout!;
    return {
      [Symbol.asyncIterator]() {
        return {
          next(): Promise<IteratorResult<string>> {
            return new Promise((resolve) => {
              const onData = (data: Buffer) => {
                cleanup();
                resolve({ value: data.toString(), done: false });
              };
              const onEnd = () => {
                cleanup();
                resolve({ value: '', done: true });
              };
              const onError = (err: Error) => {
                cleanup();
                resolve({ value: '', done: true });
              };
              const cleanup = () => {
                stdout.removeListener('data', onData);
                stdout.removeListener('end', onEnd);
                stdout.removeListener('error', onError);
                stdout.removeListener('close', onEnd);
              };
              stdout.once('data', onData);
              stdout.once('end', onEnd);
              stdout.once('error', onError);
              stdout.once('close', onEnd);
            });
          },
        };
      },
    };
  }

  private async spawnClaude(args: string[], config: AgentConfig): Promise<string> {
    return new Promise<string>((resolve, reject) => {
      const child = spawn('claude', args, {
        cwd: config.workDir,
        stdio: ['ignore', 'pipe', 'pipe'],
        env: {
          ...process.env,
          CLAUDE_CODE_USE_BEDROCK: '1',
          CLAUDECODE: '',  // Prevent nested session detection
        },
      });

      log.info('Claude process spawned', { pid: child.pid, workDir: config.workDir });

      let stdout = '';
      let stderr = '';
      child.stdout.on('data', (data: Buffer) => { stdout += data.toString(); });
      child.stderr.on('data', (data: Buffer) => { stderr += data.toString(); });

      const timer = setTimeout(() => {
        child.kill('SIGTERM');
        log.error('Claude process timed out', { pid: child.pid, timeoutMs: config.timeoutMs });
        reject(new Error(`Claude Code timed out after ${config.timeoutMs / 1000}s`));
      }, config.timeoutMs);

      child.on('close', (code) => {
        clearTimeout(timer);
        if (code !== 0) {
          log.error('Claude process exited with error', { pid: child.pid, code, stderr: stderr.substring(0, 500) });
          reject(new Error(`Claude Code exited with code ${code}: ${stderr}`));
        } else {
          log.debug('Claude process exited successfully', { pid: child.pid, stdoutLength: stdout.length });
          resolve(stdout.trim());
        }
      });

      child.on('error', (err) => {
        clearTimeout(timer);
        log.error('Claude process spawn error', { error: err.message });
        reject(new Error(`Claude Code spawn error: ${err.message}`));
      });
    });
  }

  private parseJsonOutput(raw: string): { text: string; sessionId: string | null } {
    try {
      const parsed = JSON.parse(raw);
      const sessionId = parsed.session_id || null;

      let text = '';
      if (typeof parsed.result === 'string') {
        text = parsed.result;
      } else if (typeof parsed === 'string') {
        text = parsed;
      } else {
        text = JSON.stringify(parsed.result ?? parsed, null, 2);
      }

      log.debug('JSON output parsed', { sessionId, textLength: text.length });
      return { text, sessionId };
    } catch {
      log.warn('Failed to parse JSON output, using raw text', { rawLength: raw.length });
      return { text: raw, sessionId: null };
    }
  }
}
