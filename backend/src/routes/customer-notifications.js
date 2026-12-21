const router = require('express').Router();
const { verifyCustomer } = require('../middleware/customerAuth');
const notifications = require('../controllers/notifications.controller');

router.get('/', verifyCustomer, notifications.list);
router.patch('/read-all', verifyCustomer, notifications.markAllRead);
router.patch('/:notificationId/read', verifyCustomer, notifications.markRead);

module.exports = router;
