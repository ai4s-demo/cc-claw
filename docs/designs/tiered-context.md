# Design: Tiered Context Architecture

## Overview

Transform `claudemd-builder.ts` from flat "dump everything" assembly to a tiered, budget-aware context injection system. Knowledge files declare their tier via front-matter metadata. The builder respects a character budget and auto-downgrades when the budget is exceeded.

## Package Impact

| Package | File | Change |
|---------|------|--------|
| `@claw/shared` | `src/types.ts` | Add `KnowledgeFileMeta` interface |
| `@claw/runtime` | `src/agent-loader.ts` | Parse front-matter when loading agent config |
| `@claw/runtime` | `src/claudemd-builder.ts` | Tiered assembly with budget enforcement |

No changes to `@claw/gateway` or `@claw/admin`. Dependency direction is preserved.

---

## Data Structures

### Front-matter Schema

Knowledge files in `agents/{name}/knowledge/*.md` may include YAML front-matter:

```markdown
---
tier: 1
summary: "EKS cluster operations runbook: scaling, upgrades, troubleshooting"
keywords: ["eks", "kubernetes", "scaling", "upgrade"]
---

# EKS Operations Runbook
...full content...
```

### TypeScript Interface

Add to `packages/shared/src/types.ts`:

```typescript
export interface KnowledgeFileMeta {
  /** Relative filename within knowledge/ directory */
  fileName: string;
  /** 1 = inject summary, 2 = list name + description, 3 = hidden (discover via Grep) */
  tier: 1 | 2 | 3;
  /** One-line summary. Required for tier 1, recommended for tier 2. */
  summary: string;
  /** Search keywords for relevance matching (future use) */
  keywords: string[];
  /** File size in bytes (for logging/debugging) */
  sizeBytes: number;
}
```

### AgentConfig Extension

Add an optional field to `AgentConfig` in `packages/shared/src/types.ts`:

```typescript
export interface AgentConfig {
  // ...existing fields...
  /** Parsed knowledge file metadata, populated by agent-loader */
  knowledgeFiles?: KnowledgeFileMeta[];
}
```

---

## Front-matter Parsing

Add a `parseFrontMatter` function in `packages/runtime/src/claudemd-builder.ts` (keep it local to runtime, no new dependencies):

```typescript
interface ParsedFrontMatter {
  tier: 1 | 2 | 3;
  summary: string;
  keywords: string[];
}

function parseFrontMatter(content: string): ParsedFrontMatter | null {
  const match = content.match(/^---\n([\s\S]*?)\n---/);
  if (!match) return null;

  const yaml = match[1];
  const values: Record<string, string> = {};
  for (const line of yaml.split('\n')) {
    const colonIdx = line.indexOf(':');
    if (colonIdx === -1) continue;
    const key = line.slice(0, colonIdx).trim();
    let val = line.slice(colonIdx + 1).trim();
    if ((val.startsWith('"') && val.endsWith('"')) || (val.startsWith("'") && val.endsWith("'"))) {
      val = val.slice(1, -1);
    }
    values[key] = val;
  }

  const tier = parseInt(values.tier || '2', 10);
  if (tier < 1 || tier > 3) return null;

  // Parse keywords from bracket notation: ["a", "b", "c"]
  let keywords: string[] = [];
  if (values.keywords) {
    const kw = values.keywords.replace(/[\[\]"']/g, '');
    keywords = kw.split(',').map(k => k.trim()).filter(Boolean);
  }

  return {
    tier: tier as 1 | 2 | 3,
    summary: values.summary || '',
    keywords,
  };
}
```

**Backward compatibility**: Files without front-matter default to **tier 2** (name + size listed, agent reads on demand). This matches the current behavior of `buildKnowledgeSection`.

---

## Assembly Algorithm

### Constants

```typescript
const CONTEXT_BUDGET_CHARS = 8000;       // Total character budget for knowledge injection
const TIER1_BUDGET_RATIO = 0.7;          // 70% of budget for tier 1 summaries
const TIER2_BUDGET_RATIO = 0.3;          // 30% of budget for tier 2 listings
```

