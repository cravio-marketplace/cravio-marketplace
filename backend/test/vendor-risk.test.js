const test = require('node:test');
const assert = require('node:assert/strict');
const { scoreSignup, scoreVendorSignup } = require('../src/services/risk');

test('email risk is included even when a phone number is present', () => {
  const result = scoreVendorSignup({ email: 'xq83hd92kdf1@mailinator.com', phone: '+2348012345678' });
  assert.ok(result.reasons.some((reason) => reason.startsWith('email:')));
  assert.ok(result.score >= scoreSignup({ channel: 'email', value: 'xq83hd92kdf1@mailinator.com' }).score);
});

test('a normal Nigerian contact profile is not automatically suspicious', () => {
  const result = scoreVendorSignup({ email: 'kitchen.owner@gmail.com', phone: '+2348012345678' });
  assert.equal(result.is_suspicious, false);
});

test('risk scoring flags high-risk combinations for manual review only', () => {
  const result = scoreVendorSignup({ email: 'xq83hd92kdf1@mailinator.com', phone: '+1234566666666' });
  assert.equal(result.is_suspicious, true);
  assert.ok(result.score >= 50);
});
