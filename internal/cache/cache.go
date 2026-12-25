package cache

import (
	"context"
	"database/sql"
	"log"
	"sync"
	"time"

	"github.com/redis/go-redis/v9"
	"github.com/wimotek/url/internal/config"
	"github.com/wimotek/url/internal/db"
)

type Store interface {
	Get(ctx context.Context, key string) (string, bool)
	Set(ctx context.Context, key, val string, ttl time.Duration) error
	Delete(ctx context.Context, key string) error
	EngineName() string
}

type HybridCache struct {
	redisMu          sync.RWMutex
	redisClient      *redis.Client
	redisCfg         config.RedisConfig
	redisHealthy     bool
	redisLastCheckAt time.Time
	sqlStore         *db.Store
	memMu            sync.RWMutex
	mem              map[string]memItem
}

type memItem struct {
	val       string
	expiresAt int64
}

func NewMemorySQLFallback(sqlStore *db.Store) *HybridCache {
	return &HybridCache{
		sqlStore: sqlStore,
		mem:      make(map[string]memItem),
	}
}

func NewWithFallback(cfg config.RedisConfig, sqlStore *db.Store) Store {
	hc := NewMemorySQLFallback(sqlStore)
	hc.redisCfg = cfg
	if !cfg.Enabled || cfg.Addr == "" {
		return hc
	}
	rdb := redis.NewClient(&redis.Options{
		Addr:         cfg.Addr,
		Password:     cfg.Password,
		DB:           cfg.DB,
		DialTimeout:  2 * time.Second,
		ReadTimeout:  2 * time.Second,
		WriteTimeout: 2 * time.Second,
	})
	ctx, cancel := context.WithTimeout(context.Background(), 2*time.Second)
	defer cancel()
	hc.redisClient = rdb
	hc.redisLastCheckAt = time.Now()
	if err := rdb.Ping(ctx).Err(); err != nil {
		log.Printf("redis unreachable (%v), automatically falling back to SQL Cache", err)
		hc.redisHealthy = false
		return hc
	}
	hc.redisHealthy = true
	return hc
}

func (c *HybridCache) activeRedisClient() *redis.Client {
	c.redisMu.RLock()
	rdb := c.redisClient
	healthy := c.redisHealthy
	lastCheck := c.redisLastCheckAt
	c.redisMu.RUnlock()

	if rdb == nil {
		return nil
	}
	if healthy {
		return rdb
	}
	// Periodically probe Redis so it recovers automatically without restart.
	if time.Since(lastCheck) < 15*time.Second {
		return nil
	}
	c.redisMu.Lock()
	defer c.redisMu.Unlock()
	if c.redisHealthy || time.Since(c.redisLastCheckAt) < 15*time.Second {
		if c.redisHealthy {
			return c.redisClient
		}
		return nil
	}
	c.redisLastCheckAt = time.Now()
	ctx, cancel := context.WithTimeout(context.Background(), 1500*time.Millisecond)
	defer cancel()
	if err := c.redisClient.Ping(ctx).Err(); err == nil {
		log.Printf("redis connection restored, resuming redis acceleration")
		c.redisHealthy = true
		return c.redisClient
	}
	return nil
}

func (c *HybridCache) markRedisUnhealthy(err error) {
	if err == nil || err == redis.Nil {
		return
	}
	c.redisMu.Lock()
	if c.redisHealthy {
		log.Printf("redis error (%v), falling back to memory + SQL Cache", err)
		c.redisHealthy = false
		c.redisLastCheckAt = time.Now()
	}
	c.redisMu.Unlock()
}

func (c *HybridCache) EngineName() string {
	c.redisMu.RLock()
	healthy := c.redisClient != nil && c.redisHealthy
	c.redisMu.RUnlock()
	if healthy {
		return "redis"
	}
	return "sql_cache"
}

