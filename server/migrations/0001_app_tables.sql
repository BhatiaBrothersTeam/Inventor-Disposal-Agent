-- Application-managed tables: users, auth/permissions, and the agent/audit trail.
-- Extracted verbatim from the inline CREATE TABLE blocks that used to live in
-- main.py (_CREATE_TABLES_SQL) and agent_hub.py (CREATE_TABLES_SQL). Idempotent.

CREATE TABLE IF NOT EXISTS conversation_logs (
    id             SERIAL PRIMARY KEY,
    role           VARCHAR(20)  NOT NULL,
    content        TEXT,
    agent_response JSONB,
    created_at     TIMESTAMP DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS sku_classification (
    id             SERIAL PRIMARY KEY,
    sku            VARCHAR(200),
    item_name      TEXT,
    classification VARCHAR(50),
    priority_score NUMERIC,
    age_bucket     VARCHAR(50),
    classified_at  TIMESTAMP DEFAULT NOW(),
    metadata       JSONB
);

CREATE TABLE IF NOT EXISTS sku_strategy (
    id                  SERIAL PRIMARY KEY,
    sku                 VARCHAR(200),
    item_name           TEXT,
    strategy            VARCHAR(100),
    discount_band       VARCHAR(100),
    urgency             VARCHAR(50),
    escalation          VARCHAR(100),
    expected_recovery   NUMERIC,
    marketplaces        JSONB,
    action_steps        JSONB,
    reasoning           TEXT,
    full_output         JSONB,
    created_at          TIMESTAMP DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS users (
    id             SERIAL PRIMARY KEY,
    name           VARCHAR(120) NOT NULL,
    phone          VARCHAR(40),
    email          VARCHAR(255) NOT NULL UNIQUE,
    designation    VARCHAR(120) NOT NULL DEFAULT 'Operator',
    company_name   VARCHAR(160) NOT NULL DEFAULT '',
    profile_preferences JSONB NOT NULL DEFAULT '{}'::jsonb,
    role           VARCHAR(40) NOT NULL DEFAULT 'user',
    password_hash  TEXT NOT NULL,
    is_active      BOOLEAN NOT NULL DEFAULT TRUE,
    created_at     TIMESTAMP DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS user_permissions (
    id             SERIAL PRIMARY KEY,
    user_id        INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    module_name    VARCHAR(80) NOT NULL,
    can_view       BOOLEAN NOT NULL DEFAULT FALSE,
    can_add        BOOLEAN NOT NULL DEFAULT FALSE,
    can_edit       BOOLEAN NOT NULL DEFAULT FALSE,
    can_delete     BOOLEAN NOT NULL DEFAULT FALSE,
    can_export     BOOLEAN NOT NULL DEFAULT FALSE,
    can_approve    BOOLEAN NOT NULL DEFAULT FALSE,
    created_at     TIMESTAMP DEFAULT NOW(),
    updated_at     TIMESTAMP DEFAULT NOW(),
    UNIQUE(user_id, module_name)
);

CREATE TABLE IF NOT EXISTS system_settings (
    key            VARCHAR(120) PRIMARY KEY,
    value          JSONB NOT NULL,
    updated_by     INTEGER REFERENCES users(id) ON DELETE SET NULL,
    updated_at     TIMESTAMP DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS activity_logs (
    id             SERIAL PRIMARY KEY,
    action         VARCHAR(120) NOT NULL,
    actor_user_id  INTEGER REFERENCES users(id) ON DELETE SET NULL,
    target_type    VARCHAR(80) NOT NULL,
    target_id      VARCHAR(120),
    details        JSONB,
    created_at     TIMESTAMP DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS classification_upload_batches (
    id                 SERIAL PRIMARY KEY,
    file_name          VARCHAR(255) NOT NULL,
    uploaded_by        INTEGER REFERENCES users(id) ON DELETE SET NULL,
    total_records      INTEGER NOT NULL DEFAULT 0,
    processed_records  INTEGER NOT NULL DEFAULT 0,
    failed_records     INTEGER NOT NULL DEFAULT 0,
    status             VARCHAR(40) NOT NULL DEFAULT 'processing',
    started_at         TIMESTAMP DEFAULT NOW(),
    completed_at       TIMESTAMP,
    metadata           JSONB,
    created_at         TIMESTAMP DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS classification_upload_items (
    id                 SERIAL PRIMARY KEY,
    batch_id           INTEGER NOT NULL REFERENCES classification_upload_batches(id) ON DELETE CASCADE,
    row_number         INTEGER NOT NULL,
    sku                VARCHAR(200),
    item_name          TEXT,
    upload_row         JSONB,
    classification     JSONB,
    status             VARCHAR(40) NOT NULL,
    error_message      TEXT,
    created_at         TIMESTAMP DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS classification_agent_memory (
    id                 SERIAL PRIMARY KEY,
    agent_name         VARCHAR(120) NOT NULL DEFAULT 'classification_agent',
    memory_key         VARCHAR(255),
    sku                VARCHAR(200),
    batch_id           INTEGER REFERENCES classification_upload_batches(id) ON DELETE SET NULL,
    input_payload      JSONB,
    output_payload     JSONB,
    decision_summary   TEXT,
    created_at         TIMESTAMP DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS agent_upload_batches (
    id                 SERIAL PRIMARY KEY,
    agent_name         VARCHAR(80) NOT NULL,
    file_name          VARCHAR(255) NOT NULL,
    uploaded_by        INTEGER REFERENCES users(id) ON DELETE SET NULL,
    total_records      INTEGER NOT NULL DEFAULT 0,
    processed_records  INTEGER NOT NULL DEFAULT 0,
    failed_records     INTEGER NOT NULL DEFAULT 0,
    status             VARCHAR(40) NOT NULL DEFAULT 'processing',
    file_details       JSONB,
    summary            JSONB,
    started_at         TIMESTAMP DEFAULT NOW(),
    completed_at       TIMESTAMP,
    created_at         TIMESTAMP DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS agent_upload_items (
    id                 SERIAL PRIMARY KEY,
    batch_id           INTEGER NOT NULL REFERENCES agent_upload_batches(id) ON DELETE CASCADE,
    row_number         INTEGER NOT NULL,
    sku                VARCHAR(200),
    item_name          TEXT,
    input_payload      JSONB,
    output_payload     JSONB,
    recommendation     TEXT,
    status             VARCHAR(40) NOT NULL,
    error_message      TEXT,
    processed_at       TIMESTAMP DEFAULT NOW(),
    created_at         TIMESTAMP DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS agent_memory (
    id                 SERIAL PRIMARY KEY,
    agent_name         VARCHAR(80) NOT NULL,
    memory_key         VARCHAR(255),
    sku                VARCHAR(200),
    batch_id           INTEGER REFERENCES agent_upload_batches(id) ON DELETE SET NULL,
    row_number         INTEGER,
    input_payload      JSONB,
    output_payload     JSONB,
    decision_summary   TEXT,
    created_at         TIMESTAMP DEFAULT NOW()
);

ALTER TABLE users ADD COLUMN IF NOT EXISTS phone VARCHAR(40);
ALTER TABLE users ADD COLUMN IF NOT EXISTS designation VARCHAR(120) NOT NULL DEFAULT 'Operator';
ALTER TABLE users ADD COLUMN IF NOT EXISTS company_name VARCHAR(160) NOT NULL DEFAULT '';
ALTER TABLE users ADD COLUMN IF NOT EXISTS profile_preferences JSONB NOT NULL DEFAULT '{}'::jsonb;
ALTER TABLE users ADD COLUMN IF NOT EXISTS role VARCHAR(40) NOT NULL DEFAULT 'user';
ALTER TABLE users ADD COLUMN IF NOT EXISTS is_active BOOLEAN NOT NULL DEFAULT TRUE;
ALTER TABLE users ADD COLUMN IF NOT EXISTS updated_at TIMESTAMP DEFAULT NOW();
ALTER TABLE users ADD COLUMN IF NOT EXISTS divisions JSONB NOT NULL DEFAULT '[]'::jsonb;

CREATE INDEX IF NOT EXISTS idx_user_permissions_user_id ON user_permissions(user_id);
CREATE INDEX IF NOT EXISTS idx_activity_logs_created_at ON activity_logs(created_at DESC);
CREATE INDEX IF NOT EXISTS idx_classification_upload_batches_created_at ON classification_upload_batches(created_at DESC);
CREATE INDEX IF NOT EXISTS idx_classification_upload_items_batch_id ON classification_upload_items(batch_id);
CREATE INDEX IF NOT EXISTS idx_classification_agent_memory_batch_id ON classification_agent_memory(batch_id);
CREATE INDEX IF NOT EXISTS idx_classification_agent_memory_sku ON classification_agent_memory(sku);
CREATE INDEX IF NOT EXISTS idx_agent_upload_batches_agent_created ON agent_upload_batches(agent_name, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_agent_upload_items_batch_id ON agent_upload_items(batch_id);
CREATE INDEX IF NOT EXISTS idx_agent_memory_agent_created ON agent_memory(agent_name, created_at DESC);

CREATE TABLE IF NOT EXISTS agent_reports (
    id              SERIAL PRIMARY KEY,
    report_name     VARCHAR(255) NOT NULL,
    agent_key       VARCHAR(80)  NOT NULL,
    agent_name      VARCHAR(160) NOT NULL,
    division        VARCHAR(160) NOT NULL DEFAULT 'All Divisions',
    user_id         INTEGER REFERENCES users(id) ON DELETE SET NULL,
    user_name       VARCHAR(160) NOT NULL DEFAULT '',
    report_type     VARCHAR(120) NOT NULL DEFAULT 'Agent Output',
    file_format     VARCHAR(20)  NOT NULL DEFAULT 'XLSX',
    file_size_bytes BIGINT       NOT NULL DEFAULT 0,
    file_location   TEXT         NOT NULL DEFAULT '',
    status          VARCHAR(40)  NOT NULL DEFAULT 'Completed',
    row_count       INTEGER      NOT NULL DEFAULT 0,
    payload         JSONB,
    metadata        JSONB,
    generated_at    TIMESTAMP DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS agent_activity_log (
    id            SERIAL PRIMARY KEY,
    agent_key     VARCHAR(80)  NOT NULL,
    agent_name    VARCHAR(160) NOT NULL,
    division      VARCHAR(160) NOT NULL DEFAULT 'All Divisions',
    user_id       INTEGER REFERENCES users(id) ON DELETE SET NULL,
    user_name     VARCHAR(160) NOT NULL DEFAULT '',
    action        VARCHAR(200) NOT NULL,
    status        VARCHAR(40)  NOT NULL DEFAULT 'Completed',
    related_type  VARCHAR(80),
    related_id    VARCHAR(200),
    report_id     INTEGER REFERENCES agent_reports(id) ON DELETE SET NULL,
    details       JSONB,
    created_at    TIMESTAMP DEFAULT NOW()
);

ALTER TABLE agent_upload_batches ADD COLUMN IF NOT EXISTS division VARCHAR(160) NOT NULL DEFAULT 'All Divisions';
ALTER TABLE agent_memory ADD COLUMN IF NOT EXISTS division VARCHAR(160) NOT NULL DEFAULT 'All Divisions';

CREATE INDEX IF NOT EXISTS idx_agent_reports_generated_at ON agent_reports(generated_at DESC);
CREATE INDEX IF NOT EXISTS idx_agent_reports_division ON agent_reports(division);
CREATE INDEX IF NOT EXISTS idx_agent_reports_agent_key ON agent_reports(agent_key);
CREATE INDEX IF NOT EXISTS idx_agent_activity_created_at ON agent_activity_log(created_at DESC);
CREATE INDEX IF NOT EXISTS idx_agent_activity_division ON agent_activity_log(division);
CREATE INDEX IF NOT EXISTS idx_agent_activity_agent_key ON agent_activity_log(agent_key);
