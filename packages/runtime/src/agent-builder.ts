import { spawn } from 'child_process';
import * as fs from 'fs';
import * as path from 'path';
import * as crypto from 'crypto';
import {
  Logger,
  AgentBuildRequest,
  AnalyzeResult,
  ToolsResult,
  KnowledgeResult,
  ReviewResult,
  BuildEvent,
  BuildState,
  BuildStage,
} from '@claw/shared';
import { ToolRegistry } from './tool-registry';
import {
  ANALYZE_PROMPT,
  DESIGN_PROMPT,
  TOOLS_PROMPT,
  CONFIGURE_PROMPT,
  KNOWLEDGE_PROMPT,
  buildAnalyzeUserMessage,
  buildDesignUserMessage,
  buildToolsUserMessage,
  buildConfigureUserMessage,
  buildKnowledgeUserMessage,
} from './agent-builder-prompts';

const log = new Logger('agent-builder');

export interface AgentBuilderOptions {
  agentsDir: string;
  toolsDir: string;
  /** Model to use for generation stages (default: sonnet) */
  builderModel?: string;
}

/**
 * Multi-stage agent builder that generates complete agent configuration packages.
 * Uses Claude CLI (dogfooding) to power each generation stage.
 */
export class AgentBuilder {
  private readonly agentsDir: string;
  private readonly toolRegistry: ToolRegistry;
  private readonly builderModel: string;
  private readonly builds = new Map<string, BuildState>();

  constructor(opts: AgentBuilderOptions) {
    this.agentsDir = opts.agentsDir;
    this.toolRegistry = new ToolRegistry(opts.toolsDir);
    this.builderModel = opts.builderModel || 'us.anthropic.claude-sonnet-4-6-v1';
    log.info('AgentBuilder initialized', { agentsDir: opts.agentsDir, toolsDir: opts.toolsDir });
  }

  getToolRegistry(): ToolRegistry {
    return this.toolRegistry;
  }

  getBuildState(buildId: string): BuildState | undefined {
    return this.builds.get(buildId);
  }

  /**
   * Run the full build pipeline, yielding progress events.
   */
  async *build(request: AgentBuildRequest): AsyncGenerator<BuildEvent> {
    const buildId = `bld_${crypto.randomBytes(8).toString('hex')}`;
    const state: BuildState = {
      buildId,
      request,
      status: 'running',
      currentStage: 'analyze',
    };
    this.builds.set(buildId, state);

    log.info('Build started', { buildId, description: request.description.substring(0, 100) });

    try {
      // Load fork source if specified
      const forkSource = request.forkFrom ? this.loadForkSource(request.forkFrom) : undefined;

      // Stage 1: Analyze
      yield* this.runAnalyze(state, forkSource);

      // Stage 2: Design
      yield* this.runDesign(state, forkSource);

      // Stage 3: Tools
      yield* this.runTools(state, forkSource);

      // Stage 4: Configure
      yield* this.runConfigure(state, forkSource);

      // Stage 5: Knowledge (optional)
      if (state.analyzeResult?.needsKnowledge) {
        yield* this.runKnowledge(state);
      }

      // Stage 6: Review
      yield* this.runReview(state);

      // Waiting for user confirmation
      state.status = 'waiting';
      state.currentStage = 'waiting';
      yield { stage: 'waiting', status: 'waiting', result: state.reviewResult };
    } catch (err) {
      const errMsg = err instanceof Error ? err.message : String(err);
      log.error('Build failed', { buildId, error: errMsg });
      state.status = 'error';
      yield { stage: state.currentStage, status: 'error', error: errMsg };
    }
  }

  /**
   * Refine a build based on user feedback.
   * Determines which stage to restart from based on feedback content.
   */
  async *refine(buildId: string, feedback: string): AsyncGenerator<BuildEvent> {
    const state = this.builds.get(buildId);
    if (!state) throw new Error(`Build ${buildId} not found`);

    log.info('Refine started', { buildId, feedback: feedback.substring(0, 100) });

    const restartFrom = this.determineRestartStage(feedback);
    state.status = 'running';

    // Prepend feedback to description for context
    const originalDescription = state.request.description;
    state.request.description = `${originalDescription}\n\n[User feedback]: ${feedback}`;

    const forkSource = state.request.forkFrom ? this.loadForkSource(state.request.forkFrom) : undefined;

    try {
      if (restartFrom === 'design' || restartFrom === 'tools' || restartFrom === 'configure' || restartFrom === 'knowledge') {
        if (restartFrom === 'design') yield* this.runDesign(state, forkSource);
        if (restartFrom === 'design' || restartFrom === 'tools') yield* this.runTools(state, forkSource);
        if (restartFrom === 'design' || restartFrom === 'tools' || restartFrom === 'configure') yield* this.runConfigure(state, forkSource);
        if (state.analyzeResult?.needsKnowledge && (restartFrom === 'design' || restartFrom === 'knowledge')) {
          yield* this.runKnowledge(state);
        }
      }

      yield* this.runReview(state);

      state.status = 'waiting';
      state.currentStage = 'waiting';
      yield { stage: 'waiting', status: 'waiting', result: state.reviewResult };
    } catch (err) {
      const errMsg = err instanceof Error ? err.message : String(err);
      state.status = 'error';
      yield { stage: state.currentStage, status: 'error', error: errMsg };
    } finally {
      // Restore original description
      state.request.description = originalDescription;
    }
  }