// Reconfigure hot-reloads the Redis client connection without restarting the server.
// If Redis is unreachable, it safely keeps the memory + SQL Cache fallback active.
func (c *HybridCache) Reconfigure(cfg config.RedisConfig) error {
	c.redisMu.Lock()
	old := c.redisClient
	c.redisClient = nil
	c.redisHealthy = false
	c.redisCfg = cfg
	c.redisLastCheckAt = time.Now()
	c.redisMu.Unlock()

	if old != nil {
		_ = old.Close()
	}
	if !cfg.Enabled || cfg.Addr == "" {
		return nil
	}

	rdb := redis.NewClient(&redis.Options{
		Addr:         cfg.Addr,
		Password:     cfg.Password,
		DB:           cfg.DB,
		DialTimeout:  2 * time.Second,
		ReadTimeout:  2 * time.Second,
		WriteTimeout: 2 * time.Second,
	})
	ctx, cancel := context.WithTimeout(context.Background(), 2*time.Second)
	defer cancel()
	err := rdb.Ping(ctx).Err()

	c.redisMu.Lock()
	c.redisClient = rdb
	c.redisLastCheckAt = time.Now()
	if err != nil {
		log.Printf("redis reconfigure unreachable (%v), falling back to SQL Cache", err)
		c.redisHealthy = false
	} else {
		log.Printf("redis reconfigured and connected (%s, db=%d)", cfg.Addr, cfg.DB)
		c.redisHealthy = true
	}
	c.redisMu.Unlock()
	return err
}

// PingConfig tests connectivity to a candidate Redis configuration without modifying active cache state.
func PingConfig(ctx context.Context, cfg config.RedisConfig) (time.Duration, error) {
	rdb := redis.NewClient(&redis.Options{
		Addr:         cfg.Addr,
		Password:     cfg.Password,
		DB:           cfg.DB,
		DialTimeout:  3 * time.Second,
		ReadTimeout:  3 * time.Second,
		WriteTimeout: 3 * time.Second,
	})
	defer rdb.Close()
	start := time.Now()
	err := rdb.Ping(ctx).Err()
	return time.Since(start), err
}

func (c *HybridCache) Get(ctx context.Context, key string) (string, bool) {
	if rdb := c.activeRedisClient(); rdb != nil {
		val, err := rdb.Get(ctx, key).Result()
		if err == nil {
			return val, true
		}
		if err != redis.Nil {
			c.markRedisUnhealthy(err)
		}
	}

	c.memMu.RLock()
	item, ok := c.mem[key]
	c.memMu.RUnlock()
	if ok && item.expiresAt > time.Now().Unix() {
		return item.val, true
	}

	if conn := c.sqlStore.DB(); conn != nil {
		var val string
		var exp int64
		err := conn.QueryRowContext(ctx, `SELECT cache_value, expires_at FROM kv_cache WHERE cache_key = ?`, key).Scan(&val, &exp)
		if err == nil && exp > time.Now().Unix() {
			c.memMu.Lock()
			c.mem[key] = memItem{val: val, expiresAt: exp}
			c.memMu.Unlock()
			return val, true
		}
	}
	return "", false
}

func (c *HybridCache) Set(ctx context.Context, key, val string, ttl time.Duration) error {
	if rdb := c.activeRedisClient(); rdb != nil {
		err := rdb.Set(ctx, key, val, ttl).Err()
		if err == nil {
			return nil
		}
		c.markRedisUnhealthy(err)
	}
	exp := time.Now().Add(ttl).Unix()
	c.memMu.Lock()
	c.mem[key] = memItem{val: val, expiresAt: exp}
	c.memMu.Unlock()

	if c.sqlStore.DB() != nil {
		return c.sqlStore.WithWriteLock(func(conn *sql.DB) error {
			var query string
			if c.sqlStore.Driver() == "mysql" {
				query = `INSERT INTO kv_cache (cache_key, cache_value, expires_at) VALUES (?, ?, ?)
				         ON DUPLICATE KEY UPDATE cache_value = VALUES(cache_value), expires_at = VALUES(expires_at)`
			} else {
				query = `INSERT INTO kv_cache (cache_key, cache_value, expires_at) VALUES (?, ?, ?)
				         ON CONFLICT(cache_key) DO UPDATE SET cache_value = excluded.cache_value, expires_at = excluded.expires_at`
			}
			_, err := conn.ExecContext(ctx, query, key, val, exp)
			return err
		})
	}
	return nil
}

func (c *HybridCache) Delete(ctx context.Context, key string) error {
	if rdb := c.activeRedisClient(); rdb != nil {
		if err := rdb.Del(ctx, key).Err(); err != nil && err != redis.Nil {
			c.markRedisUnhealthy(err)
		}
	}
	c.memMu.Lock()
	delete(c.mem, key)
	c.memMu.Unlock()

	if c.sqlStore.DB() != nil {
		return c.sqlStore.WithWriteLock(func(conn *sql.DB) error {
			_, err := conn.ExecContext(ctx, `DELETE FROM kv_cache WHERE cache_key = ?`, key)
			return err
		})
	}
	return nil
}
