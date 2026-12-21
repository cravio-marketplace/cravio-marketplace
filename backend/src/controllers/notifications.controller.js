const supabase = require('../config/supabase');

function recipient(req) {
  if (req.vendor?.id) return { id: req.vendor.id, role: 'vendor' };
  if (req.customer?.id) return { id: req.customer.id, role: 'customer' };
  return null;
}

async function list(req, res) {
  const owner = recipient(req);
  if (!owner) return res.status(401).json({ error: 'Authentication required.' });
  const { data, error } = await supabase
    .from('notifications')
    .select('id,event_type,order_id,title,body,created_at,read_at')
    .eq('recipient_id', owner.id)
    .eq('recipient_role', owner.role)
    .order('created_at', { ascending: false })
    .limit(30);
  if (error) {
    if (['42P01', 'PGRST205'].includes(error.code)) {
      return res.status(503).json({ error: 'Notifications are not configured yet. Apply the notifications migration.' });
    }
    return res.status(500).json({ error: 'Unable to load notifications.' });
  }
  const notifications = data || [];
  return res.json({
    success: true,
    notifications,
    unread_count: notifications.filter((item) => !item.read_at).length,
  });
}

async function markRead(req, res) {
  const owner = recipient(req);
  if (!owner) return res.status(401).json({ error: 'Authentication required.' });
  const { data, error } = await supabase
    .from('notifications')
    .update({ read_at: new Date().toISOString() })
    .eq('id', req.params.notificationId)
    .eq('recipient_id', owner.id)
    .eq('recipient_role', owner.role)
    .is('read_at', null)
    .select('id')
    .maybeSingle();
  if (error) return res.status(500).json({ error: 'Unable to update notification.' });
  if (!data) return res.status(404).json({ error: 'Notification not found.' });
  return res.json({ success: true });
}

async function markAllRead(req, res) {
  const owner = recipient(req);
  if (!owner) return res.status(401).json({ error: 'Authentication required.' });
  const { error } = await supabase
    .from('notifications')
    .update({ read_at: new Date().toISOString() })
    .eq('recipient_id', owner.id)
    .eq('recipient_role', owner.role)
    .is('read_at', null);
  if (error) return res.status(500).json({ error: 'Unable to update notifications.' });
  return res.json({ success: true });
}

module.exports = { list, markRead, markAllRead };
