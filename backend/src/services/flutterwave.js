const crypto = require('node:crypto');

const API_BASE = (process.env.FLW_BASE_URL || 'https://api.flutterwave.com/v3').replace(/\/+$/, '');

function getSecretKey() {
    const key = process.env.FLW_SECRET_KEY;
    if (!key) throw new Error('Flutterwave is not configured on the server.');
    return key;
}

async function request(path, options = {}) {
    const response = await fetch(`${API_BASE}${path}`, {
        ...options,
        headers: {
            Authorization: `Bearer ${getSecretKey()}`,
            Accept: 'application/json',
            ...(options.body ? { 'Content-Type': 'application/json' } : {}),
            ...(options.headers || {}),
        },
    });
    const payload = await response.json().catch(() => ({}));
    if (!response.ok || payload.status === 'error') {
        const error = new Error(payload.message || `Flutterwave request failed (${response.status}).`);
        error.statusCode = response.status;
        error.providerPayload = payload;
        throw error;
    }
    return payload;
}

function safeEqual(left, right) {
    if (typeof left !== 'string' || typeof right !== 'string') return false;
    const a = Buffer.from(left);
    const b = Buffer.from(right);
    return a.length === b.length && crypto.timingSafeEqual(a, b);
}

function verifyWebhookHash(value) {
    const expected = process.env.FLW_SECRET_HASH;
    return Boolean(expected && safeEqual(value, expected));
}

async function initializeCheckout(payload) {
    return request('/payments', {
        method: 'POST',
        body: JSON.stringify(payload),
    });
}

async function verifyTransaction(transactionId) {
    if (!/^\d+$/.test(String(transactionId || ''))) {
        throw new Error('A valid Flutterwave transaction ID is required.');
    }
    return request(`/transactions/${encodeURIComponent(String(transactionId))}/verify`);
}

async function verifyByReference(txRef) {
    return request(`/transactions/verify_by_reference?tx_ref=${encodeURIComponent(txRef)}`);
}

async function refundTransaction(transactionId, amountKobo, comments) {
    return request(`/transactions/${encodeURIComponent(String(transactionId))}/refund`, {
        method: 'POST',
        body: JSON.stringify({ amount: Number((Number(amountKobo) / 100).toFixed(2)), comments }),
    });
}

async function getRefund(refundId) {
    return request(`/refunds/${encodeURIComponent(String(refundId))}`);
}

function transactionData(payload) {
    return payload?.data || null;
}

function amountToKobo(amount) {
    const numeric = Number(amount);
    if (!Number.isFinite(numeric) || numeric <= 0) return null;
    return Math.round(numeric * 100);
}

function gatewayFeeToKobo(data) {
    // Flutterwave's app_fee is returned in NGN when available.
    if (data?.app_fee === undefined || data?.app_fee === null) return 0;
    const fee = Number(data.app_fee);
    return Number.isFinite(fee) && fee >= 0 ? Math.round(fee * 100) : 0;
}

module.exports = {
    initializeCheckout,
    verifyTransaction,
    verifyByReference,
    refundTransaction,
    getRefund,
    transactionData,
    amountToKobo,
    gatewayFeeToKobo,
    verifyWebhookHash,
};
