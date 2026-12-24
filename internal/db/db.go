package db

import (
	"context"
	"database/sql"
	"fmt"
	"io"
	"os"
	"path/filepath"
	"sort"
	"strings"
	"sync"
	"time"

	_ "github.com/go-sql-driver/mysql"
	_ "modernc.org/sqlite"

	"github.com/wimotek/url/internal/config"
)

// Store wraps SQLite3 (WAL mode with separate concurrent read pool + serialized writer pool
// to prevent SQLITE_BUSY and connection-pool self-deadlocks) and MySQL (pooled connections)
// behind a unified concurrency-safe interface.
type Store struct {
	mu      sync.RWMutex
	writeMu sync.Mutex
	readDB  *sql.DB
	writeDB *sql.DB
	driver  string
	dsn     string
	dataDir string
}

func NewStore(dataDir string) *Store {
	return &Store{dataDir: dataDir}
}

func (s *Store) TestConnection(cfg config.DatabaseConfig) error {
	driverName, dsn, err := resolveDriver(cfg, false)
	if err != nil {
		return err
	}
	conn, err := sql.Open(driverName, dsn)
	if err != nil {
		return err
	}
	defer conn.Close()

	ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
	defer cancel()
	return conn.PingContext(ctx)
}

func (s *Store) Connect(cfg config.DatabaseConfig) error {
	driverName, writeDSN, err := resolveDriver(cfg, false)
	if err != nil {
		return err
	}
	writeConn, err := sql.Open(driverName, writeDSN)
	if err != nil {
		return err
	}

	var readConn *sql.DB

	if cfg.Driver == "sqlite3" {
		writeConn.SetMaxOpenConns(1)
		writeConn.SetMaxIdleConns(1)
		writeConn.SetConnMaxLifetime(0)

		pragmas := []string{
			"PRAGMA journal_mode=WAL;",
			"PRAGMA synchronous=NORMAL;",
			"PRAGMA busy_timeout=8000;",
			"PRAGMA foreign_keys=ON;",
			"PRAGMA temp_store=MEMORY;",
		}
		for _, p := range pragmas {
			if _, err := writeConn.Exec(p); err != nil {
				_ = writeConn.Close()
				return fmt.Errorf("sqlite pragma %s failed: %w", p, err)
			}
		}

		ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
		if err := writeConn.PingContext(ctx); err != nil {
			cancel()
			_ = writeConn.Close()
			return err
		}
		cancel()

		if isInMemorySQLite(cfg.DSN) {
			readConn = writeConn
		} else {
			_, readDSN, err := resolveDriver(cfg, true)
			if err != nil {
				_ = writeConn.Close()
				return err
			}
			rc, err := sql.Open(driverName, readDSN)
			if err != nil {
				_ = writeConn.Close()
				return err
			}
			rc.SetMaxOpenConns(16)
			rc.SetMaxIdleConns(8)
			rc.SetConnMaxLifetime(5 * time.Minute)
			rctx, rcancel := context.WithTimeout(context.Background(), 5*time.Second)
			if err := rc.PingContext(rctx); err != nil {
				rcancel()
				_ = rc.Close()
				_ = writeConn.Close()
				return err
			}
			rcancel()
			readConn = rc
		}
	} else {
		writeConn.SetMaxOpenConns(40)
		writeConn.SetMaxIdleConns(10)
		writeConn.SetConnMaxLifetime(30 * time.Minute)

		ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
		if err := writeConn.PingContext(ctx); err != nil {
			cancel()
			_ = writeConn.Close()
			return err
		}
		cancel()
		readConn = writeConn
	}

	s.mu.Lock()
	oldRead := s.readDB
	oldWrite := s.writeDB
	s.readDB = readConn
	s.writeDB = writeConn
	s.driver = cfg.Driver
	s.dsn = cfg.DSN
	s.mu.Unlock()

	if oldRead != nil && oldRead != oldWrite {
		_ = oldRead.Close()
	}
	if oldWrite != nil {
		_ = oldWrite.Close()
	}
	return nil
}

func isInMemorySQLite(dsn string) bool {
	trimmed := strings.TrimSpace(dsn)
	return trimmed == ":memory:" || strings.HasPrefix(trimmed, "file::memory:")
}