  /**
   * Deploy a confirmed build — write files to disk and return the agent ID.
   */
  async deploy(buildId: string): Promise<{ agentId: string; filesCreated: number }> {
    const state = this.builds.get(buildId);
    if (!state || !state.reviewResult) throw new Error(`Build ${buildId} not ready for deploy`);

    const agentName = state.analyzeResult!.agentName;
    log.info('Deploying agent', { buildId, agentName });

    let filesCreated = 0;
    for (const file of state.reviewResult.files) {
      const fullPath = path.resolve(this.agentsDir, '..', file.path);
      fs.mkdirSync(path.dirname(fullPath), { recursive: true });
      fs.writeFileSync(fullPath, file.content, 'utf-8');
      filesCreated++;
      log.info('File written', { path: file.path });
    }

    state.status = 'done';
    state.currentStage = 'deploy';
    log.info('Agent deployed', { buildId, agentName, filesCreated });

    return { agentId: agentName, filesCreated };
  }

  /**
   * Cancel a build.
   */
  cancel(buildId: string): boolean {
    const state = this.builds.get(buildId);
    if (!state) return false;
    this.builds.delete(buildId);
    log.info('Build cancelled', { buildId });
    return true;
  }

  // ─── Stage implementations ─────────────────────────────────────

  private async *runAnalyze(state: BuildState, forkSource?: ForkSource): AsyncGenerator<BuildEvent> {
    state.currentStage = 'analyze';
    yield { stage: 'analyze', status: 'running' };

    const userMessage = buildAnalyzeUserMessage(
      state.request.description,
      forkSource ? { name: forkSource.name, configYaml: forkSource.configYaml, claudeMd: forkSource.claudeMd } : undefined,
    );

    const raw = await this.callClaude(ANALYZE_PROMPT, userMessage);
    const result = JSON.parse(raw) as AnalyzeResult;

    // Apply user overrides
    if (state.request.options?.agentName) result.agentName = state.request.options.agentName;
    if (state.request.forkFrom) result.forkSource = state.request.forkFrom;

    state.analyzeResult = result;
    yield { stage: 'analyze', status: 'done', result };
  }

  private async *runDesign(state: BuildState, forkSource?: ForkSource): AsyncGenerator<BuildEvent> {
    state.currentStage = 'design';
    yield { stage: 'design', status: 'running' };

    const userMessage = buildDesignUserMessage(state.analyzeResult!, forkSource?.claudeMd);
    state.claudeMd = await this.callClaude(DESIGN_PROMPT, userMessage);

    yield { stage: 'design', status: 'done', result: { preview: state.claudeMd.substring(0, 300) } };
  }

  private async *runTools(state: BuildState, forkSource?: ForkSource): AsyncGenerator<BuildEvent> {
    state.currentStage = 'tools';
    yield { stage: 'tools', status: 'running' };

    if (!state.analyzeResult!.needsCustomTools) {
      state.toolsResult = { reusedTools: [], newTools: [], noToolsReason: 'Agent does not need custom tools' };
      yield { stage: 'tools', status: 'done', result: state.toolsResult };
      return;
    }

    const toolCatalog = this.toolRegistry.getCatalogSummary();
    const forkTools = forkSource ? this.getForkToolNames(forkSource) : undefined;

    const userMessage = buildToolsUserMessage(state.analyzeResult!, toolCatalog, forkTools);
    const raw = await this.callClaude(TOOLS_PROMPT, userMessage);
    state.toolsResult = JSON.parse(raw) as ToolsResult;

    yield { stage: 'tools', status: 'done', result: state.toolsResult };
  }

