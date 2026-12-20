import { describe, it, expect } from 'vitest';
import { selectPortfolioTicks } from './chartUtils';

function buildWeekdayHistory(startStr, endStr) {
    const result = [];
    const cursor = new Date(`${startStr}T00:00:00Z`);
    const end = new Date(`${endStr}T00:00:00Z`);
    let value = 10000;

    while (cursor <= end) {
        const day = cursor.getUTCDay();
        if (day !== 0 && day !== 6) {
            result.push({
                date: cursor.toISOString().split('T')[0],
                value,
                cost: 8000,
                netValue: value * 0.9
            });
            value += 10;
        }
        cursor.setUTCDate(cursor.getUTCDate() + 1);
    }

    return result;
}

describe('selectPortfolioTicks', () => {
    it('returns empty array for empty or missing historyData', () => {
        expect(selectPortfolioTicks([], '1y', 'monthly')).toEqual([]);
        expect(selectPortfolioTicks(null, '1y', 'default')).toEqual([]);
    });

    it('filters daily points by range in default mode', () => {
        const history = buildWeekdayHistory('2026-10-01', '2026-12-18');
        const now = new Date('2026-12-19T12:00:00Z');

        const result = selectPortfolioTicks(history, '1m', 'default', now);
        expect(result.every(d => d.date >= '2026-11-19')).toBe(true);
        expect(result[result.length - 1].date).toBe('2026-12-18');
    });

    it('returns full history in default mode when range is max', () => {
        const history = buildWeekdayHistory('2026-10-01', '2026-12-18');
        expect(selectPortfolioTicks(history, 'max', 'default')).toEqual(history);
    });

    it('selects one closest trading day per month without day-of-month rollover', () => {
        // March 31 should step back to Feb 28 (closest weekday on or before), Jan 31, Dec 31, Nov 30
        const history = buildWeekdayHistory('2025-11-01', '2026-03-31');
        const result = selectPortfolioTicks(history, 'max', 'monthly');

        expect(result.map(d => d.date)).toEqual([
            '2025-11-28', // Nov 30, 2025 is Sunday -> Friday Nov 28
            '2025-12-31',
            '2026-01-30', // Jan 31, 2026 is Saturday -> Friday Jan 30
            '2026-02-27', // Feb 28, 2026 is Saturday -> Friday Feb 27
            '2026-03-31'
        ]);
    });

    it('respects range with a boundary anchor point in monthly mode', () => {
        const history = buildWeekdayHistory('2024-01-01', '2026-12-18');
        const now = new Date('2026-12-19T12:00:00Z');

        const oneMonth = selectPortfolioTicks(history, '1m', 'monthly', now);
        expect(oneMonth.map(d => d.date)).toEqual(['2026-11-18', '2026-12-18']);

        const sixMonths = selectPortfolioTicks(history, '6m', 'monthly', now);
        expect(sixMonths).toHaveLength(7);
        expect(sixMonths[0].date).toBe('2026-06-18');
        expect(sixMonths[sixMonths.length - 1].date).toBe('2026-12-18');

        const oneYear = selectPortfolioTicks(history, '1y', 'monthly', now);
        expect(oneYear).toHaveLength(13);
        expect(oneYear[0].date).toBe('2025-12-18');
        expect(oneYear[oneYear.length - 1].date).toBe('2026-12-18');
    });

    it('returns empty array in monthly mode when all data is older than range cutoff', () => {
        const history = buildWeekdayHistory('2024-01-01', '2024-06-14');
        const now = new Date('2026-12-19T12:00:00Z');
        expect(selectPortfolioTicks(history, '1y', 'monthly', now)).toEqual([]);
    });

    it('selects closest trading day per year in yearly mode and handles leap days', () => {
        const history = buildWeekdayHistory('2022-01-01', '2024-02-29');
        const result = selectPortfolioTicks(history, '1m', 'yearly');

        // Yearly ignores range and steps back without Feb 29 -> Mar 1 rollover
        expect(result.map(d => d.date)).toEqual([
            '2022-02-28',
            '2023-02-28',
            '2024-02-29'
        ]);
    });
});
