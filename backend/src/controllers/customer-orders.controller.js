/**
 * Customer order endpoints. Checkout uses a single PostgreSQL RPC so stock
 * reservation and order insertion commit or roll back together.
 */
const supabase = require('../config/supabase');
const { FEES, calculateServiceFee } = require('../config/fees');

const MAX_LINES = 30;
async function platformFees(){
 const defaults={service_fee_rate_bps:FEES.customerServiceFee.rateBps,service_fee_min_kobo:FEES.customerServiceFee.minKobo,service_fee_max_kobo:FEES.customerServiceFee.maxKobo,first_order_fee_waived:FEES.customerServiceFee.firstOrderFree,commission_rate_bps:FEES.vendorCommission.rateBps,commission_free_days:FEES.vendorCommission.freeDays,cash_owed_cap_kobo:FEES.cashSettlement.outstandingCapKobo,settlement_due_days:FEES.cashSettlement.dueDays};
 const {data,error}=await supabase.from('platform_settings').select('key,value');if(error&&error.code!=='42P01')throw error;
 const values={...defaults};for(const row of data||[]){if(row.key in values)values[row.key]=row.value;}
 return Object.fromEntries(Object.entries(values).map(([k,v])=>[k,typeof v==='string'&&/^\d+$/.test(v)?Number(v):v]));
}
function calcFee(subtotal,settings,first=false){if(settings.first_order_fee_waived&&first)return 0;const rounded=Math.round((subtotal*settings.service_fee_rate_bps)/10000/100)*100;return Math.min(settings.service_fee_max_kobo,Math.max(settings.service_fee_min_kobo,rounded));}
const MAX_QUANTITY_PER_LINE = 20;

function cleanText(value, maxLength) {
    return typeof value === 'string' ? value.trim().slice(0, maxLength) : '';
}

