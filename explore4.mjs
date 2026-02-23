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
    // raw_trade_data columns
    const rtd = await client.query(`SELECT column_name, data_type FROM information_schema.columns WHERE table_name = 'raw_trade_data' ORDER BY ordinal_position`);
    console.log(`=== raw_trade_data: ${rtd.rows.length} columns ===`);
    rtd.rows.forEach(r => console.log(`  ${r.column_name} (${r.data_type})`));

    // Sample raw trade
    const sample = await client.query(`SELECT * FROM raw_trade_data ORDER BY block_timestamp DESC LIMIT 1`);
    console.log('\nSample:', JSON.stringify(sample.rows[0], null, 2));

    // Check if there's a token name/symbol anywhere
    const solTokens = await client.query(`SELECT column_name FROM information_schema.columns WHERE table_name = 'sol_token_updates' ORDER BY ordinal_position`);
    console.log('\n=== sol_token_updates columns ===');
    solTokens.rows.forEach(r => console.log(`  ${r.column_name}`));

    if (solTokens.rows.length > 0) {
      const stSample = await client.query(`SELECT * FROM sol_token_updates ORDER BY 1 DESC LIMIT 2`);
      console.log('Sample:', JSON.stringify(stSample.rows, null, 2));
    }

    // How many pump_signals in last hour?
    const mk = (await client.query(`SELECT MAX(minute_key) as mk FROM aggregated_features`)).rows[0].mk;
    const psCount = await client.query(`SELECT COUNT(*) as cnt FROM pump_signals WHERE minute_key >= $1`, [mk - 60]);
    console.log('\nPump signals (last 60 min):', psCount.rows[0].cnt);

    // Pump signals with features joined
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
      console.log(`  ${r.token_address.slice(0,12)}... score=${r.score.toFixed(3)} age=${Number(r.token_age_minutes).toFixed(0)}m mcap=${Number(r.avg_marketcap).toFixed(1)} vol=${Number(r.total_volume).toFixed(2)} ret5m=${(Number(r.return_5min)*100).toFixed(1)}%`);
    });

  } finally {
    client.release();
    await pool.end();
  }
}

run().catch(console.error);
