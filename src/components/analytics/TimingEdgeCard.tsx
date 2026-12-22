"use client";

import { useTranslations } from "next-intl";
import { Bar, BarChart, CartesianGrid, Cell, ResponsiveContainer, Tooltip, XAxis, YAxis } from "recharts";
import {
  calculateHourPerformance,
  calculateTradeNumberPerformance,
  worstHour,
  worstTradeNumberTail,
  type TimingBucket,
} from "@/lib/analyticsMath";
import type { ResetOverride } from "@/lib/tradingDay";
import { useFormat } from "@/lib/useFormat";
import type { Trade } from "@/store/useTradeStore";

function TimingChart({ data }: { data: (TimingBucket & { label: string })[] }) {
  const t = useTranslations("TimingEdge");
  const fmt = useFormat();
  return (
    <div className="h-44 w-full">
      <ResponsiveContainer width="100%" height="100%">
        <BarChart data={data} margin={{ top: 8, right: 8, left: 0, bottom: 0 }}>
          <CartesianGrid strokeDasharray="3 3" stroke="#ffffff10" vertical={false} />
          <XAxis dataKey="label" stroke="#9ca3af" fontSize={12} tickLine={false} axisLine={false} dy={6} />
          <YAxis stroke="#9ca3af" fontSize={12} tickLine={false} axisLine={false} tickFormatter={(v) => fmt.money(Number(v), { decimals: 0 })} />
          <Tooltip
            cursor={{ fill: "#ffffff05" }}
            contentStyle={{ backgroundColor: "#111827E6", border: "1px solid rgba(255,255,255,0.1)", borderRadius: "0.75rem", color: "#fff" }}
            formatter={(value, _name, props) => {
              const item = props?.payload as TimingBucket;
              const summary = t("tooltip", {
                amount: fmt.money(Number(value), { sign: "always" }),
                winRate: item.winRate,
                count: item.tradeCount,
              });
              return [item.avgR === null ? summary : `${summary} · ${fmt.r(item.avgR, { sign: "always" })}`, t("net_pnl")];
            }}
          />
          <Bar dataKey="netPnl" radius={[4, 4, 0, 0]} maxBarSize={44}>
            {data.map((b) => (
              <Cell key={b.key} fill={b.netPnl >= 0 ? "#10b981" : "#ef4444"} />
            ))}
          </Bar>
        </BarChart>
      </ResponsiveContainer>
    </div>
  );
}

interface TimingEdgeCardProps {
  /** timeframe-filtered */
  trades: Trade[];
  /** full account history: trade numbers come from it */
  history: Trade[];
  tz: string | null;
  resetOverride: ResetOverride | null;
}

export function TimingEdgeCard({ trades, history, tz, resetOverride }: TimingEdgeCardProps) {
  const t = useTranslations("TimingEdge");
  const fmt = useFormat();
  if (!tz) return null;

  const hours = calculateHourPerformance(trades, tz);
  const numbers = calculateTradeNumberPerformance(trades, history, { tz, resetOverride });
  const badHour = worstHour(hours);
  const tail = worstTradeNumberTail(numbers);
  const loss = (value: number) => fmt.money(value, { decimals: 0 });

  return (
    <div data-testid="timing-edge-card" className="bg-gray-900/50 border border-white/10 p-5 rounded-lg grid grid-cols-1 lg:grid-cols-2 gap-6">
      <div className="flex flex-col gap-2">
        <h3 className="text-base font-bold text-white">{t("hour_title")}</h3>
        <p className="text-sm text-gray-300">
          {badHour ? t("hour_sentence", { hour: badHour.key, amount: loss(badHour.netPnl), count: badHour.tradeCount }) : t("not_enough")}
        </p>
        <TimingChart data={hours.filter((b) => b.tradeCount > 0).map((b) => ({ ...b, label: t("hour_label", { hour: b.key }) }))} />
        <p className="text-xs text-gray-500">{t("hour_note")}</p>
      </div>
      <div className="flex flex-col gap-2">
        <h3 className="text-base font-bold text-white">{t("number_title")}</h3>
        <p className="text-sm text-gray-300">
          {tail ? t("number_sentence", { from: tail.from, amount: loss(Math.abs(tail.netPnl)), count: tail.tradeCount }) : t("not_enough")}
        </p>
        <TimingChart
          data={numbers.filter((b) => b.tradeCount > 0).map((b) => ({ ...b, label: b.key === 5 ? "5+" : String(b.key) }))}
        />
      </div>
    </div>
  );
}
