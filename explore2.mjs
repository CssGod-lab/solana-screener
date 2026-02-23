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
    // Quick: just get max minute_key
    console.log('Querying max minute_key...');
    const maxKey = await client.query(`SELECT MAX(minute_key) as max_key FROM aggregated_features`);
    const mk = maxKey.rows[0].max_key;
    console.log('Max minute_key:', mk);

    // Get latest minute tokens
    console.log('\nQuerying latest minute...');
    const latest = await client.query(`
      SELECT token_address, close_price, total_volume, trade_count, unique_traders, 
             avg_marketcap, avg_liquidity, order_imbalance, rsi_14,
             whale_buy_count, whale_buy_volume_pct, buy_sell_ratio,
             return_1m, return_5min, return_10min
      FROM aggregated_features 
      WHERE minute_key = $1
      ORDER BY total_volume DESC 
      LIMIT 15
    `, [mk]);
    console.log(`Latest minute (${mk}): ${latest.rows.length} tokens`);
    latest.rows.forEach((r, i) => {
      console.log(`\n#${i+1} ${r.token_address.slice(0,8)}...`);
      console.log(`  price: ${Number(r.close_price).toFixed(10)} | vol: ${Number(r.total_volume).toFixed(2)} SOL`);
      console.log(`  trades: ${r.trade_count} | unique: ${r.unique_traders} | mcap: ${Number(r.avg_marketcap).toFixed(1)} SOL`);
      console.log(`  imbalance: ${Number(r.order_imbalance).toFixed(3)} | rsi: ${Number(r.rsi_14).toFixed(1)}`);
      console.log(`  whale_buys: ${r.whale_buy_count} | whale_vol%: ${(Number(r.whale_buy_volume_pct)*100).toFixed(1)}%`);
      console.log(`  ret_1m: ${(Number(r.return_1m)*100).toFixed(2)}% | ret_5m: ${(Number(r.return_5min)*100).toFixed(2)}% | ret_10m: ${(Number(r.return_10min)*100).toFixed(2)}%`);
    });

    // Count active tokens in last 5 min 
    console.log('\nQuerying active count...');
    const active = await client.query(`
      SELECT COUNT(DISTINCT token_address) as cnt 
      FROM aggregated_features 
      WHERE minute_key >= $1
    `, [mk - 5]);
    console.log('Active tokens (last 5 min):', active.rows[0].cnt);

    // Check which advanced columns exist
    console.log('\nChecking advanced columns...');
    const advCols = await client.query(`
      SELECT column_name FROM information_schema.columns 
      WHERE table_name = 'aggregated_features' 
      AND column_name IN ('whale_accumulation_signal', 'vol_breakout_signal', 'trajectory_divergence_signal', 
                          'early_trajectory_score', 'new_wallet_velocity_regime', 'distribution_risk',
                          'momentum_contagion_signal', 'whale_accumulation_streak')
    `);
    console.log('Advanced columns present:', advCols.rows.map(r => r.column_name));

    // Check pump_signals table
    console.log('\nChecking pump_signals...');
    const psCols = await client.query(`SELECT column_name, data_type FROM information_schema.columns WHERE table_name = 'pump_signals' ORDER BY ordinal_position`);
    console.log('pump_signals columns:', psCols.rows.map(r => `${r.column_name}(${r.data_type})`).join(', '));

    if (psCols.rows.length > 0) {
      const psRecent = await client.query(`SELECT * FROM pump_signals ORDER BY created_at DESC LIMIT 5`);
      console.log('Recent pump_signals:', psRecent.rows);
    }

    // Check tokens_metadata
    console.log('\nChecking tokens_metadata...');
    const tmCols = await client.query(`SELECT column_name FROM information_schema.columns WHERE table_name = 'tokens_metadata' LIMIT 20`);
    console.log('tokens_metadata columns:', tmCols.rows.map(r => r.column_name));

    if (tmCols.rows.length > 0) {
      const tmSample = await client.query(`SELECT * FROM tokens_metadata LIMIT 3`);
      console.log('Sample:', tmSample.rows);
    }

  } finally {
    client.release();
    await pool.end();
  }
}

run().catch(console.error);
