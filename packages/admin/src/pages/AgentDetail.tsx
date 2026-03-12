import { useState, useEffect, useRef } from 'react';
import { useParams } from 'react-router-dom';
import * as api from '../api.ts';

type Tab = 'config' | 'claudemd' | 'knowledge' | 'skills' | 'chat';

interface AgentData {
  agentId: string;
  config: Record<string, string> | null;
  claudeMd: string | null;
  knowledge: string[];
  skills: string[];
}

export function AgentDetail({ onDelete }: { onDelete: () => void }) {
  const { id } = useParams<{ id: string }>();
  const [tab, setTab] = useState<Tab>('config');
  const [agent, setAgent] = useState<AgentData | null>(null);
  const [toast, setToast] = useState<{ msg: string; type: 'success' | 'error' } | null>(null);

  const showToast = (msg: string, type: 'success' | 'error' = 'success') => {
    setToast({ msg, type });
    setTimeout(() => setToast(null), 3000);
  };

  const load = () => {
    if (!id) return;
    api.getAgent(id).then(setAgent).catch(() => setAgent(null));
  };

  useEffect(() => { load(); }, [id]);

  if (!agent) return <div>Loading...</div>;

  const handleDelete = async () => {
    if (!confirm(`Delete agent "${id}"? This cannot be undone.`)) return;
    try {
      await api.deleteAgent(id!);
      onDelete();
    } catch (err) {
      showToast(String(err), 'error');
    }
  };

  return (
    <div>
      <div className="flex justify-between align-center mb-20">
        <h2>{id}</h2>
        <button className="btn-danger btn-sm" onClick={handleDelete}>Delete Agent</button>
      </div>

      <div className="tabs">
        {(['config', 'claudemd', 'knowledge', 'skills', 'chat'] as Tab[]).map(t => (
          <button key={t} className={tab === t ? 'active' : ''} onClick={() => setTab(t)}>
            {t === 'claudemd' ? 'CLAUDE.md' : t.charAt(0).toUpperCase() + t.slice(1)}
          </button>
        ))}
      </div>

      {tab === 'config' && <ConfigTab agentId={id!} config={agent.config} onSave={showToast} />}
      {tab === 'claudemd' && <ClaudeMdTab agentId={id!} initial={agent.claudeMd || ''} onSave={showToast} />}
      {tab === 'knowledge' && <FilesTab agentId={id!} type="knowledge" files={agent.knowledge} onSave={showToast} onRefresh={load} />}
      {tab === 'skills' && <FilesTab agentId={id!} type="skills" files={agent.skills} onSave={showToast} onRefresh={load} />}
      {tab === 'chat' && <ChatTab agentId={id!} />}

      {toast && <div className={`toast ${toast.type}`}>{toast.msg}</div>}
    </div>
  );
}

