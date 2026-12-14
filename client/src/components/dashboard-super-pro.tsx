import { useMemo, useState } from "react";
import { Link } from "wouter";
import { format } from "date-fns";
import {
  Area,
  AreaChart,
  CartesianGrid,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from "recharts";
import {
  ArrowUpRight,
  Layers,
  Package,
  Search,
  Server,
  Store,
  TrendingUp,
} from "lucide-react";
import { Card, CardContent, CardDescription, CardFooter, CardHeader, CardTitle } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Skeleton } from "@/components/ui/skeleton";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import { GeminiRealIcon } from "@/components/gemini-icon";

interface DashboardSuperProProps {
  stats: any;
  statsLoading: boolean;
  geminiOverview: any;
  allOrders: any[];
  ordersLoading: boolean;
}

export function DashboardSuperPro({
  stats,
  statsLoading,
  geminiOverview,
  allOrders,
  ordersLoading,
}: DashboardSuperProProps) {
  const [rangeDays, setRangeDays] = useState<7 | 14 | 30>(7);
  const [channelFilter, setChannelFilter] = useState<"all" | "store" | "partner" | "smm">("all");
  const [tableSearch, setTableSearch] = useState("");

  const lkrRate = 330;
  const dailyRevUsd = ((stats?.dailyRevenue || 0) / 100).toFixed(2);
  const dailyRevLkr = Math.round(((stats?.dailyRevenue || 0) / 100) * lkrRate).toLocaleString();
  const totalRevUsd = ((stats?.totalRevenue || 0) / 100).toFixed(2);
  const totalRevLkr = Math.round(((stats?.totalRevenue || 0) / 100) * lkrRate).toLocaleString();

  const chartData = useMemo(() => {
    return Array.from({ length: rangeDays }, (_, i) => {
      const base = new Date();
      base.setDate(base.getDate() - (rangeDays - 1 - i));
      const dayLabel = rangeDays <= 7 ? format(base, "EEE") : format(base, "MMM d");
      const dayStart = new Date(base);
      dayStart.setHours(0, 0, 0, 0);
      const dayEnd = new Date(base);
      dayEnd.setHours(23, 59, 59, 999);

      let dailyTotal = 0;
      let orderCount = 0;
      for (const order of allOrders) {
        if (!order.createdAt) continue;
        const d = new Date(order.createdAt);
        if (d >= dayStart && d <= dayEnd) {
          dailyTotal += parseFloat(String(order.amountUsd || "$0").replace(/[^0-9.]/g, "")) || 0;
          orderCount += 1;
        }
      }

      return {
        name: dayLabel,
        revenue: Number(dailyTotal.toFixed(2)),
        orders: orderCount,
      };
    });
  }, [allOrders, rangeDays]);

  const filteredOrders = useMemo(() => {
    const q = tableSearch.trim().toLowerCase();
    return allOrders
      .filter((order) => {
        if (channelFilter === "partner" && order.orderType !== "partner") return false;
        if (channelFilter === "smm" && order.orderType !== "smm") return false;
        if (channelFilter === "store" && (order.orderType === "partner" || order.orderType === "smm")) return false;
        if (!q) return true;
        return (
          String(order.title || "").toLowerCase().includes(q) ||
          String(order.buyer || "").toLowerCase().includes(q) ||
          String(order.typeLabel || "").toLowerCase().includes(q)
        );
      })
      .slice(0, 12);
  }, [allOrders, channelFilter, tableSearch]);

  return (
    <div className="space-y-6 w-full">
      {/* Gemini Activation Hub Bar (Clean Shadcn Style) */}
      <Card className="border-border bg-gradient-to-t from-primary/[0.04] to-card shadow-sm">
        <CardContent className="p-4 sm:p-5 flex flex-col md:flex-row md:items-center justify-between gap-4">
          <div className="flex items-center gap-3.5 min-w-0">
            <div className="flex size-11 items-center justify-center rounded-lg border border-border bg-muted/60 shrink-0">
              <GeminiRealIcon className="w-6 h-6" />
            </div>
            <div className="min-w-0">
              <div className="flex items-center gap-2 flex-wrap">
                <h2 className="text-base font-semibold tracking-tight">Gemini 6 Months · Activation Hub</h2>
                <Badge variant="outline" className="text-[11px] font-medium">
                  Live Partner API
                </Badge>
              </div>
              <p className="text-xs text-muted-foreground mt-0.5 flex flex-wrap gap-x-3 gap-y-0.5">
                <span>
                  Credits: <strong className="text-foreground font-mono">{geminiOverview?.stats?.totalRemainingUses ?? 0}</strong>
                </span>
                <span>
                  Active Links: <strong className="text-foreground font-mono">{geminiOverview?.stats?.activeClientLinksCount ?? 0}</strong>
                </span>
                <span>
                  Queue: <strong className="text-foreground font-mono">{geminiOverview?.queue?.queued ?? "—"}</strong>
                </span>
              </p>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2 shrink-0">
            <Button asChild size="sm" className="font-medium">
              <Link href="/imeshadmindashbord/gemini">
                Open Gemini Manager
                <ArrowUpRight className="size-3.5 ml-1" />
              </Link>
            </Button>
            <Button
              size="sm"
              variant="outline"
              onClick={() => window.open("/service-activation-gemini-com", "_blank")}
            >
              Portal Preview
              <ArrowUpRight className="size-3.5 ml-1" />
            </Button>
          </div>
        </CardContent>
      </Card>

      {/* Bundui SectionCards: 4 KPI Cards */}
      <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 xl:grid-cols-4">
        <Card className="bg-gradient-to-t from-primary/[0.04] to-card shadow-sm">
          <CardHeader className="pb-2">
            <div className="flex items-center justify-between gap-2">
              <CardDescription className="text-xs font-medium">Daily Revenue</CardDescription>
              <Badge variant="outline" className="text-[11px] gap-1 font-mono">
                <TrendingUp className="size-3" /> 24h
              </Badge>
            </div>
            <CardTitle className="text-2xl sm:text-3xl font-semibold tabular-nums tracking-tight pt-1">
              {statsLoading ? <Skeleton className="h-8 w-28" /> : `$${dailyRevUsd}`}
            </CardTitle>
          </CardHeader>
          <CardFooter className="flex-col items-start gap-1 text-xs pt-0">
            <div className="font-medium font-mono text-emerald-500">≈ Rs. {dailyRevLkr} LKR</div>
            <div className="text-muted-foreground">Last 24 hours across all stores</div>
          </CardFooter>
        </Card>

        <Card className="bg-gradient-to-t from-primary/[0.04] to-card shadow-sm">
          <CardHeader className="pb-2">
            <div className="flex items-center justify-between gap-2">
              <CardDescription className="text-xs font-medium">Total Revenue</CardDescription>
              <Badge variant="outline" className="text-[11px] gap-1 font-mono">
                All Time
              </Badge>
            </div>
            <CardTitle className="text-2xl sm:text-3xl font-semibold tabular-nums tracking-tight pt-1">
              {statsLoading ? <Skeleton className="h-8 w-28" /> : `$${totalRevUsd}`}
            </CardTitle>
          </CardHeader>
          <CardFooter className="flex-col items-start gap-1 text-xs pt-0">
            <div className="font-medium font-mono text-sky-500">≈ Rs. {totalRevLkr} LKR</div>
            <div className="text-muted-foreground">Total multi-channel gross revenue</div>
          </CardFooter>
        </Card>

        <Card className="bg-gradient-to-t from-primary/[0.04] to-card shadow-sm">
          <CardHeader className="pb-2">
            <div className="flex items-center justify-between gap-2">
              <CardDescription className="text-xs font-medium">Orders &amp; Sales</CardDescription>
              <Badge variant="outline" className="text-[11px] font-mono">
                {stats?.dailySales ?? 0} today
              </Badge>
            </div>
            <CardTitle className="text-2xl sm:text-3xl font-semibold tabular-nums tracking-tight pt-1">
              {statsLoading ? <Skeleton className="h-8 w-20" /> : stats?.totalSales ?? 0}
            </CardTitle>
          </CardHeader>
          <CardFooter className="flex-col items-start gap-1 text-xs pt-0">
            <div className="font-medium">Total fulfilled deliveries</div>
            <div className="text-muted-foreground">Direct, Partner &amp; SMM channels</div>
          </CardFooter>
        </Card>

        <Card className="bg-gradient-to-t from-primary/[0.04] to-card shadow-sm">
          <CardHeader className="pb-2">
            <div className="flex items-center justify-between gap-2">
              <CardDescription className="text-xs font-medium">Registered Customers</CardDescription>
              <Badge variant="outline" className="text-[11px] font-mono">
                {stats?.activeUsersToday ?? 0} active
              </Badge>
            </div>
            <CardTitle className="text-2xl sm:text-3xl font-semibold tabular-nums tracking-tight pt-1">
              {statsLoading ? <Skeleton className="h-8 w-20" /> : stats?.totalUsers ?? 0}
            </CardTitle>
          </CardHeader>
          <CardFooter className="flex-col items-start gap-1 text-xs pt-0">
            <div className="font-medium">+{stats?.monthlyUsers ?? 0} in past 30 days</div>
            <div className="text-muted-foreground">Active Telegram &amp; Web customers</div>
          </CardFooter>
        </Card>
      </div>

      {/* Bundui ChartAreaInteractive */}
      <Card className="shadow-sm">
        <CardHeader className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 pb-4">
          <div>
            <CardTitle className="text-base font-semibold">Revenue &amp; Orders Analytics</CardTitle>
            <CardDescription className="text-xs">
              Multi-channel daily revenue for the last {rangeDays} days
            </CardDescription>
          </div>
          <div className="inline-flex items-center rounded-lg border border-border bg-muted/40 p-1 self-start sm:self-auto">
            {([7, 14, 30] as const).map((days) => (
              <button
                key={days}
                type="button"
                onClick={() => setRangeDays(days)}
                className={`px-3 py-1 rounded-md text-xs font-medium transition-colors ${
                  rangeDays === days
                    ? "bg-background text-foreground shadow-sm border border-border"
                    : "text-muted-foreground hover:text-foreground"
                }`}
              >
                Last {days}d
              </button>
            ))}
          </div>
        </CardHeader>
        <CardContent className="px-2 sm:px-6 pt-0">
          <div className="h-[260px] sm:h-[300px] w-full">
            <ResponsiveContainer width="100%" height="100%">
              <AreaChart data={chartData} margin={{ top: 10, right: 12, left: -12, bottom: 0 }}>
                <defs>
                  <linearGradient id="bunduiAreaFill" x1="0" y1="0" x2="0" y2="1">
                    <stop offset="5%" stopColor="hsl(var(--chart-1))" stopOpacity={0.35} />
                    <stop offset="95%" stopColor="hsl(var(--chart-1))" stopOpacity={0.0} />
                  </linearGradient>
                </defs>
                <CartesianGrid strokeDasharray="3 3" stroke="hsl(var(--border))" vertical={false} />
                <XAxis
                  dataKey="name"
                  tickLine={false}
                  axisLine={false}
                  tickMargin={8}
                  fontSize={11}
                  stroke="hsl(var(--muted-foreground))"
                />
                <YAxis
                  tickLine={false}
                  axisLine={false}
                  fontSize={11}
                  stroke="hsl(var(--muted-foreground))"
                  tickFormatter={(v) => `$${v}`}
                />
                <Tooltip
                  contentStyle={{
                    backgroundColor: "hsl(var(--popover))",
                    borderColor: "hsl(var(--border))",
                    borderRadius: "8px",
                    color: "hsl(var(--popover-foreground))",
                    fontSize: "12px",
                  }}
                  formatter={(value: any, name: any) =>
                    name === "revenue" ? [`$${value} USD`, "Revenue"] : [value, "Orders"]
                  }
                />
                <Area
                  type="monotone"
                  dataKey="revenue"
                  stroke="hsl(var(--chart-1))"
                  fill="url(#bunduiAreaFill)"
                  strokeWidth={2}
                />
              </AreaChart>
            </ResponsiveContainer>
          </div>
        </CardContent>
      </Card>

      {/* Bundui DataTable Style Recent Multi-Store Orders */}
      <Card className="shadow-sm">
        <CardHeader className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
          <div>
            <CardTitle className="text-base font-semibold">Recent Multi-Channel Orders</CardTitle>
            <CardDescription className="text-xs">
              Real-time feed from Direct Store, Partner APIs, and SMM panels
            </CardDescription>
          </div>
          <div className="flex flex-col sm:flex-row items-stretch sm:items-center gap-2">
            <div className="inline-flex items-center rounded-lg border border-border bg-muted/40 p-1">
              {(
                [
                  { id: "all", label: "All" },
                  { id: "store", label: "Store" },
                  { id: "partner", label: "Partner" },
                  { id: "smm", label: "SMM" },
                ] as const
              ).map((tab) => (
                <button
                  key={tab.id}
                  type="button"
                  onClick={() => setChannelFilter(tab.id)}
                  className={`px-2.5 py-1 rounded-md text-xs font-medium transition-colors ${
                    channelFilter === tab.id
                      ? "bg-background text-foreground shadow-sm border border-border"
                      : "text-muted-foreground hover:text-foreground"
                  }`}
                >
                  {tab.label}
                </button>
              ))}
            </div>
            <div className="relative w-full sm:w-56">
              <Search className="size-3.5 absolute left-2.5 top-2.5 text-muted-foreground" />
              <Input
                value={tableSearch}
                onChange={(e) => setTableSearch(e.target.value)}
                placeholder="Search order or customer..."
                className="h-8 pl-8 text-xs"
              />
            </div>
          </div>
        </CardHeader>
        <CardContent className="px-0 sm:px-6">
          {ordersLoading ? (
            <div className="space-y-2 px-6 pb-4">
              {[1, 2, 3, 4].map((i) => (
                <Skeleton key={i} className="h-10 w-full" />
              ))}
            </div>
          ) : filteredOrders.length === 0 ? (
            <div className="py-12 text-center text-muted-foreground flex flex-col items-center gap-2">
              <Package className="size-8 opacity-40" />
              <p className="text-xs font-medium">No matching orders found</p>
            </div>
          ) : (
            <div className="overflow-x-auto">
              <Table>
                <TableHeader>
                  <TableRow>
                    <TableHead>Product / Service</TableHead>
                    <TableHead>Channel</TableHead>
                    <TableHead>Customer</TableHead>
                    <TableHead className="text-right">Amount</TableHead>
                    <TableHead className="text-right">Date</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {filteredOrders.map((order: any) => {
                    const isPartner = order.orderType === "partner";
                    const isSmm = order.orderType === "smm";
                    return (
                      <TableRow key={order.id}>
                        <TableCell className="font-medium max-w-[220px] truncate">
                          <div className="flex items-center gap-2 min-w-0">
                            <span className="flex size-7 shrink-0 items-center justify-center rounded-md border border-border bg-muted/50 text-muted-foreground">
                              {isPartner ? (
                                <Store className="size-3.5" />
                              ) : isSmm ? (
                                <Layers className="size-3.5" />
                              ) : (
                                <Server className="size-3.5" />
                              )}
                            </span>
                            <span className="truncate text-xs sm:text-sm">{order.title || "Digital Product"}</span>
                          </div>
                        </TableCell>
                        <TableCell>
                          <Badge variant="outline" className="text-[11px] font-normal">
                            {order.typeLabel || "Store"}
                          </Badge>
                        </TableCell>
                        <TableCell className="text-xs text-muted-foreground max-w-[160px] truncate">
                          {order.buyer || "Anonymous"}
                        </TableCell>
                        <TableCell className="text-right font-mono text-xs font-semibold text-emerald-500 whitespace-nowrap">
                          {order.amountUsd}
                        </TableCell>
                        <TableCell className="text-right text-xs text-muted-foreground whitespace-nowrap">
                          {order.createdAt ? format(new Date(order.createdAt), "MMM d, HH:mm") : "—"}
                        </TableCell>
                      </TableRow>
                    );
                  })}
                </TableBody>
              </Table>
            </div>
          )}
        </CardContent>
      </Card>
    </div>
  );
}
