import { useState, useEffect, useCallback, useMemo } from 'react';
import MFToolbar from './MFToolbar';
import MFSummary from './MFSummary';
import MFPerformanceChart from './MFPerformanceChart';
import MFPortfolioGrowthChart from './MFPortfolioGrowthChart';
import MFAllocationChart from './MFAllocationChart';
import { fetchStockDataSequential, getCachedStockMap } from '../utils/api';
import { FUND_METADATA, parseMFCSV, resolveMFUnits } from '../utils/mfUtils';
import { calculateXIRR } from '../utils/calculations';

const MFDashboard = ({ mfCsvFile = null, onMFCsvUpload, onMFCsvRemove }) => {
    const [manualMFs] = useState(() => {
        try {
            const saved = localStorage.getItem('portfolio_mfs');
            return saved ? JSON.parse(saved) : [];
        } catch { return []; }
    });
    const [mfData, setMfData] = useState({});
    const [usdInr, setUsdInr] = useState({});
    const [range, setRange] = useState('1y');

    const csvMFs = useMemo(
        () => (mfCsvFile?.content ? parseMFCSV(mfCsvFile.content) : []),
        [mfCsvFile]
    );

    const activeMFs = useMemo(
        () => [...csvMFs, ...manualMFs],
        [csvMFs, manualMFs]
    );

    const symbolsKey = useMemo(
        () => Array.from(new Set(activeMFs.map(mf => mf.symbol))).sort().join(','),
        [activeMFs]
    );

    useEffect(() => {
        if (!symbolsKey) return;

        let cancelled = false;
        const symbols = symbolsKey.split(',').filter(Boolean);
        if (Object.keys(usdInr).length === 0) symbols.push('INR=X');

        const cachedMap = getCachedStockMap(symbols);
        if (Object.keys(cachedMap).length > 0) {
            if (cachedMap['INR=X']) setUsdInr(cachedMap['INR=X']);
            const cachedMFs = { ...cachedMap };
            delete cachedMFs['INR=X'];
            if (Object.keys(cachedMFs).length > 0) {
                setMfData(prev => ({ ...prev, ...cachedMFs }));
            }
        }

        const fetchAll = async () => {
            const seed = { ...mfData, ...cachedMap };
            if (Object.keys(usdInr).length > 0) seed['INR=X'] = usdInr;

            const fetched = await fetchStockDataSequential(
                symbols,
                seed,
                {},
                (symbol, data) => {
                    if (cancelled) return;
                    if (symbol === 'INR=X') setUsdInr(data);
                    else setMfData(prev => ({ ...prev, [symbol]: data }));
                }
            );

            if (cancelled) return;
            if (fetched['INR=X']) setUsdInr(fetched['INR=X']);
            const newMFs = { ...fetched };
            delete newMFs['INR=X'];
            if (Object.keys(newMFs).length > 0) {
                setMfData(prev => ({ ...prev, ...newMFs }));
            }
        };

        fetchAll();
        return () => { cancelled = true; };
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [symbolsKey]);

    // Derived Values
    const getLatestValue = useCallback((symbol, history) => {
        if (!history) return 0;
        const dates = Object.keys(history).sort();
        return history[dates[dates.length - 1]] || 0;
    }, []);

    const latestRate = getLatestValue('INR=X', usdInr) || 84;

    const resolvedMFs = useMemo(() => {
        return activeMFs.map(mf => {
            const latestPrice = getLatestValue(mf.symbol, mfData[mf.symbol]);
            const effectiveUnits = resolveMFUnits(mf, latestPrice);
            const name = mf.name || FUND_METADATA.find(f => f.symbol === mf.symbol)?.name || mf.symbol;
            return { ...mf, name, effectiveUnits };
        });
    }, [activeMFs, mfData, getLatestValue]);

    // Filter dates by range
    const allDates = useMemo(() => Object.keys(usdInr).length > 0 ? Object.keys(usdInr).sort() : [], [usdInr]);
    const filteredDates = useMemo(() => {
        if (allDates.length === 0) return [];
        if (range === 'max') return allDates;

        const latestDateStr = allDates[allDates.length - 1];
        const latestDate = new Date(latestDateStr);

        const daysMap = { '1m': 30, '6m': 180, '1y': 365, '2y': 730, '3y': 1095, '5y': 1825 };
        const days = daysMap[range] || 365;

        const cutoff = new Date(latestDate);
        cutoff.setDate(latestDate.getDate() - days);
        const cutoffStr = cutoff.toISOString().split('T')[0];

        return allDates.filter(d => d >= cutoffStr);
    }, [allDates, range]);

    // Prepare Performance Data (forward-filling NAVs across forex dates to prevent missing-day spikes)
    const { performanceINR, performanceUSD } = useMemo(() => {
        const lastKnown = {};
        const inrSeries = [];
        const usdSeries = [];

        allDates.forEach(date => {
            let total = 0;
            resolvedMFs.forEach(mf => {
                if (mf.effectiveUnits <= 0) return;
                const nav = mfData[mf.symbol]?.[date];
                if (typeof nav === 'number' && Number.isFinite(nav) && nav > 0) {
                    lastKnown[mf.symbol] = nav;
                }
                if (lastKnown[mf.symbol]) {
                    total += lastKnown[mf.symbol] * mf.effectiveUnits;
                }
            });
            if (total > 0) {
                const rate = usdInr[date] || latestRate;
                inrSeries.push({ x: date, y: total });
                usdSeries.push({ x: date, y: total / rate });
            }
        });

        return { performanceINR: inrSeries, performanceUSD: usdSeries };
    }, [allDates, resolvedMFs, mfData, usdInr, latestRate]);

    // Current Stats Calculation (Reactive to Range)
    const stats = useMemo(() => {
        const hasCostBasis = resolvedMFs.some(mf => mf.costBasis > 0);
        const fallbackTotalINR = resolvedMFs.reduce((acc, mf) => acc + (mf.amount || 0), 0);

        if (filteredDates.length === 0) {
            return {
                totalValueINR: fallbackTotalINR,
                totalInvestedINR: 0,
                gainINR: 0,
                gainPctINR: 0,
                xirrINR: 0,
                totalValueUSD: fallbackTotalINR / latestRate,
                totalInvestedUSD: 0,
                gainUSD: 0,
                gainPctUSD: 0,
                xirrUSD: 0,
                hasCostBasis,
                range
            };
        }

        const startDate = filteredDates[0];
        const endDate = filteredDates[filteredDates.length - 1];

        const calculateVal = (date) => {
            let v = 0;
            resolvedMFs.forEach(mf => {
                if (mf.effectiveUnits <= 0) return;
                const hist = mfData[mf.symbol];
                if (hist) {
                    if (hist[date]) {
                        v += hist[date] * mf.effectiveUnits;
                    } else {
                        // Fallback: use closest previous value
                        const availableDates = Object.keys(hist).sort();
                        const prevDate = availableDates.filter(d => d < date).pop();
                        if (prevDate) v += hist[prevDate] * mf.effectiveUnits;
                        else if (availableDates.length > 0 && date > availableDates[availableDates.length - 1]) {
                            v += hist[availableDates[availableDates.length - 1]] * mf.effectiveUnits;
                        }
                    }
                }
            });
            return v;
        };

        const currentINR = calculateVal(endDate);
        const startINR = calculateVal(startDate);
        const gainINR = currentINR - startINR;

        const rateEnd = usdInr[endDate] || latestRate;
        const rateStart = usdInr[startDate] || latestRate;
        const currentUSD = currentINR / rateEnd;
        const startUSD = startINR / rateStart;
        const gainUSD = currentUSD - startUSD;

        // XIRR Calculation (only entries with costBasis and openDate)
        const datedLots = resolvedMFs.filter(mf => mf.costBasis > 0 && mf.openDate);
        const inrLots = datedLots.map(mf => ({
            costBasis: mf.costBasis,
            openDate: mf.openDate
        }));
        const xirrINR = calculateXIRR(inrLots, currentINR);

        const usdLots = datedLots.map(mf => {
            const purchaseRate = usdInr[mf.openDate] || latestRate;
            return {
                costBasis: mf.costBasis / purchaseRate,
                openDate: mf.openDate
            };
        });
        const xirrUSD = calculateXIRR(usdLots, currentUSD);

        const totalInvestedINR = resolvedMFs.reduce((acc, mf) => acc + (mf.costBasis > 0 ? mf.costBasis : 0), 0);
        const totalInvestedUSD = resolvedMFs.reduce((acc, mf) => {
            if (!(mf.costBasis > 0)) return acc;
            const purchaseRate = (mf.openDate && usdInr[mf.openDate]) || latestRate;
            return acc + (mf.costBasis / purchaseRate);
        }, 0);

        return {
            totalValueINR: currentINR > 0 ? currentINR : fallbackTotalINR,
            totalInvestedINR,
            gainINR,
            gainPctINR: startINR > 0 ? (gainINR / startINR) * 100 : 0,
            xirrINR: xirrINR ? xirrINR * 100 : 0,
            totalValueUSD: currentUSD > 0 ? currentUSD : fallbackTotalINR / latestRate,
            totalInvestedUSD,
            gainUSD,
            gainPctUSD: startUSD > 0 ? (gainUSD / startUSD) * 100 : 0,
            xirrUSD: xirrUSD ? xirrUSD * 100 : 0,
            hasCostBasis,
            range
        };
    }, [filteredDates, resolvedMFs, mfData, usdInr, latestRate, range]);

    // Prepare allocation data
    const allocation = resolvedMFs.map(mf => {
        const price = getLatestValue(mf.symbol, mfData[mf.symbol]);
        const value = mf.effectiveUnits > 0 ? price * mf.effectiveUnits : (mf.amount || 0);
        return { name: mf.name, value };
    }).filter(d => d.value > 0).sort((a, b) => b.value - a.value);

    if (activeMFs.length === 0) {
        return (
            <div className="empty-state">
                <h2>No Mutual Funds</h2>
                <p style={{ marginBottom: '1.5rem' }}>Upload mf.csv to see analytics.</p>
                <MFToolbar
                    mfCsvFile={mfCsvFile}
                    onMFCsvUpload={onMFCsvUpload}
                    onMFCsvRemove={onMFCsvRemove}
                />
            </div>
        );
    }

    return (
        <div className="mf-dashboard">
            <MFToolbar
                mfCsvFile={mfCsvFile}
                onMFCsvUpload={onMFCsvUpload}
                onMFCsvRemove={onMFCsvRemove}
            />
            <MFSummary stats={stats} usdRate={latestRate} />

            <div className="charts-grid-full" style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(600px, 1fr))', gap: '24px', marginTop: '20px' }}>
                <MFPortfolioGrowthChart inrData={performanceINR} usdData={performanceUSD} range={range} setRange={setRange} />
                <MFPerformanceChart inrData={performanceINR} usdData={performanceUSD} range={range} />
            </div>

            <div className="charts-grid" style={{ marginTop: '20px' }}>
                <MFAllocationChart data={allocation} />
            </div>
        </div>
    );
};

export default MFDashboard;
