// src/utils/api.js

const MAX_RETRIES = 2;
const BASE_DELAY_MS = 1500;
const INTER_REQUEST_DELAY_MS = 400;
const TODAY_CACHE_TTL_MS = 60 * 60 * 1000; // 1 hour for today's price updates
const HISTORY_CACHE_TTL_MS = 7 * 24 * 60 * 60 * 1000; // 1 week for historical data
const EXT_CACHE_TTL_MS = 5 * 60 * 1000; // 5 minutes for extended-hours quotes

function sleep(ms) {
    return new Promise(resolve => setTimeout(resolve, ms));
}

/**
 * Get cached stock data from localStorage.
 * - If less than 1 hour old and covers startDate: fresh cache hit.
 * - If between 1 hour and 1 week old: returns cached data with isFresh: false (older history preserved).
 * - If older than 1 week: invalidates cache.
 */
function getCached(symbol, startDate = null) {
    try {
        const raw = localStorage.getItem(`stock_cache_${symbol}`);
        if (!raw) return null;
        const { data, timestamp } = JSON.parse(raw);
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

        if (age < TODAY_CACHE_TTL_MS) {
            console.log(`Cache hit: ${symbol} (${Math.round(age / 60000)}m old)`);
            return { data, isFresh: true };
        }

        return { data, isFresh: false };
    } catch { /* ignore corrupt cache */ }
    return null;
}

function setCache(symbol, data) {
    try {
        localStorage.setItem(`stock_cache_${symbol}`, JSON.stringify({ data, timestamp: Date.now() }));
    } catch { /* ignore quota errors */ }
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
    const yahooPath = `/v8/finance/chart/${symbol}?period1=${period1}&period2=${period2}&interval=1d&events=history&includeAdjustedClose=true`;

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
            return priceMap;
        } catch (e) {
            if (attempt === MAX_RETRIES) {
                console.warn(`Failed to fetch ${symbol} after ${MAX_RETRIES + 1} attempts:`, e);
                return null;
            }
        }
    }
    return null;
}

export async function fetchStockData(symbol, startDate = null) {
    const cached = getCached(symbol, startDate);
    if (cached && cached.isFresh) {
        return cached.data;
    }

    // If we have older cached history (< 1 week old), only fetch recent 7 days to refresh today
    let fetchStartDate = startDate;
    if (cached && !cached.isFresh && cached.data) {
        const recentDate = new Date();
        recentDate.setDate(recentDate.getDate() - 7);
        fetchStartDate = recentDate.toISOString().split('T')[0];
    }

    const live = await fetchLiveYahoo(symbol, fetchStartDate);
    if (live) {
        const merged = (cached && cached.data) ? { ...cached.data, ...live } : live;
        setCache(symbol, merged);
        return merged;
    }

    if (cached && cached.data) {
        return cached.data;
    }

    return null;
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

/**
 * Fetch multiple symbols sequentially, skipping delays for cache hits.
 */
export async function fetchStockDataSequential(symbols, existingData = {}, startDates = {}, onSymbolLoaded = null) {
    const results = {};
    const toFetch = [];

    for (const symbol of symbols) {
        const startDate = startDates[symbol] || null;

        if (existingData[symbol]) {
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

        const cached = getCached(symbol, startDate);
        if (cached && cached.isFresh && cached.data) {
            results[symbol] = cached.data;
            continue;
        }

        toFetch.push({ symbol, startDate });
    }

    for (let i = 0; i < toFetch.length; i++) {
        const { symbol, startDate } = toFetch[i];
        const data = await fetchStockData(symbol, startDate);
        if (data) {
            results[symbol] = data;
            if (typeof onSymbolLoaded === 'function') {
                onSymbolLoaded(symbol, data);
            }
        }

        if (i < toFetch.length - 1) {
            await sleep(INTER_REQUEST_DELAY_MS);
        }
    }

    return results;
}

function getCachedExtendedQuote(symbol) {
    try {
        const raw = localStorage.getItem(`ext_cache_${symbol}`);
        if (!raw) return null;
        const { data, timestamp } = JSON.parse(raw);
        if (Date.now() - timestamp < EXT_CACHE_TTL_MS && data) {
            return data;
        }
    } catch { /* ignore corrupt cache */ }
    return null;
}

function setCachedExtendedQuote(symbol, data) {
    try {
        localStorage.setItem(`ext_cache_${symbol}`, JSON.stringify({ data, timestamp: Date.now() }));
    } catch { /* ignore quota errors */ }
}

/**
 * Fetch latest pre-market / regular / after-hours quote via Yahoo 1m chart with includePrePost=true.
 * Uses exchange gmtoffset so late after-hours candles (e.g. 7:30 PM ET) map to the US trading date.
 */
export async function fetchExtendedQuote(symbol) {
    const cached = getCachedExtendedQuote(symbol);
    if (cached) return cached;

    const targetUrl = `https://query1.finance.yahoo.com/v8/finance/chart/${symbol}?range=1d&interval=1m&includePrePost=true`;
    const proxyUrl = `https://stocks-proxy.anirudhkumar.workers.dev/?${encodeURIComponent(targetUrl)}`;

    try {
        const response = await fetch(proxyUrl);
        if (!response.ok) return null;
        const json = await response.json();
        const result = json.chart?.result?.[0];
        if (!result) return null;

        const closes = result.indicators?.quote?.[0]?.close || [];
        const timestamps = result.timestamp || [];
        let lastIdx = -1;
        for (let i = closes.length - 1; i >= 0; i--) {
            if (typeof closes[i] === 'number' && Number.isFinite(closes[i]) && closes[i] > 0) {
                lastIdx = i;
                break;
            }
        }
        if (lastIdx < 0 || !timestamps[lastIdx]) return null;

        const ts = timestamps[lastIdx];
        const meta = result.meta || {};
        const gmtOffset = typeof meta.gmtoffset === 'number' ? meta.gmtoffset : -18000;
        const date = new Date((ts + gmtOffset) * 1000).toISOString().split('T')[0];

        const periods = meta.currentTradingPeriod || {};
        let session = 'regular';
        if (periods.post && ts > periods.regular?.end) session = 'post';
        else if (periods.pre && periods.regular && ts < periods.regular.start) session = 'pre';

        const quote = {
            price: closes[lastIdx],
            date,
            timestamp: ts,
            regularPrice: typeof meta.regularMarketPrice === 'number' ? meta.regularMarketPrice : null,
            session,
        };
        setCachedExtendedQuote(symbol, quote);
        return quote;
    } catch (e) {
        console.warn(`Failed to fetch extended quote for ${symbol}:`, e);
        return null;
    }
}

export async function fetchExtendedQuotesSequential(symbols, onQuoteLoaded = null) {
    const results = {};
    for (let i = 0; i < symbols.length; i++) {
        const symbol = symbols[i];
        const hadCache = Boolean(getCachedExtendedQuote(symbol));
        const quote = await fetchExtendedQuote(symbol);
        if (quote) {
            results[symbol] = quote;
            if (typeof onQuoteLoaded === 'function') {
                onQuoteLoaded(symbol, quote);
            }
        }
        if (!hadCache && i < symbols.length - 1) {
            await sleep(INTER_REQUEST_DELAY_MS);
        }
    }
    return results;
}
