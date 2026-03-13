import * as path from 'path';
import * as fs from 'fs';
import * as os from 'os';
import { buildClaudeMd, parseFrontMatter } from '../src/claudemd-builder';
import type { KnowledgeFileMeta } from '@claw/shared';

describe('parseFrontMatter', () => {
  beforeEach(() => {
    jest.spyOn(process.stdout, 'write').mockReturnValue(true);
    jest.spyOn(process.stderr, 'write').mockReturnValue(true);
  });

  afterEach(() => {
    jest.restoreAllMocks();
  });

  it('parses valid front-matter with all fields', () => {
    const content = `---
tier: 1
summary: "Overview of deployment process"
keywords: [deploy, release, pipeline]
---
# Deployment Guide
...`;
    const result = parseFrontMatter(content);
    expect(result).not.toBeNull();
    expect(result!.tier).toBe(1);
    expect(result!.summary).toBe('Overview of deployment process');
    expect(result!.keywords).toEqual(['deploy', 'release', 'pipeline']);
  });

  it('defaults to tier 2 when tier is not specified', () => {
    const content = `---
summary: "Some summary"
---
# Content`;
    const result = parseFrontMatter(content);
    expect(result).not.toBeNull();
    expect(result!.tier).toBe(2);
  });

  it('returns null when no front-matter is present', () => {
    const content = '# Just a normal markdown file\nNo front-matter here.';
    const result = parseFrontMatter(content);
    expect(result).toBeNull();
  });

  it('returns null for invalid tier values', () => {
    const content = `---
tier: 5
summary: "bad tier"
---
# Content`;
    const result = parseFrontMatter(content);
    expect(result).toBeNull();
  });

  it('parses keywords with single quotes', () => {
    const content = `---
tier: 2
summary: 'A summary'
keywords: ['alpha', 'beta']
---
# Content`;
    const result = parseFrontMatter(content);
    expect(result).not.toBeNull();
    expect(result!.summary).toBe('A summary');
    expect(result!.keywords).toEqual(['alpha', 'beta']);
  });

  it('handles empty keywords gracefully', () => {
    const content = `---
tier: 1
summary: "No keywords"
---
# Content`;
    const result = parseFrontMatter(content);
    expect(result).not.toBeNull();
    expect(result!.keywords).toEqual([]);
  });
});

describe('buildClaudeMd tiered knowledge', () => {
  let tmpDir: string;
  let agentDir: string;

  beforeEach(() => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'claw-tiered-'));
    agentDir = fs.mkdtempSync(path.join(os.tmpdir(), 'claw-agent-'));
    fs.writeFileSync(path.join(agentDir, 'CLAUDE.md'), '# Test Agent');
    fs.mkdirSync(path.join(agentDir, 'knowledge'), { recursive: true });
    jest.spyOn(process.stdout, 'write').mockReturnValue(true);
    jest.spyOn(process.stderr, 'write').mockReturnValue(true);
  });

  afterEach(() => {
    fs.rmSync(tmpDir, { recursive: true });
    fs.rmSync(agentDir, { recursive: true });
    jest.restoreAllMocks();
  });

  it('includes tier 1 summaries in output', () => {
    fs.writeFileSync(path.join(agentDir, 'knowledge', 'api.md'), 'API docs content');
    const knowledgeFiles: KnowledgeFileMeta[] = [
      { fileName: 'api.md', tier: 1, summary: 'API reference documentation', keywords: ['api'], sizeBytes: 100 },
    ];

    buildClaudeMd(agentDir, tmpDir, { knowledgeFiles });
    const content = fs.readFileSync(path.join(tmpDir, 'CLAUDE.md'), 'utf-8');
    expect(content).toContain('API reference documentation');
    expect(content).toContain('api.md');
  });

  it('lists tier 2 files with description', () => {
    fs.writeFileSync(path.join(agentDir, 'knowledge', 'guide.md'), 'Guide content');
    const knowledgeFiles: KnowledgeFileMeta[] = [
      { fileName: 'guide.md', tier: 2, summary: 'User guide', keywords: [], sizeBytes: 200 },
    ];

    buildClaudeMd(agentDir, tmpDir, { knowledgeFiles });
    const content = fs.readFileSync(path.join(tmpDir, 'CLAUDE.md'), 'utf-8');
    expect(content).toContain('knowledge/guide.md');
    expect(content).toContain('200 bytes');
  });

  it('does not include tier 3 files in output', () => {
    fs.writeFileSync(path.join(agentDir, 'knowledge', 'hidden.md'), 'Hidden content');
    const knowledgeFiles: KnowledgeFileMeta[] = [
      { fileName: 'hidden.md', tier: 3, summary: 'Should not appear', keywords: [], sizeBytes: 50 },
    ];

    buildClaudeMd(agentDir, tmpDir, { knowledgeFiles });
    const content = fs.readFileSync(path.join(tmpDir, 'CLAUDE.md'), 'utf-8');
    expect(content).not.toContain('hidden.md');
  });

  it('downgrades tier 1 files to tier 2 when budget is exceeded', () => {
    // Create many tier 1 files with long summaries to exceed budget
    const knowledgeFiles: KnowledgeFileMeta[] = [];
    for (let i = 0; i < 100; i++) {
      const fileName = `file-${i}.md`;
      fs.writeFileSync(path.join(agentDir, 'knowledge', fileName), 'content');
      knowledgeFiles.push({
        fileName,
        tier: 1,
        summary: 'A'.repeat(200),
        keywords: [],
        sizeBytes: 100,
      });
    }

    buildClaudeMd(agentDir, tmpDir, { knowledgeFiles });
    const content = fs.readFileSync(path.join(tmpDir, 'CLAUDE.md'), 'utf-8');
    // Some files should appear in tier 2 section ("Additional reference files")
    expect(content).toContain('Additional reference files');
  });

  it('backward compatible: files without front-matter default to tier 2', () => {
    fs.writeFileSync(path.join(agentDir, 'knowledge', 'plain.md'), '# Plain file without front-matter');

    // Call without knowledgeFiles - should use scanKnowledgeDefaults
    buildClaudeMd(agentDir, tmpDir);
    const content = fs.readFileSync(path.join(tmpDir, 'CLAUDE.md'), 'utf-8');
    expect(content).toContain('knowledge/plain.md');
    expect(content).toContain('Additional reference files');
  });

  it('works with no knowledge files at all', () => {
    fs.rmdirSync(path.join(agentDir, 'knowledge'));
    buildClaudeMd(agentDir, tmpDir);
    const content = fs.readFileSync(path.join(tmpDir, 'CLAUDE.md'), 'utf-8');
    expect(content).toContain('# Test Agent');
    expect(content).not.toContain('Knowledge Base');
  });
});
