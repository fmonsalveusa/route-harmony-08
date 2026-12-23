import { todayET } from '@/lib/dateUtils';
import { useMemo, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { AreaChart, Area, XAxis, YAxis, CartesianGrid, Tooltip, ResponsiveContainer } from 'recharts';
import { supabase } from '@/integrations/supabase/client';

type PeriodFilter = 'last10' | 'ytd' | 'this_month' | 'last_month';

async function fetchWeeklyData() {
  const currentYear = new Date().getFullYear();

  // Usamos la vista weekly_production — ya agrupa en Supabase,
  // nunca vamos a tener problema de límite de 1000 filas
  const { data, error } = await supabase
    .from('weekly_production')
    .select('iso_year, iso_week, total_rate, driver_id, service_type')
    .gte('iso_year', currentYear - 1) // traemos año actual y anterior para el filtro last10
    .order('iso_year', { ascending: true })
    .order('iso_week', { ascending: true });

  if (error) throw error;
  return data ?? [];
}

function padWeek(week: number): string {
  return String(week).padStart(2, '0');
}

function weekKey(iso_year: number, iso_week: number): string {
  return `${iso_year}-W${padWeek(iso_week)}`;
}

/** Lo facturado en cargas de Dispatch Service NO cuenta (es producción del cliente, no nuestra):
 *  solo se ve si se elige "Dispatch Service" en el filtro Driver Type. */
export function WeeklyRatesChart({ driverIds, serviceType = 'all' }: { driverIds?: Set<string>; serviceType?: string }) {
  const [period, setPeriod] = useState<PeriodFilter>('last10');

  const { data: rawRows = [] } = useQuery({
    queryKey: ['weekly-rates-chart', todayET()],
    queryFn: fetchWeeklyData,
    staleTime: 5 * 60 * 1000,
  });

  const { data, trend } = useMemo(() => {
    const now = new Date();
    const currentYear = now.getFullYear();
    const currentMonth = now.getMonth(); // 0-indexed

    // Agrupar filas de la vista por semana (puede haber múltiples filas por semana si hay varios drivers)
    const byWeek: Record<string, number> = {};

    rawRows.forEach(r => {
      if (serviceType !== 'dispatch_service' && r.service_type === 'dispatch_service') return;
      if (driverIds && r.driver_id && !driverIds.has(r.driver_id)) return;

      // Filtrar según período seleccionado
      if (period === 'ytd' && r.iso_year !== currentYear) return;
      if (period === 'this_month') {
        // Aproximación: semana debe caer en el mes actual
        const approxDate = new Date(r.iso_year, 0, 1 + (r.iso_week - 1) * 7);
        if (approxDate.getMonth() !== currentMonth || approxDate.getFullYear() !== currentYear) return;
      }
      if (period === 'last_month') {
        const lastMonth = currentMonth === 0 ? 11 : currentMonth - 1;
        const lastMonthYear = currentMonth === 0 ? currentYear - 1 : currentYear;
        const approxDate = new Date(r.iso_year, 0, 1 + (r.iso_week - 1) * 7);
        if (approxDate.getMonth() !== lastMonth || approxDate.getFullYear() !== lastMonthYear) return;
      }

      const key = weekKey(r.iso_year, r.iso_week);
      byWeek[key] = (byWeek[key] || 0) + Number(r.total_rate);
    });

    let sorted = Object.entries(byWeek)
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([week, total], i, arr) => {
        let pctChange: number | null = null;
        if (i > 0) {
          const prev = arr[i - 1][1];
          if (prev > 0) pctChange = ((total - prev) / prev) * 100;
        }
        return { week: week.replace(/^\d{4}-/, ''), total, pctChange };
      });

    if (period === 'last10') {
      sorted = sorted.slice(-10);
    }

    let trend: { value: string; positive: boolean } | null = null;
    if (sorted.length >= 2) {
      const last = sorted[sorted.length - 1];
      if (last.pctChange !== null) {
        trend = { value: `${Math.abs(last.pctChange).toFixed(1)}%`, positive: last.pctChange >= 0 };
      }
    }

    return { data: sorted, trend };
  }, [rawRows, period, driverIds, serviceType]);

  const periodLabels: Record<PeriodFilter, string> = {
    last10: 'Last 10 Weeks',
    ytd: 'YTD',
    this_month: 'This Month',
    last_month: 'Last Month',
  };

  return (
    <div className="glass-card p-0 overflow-hidden">
      <div className="px-6 pt-5 pb-2">
        <div className="flex items-center justify-between">
          <div>
            <h3 className="text-base font-medium text-[#1f1f1f] dark:text-foreground">Weekly Production</h3>
            {serviceType === 'all' && <p className="text-xs text-muted-foreground">Company Drivers + Owner Operators</p>}
          </div>
          <div className="flex gap-1">
            {(Object.keys(periodLabels) as PeriodFilter[]).map((key) => (
              <button
                key={key}
                onClick={() => setPeriod(key)}
                className={`px-2 py-1 rounded text-xs font-medium transition-colors ${
                  period === key
                    ? 'bg-primary text-primary-foreground'
                    : 'text-muted-foreground hover:text-foreground hover:bg-muted'
                }`}
              >
                {periodLabels[key]}
              </button>
            ))}
          </div>
        </div>
      </div>
      <div className="px-6 pb-6">
        {data.length === 0 ? (
          <p className="text-sm text-muted-foreground text-center py-10">No data</p>
        ) : (
          <ResponsiveContainer width="100%" height={300}>
            <AreaChart data={data}>
              <defs>
                <linearGradient id="weeklyRateGradient" x1="0" y1="0" x2="0" y2="1">
                  <stop offset="5%" stopColor="hsl(var(--primary))" stopOpacity={0.4} />
                  <stop offset="95%" stopColor="hsl(var(--primary))" stopOpacity={0.05} />
                </linearGradient>
              </defs>
              <CartesianGrid strokeDasharray="3 3" stroke="hsl(var(--border))" />
              <XAxis
                dataKey="week"
                tick={{ fontSize: 12, fill: 'hsl(var(--muted-foreground))' }}
                interval={data.length > 20 ? Math.floor(data.length / 10) : 0}
                angle={-45}
                textAnchor="end"
                height={50}
                padding={{ left: 30, right: 40 }}
              />
              <YAxis
                tick={{ fontSize: 11, fill: 'hsl(var(--muted-foreground))' }}
                tickFormatter={v => `$${(v / 1000).toFixed(0)}k`}
                domain={[0, (max: number) => Math.ceil(max * 1.1 / 1000) * 1000]}
              />
              <Tooltip
                formatter={(v: number) => [`$${v.toLocaleString()}`, 'Total Rate']}
                contentStyle={{
                  backgroundColor: 'hsl(var(--card))',
                  borderColor: 'hsl(var(--border))',
                  borderRadius: 8,
                  fontSize: 12,
                }}
              />
              <Area
                type="monotone"
                dataKey="total"
                stroke="hsl(var(--primary))"
                strokeWidth={2}
                fill="url(#weeklyRateGradient)"
                dot={{ r: data.length <= 20 ? 4 : 0, fill: 'hsl(var(--primary))' }}
                activeDot={{ r: 6, strokeWidth: 2 }}
                label={data.length <= 20 ? ({ x, y, value, index }: any) => {
                  const item = data[index];
                  const pct = item?.pctChange;
                  const valText = `$${Number(value).toLocaleString()}`;
                  const pctText = pct !== null && pct !== undefined ? ` ${pct >= 0 ? '↑' : '↓'}${Math.abs(pct).toFixed(1)}%` : '';
                  return (
                    <text x={x} y={y - 12} textAnchor="middle" fontSize={11} fontWeight={700}>
                      <tspan fill="hsl(var(--foreground))">{valText}</tspan>
                      {pctText && (
                        <tspan fill={pct! >= 0 ? 'hsl(var(--success))' : 'hsl(var(--destructive))'} fontSize={9}>{pctText}</tspan>
                      )}
                    </text>
                  );
                } : undefined}
              />
            </AreaChart>
          </ResponsiveContainer>
        )}
      </div>
    </div>
  );
}