async function feePreview(req,res,next){
 try{const subtotalKobo=Number(req.query.subtotal_kobo);if(!Number.isSafeInteger(subtotalKobo)||subtotalKobo<=0)return res.status(400).json({error:'A valid subtotal in kobo is required.'});
 const [{count,error},settings]=await Promise.all([supabase.from('orders').select('id',{count:'exact',head:true}).eq('customer_id',req.customer.id),platformFees()]);
 if(error)throw error;const isFirstOrder=(count||0)===0;return res.json({success:true,is_first_order:isFirstOrder,service_fee:calcFee(subtotalKobo,settings,isFirstOrder),currency_unit:'kobo'});
 }catch(e){return next(e);}
}
async function create(req, res, next) {
    try {
        const customer = req.customer;
        const {
            vendor_id: vendorId, items, student_name: studentName,
            student_phone: studentPhone, pickup_point: pickupPoint,
            pickup_instructions: pickupInstructions, payment_method: paymentMethod,
            client_order_id: clientOrderId,
        } = req.body || {};

        // Vendor IDs are Supabase Auth UUIDs (vendors.id references auth.users.id).
        // Do not coerce them to numbers: that rejects every legitimate vendor UUID.
        if (typeof vendorId !== 'string' || !/^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(vendorId)) {
            return res.status(400).json({ error: 'A valid vendor is required.' });
        }
        if (!Array.isArray(items) || items.length === 0 || items.length > MAX_LINES) {
            return res.status(400).json({ error: 'Your cart must contain between 1 and 30 items.' });
        }
        if (cleanText(studentName, 80).length < 2) return res.status(400).json({ error: 'Enter your full name.' });
        if (!/^\+?[0-9\s()-]{10,18}$/.test(cleanText(studentPhone, 24))) return res.status(400).json({ error: 'Enter a valid phone number.' });
        if (cleanText(pickupPoint, 160).length < 3) return res.status(400).json({ error: 'Enter your campus pickup point.' });
        if (paymentMethod !== 'cash') return res.status(400).json({ error: 'Only Cash on Pickup is currently available.' });
        if (!/^[0-9a-f-]{36}$/i.test(String(clientOrderId || ''))) return res.status(400).json({ error: 'A valid checkout request ID is required.' });

        // Checkout is available to an approved MIU student OR an approved MIU staff member.
        // Both identity records are queried server-side; missing migrations fail closed.
        const [studentResult, staffResult] = await Promise.all([
            supabase.from('student_verifications').select('status').eq('user_id', customer.id).maybeSingle(),
            supabase.from('staff_verifications').select('status').eq('user_id', customer.id).maybeSingle(),
        ]);
        for (const result of [studentResult, staffResult]) {
            if (result.error) {
                if (['42P01', 'PGRST205'].includes(result.error.code)) {
                    return res.status(503).json({ error: 'Student and staff verification is not fully configured yet. Please try again later.' });
                }
                throw result.error;
            }
        }
        const identityApproved = studentResult.data?.status === 'approved' || staffResult.data?.status === 'approved';
        if (!identityApproved) {
            return res.status(403).json({ error: 'Complete MIU student or staff verification and wait for admin approval before placing an order.' });
        // Student identity is a checkout requirement, not a login requirement.
        // Fail closed if the verification migration has not yet been applied.
        const [studentResult, staffResult] = await Promise.all([
            supabase.from('student_verifications').select('status').eq('user_id', customer.id).maybeSingle(),
            supabase.from('staff_verifications').select('status').eq('user_id', customer.id).maybeSingle()
        ]);
        for (const result of [studentResult, staffResult]) {
            if (result.error && ['42P01', 'PGRST205'].includes(result.error.code)) {
                return res.status(503).json({ error: 'Student and staff verification is not configured yet. Please try again later.' });
            }
            if (result.error) throw result.error;
        }
        if (studentResult.data?.status !== 'approved' && staffResult.data?.status !== 'approved') {
            return res.status(403).json({ error: 'Approved MIU student or staff verification is required before placing an order.' });
        }

        const { data: vendor, error: vendorError } = await supabase
            .from('vendors')
            .select('id,verification_status,is_accepting_orders,status,admin_suspended,commission_rate_bps_override')
            .eq('id', vendorId)
            .maybeSingle();
        if (vendorError) throw vendorError;
        if (!vendor || vendor.verification_status !== 'accepted' || vendor.admin_suspended === true || vendor.is_accepting_orders !== true || vendor.status === 'closed') {
            return res.status(409).json({ error: 'This vendor is not accepting orders right now.' });
        }

        // Aggregate repeated lines before passing them to the transactional RPC.
        const quantities = new Map();
        for (const line of items) {
            const itemId = Number(line?.menu_item_id);
            const quantity = Number(line?.quantity);
            if (!Number.isSafeInteger(itemId) || itemId <= 0 || !Number.isSafeInteger(quantity) || quantity <= 0 || quantity > MAX_QUANTITY_PER_LINE) {
                return res.status(400).json({ error: 'One or more cart items are invalid.' });
            }
            const combined = (quantities.get(itemId) || 0) + quantity;
            if (combined > MAX_QUANTITY_PER_LINE) return res.status(400).json({ error: 'The quantity for an item cannot exceed 20.' });
            quantities.set(itemId, combined);
        }

        const settings = await platformFees();
        const commissionRate = vendor.commission_rate_bps_override ?? settings.commission_rate_bps;
        const { data, error } = await supabase.rpc('create_customer_order_with_stock', {
            p_vendor_id: vendorId,
            p_customer_id: customer.id,
            p_client_order_id: clientOrderId,
            p_student_name: cleanText(studentName, 80),
            p_student_phone: cleanText(studentPhone, 24),
            p_pickup_point: cleanText(pickupPoint, 160),
            p_pickup_instructions: cleanText(pickupInstructions, 500),
            p_items: [...quantities.entries()].map(([menu_item_id, quantity]) => ({ menu_item_id, quantity })),
            p_service_fee_rate_bps: settings.service_fee_rate_bps,
            p_service_fee_min_kobo: settings.service_fee_min_kobo,
            p_service_fee_max_kobo: settings.service_fee_max_kobo,
            p_first_order_fee_waived: settings.first_order_fee_waived,
            p_commission_rate_bps: commissionRate,
            p_commission_free_days: settings.commission_free_days,
            p_cash_owed_cap_kobo: settings.cash_owed_cap_kobo,
            p_settlement_due_days: settings.settlement_due_days,
        });

        if (error) {
            console.error('Atomic customer checkout failed:', error);
            const message = error.message || 'Unable to place your order.';
            if (/insufficient stock|unavailable|invalid cart item|cart must contain|cash on pickup.*disabled|settlement.*overdue/i.test(message)) {
                return res.status(409).json({ error: message });
            }
            return next(error);
        }
        if (!data?.order) return next(new Error('Checkout RPC returned no order.'));
        return res.status(data.duplicate ? 200 : 201).json({
            success: true, order: data.order, ...(data.duplicate ? { duplicate: true } : {}),
        });
    } catch (error) {
        return next(error);
    }
}

async function listMine(req, res, next) {
    try {
        const { data, error } = await supabase.from('orders')
            .select('id,vendor_id,customer_id,student_name,items,subtotal_price,service_fee,commission_amount,total_price,payment_method,payment_status,status,pickup_code,pickup_point,pickup_instructions,created_at,updated_at')
            .eq('customer_id', req.customer.id).order('created_at', { ascending: false }).limit(100);
        if (error) throw error;
        return res.json({ success: true, orders: data || [] });
    } catch (error) { return next(error); }
}

async function getMine(req, res, next) {
    try {
        const orderId = Number(req.params.orderId);
        if (!Number.isSafeInteger(orderId) || orderId <= 0) return res.status(400).json({ error: 'Invalid order ID.' });
        const { data, error } = await supabase.from('orders')
            .select('id,vendor_id,customer_id,student_name,items,subtotal_price,service_fee,commission_amount,total_price,payment_method,payment_status,status,pickup_code,pickup_point,pickup_instructions,created_at,updated_at')
            .eq('id', orderId).eq('customer_id', req.customer.id).maybeSingle();
        if (error) throw error;
        if (!data) return res.status(404).json({ error: 'Order not found.' });
        return res.json({ success: true, order: data });
    } catch (error) { return next(error); }
}


async function getMyReview(req,res,next){
 try{
  const orderId=Number(req.params.orderId);
  if(!Number.isSafeInteger(orderId)||orderId<=0)return res.status(400).json({error:'Invalid order ID.'});
  const order=await supabase.from('orders').select('id,status').eq('id',orderId).eq('customer_id',req.customer.id).maybeSingle();
  if(order.error)throw order.error;if(!order.data)return res.status(404).json({error:'Order not found.'});
  const review=await supabase.from('vendor_reviews').select('id,rating,comment,status,created_at').eq('order_id',orderId).eq('customer_id',req.customer.id).maybeSingle();
  if(review.error){if(['42P01','PGRST205'].includes(review.error.code))return res.status(503).json({error:'Verified-purchase reviews are not configured yet.'});throw review.error;}
  return res.json({success:true,review:review.data||null});
 }catch(e){return next(e);}
}
async function createReview(req,res,next){
 try{
  const orderId=Number(req.body?.order_id),rating=Number(req.body?.rating),comment=cleanText(req.body?.comment,1000);
  if(!Number.isSafeInteger(orderId)||orderId<=0)return res.status(400).json({error:'A valid order ID is required.'});
  if(!Number.isInteger(rating)||rating<1||rating>5)return res.status(400).json({error:'Choose a rating from 1 to 5 stars.'});
  if(typeof req.body?.comment==='string'&&req.body.comment.trim().length>1000)return res.status(400).json({error:'Your review comment must be 1,000 characters or fewer.'});
  const order=await supabase.from('orders').select('id,vendor_id,customer_id,status').eq('id',orderId).eq('customer_id',req.customer.id).maybeSingle();
  if(order.error)throw order.error;if(!order.data)return res.status(404).json({error:'Order not found.'});
  if(order.data.status!=='completed')return res.status(409).json({error:'You can review a vendor only after the order is completed.'});
  const [studentVerification,staffVerification]=await Promise.all([
   supabase.from('student_verifications').select('status').eq('user_id',req.customer.id).maybeSingle(),
   supabase.from('staff_verifications').select('status').eq('user_id',req.customer.id).maybeSingle()
  ]);
  for(const result of [studentVerification,staffVerification]){
   if(result.error){if(['42P01','PGRST205'].includes(result.error.code))return res.status(503).json({error:'Student and staff verification is not fully configured yet.'});throw result.error;}
  }
  if(studentVerification.data?.status!=='approved'&&staffVerification.data?.status!=='approved')
   return res.status(403).json({error:'Approved MIU student or staff verification is required to submit a review.'});
  const [student,staff]=await Promise.all([
   supabase.from('student_verifications').select('status').eq('user_id',req.customer.id).maybeSingle(),
   supabase.from('staff_verifications').select('status').eq('user_id',req.customer.id).maybeSingle()
  ]);
  for(const result of [student,staff]){if(result.error&&['42P01','PGRST205'].includes(result.error.code))return res.status(503).json({error:'Student and staff verification is not configured yet.'});if(result.error)throw result.error;}
  if(student.data?.status!=='approved'&&staff.data?.status!=='approved')return res.status(403).json({error:'Approved MIU student or staff verification is required to submit a review.'});
  const inserted=await supabase.from('vendor_reviews').insert({
   order_id:orderId,vendor_id:order.data.vendor_id,customer_id:req.customer.id,rating,comment,status:'published'
  }).select('id,order_id,vendor_id,rating,comment,status,created_at').single();
  if(inserted.error){
   if(inserted.error.code==='23505')return res.status(409).json({error:'You have already reviewed this completed order.'});
   if(['42P01','PGRST205'].includes(inserted.error.code))return res.status(503).json({error:'Verified-purchase reviews are not configured yet.'});
   throw inserted.error;
  }
  return res.status(201).json({success:true,review:inserted.data});
 }catch(e){return next(e);}
}

module.exports = { feePreview, create, listMine, getMine, getMyReview, createReview };
