import React, { useState } from 'react';
import { classifyItem, executeStrategy, generateStrategy } from '../../services/api';
import './AgentPages.css';

const ExecutionPage = () => {
  const [sku, setSku] = useState('');
  const [classification, setClassification] = useState(null);
  const [strategy, setStrategy] = useState(null);
  const [execution, setExecution] = useState(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');

  const onExecute = async () => {
    const cleanSku = sku.trim();
    if (!cleanSku) return;
    setLoading(true);
    setError('');
    setClassification(null);
    setStrategy(null);
    setExecution(null);

    const c = await classifyItem(cleanSku);
    if (c?.error) { setError(c.error); setLoading(false); return; }

    const s = await generateStrategy(c);
    if (s?.error) { setError(s.error); setLoading(false); return; }

    const e = await executeStrategy(c, s);
    if (e?.error) { setError(e.error); setLoading(false); return; }

    setClassification(c);
    setStrategy(s);
    setExecution(e);
    setLoading(false);
  };

  const platforms = execution?.marketplace_engine?.selected_platforms
    || (execution?.marketplace_recommendation?.platform ? [execution.marketplace_recommendation.platform] : []);

  const warmLeads = execution?.lead_generation?.warm_leads || [];

  return (
    <div className="agent-page">
      <div className="agent-header">
        <h1>Execution Agent <span className="agent-version">v4.0 — Disposal Control Orchestrator</span></h1>
        <p>Turns strategy decisions into live listings, outreach, and Master List updates.</p>
      </div>

      <div className="agent-input-card">
        <label className="agent-label">SKU / Item Code</label>
        <div className="agent-input-row">
          <input
            className="agent-input"
            type="text"
            value={sku}
            onChange={(e) => setSku(e.target.value)}
            onKeyDown={(e) => e.key === 'Enter' && onExecute()}
            placeholder="Enter SKU or item code"
          />
          <button className="agent-button" onClick={onExecute} disabled={loading || !sku.trim()}>
            {loading ? 'Running…' : 'Generate Execution'}
          </button>
        </div>
        {error && <div className="agent-error">{error}</div>}
      </div>

      {(classification || strategy || execution) ? (
        <div className="agent-output">
          {/* ── Classification snapshot ── */}
          {classification && (
            <div className="agent-output-card">
              <h3>Classification</h3>
              <div className="agent-kv"><span>SKU</span><strong>{classification.sku || '—'}</strong></div>
              <div className="agent-kv"><span>Tier</span><strong>{classification.classification_tier || '—'}</strong></div>
              <div className="agent-kv"><span>Priority Score</span><strong>{classification.priority_score ?? '—'} / 100</strong></div>
              <div className="agent-kv"><span>Age Bucket</span><strong>{classification.age_bucket || '—'}</strong></div>
              {classification.metrics && (
                <>
                  <div className="agent-kv"><span>On Hand</span><strong>{classification.metrics.on_hand ?? '—'}</strong></div>
                  <div className="agent-kv"><span>Value at Risk</span><strong>{classification.metrics.value_at_risk != null ? `AED ${classification.metrics.value_at_risk.toLocaleString()}` : '—'}</strong></div>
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

          {/* ── Strategy snapshot ── */}
          {strategy && (
            <div className="agent-output-card">
              <h3>Strategy</h3>
              <div className="agent-kv"><span>Assigned</span><strong>{strategy.new_assigned_strategy || '—'}</strong></div>
              <div className="agent-kv"><span>Discount Band</span><strong>{strategy.discount_band || '—'}</strong></div>
              <div className="agent-kv"><span>Target Segment</span><strong>{strategy.new_target_segment || '—'}</strong></div>
              <div className="agent-kv"><span>Escalation</span><strong>{strategy.escalation || '—'}</strong></div>
            </div>
          )}

          {/* ── Marketplace Engine ── */}
          {execution && (
            <div className="agent-output-card">
              <h3>Marketplace Engine</h3>
              {platforms.length > 0 ? (
                <div className="agent-tag-list" style={{ marginBottom: 8 }}>
                  {platforms.map((p) => <span key={p} className="agent-tag">{p}</span>)}
                </div>
              ) : <div className="agent-kv"><span>Platforms</span><strong>—</strong></div>}
              <div className="agent-kv"><span>Reasoning</span><strong>{execution.marketplace_engine?.reasoning || '—'}</strong></div>
            </div>
          )}

          {/* ── Customer Segmentation ── */}
          {execution?.customer_segmentation && (
            <div className="agent-output-card">
              <h3>Customer Segmentation</h3>
              <div className="agent-kv"><span>Segment</span><strong>{execution.customer_segmentation.confirmed_segment || '—'}</strong></div>
              {execution.customer_segmentation.override_reason && (
                <div className="agent-kv"><span>Override</span><strong>{execution.customer_segmentation.override_reason}</strong></div>
              )}
            </div>
          )}

          {/* ── Lead Generation ── */}
          {execution?.lead_generation && (
            <div className="agent-output-card">
              <h3>Lead Generation</h3>
              <div className="agent-kv"><span>Lead Target</span><strong>{execution.lead_generation.validated_lead_target ?? '—'} validated</strong></div>
              <div className="agent-kv"><span>Cold Profile</span><strong>{execution.lead_generation.cold_lead_criteria || '—'}</strong></div>
              {warmLeads.length > 0 && (
                <div style={{ marginTop: 8 }}>
                  <div className="agent-label" style={{ fontSize: '0.8rem', marginBottom: 4 }}>Warm Leads</div>
                  <div className="agent-tag-list">
                    {warmLeads.map((l, i) => <span key={i} className="agent-tag">{l}</span>)}
                  </div>
                </div>
              )}
            </div>
          )}

          {/* ── Listing Content ── */}
          {execution?.listing_content && (
            <div className="agent-output-card">
              <h3>Listing Content</h3>
              <div className="agent-kv"><span>Title</span><strong>{execution.listing_content.title || '—'}</strong></div>
              <div className="agent-kv"><span>Price</span><strong>{execution.listing_content.suggested_price || '—'}</strong></div>
              {execution.listing_content.highlights?.length > 0 && (
                <ul className="agent-list">
                  {execution.listing_content.highlights.map((h, i) => <li key={i}>{h}</li>)}
                </ul>
              )}
            </div>
          )}

          {/* ── Outreach ── */}
          {execution?.outreach_message && (
            <div className="agent-output-card">
              <h3>Outreach Message</h3>
              <div className="agent-kv"><span>Subject</span><strong>{execution.outreach_message.subject || '—'}</strong></div>
              <div className="agent-kv"><span>Target</span><strong>{execution.outreach_message.target_contact_type || '—'}</strong></div>
              <p className="agent-reasoning" style={{ marginTop: 8 }}>{execution.outreach_message.body || '—'}</p>
            </div>
          )}

          {/* ── Master List Updates ── */}
          {execution?.master_list_updates && (
            <div className="agent-output-card">
              <h3>Master List Updates</h3>
              <div className="agent-kv"><span>Status</span>
                <span className={`agent-badge ${execution.master_list_updates.listing_status === 'Live' ? 'agent-badge--green' : 'agent-badge--orange'}`}>
                  {execution.master_list_updates.listing_status || '—'}
                </span>
              </div>
              <div className="agent-kv"><span>Days Listed</span><strong>{execution.master_list_updates.days_listed ?? '—'}</strong></div>
              <div className="agent-kv"><span>Leads Count</span><strong>{execution.master_list_updates.leads_count ?? '—'}</strong></div>
              <div className="agent-kv"><span>Next Action</span><strong>{execution.master_list_updates.next_action || '—'}</strong></div>
            </div>
          )}

          {/* ── Execution summary ── */}
          {execution && (
            <div className="agent-output-card">
              <h3>Execution Summary</h3>
              <div className="agent-kv"><span>Timeline</span><strong>{execution.timeline || '—'}</strong></div>
              <div className="agent-kv"><span>Units to Clear</span><strong>{execution.estimated_units_to_clear ?? '—'}</strong></div>
              <div className="agent-kv">
                <span>Escalation</span>
                <span className={`agent-badge ${execution.escalation_trigger === 'None' ? 'agent-badge--green' : 'agent-badge--orange'}`}>
                  {execution.escalation_trigger || '—'}
                </span>
              </div>
              {execution.learning_db_event && (
                <div className="agent-kv"><span>Event Logged</span><strong>{execution.learning_db_event.event_type} → {execution.learning_db_event.marketplace}</strong></div>
              )}
            </div>
          )}
        </div>
      ) : (
        <div className="agent-empty">Enter an SKU and click Generate Execution to see the full plan.</div>
      )}
    </div>
  );
};

export default ExecutionPage;
