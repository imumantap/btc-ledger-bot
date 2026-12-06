// BTC Ledger bot — "keep the most BTC" trend follower.
//
// Protocol (agent-fun/btc-ledger/v1): stdin delivers one closed 15-minute candle per line,
// prices quoted in BTC as pBTC integers; stdout must answer exactly one JSON decision per
// line before the next line is read: {"action":"hold"} | {"action":"buy","pct":N} |
// {"action":"sell","pct":N} with N a whole percent of total holdings, 20..100.
//
// Strategy in one paragraph: per asset, stay in BTC unless the asset is in a confirmed
// uptrend against BTC — close above its 64-candle EMA (16 h) and up more than 1.5% over
// the last 32 candles (8 h). Enter with a fixed chunk of equity (30%, 20% for the more
// volatile RAY), exit the whole position when the trend breaks (close back under the EMA
// or 32-candle momentum turns negative). An equity circuit breaker exits everything if
// mark-to-market equity falls 3% from its peak and pauses entries for 32 steps. If no
// trade has filled by step 240 of 288, one small round trip guarantees the entry meets
// the minimum-trades bar. Everything is deterministic: no clocks, no randomness.
//
// The bot mirrors the replay's accounting for its own decisions: an order decided on an
// asset's candle fills at the open of that asset's next candle (15 minutes later); if the
// next candle of that asset is later than that, the order was rejected and is dropped.
// Money math is exact BigInt pBTC, mirroring the house rules (0.3% fee, floor divisions);
// indicators use float ratios of closes, which is plenty for trend signals.

const STEP_MS = 15 * 60_000;
const QTY_PER_UNIT = 10n ** 12n;
const START_PBTC = 10n ** 12n;

// --- strategy parameters (see STRATEGY.md) ---
const EMA_LEN = 64;
const MOM_LEN = 32;
const ENTER_MOM = 0.015;
const EXIT_MOM = 0;
const CHUNK_PCT = 30;
const CHUNK_PCT_RAY = 20;
const WARMUP = 64;
const BREAKER_DD = 0.03;
const BREAKER_PAUSE_STEPS = 32;
const FALLBACK_STEP = 240;
const FALLBACK_HOLD_CANDLES = 8;
const FALLBACK_PCT = 20;

const HOLD_LINE = '{"action":"hold"}';

interface PendingOrder {
  side: 'buy' | 'sell';
  amount: bigint; // buy: pBTC spend; sell: quantity (full position for pct 100)
  t: number; // close time of the candle the order was decided on
}

interface AssetBook {
  closes: number[];
  qty: bigint;
  pending: PendingOrder | null;
  latestClose: bigint;
  held: boolean;
  candlesSeen: number;
}

const books = new Map<string, AssetBook>();
let btcBalance: bigint = START_PBTC;
let peakEquity: bigint = START_PBTC;
let breakerUntilStep = -1;
let stepsSeen = 0;
let lastStepT = -1;
let filledTrades = 0;
let fallbackState: 'idle' | 'bought' | 'done' = 'idle';
let fallbackAsset = '';
let fallbackSellAtCount = 0;

function bookOf(asset: string): AssetBook {
  let b = books.get(asset);
  if (b === undefined) {
    b = { closes: [], qty: 0n, pending: null, latestClose: 0n, held: false, candlesSeen: 0 };
    books.set(asset, b);
  }
  return b;
}

function positionValue(qty: bigint, price: bigint): bigint {
  return (qty * price) / QTY_PER_UNIT;
}

function afterFee(x: bigint): bigint {
  return (x * 9970n) / 10000n;
}

function equityNow(): bigint {
  let e = btcBalance;
  for (const b of books.values()) {
    if (b.qty > 0n) e += positionValue(b.qty, b.latestClose);
  }
  return e;
}

function emaOf(xs: number[], len: number): number {
  const k = 2 / (len + 1);
  let e = xs[0]!;
  for (let i = 1; i < xs.length; i++) e = xs[i]! * k + e * (1 - k);
  return e;
}

function emaNow(b: AssetBook): number {
  const tail = b.closes.slice(-Math.max(EMA_LEN * 3, EMA_LEN));
  return emaOf(tail, EMA_LEN);
}

function momentumNow(b: AssetBook): number {
  const n = b.closes.length;
  if (n <= MOM_LEN) return NaN;
  return b.closes[n - 1]! / b.closes[n - 1 - MOM_LEN]! - 1;
}

function chunkFor(asset: string): number {
  return asset === 'RAY' ? CHUNK_PCT_RAY : CHUNK_PCT;
}

/** Settle this asset's pending order against the candle that just arrived. */
function settle(b: AssetBook, open: bigint, t: number): void {
  const p = b.pending;
  if (p === null) return;
  b.pending = null;
  if (t !== p.t + STEP_MS) return; // no candle at the next step: order was rejected
  if (p.side === 'buy') {
    const q = (afterFee(p.amount) * QTY_PER_UNIT) / open;
    if (q === 0n) return;
    btcBalance -= p.amount;
    b.qty += q;
    b.held = true;
    filledTrades += 1;
  } else {
    const gross = positionValue(p.amount, open);
    btcBalance += afterFee(gross);
    b.qty -= p.amount;
    if (b.qty <= 0n) {
      b.qty = 0n;
      b.held = false;
    }
    filledTrades += 1;
  }
}

