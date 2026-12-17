'use strict';

const supabase = require('../config/supabase');

const supabaseAuth = supabase.authClient;
const PRIVATE_ID_BUCKETS = ['student-id-documents', 'staff-id-documents'];

async function removeCustomerDocuments(userId) {
    for (const bucket of PRIVATE_ID_BUCKETS) {
        const { data, error } = await supabase.storage.from(bucket).list(userId, { limit: 100 });
        if (error && error.statusCode !== '404') throw error;
        const paths = (data || []).filter((item) => item.name).map((item) => `${userId}/${item.name}`);
        if (paths.length) {
            const { error: removeError } = await supabase.storage.from(bucket).remove(paths);
            if (removeError) throw removeError;
        }
    }
}

async function deleteCustomerAccount(req, res, next) {
    try {
        const user = req.customer;
        const password = typeof req.body?.password === 'string' ? req.body.password : '';
        const confirmation = typeof req.body?.confirmation === 'string' ? req.body.confirmation : '';

        const customerAccountType = user.app_metadata?.account_type || user.user_metadata?.account_type;
        if (!['student', 'staff'].includes(customerAccountType)) {
            return res.status(403).json({ error: 'This login does not have an active customer account to delete.' });
        }
        if (confirmation !== 'DELETE') {
            return res.status(400).json({ error: 'Type DELETE to confirm account deletion.' });
        }
        if (!password || !user.email) {
            return res.status(400).json({ error: 'Your current password is required to confirm this action.' });
        }

        const { error: reauthError } = await supabaseAuth.auth.signInWithPassword({
            email: user.email,
            password,
        });
        if (reauthError) {
            return res.status(401).json({ error: 'Your current password is incorrect. No account changes were made.' });
        }

        // Admin identities are never eligible for customer self-service deletion.
        const { data: adminProfile, error: adminError } = await supabase
            .from('admin_profiles')
            .select('user_id,role,status')
            .eq('user_id', user.id)
            .maybeSingle();
        // Fail closed if the admin registry cannot be checked. Never risk deleting an admin identity.
        if (adminError) throw adminError;
        if (adminProfile) {
            return res.status(403).json({ error: 'Admin accounts cannot be deleted through customer settings. Contact the platform owner.' });
        }

        const [{ data: vendor, error: vendorError }, { data: orders, error: ordersError }] = await Promise.all([
            supabase.from('vendors').select('id').eq('id', user.id).maybeSingle(),
            supabase.from('orders').select('id,status,payment_status').eq('customer_id', user.id),
        ]);
        if (vendorError) throw vendorError;
        if (ordersError) throw ordersError;

        const unresolved = (orders || []).filter((order) =>
            !['completed', 'cancelled', 'rejected', 'unfulfilled'].includes(order.status)
            || ['pending', 'refund_pending'].includes(order.payment_status)
        );
        if (unresolved.length) {
            return res.status(409).json({
                error: 'Your account has active orders or payments that must be resolved before deletion. Please complete, cancel, or contact support about them first.',
                unresolved_orders: unresolved.length,
            });
        }

        // Remove private verification files before deleting their database records.
        await removeCustomerDocuments(user.id);

        const favorites = await supabase.from('customer_favorites').delete().eq('user_id', user.id);
        if (favorites.error && !['42P01', 'PGRST205'].includes(favorites.error.code)) throw favorites.error;

        const reviews = await supabase.from('vendor_reviews').delete().eq('customer_id', user.id);
        if (reviews.error && !['42P01', 'PGRST205'].includes(reviews.error.code)) throw reviews.error;

        for (const table of ['student_verifications', 'staff_verifications']) {
            const result = await supabase.from(table).delete().eq('user_id', user.id);
            if (result.error && !['42P01', 'PGRST205'].includes(result.error.code)) throw result.error;
        }

        // Preserve order, settlement, payment and refund records for financial
        // reconciliation, while removing customer-identifying order fields.
        const orderUpdate = await supabase.from('orders').update({
            customer_id: null,
            student_name: 'Deleted customer',
            student_phone: null,
            pickup_point: null,
            pickup_instructions: null,
        }).eq('customer_id', user.id);
        if (orderUpdate.error) throw orderUpdate.error;

        const { data: attempts, error: attemptsError } = await supabase
            .from('payment_attempts')
            .select('transaction_id')
            .eq('customer_id', user.id);
        if (attemptsError && !['42P01', 'PGRST205'].includes(attemptsError.code)) throw attemptsError;

        const transactionIds = (attempts || []).map((attempt) => attempt.transaction_id).filter(Boolean);
        for (const transactionId of transactionIds) {
            const webhookRedaction = await supabase.from('payment_webhook_events')
                .update({ payload: { redacted: true, reason: 'customer_account_deleted' } })
                .eq('transaction_id', String(transactionId));
            if (webhookRedaction.error && !['42P01', 'PGRST205'].includes(webhookRedaction.error.code)) throw webhookRedaction.error;
        }

        const orderIds = (orders || []).map((order) => order.id);
        if (orderIds.length) {
            const refundRedaction = await supabase.from('payment_refunds')
                .update({ provider_payload: null })
                .in('order_id', orderIds);
            if (refundRedaction.error && !['42P01', 'PGRST205'].includes(refundRedaction.error.code)) throw refundRedaction.error;
        }

        const paymentUpdate = await supabase.from('payment_attempts')
            .update({ customer_id: null, provider_payload: null })
            .eq('customer_id', user.id);
        if (paymentUpdate.error && !['42P01', 'PGRST205'].includes(paymentUpdate.error.code)) throw paymentUpdate.error;

        if (vendor) {
            // The shared Auth identity is required by the vendor account.
            // Remove customer authorization metadata, but retain vendor access.
            const { error: metadataError } = await supabase.auth.admin.updateUserById(user.id, {
                app_metadata: { ...(user.app_metadata || {}), account_type: null },
                user_metadata: { ...(user.user_metadata || {}), account_type: null },
            });
            if (metadataError) throw metadataError;

            return res.json({
                success: true,
                vendor_access_preserved: true,
                message: 'Your customer account data has been deleted. Your vendor account and login have been preserved.',
            });
        }

        const { error: deleteError } = await supabase.auth.admin.deleteUser(user.id);
        if (deleteError) throw deleteError;

        return res.json({
            success: true,
            vendor_access_preserved: false,
            message: 'Your Cravio account has been deleted.',
        });
    } catch (error) {
        return next(error);
    }
}

module.exports = { deleteCustomerAccount };
