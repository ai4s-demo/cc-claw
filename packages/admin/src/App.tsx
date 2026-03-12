import { Routes, Route, NavLink, useNavigate } from 'react-router-dom';
import { useState, useEffect } from 'react';
import { Dashboard } from './pages/Dashboard.tsx';
import { AgentDetail } from './pages/AgentDetail.tsx';
import { CreateAgent } from './pages/CreateAgent.tsx';
import { Routing } from './pages/Routing.tsx';
import * as api from './api.ts';

export function App() {
  const [agents, setAgents] = useState<{ name: string }[]>([]);
  const navigate = useNavigate();

  const loadAgents = () => {
    api.listAgents().then(setAgents).catch(() => {});
  };

  useEffect(() => { loadAgents(); }, []);

  return (
    <div className="layout">
      <aside className="sidebar">
        <h1>ClaudeClaw</h1>
        <nav>
          <NavLink to="/" end>Dashboard</NavLink>
          <div className="section-label">Agents</div>
          {agents.map(a => (
            <NavLink key={a.name} to={`/agents/${a.name}`} className="agent-link">
              {a.name}
            </NavLink>
          ))}
          <NavLink to="/agents/new" className="agent-link" style={{ color: '#888' }}>
            + Create Agent
          </NavLink>
          <div className="section-label">Config</div>
          <NavLink to="/routing">Routing</NavLink>
        </nav>
      </aside>
      <main className="main">
        <Routes>
          <Route path="/" element={<Dashboard onRefresh={loadAgents} />} />
          <Route path="/agents/new" element={<CreateAgent onCreate={() => { loadAgents(); navigate('/'); }} />} />
          <Route path="/agents/:id" element={<AgentDetail onDelete={() => { loadAgents(); navigate('/'); }} />} />
          <Route path="/routing" element={<Routing />} />
        </Routes>
      </main>
    </div>
  );
}
