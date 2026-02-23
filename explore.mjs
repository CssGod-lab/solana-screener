import pg from 'pg';
import { readFileSync } from 'fs';

// Load .env
const env = readFileSync('.env', 'utf8');
env.split('\n').forEach(line => {
  const [k, ...v] = line.split('=');
  if (k && v.length) process.env[k.trim()] = v.join('=').trim();
});

const pool = new pg.Pool({ connectionString: process.env.RW_DATABASE_URL, ssl: { rejectUnauthorized: false } });

async function explore() {
  const client = await pool.connect();
  try {
    // 1. Table info
    const tables = await client.query(`SELECT table_name FROM information_schema.tables WHERE table_schema = 'public' ORDER BY table_name`);
    console.log('\n=== TABLES ===');
    tables.rows.forEach(r => console.log(' ', r.table_name));

    // 2. Column count for aggregated_features
    const cols = await client.query(`SELECT column_name, data_type FROM information_schema.columns WHERE table_name = 'aggregated_features' ORDER BY ordinal_position`);
    console.log(`\n=== aggregated_features: ${cols.rows.length} columns ===`);
    console.log('First 20:', cols.rows.slice(0, 20).map(r => `${r.column_name} (${r.data_type})`).join(', '));
    console.log('Last 20:', cols.rows.slice(-20).map(r => `${r.column_name} (${r.data_type})`).join(', '));

    // 3. Row count + date range
    const stats = await client.query(`SELECT COUNT(*) as total_rows, COUNT(DISTINCT token_address) as unique_tokens, MIN(minute_key) as min_key, MAX(minute_key) as max_key FROM aggregated_features`);
    console.log('\n=== STATS ===', stats.rows[0]);

    // 4. Most recent data
    const recent = await client.query(`SELECT token_address, minute_key, close_price, total_volume, trade_count, whale_accumulation_signal, early_trajectory_score, new_wallet_velocity_regime FROM aggregated_features WHERE minute_key = (SELECT MAX(minute_key) FROM aggregated_features) ORDER BY total_volume DESC LIMIT 10`);
    console.log('\n=== LATEST MINUTE (top 10 by volume) ===');
    recent.rows.forEach(r => console.log(r));

    // 5. Active tokens in last 5 minutes
    const active = await client.query(`SELECT COUNT(DISTINCT token_address) as active_tokens FROM aggregated_features WHERE minute_key >= (SELECT MAX(minute_key) FROM aggregated_features) - 5`);
    console.log('\n=== ACTIVE (last 5 min) ===', active.rows[0]);

    // 6. Check for ML predictions table
    const mlTables = await client.query(`SELECT table_name FROM information_schema.tables WHERE table_schema = 'public' AND table_name LIKE '%predict%' OR table_name LIKE '%signal%' OR table_name LIKE '%model%' ORDER BY table_name`);
    console.log('\n=== ML/SIGNAL TABLES ===');
    mlTables.rows.forEach(r => console.log(' ', r.table_name));

    // 7. Sample signals for latest minute
    const signals = await client.query(`SELECT token_address, whale_accumulation_signal, whale_distribution_signal, vol_breakout_signal, momentum_contagion_signal, trajectory_divergence_signal, tier_dominance_category, distribution_risk, early_trajectory_score, whale_accumulation_streak FROM aggregated_features WHERE minute_key = (SELECT MAX(minute_key) FROM aggregated_features) AND (whale_accumulation_signal = 1 OR vol_breakout_signal = 1 OR trajectory_divergence_signal = 1) ORDER BY early_trajectory_score DESC LIMIT 10`);
    console.log('\n=== ACTIVE SIGNALS (latest minute) ===');
    signals.rows.forEach(r => console.log(r));

  } finally {
    client.release();
    await pool.end();
  }
}

explore().catch(console.error);
