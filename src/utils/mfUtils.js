// src/utils/mfUtils.js
import { parseCSVLine } from './transactionProcessor';

export const FUND_METADATA = [
    { symbol: "0P0000XVJQ.BO", name: "SBI Large Cap Fund" },
    { symbol: "0P0000XW8F.BO", name: "HDFC Mid Cap Fund" },
    { symbol: "0P0000XVAE.BO", name: "HDFC Large and Mid Cap Fund" },
    { symbol: "0P0000XW7T.BO", name: "HDFC Nifty 50 Index Fund" },
    { symbol: "0P0000XW7U.BO", name: "HDFC BSE Sensex Index Fund" },
    { symbol: "0P0000XVWL.BO", name: "Aditya Birla Sun Life Large Cap Fund" },
    { symbol: "0P0000XVYC.BO", name: "Aditya Birla Sun Life ELSS Tax Saver Fund" },
    { symbol: "0P0000XVWD.BO", name: "Aditya Birla Sun Life Flexi Cap Fund" }
];

const MF_NAME_HEADERS = ['fund', 'fund name', 'scheme', 'scheme name', 'name'];
const MF_SYMBOL_HEADERS = ['yahoo symbol', 'symbol', 'ticker'];
const MF_AMOUNT_HEADERS = ['amount', 'current value', 'market value', 'value'];
const MF_UNITS_HEADERS = ['units', 'quantity', 'qty'];
const MF_AVG_COST_HEADERS = ['avg cost', 'average cost', 'cost', 'buy nav', 'nav'];
const MF_COST_BASIS_HEADERS = ['cost basis', 'invested', 'invested amount'];
const MF_DATE_HEADERS = ['open date', 'purchase date', 'date'];

function normalizeMFHeader(header) {
    return String(header || '')
        .replace(/^\uFEFF/, '')
        .replace(/^"|"$/g, '')
        .trim()
        .toLowerCase()
        .replace(/\s+/g, ' ');
}

function findHeaderIndex(headers, candidates) {
    return headers.findIndex(h => candidates.includes(h));
}

function splitDelimitedLine(line, delimiter) {
    if (delimiter === '\t') {
        return line.split('\t').map(col => col.replace(/^"|"$/g, '').trim());
    }
    return parseCSVLine(line);
}

/**
 * Parse currency values like "₹49,637.52", "Rs. 1,234.50", "INR 5000", or "1234.56".
 * Returns NaN when empty or invalid.
 */
export function parseINRAmount(raw) {
    if (typeof raw === 'number') return Number.isFinite(raw) ? raw : NaN;
    if (raw === null || raw === undefined) return NaN;
    const cleaned = String(raw)
        .replace(/[₹,\s]/g, '')
        .replace(/^(?:rs\.?|inr)/i, '')
        .trim();
    if (!cleaned) return NaN;
    const value = Number(cleaned);
    return Number.isFinite(value) ? value : NaN;
}

/**
 * Parse a Mutual Funds CSV (or TSV) such as mf.csv with Fund, Yahoo Symbol, Amount/Units columns.
 * The numeric Amount/Units column represents unit counts (multiplied by Yahoo NAV for INR value).
 * Also supports optional Avg Cost, Cost Basis, and Open Date columns if provided.
 */
