const SWEEP_MONEY_MARKET_TICKERS = new Set([
    'SWVXX', 'SWGXX', 'SNVXX', 'SWTXX', 'SWYXX', 'SNAXX',
    'SPAXX', 'FDRXX', 'FZFXX', 'SPRXX', 'FCASH',
    'VMFXX', 'VMMXX', 'VUSXX', 'VMRXX',
    'TTTXX', 'TFDXX', 'MMDA', 'QACDS', 'QUBCQ'
]);

const SHORT_MONTHS = {
    jan: 0, feb: 1, mar: 2, apr: 3, may: 4, jun: 5,
    jul: 6, aug: 7, sep: 8, oct: 9, nov: 10, dec: 11
};

const INTERVAL_MERGE_GAP_DAYS = 45;
const LOT_MATCH_WINDOW_DAYS = 5;
const DRIP_PAIR_WINDOW_DAYS = 5;

/**
 * RFC-4180 compliant CSV line parser handling escaped quotes, empty fields,
 * apostrophes inside values, and commas inside quoted fields.
 */
export function parseCSVLine(line) {
    const result = [];
    let current = '';
    let inQuotes = false;

    for (let i = 0; i < line.length; i++) {
        const ch = line[i];
        if (inQuotes) {
            if (ch === '"') {
                if (i + 1 < line.length && line[i + 1] === '"') {
                    current += '"';
                    i++;
                } else {
                    inQuotes = false;
                }
            } else {
                current += ch;
            }
        } else if (ch === '"') {
            inQuotes = true;
        } else if (ch === ',') {
            result.push(current.trim());
            current = '';
        } else {
            current += ch;
        }
    }
    result.push(current.trim());
    return result;
}

/**
 * Parse currency / quantity strings like "$1,805.00", "($536.83)", "1,234.56-", "-0.00".
 * Returns NaN for blank or non-numeric placeholders.
 */
export function parseTransactionNumber(val) {
    if (typeof val === 'number') return Number.isFinite(val) ? val : NaN;
    if (val === null || val === undefined) return NaN;

    let s = String(val).trim();
    if (!s || s === '--' || s === '-' || s.toUpperCase() === 'N/A') return NaN;

    let negative = false;
    if (s.startsWith('(') && s.endsWith(')')) {
        negative = true;
        s = s.slice(1, -1).trim();
    }
    if (s.endsWith('-')) {
        negative = true;
        s = s.slice(0, -1).trim();
    }
    if (s.startsWith('-')) {
        negative = true;
        s = s.slice(1).trim();
    } else if (s.startsWith('+')) {
        s = s.slice(1).trim();
    }

    s = s.replace(/[$,%\s]/g, '');
    if (!s) return NaN;

    const num = Number(s);
    if (!Number.isFinite(num)) return NaN;
    return negative ? -Math.abs(num) : num;
}

function formatDateUTC(year, month, day) {
    if (month < 1 || month > 12 || day < 1 || day > 31) return '';
    const d = new Date(Date.UTC(year, month - 1, day));
    if (
        d.getUTCFullYear() !== year ||
        d.getUTCMonth() !== month - 1 ||
        d.getUTCDate() !== day
    ) {
        return '';
    }
    return d.toISOString().split('T')[0];
}

function normalizeTwoDigitYear(yy) {
    return yy >= 70 ? 1900 + yy : 2000 + yy;
}

/**
 * Parse brokerage transaction dates to strict YYYY-MM-DD (UTC-safe).
 * Handles Schwab's "10/15/2026 as of 10/14/2026" by choosing the trade date after "as of".
 */
export function parseTransactionDate(raw) {
    if (!raw) return '';
    let s = String(raw).trim().replace(/^"+|"+$/g, '');
    if (!s) return '';

    const asOfMatch = s.match(/as\s+of\s+(.+)$/i);
    if (asOfMatch) {
        s = asOfMatch[1].trim();
    }

    // ISO YYYY-MM-DD (optionally with timestamp)
    const isoMatch = s.match(/^(\d{4})-(\d{1,2})-(\d{1,2})(?:[T\s].*)?$/);
    if (isoMatch) {
        return formatDateUTC(Number(isoMatch[1]), Number(isoMatch[2]), Number(isoMatch[3]));
    }

    // US MM/DD/YYYY or MM/DD/YY (optionally with timestamp)
    const usMatch = s.match(/^(\d{1,2})\/(\d{1,2})\/(\d{2,4})(?:\s.*)?$/);
    if (usMatch) {
        const yearRaw = Number(usMatch[3]);
        const year = yearRaw < 100 ? normalizeTwoDigitYear(yearRaw) : yearRaw;
        return formatDateUTC(year, Number(usMatch[1]), Number(usMatch[2]));
    }

    // DD-MMM-YYYY or DD MMM YYYY
    const dmyMatch = s.match(/^(\d{1,2})[\s-]+([A-Za-z]{3})[A-Za-z]*[\s,-]+(\d{2,4})$/);
    if (dmyMatch) {
        const mo = SHORT_MONTHS[dmyMatch[2].toLowerCase()];
        if (mo !== undefined) {
            const yearRaw = Number(dmyMatch[3]);
            const year = yearRaw < 100 ? normalizeTwoDigitYear(yearRaw) : yearRaw;
            return formatDateUTC(year, mo + 1, Number(dmyMatch[1]));
        }
    }

    // MMM DD, YYYY
    const mdyMatch = s.match(/^([A-Za-z]{3})[A-Za-z]*\s+(\d{1,2}),?\s+(\d{2,4})$/);
    if (mdyMatch) {
        const mo = SHORT_MONTHS[mdyMatch[1].toLowerCase()];
        if (mo !== undefined) {
            const yearRaw = Number(mdyMatch[3]);
            const year = yearRaw < 100 ? normalizeTwoDigitYear(yearRaw) : yearRaw;
            return formatDateUTC(year, mo + 1, Number(mdyMatch[2]));
        }
    }

    return '';
}

