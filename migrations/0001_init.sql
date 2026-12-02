-- Class Display System / CO-001 baseline DDL
-- Target: Cloudflare D1 (SQLite dialect)
-- Rule: D1 is the schema source of truth. Cross-table consistency is enforced by the Worker,
--       not by foreign-key constraints. All timestamps are Unix seconds unless stated.

BEGIN TRANSACTION;

CREATE TABLE schema_meta (
    key   TEXT PRIMARY KEY,
    value TEXT NOT NULL
);

INSERT INTO schema_meta (key, value) VALUES
    ('baseline', 'V3.0 / prototype 2ec48be / CO-001'),
    ('migration', '0001_init'),
    ('created_at', strftime('%s', 'now'));

-- 1. Identity and account lifecycle
CREATE TABLE users (
    username            TEXT PRIMARY KEY,
    password_algo       TEXT NOT NULL DEFAULT 'pbkdf2-sha256',
    password_salt       TEXT NOT NULL,
    password_hash       TEXT NOT NULL,
    role                TEXT NOT NULL DEFAULT 'teacher' CHECK (role IN ('teacher', 'admin')),
    status              TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'disabled')),
    display_name        TEXT,
    created_at          INTEGER NOT NULL DEFAULT (strftime('%s', 'now')),
    updated_at          INTEGER NOT NULL DEFAULT (strftime('%s', 'now')),
    last_login_at       INTEGER,
    failed_login_count  INTEGER NOT NULL DEFAULT 0,
    locked_until        INTEGER
);
CREATE INDEX idx_users_role_status ON users(role, status);

CREATE TABLE refresh_tokens (
    token_hash   TEXT PRIMARY KEY,
    user_id      TEXT NOT NULL,
    created_at   INTEGER NOT NULL DEFAULT (strftime('%s', 'now')),
    expires_at   INTEGER NOT NULL,
    revoked_at   INTEGER,
    replaced_by  TEXT
);
CREATE INDEX idx_refresh_tokens_user_expires ON refresh_tokens(user_id, expires_at);

-- 2. Devices, control codes, bindings and takeover requests
CREATE TABLE devices (
    device_id      TEXT PRIMARY KEY,
    token_hash     TEXT NOT NULL UNIQUE,
    fingerprint    TEXT,
    client_type    TEXT,
    device_name    TEXT,
    created_at     INTEGER NOT NULL DEFAULT (strftime('%s', 'now')),
    last_seen_at   INTEGER
);
CREATE INDEX idx_devices_fingerprint ON devices(fingerprint);
CREATE INDEX idx_devices_last_seen ON devices(last_seen_at);

CREATE TABLE control_codes (
    user_id     TEXT PRIMARY KEY,
    code_hash   TEXT NOT NULL UNIQUE,
    created_at  INTEGER NOT NULL DEFAULT (strftime('%s', 'now')),
    rotated_at  INTEGER
);

CREATE TABLE device_bindings (
    device_id   TEXT PRIMARY KEY,
    user_id     TEXT NOT NULL,
    bound_at    INTEGER NOT NULL DEFAULT (strftime('%s', 'now')),
    revoked_at  INTEGER,
    updated_at  INTEGER NOT NULL DEFAULT (strftime('%s', 'now'))
);
CREATE INDEX idx_bindings_user_active ON device_bindings(user_id) WHERE revoked_at IS NULL;

CREATE TABLE device_bind_requests (
    request_id   TEXT PRIMARY KEY,
    device_id    TEXT NOT NULL,
    user_id      TEXT NOT NULL,
    requested_at INTEGER NOT NULL DEFAULT (strftime('%s', 'now')),
    expires_at   INTEGER NOT NULL,
    status       TEXT NOT NULL DEFAULT 'pending'
                 CHECK (status IN ('pending', 'approved', 'denied', 'expired')),
    decided_at   INTEGER,
    decided_by   TEXT,
    ip           TEXT,
    ua           TEXT
);
CREATE INDEX idx_bind_requests_user_status_expires
    ON device_bind_requests(user_id, status, expires_at);
CREATE UNIQUE INDEX idx_bind_requests_one_pending
    ON device_bind_requests(device_id) WHERE status = 'pending';

