import * as d3 from 'd3';

const RANGE_DAYS = {
    '1m': 30,
    '6m': 180,
    '1y': 365,
    '2y': 730,
    '3y': 1095,
    '5y': 1825
};

const SHORT_MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

function parseDateParts(dateStr) {
    const [year, month, day] = dateStr.split('-').map(Number);
    return { year, month, day };
}

function formatDateParts(year, month, day) {
    return `${year}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
}

function subtractMonthsDateStr(year, month, day, monthsAgo) {
    const totalMonths = year * 12 + (month - 1) - monthsAgo;
    const targetYear = Math.floor(totalMonths / 12);
    const targetMonthIndex = ((totalMonths % 12) + 12) % 12;
    const maxDay = new Date(Date.UTC(targetYear, targetMonthIndex + 1, 0)).getUTCDate();
    const targetDay = Math.min(day, maxDay);
    return formatDateParts(targetYear, targetMonthIndex + 1, targetDay);
}

function subtractYearsDateStr(year, month, day, yearsAgo) {
    const targetYear = year - yearsAgo;
    const maxDay = new Date(Date.UTC(targetYear, month, 0)).getUTCDate();
    const targetDay = Math.min(day, maxDay);
    return formatDateParts(targetYear, month, targetDay);
}

function findClosestOnOrBefore(historyData, targetStr) {
    for (let i = historyData.length - 1; i >= 0; i--) {
        if (historyData[i].date <= targetStr) {
            return historyData[i];
        }
    }
    return null;
}

export function selectPortfolioTicks(historyData, range, tickMode, now = new Date()) {
    if (!historyData || historyData.length === 0) return [];

    if (tickMode === 'yearly') {
        const lastDataPoint = historyData[historyData.length - 1];
        const { year: startYear, month, day } = parseDateParts(lastDataPoint.date);
        const { year: minYear } = parseDateParts(historyData[0].date);

        const selectedPoints = [];
        for (let yearsAgo = 0; startYear - yearsAgo >= minYear; yearsAgo++) {
            const targetStr = subtractYearsDateStr(startYear, month, day, yearsAgo);
            const matched = findClosestOnOrBefore(historyData, targetStr);
            if (matched) {
                selectedPoints.push(matched);
            }
        }

        const uniquePoints = Array.from(new Set(selectedPoints));
        uniquePoints.sort((a, b) => a.date.localeCompare(b.date));
        return uniquePoints;
    }

    let cutoffStr = null;
    if (range && range !== 'max') {
        const days = RANGE_DAYS[range] || 0;
        if (days > 0) {
            const cutoff = new Date(now);
            cutoff.setDate(cutoff.getDate() - days);
            cutoffStr = cutoff.toISOString().split('T')[0];
        }
    }

    if (tickMode === 'monthly') {
        const lastDataPoint = historyData[historyData.length - 1];
        if (cutoffStr && lastDataPoint.date < cutoffStr) {
            return [];
        }

        const { year: startYear, month, day } = parseDateParts(lastDataPoint.date);
        const { year: minYear, month: minMonth } = parseDateParts(historyData[0].date);
        const minTotalMonths = minYear * 12 + (minMonth - 1);
        const startTotalMonths = startYear * 12 + (month - 1);

        const selectedPoints = [];
        for (let monthsAgo = 0; startTotalMonths - monthsAgo >= minTotalMonths; monthsAgo++) {
            const targetStr = subtractMonthsDateStr(startYear, month, day, monthsAgo);
            const matched = findClosestOnOrBefore(historyData, targetStr);
            if (!matched) break;
            selectedPoints.push(matched);
            if (cutoffStr && matched.date <= cutoffStr) break;
        }

        const uniquePoints = Array.from(new Set(selectedPoints));
        uniquePoints.sort((a, b) => a.date.localeCompare(b.date));
        return uniquePoints;
    }

    if (cutoffStr) {
        return historyData.filter(d => d.date >= cutoffStr);
    }

    return historyData;
}

export function buildTradeBubbleLots(activeLots = [], tranches = []) {
    const openTrades = activeLots.map(lot => ({
        ...lot,
        closeDate: null,
        isClosed: false
    }));

    const closedTrades = [];
    for (const tranche of tranches || []) {
        if (!tranche?.closeDate) continue;
        if (typeof tranche.proceeds !== 'number' || tranche.proceeds <= 0) continue;
        if (typeof tranche.costBasis !== 'number' || tranche.costBasis <= 0) continue;
        if (typeof tranche.qty !== 'number' || tranche.qty <= 0) continue;

        const isExact = tranche.source === 'tx' && tranche.hasPriceAnchor !== false;
        const isAnchoredSell =
            tranche.source === 'tx-unmatched-sell' &&
            tranche.hasPriceAnchor === true &&
            tranche.openDate < tranche.closeDate;

        if (!isExact && !isAnchoredSell) continue;

        closedTrades.push({
            symbol: tranche.symbol,
            openDate: tranche.openDate,
            closeDate: tranche.closeDate,
            qty: tranche.qty,
            costBasis: tranche.costBasis,
            marketValue: tranche.proceeds,
            proceeds: tranche.proceeds,
            gainLoss: tranche.proceeds - tranche.costBasis,
            isClosed: true,
            isEstimated: !isExact || Boolean(tranche.isEstimatedCost),
            source: tranche.source
        });
    }

    return [...openTrades, ...closedTrades];
}

export function prepareTradeBubbleData(lots, selectedSymbols, tickMode) {
    let base = lots;
    if (selectedSymbols) {
        base = base.filter(l => selectedSymbols.has(l.symbol));
    }

    if (tickMode === 'yearly' || tickMode === 'monthly') {
        const grouped = d3.group(
            base,
            d => d.symbol,
            d => {
                const dt = new Date(d.openDate);
                const yr = dt.getUTCFullYear();
                if (tickMode === 'monthly') {
                    const mo = String(dt.getUTCMonth() + 1).padStart(2, '0');
                    return `${yr}-${mo}`;
                }
                return String(yr);
            }
        );

        const result = [];
        grouped.forEach((periodsMap, symbol) => {
            periodsMap.forEach((items, periodKey) => {
                const totalCost = d3.sum(items, d => d.costBasis);
                const totalValue = d3.sum(items, d => d.marketValue);
                const totalQty = d3.sum(items, d => d.qty);

                // Cost-weighted average buy date (fallback to share-weighted or mean date if costBasis is 0)
                const rawTime = totalCost > 0
                    ? d3.sum(items, d => new Date(d.openDate).getTime() * d.costBasis) / totalCost
                    : totalQty > 0
                        ? d3.sum(items, d => new Date(d.openDate).getTime() * d.qty) / totalQty
                        : d3.mean(items, d => new Date(d.openDate).getTime());

                const weightedTime = Math.round(rawTime);
                const year = Number(periodKey.slice(0, 4));
                const month = tickMode === 'monthly' ? Number(periodKey.slice(5, 7)) : undefined;
                const periodLabel = tickMode === 'monthly'
                    ? `${SHORT_MONTHS[month - 1]} ${year}`
                    : String(year);

                const closedCount = items.filter(d => d.isClosed).length;
                result.push({
                    symbol,
                    year,
                    ...(month !== undefined ? { month, yearMonth: periodKey } : {}),
                    periodLabel,
                    costBasis: totalCost,
                    marketValue: totalValue,
                    gainLoss: totalValue - totalCost,
                    openDate: new Date(weightedTime),
                    qty: totalQty,
                    isGrouped: true,
                    tradeCount: items.length,
                    closedCount,
                    openCount: items.length - closedCount,
                    id: `${symbol}-${periodKey}`
                });
            });
        });

        return result;
    }

    return base.map((l, i) => ({
        ...l,
        id: `lot-${i}`,
        openDate: new Date(l.openDate),
        closeDate: l.closeDate ? new Date(l.closeDate) : null
    }));
}
