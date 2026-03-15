import * as fs from 'fs';
import * as path from 'path';
import { Logger, SharedToolMeta } from '@claw/shared';

const log = new Logger('tool-registry');

/**
 * Manages the platform-level shared tool catalog (tools/ directory).
 * Shared tools can be referenced by agents via `shared_tools` in config.yaml.
 */
export class ToolRegistry {
  private readonly toolsDir: string;

  constructor(toolsDir: string) {
    this.toolsDir = toolsDir;
    if (!fs.existsSync(toolsDir)) {
      fs.mkdirSync(toolsDir, { recursive: true });
      log.info('Created shared tools directory', { toolsDir });
    }
    log.info('ToolRegistry initialized', { toolsDir });
  }

  /**
   * List all shared tools with their metadata.
   */
  listTools(): SharedToolMeta[] {
    const files = this.getYamlFiles();
    const tools: SharedToolMeta[] = [];

    for (const file of files) {
      try {
        const meta = this.loadToolMeta(file);
        if (meta) tools.push(meta);
      } catch (err) {
        log.error('Failed to load tool metadata', { file, error: String(err) });
      }
    }

    return tools;
  }

  /**
   * Get a single tool's metadata by name.
   */
  getTool(name: string): SharedToolMeta | null {
    const filePath = this.resolveToolPath(name);
    if (!filePath) return null;
    return this.loadToolMeta(filePath);
  }

  /**
   * Get the raw YAML content of a tool.
   */
  getToolYaml(name: string): string | null {
    const filePath = this.resolveToolPath(name);
    if (!filePath) return null;
    return fs.readFileSync(filePath, 'utf-8');
  }

  /**
   * Create or update a shared tool.
   */
  saveTool(name: string, yamlContent: string): void {
    if (!this.isValidToolName(name)) {
      throw new Error(`Invalid tool name: ${name}`);
    }
    const filePath = path.join(this.toolsDir, `${name}.yaml`);
    fs.writeFileSync(filePath, yamlContent, 'utf-8');
    log.info('Shared tool saved', { name, filePath });
  }

  /**
   * Delete a shared tool.
   */
  deleteTool(name: string): boolean {
    const filePath = this.resolveToolPath(name);
    if (!filePath) return false;
    fs.unlinkSync(filePath);
    log.info('Shared tool deleted', { name });
    return true;
  }

  /**
   * Get a compact catalog summary for injection into AI prompts.
   * Returns a structured list of tool names, types, descriptions, and capabilities.
   */
  getCatalogSummary(): string {
    const tools = this.listTools();
    if (tools.length === 0) return 'No shared tools available on this platform.';

    const lines = ['## Platform Shared Tools\n'];
    for (const tool of tools) {
      lines.push(`### ${tool.name} (${tool.type})`);
      lines.push(`Description: ${tool.description}`);
      if (tool.tags.length > 0) lines.push(`Tags: ${tool.tags.join(', ')}`);
      if (tool.capabilities.length > 0) {
        lines.push('Capabilities:');
        for (const cap of tool.capabilities) {
          lines.push(`  - ${cap}`);
        }
      }
      lines.push('');
    }
    return lines.join('\n');
  }

  /**
   * Find which agents reference a given shared tool.
   */
  findAgentsUsingTool(toolName: string, agentsDir: string): string[] {
    const result: string[] = [];
    if (!fs.existsSync(agentsDir)) return result;

    const entries = fs.readdirSync(agentsDir, { withFileTypes: true });
    for (const entry of entries) {
      if (!entry.isDirectory() || entry.name.startsWith('_')) continue;
      const configPath = path.join(agentsDir, entry.name, 'config.yaml');
      if (!fs.existsSync(configPath)) continue;

      const content = fs.readFileSync(configPath, 'utf-8');
      if (content.includes(`- ${toolName}`) || content.includes(`- "${toolName}"`)) {
        result.push(entry.name);
      }
    }
    return result;
  }

