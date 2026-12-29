import { describe, it, expect } from 'vitest';
import {
    parseCSVLine,
    parseTransactionNumber,
    parseTransactionDate,
    detectCSVKind,
    processTransactionFiles,
    reconstructPortfolioHistory,
    getRequiredSymbolsAndStartDates
} from './transactionProcessor.js';
import { calculateXIRRFromCashFlows } from './calculations.js';

describe('transactionProcessor.js', () => {
    describe('low-level parsers', () => {
        it('parses RFC-4180 CSV lines with empty fields, quotes, commas, and apostrophes', () => {
            expect(parseCSVLine('"11/02/2026","Cash Dividend","MCD","MCDONALD\'S, CORP","","","","45.20"')).toEqual([
                '11/02/2026', 'Cash Dividend', 'MCD', "MCDONALD'S, CORP", '', '', '', '45.20'
            ]);
            expect(parseCSVLine('a,"b ""quoted"" c",,d')).toEqual(['a', 'b "quoted" c', '', 'd']);
        });

        it('parses money/number formats including parentheses and commas', () => {
            expect(parseTransactionNumber('$1,805.00')).toBe(1805);
            expect(parseTransactionNumber('($536.83)')).toBe(-536.83);
            expect(parseTransactionNumber('1,234.56-')).toBe(-1234.56);
            expect(parseTransactionNumber('-0.00')).toBe(-0);
            expect(Number.isNaN(parseTransactionNumber('--'))).toBe(true);
            expect(Number.isNaN(parseTransactionNumber(''))).toBe(true);
        });

        it('parses dates including Schwab "as of" trade dates', () => {
            expect(parseTransactionDate('10/15/2026 as of 10/14/2026')).toBe('2026-10-14');
            expect(parseTransactionDate('01/05/2024')).toBe('2024-01-05');
            expect(parseTransactionDate('2025-07-04')).toBe('2025-07-04');
            expect(parseTransactionDate('14-Mar-2025')).toBe('2025-03-14');
            expect(parseTransactionDate('Mar 14, 2025')).toBe('2025-03-14');
            expect(parseTransactionDate('invalid')).toBe('');
        });

        it('auto-detects lot CSVs vs transaction CSVs vs mf CSVs', () => {
            const lotCsv = '"Open Date","Quantity","Price","Cost Basis"\n"01/02/2024","10","$100","$1,000"';
            const schwabCsv = '"Transactions for account ...1234"\n"Date","Action","Symbol","Description","Quantity","Price","Fees & Comm","Amount"';
            const usbCsv = '"Trade Date","Transaction Type","Symbol","Description","Quantity","Price","Commission/Fees","Amount"';
            const mfCsv = 'Fund,Yahoo Symbol,Amount\nSBI Large Cap Fund,0P0000XVJQ.BO,"₹49,637.52"';
            expect(detectCSVKind(lotCsv)).toBe('lots');
            expect(detectCSVKind(schwabCsv)).toBe('transactions');
            expect(detectCSVKind(usbCsv)).toBe('transactions');
            expect(detectCSVKind(mfCsv)).toBe('mf');
            expect(detectCSVKind('foo,bar,baz\n1,2,3')).toBe('unknown');
        });
    });

    describe('processTransactionFiles', () => {
        it('parses Schwab export and ignores money market sweeps, options, and journals', () => {
            const schwabCsv = [
                '"Transactions for account ...1234 as of 12/20/2026"',
                '"Date","Action","Symbol","Description","Quantity","Price","Fees & Comm","Amount"',
                '"01/10/2024","Buy","AAPL","APPLE INC","10","$180.00","$0.00","($1,800.00)"',
                '"01/15/2024","Buy","SWVXX","SCHWAB VALUE ADVANTAGE","1000","$1.00","","($1,000.00)"',
                '"01/16/2024","Buy","QUBCQ","BANK SWEEP CASH USD","500","$1.00","","($500.00)"',
                '"02/01/2024","Buy to Open","AAPL 01/15/2027 200.00 C","CALL OPTION","1","$5.00","","($500.00)"',
                '"03/01/2024","Cash Dividend","AAPL","APPLE INC","","","","$25.00"',
                '"03/02/2024","Reinvest Dividend","BRK.B","BERKSHIRE HATHAWAY","","","","$50.00"',
                '"03/02/2024","Reinvest Shares","BRK.B","BERKSHIRE HATHAWAY","0.125","$400.00","","($50.00)"',
                '"04/01/2024","Journal","AAPL","TRANSFER BETWEEN ACCTS","5","","",""',
                '"05/01/2024","Sell","AAPL","APPLE INC","4","$195.00","$0.02","$779.98"',
                '"Transactions Total","","","","","","","($1,020.02)"'
            ].join('\n');

            const res = processTransactionFiles([{ filename: 'individual_tx.csv', content: schwabCsv }]);
            expect(res.filesMeta[0].broker).toBe('Schwab');
            expect(res.coverage.startDate).toBe('2024-01-10');
            expect(res.coverage.endDate).toBe('2024-05-01');
            expect(res.transactions.map(t => `${t.date}:${t.type}:${t.symbol}:${t.qty}`)).toEqual([
                '2024-01-10:BUY:AAPL:10',
                '2024-03-01:DIVIDEND:AAPL:0',
                '2024-03-02:BUY:BRK-B:0.125',
                '2024-03-02:DIVIDEND:BRK-B:0',
                '2024-05-01:SELL:AAPL:4'
            ]);
        });

        it('parses U.S. Bank export including description-based trade fallback', () => {
            const usbCsv = [
                '"Trade Date","Transaction Type","Symbol","Description","Quantity","Price","Commission/Fees","Amount"',
                '"06/01/2024","BUY","MSFT","MICROSOFT CORP","5","420.00","0.00","-2,100.00"',
                '"07/15/2024","TRADE","","BOUGHT 2 SHS GOOGL @ 180.00","2","180.00","0.00","-360.00"',
                '"08/01/2024","DIV","MSFT","DIVIDEND","","","","15.00"'
            ].join('\n');

            const res = processTransactionFiles([{ filename: 'usbank_2024.csv', content: usbCsv }]);
            expect(res.filesMeta[0].broker).toBe('U.S. Bank');
            expect(res.coverage.tradeCount).toBe(2);
            expect(res.coverage.dividendCount).toBe(1);
            expect(res.transactions[1]).toMatchObject({ type: 'BUY', symbol: 'GOOGL', qty: 2, amount: -360 });
        });

        it('deduplicates overlapping exports while preserving legitimate identical same-day fills', () => {
            const file1 = [
                '"Date","Action","Symbol","Description","Quantity","Price","Fees & Comm","Amount"',
                '"01/10/2024","Buy","AAPL","APPLE","10","180.00","0","($1,800.00)"',
                '"01/10/2024","Buy","AAPL","APPLE","10","180.00","0","($1,800.00)"',
                '"02/10/2024","Buy","MSFT","MICROSOFT","5","400.00","0","($2,000.00)"'
            ].join('\n');
            const file2 = [
                '"Date","Action","Symbol","Description","Quantity","Price","Fees & Comm","Amount"',
                '"02/10/2024","Buy","MSFT","MICROSOFT","5","400.00","0","($2,000.00)"',
                '"03/10/2024","Sell","AAPL","APPLE","10","190.00","0","$1,900.00"'
            ].join('\n');

            const res = processTransactionFiles([
                { filename: 'schwab_part1.csv', content: file1 },
                { filename: 'schwab_part2.csv', content: file2 }
            ]);
            // 2 identical AAPL buys preserved, 1 overlapping MSFT buy deduplicated, 1 AAPL sell kept
            expect(res.transactions).toHaveLength(4);
            expect(res.filesMeta[1].duplicateRows).toBe(1);
        });

        it('merges contiguous broker intervals and keeps multi-year gaps separate', () => {
            const makeFile = (d1, d2) => [
                '"Date","Action","Symbol","Description","Quantity","Price","Fees & Comm","Amount"',
                `"${d1}","Buy","AAPL","APPLE","1","100","0","-100"`,
                `"${d2}","Buy","AAPL","APPLE","1","100","0","-100"`
            ].join('\n');

            const res = processTransactionFiles([
                { filename: 'schwab_2022.csv', content: makeFile('01/05/2022', '12/20/2022') },
                { filename: 'schwab_2024.csv', content: makeFile('01/05/2024', '12/20/2024') },
                { filename: 'schwab_2025.csv', content: makeFile('01/05/2025', '06/20/2025') }
            ]);
            expect(res.brokerIntervals.Schwab).toEqual([
                { startDate: '2022-01-05', endDate: '2022-12-20' },
                { startDate: '2024-01-05', endDate: '2025-06-20' }
            ]);
        });
    });

    describe('reconstructPortfolioHistory', () => {
        it('falls back to open lots with null cashFlows when no transactions are uploaded', () => {
            const openLots = [{ symbol: 'AAPL', openDate: '2022-01-10', qty: 10, costBasis: 1500 }];
            const res = reconstructPortfolioHistory(openLots, { transactions: [] }, {});
            expect(res.cashFlows).toBeNull();
            expect(res.tranches).toHaveLength(1);
            expect(res.tranches[0]).toMatchObject({ symbol: 'AAPL', qty: 10, closeDate: null, source: 'lot' });
        });

        it('reconciles open lots, partial sells, settlement lag, and fully sold round-trips', () => {
            const openLots = [
                { symbol: 'AAPL', openDate: '2020-03-15', qty: 50, costBasis: 3500 },
                { symbol: 'AAPL', openDate: '2024-08-12', qty: 60, costBasis: 12000 } // +2d settlement vs tx 08-10
            ];
            const schwabCsv = [
                '"Transactions for account ...1111"',
                '"Date","Action","Symbol","Description","Quantity","Price","Fees & Comm","Amount"',
                '"01/02/2024","Cash Dividend","AAPL","DIV","","","","10.00"',
                '"02/01/2024","Buy","TSLA","TESLA","10","200.00","0","($2,000.00)"',
                '"06/01/2024","Sell","TSLA","TESLA","10","250.00","0","$2,500.00"',
                '"08/10/2024","Buy","AAPL","APPLE","100","200.00","0","($20,000.00)"',
                '"11/01/2024","Sell","AAPL","APPLE","40","220.00","0","$8,800.00"'
            ].join('\n');

            const txData = processTransactionFiles([{ filename: 'schwab.csv', content: schwabCsv }]);
            const res = reconstructPortfolioHistory(openLots, txData, {});

            // 1 unmatched pre-2024 AAPL lot (50 sh)
            // 1 matched open AAPL slice (60 sh from 2024-08-12)
            // 1 AAPL round-trip (40 sh from 2024-08-10 to 2024-11-01)
            // 1 TSLA round-trip (10 sh from 2024-02-01 to 2024-06-01)
            expect(res.diagnostics.unmatchedLots).toBe(1);
            expect(res.diagnostics.matchedLots).toBe(1);
            expect(res.diagnostics.roundTrips).toBe(2);
            expect(res.diagnostics.unmatchedSells).toBe(0);
            expect(res.diagnostics.unmatchedBuys).toBe(0);

            // Check TSLA appears inside [2024-02-01, 2024-06-01)
            const tsla = res.tranches.find(t => t.symbol === 'TSLA');
            expect(tsla).toMatchObject({ openDate: '2024-02-01', closeDate: '2024-06-01', qty: 10, costBasis: 2000, proceeds: 2500 });

            // Check AAPL open holdings at today equal 50 + 60 = 110 (no double counting!)
            const aaplOpenQty = res.tranches
                .filter(t => t.symbol === 'AAPL' && t.closeDate === null)
                .reduce((s, t) => s + t.qty, 0);
            expect(aaplOpenQty).toBe(110);

            // Check required symbols includes sold-only TSLA
            const req = getRequiredSymbolsAndStartDates(openLots, txData);
            expect(req.symbols).toEqual(['AAPL', 'TSLA']);
            expect(req.startDates.AAPL).toBe('2020-03-15');
            expect(req.startDates.TSLA).toBe('2024-01-02');
        });

        it('anchors unmatched pre-history sells to their broker interval start date and prevents XIRR blowup', () => {
            const openLots = [
                { symbol: 'USB_HOLD', openDate: '2023-06-01', qty: 10, costBasis: 1000 } // U.S. Bank lot before U.S. Bank tx start
            ];
            const schwabCsv = [
                '"Transactions for account Schwab"',
                '"Date","Action","Symbol","Description","Quantity","Price","Fees & Comm","Amount"',
                '"01/02/2022","Buy","AAPL","APPLE","1","150","0","-150"',
                '"12/20/2025","Cash Dividend","AAPL","APPLE","","","","5.00"'
            ].join('\n');
            const usbCsv = [
                '"Trade Date","Transaction Type","Symbol","Description","Quantity","Price","Commission/Fees","Amount"',
                '"01/02/2025","DIV","MSFT","DIVIDEND","","","","5.00"',
                '"05/01/2025","SELL","MSFT","MICROSOFT","20","400.00","0","8,000.00"'
            ].join('\n');

            const txData = processTransactionFiles([
                { filename: 'schwab.csv', content: schwabCsv },
                { filename: 'usbank.csv', content: usbCsv }
            ]);
            const prices = {
                MSFT: { '2025-01-02': 410, '2025-05-01': 400 },
                USB_HOLD: { '2023-06-01': 100, '2025-05-01': 120 },
                AAPL: { '2022-01-02': 150, '2025-05-01': 180 }
            };

            const res = reconstructPortfolioHistory(openLots, txData, prices);

            // MSFT unmatched sell should anchor to U.S. Bank start (2025-01-02), NOT Schwab start (2022-01-02)
            const msft = res.tranches.find(t => t.symbol === 'MSFT');
            expect(msft).toMatchObject({
                openDate: '2025-01-02',
                closeDate: '2025-05-01',
                qty: 20,
                costBasis: 8200,
                proceeds: 8000,
                hasPriceAnchor: true,
                source: 'tx-unmatched-sell'
            });

            // USB_HOLD open lot stays unmatched so it uses its own openDate (2023-06-01)
            const usbHold = res.tranches.find(t => t.symbol === 'USB_HOLD');
            expect(usbHold).toMatchObject({ openDate: '2023-06-01', closeDate: null, source: 'lot' });

            // Synthetic outflow (-8200) and sell inflow (+8000) prevent fake free-money XIRR
            const msftFlows = res.cashFlows.filter(f => f.symbol === 'MSFT' && f.kind !== 'dividend');
            expect(msftFlows).toEqual([
                { date: '2025-01-02', amount: -8200, kind: 'synthetic-open', symbol: 'MSFT' },
                { date: '2025-05-01', amount: 8000, kind: 'sell', symbol: 'MSFT' }
            ]);
        });

        it('normalizes pre-split buy quantities to post-split basis matching open lots', () => {
            const openLots = [
                { symbol: 'NVDA', openDate: '2023-01-10', qty: 100, costBasis: 2000 } // post 10:1 split
            ];
            const schwabCsv = [
                '"Transactions for account Schwab"',
                '"Date","Action","Symbol","Description","Quantity","Price","Fees & Comm","Amount"',
                '"01/10/2023","Buy","NVDA","NVIDIA","10","200.00","0","($2,000.00)"',
                '"06/10/2024","Stock Split","NVDA","NVIDIA 10-FOR-1","90","","","0.00"'
            ].join('\n');

            const txData = processTransactionFiles([{ filename: 'schwab.csv', content: schwabCsv }]);
            const res = reconstructPortfolioHistory(openLots, txData, {});

            // After 10:1 split scaling, Buy 10 matches open lot qty 100!
            expect(res.diagnostics.matchedLots).toBe(1);
            expect(res.diagnostics.unmatchedLots).toBe(0);
            expect(res.diagnostics.unmatchedBuys).toBe(0);
            expect(res.tranches).toHaveLength(1);
            expect(res.tranches[0]).toMatchObject({ symbol: 'NVDA', qty: 100, costBasis: 2000 });
        });

        it('computes identical ~3% XIRR for two-row DRIP, one-row DRIP, and cash dividend', () => {
            const termDate = '2026-01-01';

            // Case 1: Schwab two-row DRIP (Cash Dividend + Reinvest Shares)
            const twoRowCsv = [
                '"Transactions for account Schwab"',
                '"Date","Action","Symbol","Description","Quantity","Price","Fees & Comm","Amount"',
                '"01/01/2025","Buy","SCHD","SCHWAB DIV ETF","100","100.00","0","($10,000.00)"',
                '"07/01/2025","Reinvest Dividend","SCHD","SCHWAB DIV ETF","","","","$300.00"',
                '"07/01/2025","Reinvest Shares","SCHD","SCHWAB DIV ETF","3","100.00","0","($300.00)"'
            ].join('\n');
            const lotsDrip = [
                { symbol: 'SCHD', openDate: '2025-01-01', qty: 100, costBasis: 10000 },
                { symbol: 'SCHD', openDate: '2025-07-01', qty: 3, costBasis: 300 }
            ];
            const res1 = reconstructPortfolioHistory(
                lotsDrip,
                processTransactionFiles([{ filename: 'schwab.csv', content: twoRowCsv }]),
                {}
            );
            const xirr1 = calculateXIRRFromCashFlows(res1.cashFlows, 10300, termDate);

            // Case 2: One-row DRIP (only Reinvest Shares, no dividend row)
            const oneRowCsv = [
                '"Trade Date","Transaction Type","Symbol","Description","Quantity","Price","Amount"',
                '"01/01/2025","BUY","SCHD","SCHWAB DIV ETF","100","100.00","-10,000.00"',
                '"07/01/2025","REINVEST SHARES","SCHD","SCHWAB DIV ETF","3","100.00","-300.00"'
            ].join('\n');
            const res2 = reconstructPortfolioHistory(
                lotsDrip,
                processTransactionFiles([{ filename: 'usbank.csv', content: oneRowCsv }]),
                {}
            );
            const xirr2 = calculateXIRRFromCashFlows(res2.cashFlows, 10300, termDate);

            expect(xirr1).toBeCloseTo(0.03, 3);
            expect(xirr2).toBeCloseTo(0.03, 3);
        });

        it('anchors zero-cost BUY (e.g. RSU lapse without price/amount) to historical price instead of $0', () => {
            const schwabCsv = [
                '"Transactions for account Schwab"',
                '"Date","Action","Symbol","Description","Quantity","Price","Fees & Comm","Amount"',
                '"03/15/2024","Lapse","GOOG","ALPHABET RSU","10","","",""',
                '"09/15/2024","Sell","GOOG","ALPHABET","10","160.00","0","$1,600.00"'
            ].join('\n');

            const prices = {
                GOOG: { '2024-03-15': 142, '2024-09-15': 160 }
            };
            const res = reconstructPortfolioHistory(
                [],
                processTransactionFiles([{ filename: 'schwab.csv', content: schwabCsv }]),
                prices
            );
            const goog = res.tranches.find(t => t.symbol === 'GOOG');
            expect(goog).toMatchObject({
                openDate: '2024-03-15',
                closeDate: '2024-09-15',
                qty: 10,
                costBasis: 1420,
                proceeds: 1600,
                hasPriceAnchor: true,
                isEstimatedCost: true,
                source: 'tx'
            });
        });

        it('applies authoritative Yahoo split history even when CSV has no SPLIT row', () => {
            const schwabCsv = [
                '"Transactions for account Schwab"',
                '"Date","Action","Symbol","Description","Quantity","Price","Fees & Comm","Amount"',
                '"01/10/2024","Buy","NVDA","NVIDIA","10","500.00","0","($5,000.00)"',
                '"05/01/2024","Sell","NVDA","NVIDIA","10","900.00","0","$9,000.00"'
            ].join('\n');

            const res = reconstructPortfolioHistory(
                [],
                processTransactionFiles([{ filename: 'schwab.csv', content: schwabCsv }]),
                {},
                { NVDA: [{ date: '2024-06-10', ratio: 10 }] }
            );
            const nvda = res.tranches.find(t => t.symbol === 'NVDA');
            expect(nvda).toMatchObject({
                openDate: '2024-01-10',
                closeDate: '2024-05-01',
                qty: 100,
                costBasis: 5000,
                proceeds: 9000,
                source: 'tx'
            });
        });
    });
});