CREATE TABLE device_bind_events (
    event_id    INTEGER PRIMARY KEY AUTOINCREMENT,
    user_id     TEXT,
    device_id   TEXT NOT NULL,
    kind        TEXT NOT NULL
                CHECK (kind IN ('request', 'approve', 'deny', 'expire', 'release', 'kick', 'rotate', 'rebind')),
    detail_json TEXT NOT NULL DEFAULT '{}',
    ip          TEXT,
    ua          TEXT,
    created_at  INTEGER NOT NULL DEFAULT (strftime('%s', 'now'))
);
CREATE INDEX idx_bind_events_user_created ON device_bind_events(user_id, created_at DESC);

CREATE TABLE device_presence (
    device_id         TEXT PRIMARY KEY,
    user_id           TEXT,
    online            INTEGER NOT NULL DEFAULT 0 CHECK (online IN (0, 1)),
    broker_session_id TEXT,
    last_seen_at      INTEGER,
    updated_at        INTEGER NOT NULL DEFAULT (strftime('%s', 'now'))
);
CREATE INDEX idx_device_presence_user_online ON device_presence(user_id, online, last_seen_at);

-- 3. Scene snapshot, styles, preselections and playback compatibility
CREATE TABLE scene_snapshot (
    user_id               TEXT PRIMARY KEY,
    scene                 TEXT NOT NULL DEFAULT 'standby'
                          CHECK (scene IN ('standby', 'music', 'article', 'cast')),
    payload_json          TEXT NOT NULL DEFAULT '{}',
    version               INTEGER NOT NULL DEFAULT 1,
    controller_session_id TEXT,
    controller_online     INTEGER NOT NULL DEFAULT 0 CHECK (controller_online IN (0, 1)),
    updated_at            INTEGER NOT NULL DEFAULT (strftime('%s', 'now'))
);

CREATE TABLE scene_styles (
    user_id       TEXT NOT NULL,
    scene         TEXT NOT NULL CHECK (scene IN ('standby', 'music', 'article', 'cast')),
    style_json    TEXT NOT NULL DEFAULT '{}',
    style_version INTEGER NOT NULL DEFAULT 1,
    updated_at    INTEGER NOT NULL DEFAULT (strftime('%s', 'now')),
    PRIMARY KEY (user_id, scene)
);

CREATE TABLE preselections (
    user_id      TEXT NOT NULL,
    scene        TEXT NOT NULL CHECK (scene IN ('music', 'article', 'cast')),
    item_id      TEXT NOT NULL,
    item_type    TEXT NOT NULL,
    payload_json TEXT NOT NULL DEFAULT '{}',
    sort_order   INTEGER NOT NULL DEFAULT 0,
    created_at   INTEGER NOT NULL DEFAULT (strftime('%s', 'now')),
    updated_at   INTEGER NOT NULL DEFAULT (strftime('%s', 'now')),
    PRIMARY KEY (user_id, scene, item_id)
);
CREATE INDEX idx_preselections_user_scene_sort ON preselections(user_id, scene, sort_order);

CREATE TABLE playback_state (
    id             INTEGER PRIMARY KEY CHECK (id = 1),
    current_item   TEXT,
    current_type   TEXT NOT NULL DEFAULT 'standby'
                   CHECK (current_type IN ('music', 'article', 'cast', 'standby')),
    playback_time  INTEGER NOT NULL DEFAULT 0,
    volume         INTEGER NOT NULL DEFAULT 50 CHECK (volume BETWEEN 0 AND 100),
    is_playing     INTEGER NOT NULL DEFAULT 0 CHECK (is_playing IN (0, 1)),
    device_id      TEXT,
    updated_at     INTEGER NOT NULL DEFAULT (strftime('%s', 'now'))
);
INSERT INTO playback_state (id) VALUES (1);

CREATE TABLE audio_leases (
    user_id    TEXT PRIMARY KEY,
    device_id  TEXT NOT NULL,
    expires_at INTEGER NOT NULL,
    updated_at INTEGER NOT NULL DEFAULT (strftime('%s', 'now'))
);

-- 4. Bible content imported from worship.sqlite3
CREATE TABLE books (
    id               INTEGER PRIMARY KEY AUTOINCREMENT,
    volume_sn        INTEGER NOT NULL UNIQUE,
    source_volume_id INTEGER NOT NULL UNIQUE,
    kind_sn          INTEGER NOT NULL,
    chapter_total    INTEGER NOT NULL CHECK (chapter_total > 0),
    testament_sn     INTEGER NOT NULL CHECK (testament_sn IN (0, 1)),
    pinyin           TEXT NOT NULL,
    pinyin_short     TEXT NOT NULL,
    name             TEXT NOT NULL,
    name_short       TEXT NOT NULL,
    created_at       INTEGER NOT NULL DEFAULT (strftime('%s', 'now')),
    updated_at       INTEGER NOT NULL DEFAULT (strftime('%s', 'now'))
);
CREATE INDEX idx_books_pinyin_short ON books(pinyin_short);
CREATE INDEX idx_books_name_short ON books(name_short);

