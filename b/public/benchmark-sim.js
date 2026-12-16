// Pure 0050 benchmark live-quote overlay and price-move scenario simulation.
// Side-effect-free: never reads DOM, never mutates inputs, never writes to the ledger.

const num = (v) => Number(v) || 0;

export function classifySimulationAsset(position, benchmarkSecurityId = "") {
  if (position?.isBenchmark || (benchmarkSecurityId && position?.securityId === benchmarkSecurityId)) {
    return "BENCHMARK";
  }
  const symbol = String(position?.symbol || "").trim().toUpperCase();
  const name = String(position?.name || "").trim();
  const assetType = String(position?.assetType || "").trim().toUpperCase();
  // Matches app-b.js leveraged() detection for 2x leveraged ETFs (e.g. 00631L, 00685L).
  if (/^\d{4,5}L$/i.test(symbol) || /正2/.test(name)) {
    return "LEVERAGED_2X";
  }
  if (/^\d{4,5}B$/i.test(symbol) || /債/.test(name) || assetType === "BOND") {
    return "BOND";
  }
  return "OTHER_EQUITY";
}

export function positionBeta(category, mode = "conservative") {
  if (category === "BENCHMARK") return 1;
  if (category === "LEVERAGED_2X") return 2;
  if (category === "BOND") return 0;
  return mode === "equity_linked" ? 1 : 0;
}

export function benchmarkQuoteTargetIds(benchmark, stocks = {}) {
  const ids = [];
  const seen = new Set();
  const addId = (id) => {
    if (!id || seen.has(id) || !stocks[id]) return;
    seen.add(id);
    ids.push(id);
  };
  addId(benchmark?.securityId);
  for (const pos of benchmark?.positions || []) {
    if (num(pos?.shares) !== 0) addId(pos.securityId);
  }
  return ids;
}

function quoteDateOf(quote) {
  return String(quote?.sourceDate || quote?.quoteTime || "").slice(0, 10);
}

function basePositionsFor(benchmark) {
  if (Array.isArray(benchmark?.positions)) return benchmark.positions;
  const actualShares = num(benchmark?.actualShares);
  if (!actualShares || !benchmark?.securityId) return [];
  const price = num(benchmark?.reportPrice);
  return [{
    securityId: benchmark.securityId,
    symbol: benchmark.symbol || "0050",
    name: benchmark.name || benchmark.symbol || "元大台灣50",
    assetType: "ETF",
    shares: actualShares,
    price,
    priceSource: benchmark.reportPriceSource || "",
    value: actualShares * price,
    isBenchmark: true
  }];
}

function resolveQuoteForSecurity(securityId, basePrice, baseSource, reportDate, liveQuotesById, fallbackQuotesById) {
  const live = liveQuotesById?.[securityId];
  if (live && num(live.price) > 0) {
    return {
      price: num(live.price),
      source: String(live.source || "即時報價"),
      quoteTime: String(live.quoteTime || ""),
      isLive: true
    };
  }
  const fb = fallbackQuotesById?.[securityId];
  const fbDate = quoteDateOf(fb);
  if (fb && num(fb.price) > 0 && fbDate && (!reportDate || fbDate >= reportDate)) {
    return {
      price: num(fb.price),
      source: `${fb.source || "市場報價"} ${fbDate}`.trim(),
      quoteTime: String(fb.quoteTime || ""),
      isLive: false
    };
  }
  return {
    price: num(basePrice),
    source: String(baseSource || ""),
    quoteTime: "",
    isLive: false
  };
}

