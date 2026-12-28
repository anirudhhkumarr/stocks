import { useEffect, useRef, useMemo, useState } from 'react';
import * as d3 from 'd3';
import { prepareTradeBubbleData } from '../utils/chartUtils';

const TradeBubbleChart = ({ lots, allLots, prices, range, isLogScale, tickMode }) => {
    const svgRef = useRef(null);
    const containerRef = useRef(null);
    const [selectedSymbols, setSelectedSymbols] = useState(null);
    const [showClosed, setShowClosed] = useState(false);

    const visibleLots = useMemo(
        () => (showClosed ? (lots || []) : (lots || []).filter(l => !l.isClosed)),
        [lots, showClosed]
    );

    const baseChartData = useMemo(
        () => prepareTradeBubbleData(visibleLots, selectedSymbols, tickMode),
        [visibleLots, selectedSymbols, tickMode]
    );

    const symbols = useMemo(() => {
        const sourceLots = (allLots || lots || []).filter(l => showClosed || !l.isClosed);
        const s = new Set(sourceLots.map(l => l.symbol));
        return Array.from(s).sort();
    }, [lots, allLots, showClosed]);

    const toggleSymbol = (symbol) => {
        setSelectedSymbols(prev => {
            const next = new Set(prev || symbols);
            if (next.has(symbol)) {
                next.delete(symbol);
                if (next.size === 0) return new Set();
            } else {
                next.add(symbol);
            }
            return next;
        });
    };

    useEffect(() => {
        if (!baseChartData || baseChartData.length === 0) {
            d3.select(svgRef.current).selectAll("*").remove();
            return;
        }

        const renderChart = () => {
            const container = containerRef.current;
            if (!container) return;
            const { width, height } = container.getBoundingClientRect();
            const margin = { top: 40, right: 100, bottom: 60, left: 80 };
            const innerWidth = width - margin.left - margin.right;
            const innerHeight = height - margin.top - margin.bottom;

            d3.select(svgRef.current).selectAll("*").remove();

            const svg = d3.select(svgRef.current)
                .attr('width', width)
                .attr('height', height)
                .append('g')
                .attr('transform', `translate(${margin.left},${margin.top})`);

            let cutoffDate = null;
            if (range && range !== 'max') {
                const daysMap = { '1m': 30, '6m': 180, '1y': 365, '2y': 730, '3y': 1095, '5y': 1825 };
                const days = daysMap[range] || 0;
                cutoffDate = new Date();
                cutoffDate.setDate(cutoffDate.getDate() - days);
            }
            // 1. Calculate X-axis domain strictly based on range filter
            const allDates = [];
            visibleLots.forEach(l => {
                if (l.openDate) allDates.push(new Date(l.openDate));
                if (l.closeDate) allDates.push(new Date(l.closeDate));
            });
            let xDomain;
            const now = new Date();

            if (cutoffDate) {
                xDomain = [cutoffDate, now];
            } else {
                xDomain = d3.extent(allDates);
                if (!xDomain[0]) xDomain = [new Date(), new Date()];
            }

            const x = d3.scaleTime()
                .domain(xDomain)
                .range([0, innerWidth])
                .nice();

            // Re-sync extent for subsequent logic (base price lookup etc)
            const xExtent = x.domain();

            const isSalePair = d => Boolean(d.isClosed && !d.isGrouped && d.closeDate);
            const isVisibleItem = d => {
                if (!cutoffDate) return true;
                if (isSalePair(d)) return d.openDate >= cutoffDate || d.closeDate >= cutoffDate;
                return d.openDate >= cutoffDate;
            };

            // 2. Data for Y-axis scale (honors symbol selection)
            const scaleData = baseChartData.filter(isVisibleItem);

            const basePrices = {};
            if (prices) {
                Object.entries(prices).forEach(([symbol, history]) => {
                    const sortedDates = Object.keys(history).sort();
                    const startDateStr = xExtent[0].toISOString().split('T')[0];
                    let baseDate = sortedDates.find(d => d >= startDateStr && history[d] > 0) || sortedDates.find(d => history[d] > 0);
                    if (baseDate) basePrices[symbol] = history[baseDate];
                });
            }

            const getPerfAtPrice = (symbol, unitPrice) => {
                const base = basePrices[symbol];
                return (base > 0 && unitPrice > 0) ? (unitPrice / base - 1) * 100 : 0;
            };
            const getBubblePerf = d => getPerfAtPrice(d.symbol, d.qty > 0 ? d.costBasis / d.qty : 0);
            const getExitPerf = d => getPerfAtPrice(d.symbol, d.qty > 0 ? (d.proceeds ?? d.marketValue) / d.qty : 0);

            // Calculate Y Extent based on normalized price history and bubbles of SELECTED symbols in the VISIBLE window
            let yDomain = [-10, 10]; // Default
            const historyPoints = [];
            const activeSymbols = selectedSymbols ? Array.from(selectedSymbols) : symbols;

            if (prices) {
                activeSymbols.forEach(symbol => {
                    const history = prices[symbol];
                    const base = basePrices[symbol];
                    if (!history || !base) return;
                    Object.keys(history).forEach(dateStr => {
                        const d = new Date(dateStr);
                        if (d >= x.domain()[0] && d <= x.domain()[1]) {
                            historyPoints.push((history[dateStr] / base - 1) * 100);
                        }
                    });
                });
            }

            scaleData.forEach(d => {
                const base = basePrices[d.symbol];
                if (base > 0 && d.qty > 0 && d.costBasis > 0) {
                    if (!cutoffDate || d.openDate >= cutoffDate) {
                        historyPoints.push(getBubblePerf(d));
                    }
                    if (isSalePair(d) && (!cutoffDate || d.closeDate >= cutoffDate) && (d.proceeds ?? d.marketValue) > 0) {
                        historyPoints.push(getExitPerf(d));
                    }
                } else if (d.costBasis > 0) {
                    historyPoints.push((d.marketValue / d.costBasis - 1) * 100);
                }
            });

            if (historyPoints.length > 0) {
                const extent = d3.extent(historyPoints);
                // Add a small 5% padding to the range (subtractive/additive for percentages)
                yDomain = [extent[0] - 5, extent[1] + 5];
            }

            const yScaleType = isLogScale ? d3.scaleLog : d3.scaleLinear;
            const y = yScaleType()
                .domain(isLogScale
                    ? [Math.max(1, yDomain[0] + 100), yDomain[1] + 100]
                    : yDomain)
                .range([innerHeight, 0]);

            if (!isLogScale) y.nice();

            const r = d3.scaleSqrt().domain([1, 500000]).range([2, 80]).clamp(true);
            const color = d3.scaleOrdinal(d3.schemeTableau10).domain(symbols);

            const clipId = 'trade-bubble-plot-clip';
            svg.append('defs').append('clipPath').attr('id', clipId)
                .append('rect').attr('width', Math.max(0, innerWidth)).attr('height', Math.max(0, innerHeight));

            svg.append('g').attr('class', 'grid')
                .attr('transform', `translate(0,${innerHeight})`)
                .call(d3.axisBottom(x).ticks(5).tickSize(-innerHeight).tickFormat(''))
                .call(g => g.select(".domain").remove())
                .selectAll('line').attr('stroke', 'rgba(255,255,255,0.05)');

            svg.append('g').attr('class', 'grid')
                .call(d3.axisLeft(y).ticks(5).tickSize(-innerWidth).tickFormat(''))
                .call(g => g.select(".domain").remove())
                .selectAll('line').attr('stroke', 'rgba(255,255,255,0.05)');

            svg.append('line')
                .attr('x1', 0).attr('x2', innerWidth)
                .attr('y1', y(isLogScale ? 100 : 0)).attr('y2', y(isLogScale ? 100 : 0))
                .attr('stroke', 'rgba(255,255,255,0.2)').attr('stroke-width', 1).attr('stroke-dasharray', '4 4');

            svg.append('g')
                .attr('transform', `translate(0,${innerHeight})`)
                .call(d3.axisBottom(x).ticks(5).tickFormat(d3.timeFormat("%b %y")))
                .call(g => g.select(".domain").remove())
                .selectAll('text').style('fill', '#9ca3af').style('font-size', '11px');

            svg.append('g')
                .call(d3.axisLeft(y).ticks(5).tickFormat(d => {
                    const actualD = isLogScale ? d - 100 : d;
                    return (actualD >= 0 ? '+' : '') + actualD.toFixed(0) + '%';
                }))
                .call(g => g.select(".domain").remove())
                .selectAll('text').style('fill', '#9ca3af').style('font-size', '11px');

            svg.append('text').attr('x', innerWidth / 2).attr('y', innerHeight + 45).attr('text-anchor', 'middle')
                .style('fill', '#9ca3af').style('font-size', '12px').style('font-weight', '500')
                .text('Trade Date');

            svg.append('text').attr('transform', 'rotate(-90)').attr('x', -innerHeight / 2).attr('y', -55).attr('text-anchor', 'middle')
                .style('fill', '#9ca3af').style('font-size', '12px').style('font-weight', '500')
                .text(`Stock Return %${isLogScale ? ' (Log Offset)' : ''}`);

            if (prices) {
                activeSymbols.forEach(symbol => {
                    const history = prices[symbol];
                    const base = basePrices[symbol];
                    if (!history || !base) return;

                    const dates = Object.keys(history).sort();
                    const lineData = dates
                        .map(dateStr => ({
                            date: new Date(dateStr),
                            perf: (history[dateStr] / base - 1) * 100
                        }))
                        .filter(d => d.date >= xExtent[0] && d.date <= xExtent[1]);

                    const lineGen = d3.line()
                        .x(d => x(d.date))
                        .y(d => y(isLogScale ? d.perf + 100 : d.perf))
                        .curve(d3.curveMonotoneX);

                    svg.append('path')
                        .datum(lineData)
                        .attr('fill', 'none')
                        .attr('stroke', color(symbol))
                        .attr('stroke-width', 2)
                        .attr('opacity', 0.2)
                        .attr('d', lineGen);
                });
            }

            const plotLayer = svg.append('g').attr('clip-path', `url(#${clipId})`);
            const isAllClosed = d => (d.isGrouped ? d.closedCount === d.tradeCount : Boolean(d.isClosed));

            const showTooltip = (d, anchorX, anchorY) => {
                tooltip.style('display', null);
                const ratio = d.costBasis > 0 ? (d.marketValue / d.costBasis) : 1;
                const avgCost = d.qty > 0 ? (d.costBasis / d.qty) : 0;
                const avgExit = d.qty > 0 ? (d.marketValue / d.qty) : 0;
                const dateFmt = { year: 'numeric', month: 'short', day: 'numeric', timeZone: 'UTC' };
                const dateFormatted = d.openDate.toLocaleDateString(undefined, dateFmt);

                let headerText;
                let dateLine;
                let valueLine;
                let returnLabel;
                if (d.isGrouped) {
                    const closedNote = d.closedCount > 0 ? ` (${d.closedCount} closed)` : '';
                    headerText = `${d.symbol} (${d.periodLabel ?? d.year}) • ${d.tradeCount} trade${d.tradeCount > 1 ? 's' : ''}${closedNote}`;
                    dateLine = `Weighted Avg Date: ${dateFormatted}`;
                    valueLine = `${d.closedCount > 0 ? 'Value / Proceeds' : 'Market Value'}: $${d.marketValue.toLocaleString(undefined, { minimumFractionDigits: 0, maximumFractionDigits: 0 })}`;
                    returnLabel = 'Total Ret';
                } else if (d.isClosed) {
                    const closeFormatted = d.closeDate.toLocaleDateString(undefined, dateFmt);
                    headerText = `${d.symbol} (Closed${d.isEstimated ? ', est.' : ''})`;
                    dateLine = `Buy: ${dateFormatted} → Sell: ${closeFormatted}`;
                    valueLine = `Sold: $${d.marketValue.toLocaleString(undefined, { minimumFractionDigits: 0, maximumFractionDigits: 0 })} ($${avgExit.toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 })}/sh)`;
                    returnLabel = 'Realized Ret';
                } else {
                    headerText = `${d.symbol} (${d.openDate.toLocaleDateString(undefined, { timeZone: 'UTC' })})`;
                    dateLine = `Trade Date: ${dateFormatted}`;
                    valueLine = `Market Value: $${d.marketValue.toLocaleString(undefined, { minimumFractionDigits: 0, maximumFractionDigits: 0 })}`;
                    returnLabel = 'Total Ret';
                }

                const costLine = d.isClosed && !d.isGrouped
                    ? `Cost: $${d.costBasis.toLocaleString(undefined, { minimumFractionDigits: 0, maximumFractionDigits: 0 })} ($${avgCost.toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 })}/sh)`
                    : `Cost Basis: $${d.costBasis.toLocaleString(undefined, { minimumFractionDigits: 0, maximumFractionDigits: 0 })}`;

                const lines = [
                    headerText,
                    dateLine,
                    `Shares: ${d.qty.toLocaleString(undefined, { minimumFractionDigits: 0, maximumFractionDigits: 2 })}`,
                    ...(d.isClosed && !d.isGrouped ? [] : [`Avg Cost/Sh: $${avgCost.toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`]),
                    costLine,
                    valueLine,
                    `${returnLabel}: ${((ratio - 1) * 100).toFixed(1)}% ($${(d.marketValue - d.costBasis).toLocaleString(undefined, { minimumFractionDigits: 0, maximumFractionDigits: 0 })})`
                ];
                tooltipText.selectAll('tspan').remove();
                lines.forEach((line, i) => {
                    tooltipText.append('tspan').attr('x', 12).attr('dy', i === 0 ? 0 : '1.4em')
                        .style('font-weight', i === 0 ? 'bold' : 'normal').style('fill', i === 0 ? color(d.symbol) : '#e5e7eb').text(line);
                });
                const bbox = tooltipText.node().getBBox();
                tooltipBg.attr('width', bbox.width + 24).attr('height', bbox.height + 20);
                let finalTx = anchorX + 15;
                if (finalTx + bbox.width + 40 > innerWidth) finalTx = anchorX - bbox.width - 35;
                finalTx = Math.max(0, finalTx);
                const finalTy = Math.max(0, Math.min(anchorY - bbox.height / 2, innerHeight - bbox.height - 10));
                tooltip.attr('transform', `translate(${finalTx},${finalTy})`);
            };

            const salePairsData = baseChartData.filter(d => isSalePair(d) && isVisibleItem(d));
            const singleBubblesData = baseChartData.filter(d => !isSalePair(d) && isVisibleItem(d));

            const getSaleColor = d => ((d.proceeds ?? d.marketValue) - d.costBasis >= 0 ? '#22c55e' : '#ef4444');
            const getSaleRadius = d => r(Math.max(1, Math.abs((d.proceeds ?? d.marketValue) - d.costBasis)));

            const saleGroups = plotLayer.selectAll('.sale-pair-group')
                .data(salePairsData, d => d.id)
                .enter()
                .append('g')
                .attr('class', 'sale-pair-group')
                .style('cursor', 'pointer')
                .on('mouseover', function (event, d) {
                    const g = d3.select(this);
                    g.select('.sale-connector').attr('stroke-opacity', 0.7).attr('stroke-width', 1.5);
                    g.select('.sale-entry-dot').attr('fill-opacity', 0.6).attr('stroke-width', 2);
                    g.select('.sale-exit-dot').attr('fill-opacity', 0.75).attr('stroke-width', 2);
                    const anchorIsExit = event.target.classList.contains('sale-exit-dot') || d.openDate < xExtent[0];
                    const ax = x(anchorIsExit ? d.closeDate : d.openDate);
                    const ay = y(isLogScale ? (anchorIsExit ? getExitPerf(d) : getBubblePerf(d)) + 100 : (anchorIsExit ? getExitPerf(d) : getBubblePerf(d)));
                    showTooltip(d, Math.max(0, Math.min(innerWidth, ax)), ay);
                })
                .on('mouseout', function () {
                    const g = d3.select(this);
                    g.select('.sale-connector').attr('stroke-opacity', 0.18).attr('stroke-width', 1);
                    g.select('.sale-entry-dot').attr('fill-opacity', 0.2).attr('stroke-width', 1.5);
                    g.select('.sale-exit-dot').attr('fill-opacity', 0.35).attr('stroke-width', 1.5);
                    tooltip.style('display', 'none');
                });

            saleGroups.append('line')
                .attr('class', 'sale-connector')
                .attr('x1', d => x(d.openDate))
                .attr('y1', d => y(isLogScale ? getBubblePerf(d) + 100 : getBubblePerf(d)))
                .attr('x2', d => x(d.closeDate))
                .attr('y2', d => y(isLogScale ? getExitPerf(d) + 100 : getExitPerf(d)))
                .attr('stroke', getSaleColor)
                .attr('stroke-width', 1)
                .attr('stroke-opacity', 0.18)
                .attr('stroke-dasharray', '3 3');

            saleGroups.append('circle')
                .attr('class', 'sale-entry-dot')
                .attr('cx', d => x(d.openDate))
                .attr('cy', d => y(isLogScale ? getBubblePerf(d) + 100 : getBubblePerf(d)))
                .attr('r', getSaleRadius)
                .attr('fill', d => color(d.symbol))
                .attr('fill-opacity', 0.2)
                .attr('stroke', getSaleColor)
                .attr('stroke-width', 1.5)
                .attr('stroke-dasharray', '4 2');

            saleGroups.append('circle')
                .attr('class', 'sale-exit-dot')
                .attr('cx', d => x(d.closeDate))
                .attr('cy', d => y(isLogScale ? getExitPerf(d) + 100 : getExitPerf(d)))
                .attr('r', getSaleRadius)
                .attr('fill', d => color(d.symbol))
                .attr('fill-opacity', 0.35)
                .attr('stroke', getSaleColor)
                .attr('stroke-width', 1.5)
                .attr('stroke-dasharray', '4 2');

            const bubbles = plotLayer.selectAll('.bubble-group')
                .data(singleBubblesData, d => d.id)
                .enter()
                .append('g')
                .attr('class', 'bubble-group')
                .attr('transform', d => {
                    const tx = x(d.openDate);
                    const ty = y(isLogScale ? getBubblePerf(d) + 100 : getBubblePerf(d));
                    return `translate(${tx},${ty})`;
                })
                .on('mouseover', function (event, d) {
                    const closedVisual = isAllClosed(d);
                    d3.select(this).select('circle').attr('fill-opacity', closedVisual ? 0.6 : 0.9).attr('stroke-width', 2);
                    const perf = getBubblePerf(d);
                    showTooltip(d, x(d.openDate), y(isLogScale ? perf + 100 : perf));
                })
                .on('mouseout', function (event, d) {
                    const closedVisual = isAllClosed(d);
                    d3.select(this).select('circle').attr('fill-opacity', closedVisual ? 0.28 : 0.6).attr('stroke-width', 1.5);
                    tooltip.style('display', 'none');
                });

            bubbles.append('circle')
                .attr('r', d => r(Math.max(1, Math.abs(d.marketValue - d.costBasis))))
                .attr('fill', d => color(d.symbol))
                .attr('fill-opacity', d => (isAllClosed(d) ? 0.28 : 0.6))
                .attr('stroke', d => color(d.symbol))
                .attr('stroke-width', 1.5)
                .attr('stroke-dasharray', d => (isAllClosed(d) ? '4 2' : null))
                .style('cursor', 'pointer');

            const tooltip = svg.append('g').attr('class', 'bubble-tooltip').style('display', 'none').style('pointer-events', 'none');
            const tooltipBg = tooltip.append('rect').attr('fill', 'rgba(15, 17, 21, 0.95)').attr('stroke', 'var(--border-color)').attr('stroke-width', 1).attr('rx', 8).attr('ry', 8);
            const tooltipText = tooltip.append('text').attr('fill', '#e5e7eb').style('font-size', '11px').attr('x', 10).attr('y', 20);
        };

        renderChart();
        window.addEventListener('resize', renderChart);
        return () => window.removeEventListener('resize', renderChart);
    }, [baseChartData, symbols, prices, selectedSymbols, range, isLogScale, visibleLots]);

    if (!lots || lots.length === 0) {
        return null;
    }

    const colorScale = d3.scaleOrdinal(d3.schemeTableau10).domain(symbols);

    const chartTitle = tickMode === 'yearly'
        ? 'Yearly Performance'
        : tickMode === 'monthly'
            ? 'Monthly Performance'
            : 'Individual Trade Performance';

    return (
        <div className="card chart-card trade-bubble-card" style={{ gridColumn: '1 / -1' }}>
            <div className="card-header">
                <h3>{chartTitle}</h3>
                <button
                    type="button"
                    className={`filter-btn ${showClosed ? 'active' : ''}`}
                    onClick={() => setShowClosed(prev => !prev)}
                >
                    Closed
                </button>
            </div>
            <div className="symbol-filters" style={{ display: 'flex', gap: '10px', flexWrap: 'wrap', marginBottom: '15px', padding: '0 10px' }}>
                {symbols.map(s => {
                    const isActive = !selectedSymbols || selectedSymbols.has(s);
                    const sColor = colorScale(s);
                    return (
                        <button key={s} onClick={() => toggleSymbol(s)} style={{ padding: '4px 10px', borderRadius: '15px', border: `1px solid ${isActive ? sColor : 'var(--border-color)'}`, background: isActive ? `${sColor}22` : 'transparent', color: isActive ? sColor : 'var(--text-secondary)', fontSize: '11px', fontWeight: isActive ? '600' : '400', cursor: 'pointer', transition: 'all 0.2s' }}>{s}</button>
                    );
                })}
            </div>
            <div className="chart-container" ref={containerRef} style={{ height: '480px', position: 'relative' }}>
                <svg ref={svgRef} />
            </div>
        </div>
    );
};

export default TradeBubbleChart;
