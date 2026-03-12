import { useState, useEffect } from 'react';
import * as api from '../api.ts';

interface RoutingRule {
  match: { platform?: string; channel?: string; keyword?: string };
  agentId: string;
}

interface RoutingConfig {
  defaultAgent: string;
  rules: RoutingRule[];
}

export function Routing() {
  const [config, setConfig] = useState<RoutingConfig>({ defaultAgent: '', rules: [] });
  const [saving, setSaving] = useState(false);
  const [toast, setToast] = useState<string | null>(null);

  useEffect(() => {
    api.getRouting().then(d => setConfig(d as RoutingConfig)).catch(() => {});
  }, []);

  const handleSave = async () => {
    setSaving(true);
    try {
      await api.updateRouting(config);
      setToast('Routing saved');
      setTimeout(() => setToast(null), 3000);
    } catch (err) {
      setToast(`Error: ${err}`);
      setTimeout(() => setToast(null), 3000);
    } finally {
      setSaving(false);
    }
  };

  const addRule = () => {
    setConfig(prev => ({
      ...prev,
      rules: [...prev.rules, { match: { platform: '', channel: '', keyword: '' }, agentId: '' }],
    }));
  };

  const removeRule = (idx: number) => {
    setConfig(prev => ({
      ...prev,
      rules: prev.rules.filter((_, i) => i !== idx),
    }));
  };

  const updateRule = (idx: number, field: string, value: string) => {
    setConfig(prev => {
      const rules = [...prev.rules];
      if (field === 'agentId') {
        rules[idx] = { ...rules[idx], agentId: value };
      } else {
        rules[idx] = { ...rules[idx], match: { ...rules[idx].match, [field]: value } };
      }
      return { ...prev, rules };
    });
  };

  return (
    <div>
      <h2>Routing Configuration</h2>

      <div className="card">
        <div className="mb-20">
          <strong>Default Agent</strong>
          <input
            type="text"
            value={config.defaultAgent}
            onChange={e => setConfig(prev => ({ ...prev, defaultAgent: e.target.value }))}
            placeholder="agent-id"
            className="mt-10"
          />
        </div>

        <div className="flex justify-between align-center mb-10">
          <strong>Routing Rules</strong>
          <button className="btn-primary btn-sm" onClick={addRule}>Add Rule</button>
        </div>

        {config.rules.map((rule, i) => (
          <div key={i} className="card" style={{ padding: 12 }}>
            <div className="flex gap-10 align-center">
              <div style={{ flex: 1 }}>
                <label style={{ fontSize: 12 }}>Platform</label>
                <input type="text" value={rule.match.platform || ''} onChange={e => updateRule(i, 'platform', e.target.value)} placeholder="slack" />
              </div>
              <div style={{ flex: 1 }}>
                <label style={{ fontSize: 12 }}>Channel</label>
                <input type="text" value={rule.match.channel || ''} onChange={e => updateRule(i, 'channel', e.target.value)} placeholder="C12345" />
              </div>
              <div style={{ flex: 1 }}>
                <label style={{ fontSize: 12 }}>Keyword</label>
                <input type="text" value={rule.match.keyword || ''} onChange={e => updateRule(i, 'keyword', e.target.value)} placeholder="/ops" />
              </div>
              <div style={{ flex: 1 }}>
                <label style={{ fontSize: 12 }}>Agent ID</label>
                <input type="text" value={rule.agentId} onChange={e => updateRule(i, 'agentId', e.target.value)} placeholder="ops-assistant" />
              </div>
              <button className="btn-danger btn-sm" onClick={() => removeRule(i)} style={{ alignSelf: 'flex-end' }}>
                Remove
              </button>
            </div>
          </div>
        ))}

        {config.rules.length === 0 && <p style={{ color: '#999' }}>No routing rules configured.</p>}

        <button className="btn-primary mt-20" onClick={handleSave} disabled={saving}>
          {saving ? 'Saving...' : 'Save Routing'}
        </button>
      </div>

      {toast && <div className={`toast ${toast.startsWith('Error') ? 'error' : 'success'}`}>{toast}</div>}
    </div>
  );
}