export function applyLiveBenchmarkQuotes(benchmark, liveQuotesById = {}, options = {}) {
  if (!benchmark) return null;
  const fallbackQuotesById = options?.fallbackQuotesById || {};
  const reportDate = String(benchmark.reportDate || "");
  const benchmarkSecurityId = String(benchmark.securityId || "");
  const baseReportPrice = num(benchmark.reportPrice);
  const resolvedBenchmark = resolveQuoteForSecurity(
    benchmarkSecurityId,
    baseReportPrice,
    benchmark.reportPriceSource,
    reportDate,
    liveQuotesById,
    fallbackQuotesById
  );
  const currentPrice = resolvedBenchmark.price;
  const reportPriceSource = resolvedBenchmark.source || benchmark.reportPriceSource || "無基準價";

  let otherInventoryValue = 0;
  let latestLiveTime = resolvedBenchmark.isLive ? resolvedBenchmark.quoteTime : "";
  const positions = basePositionsFor(benchmark).map((pos) => {
    const isBench = Boolean(pos.isBenchmark || (benchmarkSecurityId && pos.securityId === benchmarkSecurityId));
    const resolved = isBench
      ? resolvedBenchmark
      : resolveQuoteForSecurity(pos.securityId, pos.price, pos.priceSource, reportDate, liveQuotesById, fallbackQuotesById);
    const shares = num(pos.shares);
    const price = resolved.price;
    const value = shares * price;
    if (!isBench) otherInventoryValue += value;
    if (resolved.isLive && resolved.quoteTime && (!latestLiveTime || resolved.quoteTime > latestLiveTime)) {
      latestLiveTime = resolved.quoteTime;
    }
    return {
      ...pos,
      isBenchmark: isBench,
      category: classifySimulationAsset({ ...pos, isBenchmark: isBench }, benchmarkSecurityId),
      shares,
      price,
      priceSource: resolved.source || pos.priceSource || "",
      quoteTime: resolved.quoteTime || "",
      isLive: resolved.isLive,
      value
    };
  });

  const targetIds = [];
  const targetSeen = new Set();
  const trackTarget = (id) => {
    if (!id || targetSeen.has(id)) return;
    targetSeen.add(id);
    targetIds.push(id);
  };
  trackTarget(benchmarkSecurityId);
  for (const pos of positions) {
    if (pos.shares !== 0) trackTarget(pos.securityId);
  }
  const liveQuoteCount = targetIds.filter((id) => num(liveQuotesById?.[id]?.price) > 0).length;

  const actualShares = num(benchmark.actualShares);
  const cash = num(benchmark.cash);
  const passiveShares = num(benchmark.passiveShares);
  const cashEquivalentShares = currentPrice ? cash / currentPrice : 0;
  const otherEquivalentShares = currentPrice ? otherInventoryValue / currentPrice : 0;
  const operationEquivalentShares = actualShares + cashEquivalentShares + otherEquivalentShares;
  const activeValue = actualShares * currentPrice + otherInventoryValue + cash;
  const passiveValue = passiveShares * currentPrice;
  const excessShares = operationEquivalentShares - passiveShares;
  const excessValue = excessShares * currentPrice;
  const excessRate = passiveShares ? excessShares / passiveShares : 0;
  const benchmarkRatio = passiveShares ? operationEquivalentShares / passiveShares : null;
  const cumulativeDeposit = num(benchmark.cumulativeDeposit);
  const cumulativeWithdraw = num(benchmark.cumulativeWithdraw);
  const netContribution = benchmark.netContribution !== undefined ? num(benchmark.netContribution) : cumulativeDeposit - cumulativeWithdraw;
  const passiveAverageCost = passiveShares > 0 && netContribution > 0 ? netContribution / passiveShares : null;
  const activeAverageCost = operationEquivalentShares > 0 && netContribution > 0 ? netContribution / operationEquivalentShares : null;
  const averageCostDiff = activeAverageCost !== null && passiveAverageCost !== null ? activeAverageCost - passiveAverageCost : null;
  const averageCostDiffRate = averageCostDiff !== null && passiveAverageCost > 0 ? averageCostDiff / passiveAverageCost : null;
  const equivalentAverageCost = operationEquivalentShares ? netContribution / operationEquivalentShares : 0;

  return {
    ...benchmark,
    baseReportPrice,
    reportPrice: currentPrice,
    reportPriceSource,
    cash,
    actualShares,
    otherInventoryValue,
    cashEquivalentShares,
    otherEquivalentShares,
    operationEquivalentShares,
    activeValue,
    passiveShares,
    passiveValue,
    excessShares,
    excessValue,
    excessRate,
    benchmarkRatio,
    netContribution,
    passiveAverageCost,
    activeAverageCost,
    averageCostDiff,
    averageCostDiffRate,
    equivalentAverageCost,
    positions,
    isLiveComparison: Boolean(resolvedBenchmark.isLive || positions.some((pos) => pos.isLive)),
    liveBenchmarkUsed: resolvedBenchmark.isLive,
    liveQuoteCount,
    totalQuoteTargets: targetIds.length,
    liveQuoteTime: latestLiveTime
  };
}

function solveBreakeven({ basePrice, passiveShares, baseActiveValue, basePassiveValue, activeBetaExposure, lev2xValue }) {
  if (!(basePrice > 0) || !(passiveShares > 0)) return null;
  const baseDiff = baseActiveValue - basePassiveValue;
  const slope1 = activeBetaExposure - basePassiveValue;
  const hasLev2x = Math.abs(lev2xValue) > 1e-6;
  const minR1 = hasLev2x ? -0.5 : -0.95;
  if (Math.abs(baseDiff) < 1e-6) {
    return { changePct: 0, price: basePrice, slope: slope1 };
  }
  if (Math.abs(slope1) > 1e-6) {
    const rawR1 = -baseDiff / slope1;
    const r1 = Math.abs(rawR1) < 1e-9 ? 0 : rawR1;
    if (r1 >= minR1 && r1 <= 5) {
      return { changePct: r1 * 100, price: basePrice * (1 + r1), slope: slope1 };
    }
  }
  if (hasLev2x) {
    const baseActiveNoLev = baseActiveValue - lev2xValue;
    const slope2 = (activeBetaExposure - 2 * lev2xValue) - basePassiveValue;
    if (Math.abs(slope2) > 1e-6) {
      const r2 = -(baseActiveNoLev - basePassiveValue) / slope2;
      if (r2 <= -0.5 && r2 > -0.95) {
        return { changePct: r2 * 100, price: basePrice * (1 + r2), slope: slope2 };
      }
    }
  }
  return null;
}

