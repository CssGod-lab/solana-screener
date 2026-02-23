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
    // raw_trade_data sample
    const sample = await client.query(`SELECT * FROM raw_trade_data LIMIT 1`);
    console.log('raw_trade_data sample:', JSON.stringify(sample.rows[0], null, 2));

    // sol_token_updates
    const solCols = await client.query(`SELECT column_name FROM information_schema.columns WHERE table_name = 'sol_token_updates' ORDER BY ordinal_position`);
    console.log('\nsol_token_updates columns:', solCols.rows.map(r => r.column_name));
    if (solCols.rows.length > 0) {
      const s = await client.query(`SELECT * FROM sol_token_updates LIMIT 2`);
      console.log('Sample:', JSON.stringify(s.rows, null, 2));
    }

    // pump_signals count + recent
    const mk = (await client.query(`SELECT MAX(minute_key) as mk FROM aggregated_features`)).rows[0].mk;
    const psCount = await client.query(`SELECT COUNT(*) as cnt FROM pump_signals WHERE minute_key >= $1`, [mk - 60]);
    console.log('\nPump signals (last 60 min):', psCount.rows[0].cnt);

    // Join signals with features
    const joined = await client.query(`
      SELECT ps.token_address, ps.score, ps.minute_key,
             af.close_price, af.total_volume, af.trade_count, af.unique_traders,
             af.avg_marketcap, af.return_1m, af.return_5min, af.order_imbalance,
             af.token_age_minutes, af.rsi_14, af.volatility_5min
      FROM pump_signals ps
      JOIN aggregated_features af ON ps.token_address = af.token_address AND ps.minute_key = af.minute_key
      ORDER BY ps.minute_key DESC
      LIMIT 5
    `);
    console.log('\nRecent signals with features:');
    joined.rows.forEach(r => {
      console.log(`  ${r.token_address.slice(0,16)}... score=${r.score.toFixed(3)} age=${Number(r.token_age_minutes).toFixed(0)}m mcap=${Number(r.avg_marketcap).toFixed(1)} vol=${Number(r.total_volume).toFixed(2)} ret5m=${(Number(r.return_5min)*100).toFixed(1)}%`);
    });

    // Count total pump_signals
    const total = await client.query(`SELECT COUNT(*) as cnt FROM pump_signals`);
    console.log('\nTotal pump_signals:', total.rows[0].cnt);

    // Score distribution
    const dist = await client.query(`
      SELECT 
        COUNT(*) FILTER (WHERE score >= 0.8) as high,
        COUNT(*) FILTER (WHERE score >= 0.6 AND score < 0.8) as medium,
        COUNT(*) FILTER (WHERE score >= 0.5 AND score < 0.6) as low
      FROM pump_signals WHERE minute_key >= $1
    `, [mk - 1440]);
    console.log('Score dist (24h):', dist.rows[0]);

  } finally {
    client.release();
    await pool.end();
  }
}

run().catch(console.error);
