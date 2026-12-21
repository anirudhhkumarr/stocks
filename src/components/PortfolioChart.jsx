import { useEffect, useRef, useState } from 'react';
import * as d3 from 'd3';
import { selectPortfolioTicks } from '../utils/chartUtils';

const COST_STACK_PALETTE = [
    '#1d4ed8', '#2563eb', '#3b82f6', '#0284c7', '#4f46e5',
    '#60a5fa', '#0ea5e9', '#6366f1', '#38bdf8', '#818cf8',
    '#1e40af', '#93c5fd', '#0369a1', '#4338ca', '#7dd3fc'
];

const formatCoverageDate = (dateStr) => {
    if (!dateStr) return '';
    const d = new Date(`${dateStr}T00:00:00Z`);
    if (isNaN(d.getTime())) return dateStr;
    return d.toLocaleDateString(undefined, { month: 'short', year: 'numeric', timeZone: 'UTC' });
};

const PortfolioChart = ({ historyData, range, isLogScale, tickMode, txCoverage }) => {
    const svgRef = useRef(null);
    const containerRef = useRef(null);
    const [visibleSeries, setVisibleSeries] = useState({
        value: true,
        netValue: true,
        cost: true,
        costStack: true,
        tax: true
    });

    useEffect(() => {
        if (!historyData || historyData.length === 0) return;

        const renderChart = () => {
            const container = containerRef.current;
            const { width, height } = container.getBoundingClientRect();
            const margin = { top: 20, right: 60, bottom: 40, left: 60 };
            const innerWidth = width - margin.left - margin.right;
            const innerHeight = height - margin.top - margin.bottom;

            // Clear previous
            d3.select(svgRef.current).selectAll("*").remove();

            const svg = d3.select(svgRef.current)
                .attr('width', width)
                .attr('height', height)
                .append('g')
                .attr('transform', `translate(${margin.left},${margin.top})`);

            const isYearlyTicks = tickMode === 'yearly';
            const isMonthlyTicks = tickMode === 'monthly';
            const filteredData = selectPortfolioTicks(historyData, range, tickMode);

            if (filteredData.length === 0) return;

            // Scales
            const x = d3.scaleTime()
                .domain(d3.extent(filteredData, d => new Date(d.date)))
                .range([0, innerWidth]);

            const showCostStack = visibleSeries.cost && visibleSeries.costStack && filteredData.some(d => d.costBySymbol && Object.keys(d.costBySymbol).length > 0);
            const rawYMin = d3.min(filteredData, d => Math.min(d.value, d.cost, d.netValue)) * 0.95;
            const yDomain = [
                showCostStack && !isLogScale ? 0 : rawYMin,
                d3.max(filteredData, d => Math.max(d.value, d.cost, d.netValue)) * 1.05
            ];

            const yMinLog = Math.max(1, yDomain[0]);
            const y = isLogScale
                ? d3.scaleLog().domain([yMinLog, Math.max(yMinLog + 1, yDomain[1])]).range([innerHeight, 0])
                : d3.scaleLinear().domain([Math.max(0, yDomain[0]), Math.max(1, yDomain[1])]).range([innerHeight, 0]);

            // Clip path for stacked layers
            const clipId = 'portfolio-cost-clip';
            svg.append('defs')
                .append('clipPath')
                .attr('id', clipId)
                .append('rect')
                .attr('width', innerWidth)
                .attr('height', innerHeight);

            // Grid Lines
            const drawGrid = (g, scale, axis, size) => {
                g.attr('class', 'grid')
                    .call(axis(scale).ticks(size).tickSize(-innerWidth).tickFormat(''))
                    .call(g => g.select(".domain").remove())
                    .selectAll('line')
                    .attr('stroke', 'rgba(255, 255, 255, 0.05)');
            };

            svg.append('g').attr('transform', `translate(0,${innerHeight})`).call(g => drawGrid(g, x, d3.axisBottom, innerWidth / 100));
            svg.append('g').call(g => drawGrid(g, y, d3.axisLeft, 5));

            // Transaction history coverage boundaries (subtle vertical dashed lines)
            if (txCoverage?.startDate && txCoverage?.txCount > 0) {
                const [domainStart, domainEnd] = x.domain();
                const lastPointDate = filteredData[filteredData.length - 1]?.date;
                const markers = [{ dateStr: txCoverage.startDate, label: 'Tx Start' }];

                if (txCoverage.endDate && lastPointDate) {
                    const gapDays = (new Date(lastPointDate) - new Date(txCoverage.endDate)) / 86400000;
                    if (gapDays > 7) {
                        markers.push({ dateStr: txCoverage.endDate, label: 'Tx End' });
                    }
                }

                markers.forEach(({ dateStr, label }) => {
                    const markerDate = new Date(dateStr);
                    if (markerDate < domainStart || markerDate > domainEnd) return;
                    const mx = x(markerDate);

                    svg.append('line')
                        .attr('x1', mx)
                        .attr('x2', mx)
                        .attr('y1', 0)
                        .attr('y2', innerHeight)
                        .attr('stroke', 'rgba(139, 92, 246, 0.55)')
                        .attr('stroke-dasharray', '4 4')
                        .attr('stroke-width', 1.25);

                    const alignEnd = mx > innerWidth - 65;
                    svg.append('text')
                        .attr('x', alignEnd ? mx - 5 : mx + 5)
                        .attr('y', 12)
                        .attr('text-anchor', alignEnd ? 'end' : 'start')
                        .style('fill', 'rgba(196, 181, 253, 0.9)')
                        .style('font-size', '10px')
                        .style('font-weight', '600')
                        .text(label);
                });
            }

            // Curve Factory
            const curve = d3.curveMonotoneX; // Smooth lines generally

            // Stacked blue breakdown for Capital Invested (per-symbol cost basis)
            let costStackSeries = [];
            let costStackSymbols = [];
            let costStackColor = () => '#3b82f6';
            if (showCostStack) {
                const symSet = new Set();
                filteredData.forEach(d => {
                    if (!d.costBySymbol) return;
                    Object.entries(d.costBySymbol).forEach(([sym, val]) => {
                        if (val > 0) symSet.add(sym);
                    });
                });
                const lastCosts = filteredData[filteredData.length - 1]?.costBySymbol || {};
                costStackSymbols = Array.from(symSet).sort((a, b) => {
                    const diff = (lastCosts[b] || 0) - (lastCosts[a] || 0);
                    return diff !== 0 ? diff : a.localeCompare(b);
                });
                costStackColor = d3.scaleOrdinal(COST_STACK_PALETTE).domain(costStackSymbols);

                const stackRows = filteredData.map(d => {
                    const row = { date: d.date, totalCost: d.cost || 0 };
                    costStackSymbols.forEach(sym => {
                        row[sym] = Math.max(0, d.costBySymbol?.[sym] || 0);
                    });
                    return row;
                });

                costStackSeries = d3.stack().keys(costStackSymbols)(stackRows);
                const costArea = d3.area()
                    .x(d => x(new Date(d.data.date)))
                    .y0(d => y(isLogScale ? Math.max(yMinLog, d[0]) : d[0]))
                    .y1(d => y(isLogScale ? Math.max(yMinLog, d[1]) : d[1]))
                    .curve(curve);

                svg.append('g')
                    .attr('clip-path', `url(#${clipId})`)
                    .selectAll('.cost-stack-layer')
                    .data(costStackSeries)
                    .enter()
                    .append('path')
                    .attr('class', 'cost-stack-layer')
                    .attr('d', costArea)
                    .attr('fill', d => costStackColor(d.key))
                    .attr('fill-opacity', 0.45)
                    .attr('stroke', 'rgba(15, 17, 21, 0.55)')
                    .attr('stroke-width', 0.7);
            }

            // Shading
            const taxArea = d3.area()
                .x(d => x(new Date(d.date)))
                .y0(d => y(d.value))
                .y1(d => y(d.netValue));

            const gainArea = d3.area()
                .x(d => x(new Date(d.date)))
                .y0(d => y(d.netValue))
                .y1(d => y(d.cost));

            taxArea.curve(curve);
            gainArea.curve(curve);

            if (visibleSeries.tax && visibleSeries.value && visibleSeries.netValue) {
                svg.append('path')
                    .datum(filteredData)
                    .attr('fill', 'rgba(239, 68, 68, 0.1)')
                    .attr('d', taxArea);
            }

            if (visibleSeries.cost && visibleSeries.netValue) {
                svg.append('path')
                    .datum(filteredData)
                    .attr('fill', 'rgba(16, 185, 129, 0.1)')
                    .attr('d', gainArea);
            }

            // Lines
            const line = (key) => d3.line()
                .x(d => x(new Date(d.date)))
                .y(d => y(d[key]))
                .curve(curve);

            const colors = { value: '#10b981', netValue: '#f59e0b', cost: '#3b82f6' };

            Object.entries(colors).forEach(([key, color]) => {
                if (visibleSeries[key]) {
                    svg.append('path')
                        .datum(filteredData)
                        .attr('fill', 'none')
                        .attr('stroke', color)
                        .attr('stroke-width', 2)
                        .attr('d', line(key));

                    // Add points for Monthly and Yearly Views
                    if (isYearlyTicks || isMonthlyTicks) {
                        const pointRadius = isMonthlyTicks && filteredData.length > 24 ? 3 : 4;
                        svg.selectAll(`.point-${key}`)
                            .data(filteredData)
                            .enter()
                            .append('circle')
                            .attr('class', `point-${key}`)
                            .attr('cx', d => x(new Date(d.date)))
                            .attr('cy', d => y(d[key]))
                            .attr('r', pointRadius)
                            .attr('fill', color)
                            .attr('stroke', '#1f2937')
                            .attr('stroke-width', 1);
                    }
                }
            });

            // Axes
            svg.append('g')
                .attr('transform', `translate(0,${innerHeight})`)
                .call(d3.axisBottom(x).ticks(innerWidth / 100).tickFormat(d3.timeFormat(isYearlyTicks ? "%Y" : "%b %y")))
                .selectAll('text').style('fill', '#9ca3af').style('font-size', '11px');

            svg.append('g')
                .call(d3.axisLeft(y).ticks(5).tickFormat(d => '$' + Math.round(d / 1000) + 'k'))
                .selectAll('text').style('fill', '#9ca3af').style('font-size', '11px');

            // Tooltip Interactions
            const tooltip = svg.append('g').attr('class', 'tooltip').style('display', 'none');

            // Vertical Guide Line
            tooltip.append('line')
                .attr('class', 'guide-line')
                .attr('y1', 0)
                .attr('y2', innerHeight)
                .attr('stroke', '#4b5563')
                .attr('stroke-dasharray', '4 4')
                .attr('stroke-width', 1);

            // Points and Labels
            const tooltipPoints = {};
            const tooltipTexts = {};

            Object.entries(colors).forEach(([key, color]) => {
                if (visibleSeries[key]) {
                    // Circle
                    tooltipPoints[key] = tooltip.append('circle')
                        .attr('r', 4)
                        .attr('fill', color)
                        .attr('stroke', '#1f2937')
                        .attr('stroke-width', 2);

                    // Value Text
                    tooltipTexts[key] = tooltip.append('text')
                        .attr('fill', '#e5e7eb')
                        .style('font-size', '11px')
                        .style('font-weight', 'bold')
                        .style('text-shadow', '0 1px 2px rgba(0,0,0,0.8)');
                }
            });

            // Tooltip Card (Date Label + Values)
            const tooltipLabel = tooltip.append('text')
                .attr('x', 10)
                .attr('y', 0)
                .attr('fill', '#e5e7eb')
                .style('font-size', '12px')
                .style('font-weight', 'bold');

            const sliceTip = svg.append('g')
                .attr('class', 'cost-slice-tip')
                .style('display', 'none')
                .style('pointer-events', 'none');
            const sliceTipBg = sliceTip.append('rect')
                .attr('fill', 'rgba(15, 17, 21, 0.94)')
                .attr('stroke', 'rgba(96, 165, 250, 0.55)')
                .attr('stroke-width', 1)
                .attr('rx', 6)
                .attr('ry', 6);
            const sliceTipDot = sliceTip.append('circle').attr('cx', 10).attr('cy', 12).attr('r', 4);
            const sliceTipText = sliceTip.append('text')
                .attr('x', 19)
                .attr('y', 16)
                .style('fill', '#e5e7eb')
                .style('font-size', '11px')
                .style('font-weight', '600');

            // Overlay for capturing events
            svg.append('rect')
                .attr('width', innerWidth)
                .attr('height', innerHeight)
                .attr('fill', 'transparent')
                .on('mouseover', () => tooltip.style('display', null))
                .on('mouseout', () => {
                    tooltip.style('display', 'none');
                    sliceTip.style('display', 'none');
                })
                .on('mousemove', (event) => {
                    const [ptrX, ptrY] = d3.pointer(event);
                    const bisectDate = d3.bisector(d => new Date(d.date)).left;
                    const x0 = x.invert(ptrX);
                    const i = bisectDate(filteredData, x0, 1);
                    const d0 = filteredData[i - 1];
                    const d1 = filteredData[i];
                    let d = d0;
                    let idx = Math.max(0, i - 1);
                    if (d1 && d0) {
                        if (x0 - new Date(d0.date) > new Date(d1.date) - x0) {
                            d = d1;
                            idx = i;
                        }
                    }

                    if (!d) return;

                    const tx = x(new Date(d.date));
                    tooltip.attr('transform', `translate(${tx},0)`);

                    // Show hovered blue cost-basis slice when cursor is inside the stack
                    if (showCostStack && costStackSeries.length > 0) {
                        const yVal = y.invert(ptrY);
                        const hoveredLayer = costStackSeries.find(layer => {
                            const pt = layer[idx];
                            return pt && yVal >= pt[0] && yVal <= pt[1] && pt[1] > pt[0];
                        });
                        if (hoveredLayer) {
                            const pt = hoveredLayer[idx];
                            const val = pt[1] - pt[0];
                            const pct = d.cost > 0 ? (val / d.cost) * 100 : 0;
                            sliceTipDot.attr('fill', costStackColor(hoveredLayer.key));
                            const costStr = val >= 1000 ? `$${Math.round(val / 1000)}k` : `$${Math.round(val)}`;
                            sliceTipText.text(`${hoveredLayer.key} cost: ${costStr} (${pct.toFixed(1)}%)`);
                            const textWidth = sliceTipText.node().getComputedTextLength();
                            const tipW = textWidth + 28;
                            sliceTipBg.attr('width', tipW).attr('height', 24);
                            const tipX = ptrX + 12 + tipW > innerWidth ? ptrX - tipW - 12 : ptrX + 12;
                            const tipY = Math.max(4, Math.min(ptrY - 12, innerHeight - 28));
                            sliceTip.attr('transform', `translate(${Math.max(2, tipX)},${tipY})`).style('display', null);
                        } else {
                            sliceTip.style('display', 'none');
                        }
                    } else {
                        sliceTip.style('display', 'none');
                    }

                    // Update points and texts
                    Object.entries(tooltipPoints).forEach(([key, circle]) => {
                        const val = d[key];
                        const text = tooltipTexts[key];

                        // Safety check for NaN
                        if (val !== undefined && !isNaN(val)) {
                            const yPos = y(val);
                            circle.attr('cy', yPos).style('visibility', 'visible');

                            const valStr = '$' + Math.round(val / 1000) + 'k';
                            text.attr('y', yPos - 8)
                                .attr('x', 8)
                                .text(valStr)
                                .style('visibility', 'visible');

                            if (tx > innerWidth - 60) {
                                text.attr('x', -8).attr('text-anchor', 'end');
                            } else {
                                text.attr('x', 8).attr('text-anchor', 'start');
                            }
                        } else {
                            circle.style('visibility', 'hidden');
                            text.style('visibility', 'hidden');
                        }
                    });

                    // Update label
                    // Adjust label position to not go off screen?
                    // For now simple left/right logic
                    const dateStr = d3.timeFormat("%b %d, %Y")(new Date(d.date));
                    tooltipLabel.text(dateStr);

                    if (tx > innerWidth - 100) {
                        tooltipLabel.attr('text-anchor', 'end').attr('x', -10);
                    } else {
                        tooltipLabel.attr('text-anchor', 'start').attr('x', 10);
                    }
                });
        };

        renderChart();
        window.addEventListener('resize', renderChart);
        return () => window.removeEventListener('resize', renderChart);
    }, [historyData, visibleSeries, isLogScale, range, tickMode, txCoverage]);

    const chartTitle = tickMode === 'monthly'
        ? 'Portfolio History (Monthly)'
        : tickMode === 'yearly'
            ? 'Portfolio History (Yearly)'
            : 'Portfolio History';

    const hasTxCoverage = txCoverage?.txCount > 0 && txCoverage?.startDate && txCoverage?.endDate;
    const coverageSubtitle = hasTxCoverage
        ? `Tx history: ${formatCoverageDate(txCoverage.startDate)} – ${formatCoverageDate(txCoverage.endDate)} · Lots fallback outside`
        : null;

    return (
        <div className="card chart-card">
            <div className="card-header">
                <h3>{chartTitle}</h3>
                {coverageSubtitle && (
                    <span className="subtitle" title={`Brokers: ${(txCoverage.brokers || []).join(', ')}`}>
                        {coverageSubtitle}
                    </span>
                )}
            </div>
            <div className="chart-container" ref={containerRef} style={{ height: '350px', position: 'relative' }}>
                <svg ref={svgRef} />
            </div>
            <div className="chart-legend" style={{ display: 'flex', flexWrap: 'wrap', gap: '15px', marginTop: '10px', marginLeft: '60px' }}>
                {[
                    { key: 'value', label: 'Market Value', color: '#10b981' },
                    { key: 'netValue', label: 'Net Liquidation', color: '#f59e0b' },
                    { key: 'cost', label: 'Capital Invested', color: '#3b82f6' },
                    { key: 'costStack', label: 'Cost Breakdown', color: '#60a5fa' },
                    { key: 'tax', label: 'Tax Liability', color: 'rgba(239, 68, 68, 0.7)' }
                ].map(item => (
                    <div
                        key={item.key}
                        onClick={() => setVisibleSeries(prev => ({ ...prev, [item.key]: !prev[item.key] }))}
                        style={{
                            display: 'flex', alignItems: 'center', cursor: 'pointer',
                            opacity: visibleSeries[item.key] ? 1 : 0.5
                        }}
                    >
                        <div style={{ width: 10, height: 10, borderRadius: '50%', backgroundColor: item.color, marginRight: 5 }}></div>
                        <span style={{ fontSize: '12px', color: '#9ca3af' }}>{item.label}</span>
                    </div>
                ))}
            </div>


        </div>
    );
};

export default PortfolioChart;
