/**
 * SettingsView — tabbed settings with real sections.
 *
 * Sections: Profile info, Password, Notifications, Cash settlement and Support.
 *
 * Opening hours render as a one-line summary (e.g. "Mon–Fri 8:00 AM –
 * 9:00 PM") rather than the raw CSV blob from the database. The full
 * editor lives in the Edit Profile modal.
 */
import { useEffect, useState } from 'react';
import toast from 'react-hot-toast';
import { Bell, Edit2, LogOut, Shield, Store, Headphones, Wallet } from 'lucide-react';
import Card from '../components/common/Card';
import Button from '../components/common/Button';
import Toggle from '../components/common/Toggle';
import { formatHoursSummary } from '../components/auth/HoursEditor';
import EditProfileModal from '../components/vendor/EditProfileModal';
import ChangePasswordModal from '../components/vendor/ChangePasswordModal';
import { useAuth } from '../contexts/AuthContext';
import { toggleSms, getSettlementSummary } from '../api/vendor';

const SECTIONS = [
    { id: 'profile', label: 'Profile info', icon: Edit2 },
    { id: 'password', label: 'Password', icon: Shield },
    { id: 'notifications', label: 'Notifications', icon: Bell },
    { id: 'settlement', label: 'Cash settlement', icon: Wallet },
    { id: 'support', label: 'Support', icon: Headphones },
];