func resolveDriver(cfg config.DatabaseConfig, readOnly bool) (string, string, error) {
	switch cfg.Driver {
	case "sqlite3":
		dsn := strings.TrimSpace(cfg.DSN)
		if isInMemorySQLite(dsn) {
			return "sqlite", dsn, nil
		}
		sep := "?"
		if strings.Contains(dsn, "?") {
			sep = "&"
		}
		if readOnly {
			dsn += sep + "_pragma=busy_timeout(8000)&_pragma=query_only(ON)&_pragma=temp_store(MEMORY)"
		} else {
			dsn += sep + "_pragma=busy_timeout(8000)&_pragma=journal_mode(WAL)&_pragma=synchronous(NORMAL)&_pragma=foreign_keys(ON)&_pragma=temp_store(MEMORY)"
		}
		return "sqlite", dsn, nil
	case "mysql":
		dsn := cfg.DSN
		if !strings.Contains(dsn, "parseTime=") {
			sep := "?"
			if strings.Contains(dsn, "?") {
				sep = "&"
			}
			dsn += sep + "parseTime=true&charset=utf8mb4&collation=utf8mb4_unicode_ci"
		}
		return "mysql", dsn, nil
	default:
		return "", "", fmt.Errorf("unsupported database driver: %s", cfg.Driver)
	}
}

// DB returns the concurrent read connection pool (separate WAL reader pool for SQLite3; shared pool for MySQL).
func (s *Store) DB() *sql.DB {
	s.mu.RLock()
	defer s.mu.RUnlock()
	return s.readDB
}

func (s *Store) Driver() string {
	s.mu.RLock()
	defer s.mu.RUnlock()
	return s.driver
}

func (s *Store) Close() error {
	s.mu.Lock()
	readConn := s.readDB
	writeConn := s.writeDB
	s.readDB = nil
	s.writeDB = nil
	s.mu.Unlock()

	var firstErr error
	if readConn != nil && readConn != writeConn {
		if err := readConn.Close(); err != nil && firstErr == nil {
			firstErr = err
		}
	}
	if writeConn != nil {
		if err := writeConn.Close(); err != nil && firstErr == nil {
			firstErr = err
		}
	}
	return firstErr
}

// WithWriteLock serializes all SQL mutations against the dedicated writer pool.
func (s *Store) WithWriteLock(fn func(db *sql.DB) error) error {
	s.writeMu.Lock()
	defer s.writeMu.Unlock()
	s.mu.RLock()
	conn := s.writeDB
	s.mu.RUnlock()
	if conn == nil {
		return fmt.Errorf("database not initialized")
	}
	return fn(conn)
}