  private async *runConfigure(state: BuildState, forkSource?: ForkSource): AsyncGenerator<BuildEvent> {
    state.currentStage = 'configure';
    yield { stage: 'configure', status: 'running' };

    const toolsResult = state.toolsResult || { reusedTools: [], newTools: [] };
    const userMessage = buildConfigureUserMessage(
      state.analyzeResult!,
      toolsResult,
      state.request.options?.model,
      forkSource?.configYaml,
    );

    state.configYaml = await this.callClaude(CONFIGURE_PROMPT, userMessage);
    yield { stage: 'configure', status: 'done', result: { preview: state.configYaml.substring(0, 300) } };
  }

  private async *runKnowledge(state: BuildState): AsyncGenerator<BuildEvent> {
    state.currentStage = 'knowledge';
    yield { stage: 'knowledge', status: 'running' };

    const userMessage = buildKnowledgeUserMessage(state.analyzeResult!, state.claudeMd!);
    const raw = await this.callClaude(KNOWLEDGE_PROMPT, userMessage);
    state.knowledgeResult = JSON.parse(raw) as KnowledgeResult;

    yield { stage: 'knowledge', status: 'done', result: state.knowledgeResult };
  }

  private async *runReview(state: BuildState): AsyncGenerator<BuildEvent> {
    state.currentStage = 'review';
    yield { stage: 'review', status: 'running' };

    const reviewResult = this.validateAndReview(state);
    state.reviewResult = reviewResult;

    yield { stage: 'review', status: 'done', result: reviewResult };
  }

  // ─── Validation ────────────────────────────────────────────────

  private validateAndReview(state: BuildState): ReviewResult {
    const agentName = state.analyzeResult!.agentName;
    const files: ReviewResult['files'] = [];
    const warnings: string[] = [];

    const agentDir = path.join('agents', agentName);
    const agentDirAbs = path.join(this.agentsDir, agentName);
    const exists = fs.existsSync(agentDirAbs);

    // config.yaml
    if (state.configYaml) {
      files.push({
        path: `${agentDir}/config.yaml`,
        content: state.configYaml,
        action: exists ? 'overwrite' : 'create',
      });

      // Validate config has required fields
      if (!state.configYaml.includes('name:')) warnings.push('config.yaml missing "name" field');
      if (!state.configYaml.includes('model:')) warnings.push('config.yaml missing "model" field');
    } else {
      warnings.push('No config.yaml was generated');
    }

    // CLAUDE.md
    if (state.claudeMd) {
      files.push({
        path: `${agentDir}/CLAUDE.md`,
        content: state.claudeMd,
        action: exists ? 'overwrite' : 'create',
      });

      if (state.claudeMd.length < 50) warnings.push('CLAUDE.md is very short — may lack sufficient instructions');
    } else {
      warnings.push('No CLAUDE.md was generated');
    }

    // Knowledge files
    if (state.knowledgeResult) {
      for (const kf of state.knowledgeResult.knowledgeFiles) {
        files.push({
          path: `${agentDir}/knowledge/${kf.filename}`,
          content: kf.content,
          action: 'create',
        });
      }
      for (const sf of state.knowledgeResult.skillFiles) {
        files.push({
          path: `${agentDir}/skills/${sf.filename}`,
          content: sf.content,
          action: 'create',
        });
      }
    }

    // Tools
    const toolSummary: ReviewResult['toolSummary'] = {
      reused: [],
      newShared: [],
      newPrivate: [],
    };

    if (state.toolsResult) {
      toolSummary.reused = state.toolsResult.reusedTools.map(t => t.name);

      for (const tool of state.toolsResult.newTools) {
        if (tool.scope === 'shared') {
          toolSummary.newShared.push(tool.name);
          files.push({
            path: `tools/${tool.name}.yaml`,
            content: tool.yaml,
            action: 'create',
          });
        } else {
          toolSummary.newPrivate.push(tool.name);
          files.push({
            path: `${agentDir}/tools/${tool.name}.yaml`,
            content: tool.yaml,
            action: 'create',
          });
        }
      }

      // Validate shared tool references exist
      for (const reused of state.toolsResult.reusedTools) {
        if (!this.toolRegistry.getTool(reused.name)) {
          warnings.push(`Referenced shared tool "${reused.name}" not found in registry`);
        }
      }
    }

    // Check for name collision
    if (exists) {
      warnings.push(`Agent "${agentName}" already exists — files will be overwritten`);
    }

    // Score: simple heuristic
    let score = 100;
    score -= warnings.length * 10;
    if (!state.claudeMd) score -= 30;
    if (!state.configYaml) score -= 30;
    score = Math.max(0, Math.min(100, score));

    const summary = [
      `Agent "${state.analyzeResult!.displayName}" (${agentName})`,
      `${files.length} files to ${exists ? 'create/overwrite' : 'create'}`,
      toolSummary.reused.length > 0 ? `Reusing ${toolSummary.reused.length} shared tools` : null,
      toolSummary.newShared.length > 0 ? `${toolSummary.newShared.length} new shared tools` : null,
      toolSummary.newPrivate.length > 0 ? `${toolSummary.newPrivate.length} new private tools` : null,
      warnings.length > 0 ? `${warnings.length} warnings` : null,
    ].filter(Boolean).join('. ');

    return { summary, files, toolSummary, warnings, score };
  }

