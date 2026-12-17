'use strict';

const assert = require('node:assert/strict');
const { test } = require('node:test');
const {
    amountToKobo,
    gatewayFeeToKobo,
    transactionData,
    verifyWebhookHash,
} = require('../src/services/flutterwave');

test('converts Flutterwave NGN amounts to integer kobo', () => {
    assert.equal(amountToKobo('123.45'), 12345);
    assert.equal(amountToKobo(100), 10000);
});

test('rejects invalid or non-positive transaction amounts', () => {
    assert.equal(amountToKobo('not-a-number'), null);
    assert.equal(amountToKobo(0), null);
    assert.equal(amountToKobo(-1), null);
});

test('records Flutterwave app fee in integer kobo only when returned', () => {
    assert.equal(gatewayFeeToKobo({ app_fee: '12.34' }), 1234);
    assert.equal(gatewayFeeToKobo({}), 0);
    assert.equal(gatewayFeeToKobo({ app_fee: -2 }), 0);
});

test('extracts provider transaction data safely', () => {
    const data = { id: 123, status: 'successful' };
    assert.equal(transactionData({ data }), data);
    assert.equal(transactionData(null), null);
});

test('validates webhook hash using the configured secret hash', () => {
    const previous = process.env.FLW_SECRET_HASH;
    process.env.FLW_SECRET_HASH = 'test-webhook-secret';
    assert.equal(verifyWebhookHash('test-webhook-secret'), true);
    assert.equal(verifyWebhookHash('wrong-secret'), false);
    if (previous === undefined) delete process.env.FLW_SECRET_HASH;
    else process.env.FLW_SECRET_HASH = previous;
});
