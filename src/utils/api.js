// src/utils/api.js

const MAX_RETRIES = 2;
const BASE_DELAY_MS = 1500;
const INTER_REQUEST_DELAY_MS = 400;
const TODAY_CACHE_TTL_MS = 60 * 60 * 1000; // 1 hour for today's price updates
const HISTORY_CACHE_TTL_MS = 7 * 24 * 60 * 60 * 1000; // 1 week for historical data

function sleep(ms) {
    return new Promise(resolve => setTimeout(resolve, ms));
}

/**
 * Get cached stock data from localStorage.
 * - If less than 1 hour old and covers startDate: fresh cache hit.
 * - If between 1 hour and 1 week old: returns cached data with isFresh: false (older history preserved).
 * - If older than 1 week: invalidates cache.
 */
function getCached(symbol, startDate = null, { requireSplits = false } = {}) {
    try {
        const raw = localStorage.getItem(`stock_cache_${symbol}`);
        if (!raw) return null;
        const { data, splits, timestamp } = JSON.parse(raw);
        const age = Date.now() - timestamp;

        // Invalidate if older than 1 week (7 days)
        if (age >= HISTORY_CACHE_TTL_MS) {
            localStorage.removeItem(`stock_cache_${symbol}`);
            return null;
        }

        if (startDate && data) {
            const dates = Object.keys(data).sort();
            const earliestCached = dates[0];
            const reqDateStr = new Date(startDate).toISOString().split('T')[0];
            if (earliestCached && earliestCached > reqDateStr) {
                // Cached data does not go back far enough for the requested first buy date
                localStorage.removeItem(`stock_cache_${symbol}`);
                return null;
            }
        }

        const hasSplits = Array.isArray(splits);
        if (requireSplits && !hasSplits) {
            return { data, splits: null, isFresh: false, needsFullFetch: true };
        }

        if (age < TODAY_CACHE_TTL_MS) {
            console.log(`Cache hit: ${symbol} (${Math.round(age / 60000)}m old)`);
            return { data, splits: hasSplits ? splits : [], isFresh: true, needsFullFetch: false };
        }

        return { data, splits: hasSplits ? splits : [], isFresh: false, needsFullFetch: requireSplits && !hasSplits };
    } catch { /* ignore corrupt cache */ }
    return null;
}

function setCache(symbol, data, splits = []) {
    try {
        localStorage.setItem(`stock_cache_${symbol}`, JSON.stringify({ data, splits, timestamp: Date.now() }));
    } catch { /* ignore quota errors */ }
}

function mergeSplits(existing = [], incoming = []) {
    const byDate = new Map();
    [...existing, ...incoming].forEach(s => {
        if (s?.date && Number.isFinite(s.ratio) && s.ratio > 0) {
            byDate.set(s.date, { date: s.date, ratio: s.ratio });
        }
    });
    return Array.from(byDate.values()).sort((a, b) => a.date.localeCompare(b.date));
}

