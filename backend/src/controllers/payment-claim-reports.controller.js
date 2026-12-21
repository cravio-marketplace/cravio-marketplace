const supabase = require('../config/supabase');

const clean = (value, max) => typeof value === 'string' ? value.trim().slice(0, max) : '';

async function createVendorReport(req, res) {
  const vendorId = req.vendor?.id;
  if (!vendorId) return res.status(401).json({ error: 'Vendor authentication required.' });

  const orderId = String(req.params.orderId || '');
  if (!/^\d+$/.test(orderId)) return res.status(400).json({ error: 'Invalid order ID.' });

  const reportType = clean(req.body?.report_type, 40);
  const reason = clean(req.body?.reason, 1000);
  const evidenceReference = clean(req.body?.evidence_reference, 500) || null;

  if (!['claimed_transfer', 'payment_pressure', 'other'].includes(reportType)) {
    return res.status(400).json({ error: 'Select a valid report type.' });
  }
  if (reason.length < 10) return res.status(400).json({ error: 'Explain the concern in at least 10 characters.' });
  if (evidenceReference && !/^https:\/\//i.test(evidenceReference)) {
    return res.status(400).json({ error: 'Evidence reference must be a secure HTTPS link.' });
  }

  const { data: order, error: orderError } = await supabase
    .from('orders')
    .select('id,vendor_id,payment_method,payment_status,status')
    .eq('id', Number(orderId))
    .eq('vendor_id', vendorId)
    .maybeSingle();

  if (orderError) return res.status(500).json({ error: 'Unable to verify this order.' });
  if (!order) return res.status(404).json({ error: 'Order not found for this vendor.' });
  if (order.payment_method !== 'cash') {
    return res.status(409).json({ error: 'This report is for suspicious cash or off-platform payment claims. Flutterwave payments must be verified through the gateway.' });
  }
  if (['completed', 'cancelled', 'rejected'].includes(order.status)) {
    return res.status(409).json({ error: 'Reports can only be opened for active orders.' });
  }

  const { data, error } = await supabase.from('payment_claim_reports').insert({
    order_id: order.id,
    vendor_id: vendorId,
    report_type: reportType,
    reason,
    evidence_reference: evidenceReference,
  }).select('id,order_id,report_type,reason,status,created_at').single();

  if (error?.code === '23505') {
    return res.status(409).json({ error: 'An open report already exists for this order.' });
  }
  if (error) return res.status(500).json({ error: 'Unable to submit the report.' });
  return res.status(201).json({ success: true, report: data, payment_status_unchanged: true });
}

async function adminListReports(req, res, next) {
  try {
    const page = Math.max(1, Number.parseInt(req.query.page || '1', 10));
    const limit = Math.min(100, Math.max(10, Number.parseInt(req.query.limit || '25', 10)));
    let query = supabase.from('payment_claim_reports')
      .select('*,orders(id,student_name,total_price,payment_method,payment_status,status),vendors(id,business_name)', { count: 'exact' })
      .order('created_at', { ascending: false })
      .range((page - 1) * limit, page * limit - 1);
    if (req.query.status) query = query.eq('status', String(req.query.status));
    const { data, error, count } = await query;
    if (error) throw error;
    return res.json({ data: data || [], total: count || 0, page, limit });
  } catch (error) { return next(error); }
}

async function adminReviewReport(req, res, next) {
  try {
    const id = req.params.id;
    const status = clean(req.body?.status, 30);
    const resolution = clean(req.body?.resolution, 40);
    const adminNotes = clean(req.body?.admin_notes, 2000);
    if (!['under_review', 'resolved', 'dismissed'].includes(status)) {
      return res.status(400).json({ error: 'Invalid review status.' });
    }
    if (status === 'resolved' && !['confirmed_suspicious', 'not_substantiated', 'no_action'].includes(resolution)) {
      return res.status(400).json({ error: 'Choose a valid resolution.' });
    }
    const { data: old, error: readError } = await supabase.from('payment_claim_reports').select('*').eq('id', id).maybeSingle();
    if (readError) throw readError;
    if (!old) return res.status(404).json({ error: 'Report not found.' });
    const patch = {
      status,
      resolution: status === 'resolved' ? resolution : null,
      admin_notes: adminNotes || null,
      reviewed_by: req.admin.id,
      reviewed_at: new Date().toISOString(),
      updated_at: new Date().toISOString(),
    };
    const { data, error } = await supabase.from('payment_claim_reports').update(patch).eq('id', id).select().single();
    if (error) throw error;
    const { error: auditError } = await supabase.from('admin_audit_logs').insert({
      actor_user_id: req.admin.id,
      actor_role: req.admin.profile.role,
      action: 'payment_claim_report_review',
      resource_type: 'payment_claim_report',
      resource_id: String(id),
      old_value: old,
      new_value: data,
      reason: adminNotes || resolution || status,
      request_id: req.headers['x-request-id'] || null,
    });
    if (auditError) throw auditError;
    return res.json({ success: true, report: data, order_payment_status_changed: false });
  } catch (error) { return next(error); }
}

module.exports = { createVendorReport, adminListReports, adminReviewReport };
