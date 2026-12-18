const supabase = require('../config/supabase');
const flutterwave = require('../services/flutterwave');
const { randomUUID } = require('node:crypto');

const FRONTEND_URL = (process.env.CUSTOMER_APP_URL || process.env.FRONTEND_URL || 'https://cravio-main-marketplace.vercel.app')
    .split(',')[0].trim().replace(/\/+$/, '');

function isSuccessful(data) {
    return String(data?.status || '').toLowerCase() === 'successful';
}

function safeTransactionPayload(data) {
    return {
        id: data?.id ?? null,
        tx_ref: data?.tx_ref ?? null,
        amount: data?.amount ?? null,
        currency: data?.currency ?? null,
        status: data?.status ?? null,
        app_fee: data?.app_fee ?? null,
        created_at: data?.created_at ?? null,
        payment_type: data?.payment_type ?? null,
    };
}

async function applyVerifiedTransaction(attempt, providerResponse) {
    const data = flutterwave.transactionData(providerResponse);
    if (!data || !isSuccessful(data)) {
        const status = String(data?.status || '').toLowerCase();
        if (['failed','cancelled','canceled'].includes(status)) {
            const { error } = await supabase.from('payment_attempts')
                .update({ status: 'failed', provider_payload: safeTransactionPayload(data), verified_at: new Date().toISOString(), updated_at: new Date().toISOString() })
                .eq('id', attempt.id).in('status', ['initiating','pending']);
            if (error) throw error;
        }
        return { ok: false, reason: 'Flutterwave has not confirmed a successful payment.' };
    }

    const transactionId = Number(data.id);
    const paidAmountKobo = flutterwave.amountToKobo(data.amount);
    if (!Number.isSafeInteger(transactionId) || transactionId <= 0) {
        throw new Error('Flutterwave returned an invalid transaction ID.');
    }
    if (data.tx_ref !== attempt.tx_ref) {
        throw new Error('The Flutterwave transaction reference does not match this payment attempt.');
    }
    if (String(data.currency || '').toUpperCase() !== 'NGN') {
        throw new Error('The Flutterwave transaction currency does not match NGN.');
    }
    if (paidAmountKobo !== Number(attempt.amount_kobo)) {
        throw new Error('The Flutterwave transaction amount does not match the order total.');
    }

    const { data: applied, error } = await supabase.rpc('apply_flutterwave_payment', {
        p_attempt_id: attempt.id,
        p_transaction_id: transactionId,
        p_gateway_fee_kobo: flutterwave.gatewayFeeToKobo(data),
        p_provider_paid_at: data.created_at && Number.isFinite(Date.parse(data.created_at)) ? new Date(data.created_at).toISOString() : null,
        p_provider_payload: safeTransactionPayload(data),
    });
    if (error) throw error;
    return { ok: true, result: applied };
}

