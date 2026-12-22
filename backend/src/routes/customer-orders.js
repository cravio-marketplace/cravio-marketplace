const router = require('express').Router();
const { verifyCustomer } = require('../middleware/customerAuth');
const ctrl = require('../controllers/customer-orders.controller');
const payments = require('../controllers/flutterwave.controller');

router.get('/fee-preview', verifyCustomer, ctrl.feePreview);
router.post('/', verifyCustomer, ctrl.create);
router.get('/', verifyCustomer, ctrl.listMine);
router.post('/:orderId/payment', verifyCustomer, payments.createCheckout);
router.post('/:orderId/payment/verify', verifyCustomer, payments.verifyCustomerPayment);
router.post('/:orderId/cancel', verifyCustomer, ctrl.cancelMine);\nrouter.get('/:orderId', verifyCustomer, ctrl.getMine);
router.get('/:orderId/review', verifyCustomer, ctrl.getMyReview);
router.post('/reviews', verifyCustomer, ctrl.createReview);

module.exports = router;
