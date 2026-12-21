/**
 * Orders controller.
 *
 * Order lifecycle:
 *   pending → accepted → ready → completed
 *
 * Completion is guarded by a conditional database update so concurrent/retried
 * pickup requests cannot decrement stock more than once.
 */
const { randomInt } = require('node:crypto');
const supabase = require('../config/supabase');
const { FEES } = require('../config/fees');

async function list(req, res) {
    let query = supabase
        .from('orders')
        .select('*')
        .eq('vendor_id', req.vendor.id)
        .or('payment_method.is.null,payment_method.neq.flutterwave,and(payment_method.eq.flutterwave,payment_status.in.(paid,refunded,refund_pending))')
        .order('created_at', { ascending: false });

    if (req.query.status) query = query.eq('status', req.query.status);
    if (req.query.from) query = query.gte('created_at', req.query.from);
    if (req.query.to) query = query.lte('created_at', req.query.to);

    const { data, error } = await query;
    if (error) return res.status(500).json({ error: error.message });
    res.json({ success: true, orders: data });
}

async function getOne(req, res) {
    const { data, error } = await supabase
        .from('orders')
        .select('*')
        .eq('id', req.params.orderId)
        .eq('vendor_id', req.vendor.id)
        .or('payment_method.is.null,payment_method.neq.flutterwave,and(payment_method.eq.flutterwave,payment_status.in.(paid,refunded,refund_pending))')
        .single();
    if (error) return res.status(404).json({ error: 'Order not found' });
    res.json({ success: true, order: data });
}

/**
 * POST /api/orders/:orderId/accept
 * Only pending orders may be accepted.
 */
async function accept(req, res) {
    const { data, error } = await supabase
        .from('orders')
        .update({ status: 'accepted' })
        .eq('id', req.params.orderId)
        .eq('vendor_id', req.vendor.id)
        .eq('status', 'pending')
        .or('payment_method.is.null,payment_method.neq.flutterwave,and(payment_method.eq.flutterwave,payment_status.eq.paid)')
        .select()
        .maybeSingle();

    if (error) return res.status(500).json({ error: error.message });
    if (!data) return res.status(409).json({ error: 'Only pending orders can be accepted.' });
    res.json({ success: true, order: data });
}

/**
 * POST /api/orders/:orderId/ready
 * Only accepted orders may be marked ready.
 */
async function ready(req, res) {
    const pickupCode = String(randomInt(1000, 10000));
    const { data, error } = await supabase
        .from('orders')
        .update({ status: 'ready', pickup_code: pickupCode })
        .eq('id', req.params.orderId)
        .eq('vendor_id', req.vendor.id)
        .eq('status', 'accepted')
        .select()
        .maybeSingle();

    if (error) return res.status(500).json({ error: error.message });
    if (!data) return res.status(409).json({ error: 'Only accepted orders can be marked ready.' });
    res.json({ success: true, code: pickupCode, order: data });
}

/**
 * POST /api/orders/:orderId/complete
 * Body: { code }
 *
 * The status + pickup-code predicate makes completion a single-winner
 * operation. Stock is decremented only after that conditional update succeeds.
 */
async function complete(req, res) {
    const code = typeof req.body?.code === 'string' ? req.body.code.trim() : '';
    if (!/^\d{4}$/.test(code)) {
        return res.status(400).json({ error: 'Enter the 4-digit pickup code.' });
    }

    const { data: order, error: fetchErr } = await supabase
        .from('orders')
        .select('id,items,status,pickup_code')
        .eq('id', req.params.orderId)
        .eq('vendor_id', req.vendor.id)
        .maybeSingle();

    if (fetchErr) return res.status(500).json({ error: fetchErr.message });
    if (!order) return res.status(404).json({ error: 'Order not found' });
    if (order.status !== 'ready') {
        return res.status(409).json({ error: 'Only ready orders can be completed.' });
    }
    if (order.pickup_code !== code) {
        return res.status(400).json({ error: 'Invalid pickup code' });
    }

    // Atomic compare-and-set: only one request can move ready → completed.
    const { data, error } = await supabase
        .from('orders')
        .update({
            status: 'completed',
            completed_at: new Date().toISOString(),
            settlement_due_at: new Date(Date.now() + FEES.cashSettlement.dueDays * 24 * 60 * 60 * 1000).toISOString(),
        })
        .eq('id', order.id)
        .eq('vendor_id', req.vendor.id)
        .eq('status', 'ready')
        .eq('pickup_code', code)
        .select()
        .maybeSingle();

    if (error) return res.status(500).json({ error: error.message });
    if (!data) return res.status(409).json({ error: 'This order has already been completed or changed.' });

    // Inventory was reserved atomically when checkout created this order.
    // Do not decrement again at pickup completion.
    return res.json({ success: true, order: data, low_stock: false, low_stock_items: [] });
}


async function reject(req, res) {
    const reason = typeof req.body?.reason === 'string' ? req.body.reason.trim().slice(0, 500) : '';
    if (reason.length < 5) return res.status(400).json({ error: 'Please provide a clear rejection reason (at least 5 characters).' });
    const { data: current, error: readError } = await supabase.from('orders')
        .select('id,status,payment_method,payment_status').eq('id', req.params.orderId)
        .eq('vendor_id', req.vendor.id).maybeSingle();
    if (readError) return res.status(500).json({ error: readError.message });
    if (!current) return res.status(404).json({ error: 'Order not found.' });
    if (current.status !== 'pending') return res.status(409).json({ error: 'Only pending orders can be rejected.' });
    if (current.payment_method === 'flutterwave' && current.payment_status === 'paid')
        return res.status(409).json({ error: 'This order has an online payment. Use the refund workflow before rejecting it.' });
    const { data, error } = await supabase.from('orders')
        .update({ status: 'rejected', rejection_reason: reason, rejected_at: new Date().toISOString() })
        .eq('id', req.params.orderId).eq('vendor_id', req.vendor.id).eq('status', 'pending')
        .select().maybeSingle();
    if (error) return res.status(500).json({ error: error.message });
    if (!data) return res.status(409).json({ error: 'This order has already changed. Refresh and try again.' });
    return res.json({ success: true, order: data });
}

async function exportCsv(req, res) {
    const { data, error } = await supabase
        .from('orders')
        .select('*')
        .eq('vendor_id', req.vendor.id)
        .or('payment_method.is.null,payment_method.neq.flutterwave,and(payment_method.eq.flutterwave,payment_status.in.(paid,refunded,refund_pending))')
        .order('created_at', { ascending: false });
    if (error) return res.status(500).json({ error: error.message });

    const headers = [
        'id',
        'student_name',
        'total_price',
        'status',
        'payment_method',
        'pickup_code',
        'created_at',
    ];

    const escape = (val) => {
        if (val === null || val === undefined) return '';
        const s = String(val);
        return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
    };

    const rows = (data || []).map((o) => headers.map((h) => escape(o[h])).join(','));
    const csv = [headers.join(','), ...rows].join('\n');

    res.setHeader('Content-Type', 'text/csv; charset=utf-8');
    res.setHeader('Content-Disposition', `attachment; filename="orders-${Date.now()}.csv"`);
    res.send(csv);
}

module.exports = { list, getOne, accept, reject, ready, complete, exportCsv };