export function parseMFCSV(content) {
    if (!content || typeof content !== 'string') return [];

    const lines = content.split(/\r\n|\n|\r/);
    const scanLimit = Math.min(lines.length, 30);

    let headerRowIndex = -1;
    let delimiter = ',';
    let headers = [];

    for (let i = 0; i < scanLimit; i++) {
        const rawLine = lines[i].replace(/^\uFEFF/, '').trim();
        if (!rawLine) continue;
        const lineDelimiter = !rawLine.includes(',') && rawLine.includes('\t') ? '\t' : ',';
        const cols = splitDelimitedLine(rawLine, lineDelimiter).map(normalizeMFHeader);

        const symIdx = findHeaderIndex(cols, MF_SYMBOL_HEADERS);
        const amountIdx = findHeaderIndex(cols, MF_AMOUNT_HEADERS);
        const unitsIdx = findHeaderIndex(cols, MF_UNITS_HEADERS);

        if (symIdx !== -1 && (amountIdx !== -1 || unitsIdx !== -1)) {
            headerRowIndex = i;
            delimiter = lineDelimiter;
            headers = cols;
            break;
        }
    }

    if (headerRowIndex === -1) return [];

    const nameIdx = findHeaderIndex(headers, MF_NAME_HEADERS);
    const symbolIdx = findHeaderIndex(headers, MF_SYMBOL_HEADERS);
    const amountIdx = findHeaderIndex(headers, MF_AMOUNT_HEADERS);
    const unitsIdx = findHeaderIndex(headers, MF_UNITS_HEADERS);
    const avgCostIdx = findHeaderIndex(headers, MF_AVG_COST_HEADERS);
    const costBasisIdx = findHeaderIndex(headers, MF_COST_BASIS_HEADERS);
    const dateIdx = findHeaderIndex(headers, MF_DATE_HEADERS);

    const parsed = [];

    for (let i = headerRowIndex + 1; i < lines.length; i++) {
        const rawLine = lines[i].trim();
        if (!rawLine) continue;

        const cols = splitDelimitedLine(rawLine, delimiter);
        const symbol = (cols[symbolIdx] || '').trim();
        const rawName = nameIdx !== -1 ? (cols[nameIdx] || '').trim() : '';

        if (!symbol) continue;
        if (rawName.toLowerCase().startsWith('total') && !symbol.includes('.')) continue;

        const rawUnits = unitsIdx !== -1 ? parseINRAmount(cols[unitsIdx]) : NaN;
        const rawAmount = amountIdx !== -1 ? parseINRAmount(cols[amountIdx]) : NaN;
        const units = Number.isFinite(rawUnits) && rawUnits > 0 ? rawUnits : rawAmount;
        const avgCost = avgCostIdx !== -1 ? parseINRAmount(cols[avgCostIdx]) : NaN;
        const rawCostBasis = costBasisIdx !== -1 ? parseINRAmount(cols[costBasisIdx]) : NaN;

        const hasUnits = Number.isFinite(units) && units > 0;
        if (!hasUnits) continue;

        let openDate = null;
        if (dateIdx !== -1 && cols[dateIdx]) {
            const d = new Date(cols[dateIdx]);
            if (!isNaN(d.getTime())) {
                openDate = d.toISOString().split('T')[0];
            }
        }

        const costBasis = Number.isFinite(rawCostBasis) && rawCostBasis > 0
            ? rawCostBasis
            : (Number.isFinite(avgCost) && avgCost > 0 ? avgCost * units : null);

        const resolvedName = rawName
            || FUND_METADATA.find(f => f.symbol === symbol)?.name
            || symbol;

        parsed.push({
            symbol,
            name: resolvedName,
            amount: null,
            units,
            avgCost: Number.isFinite(avgCost) && avgCost > 0 ? avgCost : null,
            costBasis,
            openDate,
            source: 'csv'
        });
    }

    return parsed;
}

/**
 * Determine effective units for a mutual fund entry.
 * If mf.csv provides only current INR Amount, derives units from the latest NAV.
 */
export function resolveMFUnits(mf, latestPrice) {
    if (Number.isFinite(mf?.units) && mf.units > 0) return mf.units;
    if (Number.isFinite(mf?.amount) && mf.amount > 0 && Number.isFinite(latestPrice) && latestPrice > 0) {
        return mf.amount / latestPrice;
    }
    return 0;
}

export function getStartDateForRange(range, lastDate) {
    const cutoff = new Date(lastDate);
    if (range === '1y') cutoff.setFullYear(lastDate.getFullYear() - 1);
    else if (range === '3y') cutoff.setFullYear(lastDate.getFullYear() - 3);
    else if (range === '5y') cutoff.setFullYear(lastDate.getFullYear() - 5);
    else if (range === 'max') return new Date(0); // Epoch
    return cutoff;
}

export function filterDataByRange(data, range) {
    if (range === 'max' || data.length === 0) return data;

    const lastDate = new Date(data[data.length - 1].x);
    let cutoffDate = getStartDateForRange(range, lastDate);

    return data.filter(d => new Date(d.x) >= cutoffDate);
}
