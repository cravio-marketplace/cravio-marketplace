const supabase = require('../config/supabase');

async function list(req, res, next) {
  try {
    const { data, error } = await supabase
      .from('admin_announcements')
      .select('id,title,body,audience,recipients_count,created_at,sent_at')
      .order('created_at', { ascending: false })
      .limit(50);
    if (error) throw error;
    return res.json({ success: true, announcements: data || [] });
  } catch (error) {
    return next(error);
  }
}

async function send(req, res, next) {
  try {
    const title = String(req.body?.title || '').trim();
    const body = String(req.body?.body || '').trim();
    const audience = String(req.body?.audience || '');
    if (title.length < 3 || title.length > 120) {
      return res.status(400).json({ error: 'Title must be between 3 and 120 characters.' });
    }
    if (body.length < 3 || body.length > 2000) {
      return res.status(400).json({ error: 'Message must be between 3 and 2,000 characters.' });
    }
    if (!['all', 'customers', 'vendors'].includes(audience)) {
      return res.status(400).json({ error: 'Choose customers, vendors, or everyone.' });
    }

    const { data, error } = await supabase.rpc('admin_send_announcement', {
      p_title: title,
      p_body: body,
      p_audience: audience,
      p_admin_id: req.admin.id,
    });
    if (error) throw error;

    const { data: announcement, error: readError } = await supabase
      .from('admin_announcements')
      .select('id,title,body,audience,recipients_count,created_at,sent_at')
      .eq('id', data.id)
      .single();
    if (readError) throw readError;
    return res.status(201).json({
      success: true,
      announcement,
      customer_recipients: Number(data.customer_recipients || 0),
      vendor_recipients: Number(data.vendor_recipients || 0),
    });
  } catch (error) {
    return next(error);
  }
}

module.exports = { list, send };
