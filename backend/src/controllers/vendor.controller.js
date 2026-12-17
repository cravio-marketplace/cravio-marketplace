/**
 * Vendor controller — profile, status, password.
 */
const supabase = require('../config/supabase');
const supabaseAuth = supabase.authClient;
const { listLowStock } = require('../services/stock');

async function getMe(req, res) {
    const { data, error } = await supabase.from('vendors').select('*').eq('id', req.vendor.id).single();
    if (error) return res.status(500).json({ error: error.message });
    return res.json({ success: true, data });
}

async function updateProfile(req, res) {
    const allowed = ['business_name', 'phone', 'description', 'address', 'opening_hours', 'logo_url', 'cover_url'];
    const patch = {};
    for (const key of allowed) {
        if (req.body[key] !== undefined) patch[key] = req.body[key];
    }
    const { data, error } = await supabase.from('vendors').update(patch).eq('id', req.vendor.id).select().single();
    if (error) return res.status(500).json({ error: error.message });
    return res.json({ success: true, data });
}

async function updateStatus(req, res) {
    const { status, closure_message } = req.body;
    const { data, error } = await supabase
        .from('vendors')
        .update({ status, closure_message })
        .eq('id', req.vendor.id)
        .select()
        .single();
    if (error) return res.status(500).json({ error: error.message });
    return res.json({ success: true, vendor: data });
}

async function togglePause(req, res) {
    const newStatus = !req.vendor.is_accepting_orders;
    const { data, error } = await supabase
        .from('vendors')
        .update({ is_accepting_orders: newStatus })
        .eq('id', req.vendor.id)
        .select()
        .single();
    if (error) return res.status(500).json({ error: error.message });
    return res.json({ success: true, is_accepting_orders: data.is_accepting_orders });
}

async function toggleSms(req, res) {
    const { data: vendor, error: readError } = await supabase
        .from('vendors').select('sms_enabled').eq('id', req.vendor.id).single();
    if (readError) return res.status(500).json({ error: readError.message });

    const { data, error } = await supabase
        .from('vendors')
        .update({ sms_enabled: !vendor.sms_enabled })
        .eq('id', req.vendor.id)
        .select()
        .single();
    if (error) return res.status(500).json({ error: error.message });
    return res.json({ success: true, sms_enabled: data.sms_enabled });
}

async function changePassword(req, res) {
    const { current_password, new_password } = req.body;
    if (!current_password || !new_password) {
        return res.status(400).json({ error: 'Current and new password required' });
    }
    if (new_password.length < 8) {
        return res.status(400).json({ error: 'New password must be at least 8 characters' });
    }

    const { error: signError } = await supabaseAuth.auth.signInWithPassword({
        email: req.user.email,
        password: current_password,
    });
    if (signError) return res.status(401).json({ error: 'Current password incorrect' });

    const { error } = await supabase.auth.admin.updateUserById(req.user.id, { password: new_password });
    if (error) return res.status(500).json({ error: error.message });
    return res.json({ success: true, message: 'Password updated' });
}

async function dashboard(req, res) {
    const vendorId = req.vendor.id;
    const today = new Date();
    today.setHours(0, 0, 0, 0);

    const [{ data: orders, error: ordersErr }, lowStock] = await Promise.all([
        supabase.from('orders').select('id, total_price, subtotal_price, service_fee, commission_amount, status, created_at').eq('vendor_id', vendorId),
        listLowStock(supabase, vendorId).catch(() => []),
    ]);
    if (ordersErr) return res.status(500).json({ error: ordersErr.message });

    const todays = (orders || []).filter((order) => new Date(order.created_at) >= today);
    const todaysRevenue = todays
        .filter((order) => order.status === 'completed')
        .reduce((sum, order) => sum + (order.subtotal_price ?? order.total_price ?? 0), 0);
    const activeStatuses = new Set(['pending', 'accepted', 'ready']);
    const active = (orders || []).filter((order) => activeStatuses.has(order.status));

    return res.json({
        success: true,
        stats: {
            todays_revenue: todaysRevenue,
            total_orders: (orders || []).length,
            todays_orders: todays.length,
            pending_actions: (orders || []).filter((order) => order.status === 'pending').length,
            active_orders: active.length,
        },
        low_stock: lowStock,
    });
}


async function settlementSummary(req, res) {
    try {
        const { data: orders, error: ordersError } = await supabase
            .from('orders')
            .select('id,service_fee,commission_amount,settlement_due_at')
            .eq('vendor_id', req.vendor.id)
            .eq('payment_method', 'cash')
            .eq('status', 'completed');
        if (ordersError) throw ordersError;
        const rows = orders || [];
        const ids = rows.map((order) => order.id);
        let lines = [];
        if (ids.length) {
            const { data, error } = await supabase
                .from('vendor_settlement_lines')
                .select('order_id,amount_kobo')
                .in('order_id', ids);
            if (error) throw error;
            lines = data || [];
        }
        const settledByOrder = new Map();
        for (const line of lines) {
            settledByOrder.set(line.order_id, (settledByOrder.get(line.order_id) || 0) + Number(line.amount_kobo || 0));
        }
        const now = Date.now();
        let outstanding = 0;
        let overdue = 0;
        let totalServiceFees = 0;
        let totalCommission = 0;
        let totalSettled = 0;
        for (const order of rows) {
            const serviceFee = Number(order.service_fee || 0);
            const commission = Number(order.commission_amount || 0);
            const settled = settledByOrder.get(order.id) || 0;
            const due = Math.max(0, serviceFee + commission - settled);
            totalServiceFees += serviceFee;
            totalCommission += commission;
            totalSettled += settled;
            outstanding += due;
            if (due > 0 && order.settlement_due_at && new Date(order.settlement_due_at).getTime() < now) overdue += due;
        }
        return res.json({
            success: true,
            currency_unit: 'kobo',
            outstanding_kobo: outstanding,
            overdue_kobo: overdue,
            total_fees_kobo: totalServiceFees + totalCommission,
            service_fees_kobo: totalServiceFees,
            commission_kobo: totalCommission,
            settled_kobo: totalSettled,
            completed_cash_orders: rows.length,
        });
    } catch (error) {
        console.error('Vendor settlement summary failed:', error);
        return res.status(500).json({ error: 'Unable to load settlement balance right now.' });
    }
}

module.exports = { getMe, updateProfile, updateStatus, togglePause, toggleSms, changePassword, dashboard, settlementSummary };