function daysBetween(dateA, dateB) {
    const tA = Date.parse(`${dateA}T00:00:00Z`);
    const tB = Date.parse(`${dateB}T00:00:00Z`);
    if (Number.isNaN(tA) || Number.isNaN(tB)) return Infinity;
    return Math.round((tB - tA) / 86400000);
}

function normalizeHeader(h) {
    return String(h || '')
        .replace(/^\uFEFF/, '')
        .replace(/"/g, '')
        .toLowerCase()
        .replace(/\s+/g, ' ')
        .trim();
}

export function normalizeTicker(symbol) {
    return String(symbol || '')
        .trim()
        .toUpperCase()
        .replace(/[./]/g, '-');
}

function isEquitySymbol(rawSymbol, knownLotNormalized = new Set()) {
    const sym = String(rawSymbol || '').trim().toUpperCase();
    if (!sym) return false;
    if (/\s/.test(sym)) return false; // Option contract strings contain spaces
    if (/^\d+$/.test(sym)) return false; // Pure numeric IDs
    if (sym.length > 10) return false;
    if (sym.length === 9 && /\d/.test(sym) && /[A-Z]/.test(sym)) return false; // Likely CUSIP
    if (!/^[A-Z][A-Z0-9./-]*$/.test(sym)) return false;

    const normalized = normalizeTicker(sym);
    if (SWEEP_MONEY_MARKET_TICKERS.has(normalized) && !knownLotNormalized.has(normalized)) {
        return false;
    }
    return true;
}

const DATE_HEADERS = [
    'trade date', 'activity date', 'transaction date', 'date',
    'post date', 'posting date', 'effective date', 'settlement date', 'settle date'
];
const ACTION_HEADERS = [
    'action', 'transaction type', 'activity type', 'transaction', 'activity', 'type', 'trans code'
];
const SYMBOL_HEADERS = [
    'symbol', 'ticker', 'ticker symbol', 'security symbol', 'underlying symbol'
];
const DESC_HEADERS = [
    'description', 'security description', 'security name', 'security', 'name', 'memo', 'details'
];
const QTY_HEADERS = [
    'quantity', 'shares', 'qty', 'units', 'share quantity', 'number of shares'
];
const PRICE_HEADERS = [
    'price', 'unit price', 'trade price', 'price per share', 'share price',
    'fairmarketvalueprice', 'fair market value', 'fmv'
];
const FEES_HEADERS = [
    'fees & comm', 'commission/fees', 'fees & commissions', 'commissions & fees',
    'commission', 'fees', 'fee'
];
const AMOUNT_HEADERS = [
    'amount', 'net amount', 'total amount', 'principal', 'proceeds', 'total', 'cash amount'
];

function findColumnIndex(headers, aliases) {
    for (const alias of aliases) {
        const idx = headers.indexOf(alias);
        if (idx !== -1) return idx;
    }
    return -1;
}

function findHeaderRow(lines) {
    const scanLimit = Math.min(lines.length, 30);
    for (let i = 0; i < scanLimit; i++) {
        const rawLine = lines[i].replace(/^\uFEFF/, '').trim();
        if (!rawLine) continue;
        const cols = parseCSVLine(rawLine).map(normalizeHeader);
        if (cols.length < 3) continue;

        const hasDate = findColumnIndex(cols, DATE_HEADERS) !== -1;
        const hasAction = findColumnIndex(cols, ACTION_HEADERS) !== -1;
        const hasSymbolOrDesc =
            findColumnIndex(cols, SYMBOL_HEADERS) !== -1 ||
            findColumnIndex(cols, DESC_HEADERS) !== -1;

        if (hasDate && hasAction && hasSymbolOrDesc) {
            return { index: i, headers: cols };
        }
    }
    return null;
}

/**
 * Auto-detect whether a CSV file is a lots CSV, a transaction history CSV, a mutual funds CSV, or unknown.
 */
export function detectCSVKind(content) {
    if (!content || typeof content !== 'string') return 'unknown';
    const lines = content.split(/\r\n|\n|\r/);
    const scanLimit = Math.min(lines.length, 30);

    for (let i = 0; i < scanLimit; i++) {
        const rawLine = lines[i].replace(/^\uFEFF/, '').trim();
        if (!rawLine) continue;
        const cols = parseCSVLine(rawLine).map(normalizeHeader);
        if (cols.includes('open date') && cols.includes('quantity') && cols.includes('cost basis')) {
            return 'lots';
        }
    }

    if (findHeaderRow(lines)) {
        return 'transactions';
    }

    for (let i = 0; i < scanLimit; i++) {
        const rawLine = lines[i].replace(/^\uFEFF/, '').trim();
        if (!rawLine) continue;
        const cols = (!rawLine.includes(',') && rawLine.includes('\t')
            ? rawLine.split('\t')
            : parseCSVLine(rawLine)
        ).map(normalizeHeader);
        const hasYahooSymbol = cols.includes('yahoo symbol');
        const hasFundAndSymbol =
            (cols.includes('fund') || cols.includes('fund name') || cols.includes('scheme') || cols.includes('scheme name')) &&
            (cols.includes('symbol') || cols.includes('ticker'));
        const hasValueOrUnits =
            cols.includes('amount') ||
            cols.includes('current value') ||
            cols.includes('market value') ||
            cols.includes('value') ||
            cols.includes('units') ||
            cols.includes('quantity') ||
            cols.includes('qty');

        if ((hasYahooSymbol || hasFundAndSymbol) && hasValueOrUnits) {
            return 'mf';
        }
    }

    return 'unknown';
}

export function detectBroker(preambleText, headers, filename = '') {
    const combined = `${preambleText} ${filename}`.toLowerCase();
    if (combined.includes('schwab') || headers.includes('fees & comm')) {
        return 'Schwab';
    }
    if (
        combined.includes('u.s. bank') ||
        combined.includes('us bank') ||
        combined.includes('usbank') ||
        combined.includes('us_bank') ||
        combined.includes('us-bank') ||
        combined.includes('u.s. bancorp') ||
        combined.includes('usbancorp') ||
        combined.includes('usbi') ||
        /(^|[^a-z])usb([^a-z]|$)/i.test(filename)
    ) {
        return 'U.S. Bank';
    }
    return 'Broker';
}

export function parseSplitRatio(description) {
    if (!description) return null;
    const text = String(description);
    const match = text.match(/\b(\d+(?:\.\d+)?)\s*(?:-\s*for\s*-|\s+for\s+|:)\s*(\d+(?:\.\d+)?)\b/i);
    if (!match) return null;
    const num = Number(match[1]);
    const den = Number(match[2]);
    if (num > 0 && den > 0 && num !== den) {
        return num / den;
    }
    return null;
}

function extractTradeFromDescription(description) {
    if (!description) return null;
    const s = String(description).trim();
    const match = s.match(/^(BOUGHT|BUY|SOLD|SELL)\s+([\d,]+(?:\.\d+)?)\s+(?:SHS?|SHARES?)?\s*([A-Z]{1,6}(?:[./-][A-Z])?)\b(?:\s*(?:@|AT)\s*\$?([\d,]+(?:\.\d+)?))?/i);
    if (!match) return null;
    const verb = match[1].toUpperCase();
    return {
        action: verb.startsWith('BUY') || verb.startsWith('BOUGHT') ? 'BUY' : 'SELL',
        qty: parseTransactionNumber(match[2]),
        symbol: match[3].toUpperCase(),
        price: match[4] ? parseTransactionNumber(match[4]) : NaN
    };
}

export function classifyAction(rawAction, description = '', qty = NaN) {
    const a = String(rawAction || '').toLowerCase().replace(/\s+/g, ' ').trim();
    const d = String(description || '').toLowerCase();
    const hasQty = Number.isFinite(qty) && Math.abs(qty) > 0;

    if (!a) return { type: 'IGNORE', isReinvest: false };

    // Explicitly ignore cash transfers, wires, journals, security transfers, option/sweep noise
    if (
        /\b(journal|transfer|acat|wire|moneylink|money link|ach|deposit|withdrawal|check|atm|bank interest|credit interest|margin interest|service fee|advisor fee|management fee|adr mgmt fee|sweep|auto sweep|merger|spinoff|spin-off|name change|symbol change|cusip change)\b/.test(a) &&
        !/\b(reinvest|lapse|vest|release|espp|buy|sell|dividend)\b/.test(a)
    ) {
        return { type: 'IGNORE', isReinvest: false };
    }

    // Foreign tax / withholding
    if (/\b(foreign tax|nra tax|tax withheld|backup withholding|withholding tax)\b/.test(a)) {
        return { type: 'FEE_TAX', isReinvest: false };
    }

    // Options actions we don't model as stock lots
    if (/\b(buy to open|sell to open|assigned|expired|option)\b/.test(a)) {
        return { type: 'IGNORE', isReinvest: false };
    }

    // Stock splits
    if (/\b(stock split|reverse split|forward split|fwd split|split)\b/.test(a)) {
        return { type: 'SPLIT', isReinvest: false };
    }

    // DRIP / Reinvestment rows
    if (/\b(reinvest shares|share reinvest|drip)\b/.test(a)) {
        return { type: hasQty ? 'BUY' : 'IGNORE', isReinvest: true };
    }
    if (/\b(reinvest dividend|qual div reinvest|dividend reinvest|dividend reinvestment|reinvestment)\b/.test(a)) {
        return hasQty
            ? { type: 'BUY', isReinvest: true }
            : { type: 'DIVIDEND', isReinvest: true };
    }

    // Equity award acquisitions (RSU vest / lapse, ESPP purchase)
    if (/\b(lapse|vest|stock plan release|espp|employee stock purchase)\b/.test(a)) {
        return hasQty ? { type: 'BUY', isReinvest: false } : { type: 'IGNORE', isReinvest: false };
    }

    // Standard Buy / Sell
    if (/^(buy|bought|purchase|you bought|buy to cover|market buy|limit buy)\b/.test(a) || a === 'bot') {
        return hasQty ? { type: 'BUY', isReinvest: false } : { type: 'IGNORE', isReinvest: false };
    }
    if (/^(sell|sold|sale|you sold|sell to close|redemption|market sell|limit sell)\b/.test(a) || a === 'sld') {
        return hasQty ? { type: 'SELL', isReinvest: false } : { type: 'IGNORE', isReinvest: false };
    }

    // Dividends & Capital Gain Distributions
    if (
        /\b(cash dividend|qualified dividend|non-qualified div|ordinary dividend|special dividend|pr yr cash div|pr yr div|prior year div|adr div|dividend|short term cap gain|long term cap gain|cap gain|capital gain|stcg|ltcg)\b/.test(a) ||
        a === 'div' || a === 'cdiv'
    ) {
        return { type: 'DIVIDEND', isReinvest: false };
    }

    // U.S. Bank generic equity action fallback based on description
    if (/\b(trade|security|investment|equity|stock)\b/.test(a) && hasQty) {
        if (/\b(bought|buy|purchase)\b/.test(d)) return { type: 'BUY', isReinvest: false };
        if (/\b(sold|sell|sale)\b/.test(d)) return { type: 'SELL', isReinvest: false };
    }

    return { type: 'IGNORE', isReinvest: false };
}

function mergeBrokerIntervals(intervalsByBroker) {
    const merged = {};
    Object.entries(intervalsByBroker).forEach(([broker, intervals]) => {
        const sorted = [...intervals].sort((a, b) => a.startDate.localeCompare(b.startDate));
        const out = [];
        for (const interval of sorted) {
            if (out.length === 0) {
                out.push({ ...interval });
                continue;
            }
            const prev = out[out.length - 1];
            const gap = daysBetween(prev.endDate, interval.startDate);
            if (gap <= INTERVAL_MERGE_GAP_DAYS) {
                if (interval.endDate > prev.endDate) prev.endDate = interval.endDate;
            } else {
                out.push({ ...interval });
            }
        }
        merged[broker] = out;
    });
    return merged;
}

/**
 * Parse one or more brokerage transaction history CSV files (Schwab, U.S. Bank, generic).
 */
export function processTransactionFiles(filesData, knownLotSymbols = new Set()) {
    const knownLotNormalized = new Set(Array.from(knownLotSymbols, normalizeTicker));
    const allTransactions = [];
    const filesMeta = [];
    const rawIntervalsByBroker = {};
    const seenSignatures = new Set();

    (filesData || []).forEach((file, fileIdx) => {
        if (!file || !file.content || typeof file.content !== 'string') return;
        const lines = file.content.split(/\r\n|\n|\r/);
        const headerInfo = findHeaderRow(lines);

        if (!headerInfo) {
            filesMeta.push({
                filename: file.filename,
                broker: detectBroker(lines.slice(0, 5).join(' '), [], file.filename),
                startDate: null,
                endDate: null,
                totalRows: 0,
                effectiveRows: 0,
                ignoredRows: 0,
                duplicateRows: 0,
                error: 'Could not recognize transaction CSV headers'
            });
            return;
        }

        const { index: headerIndex, headers } = headerInfo;
        const preamble = lines.slice(0, headerIndex).join(' ');
        const broker = detectBroker(preamble, headers, file.filename);

        const colMap = {
            date: findColumnIndex(headers, DATE_HEADERS),
            action: findColumnIndex(headers, ACTION_HEADERS),
            symbol: findColumnIndex(headers, SYMBOL_HEADERS),
            description: findColumnIndex(headers, DESC_HEADERS),
            qty: findColumnIndex(headers, QTY_HEADERS),
            price: findColumnIndex(headers, PRICE_HEADERS),
            fees: findColumnIndex(headers, FEES_HEADERS),
            amount: findColumnIndex(headers, AMOUNT_HEADERS)
        };

        let minDate = null;
        let maxDate = null;
        let totalRows = 0;
        let effectiveRows = 0;
        let ignoredRows = 0;
        let duplicateRows = 0;
        const fileOccurrenceCount = new Map();

        for (let i = headerIndex + 1; i < lines.length; i++) {
            const line = lines[i].replace(/^\uFEFF/, '').trim();
            if (!line) continue;

            const lowerLine = line.toLowerCase().replace(/"/g, '');
            if (lowerLine.startsWith('transactions total') || lowerLine.startsWith('total,') || lowerLine.startsWith('total ')) {
                continue;
            }

            const cols = parseCSVLine(line);
            const rawDate = colMap.date >= 0 ? cols[colMap.date] : '';
            const date = parseTransactionDate(rawDate);
            if (!date) continue;

            totalRows++;
            if (!minDate || date < minDate) minDate = date;
            if (!maxDate || date > maxDate) maxDate = date;

            let rawAction = colMap.action >= 0 ? (cols[colMap.action] || '') : '';
            let rawSymbol = colMap.symbol >= 0 ? (cols[colMap.symbol] || '') : '';
            const description = colMap.description >= 0 ? (cols[colMap.description] || '') : '';
            let qty = colMap.qty >= 0 ? parseTransactionNumber(cols[colMap.qty]) : NaN;
            let price = colMap.price >= 0 ? parseTransactionNumber(cols[colMap.price]) : NaN;
            const feesRaw = colMap.fees >= 0 ? parseTransactionNumber(cols[colMap.fees]) : NaN;
            const fees = Number.isFinite(feesRaw) ? Math.abs(feesRaw) : 0;
            const amountRaw = colMap.amount >= 0 ? parseTransactionNumber(cols[colMap.amount]) : NaN;

            // Optional fallback when U.S. Bank combines trade details into Description
            if (!rawSymbol && description) {
                const parsed = extractTradeFromDescription(description);
                if (parsed) {
                    if (!rawAction) rawAction = parsed.action;
                    rawSymbol = parsed.symbol;
                    if (!Number.isFinite(qty)) qty = parsed.qty;
                    if (!Number.isFinite(price) && Number.isFinite(parsed.price)) price = parsed.price;
                }
            }

            const { type, isReinvest } = classifyAction(rawAction, description, qty);
            if (type === 'IGNORE') {
                ignoredRows++;
                continue;
            }

            if (!isEquitySymbol(rawSymbol, knownLotNormalized)) {
                ignoredRows++;
                continue;
            }

            const symbol = normalizeTicker(rawSymbol);
            let txQty = Number.isFinite(qty) ? qty : 0;
            let txAmount = Number.isFinite(amountRaw) ? amountRaw : 0;
            let txPrice = Number.isFinite(price) ? Math.abs(price) : 0;

            if (type === 'BUY') {
                txQty = Math.abs(txQty);
                if (txQty <= 0) {
                    ignoredRows++;
                    continue;
                }
                const cost = Number.isFinite(amountRaw) && Math.abs(amountRaw) > 0
                    ? Math.abs(amountRaw)
                    : txQty * txPrice + fees;
                txAmount = -cost;
                if (txPrice <= 0 && cost > 0) txPrice = cost / txQty;
            } else if (type === 'SELL') {
                txQty = Math.abs(txQty);
                if (txQty <= 0) {
                    ignoredRows++;
                    continue;
                }
                const proceeds = Number.isFinite(amountRaw) && Math.abs(amountRaw) > 0
                    ? Math.abs(amountRaw)
                    : Math.max(0, txQty * txPrice - fees);
                txAmount = proceeds;
                if (txPrice <= 0 && proceeds > 0) txPrice = proceeds / txQty;
            } else if (type === 'DIVIDEND') {
                if (!Number.isFinite(amountRaw) || amountRaw === 0) {
                    ignoredRows++;
                    continue;
                }
                txAmount = amountRaw;
                txQty = 0;
            } else if (type === 'FEE_TAX') {
                if (!Number.isFinite(amountRaw) || amountRaw === 0) {
                    ignoredRows++;
                    continue;
                }
                txAmount = -Math.abs(amountRaw);
                txQty = 0;
            } else if (type === 'SPLIT') {
                txAmount = 0;
            }

            const baseSig = [
                broker,
                date,
                type,
                symbol,
                txQty.toFixed(6),
                txAmount.toFixed(2),
                fees.toFixed(2)
            ].join('|');

            const occ = fileOccurrenceCount.get(baseSig) || 0;
            fileOccurrenceCount.set(baseSig, occ + 1);
            const dedupKey = `${baseSig}#${occ}`;

            if (seenSignatures.has(dedupKey)) {
                duplicateRows++;
                continue;
            }
            seenSignatures.add(dedupKey);

            allTransactions.push({
                id: `tx-${fileIdx}-${i}`,
                sourceFile: file.filename,
                broker,
                date,
                type,
                isReinvest,
                symbol,
                rawAction,
                description,
                qty: txQty,
                price: txPrice,
                fees,
                amount: txAmount,
                splitRatio: type === 'SPLIT' ? parseSplitRatio(description) : null
            });
            effectiveRows++;
        }

        if (minDate && maxDate) {
            if (!rawIntervalsByBroker[broker]) rawIntervalsByBroker[broker] = [];
            rawIntervalsByBroker[broker].push({ startDate: minDate, endDate: maxDate });
        }

        filesMeta.push({
            filename: file.filename,
            broker,
            startDate: minDate,
            endDate: maxDate,
            totalRows,
            effectiveRows,
            ignoredRows,
            duplicateRows,
            error: null
        });
    });

    const typeOrder = { SPLIT: 0, BUY: 1, SELL: 2, DIVIDEND: 3, FEE_TAX: 4 };
    allTransactions.sort((a, b) => {
        if (a.date !== b.date) return a.date.localeCompare(b.date);
        const orderDiff = (typeOrder[a.type] ?? 9) - (typeOrder[b.type] ?? 9);
        if (orderDiff !== 0) return orderDiff;
        return a.id.localeCompare(b.id);
    });

    const brokerIntervals = mergeBrokerIntervals(rawIntervalsByBroker);
    const validFileMetas = filesMeta.filter(m => m.startDate && m.endDate);
    const startDate = validFileMetas.length > 0
        ? validFileMetas.reduce((min, m) => (m.startDate < min ? m.startDate : min), validFileMetas[0].startDate)
        : null;
    const endDate = validFileMetas.length > 0
        ? validFileMetas.reduce((max, m) => (m.endDate > max ? m.endDate : max), validFileMetas[0].endDate)
        : null;
    const brokers = Array.from(new Set(validFileMetas.map(m => m.broker))).sort();

    return {
        transactions: allTransactions,
        filesMeta,
        brokerIntervals,
        coverage: {
            startDate,
            endDate,
            txCount: allTransactions.length,
            tradeCount: allTransactions.filter(t => t.type === 'BUY' || t.type === 'SELL').length,
            dividendCount: allTransactions.filter(t => t.type === 'DIVIDEND').length,
            brokers,
            fileCount: filesMeta.length
        }
    };
}

function snapCleanSplitRatio(ratio) {
    if (!Number.isFinite(ratio) || ratio <= 0) return null;
    const rounded = Math.round(ratio);
    if (rounded >= 2 && Math.abs(ratio - rounded) / rounded < 0.015) {
        return rounded;
    }
    const inv = 1 / ratio;
    const roundedInv = Math.round(inv);
    if (roundedInv >= 2 && Math.abs(inv - roundedInv) / roundedInv < 0.015) {
        return 1 / roundedInv;
    }
    return ratio;
}

/**
 * Normalize pre-split transaction quantities to post-split basis so they align
 * with current open lot quantities and Yahoo Finance split-adjusted close prices.
 */
function applySplitAdjustments(transactions, openLots, splitsBySymbol = {}, displaySymbolByNorm = {}) {
    const cloned = transactions.map(t => ({ ...t }));
    const openQtyBySymbol = {};
    (openLots || []).forEach(lot => {
        const key = normalizeTicker(lot.symbol);
        openQtyBySymbol[key] = (openQtyBySymbol[key] || 0) + (lot.qty || 0);
    });

    const txIndicesBySymbol = {};
    cloned.forEach((tx, idx) => {
        if (!txIndicesBySymbol[tx.symbol]) txIndicesBySymbol[tx.symbol] = [];
        txIndicesBySymbol[tx.symbol].push(idx);
    });

    Object.entries(txIndicesBySymbol).forEach(([symbol, indices]) => {
        const displaySym = displaySymbolByNorm[symbol] || symbol;
        const yahooSplits = splitsBySymbol?.[displaySym] || splitsBySymbol?.[symbol];

        if (Array.isArray(yahooSplits) && yahooSplits.length > 0) {
            indices.forEach(idx => {
                const tx = cloned[idx];
                if (tx.type !== 'BUY' && tx.type !== 'SELL') return;
                let factor = 1;
                for (const s of yahooSplits) {
                    if (s?.date && s.date > tx.date && Number.isFinite(s.ratio) && s.ratio > 0) {
                        factor *= s.ratio;
                    }
                }
                if (Math.abs(factor - 1) > 1e-4) {
                    tx.qty *= factor;
                    tx.price /= factor;
                }
            });
            return;
        }

        const hasSplit = indices.some(i => cloned[i].type === 'SPLIT');
        if (!hasSplit) return;

        let qtyRunning = openQtyBySymbol[symbol] || 0;

        for (let k = indices.length - 1; k >= 0; k--) {
            const tx = cloned[indices[k]];
            if (tx.type === 'BUY') {
                qtyRunning -= tx.qty;
            } else if (tx.type === 'SELL') {
                qtyRunning += tx.qty;
            } else if (tx.type === 'SPLIT') {
                let ratio = tx.splitRatio;
                if (!ratio && tx.qty !== 0) {
                    const qtyBefore = qtyRunning - tx.qty;
                    if (qtyBefore > 0 && qtyRunning > 0) {
                        ratio = snapCleanSplitRatio(qtyRunning / qtyBefore);
                    }
                }
                if (ratio && ratio > 0 && Math.abs(ratio - 1) > 1e-4) {
                    for (let j = k - 1; j >= 0; j--) {
                        const earlier = cloned[indices[j]];
                        if (earlier.type === 'BUY' || earlier.type === 'SELL') {
                            earlier.qty *= ratio;
                            earlier.price /= ratio;
                        }
                    }
                    qtyRunning /= ratio;
                }
            }
        }
    });

    return cloned;
}

export function findPriceOnOrBefore(priceHistory, dateStr, forwardFallbackDays = 10) {
    if (!priceHistory || !dateStr) return null;
    if (typeof priceHistory[dateStr] === 'number' && !Number.isNaN(priceHistory[dateStr]) && priceHistory[dateStr] > 0) {
        return priceHistory[dateStr];
    }

    const dates = Object.keys(priceHistory).sort();
    for (let i = dates.length - 1; i >= 0; i--) {
        const d = dates[i];
        if (d <= dateStr) {
            const p = priceHistory[d];
            if (typeof p === 'number' && !Number.isNaN(p) && p > 0) return p;
        }
    }

    for (let i = 0; i < dates.length; i++) {
        const d = dates[i];
        if (d > dateStr && daysBetween(dateStr, d) <= forwardFallbackDays) {
            const p = priceHistory[d];
            if (typeof p === 'number' && !Number.isNaN(p) && p > 0) return p;
        }
    }

    return null;
}

function getIntervalForTx(tx, brokerIntervals, globalCoverage) {
    const intervals = brokerIntervals?.[tx.broker] || [];
    const matching = intervals.find(iv => tx.date >= iv.startDate && tx.date <= iv.endDate);
    if (matching) return matching;
    if (globalCoverage?.startDate && globalCoverage?.endDate) {
        return { startDate: globalCoverage.startDate, endDate: globalCoverage.endDate };
    }
    return { startDate: tx.date, endDate: tx.date };
}

/**
 * Reconstruct exact historical portfolio tranches and XIRR cash flows by reconciling
 * current open lots with partial brokerage transaction history.
 *
 * Outside known transaction-history intervals, falls back to open lot buy dates.
 */
export function reconstructPortfolioHistory(openLots, txData, prices = {}, splitsBySymbol = {}) {
    const safeLots = openLots || [];
    if (!txData || !txData.transactions || txData.transactions.length === 0) {
        return {
            tranches: safeLots.map(lot => ({
                symbol: lot.symbol,
                openDate: lot.openDate,
                closeDate: null,
                qty: lot.qty,
                costBasis: lot.costBasis,
                source: 'lot'
            })),
            cashFlows: null,
            diagnostics: null
        };
    }

    const normalizedLots = safeLots.map(lot => ({
        ...lot,
        normSymbol: normalizeTicker(lot.symbol),
        remainingQty: lot.qty || 0
    }));

    // Map normalized ticker back to existing lot symbol casing when present so price lookup matches
    const displaySymbolByNorm = {};
    normalizedLots.forEach(lot => {
        if (!displaySymbolByNorm[lot.normSymbol]) {
            displaySymbolByNorm[lot.normSymbol] = lot.symbol;
        }
    });

    const adjustedTx = applySplitAdjustments(txData.transactions, safeLots, splitsBySymbol, displaySymbolByNorm);

    // Pair DRIP / Reinvest BUYs with matching DIVIDEND rows before slicing
    const dividends = adjustedTx.filter(t => t.type === 'DIVIDEND');
    const feeTaxes = adjustedTx.filter(t => t.type === 'FEE_TAX');
    const buys = adjustedTx
        .filter(t => t.type === 'BUY')
        .map(b => {
            const totalCost = Math.abs(b.amount);
            return {
                ...b,
                remainingQty: b.qty,
                totalCost,
                unitCost: b.qty > 0 ? totalCost / b.qty : 0,
                hasMatchedDividend: false
            };
        });
    const sells = adjustedTx
        .filter(t => t.type === 'SELL')
        .map(s => {
            const totalProceeds = Math.abs(s.amount);
            return {
                ...s,
                remainingQty: s.qty,
                totalProceeds,
                unitProceeds: s.qty > 0 ? totalProceeds / s.qty : 0
            };
        });

    const pairedDividendIds = new Set();
    buys.forEach(buy => {
        if (!buy.isReinvest) return;
        const match = dividends.find(div => {
            if (pairedDividendIds.has(div.id)) return false;
            if (div.symbol !== buy.symbol) return false;
            if (div.amount <= 0) return false;
            const diffDays = Math.abs(daysBetween(div.date, buy.date));
            if (diffDays > DRIP_PAIR_WINDOW_DAYS) return false;
            const tol = Math.max(0.05, 0.02 * buy.totalCost);
            return Math.abs(div.amount - buy.totalCost) <= tol;
        });
        if (match) {
            buy.hasMatchedDividend = true;
            pairedDividendIds.add(match.id);
        }
    });

    const tranches = [];
    const cashFlows = [];
    const diagnostics = {
        matchedLots: 0,
        unmatchedLots: 0,
        roundTrips: 0,
        unmatchedSells: 0,
        unmatchedBuys: 0
    };

    const pushBuyCashFlow = (buy, sliceCost) => {
        if (sliceCost <= 0) return;
        // Suppress standalone DRIP outflows (when CSV didn't export a paired cash dividend row)
        if (buy.isReinvest && !buy.hasMatchedDividend) return;
        cashFlows.push({ date: buy.date, amount: -sliceCost, kind: 'buy', symbol: buy.symbol });
    };

    // Group lots and buys by normalized symbol for deterministic matching
    const allNormSymbols = new Set([
        ...normalizedLots.map(l => l.normSymbol),
        ...buys.map(b => b.symbol),
        ...sells.map(s => s.symbol)
    ]);

    allNormSymbols.forEach(normSym => {
        const displaySym = displaySymbolByNorm[normSym] || normSym;
        const symPriceHistory = prices?.[displaySym] || prices?.[normSym] || null;
        const symLots = normalizedLots.filter(l => l.normSymbol === normSym);
        const symBuys = buys.filter(b => b.symbol === normSym);
        const symSells = sells.filter(s => s.symbol === normSym);

        const consumeLotMatch = (lot, buy, matchQty) => {
            const lotFraction = lot.qty > 0 ? matchQty / lot.qty : 0;
            const sliceCost = lot.costBasis * lotFraction;
            lot.remainingQty -= matchQty;
            buy.remainingQty -= matchQty;

            tranches.push({
                symbol: displaySym,
                openDate: lot.openDate,
                closeDate: null,
                qty: matchQty,
                costBasis: sliceCost,
                source: 'lot+tx'
            });
            pushBuyCashFlow(buy, sliceCost);
            diagnostics.matchedLots++;
        };

        // Pass 1: exact openDate and qty match
        symLots.forEach(lot => {
            if (lot.remainingQty <= 1e-6) return;
            const exact = symBuys.find(b =>
                b.remainingQty > 1e-6 &&
                b.date === lot.openDate &&
                Math.abs(b.remainingQty - lot.remainingQty) <= 1e-4
            );
            if (exact) consumeLotMatch(lot, exact, lot.remainingQty);
        });

        // Pass 2: within ±5 days and exact qty match (handles settlement date vs trade date)
        symLots.forEach(lot => {
            if (lot.remainingQty <= 1e-6) return;
            const candidates = symBuys
                .filter(b =>
                    b.remainingQty > 1e-6 &&
                    Math.abs(daysBetween(b.date, lot.openDate)) <= LOT_MATCH_WINDOW_DAYS &&
                    Math.abs(b.remainingQty - lot.remainingQty) <= 1e-4
                )
                .sort((a, b) =>
                    Math.abs(daysBetween(a.date, lot.openDate)) - Math.abs(daysBetween(b.date, lot.openDate))
                );
            if (candidates.length > 0) consumeLotMatch(lot, candidates[0], lot.remainingQty);
        });

        // Pass 3: within ±5 days greedy partial fill (partial sales or split fills)
        symLots.forEach(lot => {
            if (lot.remainingQty <= 1e-6) return;
            const candidates = symBuys
                .filter(b =>
                    b.remainingQty > 1e-6 &&
                    Math.abs(daysBetween(b.date, lot.openDate)) <= LOT_MATCH_WINDOW_DAYS
                )
                .sort((a, b) =>
                    Math.abs(daysBetween(a.date, lot.openDate)) - Math.abs(daysBetween(b.date, lot.openDate))
                );
            for (const buy of candidates) {
                if (lot.remainingQty <= 1e-6) break;
                const matchQty = Math.min(lot.remainingQty, buy.remainingQty);
                if (matchQty > 1e-6) consumeLotMatch(lot, buy, matchQty);
            }
        });

        // Unmatched open lots: fall back strictly to lot's buy date and cost basis
        symLots.forEach(lot => {
            if (lot.remainingQty <= 1e-6) return;
            const lotFraction = lot.qty > 0 ? lot.remainingQty / lot.qty : 0;
            const sliceCost = lot.costBasis * lotFraction;
            tranches.push({
                symbol: displaySym,
                openDate: lot.openDate,
                closeDate: null,
                qty: lot.remainingQty,
                costBasis: sliceCost,
                source: 'lot'
            });
            if (sliceCost > 0 && lot.openDate) {
                cashFlows.push({ date: lot.openDate, amount: -sliceCost, kind: 'lot', symbol: displaySym });
            }
            diagnostics.unmatchedLots++;
        });

        // Step 3: FIFO-match remaining BUY transactions against SELL transactions
        symSells.forEach(sell => {
            let remainingSell = sell.remainingQty;
            for (const buy of symBuys) {
                if (remainingSell <= 1e-6) break;
                if (buy.remainingQty <= 1e-6) continue;
                if (buy.date > sell.date) continue;

                const matchQty = Math.min(remainingSell, buy.remainingQty);
                const rawBuyCost = matchQty * buy.unitCost;
                const fallbackBuyPrice = buy.unitCost > 0 ? null : findPriceOnOrBefore(symPriceHistory, buy.date);
                const buyCost = buy.unitCost > 0 ? rawBuyCost : (fallbackBuyPrice !== null ? matchQty * fallbackBuyPrice : 0);
                const sellProceeds = matchQty * sell.unitProceeds;

                buy.remainingQty -= matchQty;
                remainingSell -= matchQty;

                tranches.push({
                    symbol: displaySym,
                    openDate: buy.date,
                    closeDate: sell.date,
                    qty: matchQty,
                    costBasis: buyCost,
                    proceeds: sellProceeds,
                    hasPriceAnchor: buy.unitCost > 0 || fallbackBuyPrice !== null,
                    isEstimatedCost: buy.unitCost <= 0 && fallbackBuyPrice !== null,
                    source: 'tx'
                });
                pushBuyCashFlow(buy, rawBuyCost);
                cashFlows.push({ date: sell.date, amount: sellProceeds, kind: 'sell', symbol: displaySym });
                diagnostics.roundTrips++;
            }

            // Unmatched sell: shares were owned before this broker's history interval began
            if (remainingSell > 1e-6) {
                const interval = getIntervalForTx(sell, txData.brokerIntervals, txData.coverage);
                const startDate = interval.startDate <= sell.date ? interval.startDate : sell.date;
                const startPrice = findPriceOnOrBefore(symPriceHistory, startDate);
                const sellProceeds = remainingSell * sell.unitProceeds;
                const estimatedCost = startPrice !== null ? remainingSell * startPrice : sellProceeds;

                if (startDate < sell.date) {
                    tranches.push({
                        symbol: displaySym,
                        openDate: startDate,
                        closeDate: sell.date,
                        qty: remainingSell,
                        costBasis: estimatedCost,
                        proceeds: sellProceeds,
                        hasPriceAnchor: startPrice !== null,
                        source: 'tx-unmatched-sell'
                    });
                }

                // In XIRR, only include unmatched sell if we have a real start price anchor
                // (prevents treating unknown pre-history cost basis as pure free money).
                if (startPrice !== null && startDate < sell.date) {
                    cashFlows.push({ date: startDate, amount: -estimatedCost, kind: 'synthetic-open', symbol: displaySym });
                    cashFlows.push({ date: sell.date, amount: sellProceeds, kind: 'sell', symbol: displaySym });
                }
                diagnostics.unmatchedSells++;
            }
        });

        // Remaining unmatched BUYs (e.g. bought inside history window, sold after txEnd or missing lot CSV)
        symBuys.forEach(buy => {
            if (buy.remainingQty <= 1e-6) return;
            const interval = getIntervalForTx(buy, txData.brokerIntervals, txData.coverage);
            const closeDate = interval.endDate >= buy.date ? interval.endDate : buy.date;
            const buyCost = buy.remainingQty * buy.unitCost;
            const endPrice = findPriceOnOrBefore(symPriceHistory, closeDate);

            tranches.push({
                symbol: displaySym,
                openDate: buy.date,
                closeDate,
                qty: buy.remainingQty,
                costBasis: buyCost,
                source: 'tx-unmatched-buy'
            });

            if (endPrice !== null && buy.date < closeDate) {
                pushBuyCashFlow(buy, buyCost);
                cashFlows.push({ date: closeDate, amount: buy.remainingQty * endPrice, kind: 'synthetic-close', symbol: displaySym });
            }
            diagnostics.unmatchedBuys++;
        });
    });

    // Dividends & foreign tax cash flows for XIRR
    dividends.forEach(div => {
        if (div.amount !== 0) {
            cashFlows.push({ date: div.date, amount: div.amount, kind: 'dividend', symbol: div.symbol });
        }
    });
    feeTaxes.forEach(tax => {
        if (tax.amount !== 0) {
            cashFlows.push({ date: tax.date, amount: tax.amount, kind: 'fee_tax', symbol: tax.symbol });
        }
    });

    return { tranches, cashFlows, diagnostics };
}

/**
 * Return unique sorted symbols and earliest dates needed for Yahoo Finance price fetches
 * across both current open lots and transaction history (including fully sold symbols).
 */
export function getRequiredSymbolsAndStartDates(openLots, txData) {
    const lotSymbolByNorm = {};
    const startDates = {};

    (openLots || []).forEach(lot => {
        if (!lot.symbol) return;
        const norm = normalizeTicker(lot.symbol);
        if (!lotSymbolByNorm[norm]) lotSymbolByNorm[norm] = lot.symbol;
        const sym = lotSymbolByNorm[norm];
        if (lot.openDate && (!startDates[sym] || lot.openDate < startDates[sym])) {
            startDates[sym] = lot.openDate;
        }
    });

    if (txData && Array.isArray(txData.transactions)) {
        txData.transactions.forEach(tx => {
            if (tx.type !== 'BUY' && tx.type !== 'SELL') return;
            const sym = lotSymbolByNorm[tx.symbol] || tx.symbol;
            const interval = getIntervalForTx(tx, txData.brokerIntervals, txData.coverage);
            const neededStart = interval.startDate && interval.startDate < tx.date
                ? interval.startDate
                : tx.date;
            if (neededStart && (!startDates[sym] || neededStart < startDates[sym])) {
                startDates[sym] = neededStart;
            }
        });
    }

    const symbols = Object.keys(startDates).sort();
    return { symbols, startDates };
}