async function fetchLiveYahoo(symbol, startDate = null) {
    let period1 = 0;
    if (startDate) {
        const t = new Date(startDate).getTime();
        if (!isNaN(t)) {
            // Start 7 days before first buy to ensure we have a trading day price on or before buy date
            period1 = Math.max(0, Math.floor(t / 1000) - (86400 * 7));
        }
    }
    const period2 = Math.floor(Date.now() / 1000) + 86400;
    const yahooPath = `/v8/finance/chart/${symbol}?period1=${period1}&period2=${period2}&interval=1d&events=history,split&includeAdjustedClose=true`;

    for (let attempt = 0; attempt <= MAX_RETRIES; attempt++) {
        try {
            if (attempt > 0) {
                const delay = BASE_DELAY_MS * Math.pow(2, attempt - 1) + Math.random() * 500;
                console.warn(`Retrying ${symbol} (attempt ${attempt + 1}/${MAX_RETRIES + 1}) after ${Math.round(delay)}ms...`);
                await sleep(delay);
            } else {
                console.log(`Fetching live: ${symbol} [${new Date().toLocaleTimeString()}]`);
            }

            const targetUrl = `https://query1.finance.yahoo.com${yahooPath}`;
            const proxyUrl = `https://stocks-proxy.anirudhkumar.workers.dev/?${encodeURIComponent(targetUrl)}`;

            const response = await fetch(proxyUrl);
            if (response.status === 404) {
                console.warn(`Symbol not found (${symbol}): HTTP 404`);
                return null;
            }
            if (response.status === 429) {
                console.warn(`Rate limited fetching ${symbol}: HTTP 429`);
                if (attempt >= 1) return null;
                throw new Error('Proxy status 429');
            }
            if (!response.ok) throw new Error(`Proxy status ${response.status}`);

            const json = await response.json();
            const result = json.chart?.result?.[0];
            if (!result) throw new Error('No chart result in response');

            const quotes = result.indicators.quote[0];
            const timestamps = result.timestamp;

            const priceMap = {};
            if (timestamps) {
                timestamps.forEach((ts, i) => {
                    if (quotes.close[i]) {
                        const date = new Date((ts + 43200) * 1000).toISOString().split('T')[0];
                        priceMap[date] = quotes.close[i];
                    }
                });
            }

            if (Object.keys(priceMap).length === 0) throw new Error('Empty price data');
            await overlayExtendedHourPrice(symbol, priceMap);

            const splits = [];
            if (result.events?.splits) {
                Object.values(result.events.splits).forEach(s => {
                    if (!s?.date || !s.numerator || !s.denominator) return;
                    const ratio = s.numerator / s.denominator;
                    if (Number.isFinite(ratio) && ratio > 0 && Math.abs(ratio - 1) > 1e-4) {
                        const date = new Date((s.date + 43200) * 1000).toISOString().split('T')[0];
                        splits.push({ date, ratio });
                    }
                });
                splits.sort((a, b) => a.date.localeCompare(b.date));
            }

            return { data: priceMap, splits };
        } catch (e) {
            if (attempt === MAX_RETRIES) {
                console.warn(`Failed to fetch ${symbol} after ${MAX_RETRIES + 1} attempts:`, e);
                return null;
            }
        }
    }
    return null;
}

async function overlayExtendedHourPrice(symbol, priceMap) {
    try {
        const targetUrl = `https://query1.finance.yahoo.com/v8/finance/chart/${symbol}?range=1d&interval=1m&includePrePost=true`;
        const response = await fetch(`https://stocks-proxy.anirudhkumar.workers.dev/?${encodeURIComponent(targetUrl)}`);
        if (!response.ok) return;
        const json = await response.json();
        const result = json.chart?.result?.[0];
        if (!result) return;

        const closes = result.indicators?.quote?.[0]?.close || [];
        const timestamps = result.timestamp || [];
        let lastIdx = -1;
        for (let i = closes.length - 1; i >= 0; i--) {
            if (typeof closes[i] === 'number' && Number.isFinite(closes[i]) && closes[i] > 0) {
                lastIdx = i;
                break;
            }
        }
        if (lastIdx < 0 || !timestamps[lastIdx]) return;

        // Use exchange gmtoffset so late after-hours candles (e.g. 7:30 PM ET) map to the US trading date
        const gmtOffset = typeof result.meta?.gmtoffset === 'number' ? result.meta.gmtoffset : -18000;
        const extDate = new Date((timestamps[lastIdx] + gmtOffset) * 1000).toISOString().split('T')[0];
        const latestDailyDate = Object.keys(priceMap).sort().pop();
        if (!latestDailyDate || extDate >= latestDailyDate) {
            priceMap[extDate] = closes[lastIdx];
        }
    } catch { /* keep daily closes if extended-hours feed is unavailable */ }
}

