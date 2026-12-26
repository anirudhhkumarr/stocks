import { useState, useEffect, useCallback, useMemo } from 'react';
import Toolbar from './Toolbar';
import SummaryRibbon from './SummaryRibbon';
import PortfolioChart from './PortfolioChart';
import TaxSimulator from './TaxSimulator';
import LiquidationTable from './LiquidationTable';
import TradeBubbleChart from './TradeBubbleChart';
import PortfolioRebalancer from './PortfolioRebalancer';
import { processPortfolioData } from '../utils/dataProcessor';
import {
    detectCSVKind,
    processTransactionFiles,
    reconstructPortfolioHistory,
    getRequiredSymbolsAndStartDates
} from '../utils/transactionProcessor';
import { fetchStockDataSequential, getCachedStockMap, fetchExtendedQuotesSequential } from '../utils/api';
import { calculateXIRR, calculateXIRRFromCashFlows, getTaxRates, calculateLotTax, calculateTotalTax } from '../utils/calculations';

const StocksDashboard = () => {
    const [files, setFiles] = useState(() => {
        try {
            const saved = localStorage.getItem('portfolio_files');
            return saved ? JSON.parse(saved) : {};
        } catch { return {}; }
    });
    const [transactionFiles, setTransactionFiles] = useState(() => {
        try {
            const saved = localStorage.getItem('portfolio_transaction_files');
            return saved ? JSON.parse(saved) : {};
        } catch { return {}; }
    });
    const [portfolio, setPortfolio] = useState({ lots: [], summary: { totalCost: 0, stocks: {} } });
    const [prices, setPrices] = useState({});
    const [extendedQuotes, setExtendedQuotes] = useState({});
    const [includeExtHours, setIncludeExtHours] = useState(() => localStorage.getItem('includeExtHours') !== 'false');
    const [w2Income, setW2Income] = useState(() => parseFloat(localStorage.getItem('w2Income')) || 175000);
    const [targetAmount, setTargetAmount] = useState(() => parseFloat(localStorage.getItem('targetLiquidation')) || 0);
    const [historyData, setHistoryData] = useState([]);
    const [taxSimData, setTaxSimData] = useState([]);
    const [range, setRange] = useState('1y');
    const [isLogScale, setIsLogScale] = useState(false);
    const [tickMode, setTickMode] = useState('default');

    // Persistence
    useEffect(() => {
        localStorage.setItem('portfolio_files', JSON.stringify(files));
        localStorage.setItem('portfolio_transaction_files', JSON.stringify(transactionFiles));
        localStorage.setItem('w2Income', w2Income);
        localStorage.setItem('targetLiquidation', targetAmount);
        localStorage.setItem('includeExtHours', String(includeExtHours));
    }, [files, transactionFiles, w2Income, targetAmount, includeExtHours]);

    const ingestFiles = useCallback((newFilesList, defaultBucket) => {
        const lotUpdates = {};
        const txUpdates = {};
        let processedCount = 0;

        newFilesList.forEach(file => {
            const reader = new FileReader();
            reader.onload = (e) => {
                const content = e.target.result;
                const detected = detectCSVKind(content);
                const bucket = detected === 'transactions'
                    ? 'transactions'
                    : detected === 'lots'
                        ? 'lots'
                        : defaultBucket;

                if (bucket === 'transactions') {
                    txUpdates[file.name] = content;
                } else {
                    lotUpdates[file.name] = content;
                }

                processedCount++;
                if (processedCount === newFilesList.length) {
                    if (Object.keys(lotUpdates).length > 0) {
                        setFiles(prev => ({ ...prev, ...lotUpdates }));
                    }
                    if (Object.keys(txUpdates).length > 0) {
                        setTransactionFiles(prev => ({ ...prev, ...txUpdates }));
                    }
                }
            };
            reader.onerror = (err) => {
                console.error('Error reading file:', file.name, err);
                processedCount++;
                if (processedCount === newFilesList.length) {
                    if (Object.keys(lotUpdates).length > 0) {
                        setFiles(prev => ({ ...prev, ...lotUpdates }));
                    }
                    if (Object.keys(txUpdates).length > 0) {
                        setTransactionFiles(prev => ({ ...prev, ...txUpdates }));
                    }
                }
            };
            reader.readAsText(file);
        });
    }, []);

    const handleFileUpload = (newFilesList) => ingestFiles(newFilesList, 'lots');
    const handleTransactionUpload = (newFilesList) => ingestFiles(newFilesList, 'transactions');

    const handleFileRemove = (filename) => {
        setFiles(prev => {
            const next = { ...prev };
            delete next[filename];
            return next;
        });
    };

    const handleTransactionRemove = (filename) => {
        setTransactionFiles(prev => {
            const next = { ...prev };
            delete next[filename];
            return next;
        });
    };

    // Re-process portfolio when files change
    useEffect(() => {
        const filesData = Object.entries(files).map(([filename, content]) => ({ filename, content }));
        const result = processPortfolioData(filesData);
        setPortfolio(result);
    }, [files]);

    // Parse transaction history CSVs (Schwab / U.S. Bank)
    const txData = useMemo(() => {
        const txFilesData = Object.entries(transactionFiles).map(([filename, content]) => ({ filename, content }));
        if (txFilesData.length === 0) {
            return { transactions: [], filesMeta: [], brokerIntervals: {}, coverage: null };
        }
        const knownSymbols = new Set(Object.keys(portfolio.summary.stocks));
        return processTransactionFiles(txFilesData, knownSymbols);
    }, [transactionFiles, portfolio.summary.stocks]);

    // Fetch prices for open lot symbols AND transaction-history symbols (incl. fully sold symbols)
    const priceRequirements = useMemo(
        () => getRequiredSymbolsAndStartDates(portfolio.lots, txData),
        [portfolio.lots, txData]
    );
    const symbolsKey = priceRequirements.symbols.join(',');
    const startDatesKey = JSON.stringify(priceRequirements.startDates);
    useEffect(() => {
        const symbols = priceRequirements.symbols;
        if (symbols.length === 0) return;

        let cancelled = false;
        const cachedMap = getCachedStockMap(symbols, priceRequirements.startDates);
        if (Object.keys(cachedMap).length > 0) {
            setPrices(prev => ({ ...prev, ...cachedMap }));
        }

        const fetchAll = async () => {
            const seed = { ...prices, ...cachedMap };
            const newPrices = await fetchStockDataSequential(
                symbols,
                seed,
                priceRequirements.startDates,
                (symbol, data) => {
                    if (!cancelled) {
                        setPrices(prev => ({ ...prev, [symbol]: data }));
                    }
                }
            );
            if (!cancelled && Object.keys(newPrices).length > 0) {
                setPrices(prev => ({ ...prev, ...newPrices }));
            }
        };

        fetchAll();
        return () => { cancelled = true; };
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [symbolsKey, startDatesKey]);

    // Fetch extended-hours quotes only for open-lot symbols when enabled
    const openSymbols = useMemo(
        () => Array.from(new Set(portfolio.lots.map(l => l.symbol))).sort(),
        [portfolio.lots]
    );
    const openSymbolsKey = openSymbols.join(',');
    useEffect(() => {
        if (!includeExtHours || openSymbols.length === 0) return;

        let cancelled = false;
        fetchExtendedQuotesSequential(openSymbols, (symbol, quote) => {
            if (!cancelled) {
                setExtendedQuotes(prev => ({ ...prev, [symbol]: quote }));
            }
        });
        return () => { cancelled = true; };
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [includeExtHours, openSymbolsKey]);

    // Merge extended-hours quotes onto daily closes only when enabled and not older than the latest daily bar
    const effectivePrices = useMemo(() => {
        if (!includeExtHours || Object.keys(extendedQuotes).length === 0) return prices;
        const merged = { ...prices };
        for (const [symbol, quote] of Object.entries(extendedQuotes)) {
            const history = prices[symbol];
            if (!history || !quote?.price || !quote?.date) continue;
            const dates = Object.keys(history).sort();
            const latestDailyDate = dates[dates.length - 1];
            if (!latestDailyDate || quote.date >= latestDailyDate) {
                merged[symbol] = { ...history, [quote.date]: quote.price };
            }
        }
        return merged;
    }, [includeExtHours, extendedQuotes, prices]);

    // Summarize active pre-market / after-hours session for SummaryRibbon badge
    const extSession = useMemo(() => {
        if (!includeExtHours) return null;
        let count = 0;
        let latestTs = 0;
        let session = null;
        for (const symbol of openSymbols) {
            const quote = extendedQuotes[symbol];
            if (!quote || (quote.session !== 'pre' && quote.session !== 'post')) continue;
            const history = prices[symbol];
            const dates = history ? Object.keys(history).sort() : [];
            const latestDailyDate = dates[dates.length - 1];
            if (latestDailyDate && quote.date < latestDailyDate) continue;
            count++;
            if (quote.timestamp >= latestTs) {
                latestTs = quote.timestamp;
                session = quote.session;
            }
        }
        if (count === 0 || !session) return null;
        return {
            label: session === 'pre' ? 'PM' : 'AH',
            count,
            latestTime: latestTs ? new Date(latestTs * 1000).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' }) : '',
        };
    }, [includeExtHours, openSymbols, extendedQuotes, prices]);

    // Helper to get latest price for a symbol
    const getLatestPrice = useCallback((symbol) => {
        const history = effectivePrices[symbol];
        if (!history) return 0;
        const dates = Object.keys(history).sort();
        return history[dates[dates.length - 1]] || 0;
    }, [effectivePrices]);

    // Calculate Derivatives
    const activeLots = useMemo(() => {
        return portfolio.lots.map(lot => {
            const currentPrice = getLatestPrice(lot.symbol);
            const marketValue = currentPrice * lot.qty;
            const gainLoss = marketValue - lot.costBasis;

            const openDate = new Date(lot.openDate);
            const today = new Date();
            const diffYears = (today - openDate) / (1000 * 60 * 60 * 24 * 365.25);
            const holdingPeriod = diffYears >= 1 ? 'Long Term' : 'Short Term';

            return { ...lot, marketValue, gainLoss, holdingPeriod };
        });
    }, [portfolio.lots, getLatestPrice]);

    const totalValue = activeLots.reduce((sum, l) => sum + l.marketValue, 0);
    const totalCost = activeLots.reduce((sum, l) => sum + l.costBasis, 0);
    const totalGain = totalValue - totalCost;
    const totalGainPct = totalCost > 0 ? (totalGain / totalCost) * 100 : 0;

    // Tax Sim Logic
    const lotsCount = activeLots.length;
    useEffect(() => {
        if (lotsCount === 0 || totalValue === 0) return;

        const staticRates = getTaxRates(w2Income);
        const augmentedLots = activeLots.map(lot => {
            const isLongTerm = lot.holdingPeriod === 'Long Term';
            const tax = calculateLotTax(lot.gainLoss, isLongTerm, staticRates);
            return {
                ...lot,
                estTax: tax,
                efficiency: tax / (lot.marketValue || 1),
                isLongTerm
            };
        }).sort((a, b) => a.efficiency - b.efficiency);

        const points = [];
        let runningST = 0;
        let runningLT = 0;
        let prevTotalTax = calculateTotalTax(w2Income, 0, 0);

        let cumP = 0, cumB = 0, cumT = 0;

        augmentedLots.forEach(lot => {
            if (lot.isLongTerm) runningLT += lot.gainLoss;
            else runningST += lot.gainLoss;

            const currentTotalTax = calculateTotalTax(w2Income, runningST, runningLT);
            const lotTaxDelta = currentTotalTax - prevTotalTax;
            prevTotalTax = currentTotalTax;

            cumP += lot.marketValue;
            cumB += lot.costBasis;
            cumT += lotTaxDelta;

            const gain = (lot.marketValue || 0) - (lot.costBasis || 0);
            points.push({
                x: cumP,
                y: cumT,
                basis: cumB,
                lot: { ...lot, estTax: gain < 0 ? 0 : Math.max(0, lotTaxDelta) }
            });
        });
        setTaxSimData(points);
    }, [lotsCount, totalValue, w2Income, activeLots]);

    // Reconstruct historical tranches and XIRR cash flows when transaction history is provided
    const reconstructedHistory = useMemo(
        () => reconstructPortfolioHistory(activeLots, txData, effectivePrices),
        [activeLots, txData, effectivePrices]
    );

    const txSummary = useMemo(() => ({
        filesMeta: txData.filesMeta,
        coverage: txData.coverage,
        diagnostics: reconstructedHistory.diagnostics
    }), [txData.filesMeta, txData.coverage, reconstructedHistory.diagnostics]);

    // Combined Stats (XIRR incorporates transaction history when available)
    const totalTax = taxSimData.length > 0 ? taxSimData[taxSimData.length - 1].y : 0;
    const stats = {
        totalValue,
        totalCost,
        totalGain,
        totalGainPct,
        xirr: (reconstructedHistory.cashFlows
            ? calculateXIRRFromCashFlows(reconstructedHistory.cashFlows, totalValue)
            : calculateXIRR(activeLots, totalValue)) || 0,
        totalTax
    };

    const netGain = totalValue - stats.totalTax - totalCost;
    const netGainStats = {
        netGain,
        netGainPct: totalCost > 0 ? (netGain / totalCost) * 100 : 0,
        netXirr: (reconstructedHistory.cashFlows
            ? calculateXIRRFromCashFlows(reconstructedHistory.cashFlows, totalValue - stats.totalTax)
            : calculateXIRR(activeLots, totalValue - stats.totalTax)) || 0
    };

    const planLots = [];
    let running = 0;
    for (let pt of taxSimData) {
        if (running >= targetAmount) break;
        planLots.push(pt.lot);
        running += pt.lot.marketValue;
    }

    // History Data Prep (uses reconstructed tranches for accurate history where tx CSVs exist,
    // falling back to open lot buy dates outside covered intervals)
    const pricesCount = Object.keys(effectivePrices).length;
    const historyTranches = reconstructedHistory.tranches;

    useEffect(() => {
        if (pricesCount === 0 || historyTranches.length === 0) {
            setHistoryData([]);
            return;
        }

        const rates = getTaxRates(w2Income);

        // Union all dates across all fetched symbol histories
        const allDatesSet = new Set();
        Object.values(effectivePrices).forEach(history => {
            if (history) {
                Object.keys(history).forEach(d => allDatesSet.add(d));
            }
        });
        let dates = Array.from(allDatesSet).sort();

        const earliestDate = historyTranches.reduce((min, tranche) => {
            return !min || tranche.openDate < min ? tranche.openDate : min;
        }, null);

        if (earliestDate) {
            dates = dates.filter(d => d >= earliestDate);
        }

        const lastKnownPrice = {};

        const hist = dates.map(date => {
            let v = 0, c = 0, tax = 0;
            const costBySymbol = {};
            const dateObj = new Date(date);

            historyTranches.forEach(tranche => {
                let p = effectivePrices[tranche.symbol]?.[date];
                if (p !== undefined && p !== null && !isNaN(p)) {
                    lastKnownPrice[tranche.symbol] = p;
                } else {
                    p = lastKnownPrice[tranche.symbol] ?? getLatestPrice(tranche.symbol);
                }
                if (typeof p !== 'number' || isNaN(p)) p = 0;

                if (tranche.openDate <= date && (!tranche.closeDate || date < tranche.closeDate)) {
                    const cost = tranche.costBasis || 0;
                    const qty = tranche.qty || 0;
                    const lotValue = p * qty;
                    const gain = Math.max(0, lotValue - cost);

                    // Determine if long term at this date
                    const openDate = new Date(tranche.openDate);
                    const diffYears = (dateObj - openDate) / (1000 * 60 * 60 * 24 * 365.25);
                    const isLongTerm = diffYears >= 1;

                    // Calculate tax for this tranche using the same centralized utility
                    tax += calculateLotTax(gain, isLongTerm, rates);

                    if (!isNaN(cost)) {
                        c += cost;
                        costBySymbol[tranche.symbol] = (costBySymbol[tranche.symbol] || 0) + cost;
                    }
                    if (!isNaN(lotValue)) v += lotValue;
                }
            });
            return { date, value: v || 0, cost: c || 0, netValue: (v || 0) - tax, costBySymbol };
        });
        setHistoryData(hist);
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [pricesCount, w2Income, effectivePrices, historyTranches]);

    return (
        <div className="stocks-dashboard">
            <Toolbar
                w2Income={w2Income}
                setW2Income={setW2Income}
                files={files}
                onFileUpload={handleFileUpload}
                onFileRemove={handleFileRemove}
                transactionFiles={transactionFiles}
                onTransactionUpload={handleTransactionUpload}
                onTransactionRemove={handleTransactionRemove}
                txSummary={txSummary}
            />

            <SummaryRibbon stats={stats} netGainStats={netGainStats} extSession={extSession} />

            <div className="filter-ribbon card" style={{ marginTop: '1rem', padding: '10px 20px', display: 'flex', alignItems: 'center', justifyContent: 'center', gap: '20px', flexWrap: 'wrap' }}>
                <div className="filter-group" style={{ display: 'flex', gap: '5px' }}>
                    <button className={`filter-btn ${isLogScale ? 'active' : ''}`} onClick={() => setIsLogScale(!isLogScale)}>Log</button>
                    <button className={`filter-btn ${tickMode === 'monthly' ? 'active' : ''}`} onClick={() => setTickMode(prev => prev === 'monthly' ? 'default' : 'monthly')}>Monthly</button>
                    <button className={`filter-btn ${tickMode === 'yearly' ? 'active' : ''}`} onClick={() => setTickMode(prev => prev === 'yearly' ? 'default' : 'yearly')}>Yearly</button>
                    <button
                        className={`filter-btn ${includeExtHours ? 'active' : ''}`}
                        onClick={() => setIncludeExtHours(prev => !prev)}
                        title="Include pre-market and after-hours quotes for open positions"
                    >
                        Ext Hours
                    </button>
                </div>
                <div className="divider" style={{ width: '1px', height: '20px', background: 'var(--border-color)' }} />
                <div className="filter-group" style={{ display: 'flex', gap: '5px' }}>
                    {['1m', '6m', '1y', '2y', '3y', '5y', 'max'].map(r => (
                        <button key={r} className={`filter-btn ${range === r ? 'active' : ''}`} onClick={() => setRange(r)}>
                            {r.toUpperCase()}
                        </button>
                    ))}
                </div>
            </div>

            <div className="charts-grid" style={{ marginTop: '2rem' }}>
                <PortfolioChart
                    historyData={historyData}
                    range={range}
                    setRange={setRange}
                    isLogScale={isLogScale}
                    tickMode={tickMode}
                />
                <TaxSimulator
                    dataPoints={taxSimData}
                    targetAmount={targetAmount}
                    onTargetChange={setTargetAmount}
                    totalValue={totalValue}
                />
            </div>

            {planLots && planLots.length > 0 && (
                <div className="charts-grid-full" style={{ marginTop: '2rem' }}>
                    <TradeBubbleChart
                        lots={planLots}
                        allLots={activeLots}
                        prices={effectivePrices}
                        range={range}
                        isLogScale={isLogScale}
                        tickMode={tickMode}
                    />
                </div>
            )}

            <LiquidationTable lots={planLots} targetAmount={targetAmount} />

            <PortfolioRebalancer
                activeLots={activeLots}
                prices={effectivePrices}
                w2Income={w2Income}
                totalValue={totalValue}
            />
        </div>
    );
};

export default StocksDashboard;
