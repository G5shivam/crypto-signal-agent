import { useEffect, useRef, useState } from "react";
import { createChart, CandlestickSeries, HistogramSeries, LineSeries, createSeriesMarkers, CrosshairMode, LineStyle } from "lightweight-charts";
import { api, fmtPrice, TF_INTERVAL, TF_SECONDS } from "../api.js";

const EMAS = [
  { period: 20, color: "#f59e0b" },
  { period: 50, color: "#3b82f6" },
  { period: 200, color: "#a855f7" },
];
const UP = "#22c55e";
const DOWN = "#ef4444";

function emaValues(closes, period) {
  const out = new Array(closes.length).fill(null);
  if (closes.length < period) return out;
  const k = 2 / (period + 1);
  let e = closes.slice(0, period).reduce((a, b) => a + b, 0) / period;
  out[period - 1] = e;
  for (let i = period; i < closes.length; i++) {
    e = closes[i] * k + e * (1 - k);
    out[i] = e;
  }
  return out;
}

function precisionFor(price) {
  return price >= 1000 ? 2 : price >= 1 ? 4 : price >= 0.01 ? 5 : 8;
}

/**
 * Live candlestick chart.
 * props: symbol, timeframe, plan (draws its levels), markers ([{time ms, side}]),
 *        onPrice(lastPrice) throttled to 1/s, onStatus("live"|"connecting"|"offline")
 */
