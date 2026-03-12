import { useState } from 'react';
import * as api from '../api.ts';

export function CreateAgent({ onCreate }: { onCreate: () => void }) {
  const [name, setName] = useState('');
  const [template, setTemplate] = useState('blank');
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(false);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError('');
    setLoading(true);
    try {
      await api.createAgent(name, template);
      onCreate();
    } catch (err) {
      setError(String(err instanceof Error ? err.message : err));
    } finally {
      setLoading(false);
    }
  };

  return (
    <div>
      <h2>Create Agent</h2>
      <div className="card" style={{ maxWidth: 500 }}>
        <form onSubmit={handleSubmit}>
          <label className="mb-10" style={{ display: 'block' }}>
            <strong>Agent Name</strong>
            <input
              type="text"
              value={name}
              onChange={e => setName(e.target.value)}
              placeholder="my-agent"
              pattern="[a-z0-9][a-z0-9-]*"
              required
              className="mt-10"
            />
          </label>

          <label className="mb-10 mt-20" style={{ display: 'block' }}>
            <strong>Template</strong>
            <select value={template} onChange={e => setTemplate(e.target.value)} className="mt-10">
              <option value="blank">Blank</option>
              <option value="ops-assistant">Ops Assistant</option>
              <option value="sa-assistant">SA Assistant</option>
            </select>
          </label>

          {error && <p className="status-err mt-10">{error}</p>}

          <button type="submit" className="btn-primary mt-20" disabled={loading}>
            {loading ? 'Creating...' : 'Create Agent'}
          </button>
        </form>
      </div>
    </div>
  );
}