### Algorithm: `buildKnowledgeSection` (revised)

```
1. Read all .md files in knowledge/ directory
2. For each file:
   a. Parse front-matter -> get tier, summary, keywords
   b. If no front-matter -> default tier=2, summary=""
   c. Store as KnowledgeFileMeta
3. Group files by tier

4. Build tier 1 section (budget = CONTEXT_BUDGET_CHARS * TIER1_BUDGET_RATIO):
   a. Sort tier 1 files alphabetically (deterministic order)
   b. For each file, format as: "- **{filename}**: {summary}"
   c. Accumulate characters; if adding the next entry would exceed budget:
      - Downgrade remaining tier 1 files to tier 2
   d. If any tier 1 entries were added, prepend header:
      "The following knowledge is available for reference:"

5. Build tier 2 section (budget = remaining from total budget):
   a. Sort tier 2 files alphabetically
   b. For each file, format as: "- `knowledge/{filename}` ({sizeBytes} bytes) — {summary or 'Use Read to view'}"
   c. Accumulate characters; if exceeding budget:
      - Downgrade remaining to tier 3 (omit entirely)
   d. If any tier 2 entries were added, append:
      "Use Read tool to access these files when needed."

6. Tier 3 files: not listed at all. Agent discovers via Grep.

7. Return assembled knowledge section string.
```

### Character Counting

Character count is measured on the final rendered string (after markdown formatting). This is simple and avoids token estimation complexity. The 8000 char budget approximates ~2000 tokens, staying well within the "40% sweet spot" for most conversations.

---

## Changes to `agent-loader.ts`

In `loadAgentConfig()`, after parsing `config.yaml`, scan knowledge files and populate `knowledgeFiles`:

```typescript
// In loadAgentConfig(), after building the config object:
const knowledgeDir = path.join(agentDir, 'knowledge');
if (fs.existsSync(knowledgeDir)) {
  const mdFiles = fs.readdirSync(knowledgeDir).filter(f => f.endsWith('.md'));
  config.knowledgeFiles = mdFiles.map(fileName => {
    const filePath = path.join(knowledgeDir, fileName);
    const content = fs.readFileSync(filePath, 'utf-8');
    const fm = parseFrontMatter(content); // imported from claudemd-builder
    const stat = fs.statSync(filePath);
    return {
      fileName,
      tier: fm?.tier ?? 2,
      summary: fm?.summary ?? '',
      keywords: fm?.keywords ?? [],
      sizeBytes: stat.size,
    };
  });
}
```

Note: `parseFrontMatter` should be exported from `claudemd-builder.ts` so `agent-loader.ts` can reuse it. Both are in `@claw/runtime`, so this does not violate dependency direction.

---

## Changes to `claudemd-builder.ts`

### New Signature

```typescript
export function buildClaudeMd(
  agentDir: string,
  workDir: string,
  knowledgeFiles?: KnowledgeFileMeta[],
): void
```

The `knowledgeFiles` parameter is optional for backward compatibility. If not provided, the function falls back to scanning the directory and treating all files as tier 2 (current behavior).

### Revised `buildKnowledgeSection`

Replace the current implementation:

