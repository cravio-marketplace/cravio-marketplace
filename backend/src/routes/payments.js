const router = require('express').Router();
const payments = require('../controllers/flutterwave.controller');

// Flutterwave signs this request with the configured verif-hash header.
// The controller independently verifies every transaction with Flutterwave.
router.post('/flutterwave/webhook', payments.flutterwaveWebhook);

module.exports = router;
