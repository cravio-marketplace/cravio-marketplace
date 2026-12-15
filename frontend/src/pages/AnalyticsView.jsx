/**
 * AnalyticsView — read-only dashboard with quick numbers.
 */
import { useEffect, useState } from 'react';
import { Banknote, ShoppingBag, Star, TrendingUp } from 'lucide-react';
import StatCard from '../components/common/StatCard';
import Card from '../components/common/Card';
import { formatNaira, relativeTime } from '../utils/formatters';
import { getSettlementSummary } from '../api/vendor';

export default function AnalyticsView({ orders = [], menu = [] }) {
    const [settlement, setSettlement] = useState(null);
    const [settlementLoading, setSettlementLoading] = useState(true);
    const [settlementError, setSettlementError] = useState(false);

    useEffect(() => {
        let active = true;
        getSettlementSummary()
            .then(({ data }) => {
                if (active) {
                    setSettlement(data);
                    setSettlementError(false);
                }
            })
            .catch(() => {
                if (active) setSettlementError(true);
            })
            .finally(() => {
                if (active) setSettlementLoading(false);
            });
        return () => { active = false; };
    }, []);

    const completed = orders.filter((o) => o.status === 'completed');
    // Vendor sales are the item subtotal. total_price also includes the
    // customer service fee, which is collected on Cravio's behalf.
    const revenue = completed.reduce((sum, o) => {
        const subtotal = o.subtotal_price == null ? NaN : Number(o.subtotal_price);
        if (Number.isFinite(subtotal)) return sum + subtotal;
        const total = Number(o.total_price) || 0;
        return sum + Math.max(0, total - (Number(o.service_fee) || 0));
    }, 0);
    const popular = computePopular(completed, menu);

    return (
        <div className="space-y-4">
            <div className="grid grid-cols-2 lg:grid-cols-4 gap-4">
                <StatCard label="Completed sales (before commission)" value={formatNaira(revenue)} icon={Banknote} accent="green" />
                <StatCard label="Total orders" value={orders.length} icon={ShoppingBag} accent="blue" />
                <StatCard label="Completed" value={completed.length} icon={TrendingUp} accent="orange" />
                <StatCard label="Menu items" value={menu.length} icon={Star} accent="orange" />
            </div>

            <Card className="p-5">
                <h3 className="font-semibold text-gray-900 mb-3">Cravio settlement balance</h3>
                {settlementLoading ? (
                    <p className="text-sm text-gray-500">Loading settlement balance…</p>
                ) : settlementError ? (
                    <p className="text-sm text-red-600">Unable to load settlement balance. Please try again later.</p>
                ) : (
                    <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
                        <div>
                            <p className="text-xs text-gray-500">Outstanding to Cravio</p>
                            <p className="text-lg font-semibold text-gray-900">{formatNaira(settlement?.outstanding_kobo)}</p>
                        </div>
                        <div>
                            <p className="text-xs text-gray-500">Overdue</p>
                            <p className={`text-lg font-semibold ${Number(settlement?.overdue_kobo) > 0 ? 'text-red-600' : 'text-gray-900'}`}>
                                {formatNaira(settlement?.overdue_kobo)}
                            </p>
                        </div>
                        <div>
                            <p className="text-xs text-gray-500">Completed cash orders</p>
                            <p className="text-lg font-semibold text-gray-900">{settlement?.completed_cash_orders ?? 0}</p>
                        </div>
                    </div>
                )}
            </Card>

            <Card className="p-5">
                <h3 className="font-semibold text-gray-900 mb-3">Top-selling items</h3>
                {popular.length === 0 ? (
                    <p className="text-sm text-gray-500">No completed item sales yet.</p>
                ) : (
                    <ol className="space-y-2">
                        {popular.map((item, index) => (
                            <li key={item.name} className="flex items-center justify-between text-sm">
                                <span className="text-gray-700">{index + 1}. {item.name}</span>
                                <span className="font-semibold text-gray-900">{item.qty} sold</span>
                            </li>
                        ))}
                    </ol>
                )}
            </Card>

            <Card className="p-5">
                <h3 className="font-semibold text-gray-900 mb-3">Recent activity</h3>
                {orders.length === 0 ? (
                    <p className="text-sm text-gray-500">No order activity yet.</p>
                ) : (
                    <ul className="space-y-2">
                        {orders.slice(0, 8).map((o) => (
                            <li
                                key={o.id}
                                className="flex items-center justify-between rounded-lg bg-gray-50 px-3 py-2"
                            >
                                <div className="text-sm">
                                    <p className="font-medium text-gray-800">
                                        {o.student_name || `Order #${o.id}`}
                                    </p>
                                    <p className="text-xs text-gray-500">
                                        {relativeTime(o.created_at)} · {o.status}
                                    </p>
                                </div>
                                <p className="font-semibold text-brand-orange-500">
                                    {formatNaira(o.total_price)}
                                </p>
                            </li>
                        ))}
                    </ul>
                )}
            </Card>
        </div>
    );
}

function computePopular(orders, menu) {
    const counts = new Map();
    for (const o of orders) {
        if (Array.isArray(o.items)) {
            for (const line of o.items) {
                counts.set(line.name, (counts.get(line.name) || 0) + (line.quantity || 1));
            }
        }
    }
    return Array.from(counts.entries())
        .sort((a, b) => b[1] - a[1])
        .slice(0, 5)
        .map(([name, qty]) => ({ name, qty }));
}