```typescript
function buildKnowledgeSection(
  knowledgeDir: string,
  knowledgeFiles?: KnowledgeFileMeta[],
): string | null {
  // If no metadata provided, scan directory with defaults (backward compat)
  const files = knowledgeFiles ?? scanKnowledgeDefaults(knowledgeDir);
  if (files.length === 0) return null;

  const tier1 = files.filter(f => f.tier === 1);
  const tier2 = files.filter(f => f.tier === 2);
  // tier 3 files are intentionally omitted

  const lines: string[] = [];
  let usedChars = 0;
  const tier1Budget = Math.floor(CONTEXT_BUDGET_CHARS * TIER1_BUDGET_RATIO);

  // Tier 1: inject summaries
  if (tier1.length > 0) {
    lines.push('The following knowledge is available for reference:');
    for (const f of tier1.sort((a, b) => a.fileName.localeCompare(b.fileName))) {
      const entry = `- **${f.fileName}**: ${f.summary}`;
      if (usedChars + entry.length > tier1Budget) {
        // Downgrade to tier 2
        tier2.push(f);
        continue;
      }
      lines.push(entry);
      usedChars += entry.length;
    }
    lines.push('');
  }

  // Tier 2: list names only
  const tier2Budget = CONTEXT_BUDGET_CHARS - usedChars;
  if (tier2.length > 0) {
    lines.push(`Additional reference files (use Read tool to access):`);
    for (const f of tier2.sort((a, b) => a.fileName.localeCompare(b.fileName))) {
      const desc = f.summary || 'Use Read to view';
      const entry = `- \`knowledge/${f.fileName}\` (${f.sizeBytes} bytes) - ${desc}`;
      if (usedChars + entry.length > CONTEXT_BUDGET_CHARS) {
        log.debug('Budget exceeded, remaining files downgraded to tier 3', { fileName: f.fileName });
        break; // remaining files become tier 3 (unlisted)
      }
      lines.push(entry);
      usedChars += entry.length;
    }
  }

  log.info('Knowledge section built (tiered)', {
    tier1Count: tier1.length,
    tier2Count: tier2.length,
    tier3Count: files.filter(f => f.tier === 3).length,
    totalChars: usedChars,
    budgetChars: CONTEXT_BUDGET_CHARS,
  });

  return lines.join('\n');
}
```

---

## Example Output

Given an agent with these knowledge files:

| File | Tier | Summary |
|------|------|---------|
| `eks-operations.md` | 1 | "EKS cluster operations: scaling, upgrades, troubleshooting" |
| `cost-analysis.md` | 1 | "AWS cost analysis methodology and common queries" |
| `security-checklist.md` | 2 | "Security compliance checklist for AWS accounts" |
| `network-topology.md` | 2 | "" |
| `internal-tools.md` | 3 | "Internal tool reference" |

The assembled CLAUDE.md `## Knowledge Base` section would be:

```markdown
## Knowledge Base

The following knowledge is available for reference:
- **cost-analysis.md**: AWS cost analysis methodology and common queries
- **eks-operations.md**: EKS cluster operations: scaling, upgrades, troubleshooting

Additional reference files (use Read tool to access):
- `knowledge/network-topology.md` (4200 bytes) - Use Read to view
- `knowledge/security-checklist.md` (2100 bytes) - Security compliance checklist for AWS accounts
```

Note: `internal-tools.md` (tier 3) does not appear at all. The agent can discover it via `Grep` if needed.

---

## Integration with `claude-client.ts`

In `ClaudeClient.query()` and `ClaudeClient.queryStream()`, update the `buildClaudeMd` call:

```typescript
// Current:
buildClaudeMd(agentDir, agentConfig.workDir);

// Updated:
buildClaudeMd(agentDir, agentConfig.workDir, agentConfig.knowledgeFiles);
```

This is a minimal change. The `knowledgeFiles` field is populated during agent loading and passed through.

---

## Configuration

No new config.yaml fields are needed for the builder itself. The budget is a code constant (`CONTEXT_BUDGET_CHARS = 8000`). If configurability is needed in the future, it can be added as an optional `context_budget_chars` field in `config.yaml`.

---

## Edge Cases

1. **No front-matter on any file**: All files default to tier 2. Output matches current behavior (file listing with sizes).
2. **All files are tier 3**: Knowledge section is empty/null. `buildClaudeMd` skips the `## Knowledge Base` section entirely.
3. **Single huge tier 1 summary exceeds budget**: The summary is truncated or the file is downgraded to tier 2.
4. **Empty knowledge directory**: Returns null, same as current behavior.
5. **Front-matter parse error**: Treat as no front-matter (default tier 2). Log a warning.
