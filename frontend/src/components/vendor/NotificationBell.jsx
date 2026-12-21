import { useEffect, useRef, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { Bell, ShoppingBag, CheckCheck } from 'lucide-react';
import toast from 'react-hot-toast';
import supabase from '../../api/supabaseClient';
import API from '../../api/client';
import { formatNaira, relativeTime } from '../../utils/formatters';
import { useAuth } from '../../contexts/AuthContext';

const MAX_ITEMS = 30;

export default function NotificationBell({ pendingCount = 0, pendingOrders = [] }) {
    const navigate = useNavigate();
    const { vendor } = useAuth();
    const [open, setOpen] = useState(false);
    const [notifications, setNotifications] = useState([]);
    const [unreadCount, setUnreadCount] = useState(0);
    const [loading, setLoading] = useState(false);
    const wrapRef = useRef(null);

    async function loadNotifications() {
        try {
            const { data } = await API.get('/vendor/notifications');
            setNotifications((data.notifications || []).slice(0, MAX_ITEMS));
            setUnreadCount(Number(data.unread_count || 0));
        } catch (error) {
            // Keep the bell usable during rollout before the migration is applied.
            if (error?.response?.status !== 503) console.error('Unable to load notifications', error);
        }
    }

    useEffect(() => {
        function handler(e) {
            if (wrapRef.current && !wrapRef.current.contains(e.target)) setOpen(false);
        }
        document.addEventListener('mousedown', handler);
        return () => document.removeEventListener('mousedown', handler);
    }, []);

    useEffect(() => {
        if (!vendor?.id) return undefined;
        void loadNotifications();
        const refresh = window.setInterval(loadNotifications, 30000);
        const channel = supabase
            .channel(`orders-bell-${vendor.id}`)
            .on('postgres_changes', {
                event: 'INSERT', schema: 'public', table: 'orders',
                filter: `vendor_id=eq.${vendor.id}`,
            }, (payload) => {
                const order = payload.new || {};
                toast.custom((t) => (
                    <div className={`max-w-sm rounded-xl bg-white shadow-large border border-gray-100 p-3 flex items-start gap-3 ${t.visible ? 'animate-slide-up' : ''}`}>
                        <div className="h-9 w-9 rounded-lg bg-brand-orange-50 text-brand-orange-500 flex items-center justify-center shrink-0"><ShoppingBag size={18}/></div>
                        <div className="flex-1 min-w-0">
                            <p className="text-sm font-medium text-gray-900">New order received</p>
                            <p className="text-xs text-gray-500 mt-0.5">{formatNaira(order.total_price)} · pending your action</p>
                        </div>
                    </div>
                ), { duration: 5000, id: `order-${order.id}` });
                void loadNotifications();
            })
            .subscribe();
        return () => {
            window.clearInterval(refresh);
            supabase.removeChannel(channel);
        };
    }, [vendor?.id]);

    async function openNotification(item) {
        if (!item.read_at) {
            try {
                await API.patch(`/vendor/notifications/${item.id}/read`);
                setNotifications((current) => current.map((n) => n.id === item.id ? { ...n, read_at: new Date().toISOString() } : n));
                setUnreadCount((count) => Math.max(0, count - 1));
            } catch (error) {
                toast.error(error?.response?.data?.error || 'Could not update notification');
            }
        }
        setOpen(false);
        if (item.order_id) {
            navigate('/dashboard');
            window.setTimeout(() => {
                const el = document.querySelector(`[data-order-id="${item.order_id}"]`);
                if (el) el.scrollIntoView({ behavior: 'smooth', block: 'center' });
            }, 250);
        }
    }

    async function markAllRead() {
        setLoading(true);
        try {
            await API.patch('/vendor/notifications/read-all');
            setNotifications((current) => current.map((n) => ({ ...n, read_at: n.read_at || new Date().toISOString() })));
            setUnreadCount(0);
        } catch (error) {
            toast.error(error?.response?.data?.error || 'Could not update notifications');
        } finally {
            setLoading(false);
        }
    }

    const fallbackCount = notifications.length ? unreadCount : pendingCount;

    return (
        <div className="relative" ref={wrapRef}>
            <button onClick={() => { setOpen((value) => !value); void loadNotifications(); }}
                aria-label={`Notifications · ${fallbackCount} unread`}
                className="relative h-10 w-10 inline-flex items-center justify-center rounded-xl text-gray-500 hover:bg-gray-100">
                <Bell size={18}/>
                {fallbackCount > 0 && <span className="absolute -top-0.5 -right-0.5 min-w-[18px] h-[18px] px-1 rounded-full bg-brand-orange-500 text-white text-[10px] font-bold flex items-center justify-center">{fallbackCount > 9 ? '9+' : fallbackCount}</span>}
            </button>
            {open && <div className="absolute right-0 mt-2 w-80 max-h-[420px] overflow-y-auto rounded-xl border border-gray-100 bg-white shadow-large py-1 animate-slide-up z-40">
                <div className="px-4 py-3 flex items-center justify-between border-b border-gray-100">
                    <p className="text-sm font-semibold text-gray-900">Notifications</p>
                    <button onClick={markAllRead} disabled={!unreadCount || loading} className="inline-flex items-center gap-1 text-xs font-semibold text-brand-orange-600 disabled:opacity-40"><CheckCheck size={14}/> Mark all read</button>
                </div>
                {notifications.length === 0 ? <p className="text-sm text-gray-500 px-4 py-6 text-center">No notifications yet.</p> :
                    <ul className="divide-y divide-gray-100">{notifications.map((item) => <li key={item.id}>
                        <button onClick={() => openNotification(item)} className={`w-full text-left px-4 py-3 hover:bg-gray-50 flex items-start gap-3 ${item.read_at ? 'opacity-70' : 'bg-orange-50/40'}`}>
                            <div className="h-8 w-8 rounded-lg bg-brand-orange-50 text-brand-orange-500 flex items-center justify-center shrink-0"><ShoppingBag size={14}/></div>
                            <div className="flex-1 min-w-0">
                                <p className="text-sm font-semibold text-gray-900">{item.title}</p>
                                <p className="mt-0.5 text-xs leading-5 text-gray-600">{item.body}</p>
                                <p className="mt-1 text-[10px] text-gray-400">{relativeTime(item.created_at)}</p>
                            </div>
                            {!item.read_at && <span className="mt-1 h-2 w-2 rounded-full bg-brand-orange-500 shrink-0"/>}
                        </button>
                    </li>)}</ul>}
            </div>}
        </div>
    );
}