async function createCheckout(req, res, next) {
    try {
        const orderId = Number(req.params.orderId);
        if (!Number.isSafeInteger(orderId) || orderId <= 0) {
            return res.status(400).json({ error: 'Invalid order ID.' });
        }

        const { data: order, error } = await supabase.from('orders')
            .select('id,customer_id,student_name,student_phone,total_price,payment_method,payment_status,status,payment_expires_at')
            .eq('id', orderId).eq('customer_id', req.customer.id).maybeSingle();
        if (error) throw error;
        if (!order) return res.status(404).json({ error: 'Order not found.' });
        if (order.payment_method !== 'flutterwave') {
            return res.status(409).json({ error: 'This order is not configured for online payment.' });
        }
        if (order.payment_status === 'paid') {
            return res.status(200).json({ success: true, already_paid: true, order_id: order.id });
        }
        if (order.status !== 'pending' || !order.payment_expires_at || new Date(order.payment_expires_at).getTime() <= Date.now()) {
            return res.status(409).json({ error: 'This payment window has expired. Please place a new order.' });
        }
        if (!req.customer.email) {
            return res.status(400).json({ error: 'Your account needs an email address before online payment.' });
        }

        const txRef = `CRAVIO-${order.id}-${randomUUID()}`;
        const { data: attemptResult, error: attemptError } = await supabase.rpc('create_flutterwave_payment_attempt', {
            p_order_id: order.id,
            p_customer_id: req.customer.id,
            p_tx_ref: txRef,
        });
        if (attemptError) {
            if (attemptError.code === 'P0001') return res.status(409).json({ error: attemptError.message });
            if (attemptError.code === 'P0002') return res.status(404).json({ error: 'Order not found.' });
            throw attemptError;
        }
        if (attemptResult?.already_paid) {
            return res.json({ success: true, already_paid: true, order_id: order.id });
        }
        const attempt = attemptResult?.attempt;
        if (!attempt) throw new Error('Payment attempt could not be created.');
        if (attemptResult.existing) {
            if (attempt.checkout_url) {
                return res.json({ success: true, checkout_url: attempt.checkout_url, tx_ref: attempt.tx_ref, reused: true });
            }
            return res.status(409).json({ error: 'A payment session is already being prepared. Refresh in a moment.' });
        }

        try {
            const redirectUrl = `${FRONTEND_URL}/payment/return?order_id=${order.id}`;
            const initialized = await flutterwave.initializeCheckout({
                tx_ref: txRef,
                amount: (Number(order.total_price) / 100).toFixed(2),
                currency: 'NGN',
                redirect_url: redirectUrl,
                customer: {
                    email: req.customer.email,
                    name: order.student_name || req.customer.email,
                    phonenumber: order.student_phone || undefined,
                },
                customizations: {
                    title: 'Cravio',
                    description: `Payment for Cravio order #${order.id}`,
                },
                meta: {
                    order_id: String(order.id),
                    payment_attempt_id: attempt.id,
                    customer_id: req.customer.id,
                },
            });
            const checkoutUrl = initialized?.data?.link;
            if (initialized?.status !== 'success' || typeof checkoutUrl !== 'string' || !checkoutUrl.startsWith('https://')) {
                throw new Error('Flutterwave did not return a valid checkout link.');
            }

            const { data: latestOrder, error: latestOrderError } = await supabase.from('orders')
                .select('payment_status,status,payment_expires_at')
                .eq('id', order.id).eq('customer_id', req.customer.id).maybeSingle();
            if (latestOrderError) throw latestOrderError;
            if (latestOrder?.payment_status === 'paid') {
                return res.json({ success: true, already_paid: true, order_id: order.id });
            }
            if (!latestOrder || latestOrder.status !== 'pending' || !latestOrder.payment_expires_at || new Date(latestOrder.payment_expires_at).getTime() <= Date.now()) {
                await supabase.from('payment_attempts').update({ status: 'expired', updated_at: new Date().toISOString() })
                    .eq('id', attempt.id).eq('status', 'initiating');
                return res.status(409).json({ error: 'The payment window expired while checkout was being prepared. Please place a new order.' });
            }

            const { data: updatedAttempt, error: updateError } = await supabase.from('payment_attempts')
                .update({ checkout_url: checkoutUrl, status: 'pending', provider_payload: initialized.data, updated_at: new Date().toISOString() })
                .eq('id', attempt.id).eq('status', 'initiating').select('id').maybeSingle();
            if (updateError) throw updateError;
            if (!updatedAttempt) {
                const { data: currentAttempt } = await supabase.from('payment_attempts').select('status').eq('id', attempt.id).maybeSingle();
                if (currentAttempt?.status === 'paid') return res.json({ success: true, already_paid: true, order_id: order.id });
                return res.status(409).json({ error: 'This payment attempt is no longer active. Refresh your order.' });
            }
            return res.status(201).json({ success: true, checkout_url: checkoutUrl, tx_ref: txRef });
        } catch (providerError) {
            await supabase.from('payment_attempts')
                .update({ status: 'failed', provider_payload: providerError.providerPayload || null, updated_at: new Date().toISOString() })
                .eq('id', attempt.id).eq('status', 'initiating');
            throw providerError;
        }
    } catch (error) {
        return next(error);
    }
}

