/**
 * Dashboard sidebar.
 *
 * On desktop it's a fixed left rail; on mobile/tablet it collapses to a
 * bottom navigation strip so the dashboard stays usable on phones.
 */
import { Link } from 'react-router-dom';
import {
    ShoppingBag,
    Menu as MenuIcon,
    BarChart3,
    Tag,
    Star,
    Headphones,
    Settings,
    User,
    BookOpen,
} from 'lucide-react';

const MENU_GROUPS = [
    {
        label: 'MAIN',
        items: [
            { id: 'orders', label: 'Orders', icon: ShoppingBag },
            { id: 'menu', label: 'Menu', icon: MenuIcon },
            { id: 'guide', label: 'Getting started', icon: BookOpen },
        ],
    },
    {
        label: 'MANAGE',
        items: [
            { id: 'categories', label: 'Categories', icon: Tag },
            { id: 'featured', label: 'Featured', icon: Star },
            { id: 'analytics', label: 'Analytics', icon: BarChart3 },
        ],
    },
    {
        label: 'ACCOUNT',
        items: [
            { id: 'profile', label: 'Profile', icon: User },
            { id: 'settings', label: 'Settings', icon: Settings },
        ],
    },
    {
        label: 'HELP',
        items: [
            { id: 'support', label: 'Support', icon: Headphones },
        ],
    },
];

export default function Sidebar({ activeView, setActiveView }) {
    return (
        <>
            <aside className="hidden md:flex w-64 flex-col border-r border-gray-100 bg-white">
                <div className="px-6 py-5 border-b border-gray-100">
                    <Link to="/" aria-label="Vendor dashboard home" title="Go to vendor dashboard home" className="inline-flex rounded-md focus:outline-none focus-visible:ring-2 focus-visible:ring-brand-orange-500"><img src="/brand/logo-primary.png" alt="Cravio" className="h-8 w-auto max-w-[172px] object-contain object-left" /></Link>
                    <p className="text-xs text-gray-400 mt-0.5">Vendor dashboard</p>
                </div>
                <nav className="flex-1 px-3 py-4 space-y-6 overflow-y-auto">
                    {MENU_GROUPS.map((group) => (
                        <div key={group.label} className="space-y-1">
                            <p className="px-3 text-[10px] font-bold text-gray-400 uppercase tracking-wider mb-2">
                                {group.label}
                            </p>
                            {group.items.map((item) => {
                                const Icon = item.icon;
                                const active = activeView === item.id;
                                return (
                                    <button
                                        key={item.id}
                                        onClick={() => setActiveView(item.id)}
                                        className={`w-full flex items-center gap-3 px-3 py-2.5 rounded-xl text-sm font-medium transition ${
                                            active
                                                ? 'bg-brand-orange-50 text-brand-orange-600'
                                                : 'text-gray-600 hover:bg-gray-50'
                                        }`}
                                    >
                                        <Icon size={18} />
                                        {item.label}
                                    </button>
                                );
                            })}
                        </div>
                    ))}
                </nav>
                <div className="px-4 py-4 border-t border-gray-100 text-xs text-gray-400">
                    Cravio v2.0 · 2026
                </div>
            </aside>

            <nav aria-label="Vendor dashboard navigation" className="vendor-mobile-nav md:hidden fixed bottom-0 inset-x-0 z-40 border-t border-gray-100 bg-white/95 shadow-large backdrop-blur" style={{ paddingBottom: 'max(4px, env(safe-area-inset-bottom))' }}>
                <div className="no-scrollbar flex w-full items-stretch overflow-x-auto overscroll-x-contain">
                    {MENU_GROUPS.flatMap((group) => group.items).map((item) => {
                        const Icon = item.icon;
                        const active = activeView === item.id;
                        return (
                            <button
                                key={item.id}
                                type="button"
                                onClick={() => setActiveView(item.id)}
                                aria-current={active ? 'page' : undefined}
                                className={`flex min-w-[68px] flex-1 flex-col items-center justify-center gap-1 px-2 py-3 text-[10px] font-semibold transition-colors ${
                                    active ? 'bg-brand-orange-50 text-brand-orange-600' : 'text-gray-500'
                                }`}
                            >
                                <Icon size={19} aria-hidden="true" />
                                <span className="whitespace-nowrap">{item.id === 'guide' ? 'Guide' : item.label}</span>
                            </button>
                        );
                    })}
                </div>
            </nav>
        </>
    );
}