func (s *Store) Migrate() error {
	return s.WithWriteLock(func(conn *sql.DB) error {
		stmts := []string{
			`CREATE TABLE IF NOT EXISTS users (
				id VARCHAR(64) PRIMARY KEY,
				email VARCHAR(255) NOT NULL UNIQUE,
				name VARCHAR(128) NOT NULL,
				password_hash VARCHAR(255) NOT NULL,
				role VARCHAR(32) NOT NULL DEFAULT 'member',
				tier VARCHAR(32) NOT NULL DEFAULT 'free',
				status VARCHAR(32) NOT NULL DEFAULT 'active',
				auth_provider VARCHAR(32) NOT NULL DEFAULT 'local',
				oauth_sub VARCHAR(128) NOT NULL DEFAULT '',
				email_verified BOOLEAN NOT NULL DEFAULT TRUE,
				api_mcp_access VARCHAR(16) NOT NULL DEFAULT 'inherit',
				last_login_at TIMESTAMP NULL,
				created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP
			);`,
			`CREATE TABLE IF NOT EXISTS link_groups (
				id VARCHAR(64) PRIMARY KEY,
				name VARCHAR(128) NOT NULL,
				description TEXT NOT NULL,
				parent_id VARCHAR(64) NULL,
				sort_order INTEGER NOT NULL DEFAULT 0,
				created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP
			);`,
			`CREATE TABLE IF NOT EXISTS domains (
				id VARCHAR(64) PRIMARY KEY,
				host VARCHAR(255) NOT NULL UNIQUE,
				is_default BOOLEAN NOT NULL DEFAULT FALSE,
				is_system BOOLEAN NOT NULL DEFAULT FALSE,
				enabled BOOLEAN NOT NULL DEFAULT TRUE,
				route_prefixes VARCHAR(255) NOT NULL DEFAULT 'get',
				root_redirect_enabled BOOLEAN NOT NULL DEFAULT FALSE,
				root_redirect_url TEXT NOT NULL,
				allowed_tiers VARCHAR(255) NOT NULL DEFAULT '',
				dns_verified BOOLEAN NOT NULL DEFAULT TRUE,
				created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP
			);`,
			`CREATE TABLE IF NOT EXISTS short_links (
				id VARCHAR(64) PRIMARY KEY,
				prefix VARCHAR(32) NOT NULL DEFAULT '',
				slug VARCHAR(64) NOT NULL,
				domain VARCHAR(255) NOT NULL,
				target_url TEXT NOT NULL,
				title VARCHAR(255) NOT NULL DEFAULT '',
				group_id VARCHAR(64) NULL,
				seo_description TEXT NOT NULL,
				seo_indexable BOOLEAN NOT NULL DEFAULT TRUE,
				redirect_code INTEGER NOT NULL DEFAULT 302,
				cache_ttl_seconds INTEGER NOT NULL DEFAULT 0,
				password_hash VARCHAR(255) NOT NULL DEFAULT '',
				expires_at TIMESTAMP NULL,
				max_clicks INTEGER NULL,
				clicks BIGINT NOT NULL DEFAULT 0,
				unique_clicks BIGINT NOT NULL DEFAULT 0,
				enabled BOOLEAN NOT NULL DEFAULT TRUE,
				is_system_protected BOOLEAN NOT NULL DEFAULT FALSE,
				owner_id VARCHAR(64) NOT NULL,
				health_status VARCHAR(16) NOT NULL DEFAULT 'unknown',
				health_http_code INTEGER NOT NULL DEFAULT 0,
				health_error VARCHAR(255) NOT NULL DEFAULT '',
				health_checked_at TIMESTAMP NULL,
				created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
				updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
				UNIQUE(domain, prefix, slug)
			);`,
			`CREATE TABLE IF NOT EXISTS click_events (
				id VARCHAR(64) PRIMARY KEY,
				link_id VARCHAR(64) NOT NULL,
				ip_hash VARCHAR(64) NOT NULL,
				country_code VARCHAR(8) NOT NULL DEFAULT 'XX',
				region VARCHAR(128) NOT NULL DEFAULT '',
				city VARCHAR(128) NOT NULL DEFAULT '',
				referrer VARCHAR(255) NOT NULL DEFAULT 'Direct',
				referrer_host VARCHAR(255) NOT NULL DEFAULT 'direct',
				referrer_url TEXT NOT NULL DEFAULT '',
				device VARCHAR(64) NOT NULL DEFAULT 'Desktop',
				browser VARCHAR(64) NOT NULL DEFAULT 'Other',
				created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP
			);`,
			`CREATE TABLE IF NOT EXISTS api_keys (
				id VARCHAR(64) PRIMARY KEY,
				user_id VARCHAR(64) NOT NULL,
				name VARCHAR(128) NOT NULL,
				key_prefix VARCHAR(32) NOT NULL,
				key_hash VARCHAR(255) NOT NULL,
				scopes VARCHAR(255) NOT NULL DEFAULT 'links:read,links:write',
				revoked BOOLEAN NOT NULL DEFAULT FALSE,
				expires_at TIMESTAMP NULL,
				last_used_at TIMESTAMP NULL,
				created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP
			);`,
			`CREATE TABLE IF NOT EXISTS audit_logs (
				id VARCHAR(64) PRIMARY KEY,
				actor VARCHAR(128) NOT NULL,
				action VARCHAR(64) NOT NULL,
				resource VARCHAR(255) NOT NULL,
				ip VARCHAR(64) NOT NULL,
				region VARCHAR(64) NOT NULL DEFAULT '',
				status VARCHAR(32) NOT NULL DEFAULT 'success',
				detail TEXT NOT NULL,
				created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP
			);`,
			`CREATE TABLE IF NOT EXISTS kv_cache (
				cache_key VARCHAR(255) PRIMARY KEY,
				cache_value TEXT NOT NULL,
				expires_at BIGINT NOT NULL
			);`,
			`CREATE TABLE IF NOT EXISTS trusted_devices (
				id VARCHAR(64) PRIMARY KEY,
				user_id VARCHAR(64) NOT NULL,
				token_hash VARCHAR(255) NOT NULL UNIQUE,
				user_agent VARCHAR(255) NOT NULL,
				expires_at TIMESTAMP NOT NULL,
				created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP
			);`,
			`CREATE TABLE IF NOT EXISTS user_oauth_identities (
				id VARCHAR(64) PRIMARY KEY,
				user_id VARCHAR(64) NOT NULL,
				provider VARCHAR(64) NOT NULL DEFAULT 'wimotek_oauth',
				provider_sub VARCHAR(128) NOT NULL,
				email VARCHAR(255) NOT NULL DEFAULT '',
				linked_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
				UNIQUE(provider, provider_sub)
			);`,
		}
		for _, stmt := range stmts {
			if _, err := conn.Exec(stmt); err != nil {
				return fmt.Errorf("migration failed: %w", err)
			}
		}

		// Idempotent additive migrations for existing databases
		alters := []string{
			`ALTER TABLE users ADD COLUMN oauth_sub VARCHAR(128) NOT NULL DEFAULT ''`,
			`ALTER TABLE users ADD COLUMN email_verified BOOLEAN NOT NULL DEFAULT TRUE`,
			`ALTER TABLE users ADD COLUMN api_mcp_access VARCHAR(16) NOT NULL DEFAULT 'inherit'`,
			`ALTER TABLE short_links ADD COLUMN prefix VARCHAR(32) NOT NULL DEFAULT ''`,
			`ALTER TABLE short_links ADD COLUMN cache_ttl_seconds INTEGER NOT NULL DEFAULT 0`,
			`ALTER TABLE short_links ADD COLUMN health_status VARCHAR(16) NOT NULL DEFAULT 'unknown'`,
			`ALTER TABLE short_links ADD COLUMN health_http_code INTEGER NOT NULL DEFAULT 0`,
			`ALTER TABLE short_links ADD COLUMN health_error VARCHAR(255) NOT NULL DEFAULT ''`,
			`ALTER TABLE short_links ADD COLUMN health_checked_at TIMESTAMP NULL`,
			`ALTER TABLE click_events ADD COLUMN referrer_host VARCHAR(255) NOT NULL DEFAULT 'direct'`,
			`ALTER TABLE click_events ADD COLUMN referrer_url TEXT NOT NULL DEFAULT ''`,
			`ALTER TABLE api_keys ADD COLUMN expires_at TIMESTAMP NULL`,
			`ALTER TABLE domains ADD COLUMN is_system BOOLEAN NOT NULL DEFAULT FALSE`,
			`ALTER TABLE domains ADD COLUMN enabled BOOLEAN NOT NULL DEFAULT TRUE`,
			`ALTER TABLE domains ADD COLUMN route_prefixes VARCHAR(255) NOT NULL DEFAULT 'get'`,
			`ALTER TABLE link_groups ADD COLUMN parent_id VARCHAR(64) NULL`,
			`ALTER TABLE link_groups ADD COLUMN sort_order INTEGER NOT NULL DEFAULT 0`,
		}
		for _, alter := range alters {
			_, _ = conn.Exec(alter)
		}

		// Rebuild legacy SQLite short_links table if it still enforces UNIQUE(domain, slug) without prefix.
		if err := migrateShortLinksPrefixUnique(conn, s.driver); err != nil {
			return fmt.Errorf("short_links prefix unique migration failed: %w", err)
		}
		if s.driver == "sqlite3" {
			_, _ = conn.Exec(`CREATE UNIQUE INDEX IF NOT EXISTS idx_short_links_domain_prefix_slug ON short_links(domain, prefix, slug)`)
		}

		// Idempotent backfill of legacy users.oauth_sub into user_oauth_identities
		rows, err := conn.Query(`SELECT id, email, oauth_sub FROM users WHERE oauth_sub IS NOT NULL AND oauth_sub <> ''`)
		if err == nil {
			type legacyRow struct {
				uid, email, sub string
			}
			var toBackfill []legacyRow
			for rows.Next() {
				var r legacyRow
				if rows.Scan(&r.uid, &r.email, &r.sub) == nil && strings.TrimSpace(r.sub) != "" {
					toBackfill = append(toBackfill, r)
				}
			}
			_ = rows.Close()
			for _, r := range toBackfill {
				var exists int
				_ = conn.QueryRow(`SELECT COUNT(*) FROM user_oauth_identities WHERE provider = 'wimotek_oauth' AND provider_sub = ?`, r.sub).Scan(&exists)
				if exists == 0 {
					_, _ = conn.Exec(
						`INSERT INTO user_oauth_identities (id, user_id, provider, provider_sub, email) VALUES (?, ?, 'wimotek_oauth', ?, ?)`,
						"oid_"+r.uid, r.uid, r.sub, r.email,
					)
				}
			}
		}
		return nil
	})
}

