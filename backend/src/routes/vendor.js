const router = require('express').Router();
const { verifyVendor } = require('../middleware/auth');
const notifications = require('../controllers/notifications.controller');
const {
    getMe,
    updateProfile,
    updateStatus,
    togglePause,
    toggleSms,
    changePassword,
    dashboard,
    settlementSummary,
} = require('../controllers/vendor.controller');

router.get('/notifications', verifyVendor, notifications.list);
router.patch('/notifications/read-all', verifyVendor, notifications.markAllRead);
router.patch('/notifications/:notificationId/read', verifyVendor, notifications.markRead);
router.get('/me', verifyVendor, getMe);
router.put('/profile', verifyVendor, updateProfile);
router.patch('/status', verifyVendor, updateStatus);
router.patch('/toggle-pause', verifyVendor, togglePause);
router.patch('/toggle-sms', verifyVendor, toggleSms);
router.post('/change-password', verifyVendor, changePassword);
router.get('/dashboard', verifyVendor, dashboard);
router.get('/settlements/summary', verifyVendor, settlementSummary);

module.exports = router;