  // ─── Helpers ───────────────────────────────────────────────────

  private async callClaude(systemPrompt: string, userMessage: string): Promise<string> {
    const workDir = path.join(this.agentsDir, '..', '.builder-work');
    fs.mkdirSync(workDir, { recursive: true });

    // Write system prompt as CLAUDE.md in workDir
    fs.writeFileSync(path.join(workDir, 'CLAUDE.md'), systemPrompt, 'utf-8');

    const args = [
      '-p', userMessage,
      '--output-format', 'json',
      '--max-turns', '1',
      '--model', this.builderModel,
      '--dangerously-skip-permissions',
      '--allowedTools', '',
    ];

    return new Promise<string>((resolve, reject) => {
      const child = spawn('claude', args, {
        cwd: workDir,
        stdio: ['ignore', 'pipe', 'pipe'],
        env: {
          ...process.env,
          CLAUDE_CODE_USE_BEDROCK: '1',
          CLAUDECODE: '',
        },
      });

      let stdout = '';
      let stderr = '';
      child.stdout.on('data', (data: Buffer) => { stdout += data.toString(); });
      child.stderr.on('data', (data: Buffer) => { stderr += data.toString(); });

      const timer = setTimeout(() => {
        child.kill('SIGTERM');
        reject(new Error('Builder Claude call timed out after 120s'));
      }, 120000);

      child.on('close', (code) => {
        clearTimeout(timer);
        if (code !== 0) {
          log.error('Builder Claude call failed', { code, stderr: stderr.substring(0, 500) });
          reject(new Error(`Builder Claude exited with code ${code}: ${stderr.substring(0, 200)}`));
          return;
        }

        // Parse JSON output from Claude CLI
        try {
          const parsed = JSON.parse(stdout.trim());
          const text = typeof parsed.result === 'string' ? parsed.result : JSON.stringify(parsed.result ?? parsed);
          resolve(text);
        } catch {
          // If not JSON, use raw output
          resolve(stdout.trim());
        }
      });

      child.on('error', (err) => {
        clearTimeout(timer);
        reject(new Error(`Builder Claude spawn error: ${err.message}`));
      });
    });
  }

  private loadForkSource(nameOrId: string): ForkSource | undefined {
    // Try agent directory first, then templates
    const candidates = [
      path.join(this.agentsDir, nameOrId),
      path.join(this.agentsDir, '_templates', nameOrId),
    ];

    for (const dir of candidates) {
      const configPath = path.join(dir, 'config.yaml');
      const claudeMdPath = path.join(dir, 'CLAUDE.md');
      if (fs.existsSync(configPath) && fs.existsSync(claudeMdPath)) {
        return {
          name: nameOrId,
          dir,
          configYaml: fs.readFileSync(configPath, 'utf-8'),
          claudeMd: fs.readFileSync(claudeMdPath, 'utf-8'),
        };
      }
    }

    log.warn('Fork source not found', { nameOrId });
    return undefined;
  }

  private getForkToolNames(forkSource: ForkSource): string[] {
    const toolsDir = path.join(forkSource.dir, 'tools');
    if (!fs.existsSync(toolsDir)) return [];
    return fs.readdirSync(toolsDir)
      .filter(f => f.endsWith('.yaml') || f.endsWith('.yml'))
      .map(f => f.replace(/\.(yaml|yml)$/, ''));
  }

  private determineRestartStage(feedback: string): BuildStage {
    const lower = feedback.toLowerCase();
    if (/tool|工具|mcp|api|script/.test(lower)) return 'tools';
    if (/config|model|guardrail|timeout|memory|配置/.test(lower)) return 'configure';
    if (/knowledge|知识|skill|技能/.test(lower)) return 'knowledge';
    return 'design';
  }
}

interface ForkSource {
  name: string;
  dir: string;
  configYaml: string;
  claudeMd: string;
}
