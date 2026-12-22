import { useEffect, useState } from 'react';
import toast from 'react-hot-toast';
import { Clock, User, CreditCard, Package, CheckCircle, Printer } from 'lucide-react';
import Modal from '../common/Modal';
import Button from '../common/Button';
import { getOrder, acceptOrder, rejectOrder, markOrderReady, completeOrder, reportPaymentClaim } from '../../api/orders';
import { formatNaira, relativeTime } from '../../utils/formatters';

export default function OrderDetailModal({ open, onClose, orderId, refresh }) {
    const [order, setOrder] = useState(null);
    const [loading, setLoading] = useState(false);
    const [actionLoading, setActionLoading] = useState(false);
    const [rejectReason, setRejectReason] = useState('');
    const [showReject, setShowReject] = useState(false);
    const [showPaymentReport, setShowPaymentReport] = useState(false);
    const [paymentReportType, setPaymentReportType] = useState('claimed_transfer');
    const [paymentReportReason, setPaymentReportReason] = useState('');
    const [paymentEvidence, setPaymentEvidence] = useState('');

    useEffect(() => {
        if (!orderId || !open) return;

        const fetchDetails = async () => {
            setLoading(true);
            try {
                const { data } = await getOrder(orderId);
                setOrder(data.order);
            } catch (err) {
                toast.error(err?.response?.data?.error || 'Could not load order details');
            } finally {
                setLoading(false);
            }
        };

        fetchDetails();
    }, [orderId, open]);

    const handleReject = async () => {
        if (!order || rejectReason.trim().length < 5) return;
        setActionLoading(true);
        try { await rejectOrder(order.id, rejectReason.trim()); toast.success('Order rejected'); await refresh?.(); onClose(); }
        catch (err) { toast.error(err?.response?.data?.error || 'Could not reject order'); }
        finally { setActionLoading(false); }
    };

    const handlePrintReceipt = () => window.print();

    const handlePaymentReport = async () => {
        if (!order || paymentReportReason.trim().length < 10) return;
        setActionLoading(true);
        try {
            await reportPaymentClaim(order.id, { report_type: paymentReportType, reason: paymentReportReason.trim(), evidence_reference: paymentEvidence.trim() || undefined });
            toast.success('Report sent to Cravio for review. Payment status was not changed.');
            setShowPaymentReport(false); setPaymentReportReason(''); setPaymentEvidence('');
        } catch (err) { toast.error(err?.response?.data?.error || 'Could not submit report'); }
        finally { setActionLoading(false); }
    };

    const handleAction = async () => {
        if (!order) return;
        setActionLoading(true);
        try {
            if (order.status === 'pending') {
                await acceptOrder(order.id);
                toast.success('Order accepted');
            } else if (order.status === 'accepted') {
                const { data } = await markOrderReady(order.id);
                toast.success(`Order ready! Pickup code: ${data.code}`);
            } else if (order.status === 'ready') {
                const code = window.prompt('Enter the student\'s pickup code:');
                if (!code) return;
                await completeOrder(order.id, code);
                toast.success('Order completed');
            }
            await refresh?.();
            onClose();
        } catch (err) {
            toast.error(err?.response?.data?.error || 'Action failed');
        } finally {
            setActionLoading(false);
        }
    };

    const getStatusBadge = (status) => {
        const badges = {
            pending: { label: 'Pending', color: 'bg-orange-100 text-orange-600' },
            accepted: { label: 'Accepted', color: 'bg-blue-100 text-blue-600' },
            ready: { label: 'Ready', color: 'bg-green-100 text-green-600' },
            completed: { label: 'Completed', color: 'bg-gray-100 text-gray-600' },
        };
        return badges[status] || { label: status, color: 'bg-gray-100 text-gray-600' };
    };

    if (!open) return null;

    return (
        <Modal
            open={open}
            onClose={onClose}
            title={`Order #${orderId}`}
            size="lg"
            footer={
                order && ['pending','accepted','ready'].includes(order.status) && !(order.payment_method === 'flutterwave' && order.payment_status !== 'paid') && (
                    <Button onClick={handleAction} loading={actionLoading}>
                        {order.status === 'pending' ? 'Accept Order' :
                         order.status === 'accepted' ? 'Mark as Ready' :
                         'Complete Order'}
                    </Button>
                )
            }
        >
            <style>{`@media print { body * { visibility: hidden !important; } .vendor-order-receipt, .vendor-order-receipt * { visibility: visible !important; } .vendor-order-receipt { display: block !important; position: fixed !important; inset: 0 !important; width: 100% !important; padding: 24px !important; background: #fff !important; color: #111 !important; } .vendor-order-no-print { display: none !important; } }`}</style>
            {loading ? (
                <div className="py-10 text-center text-gray-500">Loading order details...</div>
            ) : order ? (
                <div className="space-y-8">
                    {order.status === 'pending' && order.payment_method !== 'flutterwave' && <div className="rounded-xl border border-red-100 bg-red-50 p-4 space-y-3">{!showReject ? <button type="button" onClick={() => setShowReject(true)} className="text-sm font-semibold text-red-700">Reject this order</button> : <><label className="block text-sm font-semibold text-red-800" htmlFor="reject-reason">Reason for rejection</label><textarea id="reject-reason" value={rejectReason} onChange={(e) => setRejectReason(e.target.value)} maxLength={500} rows={3} placeholder="For example: This item is currently unavailable." className="w-full rounded-lg border border-red-200 bg-white p-3 text-sm text-gray-800"/><div className="flex flex-wrap items-center justify-between gap-2"><span className="text-xs text-red-600">At least 5 characters. Customer can see this reason.</span><Button variant="secondary" onClick={() => setShowReject(false)}>Cancel</Button><Button onClick={handleReject} loading={actionLoading} disabled={rejectReason.trim().length < 5}>Confirm rejection</Button></div></>}</div>}
                    {order.status === 'rejected' && order.rejection_reason && <div className="rounded-xl bg-red-50 p-4 text-sm text-red-700"><strong>Rejection reason:</strong> {order.rejection_reason}</div>}
                    {order.payment_method === 'cash' && !['completed','cancelled','rejected'].includes(order.status) && <div className="rounded-xl border border-amber-200 bg-amber-50 p-4 space-y-3 vendor-order-no-print">{!showPaymentReport ? <button type="button" onClick={() => setShowPaymentReport(true)} className="text-sm font-semibold text-amber-800">Report suspicious payment claim</button> : <><p className="text-sm font-semibold text-amber-900">Report a suspicious cash/off-platform payment claim</p><p className="text-xs text-amber-800">Do not accept a screenshot as proof of payment. Cash on Pickup remains unpaid until cash is actually collected. This report does not mark the order as paid.</p><label className="block text-xs font-semibold text-amber-900">Concern</label><select value={paymentReportType} onChange={(e) => setPaymentReportType(e.target.value)} className="w-full rounded-lg border border-amber-200 bg-white p-2 text-sm"><option value="claimed_transfer">Customer claims they transferred money</option><option value="payment_pressure">Customer is pressuring me to release food before payment</option><option value="other">Other suspicious payment behaviour</option></select><label className="block text-xs font-semibold text-amber-900">What happened?</label><textarea value={paymentReportReason} onChange={(e) => setPaymentReportReason(e.target.value)} maxLength={1000} rows={3} placeholder="Describe what the customer claimed or asked you to do." className="w-full rounded-lg border border-amber-200 bg-white p-3 text-sm"/><label className="block text-xs font-semibold text-amber-900">Evidence link (optional, HTTPS)</label><input type="url" value={paymentEvidence} onChange={(e) => setPaymentEvidence(e.target.value)} maxLength={500} placeholder="Secure evidence link, if available" className="w-full rounded-lg border border-amber-200 bg-white p-2 text-sm"/><div className="flex justify-end gap-2"><Button variant="secondary" onClick={() => setShowPaymentReport(false)}>Cancel</Button><Button onClick={handlePaymentReport} loading={actionLoading} disabled={paymentReportReason.trim().length < 10}>Submit report</Button></div></>}</div>}
                    {/* Header Info */}
                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                        <div className="flex items-center gap-3 p-3 rounded-xl bg-gray-50 border border-gray-100">
                            <User size={20} className="text-gray-400" />
                            <div>
                                <p className="text-xs text-gray-500 uppercase font-bold">Customer</p>
                                <p className="text-sm font-semibold text-gray-900">{order.student_name || 'Unknown Student'}</p>
                            </div>
                        </div>
                        <div className="flex items-center gap-3 p-3 rounded-xl bg-gray-50 border border-gray-100">
                            <CreditCard size={20} className="text-gray-400" />
                            <div>
                                <p className="text-xs text-gray-500 uppercase font-bold">Payment</p>
                                <p className="text-sm font-semibold text-gray-900">{order.payment_method || 'Not specified'}{order.payment_status ? ` · ${order.payment_status.replace(/_/g, ' ')}` : ''}</p>
                            </div>
                        </div>
                    </div>

                    {/* Status & Time */}
                    <div className="flex items-center justify-between py-2 border-y border-gray-100">
                        <div className="flex items-center gap-2">
                            <Clock size={16} className="text-gray-400" />
                            <span className="text-sm text-gray-600">
                                Placed {relativeTime(order.created_at)}
                            </span>
                        </div>
                        <span className={`px-2.5 py-0.5 rounded-full text-xs font-bold ${getStatusBadge(order.status).color}`}>
                            {getStatusBadge(order.status).label}
                        </span>
                    </div>

                    {/* Items List */}
                    <div className="space-y-3">
                        <div className="flex items-center gap-2 text-gray-900">
                            <Package size={18} />
                            <h3 className="font-semibold">Ordered Items</h3>
                        </div>
                        <div className="border border-gray-100 rounded-2xl overflow-hidden">
                            <table className="w-full text-left text-sm">
                                <thead className="bg-gray-50 border-b border-gray-100 text-gray-500">
                                    <tr>
                                        <th className="px-4 py-3 font-medium">Item</th>
                                        <th className="px-4 py-3 font-medium text-center">Qty</th>
                                        <th className="px-4 py-3 font-medium text-right">Price</th>
                                    </tr>
                                </thead>
                                <tbody className="divide-y divide-gray-100">
                                    {order.items?.map((item, idx) => (
                                        <tr key={idx} className="hover:bg-gray-50">
                                            <td className="px-4 py-3 text-gray-800"><div className="font-medium">{item.name}</div><p className="mt-1 text-[11px] text-gray-500">Base price: {formatNaira(item.base_price ?? item.price)}</p>{item.customizations?.length > 0 && <div className="mt-1 space-y-1 rounded-lg bg-orange-50 px-2 py-2">{item.customizations.map((choice, choiceIndex) => <p key={choice.group_id + choice.option_id + choiceIndex} className="text-xs text-orange-800">{choice.group_name}: {choice.quantity} × {choice.option_name} ({formatNaira(choice.subtotal)})</p>)}</div>}{item.special_instructions && <p className="mt-1 text-xs leading-5 text-amber-700 bg-amber-50 rounded-lg px-2 py-1">Preparation: {item.special_instructions}</p>}</td>
                                            <td className="px-4 py-3 text-center text-gray-600">{item.quantity}</td>
                                            <td className="px-4 py-3 text-right text-gray-800">{formatNaira(item.price * item.quantity)}</td>
                                        </tr>
                                    )) || (
                                        <tr>
                                            <td colSpan="3" className="px-4 py-8 text-center text-gray-400">No items found</td>
                                        </tr>
                                    )}
                                </tbody>
                            </table>
                        </div>
                    </div>

                    <div className="flex justify-end vendor-order-no-print">
                        <Button variant="secondary" onClick={handlePrintReceipt}><Printer size={14} /> Print vendor receipt</Button>
                    </div>
                    <section className="vendor-order-receipt hidden">
                        <h1 className="text-2xl font-bold">Cravio vendor receipt</h1>
                        <p>Order #{order.id}</p>
                        <p>{new Date(order.created_at).toLocaleString()}</p>
                        <p>Customer: {order.student_name || 'Customer'}</p>
                        <p>Status: {order.status}</p><hr />
                        {(order.items || []).map((item, index) => <p key={index}>{item.quantity} × {item.name} · {formatNaira(Number(item.price || 0) * Number(item.quantity || 1))}</p>)}
                        <hr />
                        <p>Food subtotal: {formatNaira(order.subtotal_price ?? Math.max(0, Number(order.total_price || 0) - Number(order.service_fee || 0)))}</p>
                        <p>Customer service fee: {formatNaira(order.service_fee || 0)}</p>
                        <p>Cravio commission: {formatNaira(order.commission_amount || 0)}</p>
                        <p><strong>Customer total: {formatNaira(order.total_price)}</strong></p>
                        <p>Payment: {order.payment_method || 'Not specified'} · {order.payment_status || 'Not specified'}</p>
                        <p className="mt-4 text-xs">Keep this receipt for order and settlement reconciliation. It is not a tax invoice.</p>
                    </section>

                    {/* Total */}
                    <div className="vendor-order-no-print flex items-center justify-between p-4 rounded-2xl bg-brand-orange-50 border border-brand-orange-100">
                        <span className="font-semibold text-brand-orange-900">Total Amount</span>
                        <span className="text-xl font-bold text-brand-orange-600">{formatNaira(order.total_price)}</span>
                    </div>
                </div>
            ) : (
                <div className="py-10 text-center text-gray-500">Order not found</div>
            )}
        </Modal>
    );
}