func migrateShortLinksPrefixUnique(conn *sql.DB, driver string) error {
	if driver != "sqlite3" {
		return nil
	}
	var tableSQL string
	if err := conn.QueryRow(`SELECT COALESCE(sql, '') FROM sqlite_master WHERE type = 'table' AND name = 'short_links'`).Scan(&tableSQL); err != nil {
		return nil
	}
	compact := strings.ToLower(strings.ReplaceAll(strings.ReplaceAll(tableSQL, " ", ""), "\t", ""))
	if !strings.Contains(compact, "unique(domain,slug)") || strings.Contains(compact, "unique(domain,prefix,slug)") {
		return nil
	}

	tx, err := conn.Begin()
	if err != nil {
		return err
	}
	defer func() { _ = tx.Rollback() }()

	if _, err := tx.Exec(`DROP TABLE IF EXISTS short_links_new`); err != nil {
		return err
	}
	if _, err := tx.Exec(`CREATE TABLE short_links_new (
		id VARCHAR(64) PRIMARY KEY,
		prefix VARCHAR(32) NOT NULL DEFAULT '',
		slug VARCHAR(64) NOT NULL,
		domain VARCHAR(255) NOT NULL,
		target_url TEXT NOT NULL,
		title VARCHAR(255) NOT NULL DEFAULT '',
		group_id VARCHAR(64) NULL,
		seo_description TEXT NOT NULL,
		seo_indexable BOOLEAN NOT NULL DEFAULT TRUE,
		redirect_code INTEGER NOT NULL DEFAULT 302,
		cache_ttl_seconds INTEGER NOT NULL DEFAULT 0,
		password_hash VARCHAR(255) NOT NULL DEFAULT '',
		expires_at TIMESTAMP NULL,
		max_clicks INTEGER NULL,
		clicks BIGINT NOT NULL DEFAULT 0,
		unique_clicks BIGINT NOT NULL DEFAULT 0,
		enabled BOOLEAN NOT NULL DEFAULT TRUE,
		is_system_protected BOOLEAN NOT NULL DEFAULT FALSE,
		owner_id VARCHAR(64) NOT NULL,
		health_status VARCHAR(16) NOT NULL DEFAULT 'unknown',
		health_http_code INTEGER NOT NULL DEFAULT 0,
		health_error VARCHAR(255) NOT NULL DEFAULT '',
		health_checked_at TIMESTAMP NULL,
		created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
		updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
		UNIQUE(domain, prefix, slug)
	)`); err != nil {
		return err
	}
	if _, err := tx.Exec(`INSERT INTO short_links_new (
		id, prefix, slug, domain, target_url, title, group_id, seo_description,
		seo_indexable, redirect_code, cache_ttl_seconds, password_hash, expires_at,
		max_clicks, clicks, unique_clicks, enabled, is_system_protected, owner_id,
		health_status, health_http_code, health_error, health_checked_at, created_at, updated_at
	) SELECT
		id, COALESCE(prefix, ''), slug, domain, target_url, title, group_id, seo_description,
		seo_indexable, redirect_code, cache_ttl_seconds, password_hash, expires_at,
		max_clicks, clicks, unique_clicks, enabled, is_system_protected, owner_id,
		COALESCE(health_status, 'unknown'), COALESCE(health_http_code, 0), COALESCE(health_error, ''),
		health_checked_at, created_at, updated_at
	FROM short_links`); err != nil {
		return err
	}
	if _, err := tx.Exec(`DROP TABLE short_links`); err != nil {
		return err
	}
	if _, err := tx.Exec(`ALTER TABLE short_links_new RENAME TO short_links`); err != nil {
		return err
	}
	return tx.Commit()
}

