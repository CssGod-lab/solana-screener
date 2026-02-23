import pg from 'pg';
import { readFileSync } from 'fs';

const env = readFileSync('.env', 'utf8');
env.split('\n').forEach(line => {
  const [k, ...v] = line.split('=');
  if (k && v.length) process.env[k.trim()] = v.join('=').trim();
});

const pool = new pg.Pool({ connectionString: process.env.RW_DATABASE_URL, ssl: { rejectUnauthorized: false } });

async function run() {
  const client = await pool.connect();
  try {
    // All columns
    const cols = await client.query(`SELECT column_name, data_type FROM information_schema.columns WHERE table_name = 'aggregated_features' ORDER BY ordinal_position`);
    console.log(`=== aggregated_features: ${cols.rows.length} columns ===`);
    cols.rows.forEach(r => console.log(`  ${r.column_name} (${r.data_type})`));

    const mk = (await client.query(`SELECT MAX(minute_key) as mk FROM aggregated_features`)).rows[0].mk;
    console.log('\nMax minute_key:', mk);

    // Query using only existing columns
    const latest = await client.query(`
      SELECT token_address, close_price, total_volume, trade_count, unique_traders,
             avg_marketcap, avg_liquidity, return_1m, rsi_14, 
             volatility_5min, vol_zscore_5min, price_zscore_5min
      FROM aggregated_features 
      WHERE minute_key = $1
      ORDER BY total_volume DESC 
      LIMIT 10
    `, [mk]);
    console.log(`\nLatest minute: ${latest.rows.length} tokens`);
    latest.rows.forEach((r, i) => {
      console.log(`#${i+1} ${r.token_address.slice(0,12)}... price=${Number(r.close_price).toFixed(10)} vol=${Number(r.total_volume).toFixed(2)} trades=${r.trade_count} uniq=${r.unique_traders} mcap=${Number(r.avg_marketcap).toFixed(1)} ret1m=${(Number(r.return_1m)*100).toFixed(2)}% rsi=${Number(r.rsi_14||0).toFixed(1)}`);
    });

    // Active tokens
    const active = await client.query(`SELECT COUNT(DISTINCT token_address) as cnt FROM aggregated_features WHERE minute_key >= $1`, [mk - 5]);
    console.log('\nActive (5min):', active.rows[0].cnt);

    // pump_signals
    const psCols = await client.query(`SELECT column_name, data_type FROM information_schema.columns WHERE table_name = 'pump_signals' ORDER BY ordinal_position`);
    console.log('\n=== pump_signals:', psCols.rows.length, 'columns ===');
    psCols.rows.forEach(r => console.log(`  ${r.column_name} (${r.data_type})`));

    if (psCols.rows.length > 0) {
      const ps = await client.query(`SELECT * FROM pump_signals ORDER BY minute_key DESC LIMIT 3`);
      console.log('Recent:', JSON.stringify(ps.rows, null, 2));
    }

    // tokens_metadata
    const tmCols = await client.query(`SELECT column_name, data_type FROM information_schema.columns WHERE table_name = 'tokens_metadata' ORDER BY ordinal_position`);
    console.log('\n=== tokens_metadata:', tmCols.rows.length, 'columns ===');
    tmCols.rows.forEach(r => console.log(`  ${r.column_name} (${r.data_type})`));
    if (tmCols.rows.length > 0) {
      const tm = await client.query(`SELECT * FROM tokens_metadata ORDER BY created_at DESC LIMIT 2`);
      console.log('Recent:', JSON.stringify(tm.rows, null, 2));
    }

  } finally {
    client.release();
    await pool.end();
  }
}

run().catch(console.error);