async function verifyCustomerPayment(req, res, next) {
    try {
        const orderId = Number(req.params.orderId);
        const transactionId = String(req.body?.transaction_id || req.query?.transaction_id || '');
        const txRef = String(req.body?.tx_ref || req.query?.tx_ref || '');
        if (!Number.isSafeInteger(orderId) || orderId <= 0 || !txRef || (transactionId && !/^\d+$/.test(transactionId))) {
            return res.status(400).json({ error: 'A valid order and payment reference are required.' });
        }

        const { data: order, error: orderError } = await supabase.from('orders')
            .select('id,payment_status,status').eq('id', orderId)
            .eq('customer_id', req.customer.id).maybeSingle();
        if (orderError) throw orderError;
        if (!order) return res.status(404).json({ error: 'Order not found.' });
        if (order.payment_status === 'paid') {
            return res.json({ success: true, payment_status: 'paid', order_id: order.id });
        }

        const { data: attempt, error: attemptError } = await supabase.from('payment_attempts')
            .select('*').eq('order_id', orderId).eq('customer_id', req.customer.id)
            .eq('provider', 'flutterwave').eq('tx_ref', txRef).maybeSingle();
        if (attemptError) throw attemptError;
        if (!attempt) return res.status(404).json({ error: 'Payment attempt not found.' });

        let providerResponse;
        try {
            providerResponse = transactionId
                ? await flutterwave.verifyTransaction(transactionId)
                : await flutterwave.verifyByReference(txRef);
        } catch (providerError) {
            if (!transactionId && providerError.statusCode === 404) {
                await supabase.from('payment_attempts')
                    .update({ status: 'failed', provider_payload: { verification: 'reference_not_found' }, verified_at: new Date().toISOString(), updated_at: new Date().toISOString() })
                    .eq('id', attempt.id).in('status', ['initiating','pending']);
                return res.status(409).json({ error: 'No successful payment was found for this checkout. You can try again.', payment_status: 'unpaid' });
            }
            throw providerError;
        }
        const applied = await applyVerifiedTransaction(attempt, providerResponse);
        if (!applied.ok) return res.status(409).json({ error: applied.reason, payment_status: 'unpaid' });
        return res.json({ success: true, payment_status: applied.result.status, order_id: orderId });
    } catch (error) {
        return next(error);
    }
}

async function flutterwaveWebhook(req, res) {
    const signature = req.get('verif-hash') || '';
    if (!flutterwave.verifyWebhookHash(signature)) {
        return res.status(401).json({ error: 'Invalid webhook signature.' });
    }

    const body = req.body || {};
    const transactionId = body?.data?.id;
    if (!transactionId) return res.status(200).json({ received: true, ignored: true });

    const eventKey = `flutterwave:${String(transactionId)}:${String(body.event || 'charge.completed')}`;
    const { error: eventError } = await supabase.from('payment_webhook_events').upsert({
        event_key: eventKey,
        event_type: body.event || 'charge.completed',
        transaction_id: String(transactionId),
        payload: { event: body.event || null, data: { id: String(transactionId), tx_ref: body?.data?.tx_ref || null, status: body?.data?.status || null } },
    }, { onConflict: 'event_key', ignoreDuplicates: true });
    if (eventError) {
        console.error('[Flutterwave webhook] Could not record event:', eventError.message);
        return res.status(500).json({ error: 'Webhook event could not be recorded.' });
    }

    try {
        const providerResponse = await flutterwave.verifyTransaction(String(transactionId));
        const data = flutterwave.transactionData(providerResponse);
        if (!data?.tx_ref) return res.status(200).json({ received: true, ignored: true });

        const { data: attempt, error: attemptError } = await supabase.from('payment_attempts')
            .select('*').eq('tx_ref', data.tx_ref).maybeSingle();
        if (attemptError) throw attemptError;
        if (!attempt) return res.status(200).json({ received: true, ignored: true });

        await applyVerifiedTransaction(attempt, providerResponse);
        await supabase.from('payment_webhook_events')
            .update({ processed_at: new Date().toISOString(), processing_error: null })
            .eq('event_key', eventKey);
        return res.status(200).json({ received: true });
    } catch (error) {
        console.error('[Flutterwave webhook] Processing failed:', error.message);
        await supabase.from('payment_webhook_events')
            .update({ processing_error: String(error.message || 'Processing failed').slice(0, 500) })
            .eq('event_key', eventKey);
        // A non-2xx response asks Flutterwave to retry delivery.
        return res.status(500).json({ error: 'Webhook processing failed.' });
    }
}