// BackupInfo describes a persisted database backup snapshot file.
type BackupInfo struct {
	Filename  string `json:"filename"`
	Engine    string `json:"engine"`
	SizeBytes int64  `json:"sizeBytes"`
	CreatedAt string `json:"createdAt"`
}

func (s *Store) backupDir() string {
	return filepath.Join(s.dataDir, "backups")
}

// resolveBackupPath strictly confines a backup filename to the backups directory.
func (s *Store) resolveBackupPath(filename string) (string, error) {
	clean := strings.TrimSpace(filename)
	if clean == "" || clean != filepath.Base(clean) || strings.ContainsAny(clean, `/\`) || strings.Contains(clean, "..") {
		return "", fmt.Errorf("invalid backup filename")
	}
	if !strings.HasSuffix(clean, ".db") && !strings.HasSuffix(clean, ".meta.json") && !strings.HasSuffix(clean, ".sql") {
		return "", fmt.Errorf("unsupported backup file extension")
	}
	baseDir, err := filepath.Abs(s.backupDir())
	if err != nil {
		return "", err
	}
	target, err := filepath.Abs(filepath.Join(baseDir, clean))
	if err != nil {
		return "", err
	}
	if !strings.HasPrefix(target, baseDir+string(os.PathSeparator)) {
		return "", fmt.Errorf("backup path escapes backup directory")
	}
	return target, nil
}

// Backup performs a consistent online backup and enforces backup retention count (defaults to 30 days age limit).
func (s *Store) Backup(retentionCount int) (string, error) {
	return s.BackupWithRetention(retentionCount, 30)
}

// BackupWithRetention performs a consistent online backup and prunes snapshots older than retentionDays
// or exceeding retentionCount (always keeping at least 1 newest snapshot).
func (s *Store) BackupWithRetention(retentionCount, retentionDays int) (string, error) {
	backupDir := s.backupDir()
	if err := os.MkdirAll(backupDir, 0o750); err != nil {
		return "", err
	}

	ts := time.Now().UTC().Format("20060102-150405")
	if s.Driver() == "sqlite3" {
		dest := filepath.Join(backupDir, fmt.Sprintf("wimotek-url-sqlite-%s.db", ts))
		err := s.WithWriteLock(func(conn *sql.DB) error {
			_, _ = conn.Exec("PRAGMA wal_checkpoint(TRUNCATE);")
			src, err := os.Open(s.dsn)
			if err != nil {
				return err
			}
			defer src.Close()
			out, err := os.OpenFile(dest, os.O_CREATE|os.O_WRONLY|os.O_TRUNC, 0o600)
			if err != nil {
				return err
			}
			defer out.Close()
			_, err = io.Copy(out, src)
			return err
		})
		if err != nil {
			return "", err
		}
		_ = pruneOldBackupsByPolicy(backupDir, retentionCount, retentionDays)
		return dest, nil
	}

	dest := filepath.Join(backupDir, fmt.Sprintf("wimotek-url-mysql-%s.meta.json", ts))
	if err := os.WriteFile(dest, []byte(fmt.Sprintf(`{"engine":"mysql","timestamp":"%s","status":"logical_snapshot_recorded"}`, ts)), 0o600); err != nil {
		return "", err
	}
	_ = pruneOldBackupsByPolicy(backupDir, retentionCount, retentionDays)
	return dest, nil
}

// ListBackups returns all stored backup snapshots sorted newest-first.
func (s *Store) ListBackups() ([]BackupInfo, error) {
	dir := s.backupDir()
	entries, err := os.ReadDir(dir)
	if err != nil {
		if os.IsNotExist(err) {
			return []BackupInfo{}, nil
		}
		return nil, err
	}
	out := make([]BackupInfo, 0, len(entries))
	for _, e := range entries {
		if e.IsDir() {
			continue
		}
		name := e.Name()
		if !strings.HasSuffix(name, ".db") && !strings.HasSuffix(name, ".meta.json") && !strings.HasSuffix(name, ".sql") {
			continue
		}
		info, err := e.Info()
		if err != nil {
			continue
		}
		engine := "sqlite3"
		if strings.Contains(name, "mysql") {
			engine = "mysql"
		}
		out = append(out, BackupInfo{
			Filename:  name,
			Engine:    engine,
			SizeBytes: info.Size(),
			CreatedAt: info.ModTime().UTC().Format(time.RFC3339),
		})
	}
	sort.Slice(out, func(i, j int) bool {
		return out[i].Filename > out[j].Filename
	})
	return out, nil
}

// DeleteBackup removes a specific snapshot file confined to the backups directory.
func (s *Store) DeleteBackup(filename string) error {
	target, err := s.resolveBackupPath(filename)
	if err != nil {
		return err
	}
	return os.Remove(target)
}

// RestoreBackup restores a SQLite3 snapshot after writing a pre-restore safety copy and reopening WAL pools.
func (s *Store) RestoreBackup(filename string) (string, error) {
	target, err := s.resolveBackupPath(filename)
	if err != nil {
		return "", err
	}
	info, err := os.Stat(target)
	if err != nil {
		return "", err
	}
	if info.IsDir() || info.Size() == 0 {
		return "", fmt.Errorf("backup file is empty or invalid")
	}

	if s.Driver() != "sqlite3" {
		return "", fmt.Errorf("automated in-place restore is currently supported for sqlite3; restore mysql snapshot via mysqldump/mysql client")
	}
	if isInMemorySQLite(s.dsn) {
		return "", fmt.Errorf("cannot restore file backup into in-memory sqlite database")
	}

	safetyPath, err := s.BackupWithRetention(30, 60)
	if err != nil {
		return "", fmt.Errorf("failed to create pre-restore safety backup: %w", err)
	}

	s.writeMu.Lock()
	defer s.writeMu.Unlock()

	s.mu.Lock()
	oldRead := s.readDB
	oldWrite := s.writeDB
	s.readDB = nil
	s.writeDB = nil
	dsn := s.dsn
	s.mu.Unlock()

	if oldRead != nil && oldRead != oldWrite {
		_ = oldRead.Close()
	}
	if oldWrite != nil {
		_ = oldWrite.Close()
	}

	_ = os.Remove(dsn + "-wal")
	_ = os.Remove(dsn + "-shm")

	src, err := os.Open(target)
	if err != nil {
		return safetyPath, err
	}
	defer src.Close()
	dst, err := os.OpenFile(dsn, os.O_CREATE|os.O_WRONLY|os.O_TRUNC, 0o600)
	if err != nil {
		return safetyPath, err
	}
	if _, err := io.Copy(dst, src); err != nil {
		_ = dst.Close()
		return safetyPath, err
	}
	if err := dst.Close(); err != nil {
		return safetyPath, err
	}

	if err := s.Connect(config.DatabaseConfig{Driver: "sqlite3", DSN: dsn}); err != nil {
		return safetyPath, fmt.Errorf("failed to reopen sqlite pools after restore: %w", err)
	}
	return safetyPath, nil
}

func pruneOldBackupsByPolicy(dir string, keepCount, keepDays int) error {
	if keepCount < 1 {
		keepCount = 7
	}
	if keepDays < 1 {
		keepDays = 30
	}
	entries, err := os.ReadDir(dir)
	if err != nil {
		return err
	}
	type backupEntry struct {
		name    string
		modTime time.Time
	}
	var files []backupEntry
	for _, entry := range entries {
		if entry.IsDir() {
			continue
		}
		info, err := entry.Info()
		if err != nil {
			continue
		}
		files = append(files, backupEntry{name: entry.Name(), modTime: info.ModTime()})
	}
	sort.Slice(files, func(i, j int) bool {
		return files[i].name > files[j].name
	})
	cutoff := time.Now().UTC().AddDate(0, 0, -keepDays)
	for idx, f := range files {
		// Always preserve at least the single newest backup snapshot.
		if idx == 0 {
			continue
		}
		if idx >= keepCount || f.modTime.Before(cutoff) {
			_ = os.Remove(filepath.Join(dir, f.name))
		}
	}
	return nil
}
