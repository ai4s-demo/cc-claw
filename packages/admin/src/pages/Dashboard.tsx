import { useState, useEffect } from 'react';
import { useNavigate } from 'react-router-dom';
import * as api from '../api.ts';

interface Agent {
  name: string;
  config: Record<string, string>;
}

export function Dashboard({ onRefresh }: { onRefresh: () => void }) {
  const [agents, setAgents] = useState<Agent[]>([]);
  const [health, setHealth] = useState<string>('');
  const navigate = useNavigate();

  useEffect(() => {
    api.listAgents().then(setAgents).catch(() => setAgents([]));
    fetch('/health')
      .then(r => r.json())
      .then(d => setHealth(d.status || 'unknown'))
      .catch(() => setHealth('unreachable'));
    onRefresh();
  }, []);

  return (
    <div>
      <div className="flex justify-between align-center mb-20">
        <h2>Dashboard</h2>
        <span>
          Server: <span className={health === 'ok' ? 'status-ok' : 'status-err'}>{health || '...'}</span>
        </span>
      </div>

      <div className="agent-grid">
        {agents.map(a => (
          <div
            key={a.name}
            className="card agent-card"
            onClick={() => navigate(`/agents/${a.name}`)}
          >
            <h3>{a.name}</h3>
            <div className="meta">
              <div>Model: {a.config.model || 'default'}</div>
              <div>Timeout: {a.config.timeout_ms || '300000'}ms</div>
              <div>Max turns: {a.config.max_turns || '20'}</div>
            </div>
          </div>
        ))}

        {agents.length === 0 && (
          <div className="card">
            <p>No agents found. Create one to get started.</p>
          </div>
        )}
      </div>
    </div>
  );
}
