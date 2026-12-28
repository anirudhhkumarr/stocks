import { describe, it, expect } from 'vitest';
import { prepareTradeBubbleData, buildTradeBubbleLots } from '../utils/chartUtils';

describe('TradeBubbleChart - Data Grouping Logic', () => {
    const mockLots = [
        { symbol: 'AAPL', qty: 10, costBasis: 1500, marketValue: 2000, openDate: '2021-03-15' },
        { symbol: 'AAPL', qty: 5, costBasis: 800, marketValue: 1000, openDate: '2021-08-20' },
        { symbol: 'AAPL', qty: 8, costBasis: 1400, marketValue: 1600, openDate: '2022-01-10' },
        { symbol: 'NVDA', qty: 20, costBasis: 2000, marketValue: 10000, openDate: '2021-06-01' },
        { symbol: 'MSFT', qty: 15, costBasis: 3000, marketValue: 4500, openDate: '2022-05-12' },
        { symbol: 'MSFT', qty: 10, costBasis: 2200, marketValue: 3000, openDate: '2022-09-18' }
    ];

    it('should return individual lots when tickMode is default', () => {
        const data = prepareTradeBubbleData(mockLots, null, 'default');
        expect(data).toHaveLength(6);
        expect(data[0].id).toBe('lot-0');
        expect(data[0].symbol).toBe('AAPL');
        expect(data[0].costBasis).toBe(1500);
    });

    it('should group lots per stock per year when tickMode is yearly', () => {
        const data = prepareTradeBubbleData(mockLots, null, 'yearly');

        expect(data).toHaveLength(4);

        const aapl2021 = data.find(d => d.symbol === 'AAPL' && d.year === 2021);
        expect(aapl2021).toBeDefined();
        expect(aapl2021.tradeCount).toBe(2);
        expect(aapl2021.qty).toBe(15);
        expect(aapl2021.costBasis).toBe(2300);
        expect(aapl2021.marketValue).toBe(3000);
        expect(aapl2021.gainLoss).toBe(700);
        expect(aapl2021.isGrouped).toBe(true);
        expect(aapl2021.periodLabel).toBe('2021');
        expect(aapl2021.id).toBe('AAPL-2021');

        // Verify dollar-weighted average buy date
        const t1 = new Date('2021-03-15').getTime();
        const t2 = new Date('2021-08-20').getTime();
        const expectedTime = Math.round((1500 * t1 + 800 * t2) / 2300);
        expect(aapl2021.openDate.getTime()).toBe(expectedTime);

        const nvda2021 = data.find(d => d.symbol === 'NVDA' && d.year === 2021);
        expect(nvda2021).toBeDefined();
        expect(nvda2021.symbol).toBe('NVDA');
        expect(nvda2021.tradeCount).toBe(1);
        expect(nvda2021.qty).toBe(20);

        const msft2022 = data.find(d => d.symbol === 'MSFT' && d.year === 2022);
        expect(msft2022).toBeDefined();
        expect(msft2022.tradeCount).toBe(2);
        expect(msft2022.qty).toBe(25);
        expect(msft2022.costBasis).toBe(5200);
    });

    it('should group lots per stock per month when tickMode is monthly', () => {
        const monthlyLots = [
            { symbol: 'AAPL', qty: 10, costBasis: 1000, marketValue: 1500, openDate: '2021-03-01' },
            { symbol: 'AAPL', qty: 5, costBasis: 500, marketValue: 750, openDate: '2021-03-21' },
            { symbol: 'AAPL', qty: 4, costBasis: 600, marketValue: 800, openDate: '2021-04-01' },
            { symbol: 'NVDA', qty: 2, costBasis: 400, marketValue: 900, openDate: '2021-03-10' }
        ];

        const data = prepareTradeBubbleData(monthlyLots, null, 'monthly');
        expect(data).toHaveLength(3);

        const aaplMar = data.find(d => d.id === 'AAPL-2021-03');
        expect(aaplMar).toBeDefined();
        expect(aaplMar.tradeCount).toBe(2);
        expect(aaplMar.qty).toBe(15);
        expect(aaplMar.costBasis).toBe(1500);
        expect(aaplMar.marketValue).toBe(2250);
        expect(aaplMar.gainLoss).toBe(750);
        expect(aaplMar.year).toBe(2021);
        expect(aaplMar.month).toBe(3);
        expect(aaplMar.yearMonth).toBe('2021-03');
        expect(aaplMar.periodLabel).toBe('Mar 2021');
        expect(aaplMar.isGrouped).toBe(true);

        const t1 = new Date('2021-03-01').getTime();
        const t2 = new Date('2021-03-21').getTime();
        expect(aaplMar.openDate.getTime()).toBe(Math.round((1000 * t1 + 500 * t2) / 1500));

        // Verify first-of-month dates do not shift into previous month under UTC grouping
        const aaplApr = data.find(d => d.id === 'AAPL-2021-04');
        expect(aaplApr).toBeDefined();
        expect(aaplApr.periodLabel).toBe('Apr 2021');
    });

    it('should filter by selectedSymbols when tickMode is yearly or monthly', () => {
        const selected = new Set(['AAPL']);
        const yearlyData = prepareTradeBubbleData(mockLots, selected, 'yearly');
        expect(yearlyData).toHaveLength(2);
        expect(yearlyData.every(d => d.symbol === 'AAPL')).toBe(true);

        const monthlyData = prepareTradeBubbleData(mockLots, selected, 'monthly');
        expect(monthlyData).toHaveLength(3);
        expect(monthlyData.every(d => d.symbol === 'AAPL')).toBe(true);
    });

    it('should keep Jan 1 trades in the correct UTC year when grouping yearly', () => {
        const boundaryLots = [
            { symbol: 'SPY', qty: 1, costBasis: 400, marketValue: 500, openDate: '2024-01-01' }
        ];
        const data = prepareTradeBubbleData(boundaryLots, null, 'yearly');
        expect(data[0].id).toBe('SPY-2024');
        expect(data[0].year).toBe(2024);
        expect(data[0].periodLabel).toBe('2024');
    });

    it('combines open lots with closed sells only (ignoring unmatched buys and unanchored sells) and tracks closed counts', () => {
        const activeLots = [
            { symbol: 'AAPL', openDate: '2024-01-10', qty: 10, costBasis: 1800, marketValue: 2200, gainLoss: 400 }
        ];
        const tranches = [
            { symbol: 'AAPL', openDate: '2024-01-10', closeDate: null, qty: 10, costBasis: 1800, source: 'lot+tx' },
            { symbol: 'TSLA', openDate: '2024-02-01', closeDate: '2024-06-01', qty: 5, costBasis: 1000, proceeds: 1300, source: 'tx' },
            { symbol: 'NVDA', openDate: '2024-02-01', closeDate: '2024-06-01', qty: 2, costBasis: 0, proceeds: 240, hasPriceAnchor: false, source: 'tx' },
            { symbol: 'AMD', openDate: '2024-02-01', closeDate: '2024-06-01', qty: 2, costBasis: 300, proceeds: 360, hasPriceAnchor: true, isEstimatedCost: true, source: 'tx' },
            { symbol: 'MSFT', openDate: '2024-01-02', closeDate: '2024-05-01', qty: 2, costBasis: 800, proceeds: 900, hasPriceAnchor: true, source: 'tx-unmatched-sell' },
            { symbol: 'GOOG', openDate: '2024-01-02', closeDate: '2024-05-01', qty: 1, costBasis: 150, proceeds: 150, hasPriceAnchor: false, source: 'tx-unmatched-sell' },
            { symbol: 'META', openDate: '2024-03-01', closeDate: '2024-12-20', qty: 3, costBasis: 1200, proceeds: 1500, hasPriceAnchor: true, source: 'tx-unmatched-buy' }
        ];

        const combined = buildTradeBubbleLots(activeLots, tranches);
        expect(combined.map(t => [t.symbol, t.isClosed, t.isEstimated ?? false, t.marketValue, t.gainLoss])).toEqual([
            ['AAPL', false, false, 2200, 400],
            ['TSLA', true, false, 1300, 300],
            ['AMD', true, true, 360, 60],
            ['MSFT', true, true, 900, 100]
        ]);

        const grouped = prepareTradeBubbleData(combined, null, 'yearly');
        expect(grouped.find(g => g.symbol === 'TSLA')).toMatchObject({ tradeCount: 1, closedCount: 1, openCount: 0 });
        expect(grouped.find(g => g.symbol === 'AAPL')).toMatchObject({ tradeCount: 1, closedCount: 0, openCount: 1 });

        const ungrouped = prepareTradeBubbleData(combined, null, 'default');
        const tsla = ungrouped.find(d => d.symbol === 'TSLA');
        expect(tsla.openDate).toBeInstanceOf(Date);
        expect(tsla.closeDate).toBeInstanceOf(Date);
        expect(tsla.costBasis).toBe(1000);
        expect(tsla.proceeds).toBe(1300);
    });
});