function ConfigTab({ agentId, config, onSave }: {
  agentId: string;
  config: Record<string, string> | null;
  onSave: (msg: string, type: 'success' | 'error') => void;
}) {
  const [model, setModel] = useState(config?.model || '');
  const [timeoutMs, setTimeoutMs] = useState(config?.timeout_ms || '300000');
  const [allowedTools, setAllowedTools] = useState(config?.allowed_tools || '');
  const [maxTurns, setMaxTurns] = useState(config?.max_turns || '20');
  const [skipPerms, setSkipPerms] = useState(config?.skip_permissions || 'true');
  const [saving, setSaving] = useState(false);

  const handleSave = async () => {
    setSaving(true);
    const yaml = [
      `name: ${agentId}`,
      `model: ${model}`,
      `allowed_tools: "${allowedTools}"`,
      `timeout_ms: "${timeoutMs}"`,
      `max_turns: "${maxTurns}"`,
      `skip_permissions: "${skipPerms}"`,
    ].join('\n') + '\n';

    try {
      await api.updateConfig(agentId, yaml);
      onSave('Config saved', 'success');
    } catch (err) {
      onSave(String(err), 'error');
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="card">
      <div className="mb-10">
        <strong>Model</strong>
        <input type="text" value={model} onChange={e => setModel(e.target.value)} className="mt-10" />
      </div>
      <div className="mb-10 mt-20">
        <strong>Timeout (ms)</strong>
        <input type="text" value={timeoutMs} onChange={e => setTimeoutMs(e.target.value)} className="mt-10" />
      </div>
      <div className="mb-10 mt-20">
        <strong>Allowed Tools</strong>
        <input type="text" value={allowedTools} onChange={e => setAllowedTools(e.target.value)} className="mt-10" />
      </div>
      <div className="mb-10 mt-20">
        <strong>Max Turns</strong>
        <input type="text" value={maxTurns} onChange={e => setMaxTurns(e.target.value)} className="mt-10" />
      </div>
      <div className="mb-10 mt-20">
        <strong>Skip Permissions</strong>
        <select value={skipPerms} onChange={e => setSkipPerms(e.target.value)} className="mt-10">
          <option value="true">true</option>
          <option value="false">false</option>
        </select>
      </div>
      <button className="btn-primary mt-20" onClick={handleSave} disabled={saving}>
        {saving ? 'Saving...' : 'Save Config'}
      </button>
    </div>
  );
}

function ClaudeMdTab({ agentId, initial, onSave }: {
  agentId: string;
  initial: string;
  onSave: (msg: string, type: 'success' | 'error') => void;
}) {
  const [content, setContent] = useState(initial);
  const [saving, setSaving] = useState(false);

  const handleSave = async () => {
    setSaving(true);
    try {
      await api.updateClaudeMd(agentId, content);
      onSave('CLAUDE.md saved', 'success');
    } catch (err) {
      onSave(String(err), 'error');
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="card">
      <textarea value={content} onChange={e => setContent(e.target.value)} style={{ minHeight: 400 }} />
      <button className="btn-primary mt-10" onClick={handleSave} disabled={saving}>
        {saving ? 'Saving...' : 'Save CLAUDE.md'}
      </button>
    </div>
  );
}

function FilesTab({ agentId, type, files, onSave, onRefresh }: {
  agentId: string;
  type: 'knowledge' | 'skills';
  files: string[];
  onSave: (msg: string, type: 'success' | 'error') => void;
  onRefresh: () => void;
}) {
  const [selected, setSelected] = useState<string | null>(null);
  const [content, setContent] = useState('');
  const [saving, setSaving] = useState(false);
  const [newName, setNewName] = useState('');

  const loadFile = async (filename: string) => {
    try {
      const data = type === 'knowledge'
        ? await api.getKnowledge(agentId, filename)
        : { content: '' }; // skills don't have a separate GET, reuse knowledge endpoint pattern
      setContent(data.content);
      setSelected(filename);
    } catch {
      // For skills, try knowledge endpoint pattern
      try {
        const res = await fetch(`/admin/api/agents/${agentId}/${type}/${filename}`, {
          headers: { Authorization: `Bearer ${localStorage.getItem('adminApiKey') || ''}` },
        });
        const data = await res.json();
        setContent(data.content || '');
        setSelected(filename);
      } catch (err) {
        onSave(String(err), 'error');
      }
    }
  };

  const handleSave = async () => {
    if (!selected) return;
    setSaving(true);
    try {
      if (type === 'knowledge') {
        await api.updateKnowledge(agentId, selected, content);
      } else {
        await api.updateSkill(agentId, selected, content);
      }
      onSave(`${selected} saved`, 'success');
    } catch (err) {
      onSave(String(err), 'error');
    } finally {
      setSaving(false);
    }
  };

  const handleDelete = async (filename: string) => {
    if (!confirm(`Delete ${filename}?`)) return;
    try {
      if (type === 'knowledge') {
        await api.deleteKnowledge(agentId, filename);
      } else {
        await api.deleteSkill(agentId, filename);
      }
      if (selected === filename) { setSelected(null); setContent(''); }
      onSave(`${filename} deleted`, 'success');
      onRefresh();
    } catch (err) {
      onSave(String(err), 'error');
    }
  };

  const handleCreate = () => {
    if (!newName) return;
    const filename = newName.endsWith('.md') ? newName : `${newName}.md`;
    setSelected(filename);
    setContent(`# ${newName}\n\n`);
    setNewName('');
  };

  return (
    <div>
      <div className="card">
        <div className="flex gap-10 mb-10">
          <input
            type="text"
            placeholder="new-file-name"
            value={newName}
            onChange={e => setNewName(e.target.value)}
            style={{ maxWidth: 200 }}
          />
          <button className="btn-primary btn-sm" onClick={handleCreate}>New File</button>
        </div>

        <ul className="file-list">
          {files.filter(f => f !== '.gitkeep').map(f => (
            <li key={f} onClick={() => loadFile(f)}>
              <span style={{ fontWeight: selected === f ? 600 : 400 }}>{f}</span>
              <button className="btn-danger btn-sm" onClick={e => { e.stopPropagation(); handleDelete(f); }}>
                Delete
              </button>
            </li>
          ))}
          {files.filter(f => f !== '.gitkeep').length === 0 && <li>No files</li>}
        </ul>
      </div>

      {selected && (
        <div className="card">
          <strong>{selected}</strong>
          <textarea value={content} onChange={e => setContent(e.target.value)} className="mt-10" />
          <button className="btn-primary mt-10" onClick={handleSave} disabled={saving}>
            {saving ? 'Saving...' : 'Save'}
          </button>
        </div>
      )}
    </div>
  );
}

interface ChatMessage {
  role: 'user' | 'assistant' | 'status';
  text: string;
}

function ChatTab({ agentId }: { agentId: string }) {
  const [messages, setMessages] = useState<ChatMessage[]>([]);
  const [input, setInput] = useState('');
  const [loading, setLoading] = useState(false);
  const [status, setStatus] = useState('');
  const messagesEndRef = useRef<HTMLDivElement>(null);
  const abortRef = useRef<(() => void) | null>(null);

  useEffect(() => {
    messagesEndRef.current?.scrollIntoView({ behavior: 'smooth' });
  }, [messages, status]);

  useEffect(() => {
    return () => { abortRef.current?.(); };
  }, []);

  const handleSend = () => {
    const text = input.trim();
    if (!text || loading) return;

    setInput('');
    setMessages(prev => [...prev, { role: 'user', text }]);
    setLoading(true);
    setStatus('Connecting...');

    let fullText = '';

    abortRef.current = api.chatStream(agentId, text, (event) => {
      switch (event.type) {
        case 'init':
          setStatus('Agent initialized');
          break;
        case 'thinking':
          setStatus(`🤔 Thinking... (turn ${((event.data.turn as number) ?? 0) + 1})`);
          break;
        case 'tool_use':
          setStatus(`🔧 ${event.data.tool as string}(${Object.keys(event.data.input as Record<string, unknown> || {}).join(', ')})`);
          break;
        case 'text':
          fullText += event.data.text as string;
          setStatus('');
          setMessages(prev => {
            const filtered = prev.filter(m => m.role !== 'assistant' || m !== prev[prev.length - 1] || !prev[prev.length - 1]?.text.startsWith(fullText.slice(0, 20)));
            // Replace or append assistant message
            const last = prev[prev.length - 1];
            if (last && last.role === 'assistant') {
              return [...prev.slice(0, -1), { role: 'assistant', text: fullText }];
            }
            return [...prev, { role: 'assistant', text: fullText }];
          });
          break;
        case 'done': {
          const dur = event.data.durationMs as number;
          const turns = event.data.turns as number;
          setStatus('');
          setLoading(false);
          // Ensure final text is set
          const finalText = (event.data.fullText as string) || fullText;
          if (finalText) {
            setMessages(prev => {
              const last = prev[prev.length - 1];
              if (last && last.role === 'assistant') {
                return [...prev.slice(0, -1), { role: 'assistant', text: finalText }];
              }
              return [...prev, { role: 'assistant', text: finalText }];
            });
          }
          setMessages(prev => [...prev, {
            role: 'status',
            text: `✅ ${turns} turns, ${((dur || 0) / 1000).toFixed(1)}s`,
          }]);
          break;
        }
        case 'error':
          setStatus('');
          setLoading(false);
          setMessages(prev => [...prev, {
            role: 'status',
            text: `❌ Error: ${event.data.message || 'Unknown error'}`,
          }]);
          break;
      }
    });
  };

  const handleKeyDown = (e: React.KeyboardEvent) => {
    if (e.key === 'Enter' && !e.shiftKey) {
      e.preventDefault();
      handleSend();
    }
  };

  return (
    <div className="chat-container">
      <div className="chat-messages">
        {messages.length === 0 && (
          <div style={{ color: '#999', textAlign: 'center', marginTop: 40 }}>
            Send a message to chat with {agentId}
          </div>
        )}
        {messages.map((m, i) => (
          <div key={i} className={`chat-message ${m.role}`}>
            {m.role === 'status'
              ? <small style={{ color: '#888' }}>{m.text}</small>
              : m.text}
          </div>
        ))}
        {status && (
          <div className="chat-message status">
            <small style={{ color: '#2196F3' }}>{status}</small>
          </div>
        )}
        <div ref={messagesEndRef} />
      </div>
      <div className="chat-input">
        <input
          type="text"
          value={input}
          onChange={e => setInput(e.target.value)}
          onKeyDown={handleKeyDown}
          placeholder="Type a message..."
          disabled={loading}
        />
        <button className="btn-primary" onClick={handleSend} disabled={loading}>
          {loading ? '...' : 'Send'}
        </button>
      </div>
    </div>
  );
}