async function sweepExpiredFlutterwaveOrders() {
    const { data: orders, error } = await supabase.from('orders')
        .select('id,payment_expires_at')
        .eq('payment_method', 'flutterwave')
        .eq('payment_status', 'unpaid')
        .eq('status', 'pending')
        .lte('payment_expires_at', new Date().toISOString())
        .limit(50);
    if (error) throw error;

    for (const order of orders || []) {
        const { data: attempts, error: attemptsError } = await supabase.from('payment_attempts')
            .select('id,tx_ref,status,amount_kobo,order_id,customer_id,provider')
            .eq('order_id', order.id)
            .in('status', ['initiating','pending','failed']);
        if (attemptsError) throw attemptsError;

        let providerStateKnown = true;
        for (const attempt of attempts || []) {
            try {
                const providerResponse = await flutterwave.verifyByReference(attempt.tx_ref);
                const data = flutterwave.transactionData(providerResponse);
                if (isSuccessful(data)) {
                    await applyVerifiedTransaction(attempt, providerResponse);
                    providerStateKnown = false; // The order is now paid or flagged for refund; never expire in this pass.
                    break;
                }
                if (!data || !['failed','cancelled','canceled'].includes(String(data.status || '').toLowerCase())) {
                    providerStateKnown = false;
                }
            } catch (error) {
                // An unavailable provider or ambiguous reference must never cause stock release.
                if (error.statusCode !== 404) providerStateKnown = false;
            }
        }
        if (!providerStateKnown) continue;

        const { error: expireError } = await supabase.rpc('expire_unpaid_flutterwave_order', { p_order_id: order.id });
        if (expireError) console.error('[Flutterwave expiry] Could not expire order:', order.id, expireError.message);
    }
}

function normalizeRefundStatus(status) {
    const value = String(status || '').toLowerCase();
    if (['completed-bank-transfer','completed-momo','completed-mpgs','completed-offline','completed-preauth','succeeded','successful'].includes(value)) return 'succeeded';
    if (['failed','cancelled','canceled'].includes(value)) return 'failed';
    return 'processing';
}

async function refreshRefundPaymentState(refund) {
    const { data: attempt, error: attemptError } = await supabase.from('payment_attempts')
        .select('id,order_id,amount_kobo').eq('id', refund.payment_attempt_id).single();
    if (attemptError) throw attemptError;
    const { data: rows, error: sumError } = await supabase.from('payment_refunds')
        .select('amount_kobo,status').eq('payment_attempt_id', refund.payment_attempt_id)
        .in('status', ['pending','processing','succeeded']);
    if (sumError) throw sumError;
    const reservedKobo = (rows || []).reduce((total, row) => total + Number(row.amount_kobo || 0), 0);
    const refundedKobo = (rows || []).filter(row => row.status === 'succeeded')
        .reduce((total, row) => total + Number(row.amount_kobo || 0), 0);

    if (refundedKobo >= Number(attempt.amount_kobo)) {
        await supabase.from('payment_attempts').update({ status: 'refunded', updated_at: new Date().toISOString() }).eq('id', attempt.id);
        await supabase.from('orders').update({ payment_status: 'refunded', updated_at: new Date().toISOString() }).eq('id', attempt.order_id);
    } else if (reservedKobo < Number(attempt.amount_kobo)) {
        await supabase.from('orders').update({ payment_status: 'paid', updated_at: new Date().toISOString() })
            .eq('id', attempt.order_id).eq('payment_status', 'refund_pending');
    }
}