  /**
   * Resolve shared tool YAML file paths for a list of tool names.
   * Used by ToolTemplateManager to deploy shared tools.
   */
  resolveToolPaths(names: string[]): Map<string, string> {
    const result = new Map<string, string>();
    for (const name of names) {
      const filePath = this.resolveToolPath(name);
      if (filePath) {
        result.set(name, filePath);
      } else {
        log.warn('Shared tool not found', { name });
      }
    }
    return result;
  }

  private getYamlFiles(): string[] {
    if (!fs.existsSync(this.toolsDir)) return [];
    return fs.readdirSync(this.toolsDir)
      .filter(f => f.endsWith('.yaml') || f.endsWith('.yml'))
      .map(f => path.join(this.toolsDir, f));
  }

  private resolveToolPath(name: string): string | null {
    for (const ext of ['.yaml', '.yml']) {
      const filePath = path.join(this.toolsDir, `${name}${ext}`);
      if (fs.existsSync(filePath)) return filePath;
    }
    return null;
  }

  private loadToolMeta(filePath: string): SharedToolMeta | null {
    const raw = fs.readFileSync(filePath, 'utf-8');
    const topLevel = this.parseTopLevel(raw);

    const name = topLevel.name;
    const type = topLevel.type as SharedToolMeta['type'];
    if (!name || !type) return null;

    // Extract capabilities from endpoints/queries/scripts
    const capabilities = this.extractCapabilities(raw, type);

    // Parse tags
    const tagsRaw = topLevel.tags || '';
    const tags = tagsRaw.startsWith('[')
      ? tagsRaw.slice(1, -1).split(',').map(t => t.trim()).filter(Boolean)
      : tagsRaw ? [tagsRaw] : [];

    return {
      name,
      type,
      description: topLevel.description || '',
      tags,
      version: topLevel.version || '1.0',
      capabilities,
    };
  }

  private parseTopLevel(raw: string): Record<string, string> {
    const values: Record<string, string> = {};
    for (const line of raw.split('\n')) {
      const trimmed = line.trimEnd();
      if (!trimmed || trimmed.startsWith('#')) continue;
      if (trimmed[0] === ' ' || trimmed[0] === '\t') continue;
      const colonIdx = trimmed.indexOf(':');
      if (colonIdx === -1) continue;
      const key = trimmed.slice(0, colonIdx).trim();
      let val = trimmed.slice(colonIdx + 1).trim();
      if ((val.startsWith('"') && val.endsWith('"')) || (val.startsWith("'") && val.endsWith("'"))) {
        val = val.slice(1, -1);
      }
      if (val) values[key] = val;
    }
    return values;
  }

  private extractCapabilities(raw: string, type: string): string[] {
    const capabilities: string[] = [];
    const lines = raw.split('\n');

    for (const line of lines) {
      const trimmed = line.trim();
      if (type === 'rest-api' && trimmed.startsWith('- name:')) {
        const name = trimmed.replace('- name:', '').trim();
        // Look ahead for description
        const idx = lines.indexOf(line);
        for (let i = idx + 1; i < Math.min(idx + 5, lines.length); i++) {
          const next = lines[i].trim();
          if (next.startsWith('description:')) {
            capabilities.push(`${name}: ${next.replace('description:', '').trim()}`);
            break;
          }
        }
        if (!capabilities.find(c => c.startsWith(name))) {
          capabilities.push(name);
        }
      } else if (type === 'shell-script' && trimmed.startsWith('- name:')) {
        const name = trimmed.replace('- name:', '').trim();
        const idx = lines.indexOf(line);
        for (let i = idx + 1; i < Math.min(idx + 5, lines.length); i++) {
          const next = lines[i].trim();
          if (next.startsWith('description:')) {
            capabilities.push(`${name}: ${next.replace('description:', '').trim()}`);
            break;
          }
        }
        if (!capabilities.find(c => c.startsWith(name))) {
          capabilities.push(name);
        }
      } else if (type === 'database' && trimmed.startsWith('- name:')) {
        const name = trimmed.replace('- name:', '').trim();
        capabilities.push(name);
      }
    }
    return capabilities;
  }

  private isValidToolName(name: string): boolean {
    return /^[a-z0-9][a-z0-9-]*$/.test(name);
  }
}
