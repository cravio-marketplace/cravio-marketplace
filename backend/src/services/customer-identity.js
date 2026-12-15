'use strict';

/**
 * Customer identity authorization.
 * account_type in app_metadata is writable only by trusted server-side admin
 * operations; user_metadata is deliberately not accepted as an authority.
 */
async function getApprovedCustomerIdentity(supabase, customer) {
    const accountType = customer?.app_metadata?.account_type;
    if (!['student', 'staff'].includes(accountType)) {
        return {
            ok: false,
            status: 403,
            error: 'Your account identity type is not verified. Contact Cravio support.',
        };
    }

    const table = accountType === 'staff' ? 'staff_verifications' : 'student_verifications';
    const { data, error } = await supabase
        .from(table)
        .select('status')
        .eq('user_id', customer.id)
        .maybeSingle();

    if (error) {
        if (['42P01', 'PGRST205'].includes(error.code)) {
            return {
                ok: false,
                status: 503,
                error: 'Customer identity verification is not configured yet. Please try again later.',
            };
        }
        throw error;
    }

    if (data?.status !== 'approved') {
        return {
            ok: false,
            status: 403,
            error: 'Approved verification for your account type is required before placing orders or submitting reviews.',
        };
    }

    return { ok: true, accountType };
}

module.exports = { getApprovedCustomerIdentity };