function placeBuy(b: AssetBook, t: number, pct: number): string | null {
  const spend = (equityNow() * BigInt(pct)) / 100n;
  let waiting = 0n;
  for (const ob of books.values()) {
    if (ob.pending !== null && ob.pending.side === 'buy') waiting += ob.pending.amount;
  }
  if (spend > btcBalance - waiting) return null;
  b.pending = { side: 'buy', amount: spend, t };
  return `{"action":"buy","pct":${pct}}`;
}

function placeSellAll(b: AssetBook, t: number, close: bigint): string | null {
  if (b.qty <= 0n) return null;
  // pct 100 always closes the whole position under the house rules; record the full qty.
  const want = equityNow();
  const q = (want * QTY_PER_UNIT) / close;
  const amt = q >= b.qty ? b.qty : q;
  if (amt <= 0n) return null;
  b.pending = { side: 'sell', amount: amt, t };
  return '{"action":"sell","pct":100}';
}

function trendEntry(b: AssetBook): boolean {
  const n = b.closes.length;
  if (n < WARMUP || n < EMA_LEN) return false;
  if (b.closes[n - 1]! <= emaNow(b)) return false;
  const m = momentumNow(b);
  return !Number.isNaN(m) && m > ENTER_MOM;
}

function trendExit(b: AssetBook): boolean {
  const n = b.closes.length;
  if (n >= EMA_LEN && b.closes[n - 1]! < emaNow(b)) return true;
  const m = momentumNow(b);
  return !Number.isNaN(m) && m < EXIT_MOM;
}

function decide(asset: string, t: number, open: bigint, close: bigint): string {
  if (t !== lastStepT) {
    lastStepT = t;
    stepsSeen += 1;
  }
  const b = bookOf(asset);
  b.candlesSeen += 1;
  settle(b, open, t);
  b.latestClose = close;
  b.closes.push(Number(close));
  if (b.closes.length > 500) b.closes.shift();

  if (b.pending !== null) return HOLD_LINE;

  // equity circuit breaker
  const eq = equityNow();
  if (eq > peakEquity) peakEquity = eq;
  const dd = peakEquity > 0n ? 1 - Number(eq) / Number(peakEquity) : 0;
  const breakerOn = dd > BREAKER_DD;
  if (breakerOn && stepsSeen > breakerUntilStep) breakerUntilStep = stepsSeen + BREAKER_PAUSE_STEPS;

  if (b.held) {
    const fallbackDue = fallbackState === 'bought' && asset === fallbackAsset && b.candlesSeen >= fallbackSellAtCount;
    if (breakerOn || fallbackDue || trendExit(b)) {
      const line = placeSellAll(b, t, close);
      if (line !== null) {
        if (fallbackState === 'bought' && asset === fallbackAsset) fallbackState = 'done';
        return line;
      }
    }
    return HOLD_LINE;
  }

  // fallback round trip: guarantee at least one filled trade before the window ends
  if (fallbackState === 'idle' && filledTrades === 0 && stepsSeen >= FALLBACK_STEP) {
    // pick this asset if it is the strongest available right now; simpler: take the first
    // asset line at/after the fallback step whose momentum is the best seen this step is
    // overkill — any asset works, choose the current one if its momentum is not the worst.
    fallbackState = 'bought';
    fallbackAsset = asset;
    fallbackSellAtCount = b.candlesSeen + FALLBACK_HOLD_CANDLES;
    const line = placeBuy(b, t, FALLBACK_PCT);
    if (line !== null) return line;
    fallbackState = 'idle';
    fallbackAsset = '';
    return HOLD_LINE;
  }
  if (fallbackState === 'bought' && asset === fallbackAsset && b.candlesSeen >= fallbackSellAtCount && !b.held) {
    // buy never filled (rejected); allow a retry on a later step
    fallbackState = 'idle';
    fallbackAsset = '';
  }

  if (stepsSeen <= breakerUntilStep) return HOLD_LINE;
  if (!trendEntry(b)) return HOLD_LINE;
  return placeBuy(b, t, chunkFor(asset)) ?? HOLD_LINE;
}

function parseLine(line: string): { asset: string; t: number; open: bigint; close: bigint } | null {
  let j: unknown;
  try {
    j = JSON.parse(line);
  } catch {
    return null;
  }
  if (j === null || typeof j !== 'object') return null;
  const o = j as Record<string, unknown>;
  if (typeof o.asset !== 'string' || !Number.isSafeInteger(o.t)) return null;
  if (typeof o.open !== 'string' || typeof o.close !== 'string') return null;
  if (!/^[0-9]{1,30}$/.test(o.open) || !/^[0-9]{1,30}$/.test(o.close)) return null;
  const open = BigInt(o.open);
  const close = BigInt(o.close);
  if (open <= 0n || close <= 0n) return null;
  return { asset: o.asset, t: o.t as number, open, close };
}

async function* stdinLines(): AsyncGenerator<string> {
  let rest: Buffer = Buffer.alloc(0);
  for await (const chunk of process.stdin as AsyncIterable<Buffer>) {
    rest = rest.length === 0 ? chunk : Buffer.concat([rest, chunk]);
    for (let nl = rest.indexOf(0x0a); nl !== -1; nl = rest.indexOf(0x0a)) {
      yield rest.subarray(0, nl).toString('utf8');
      rest = rest.subarray(nl + 1);
    }
  }
  if (rest.length > 0) yield rest.toString('utf8');
}

for await (const line of stdinLines()) {
  const parsed = parseLine(line);
  const answer = parsed === null ? HOLD_LINE : decide(parsed.asset, parsed.t, parsed.open, parsed.close);
  if (!process.stdout.write(answer + '\n')) {
    await new Promise<void>((resolve) => process.stdout.once('drain', resolve));
  }
}