CREATE TABLE verses (
    id         INTEGER PRIMARY KEY AUTOINCREMENT,
    book_id    INTEGER NOT NULL,
    chapter_sn INTEGER NOT NULL CHECK (chapter_sn > 0),
    verse_sn   INTEGER NOT NULL CHECK (verse_sn > 0),
    verse_txt  TEXT NOT NULL,
    is_empty   INTEGER NOT NULL DEFAULT 0 CHECK (is_empty IN (0, 1)),
    source_id  INTEGER UNIQUE,
    created_at INTEGER NOT NULL DEFAULT (strftime('%s', 'now')),
    UNIQUE (book_id, chapter_sn, verse_sn)
);
CREATE INDEX idx_verses_lookup ON verses(book_id, chapter_sn, verse_sn);

-- 5. Music library and playlists
CREATE TABLE music_categories (
    id         INTEGER PRIMARY KEY,
    name       TEXT NOT NULL,
    is_upper   INTEGER NOT NULL DEFAULT 1 CHECK (is_upper IN (0, 1)),
    star_order INTEGER NOT NULL DEFAULT 0
);

CREATE TABLE music_items (
    id                  TEXT PRIMARY KEY,
    source_id           TEXT UNIQUE,
    title               TEXT NOT NULL,
    full_title          TEXT,
    praise_no           TEXT,
    praise_book         TEXT,
    shiji_index         INTEGER,
    xuhao               INTEGER,
    years               TEXT,
    category_id         TEXT,
    pinyin              TEXT,
    lyric               TEXT NOT NULL DEFAULT '',
    lrc                 TEXT,
    lyric_override      TEXT,
    lyric_timing        TEXT,
    timing_updated_at   INTEGER,
    timing_updated_by   TEXT,
    audio_key           TEXT,
    audio_urls          TEXT,
    audio_url           TEXT,
    accompaniment_url   TEXT,
    cover_url           TEXT,
    isad                INTEGER NOT NULL DEFAULT 0 CHECK (isad IN (0, 1)),
    source_state        TEXT NOT NULL DEFAULT 'active'
                        CHECK (source_state IN ('active', 'stale', 'delisted')),
    delisted_at         INTEGER,
    delisted_by         TEXT,
    created_by          TEXT,
    created_at          INTEGER NOT NULL DEFAULT (strftime('%s', 'now')),
    updated_at          INTEGER NOT NULL DEFAULT (strftime('%s', 'now'))
);
CREATE INDEX idx_music_source_state ON music_items(source_state);
CREATE INDEX idx_music_title ON music_items(title);
CREATE INDEX idx_music_pinyin ON music_items(pinyin);
CREATE INDEX idx_music_updated ON music_items(updated_at DESC);

CREATE TABLE playlists (
    id         INTEGER PRIMARY KEY AUTOINCREMENT,
    user_id    TEXT NOT NULL,
    name       TEXT NOT NULL,
    created_at INTEGER NOT NULL DEFAULT (strftime('%s', 'now')),
    updated_at INTEGER NOT NULL DEFAULT (strftime('%s', 'now'))
);
CREATE INDEX idx_playlists_user ON playlists(user_id, updated_at DESC);

CREATE TABLE playlist_items (
    playlist_id INTEGER NOT NULL,
    music_id    TEXT NOT NULL,
    position    INTEGER NOT NULL DEFAULT 0,
    created_at  INTEGER NOT NULL DEFAULT (strftime('%s', 'now')),
    PRIMARY KEY (playlist_id, music_id)
);
CREATE INDEX idx_playlist_items_position ON playlist_items(playlist_id, position);

-- 6. Standby backgrounds and cast assets
CREATE TABLE standby_assets (
    id         TEXT PRIMARY KEY,
    user_id    TEXT NOT NULL,
    r2_key     TEXT NOT NULL UNIQUE,
    bytes      INTEGER NOT NULL,
    width      INTEGER,
    height     INTEGER,
    mime       TEXT,
    created_at INTEGER NOT NULL DEFAULT (strftime('%s', 'now')),
    deleted_at INTEGER
);
CREATE INDEX idx_standby_user_created ON standby_assets(user_id, created_at DESC);
CREATE INDEX idx_standby_deleted ON standby_assets(deleted_at);

