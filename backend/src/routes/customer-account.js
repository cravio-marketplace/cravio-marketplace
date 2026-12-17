'use strict';

const router = require('express').Router();
const { verifyCustomer } = require('../middleware/customerAuth');
const { deleteCustomerAccount } = require('../controllers/customer-account.controller');

router.post('/delete', verifyCustomer, deleteCustomerAccount);

module.exports = router;
