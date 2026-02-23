import express from 'express';
import pg from 'pg';
import { readFileSync } from 'fs';
import { dirname, join } from 'path';
import { fileURLToPath } from 'url';

// ── Load .env manually ──────────────────────────────────────────────
const envPath = join(dirname(fileURLToPath(import.meta.url)), '.env');
readFileSync(envPath, 'utf8').split('\n').forEach(line => {
  const eq = line.indexOf('=');
  if (eq > 0) process.env[line.slice(0, eq).trim()] = line.slice(eq + 1).trim();
});

// ── Postgres pool ────────────────────────────────────────────────────
const pool = new pg.Pool({
  connectionString: process.env.RW_DATABASE_URL,
  ssl: { rejectUnauthorized: false },
  max: 10,
  connectionTimeoutMillis: 15000,
  idleTimeoutMillis: 30000,
  statement_timeout: 15000,
});

pool.on('error', (err) => console.error('[pool error]', err.message));

// Helper: run query with error handling
async function query(sql, params = []) {
  const client = await pool.connect();
  try {
    return await client.query(sql, params);
  } finally {
    client.release();
  }
}

// Cache latest minute_key to avoid repeated sub-selects
let cachedMaxMinuteKey = null;
let maxMinuteKeyUpdatedAt = 0;

async function getMaxMinuteKey() {
  const now = Date.now();
  if (cachedMaxMinuteKey && now - maxMinuteKeyUpdatedAt < 5000) {
    return cachedMaxMinuteKey;
  }
  const r = await query('SELECT MAX(minute_key) AS mk FROM aggregated_features');
  cachedMaxMinuteKey = r.rows[0].mk;
  maxMinuteKeyUpdatedAt = now;
  return cachedMaxMinuteKey;
}

// ── Feature columns used in signals & tokens endpoints ───────────────
const FEATURE_COLS = [
  'af.token_address', 'af.minute_key',
  'af.open_price', 'af.close_price', 'af.high_price', 'af.low_price',
  'af.total_volume', 'af.trade_count', 'af.unique_traders',
  'af.avg_marketcap', 'af.avg_liquidity',
  'af.buy_count', 'af.sell_count', 'af.order_imbalance', 'af.vwap',
  'af.return_1m', 'af.return_5min', 'af.return_10min', 'af.return_20min', 'af.return_60min',
  'af.rsi_14', 'af.volatility_5min', 'af.token_age_minutes', 'af.is_new_ath',
  'af.macd', 'af.macd_signal', 'af.macd_hist',
  'af.ema_short', 'af.ema_long', 'af.ema_diff',
  'af.turnover_ratio', 'af.volume_acceleration',
  'af.price_range', 'af.score AS af_score'
].join(', ');

// ── Express app ──────────────────────────────────────────────────────
const app = express();
const __dirname = dirname(fileURLToPath(import.meta.url));
app.use(express.static(join(__dirname, 'public')));

// ── GET /api/stats ───────────────────────────────────────────────────
app.get('/api/stats', async (req, res) => {
  try {
    const mk = await getMaxMinuteKey();
    const r = await query(`
      SELECT 
        COUNT(DISTINCT af.token_address) AS active_tokens,
        COALESCE(SUM(af.total_volume), 0) AS total_volume,
        COALESCE(AVG(af.avg_marketcap), 0) AS avg_marketcap,
        $1::bigint AS current_minute_key
      FROM aggregated_features af
      WHERE af.minute_key = $1
    `, [mk]);

    const sig = await query(`
      SELECT COUNT(*) AS active_signals
      FROM pump_signals ps
      WHERE ps.minute_key >= $1 - 30
    `, [mk]);

    res.json({
      ...r.rows[0],
      active_signals: parseInt(sig.rows[0].active_signals),
      updated_at: new Date().toISOString()
    });
  } catch (err) {
    console.error('[/api/stats]', err.message);
    res.status(500).json({ error: err.message });
  }
});

// ── GET /api/signals ─────────────────────────────────────────────────
app.get('/api/signals', async (req, res) => {
  try {
    const mk = await getMaxMinuteKey();
    const r = await query(`
      SELECT 
        ps.score AS signal_score, ps.threshold, ps.generated_at,
        ${FEATURE_COLS}
      FROM pump_signals ps
      JOIN aggregated_features af
        ON ps.token_address = af.token_address AND ps.minute_key = af.minute_key
      WHERE ps.minute_key >= $1 - 60
      ORDER BY ps.minute_key DESC, ps.score DESC
      LIMIT 50
    `, [mk]);

    res.json({
      signals: r.rows,
      current_minute_key: mk
    });
  } catch (err) {
    console.error('[/api/signals]', err.message);
    res.status(500).json({ error: err.message });
  }
});

// ── GET /api/tokens ──────────────────────────────────────────────────
app.get('/api/tokens', async (req, res) => {
  try {
    const mk = await getMaxMinuteKey();
    const r = await query(`
      SELECT 
        ${FEATURE_COLS},
        ps.score AS signal_score, ps.threshold
      FROM aggregated_features af
      LEFT JOIN pump_signals ps
        ON af.token_address = ps.token_address 
        AND ps.minute_key = (
          SELECT MAX(ps2.minute_key) FROM pump_signals ps2 
          WHERE ps2.token_address = af.token_address AND ps2.minute_key >= $1 - 30
        )
      WHERE af.minute_key = $1
      ORDER BY af.total_volume DESC
      LIMIT 50
    `, [mk]);

    res.json({
      tokens: r.rows,
      current_minute_key: mk
    });
  } catch (err) {
    console.error('[/api/tokens]', err.message);
    res.status(500).json({ error: err.message });
  }
});

// ── GET /api/token/:address ──────────────────────────────────────────
app.get('/api/token/:address', async (req, res) => {
  try {
    const mk = await getMaxMinuteKey();
    const addr = req.params.address;
    
    const features = await query(`
      SELECT * FROM aggregated_features
      WHERE token_address = $1 AND minute_key >= $2 - 60
      ORDER BY minute_key DESC
    `, [addr, mk]);

    const signals = await query(`
      SELECT * FROM pump_signals
      WHERE token_address = $1 AND minute_key >= $2 - 60
      ORDER BY minute_key DESC
    `, [addr, mk]);

    res.json({
      features: features.rows,
      signals: signals.rows,
      current_minute_key: mk
    });
  } catch (err) {
    console.error('[/api/token/:address]', err.message);
    res.status(500).json({ error: err.message });
  }
});

// ── GET /api/token/:address/chart ────────────────────────────────────
app.get('/api/token/:address/chart', async (req, res) => {
  try {
    const mk = await getMaxMinuteKey();
    const addr = req.params.address;

    const r = await query(`
      SELECT minute_key, close_price, total_volume, trade_count,
             open_price, high_price, low_price
      FROM aggregated_features
      WHERE token_address = $1 AND minute_key >= $2 - 120
      ORDER BY minute_key ASC
    `, [addr, mk]);

    res.json({
      chart: r.rows,
      current_minute_key: mk
    });
  } catch (err) {
    console.error('[/api/token/:address/chart]', err.message);
    res.status(500).json({ error: err.message });
  }
});

// ── Start server ─────────────────────────────────────────────────────
const PORT = 18810;
app.listen(PORT, '0.0.0.0', () => {
  console.log(`[solana-screener] listening on :${PORT}`);
});