async function reconcileRefundRecord(refund) {
    let updated = refund;
    if (refund.provider_ref) {
        const response = await flutterwave.getRefund(refund.provider_ref);
        const data = response?.data || response;
        if (data?.amount_refunded !== undefined && flutterwave.amountToKobo(data.amount_refunded) !== Number(refund.amount_kobo)) {
            throw new Error('Flutterwave refund amount does not match the reserved refund amount.');
        }
        const status = normalizeRefundStatus(data?.status);
        const { data: saved, error } = await supabase.from('payment_refunds')
            .update({ status, provider_payload: data, updated_at: new Date().toISOString() })
            .eq('id', refund.id).select('*').single();
        if (error) throw error;
        updated = saved;
    }
    await refreshRefundPaymentState(updated);
    return updated;
}
async function processRefundRecord(refund) {
    if (refund.provider_ref) return reconcileRefundRecord(refund);

    const { data: claimed, error: claimError } = await supabase.from('payment_refunds')
        .update({ status: 'processing', updated_at: new Date().toISOString() })
        .eq('id', refund.id).eq('status', 'pending').select('*').maybeSingle();
    if (claimError) throw claimError;
    if (!claimed) return refund;

    const { data: attempt, error: attemptError } = await supabase.from('payment_attempts')
        .select('transaction_id').eq('id', claimed.payment_attempt_id).single();
    if (attemptError) throw attemptError;
    if (!attempt.transaction_id) {
        await supabase.from('payment_refunds')
            .update({ status: 'failed', provider_payload: { error: 'Original Flutterwave transaction ID is missing.' }, updated_at: new Date().toISOString() })
            .eq('id', claimed.id);
        await refreshRefundPaymentState({ ...claimed, status: 'failed' });
        return { ...claimed, status: 'failed' };
    }

    try {
        const response = await flutterwave.refundTransaction(
            attempt.transaction_id,
            claimed.amount_kobo,
            String(claimed.reason || 'Cravio order refund').slice(0, 200),
        );
        const data = response?.data || null;
        if (response?.status !== 'success' || !data?.id) {
            // The request may have reached Flutterwave. Leave it processing for manual reconciliation.
            await supabase.from('payment_refunds')
                .update({ provider_payload: response, updated_at: new Date().toISOString() })
                .eq('id', claimed.id);
            return { ...claimed, status: 'processing' };
        }
        if (data.amount_refunded !== undefined && flutterwave.amountToKobo(data.amount_refunded) !== Number(claimed.amount_kobo)) {
            await supabase.from('payment_refunds').update({ provider_payload: { ...safeTransactionPayload(data), refund_error: 'Provider refund amount mismatch.' }, updated_at: new Date().toISOString() }).eq('id', claimed.id);
            return { ...claimed, status: 'processing' };
        }
        const { data: updated, error: updateError } = await supabase.from('payment_refunds')
            .update({
                provider_ref: String(data.id),
                status: normalizeRefundStatus(data.status),
                provider_payload: data,
                updated_at: new Date().toISOString(),
            })
            .eq('id', claimed.id).select('*').single();
        if (updateError) throw updateError;
        if (updated.status === 'succeeded') return reconcileRefundRecord(updated);
        return updated;
    } catch (error) {
        // Never automatically repeat a refund request after an ambiguous network failure.
        const terminalFailure = Number(error.statusCode) >= 400 && Number(error.statusCode) < 500;
        await supabase.from('payment_refunds')
            .update({ status: terminalFailure ? 'failed' : 'processing', provider_payload: { error: String(error.message || 'Refund request failed').slice(0, 500) }, updated_at: new Date().toISOString() })
            .eq('id', claimed.id);
        if (terminalFailure) await refreshRefundPaymentState({ ...claimed, status: 'failed' });
        return { ...claimed, status: terminalFailure ? 'failed' : 'processing' };
    }
}