export function simulate0050Scenario(snapshot, changePct = 0, mode = "conservative") {
  const normalizedMode = mode === "equity_linked" ? "equity_linked" : "conservative";
  const pct = Number(changePct) || 0;
  const r = Math.max(-0.95, pct / 100);
  const basePrice = num(snapshot?.reportPrice);
  const simulatedPrice = basePrice * (1 + r);
  const netContribution = snapshot?.netContribution !== undefined
    ? num(snapshot.netContribution)
    : num(snapshot?.cumulativeDeposit) - num(snapshot?.cumulativeWithdraw);

  const passiveShares = num(snapshot?.passiveShares);
  const basePassiveValue = passiveShares * basePrice;
  const passiveValue = passiveShares * simulatedPrice;
  const passivePnl = passiveValue - netContribution;
  const passiveReturnRate = netContribution > 0 ? passivePnl / netContribution : null;
  const passiveAverageCost = snapshot?.passiveAverageCost !== undefined
    ? snapshot.passiveAverageCost
    : (passiveShares > 0 && netContribution > 0 ? netContribution / passiveShares : null);

  let benchmarkValue = 0;
  let lev2xValue = 0;
  let otherEquityValue = 0;
  let bondValue = 0;
  let baseStockValue = 0;
  let activeStockValue = 0;
  let activeBetaExposure = 0;

  for (const pos of basePositionsFor(snapshot)) {
    const category = pos.category || classifySimulationAsset(pos, snapshot?.securityId);
    const baseValue = pos.value !== undefined ? num(pos.value) : num(pos.shares) * num(pos.price);
    const beta = positionBeta(category, normalizedMode);
    const factor = Math.max(0, 1 + beta * r);
    baseStockValue += baseValue;
    activeStockValue += baseValue * factor;
    activeBetaExposure += baseValue * beta;
    if (category === "BENCHMARK") benchmarkValue += baseValue;
    else if (category === "LEVERAGED_2X") lev2xValue += baseValue;
    else if (category === "BOND") bondValue += baseValue;
    else otherEquityValue += baseValue;
  }

  const cash = num(snapshot?.cash);
  const baseActiveValue = baseStockValue + cash;
  const activeValue = activeStockValue + cash;
  const activePnl = activeValue - netContribution;
  const activeReturnRate = netContribution > 0 ? activePnl / netContribution : null;
  const activeEquivalentShares = simulatedPrice > 0 ? activeValue / simulatedPrice : 0;
  const activeAverageCost = activeEquivalentShares > 0 && netContribution > 0 ? netContribution / activeEquivalentShares : null;

  const diffValue = activeValue - passiveValue;
  const diffShares = activeEquivalentShares - passiveShares;
  const diffReturnRate = activeReturnRate !== null && passiveReturnRate !== null ? activeReturnRate - passiveReturnRate : null;
  const diffAverageCost = activeAverageCost !== null && passiveAverageCost !== null ? activeAverageCost - passiveAverageCost : null;
  const diffAverageCostRate = diffAverageCost !== null && passiveAverageCost > 0 ? diffAverageCost / passiveAverageCost : null;

  const breakeven = solveBreakeven({
    basePrice,
    passiveShares,
    baseActiveValue,
    basePassiveValue,
    activeBetaExposure,
    lev2xValue
  });

  return {
    changePct: r * 100,
    mode: normalizedMode,
    basePrice,
    simulatedPrice,
    netContribution,
    passiveShares,
    passiveValue,
    passivePnl,
    passiveReturnRate,
    passiveAverageCost,
    activeValue,
    activeStockValue,
    activeCash: cash,
    activePnl,
    activeReturnRate,
    activeEquivalentShares,
    activeAverageCost,
    diffValue,
    diffShares,
    diffReturnRate,
    diffAverageCost,
    diffAverageCostRate,
    breakeven,
    breakdown: {
      benchmarkValue,
      lev2xValue,
      otherEquityValue,
      bondValue,
      cash,
      mode: normalizedMode
    }
  };
}
