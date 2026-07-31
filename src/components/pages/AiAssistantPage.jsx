import React, { useState } from 'react';
import { askAssistant } from '../../services/api';
import './AgentPages.css';

const AiAssistantPage = () => {
  const [query, setQuery] = useState('');
  const [messages, setMessages] = useState([]);
  const [lastResponse, setLastResponse] = useState(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');

  const onSend = async () => {
    const text = query.trim();
    if (!text || loading) return;

    const userMsg = { role: 'user', content: text };
    const nextMessages = [...messages, userMsg];

    setMessages(nextMessages);
    setQuery('');
    setError('');
    setLoading(true);

    const data = await askAssistant(nextMessages.map((m) => ({ role: m.role, content: m.content })));
    if (data?.error) {
      setError(data.error);
      setLastResponse(null);
    } else {
      setLastResponse(data);
      setMessages((prev) => [
        ...prev,
        {
          role: 'assistant',
          content: data.reply || 'No response returned.',
          payload: data,
        },
      ]);
    }

    setLoading(false);
  };

  return (
    <div className="agent-page">
      <div className="agent-header">
        <h1>AI Assistant</h1>
        <p>Ask inventory questions and run assistant workflows.</p>
      </div>

      <div className="agent-input-card">
        <label className="agent-label">Query</label>
        <div className="agent-input-row">
          <textarea
            className="agent-textarea"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="Ask about inventory, customers, suppliers, sales, or disposal analysis..."
          />
          <button className="agent-button" onClick={onSend} disabled={loading || !query.trim()}>
            {loading ? 'Sending...' : 'Send'}
          </button>
        </div>
        {error && <div className="agent-error">{error}</div>}
      </div>

      {lastResponse && (
        <div className="agent-output" style={{ marginTop: 16 }}>
          <div className="agent-output-card">
            <h3>Latest API Response</h3>
            <div className="agent-kv"><span>Type</span><strong>{lastResponse.type || '—'}</strong></div>
            <div className="agent-kv"><span>User Log ID</span><strong>{lastResponse.saved_logs?.user?.id ?? '—'}</strong></div>
            <div className="agent-kv"><span>Assistant Log ID</span><strong>{lastResponse.saved_logs?.assistant?.id ?? '—'}</strong></div>
            <div className="agent-kv"><span>Saved At</span><strong>{lastResponse.saved_logs?.assistant?.created_at || '—'}</strong></div>
          </div>
        </div>
      )}

      <div className="agent-messages">
        {messages.length === 0 && <div className="agent-empty">Start by sending a query.</div>}
        {messages.map((msg, idx) => (
          <div className="agent-message-card" key={`${msg.role}-${idx}`}>
            <div className="agent-message-role">{msg.role}</div>
            <div className="agent-message-content">{msg.content}</div>

            {msg.role === 'assistant' && msg.payload?.classification && (
              <div className="agent-output" style={{ marginTop: 12 }}>
                <div className="agent-output-card">
                  <h3>Classification</h3>
                  <div className="agent-kv"><span>Class</span><strong>{msg.payload.classification.classification || '—'}</strong></div>
                  <div className="agent-kv"><span>Priority</span><strong>{msg.payload.classification.priority_score ?? '—'}</strong></div>
                </div>
                {msg.payload.strategy && (
                  <div className="agent-output-card">
                    <h3>Strategy</h3>
                    <div className="agent-kv"><span>Type</span><strong>{msg.payload.strategy.strategy || '—'}</strong></div>
                    <div className="agent-kv"><span>Urgency</span><strong>{msg.payload.strategy.urgency || '—'}</strong></div>
                  </div>
                )}
                {msg.payload.execution && (
                  <div className="agent-output-card">
                    <h3>Execution</h3>
                    <div className="agent-kv"><span>Platform</span><strong>{msg.payload.execution.marketplace_recommendation?.platform || '—'}</strong></div>
                    <div className="agent-kv"><span>Timeline</span><strong>{msg.payload.execution.timeline || '—'}</strong></div>
                  </div>
                )}
              </div>
            )}
          </div>
        ))}
      </div>
    </div>
  );
};

export default AiAssistantPage;
