import React, { useState } from 'react';
import { classifyItem, generateStrategy } from '../../services/api';
import './AgentPages.css';

const ESCALATION_COLOR = { CEO: 'red', 'Sales Manager': 'orange', None: 'green' };

const StrategyPage = () => {
  const [sku, setSku] = useState('');
  const [classification, setClassification] = useState(null);
  const [strategy, setStrategy] = useState(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');

  const onGenerate = async () => {
    const cleanSku = sku.trim();
    if (!cleanSku) return;
    setLoading(true);
    setError('');
    setClassification(null);
    setStrategy(null);

    const c = await classifyItem(cleanSku);
    if (c?.error) { setError(c.error); setLoading(false); return; }

    const s = await generateStrategy(c);
    if (s?.error) { setError(s.error); setLoading(false); return; }

    setClassification(c);
    setStrategy(s);
    setLoading(false);
  };

  const escalation = strategy?.escalation || 'None';
  const escColor = ESCALATION_COLOR[escalation] || 'gray';

  return (
    <div className="agent-page">
      <div className="agent-header">
        <h1>Strategy Agent <span className="agent-version">v4.0 — Weekly Strategy Engine</span></h1>
        <p>Re-assigns disposal strategies for aged SKUs based on Target Control + Learning DB.</p>
      </div>

      <div className="agent-input-card">
        <label className="agent-label">SKU / Item Code</label>
        <div className="agent-input-row">
          <input
            className="agent-input"
            type="text"
            value={sku}
            onChange={(e) => setSku(e.target.value)}
            onKeyDown={(e) => e.key === 'Enter' && onGenerate()}
            placeholder="Enter SKU or item code"
          />
          <button className="agent-button" onClick={onGenerate} disabled={loading || !sku.trim()}>
            {loading ? 'Generating…' : 'Generate Strategy'}
          </button>
        </div>
        {error && <div className="agent-error">{error}</div>}
      </div>

      {(classification || strategy) ? (
        <div className="agent-output">
          {/* ── Classification snapshot ── */}
          {classification && (
            <div className="agent-output-card">
              <h3>Classification Snapshot</h3>
              <div className="agent-kv"><span>SKU</span><strong>{classification.sku || '—'}</strong></div>
              <div className="agent-kv"><span>Tier</span><strong>{classification.classification_tier || '—'}</strong></div>
              <div className="agent-kv"><span>Age Bucket</span><strong>{classification.age_bucket || '—'}</strong></div>
              <div className="agent-kv"><span>Priority Score</span><strong>{classification.priority_score ?? '—'} / 100</strong></div>
              {classification.metrics && (
                <>
                  <div className="agent-kv"><span>On Hand</span><strong>{classification.metrics.on_hand ?? '—'}</strong></div>
                  <div className="agent-kv"><span>Age Days</span><strong>{classification.metrics.age_days != null ? `${classification.metrics.age_days}d` : 'Unknown'}</strong></div>
                  <div className="agent-kv">
                    <span>Zero Velocity</span>
                    <span className={`agent-badge ${classification.metrics.zero_velocity ? 'agent-badge--red' : 'agent-badge--green'}`}>
                      {classification.metrics.zero_velocity ? 'Yes' : 'No'}
                    </span>
                  </div>
                </>
              )}
            </div>
          )}

          {/* ── Strategy assignment ── */}
          {strategy && (
            <div className="agent-output-card">
              <h3>Strategy Assignment</h3>
              <div className="agent-kv"><span>Strategy</span><strong>{strategy.new_assigned_strategy || '—'}</strong></div>
              <div className="agent-kv"><span>Target Segment</span><strong>{strategy.new_target_segment || '—'}</strong></div>
              <div className="agent-kv"><span>Discount Band</span><strong>{strategy.discount_band || '—'}</strong></div>
              <div className="agent-kv">
                <span>Escalation</span>
                <span className={`agent-badge agent-badge--${escColor}`}>{escalation}</span>
              </div>
              <div className="agent-kv"><span>Next Action</span><strong>{strategy.next_action || '—'}</strong></div>
            </div>
          )}

          {/* ── Marketplaces ── */}
          {strategy?.new_marketplaces?.length > 0 && (
            <div className="agent-output-card">
              <h3>Assigned Marketplaces</h3>
              <div className="agent-tag-list">
                {strategy.new_marketplaces.map((mp) => (
                  <span key={mp} className="agent-tag">{mp}</span>
                ))}
              </div>
            </div>
          )}

          {/* ── Reasoning ── */}
          {strategy?.reasoning && (
            <div className="agent-output-card agent-output-card--full">
              <h3>Reasoning</h3>
              <p className="agent-reasoning">{strategy.reasoning}</p>
            </div>
          )}
        </div>
      ) : (
        <div className="agent-empty">Enter an SKU and click Generate Strategy to view output.</div>
      )}
    </div>
  );
};

export default StrategyPage;