CREATE TABLE cast_assets (
    id            TEXT PRIMARY KEY,
    user_id       TEXT NOT NULL,
    r2_key        TEXT NOT NULL UNIQUE,
    content_kind  TEXT NOT NULL CHECK (content_kind IN ('image', 'pdf')),
    mime          TEXT,
    bytes         INTEGER,
    created_at    INTEGER NOT NULL DEFAULT (strftime('%s', 'now')),
    deleted_at    INTEGER
);
CREATE INDEX idx_cast_assets_user_created ON cast_assets(user_id, created_at DESC);

CREATE TABLE cast_undo (
    cast_id              TEXT PRIMARY KEY,
    user_id              TEXT NOT NULL,
    device_id            TEXT NOT NULL,
    previous_scene       TEXT NOT NULL CHECK (previous_scene IN ('standby', 'music', 'article', 'cast')),
    previous_payload_json TEXT NOT NULL DEFAULT '{}',
    expires_at           INTEGER NOT NULL,
    used_at              INTEGER,
    created_at           INTEGER NOT NULL DEFAULT (strftime('%s', 'now'))
);
CREATE INDEX idx_cast_undo_expires ON cast_undo(expires_at);

-- 7. Reliability, security, audit and import traceability
CREATE TABLE outbox_events (
    id           TEXT PRIMARY KEY,
    aggregate    TEXT NOT NULL,
    aggregate_id TEXT NOT NULL,
    event_type   TEXT NOT NULL,
    payload_json TEXT NOT NULL DEFAULT '{}',
    dedupe_key   TEXT NOT NULL UNIQUE,
    state        TEXT NOT NULL DEFAULT 'pending'
                 CHECK (state IN ('pending', 'in_flight', 'done', 'dead')),
    attempts     INTEGER NOT NULL DEFAULT 0,
    next_at      INTEGER NOT NULL DEFAULT (strftime('%s', 'now')),
    last_error   TEXT,
    created_at   INTEGER NOT NULL DEFAULT (strftime('%s', 'now')),
    updated_at   INTEGER NOT NULL DEFAULT (strftime('%s', 'now'))
);
CREATE INDEX idx_outbox_state_next ON outbox_events(state, next_at);

CREATE TABLE audit_log (
    id          INTEGER PRIMARY KEY AUTOINCREMENT,
    user_id     TEXT,
    actor_type  TEXT NOT NULL DEFAULT 'user'
                CHECK (actor_type IN ('user', 'device', 'worker', 'system')),
    action      TEXT NOT NULL,
    target_type TEXT,
    target_id   TEXT,
    detail_json TEXT NOT NULL DEFAULT '{}',
    ip          TEXT,
    ua          TEXT,
    created_at  INTEGER NOT NULL DEFAULT (strftime('%s', 'now'))
);
CREATE INDEX idx_audit_user_action_created ON audit_log(user_id, action, created_at DESC);

CREATE TABLE security_counters (
    scope        TEXT NOT NULL,
    subject      TEXT NOT NULL,
    window_start INTEGER NOT NULL,
    fail_count   INTEGER NOT NULL DEFAULT 0,
    lock_until   INTEGER,
    updated_at   INTEGER NOT NULL DEFAULT (strftime('%s', 'now')),
    PRIMARY KEY (scope, subject, window_start)
);
CREATE INDEX idx_security_counters_scope_subject ON security_counters(scope, subject, window_start);

CREATE TABLE signing_keys (
    kid                    TEXT PRIMARY KEY,
    algorithm              TEXT NOT NULL DEFAULT 'Ed25519',
    public_key             TEXT NOT NULL,
    private_key_secret_name TEXT NOT NULL,
    active                 INTEGER NOT NULL DEFAULT 1 CHECK (active IN (0, 1)),
    created_at             INTEGER NOT NULL DEFAULT (strftime('%s', 'now')),
    rotated_at             INTEGER
);

CREATE TABLE import_issues (
    dataset     TEXT NOT NULL,
    source_id   TEXT NOT NULL,
    issue_code  TEXT NOT NULL,
    detail_json TEXT NOT NULL DEFAULT '{}',
    status      TEXT NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'resolved', 'ignored')),
    created_at  INTEGER NOT NULL DEFAULT (strftime('%s', 'now')),
    resolved_at INTEGER,
    PRIMARY KEY (dataset, source_id, issue_code)
);
CREATE INDEX idx_import_issues_dataset_status ON import_issues(dataset, status);

COMMIT;
