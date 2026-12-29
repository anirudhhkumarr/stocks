import { describe, it, expect } from 'vitest';
import { parseINRAmount, parseMFCSV, resolveMFUnits } from './mfUtils.js';
import { detectCSVKind } from './transactionProcessor.js';

describe('mfUtils', () => {
    describe('parseINRAmount', () => {
        it('parses INR currency strings, commas, spaces, and plain numbers', () => {
            expect(parseINRAmount('₹49,637.52')).toBeCloseTo(49637.52, 2);
            expect(parseINRAmount('Rs. 1,234.50')).toBeCloseTo(1234.5, 2);
            expect(parseINRAmount('INR 5000')).toBe(5000);
            expect(parseINRAmount('263.56')).toBeCloseTo(263.56, 2);
            expect(parseINRAmount('')).toBeNaN();
            expect(parseINRAmount('N/A')).toBeNaN();
        });
    });

    describe('parseMFCSV', () => {
        it('parses standard mf.csv Amount values as units (even with ₹ formatting)', () => {
            const csv = [
                'Fund,Yahoo Symbol,Amount',
                'SBI Large Cap Fund,0P0000XVJQ.BO,"₹49,637.52"',
                'HDFC Mid Cap Fund,0P0000XW8F.BO,"₹38,388.34"',
                'HDFC Large and Mid Cap Fund,0P0000XVAE.BO,"₹7,904.79"',
                'HDFC Nifty 50 Index Fund,0P0000XW7T.BO,"₹6,737.77"',
                'HDFC BSE Sensex Index Fund,0P0000XW7U.BO,"₹1,059.98"',
                'Aditya Birla Sun Life Large Cap Fund,0P0000XVWL.BO,"₹3,494.45"',
                'Aditya Birla Sun Life ELSS Tax Saver Fund,0P0000XVYC.BO,"₹9,338.69"',
                'Aditya Birla Sun Life Flexi Cap Fund,0P0000XVWD.BO,"₹263.56"',
            ].join('\n');

            const rows = parseMFCSV(csv);
            expect(rows).toHaveLength(8);
            expect(rows[0]).toEqual({
                symbol: '0P0000XVJQ.BO',
                name: 'SBI Large Cap Fund',
                amount: null,
                units: 49637.52,
                avgCost: null,
                costBasis: null,
                openDate: null,
                source: 'csv'
            });
            const totalUnits = rows.reduce((sum, r) => sum + r.units, 0);
            expect(totalUnits).toBeCloseTo(116825.10, 2);
        });

        it('parses tab-separated content with UTF-8 BOM and skips invalid rows', () => {
            const tsv = [
                '\uFEFFFund\tYahoo Symbol\tAmount',
                'SBI Large Cap Fund\t0P0000XVJQ.BO\t₹49,637.52',
                'Total\t\t₹49,637.52',
                'Zero Fund\t0P0000ZERO.BO\t0',
            ].join('\r\n');

            const rows = parseMFCSV(tsv);
            expect(rows).toHaveLength(1);
            expect(rows[0].symbol).toBe('0P0000XVJQ.BO');
            expect(rows[0].units).toBeCloseTo(49637.52, 2);
        });

        it('supports optional Units, Avg Cost, and Open Date columns', () => {
            const csv = [
                'Fund,Yahoo Symbol,Units,Avg Cost,Open Date',
                ',0P0000XVJQ.BO,100,85.5,2024-01-15',
            ].join('\n');

            const rows = parseMFCSV(csv);
            expect(rows).toHaveLength(1);
            expect(rows[0]).toEqual({
                symbol: '0P0000XVJQ.BO',
                name: 'SBI Large Cap Fund',
                amount: null,
                units: 100,
                avgCost: 85.5,
                costBasis: 8550,
                openDate: '2024-01-15',
                source: 'csv'
            });
        });

        it('returns empty array for non-MF CSVs', () => {
            expect(parseMFCSV('"Open Date","Quantity","Cost Basis"\n"01/02/2024","10","$1,000"')).toEqual([]);
            expect(parseMFCSV('')).toEqual([]);
        });
    });

    describe('resolveMFUnits', () => {
        it('prefers explicit units and otherwise derives units from amount / latestPrice', () => {
            expect(resolveMFUnits({ units: 25, amount: 10000 }, 200)).toBe(25);
            expect(resolveMFUnits({ units: null, amount: 10000 }, 200)).toBe(50);
            expect(resolveMFUnits({ units: null, amount: 10000 }, 0)).toBe(0);
        });
    });

    describe('detectCSVKind', () => {
        it('detects mf.csv and TSV mutual fund exports without breaking lot/tx detection', () => {
            const mfCsv = 'Fund,Yahoo Symbol,Amount\nSBI Large Cap Fund,0P0000XVJQ.BO,"₹49,637.52"';
            const mfTsv = 'Fund\tYahoo Symbol\tAmount\nSBI Large Cap Fund\t0P0000XVJQ.BO\t₹49,637.52';
            const lotCsv = '"Open Date","Quantity","Price","Cost Basis"\n"01/02/2024","10","$100","$1,000"';
            const schwabCsv = '"Transactions for account ...1234"\n"Date","Action","Symbol","Description","Quantity","Price","Fees & Comm","Amount"';

            expect(detectCSVKind(mfCsv)).toBe('mf');
            expect(detectCSVKind(mfTsv)).toBe('mf');
            expect(detectCSVKind(lotCsv)).toBe('lots');
            expect(detectCSVKind(schwabCsv)).toBe('transactions');
        });
    });
});