async function listAdminRefunds(req, res, next) {
    try {
        let query = supabase.from('payment_refunds')
            .select('*,payment_attempts(tx_ref,transaction_id,amount_kobo)')
            .order('created_at', { ascending: false }).limit(100);
        if (req.query.order_id !== undefined) {
            const orderId = Number(req.query.order_id);
            if (!Number.isSafeInteger(orderId) || orderId <= 0) return res.status(400).json({ error: 'Invalid order ID.' });
            query = query.eq('order_id', orderId);
        }
        const { data, error } = await query;
        if (error) throw error;
        return res.json({ success: true, refunds: data || [] });
    } catch (error) { return next(error); }
}

async function requestAdminRefund(req, res, next) {
    try {
        const orderId = Number(req.params.orderId);
        const amountKobo = Number(req.body?.amount_kobo);
        const reason = String(req.body?.reason || '').trim().slice(0, 300);
        if (!Number.isSafeInteger(orderId) || orderId <= 0 || !Number.isSafeInteger(amountKobo) || amountKobo < 10000 || !reason) {
            return res.status(400).json({ error: 'Provide a valid order, refund amount (minimum ₦100) and reason.' });
        }

        const { data: order, error: orderError } = await supabase.from('orders')
            .select('id,payment_method,payment_status').eq('id', orderId).maybeSingle();
        if (orderError) throw orderError;
        if (!order || order.payment_method !== 'flutterwave' || !['paid','refunded'].includes(order.payment_status)) {
            return res.status(409).json({ error: 'Only successfully paid Flutterwave orders can be refunded.' });
        }

        const { data: attempt, error: attemptError } = await supabase.from('payment_attempts')
            .select('id,amount_kobo,transaction_id,status').eq('order_id', orderId)
            .in('status', ['paid','refunded']).order('verified_at', { ascending: false }).limit(1).maybeSingle();
        if (attemptError) throw attemptError;
        if (!attempt?.transaction_id) return res.status(409).json({ error: 'The verified Flutterwave transaction is unavailable.' });

        const idempotencyKey = String(req.body?.idempotency_key || ('admin-' + randomUUID())).trim().slice(0, 120);
        const { data: refundResult, error: refundError } = await supabase.rpc('create_flutterwave_refund', {
            p_attempt_id: attempt.id,
            p_amount_kobo: amountKobo,
            p_reason: reason,
            p_idempotency_key: idempotencyKey,
        });
        if (refundError) throw refundError;
        const refund = refundResult?.refund;
        if (!refund) throw new Error('Refund reservation did not return a record.');
        const processed = await processRefundRecord(refund);
        return res.status(202).json({ success: true, refund: processed });
    } catch (error) {
        return next(error);
    }
}

async function sweepPendingFlutterwaveRefunds() {
    const { data: refunds, error } = await supabase.from('payment_refunds')
        .select('*')
        .or('status.eq.pending,and(status.eq.processing,provider_ref.not.is.null)')
        .order('created_at', { ascending: true }).limit(25);
    if (error) throw error;
    for (const refund of refunds || []) {
        try { await processRefundRecord(refund); }
        catch (error) { console.error('[Flutterwave refunds] Reconciliation failed:', refund.id, error.message); }
    }
}

module.exports = {
    createCheckout,
    verifyCustomerPayment,
    flutterwaveWebhook,
    sweepExpiredFlutterwaveOrders,
    sweepPendingFlutterwaveRefunds,
    listAdminRefunds,
    requestAdminRefund,
};