export default function SettingsView() {
    const { vendor, updateVendor, signOut, refreshVendor } = useAuth();
    const [showEdit, setShowEdit] = useState(false);
    const [showPassword, setShowPassword] = useState(false);
    const [saving, setSaving] = useState(false);
    const [settlement, setSettlement] = useState(null);
    const [settlementError, setSettlementError] = useState('');

    useEffect(() => {
        let active = true;
        getSettlementSummary().then(({ data }) => { if (active) setSettlement(data); }).catch(() => { if (active) setSettlementError('Settlement balance is temporarily unavailable.'); });
        return () => { active = false; };
    }, []);

    const formatKobo = (value) => new Intl.NumberFormat('en-NG', { style: 'currency', currency: 'NGN', maximumFractionDigits: 2 }).format(Number(value || 0) / 100);

    const onToggleSms = async (next) => {
        setSaving(true);
        try {
            const { data } = await toggleSms();
            updateVendor({ sms_enabled: data.sms_enabled });
            toast.success(data.sms_enabled ? 'SMS notifications on' : 'SMS off');
        } catch (err) {
            toast.error(err?.response?.data?.error || 'Failed to update');
        } finally {
            setSaving(false);
        }
    };

    return (
        <div className="max-w-3xl space-y-4">
            <Card className="p-2 flex flex-wrap gap-1">
                {SECTIONS.map(({ id, label, icon: Icon }) => (
                    <a
                        key={id}
                        href={`#${id}`}
                        className="flex items-center gap-2 px-3 py-2 text-sm rounded-lg text-gray-600 hover:bg-gray-50"
                    >
                        <Icon size={14} /> {label}
                    </a>
                ))}
            </Card>

            <Card id="profile" className="p-5 space-y-3">
                <div className="flex items-center justify-between">
                    <div>
                        <h3 className="font-semibold text-gray-900">Profile info</h3>
                        <p className="text-sm text-gray-500">Update your business name, hours, and images.</p>
                    </div>
                    <Button onClick={() => setShowEdit(true)}>Edit</Button>
                </div>
                <dl className="grid grid-cols-1 sm:grid-cols-2 gap-3 text-sm">
                    <Row label="Business name" value={vendor?.business_name} />
                    <Row label="Phone" value={vendor?.phone} />
                    <Row label="Address" value={vendor?.address} />
                    <Row label="Hours" value={formatHoursSummary(vendor?.opening_hours) || '—'} />
                </dl>
            </Card>

            <Card id="password" className="p-5 space-y-3">
                <div className="flex items-center justify-between">
                    <div>
                        <h3 className="font-semibold text-gray-900">Password</h3>
                        <p className="text-sm text-gray-500">Use a strong password you don't reuse elsewhere.</p>
                    </div>
                    <Button variant="secondary" onClick={() => setShowPassword(true)}>
                        <Shield size={14} /> Change password
                    </Button>
                </div>
            </Card>

            <Card id="notifications" className="p-5 space-y-4">
                <h3 className="font-semibold text-gray-900">Notifications</h3>
                <Toggle
                    label="SMS notifications"
                    description="Text me when I get a new order."
                    checked={!!vendor?.sms_enabled}
                    onChange={onToggleSms}
                    disabled={saving}
                />
                <p className="text-xs text-gray-500">Email digest preferences are not available yet. SMS order alerts are the only configurable notification in this release.</p>
            </Card>

<Card id="settlement" className="p-5 space-y-3">
<div className="flex items-center gap-3"><Wallet size={18} className="text-brand-orange" /><div><h3 className="font-semibold text-gray-900">Cash on Pickup settlement</h3><p className="text-sm text-gray-500">Cash on Pickup is the active launch payment method. Vendors collect the displayed order total from customers. Cravio service fees and applicable commission remain payable through the platform settlement process.</p></div></div>
<div className="grid gap-3 sm:grid-cols-2">
    <SettlementMetric label="Outstanding Cravio fees" value={settlement ? formatKobo(settlement.outstanding_kobo) : "Loading…"} />
    <SettlementMetric label="Overdue amount" value={settlement ? formatKobo(settlement.overdue_kobo) : "Loading…"} />
    <SettlementMetric label="Fees accrued" value={settlement ? formatKobo(settlement.total_fees_kobo) : "Loading…"} />
    <SettlementMetric label="Paid through settlements" value={settlement ? formatKobo(settlement.settled_kobo) : "Loading…"} />
</div>
{settlement && <p className="text-xs text-gray-500">{Number(settlement.completed_cash_orders || 0)} completed Cash on Pickup order{Number(settlement.completed_cash_orders || 0) === 1 ? "" : "s"} included in this balance.</p>}
                {settlementError && <p role="alert" className="text-xs text-red-600">{settlementError}</p>}
                <p className="text-xs text-gray-500">Bank payouts and online payment processing are not enabled. This balance covers recorded service fees and commission on completed Cash on Pickup orders, less settlement entries.</p>
</Card>
<Card id="verification" className="p-5 space-y-2"><div className="flex items-center gap-3"><Store size={18} className="text-brand-orange" /><h3 className="font-semibold text-gray-900">Business verification</h3></div><p className="text-sm text-gray-600">Current status: <strong className="capitalize">{String(vendor?.verification_status || "not available").replaceAll("_", " ")}</strong></p><p className="text-xs text-gray-500">Your ability to accept orders depends on your approval and account status.</p></Card>
<Card id="support" className="p-5 space-y-2"><h3 className="font-semibold text-gray-900">Need help?</h3><p className="text-sm text-gray-500">Create a support ticket for order, menu, account or settlement issues.</p><Button variant="secondary" onClick={() => { window.location.href = "/support"; }}>Open support</Button></Card>
<Card id="account" className="p-5 space-y-3"><h3 className="font-semibold text-gray-900">Account access</h3><p className="text-sm text-gray-500">Sign out of this vendor account on this device. Account deletion is not available as a self-service action because active orders and settlement records may need to be retained.</p><Button variant="ghost" onClick={signOut}><LogOut size={14} /> Logout</Button></Card>            {showEdit && (
                <EditProfileModal
                    vendor={vendor}
                    onClose={() => setShowEdit(false)}
                    onSave={async (payload) => {
                        const { updateProfile } = await import('../api/vendor');
                        await updateProfile(payload);
                        await refreshVendor();
                        setShowEdit(false);
                        toast.success('Profile updated');
                    }}
                />
            )}
            {showPassword && (
                <ChangePasswordModal onClose={() => setShowPassword(false)} />
            )}
        </div>
    );
}

function Row({ label, value }) {
    return (
        <div className="rounded-lg bg-gray-50 px-3 py-2">
            <p className="text-xs text-gray-500">{label}</p>
            <p className="text-sm font-medium text-gray-900 mt-0.5">{value || '—'}</p>
        </div>
    );
}


function SettlementMetric({ label, value }) {
    return (
        <div className="rounded-xl bg-gray-50 p-3">
            <p className="text-xs text-gray-500">{label}</p>
            <p className="mt-1 text-lg font-bold text-gray-900">{value}</p>
        </div>
    );
}