async function fetchStockEntry(symbol, startDate = null, { requireSplits = false } = {}) {
    const cached = getCached(symbol, startDate, { requireSplits });
    if (cached && cached.isFresh) {
        return { data: cached.data, splits: cached.splits || [] };
    }

    // If we have older cached history (< 1 week old) with split metadata, only fetch recent 7 days
    let fetchStartDate = startDate;
    if (cached && !cached.isFresh && !cached.needsFullFetch && cached.data) {
        const recentDate = new Date();
        recentDate.setDate(recentDate.getDate() - 7);
        fetchStartDate = recentDate.toISOString().split('T')[0];
    }

    const live = await fetchLiveYahoo(symbol, fetchStartDate);
    if (live) {
        const prevSplits = cached?.splits || [];
        const hasNewSplit = !cached?.needsFullFetch && live.splits.some(
            s => !prevSplits.some(p => p.date === s.date)
        );
        if (hasNewSplit && fetchStartDate !== startDate) {
            const full = await fetchLiveYahoo(symbol, startDate);
            if (full) {
                setCache(symbol, full.data, full.splits);
                return full;
            }
        }
        const mergedData = (cached && !cached.needsFullFetch && cached.data) ? { ...cached.data, ...live.data } : live.data;
        const mergedSplits = mergeSplits(prevSplits, live.splits);
        setCache(symbol, mergedData, mergedSplits);
        return { data: mergedData, splits: mergedSplits };
    }

    if (cached && cached.data) {
        return { data: cached.data, splits: cached.splits || [] };
    }

    return null;
}

export async function fetchStockData(symbol, startDate = null, options = {}) {
    const entry = await fetchStockEntry(symbol, startDate, options);
    return entry ? entry.data : null;
}

/**
 * Hydrate fresh cached prices synchronously (0 network calls, 0 delay).
 */
export function getCachedStockMap(symbols, startDates = {}) {
    const map = {};
    for (const symbol of symbols) {
        const cached = getCached(symbol, startDates[symbol] || null);
        if (cached && cached.isFresh && cached.data) {
            map[symbol] = cached.data;
        }
    }
    return map;
}

export function getCachedSplitsMap(symbols, startDates = {}) {
    const map = {};
    for (const symbol of symbols) {
        const cached = getCached(symbol, startDates[symbol] || null, { requireSplits: true });
        if (cached && Array.isArray(cached.splits)) {
            map[symbol] = cached.splits;
        }
    }
    return map;
}

/**
 * Fetch multiple symbols sequentially, skipping delays for cache hits.
 */
export async function fetchStockDataSequential(symbols, existingData = {}, startDates = {}, onSymbolLoaded = null, options = {}) {
    const { requireSplits = false } = options;
    const results = {};
    const toFetch = [];

    for (const symbol of symbols) {
        const startDate = startDates[symbol] || null;
        const cached = getCached(symbol, startDate, { requireSplits });

        if (existingData[symbol] && (!requireSplits || (cached && Array.isArray(cached.splits)))) {
            if (startDate) {
                const existingDates = Object.keys(existingData[symbol]).sort();
                const earliestDate = existingDates[0];
                const reqDateStr = new Date(startDate).toISOString().split('T')[0];
                if (earliestDate && earliestDate <= reqDateStr) {
                    continue;
                }
            } else {
                continue;
            }
        }

        if (cached && cached.isFresh && cached.data) {
            results[symbol] = cached.data;
            if (typeof onSymbolLoaded === 'function' && cached.splits) {
                onSymbolLoaded(symbol, cached.data, cached.splits);
            }
            continue;
        }

        toFetch.push({ symbol, startDate });
    }

    for (let i = 0; i < toFetch.length; i++) {
        const { symbol, startDate } = toFetch[i];
        const entry = await fetchStockEntry(symbol, startDate, { requireSplits });
        if (entry) {
            results[symbol] = entry.data;
            if (typeof onSymbolLoaded === 'function') {
                onSymbolLoaded(symbol, entry.data, entry.splits);
            }
        }

        if (i < toFetch.length - 1) {
            await sleep(INTER_REQUEST_DELAY_MS);
        }
    }

    return results;
}