export default function Chart({ symbol, timeframe, plan, markers = [], onPrice, onStatus }) {
  const boxRef = useRef(null);
  const chartRef = useRef(null);
  const s = useRef({}); // series + live data that must not trigger renders
  const [legend, setLegend] = useState(null);
  const [message, setMessage] = useState("Loading chart…");
  const [dataVersion, setDataVersion] = useState(0);
  const cb = useRef({ onPrice, onStatus });
  cb.current = { onPrice, onStatus };

  // Create the chart once
  useEffect(() => {
    const chart = createChart(boxRef.current, {
      autoSize: true,
      layout: { background: { color: "#0b0e14" }, textColor: "#8a93a6", fontSize: 11 },
      grid: { vertLines: { color: "#141a26" }, horzLines: { color: "#141a26" } },
      crosshair: { mode: CrosshairMode.Normal },
      rightPriceScale: { borderColor: "#232b3b" },
      timeScale: { borderColor: "#232b3b", timeVisible: true, secondsVisible: false },
    });
    const candles = chart.addSeries(CandlestickSeries, {
      upColor: UP, downColor: DOWN, borderUpColor: UP, borderDownColor: DOWN, wickUpColor: UP, wickDownColor: DOWN,
    });
    const volume = chart.addSeries(HistogramSeries, { priceScaleId: "vol", priceFormat: { type: "volume" }, lastValueVisible: false, priceLineVisible: false });
    chart.priceScale("vol").applyOptions({ scaleMargins: { top: 0.82, bottom: 0 } });
    const emas = EMAS.map(e => chart.addSeries(LineSeries, { color: e.color, lineWidth: 1, priceLineVisible: false, lastValueVisible: false, crosshairMarkerVisible: false }));
    const markerApi = createSeriesMarkers(candles, []);
    s.current = { candles, volume, emas, markerApi, bars: [], emaVals: EMAS.map(() => []), lines: [] };
    chartRef.current = chart;

    chart.subscribeCrosshairMove(param => {
      const d = param.seriesData?.get(candles);
      setLegend(d && d.open !== undefined ? d : null);
    });
    return () => {
      chart.remove();
      chartRef.current = null;
    };
  }, []);

  // Load history + stream live candles whenever symbol/timeframe changes
  useEffect(() => {
    const interval = TF_INTERVAL[timeframe];
    let disposed = false;
    let ws = null;
    let retryTimer = null;
    let attempt = 0;
    let lastPriceEmit = 0;
    const st = s.current;
    setMessage("Loading chart…");
    setLegend(null);

    const applyBar = bar => {
      const { bars, emaVals } = st;
      const last = bars.at(-1);
      if (last && bar.time < last.time) return; // late message for an old candle
      if (last && bar.time === last.time) bars[bars.length - 1] = bar;
      else {
        bars.push(bar);
        emaVals.forEach(arr => arr.push(null));
      }
      const n = bars.length;
      st.candles.update(bar);
      st.volume.update({ time: bar.time, value: bar.volume, color: bar.close >= bar.open ? "rgba(34,197,94,.35)" : "rgba(239,68,68,.35)" });
      EMAS.forEach((e, i) => {
        const prev = emaVals[i][n - 2];
        if (prev === null || prev === undefined) return;
        const k = 2 / (e.period + 1);
        const v = bar.close * k + prev * (1 - k);
        emaVals[i][n - 1] = v;
        st.emas[i].update({ time: bar.time, value: v });
      });
      const now = Date.now();
      if (now - lastPriceEmit > 1000) {
        lastPriceEmit = now;
        cb.current.onPrice?.(bar.close);
      }
    };

    const connect = () => {
      if (disposed) return;
      cb.current.onStatus?.("connecting");
      ws = new WebSocket(`wss://stream.binance.com:9443/ws/${symbol.toLowerCase()}@kline_${interval}`);
      ws.onopen = () => { attempt = 0; cb.current.onStatus?.("live"); };
      ws.onmessage = ev => {
        let msg;
        try { msg = JSON.parse(ev.data); } catch { return; }
        const k = msg.k;
        if (!k || msg.s !== symbol) return;
        applyBar({ time: Math.floor(k.t / 1000), open: +k.o, high: +k.h, low: +k.l, close: +k.c, volume: +k.v });
      };
      ws.onclose = () => {
        if (disposed) return;
        cb.current.onStatus?.("offline");
        retryTimer = setTimeout(connect, Math.min(30_000, 1000 * 2 ** attempt++));
      };
      ws.onerror = () => ws.close();
    };

    (async () => {
      try {
        const { candles } = await api(`/candles/${symbol}?interval=${interval}&limit=1000`);
        if (disposed) return;
        const bars = candles.map(c => ({ time: Math.floor(c.time / 1000), open: c.open, high: c.high, low: c.low, close: c.close, volume: c.volume }));
        const closes = bars.map(b => b.close);
        st.bars = bars;
        st.emaVals = EMAS.map(e => emaValues(closes, e.period));
        const precision = precisionFor(closes.at(-1) || 1);
        st.candles.applyOptions({ priceFormat: { type: "price", precision, minMove: 10 ** -precision } });
        st.candles.setData(bars);
        st.volume.setData(bars.map(b => ({ time: b.time, value: b.volume, color: b.close >= b.open ? "rgba(34,197,94,.35)" : "rgba(239,68,68,.35)" })));
        EMAS.forEach((e, i) => st.emas[i].setData(bars.map((b, j) => (st.emaVals[i][j] === null ? { time: b.time } : { time: b.time, value: st.emaVals[i][j] }))));
        chartRef.current?.timeScale().scrollToRealTime();
        if (bars.length) cb.current.onPrice?.(bars.at(-1).close);
        setMessage(bars.length ? null : "No data for this market");
        setDataVersion(v => v + 1);
        connect();
      } catch (err) {
        if (!disposed) setMessage(err.message);
      }
    })();

    return () => {
      disposed = true;
      clearTimeout(retryTimer);
      if (ws) { ws.onclose = null; ws.close(); }
    };
  }, [symbol, timeframe]);

  // Plan levels as horizontal lines
  useEffect(() => {
    const st = s.current;
    if (!st.candles) return;
    st.lines.forEach(l => st.candles.removePriceLine(l));
    st.lines = [];
    if (!plan || plan.side === "NONE" || !Number.isFinite(plan.stop)) return;
    const add = (price, color, title, lineStyle = LineStyle.Solid) => {
      if (Number.isFinite(price)) st.lines.push(st.candles.createPriceLine({ price, color, title, lineWidth: 1, lineStyle, axisLabelVisible: true }));
    };
    add(plan.entry, "#3b82f6", "ENTRY");
    add(plan.chaseLimit, "#5b6478", "NO CHASE", LineStyle.Dotted);
    add(plan.stop, "#ef4444", "STOP", LineStyle.Dashed);
    add(plan.tp1, "#22c55e", "TP1", LineStyle.Dashed);
    add(plan.tp2, "#22c55e", "TP2");
  }, [plan]);

  // Past signals as arrows on the candles
  useEffect(() => {
    const st = s.current;
    if (!st.markerApi) return;
    const step = TF_SECONDS[timeframe];
    const times = new Set(st.bars.map(b => b.time));
    const list = markers
      .filter(m => m.side === "LONG" || m.side === "SHORT")
      .map(m => {
        const long = m.side === "LONG";
        return {
          time: Math.floor(m.time / 1000 / step) * step,
          position: long ? "belowBar" : "aboveBar",
          color: long ? "#22c55e" : "#ef4444",
          shape: long ? "arrowUp" : "arrowDown",
          text: m.label || (long ? "BUY" : "SELL"),
        };
      })
      .filter(m => times.has(m.time))
      .sort((a, b) => a.time - b.time);
    st.markerApi.setMarkers(list);
  }, [markers, timeframe, dataVersion]);

  const chg = legend ? ((legend.close - legend.open) / legend.open) * 100 : null;
  return (
    <div className="chart-box">
      <div ref={boxRef} style={{ position: "absolute", inset: 0 }} />
      <div className="legend">
        {legend ? (
          <>
            O <span className="mono">{fmtPrice(legend.open)}</span> H <span>{fmtPrice(legend.high)}</span> L <span>{fmtPrice(legend.low)}</span> C{" "}
            <span className={chg >= 0 ? "up" : "down"}>{fmtPrice(legend.close)} ({chg >= 0 ? "+" : ""}{chg.toFixed(2)}%)</span>
          </>
        ) : (
          <>
            {EMAS.map(e => (
              <span key={e.period} style={{ color: e.color, marginRight: 10 }}>EMA {e.period}</span>
            ))}
          </>
        )}
      </div>
      {message && <div className="overlay-msg">{message}</div>}
    </div>
  );
}
