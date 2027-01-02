const supabase=require('../config/supabase');
const admin=require('../config/supabase').adminClient;
const base64Csv=(rows,keys)=>[keys.join(','),...rows.map(r=>keys.map(k=>JSON.stringify(r[k]??'')).join(','))].join('\n');
const pageArgs=req=>{const page=Math.max(1,parseInt(req.query.page||'1',10)),limit=Math.min(100,Math.max(10,parseInt(req.query.limit||'25',10)));return{page,limit,from:(page-1)*limit,to:page*limit-1};};
async function audit(req,action,type,id,oldValue,newValue,reason){const {error}=await supabase.from('admin_audit_logs').insert({actor_user_id:req.admin.id,actor_role:req.admin.profile.role,action,resource_type:type,resource_id:id==null?null:String(id),old_value:oldValue??null,new_value:newValue??null,reason:reason||null,request_id:req.headers['x-request-id']||null});if(error)throw error;}
const bad=(res,msg,status=400)=>res.status(status).json({error:msg});
async function vendors(req,res,next){try{const {page,limit,from,to}=pageArgs(req);let q=supabase.from('vendors').select('*',{count:'exact'}).order('created_at',{ascending:false}).range(from,to);if(req.query.status==='pending')q=q.eq('verification_status','pending');if(req.query.status==='active')q=q.eq('verification_status','accepted').eq('admin_suspended',false);if(req.query.status==='suspended')q=q.eq('admin_suspended',true);if(req.query.risk==='flagged')q=q.eq('is_suspicious',true);if(req.query.risk==='clear')q=q.eq('is_suspicious',false);if(req.query.q)q=q.ilike('business_name',`%${String(req.query.q).slice(0,80)}%`);const {data,error,count}=await q;if(error)throw error;res.json({data,total:count,page,limit});}catch(e){next(e);}}
async function vendorDetail(req,res,next){try{
 const id=req.params.id;const v=await supabase.from('vendors').select('*').eq('id',id).maybeSingle();if(v.error)throw v.error;if(!v.data)return bad(res,'Vendor not found',404);
 let cacDocumentSignedUrl=null;
 if(v.data.cac_document_url){
  try{
   const raw=String(v.data.cac_document_url);
   const marker='/object/public/cac-documents/';
   const markerIndex=raw.indexOf(marker);
   const storagePath=markerIndex>=0?decodeURIComponent(raw.slice(markerIndex+marker.length).split('?')[0]):'';
   if(storagePath&&!storagePath.split('/').some(part=>part==='..')){
    const signed=await supabase.storage.from('cac-documents').createSignedUrl(storagePath,300);
    if(!signed.error)cacDocumentSignedUrl=signed.data.signedUrl;
    else console.warn('[ADMIN] CAC document signing failed:',signed.error.message);
   }
  }catch(documentError){console.warn('[ADMIN] CAC document path could not be resolved:',documentError.message);}
 }
 const evidenceResult=await supabase.from('vendor_verification_evidence').select('id,evidence_method,evidence_note,storage_path,file_name,created_at').eq('vendor_id',id).order('created_at',{ascending:false});
 if(evidenceResult.error)throw evidenceResult.error;
 const verificationEvidence=await Promise.all((evidenceResult.data||[]).map(async evidence=>{
  let signedUrl=null;
  if(evidence.storage_path){
   const signed=await supabase.storage.from('cac-documents').createSignedUrl(evidence.storage_path,300);
   if(!signed.error)signedUrl=signed.data.signedUrl;
   else console.warn('[ADMIN] Vendor verification evidence signing failed:',signed.error.message);
  }
  return {...evidence,signed_url:signedUrl};
 }));
 const [menu,orders,cashOrders,earningsOrders]=await Promise.all([
  supabase.from('menu_items').select('*').eq('vendor_id',id).order('id',{ascending:false}),
  supabase.from('orders').select('id,total_price,subtotal_price,service_fee,commission_amount,status,payment_method,created_at,completed_at,settlement_due_at').eq('vendor_id',id).order('created_at',{ascending:false}).limit(100),
  supabase.from('orders').select('id,service_fee,commission_amount,settlement_due_at').eq('vendor_id',id).eq('payment_method','cash').eq('status','completed'),
  supabase.from('orders').select('id,subtotal_price,total_price,commission_amount,service_fee').eq('vendor_id',id).eq('status','completed')
 ]);
 for(const x of [menu,orders,cashOrders,earningsOrders])if(x.error)throw x.error;
 const cash=cashOrders.data||[],ids=cash.map(o=>o.id);let lines=[];
 if(ids.length){const x=await supabase.from('vendor_settlement_lines').select('order_id,amount_kobo').in('order_id',ids);if(x.error)throw x.error;lines=x.data||[];}
 const settled=new Map();lines.forEach(l=>settled.set(l.order_id,(settled.get(l.order_id)||0)+Number(l.amount_kobo)));
 const dueFor=o=>Math.max(0,Number(o.service_fee||0)+Number(o.commission_amount||0)-(settled.get(o.id)||0));
 const owed=cash.reduce((n,o)=>n+dueFor(o),0),overdue=cash.filter(o=>o.settlement_due_at&&Date.parse(o.settlement_due_at)<Date.now()).reduce((n,o)=>n+dueFor(o),0);
 const capRow=await supabase.from('platform_settings').select('value').eq('key','cash_owed_cap_kobo').maybeSingle();if(capRow.error)throw capRow.error;const cap=Number(capRow.data?.value||500000);
 const completed=earningsOrders.data||[];const earnings={completed_orders:completed.length,gmv_kobo:completed.reduce((n,o)=>n+Number(o.subtotal_price??o.total_price??0),0),commission_kobo:completed.reduce((n,o)=>n+Number(o.commission_amount||0),0),service_fees_kobo:completed.reduce((n,o)=>n+Number(o.service_fee||0),0)};
 res.json({vendor:{...v.data,cac_document_signed_url:cacDocumentSignedUrl,verification_evidence:verificationEvidence},menu:menu.data||[],orders:orders.data||[],cash_owed_kobo:owed,cash_owed_cap_kobo:cap,overdue_kobo:overdue,earnings});
}catch(e){next(e);}}
async function vendorAction(req,res,next){try{if(req.admin.profile.role!=='super_admin')return bad(res,'Super Admin permission required',403);const id=req.params.id,action=req.params.action;const old=await supabase.from('vendors').select('*').eq('id',id).maybeSingle();if(old.error)throw old.error;if(!old.data)return bad(res,'Vendor not found',404);let patch={};if(action==='approve'){
 const review=req.body.verification_review||{},checks=review.checks||{};
 const methods=['cac','stall_photo','kitchen_photo','live_video','in_person','campus_reference'];
 if(!methods.includes(review.method))return bad(res,'Select an accepted verification evidence method before approval');
 const submittedEvidence=await supabase.from('vendor_verification_evidence').select('evidence_method').eq('vendor_id',id);
 if(submittedEvidence.error)throw submittedEvidence.error;
 if((submittedEvidence.data||[]).length&&!submittedEvidence.data.some(item=>item.evidence_method===review.method))return bad(res,'The approval method must match the evidence submitted by this vendor');
 const requiredChecks=['contact_verified','location_verified','menu_verified','operator_verified'];
 if(!requiredChecks.every(key=>checks[key]===true))return bad(res,'Confirm contact, physical location, menu and operator checks before approval');
 const evidenceNote=String(review.evidence_note||'').trim();
 if(evidenceNote.length<10||evidenceNote.length>500)return bad(res,'Add a verification note between 10 and 500 characters');
 const reviewReason=String(req.body.reason||'').trim();
 if(reviewReason.length<5)return bad(res,'Add an approval note of at least 5 characters');
 patch={verification_status:'accepted',activated_at:new Date().toISOString(),admin_suspended:false,verification_review:{method:review.method,checks,evidence_note:evidenceNote,reviewer_note:reviewReason},verification_reviewed_by:req.admin.id,verification_reviewed_at:new Date().toISOString()};
 }else if(action==='reject'){
 const rejectionReason=String(req.body.reason||'').trim();
 if(rejectionReason.length<5)return bad(res,'A clear rejection reason of at least 5 characters is required');
 patch={verification_status:'rejected',rejected_reason:rejectionReason.slice(0,500),verification_reviewed_by:req.admin.id,verification_reviewed_at:new Date().toISOString()};
 }else if(action==='suspend'){patch={admin_suspended:true,admin_previous_status:old.data.status,admin_previous_accepting_orders:old.data.is_accepting_orders,status:'closed',is_accepting_orders:false};}else if(action==='reactivate'){patch={admin_suspended:false,status:old.data.admin_previous_status||'open',is_accepting_orders:old.data.admin_previous_accepting_orders??true,admin_previous_status:null,admin_previous_accepting_orders:null};}else if(action==='reset-activation'){patch={activated_at:new Date().toISOString()};}else if(action==='cash-block'){patch={cash_orders_paused_by_admin:true};}else if(action==='cash-unblock'){patch={cash_orders_paused_by_admin:false};}else if(action==='commission'){if(req.admin.profile.role!=='super_admin')return bad(res,'Super Admin permission required',403);const b=req.body.rate_bps;if(b!==null&&(!Number.isInteger(b)||b<0||b>10000))return bad(res,'rate_bps must be 0–10000 or null');patch={commission_rate_bps_override:b};}else return bad(res,'Unknown vendor action');const u=await supabase.from('vendors').update(patch).eq('id',id).select('*').single();if(u.error)throw u.error;await audit(req,'vendor_'+action,'vendor',id,old.data,u.data,req.body.reason);res.json({success:true,vendor:u.data});}catch(e){next(e);}}
async function orders(req,res,next){try{const {page,limit,from,to}=pageArgs(req);let q=supabase.from('orders').select('*',{count:'exact'}).order('created_at',{ascending:false}).range(from,to);if(req.query.status)q=q.eq('status',req.query.status);if(req.query.vendor_id)q=q.eq('vendor_id',req.query.vendor_id);if(req.query.payment_method)q=q.eq('payment_method',req.query.payment_method);if(req.query.q){const term=String(req.query.q).slice(0,80);if(/^\d+$/.test(term))q=q.eq('id',Number(term));else q=q.ilike('student_name',`%${term}%`);}if(req.query.from)q=q.gte('created_at',req.query.from);if(req.query.to)q=q.lte('created_at',req.query.to);const {data,error,count}=await q;if(error)throw error;res.json({data,total:count,page,limit});}catch(e){next(e);}}
async function orderDetail(req,res,next){try{const x=await supabase.from('orders').select('*').eq('id',req.params.id).maybeSingle();if(x.error)throw x.error;if(!x.data)return bad(res,'Order not found',404);const [d,t]=await Promise.all([supabase.from('admin_disputes').select('*').eq('order_id',x.data.id).order('created_at',{ascending:false}),supabase.from('order_status_events').select('*').eq('order_id',x.data.id).order('created_at',{ascending:true})]);if(d.error)throw d.error;if(t.error&&t.error.code!=='42P01')throw t.error;res.json({order:x.data,disputes:d.data||[],timeline:t.data||[]});}catch(e){next(e);}}
async function orderAction(req,res,next){try{if(['cancel','refund','unflag'].includes(req.params.action)&&req.admin.profile.role!=='super_admin')return bad(res,'Super Admin permission required',403);const id=req.params.id,action=req.params.action;const old=await supabase.from('orders').select('*').eq('id',id).maybeSingle();if(old.error)throw old.error;if(!old.data)return bad(res,'Order not found',404);const reason=String(req.body?.reason||'').trim();if(['cancel','refund','flag','unflag'].includes(action)&&reason.length<5)return bad(res,'A clear reason of at least 5 characters is required for this order action');let patch={};if(action==='cancel'){if(['completed','cancelled','rejected'].includes(old.data.status))return bad(res,'This order cannot be cancelled from its current status',409);patch={status:'cancelled',cancelled_at:new Date().toISOString(),cancellation_reason:reason.slice(0,500)};}else if(action==='refund'){patch={admin_refund_reason:reason.slice(0,500),admin_refunded_at:new Date().toISOString(),admin_refunded_by:req.admin.id};}else if(action==='flag'){patch={admin_dispute_flag:true};}else if(action==='unflag'){patch={admin_dispute_flag:false};}else return bad(res,'Unknown order action');const u=await supabase.from('orders').update(patch).eq('id',id).select('*').single();if(u.error)throw u.error;await audit(req,'order_'+action,'order',id,old.data,u.data,reason);if(action==='flag'){const d=await supabase.from('admin_disputes').insert({order_id:old.data.id,opened_by:req.admin.id,notes:reason.slice(0,1000)}).select().single();if(d.error)throw d.error;}res.json({success:true,order:u.data});}catch(e){next(e);}}
async function customers(req,res,next){try{const {page,limit}=pageArgs(req);const term=String(req.query.q||'').trim().toLowerCase();let users=[],total=0,has_more=false;if(term){for(let p=1;p<=10;p++){const x=await admin.auth.admin.listUsers({page:p,perPage:1000});if(x.error)throw x.error;const batch=x.data.users||[];users.push(...batch.filter(u=>String(u.email||'').toLowerCase().includes(term)||String(u.user_metadata?.full_name||u.user_metadata?.name||'').toLowerCase().includes(term)));if(batch.length<1000)break;}total=users.length;users=users.slice((page-1)*limit,page*limit);has_more=page*limit<total;}else{const x=await admin.auth.admin.listUsers({page,perPage:limit});if(x.error)throw x.error;users=x.data.users||[];total=x.data.total||((page-1)*limit+users.length+(users.length===limit?1:0));has_more=users.length===limit;}const ids=users.map(u=>u.id);let controls=[];if(ids.length){const x=await supabase.from('customer_account_controls').select('*').in('user_id',ids);if(x.error)throw x.error;controls=x.data||[];}const map=new Map(controls.map(c=>[c.user_id,c]));const enriched=users.map(u=>({id:u.id,email:u.email,name:u.user_metadata?.full_name||u.user_metadata?.name||'',created_at:u.created_at,email_confirmed_at:u.email_confirmed_at,blocked:map.get(u.id)?.is_blocked||false,block_reason:map.get(u.id)?.reason||null}));res.json({data:enriched,total,page,limit,has_more});}catch(e){next(e);}}
async function customerOrders(req,res,next){try{const id=req.params.id;if(!/^[0-9a-f-]{36}$/i.test(id))return bad(res,'Invalid customer ID');const [x,w]=await Promise.all([supabase.from('orders').select('*').eq('customer_id',id).order('created_at',{ascending:false}).limit(100),supabase.from('customer_service_fee_waivers').select('active,granted_at,grant_reason,consumed_at,consumed_order_id,granted_by').eq('user_id',id).maybeSingle()]);if(x.error)throw x.error;if(w.error)throw w.error;res.json({data:x.data||[],service_fee_waiver:w.data||null});}catch(e){next(e);}}
async function customerServiceFeeWaiver(req,res,next){try{if(req.admin.profile.role!=='super_admin')return bad(res,'Super Admin permission required',403);const id=req.params.id;if(!/^[0-9a-f-]{36}$/i.test(id))return bad(res,'Invalid customer ID');const grant=req.body?.grant===true;const reason=String(req.body?.reason||'').trim();if(reason.length<5||reason.length>500)return bad(res,'A reason between 5 and 500 characters is required');const account=await admin.auth.admin.getUserById(id);if(account.error)throw account.error;if(!account.data?.user)return bad(res,'Customer account not found',404);const old=await supabase.from('customer_service_fee_waivers').select('*').eq('user_id',id).maybeSingle();if(old.error)throw old.error;const now=new Date().toISOString();const patch=grant?{user_id:id,active:true,granted_by:req.admin.id,granted_at:now,grant_reason:reason,consumed_at:null,consumed_order_id:null}:{user_id:id,active:false,granted_by:null,granted_at:null,grant_reason:reason,consumed_at:null,consumed_order_id:null};const saved=await supabase.rpc('admin_set_customer_next_order_service_fee_waiver',{p_customer_id:id,p_active:grant,p_admin_id:req.admin.id,p_reason:reason});if(saved.error)throw saved.error;await audit(req,grant?'customer_service_fee_waiver_grant':'customer_service_fee_waiver_reset','customer',id,old.data,saved.data,reason);res.json({success:true,service_fee_waiver:saved.data});}catch(e){next(e);}}
async function customerBlock(req,res,next){try{if(req.admin.profile.role!=='super_admin')return bad(res,'Super Admin permission required',403);const id=req.params.id,blocked=Boolean(req.body.blocked),reason=String(req.body.reason||'').slice(0,500);const old=await supabase.from('customer_account_controls').select('*').eq('user_id',id).maybeSingle();if(old.error)throw old.error;const u=await supabase.from('customer_account_controls').upsert({user_id:id,is_blocked:blocked,reason,updated_by:req.admin.id,updated_at:new Date().toISOString()}).select().single();if(u.error)throw u.error;await audit(req,blocked?'customer_block':'customer_unblock','customer',id,old.data,u.data,reason);res.json({success:true,control:u.data});}catch(e){next(e);}}
async function disputes(req,res,next){try{const {page,limit,from,to}=pageArgs(req);let q=supabase.from('admin_disputes').select('*',{count:'exact'}).order('created_at',{ascending:false}).range(from,to);if(req.query.status)q=q.eq('status',req.query.status);const x=await q;if(x.error)throw x.error;res.json({data:x.data||[],total:x.count,page,limit});}catch(e){next(e);}}
async function disputeUpdate(req,res,next){try{const id=req.params.id,old=await supabase.from('admin_disputes').select('*').eq('id',id).maybeSingle();if(old.error)throw old.error;if(!old.data)return bad(res,'Dispute not found',404);const notes=String(req.body.notes??old.data.notes).slice(0,2000),resolution=req.body.resolution;if(resolution&&!['refund','no_action'].includes(resolution))return bad(res,'resolution must be refund or no_action');const patch={notes,updated_at:new Date().toISOString()};if(req.body.status==='resolved'){if(!resolution)return bad(res,'A resolution is required');patch.status='resolved';patch.resolution=resolution;patch.resolved_by=req.admin.id;patch.resolved_at=new Date().toISOString();}else if(req.body.status==='open'){patch.status='open';patch.resolution=null;patch.resolved_by=null;patch.resolved_at=null;}const u=await supabase.from('admin_disputes').update(patch).eq('id',id).select().single();if(u.error)throw u.error;if(patch.status==='resolved'&&resolution==='refund'){const order=await supabase.from('orders').select('*').eq('id',old.data.order_id).maybeSingle();if(order.error)throw order.error;if(order.data){const refund=await supabase.from('orders').update({admin_refunded_at:new Date().toISOString(),admin_refunded_by:req.admin.id,admin_refund_reason:notes||'Refund resolution recorded in dispute'}).eq('id',old.data.order_id).select().single();if(refund.error)throw refund.error;await audit(req,'order_refund_record','order',old.data.order_id,order.data,refund.data,notes);}}await audit(req,'dispute_update','dispute',id,old.data,u.data,req.body.reason);res.json({success:true,dispute:u.data});}catch(e){next(e);}}
async function settings(req,res,next){try{const x=await supabase.from('platform_settings').select('*').order('key');if(x.error)throw x.error;res.json({data:x.data||[]});}catch(e){next(e);}}
async function updateSettings(req,res,next){try{const values=req.body.settings;if(!values||typeof values!=='object'||Array.isArray(values))return bad(res,'settings object is required');const allowed=new Set(['service_fee_rate_bps','service_fee_min_kobo','service_fee_max_kobo','first_order_fee_waived','commission_rate_bps','commission_free_days','cash_owed_cap_kobo','settlement_due_days']);for(const [k,v] of Object.entries(values)){if(!allowed.has(k))return bad(res,'Unsupported platform setting: '+k);if(k==='first_order_fee_waived'){if(typeof v!=='boolean')return bad(res,'first_order_fee_waived must be boolean');}else if(!Number.isSafeInteger(Number(v))||Number(v)<0)return bad(res,k+' must be a non-negative integer');if(['service_fee_rate_bps','commission_rate_bps'].includes(k)&&Number(v)>10000)return bad(res,k+' cannot exceed 10000 bps');if(k==='commission_free_days'&&Number(v)>3650)return bad(res,'commission_free_days cannot exceed 3650');if(k==='settlement_due_days'&&(Number(v)<1||Number(v)>365))return bad(res,'settlement_due_days must be 1–365');}const merged={};const current=await supabase.from('platform_settings').select('key,value');if(current.error)throw current.error;(current.data||[]).forEach(x=>merged[x.key]=x.value);Object.entries(values).forEach(([k,v])=>merged[k]=v);if(Number(merged.service_fee_max_kobo)<Number(merged.service_fee_min_kobo))return bad(res,'Service fee cap must be greater than or equal to its minimum');const changes=[];for(const [key,value] of Object.entries(values)){const old=await supabase.from('platform_settings').select('*').eq('key',key).maybeSingle();if(old.error)throw old.error;const u=await supabase.from('platform_settings').upsert({key,value,updated_by:req.admin.id,updated_at:new Date().toISOString()}).select().single();if(u.error)throw u.error;await audit(req,'setting_update','platform_setting',key,old.data,u.data,req.body.reason);changes.push(u.data);}res.json({success:true,data:changes});}catch(e){next(e);}}
async function settlements(req,res,next){try{const {page,limit,from,to}=pageArgs(req);let q=supabase.from('vendor_settlements').select('*',{count:'exact'}).order('period_start',{ascending:false}).range(from,to);if(req.query.vendor_id)q=q.eq('vendor_id',req.query.vendor_id);if(req.query.status)q=q.eq('status',req.query.status);const x=await q;if(x.error)throw x.error;const rows=x.data||[],ids=rows.map(r=>r.id);let receipts=[];if(ids.length){const rr=await supabase.from('vendor_settlement_receipts').select('id,settlement_id,reference,reference_date,recorded_at,notes').in('settlement_id',ids).order('recorded_at',{ascending:false});if(rr.error)throw rr.error;receipts=rr.data||[];}const byId=new Map();for(const receipt of receipts){const list=byId.get(receipt.settlement_id)||[];list.push(receipt);byId.set(receipt.settlement_id,list);}res.json({data:rows.map(row=>({...row,receipts:byId.get(row.id)||[],reference:(byId.get(row.id)||[]).map(r=>r.reference).join(', ')||null})),total:x.count,page,limit});}catch(e){next(e);}}
async function settlementRecord(req,res,next){try{if(req.admin.profile.role!=='super_admin')return bad(res,'Super Admin permission required',403);const id=Number(req.params.id);if(!Number.isSafeInteger(id)||id<=0)return bad(res,'A valid settlement ID is required');const old=await supabase.from('vendor_settlements').select('*').eq('id',id).maybeSingle();if(old.error)throw old.error;if(!old.data)return bad(res,'Settlement not found',404);const reference=String(req.body.reference||'').trim();if(reference.length<2||reference.length>120)return bad(res,'Settlement reference must be between 2 and 120 characters');const referenceDate=req.body.reference_date||new Date().toISOString();if(!Number.isFinite(Date.parse(referenceDate)))return bad(res,'A valid receipt date is required');const receipt=await supabase.from('vendor_settlement_receipts').insert({settlement_id:id,reference,reference_date:new Date(referenceDate).toISOString(),recorded_by:req.admin.id,recorded_at:new Date().toISOString(),notes:typeof req.body.notes==='string'?req.body.notes.trim().slice(0,500):null}).select().single();if(receipt.error){if(receipt.error.code==='23505')return bad(res,'This reference has already been recorded for this settlement',409);throw receipt.error;}await audit(req,'settlement_receipt_record','settlement',id,null,receipt.data,req.body.reason||reference);res.json({success:true,receipt:receipt.data});}catch(e){next(e);}}
async function exportOrders(req,res,next){try{const x=await supabase.from('orders').select('id,student_name,student_phone,vendor_id,items,status,total_price,subtotal_price,service_fee,commission_amount,payment_method,payment_status,pickup_code,created_at,completed_at').order('created_at',{ascending:false}).limit(5000);if(x.error)throw x.error;const keys=['id','student_name','student_phone','vendor_id','items','status','total_price','subtotal_price','service_fee','commission_amount','payment_method','payment_status','pickup_code','created_at','completed_at'];res.setHeader('Content-Type','text/csv');res.setHeader('Content-Disposition','attachment; filename="cravio-orders.csv"');res.send(base64Csv(x.data||[],keys));}catch(e){next(e);}}
async function exportSettlements(req,res,next){try{const x=await supabase.from('vendor_settlements').select('*').order('period_start',{ascending:false}).limit(5000);if(x.error)throw x.error;const keys=['id','vendor_id','period_start','period_end','gross_cash_collected_kobo','service_fee_due_kobo','commission_due_kobo','online_earnings_offset_kobo','cash_remitted_kobo','status','notes','created_at','settled_at'];res.setHeader('Content-Type','text/csv');res.setHeader('Content-Disposition','attachment; filename="cravio-settlements.csv"');res.send(base64Csv(x.data||[],keys));}catch(e){next(e);}}

async function adminsList(req,res,next){try{const x=await supabase.from('admin_profiles').select('*').order('created_at',{ascending:false});if(x.error)throw x.error;const users=await admin.auth.admin.listUsers({page:1,perPage:1000});if(users.error)throw users.error;const map=new Map((users.data.users||[]).map(u=>[u.id,u.email]));res.json({data:(x.data||[]).map(p=>({...p,email:map.get(p.user_id)||null}))});}catch(e){next(e);}}
async function adminUpdate(req,res,next){try{const id=req.params.id;const old=await supabase.from('admin_profiles').select('*').eq('user_id',id).maybeSingle();if(old.error)throw old.error;if(!old.data)return bad(res,'Admin profile not found',404);const role=req.body.role??old.data.role,status=req.body.status??old.data.status,full_name=String(req.body.full_name??old.data.full_name).slice(0,120);if(!['super_admin','support'].includes(role)||!['active','suspended'].includes(status))return bad(res,'Invalid role or status');if(id===req.admin.id&&status==='suspended')return bad(res,'You cannot suspend your own admin account');const u=await supabase.from('admin_profiles').update({role,status,full_name,updated_at:new Date().toISOString()}).eq('user_id',id).select().single();if(u.error)throw u.error;await audit(req,'admin_profile_update','admin_profile',id,old.data,u.data,req.body.reason);res.json({success:true,profile:u.data});}catch(e){next(e);}}

async function staffVerifications(req,res,next){
 try{
  if(req.admin.profile.role!=='super_admin')return bad(res,'Super Admin permission required',403);
  const status=String(req.query.status||'pending');
  if(!['pending','approved','rejected'].includes(status))return bad(res,'Invalid verification status');
  const {page,limit,from,to}=pageArgs(req);
  const x=await supabase.from('staff_verifications').select('user_id,full_name,campus,staff_id_number,department,document_path,status,rejection_reason,submitted_at,reviewed_at',{count:'exact'}).eq('status',status).order('submitted_at',{ascending:true}).range(from,to);
  if(x.error)throw x.error;
  res.json({data:x.data||[],total:x.count||0,page,limit});
 }catch(e){next(e);}
}

async function staffVerificationDocument(req,res,next){
 try{
  if(req.admin.profile.role!=='super_admin')return bad(res,'Super Admin permission required',403);
  const x=await supabase.from('staff_verifications').select('document_path').eq('user_id',req.params.id).maybeSingle();
  if(x.error)throw x.error;if(!x.data||!x.data.document_path)return bad(res,'Staff ID document is no longer available',404);
  const signed=await supabase.storage.from('staff-id-documents').createSignedUrl(x.data.document_path,120);
  if(signed.error)throw signed.error;
  res.json({signed_url:signed.data.signedUrl,expires_in:120});
 }catch(e){next(e);}
}

async function staffVerificationReview(req,res,next){
 try{
  if(req.admin.profile.role!=='super_admin')return bad(res,'Super Admin permission required',403);
  const id=req.params.id,status=req.body.status;
  if(!/^[0-9a-f-]{36}$/i.test(id))return bad(res,'Invalid account ID');
  if(!['approved','rejected'].includes(status))return bad(res,'Status must be approved or rejected');
  const reason=status==='rejected'?String(req.body.rejection_reason||'').trim().slice(0,500):null;
  if(status==='rejected'&&reason.length<3)return bad(res,'A rejection reason of at least 3 characters is required');
  const old=await supabase.from('staff_verifications').select('*').eq('user_id',id).maybeSingle();
  if(old.error)throw old.error;if(!old.data)return bad(res,'Staff verification not found',404);
  if(old.data.status!=='pending')return bad(res,'This verification has already been reviewed',409);
  if(status==='approved'&&!old.data.document_path)return bad(res,'The staff ID document is missing. Reject this submission and ask the staff member to resubmit.',409);
  if(status==='approved'){
   const other=await supabase.from('student_verifications').select('status').eq('user_id',id).maybeSingle();
   if(other.error)throw other.error;
   if(other.data&&['pending','approved'].includes(other.data.status))return bad(res,'Resolve the customer’s student verification before approving this staff identity.',409);
   const auth=await supabase.auth.admin.getUserById(id);
   if(auth.error||!auth.data?.user)throw auth.error||new Error('Unable to load the customer auth profile.');
   const metadata={...(auth.data.user.app_metadata||{}),account_type:'staff'};
   const saved=await supabase.auth.admin.updateUserById(id,{app_metadata:metadata});
   if(saved.error)throw saved.error;
  }
  const patch={status,rejection_reason:reason,reviewed_by:req.admin.id,reviewed_at:new Date().toISOString()};
  const updated=await supabase.from('staff_verifications').update(patch).eq('user_id',id).eq('status','pending').select().single();
  if(updated.error)throw updated.error;
  await audit(req,'staff_verification_'+status,'staff_verification',id,old.data,updated.data,reason);
  let documentDeleted=!old.data.document_path,documentCleanupPending=false;
  if(old.data.document_path){
   const removed=await supabase.storage.from('staff-id-documents').remove([old.data.document_path]);
   if(!removed.error){
    const cleared=await supabase.from('staff_verifications').update({document_path:null}).eq('user_id',id);
    if(cleared.error){documentCleanupPending=true;console.error('Staff ID path cleanup failed:',cleared.error);}
    else documentDeleted=true;
   }else{documentCleanupPending=true;console.error('Staff ID file cleanup failed:',removed.error);}
  }
  res.json({success:true,verification:updated.data,document_deleted:documentDeleted,document_cleanup_pending:documentCleanupPending});
 }catch(e){next(e);}
}

async function staffVerificationDeleteDocument(req,res,next){
 try{
  if(req.admin.profile.role!=='super_admin')return bad(res,'Super Admin permission required',403);
  const id=req.params.id;
  if(!/^[0-9a-f-]{36}$/i.test(id))return bad(res,'Invalid account ID');
  const old=await supabase.from('staff_verifications').select('document_path,status').eq('user_id',id).maybeSingle();
  if(old.error)throw old.error;if(!old.data)return bad(res,'Staff verification not found',404);
  if(old.data.status==='pending')return bad(res,'Review the pending verification before deleting its document',409);
  if(!old.data.document_path)return res.json({success:true,document_deleted:true});
  const removed=await supabase.storage.from('staff-id-documents').remove([old.data.document_path]);
  if(removed.error)throw removed.error;
  const updated=await supabase.from('staff_verifications').update({document_path:null}).eq('user_id',id).select().single();
  if(updated.error)throw updated.error;
  await audit(req,'staff_verification_document_delete','staff_verification',id,{document_path:old.data.document_path},{document_path:null},'Delete staff ID document after review');
  res.json({success:true,document_deleted:true});
 }catch(e){next(e);}
}

async function studentVerifications(req,res,next){
 try{
  if(req.admin.profile.role!=='super_admin')return bad(res,'Super Admin permission required',403);
  const status=String(req.query.status||'pending');
  if(!['pending','approved','rejected'].includes(status))return bad(res,'Invalid verification status');
  const {page,limit,from,to}=pageArgs(req);
  const x=await supabase.from('student_verifications').select('user_id,full_name,campus,matriculation_number,document_path,status,rejection_reason,submitted_at,reviewed_at',{count:'exact'}).eq('status',status).order('submitted_at',{ascending:true}).range(from,to);
  if(x.error)throw x.error;
  res.json({data:x.data||[],total:x.count||0,page,limit});
 }catch(e){next(e);}
}
async function studentVerificationDocument(req,res,next){
 try{
  if(req.admin.profile.role!=='super_admin')return bad(res,'Super Admin permission required',403);
  const x=await supabase.from('student_verifications').select('document_path').eq('user_id',req.params.id).maybeSingle();
  if(x.error)throw x.error;if(!x.data||!x.data.document_path)return bad(res,'Student ID document is no longer available',404);
  const signed=await supabase.storage.from('student-id-documents').createSignedUrl(x.data.document_path,120);
  if(signed.error)throw signed.error;
  res.json({signed_url:signed.data.signedUrl,expires_in:120});
 }catch(e){next(e);}
}
async function studentVerificationReview(req,res,next){
 try{
  if(req.admin.profile.role!=='super_admin')return bad(res,'Super Admin permission required',403);
  const id=req.params.id,status=req.body.status;
  if(!/^[0-9a-f-]{36}$/i.test(id))return bad(res,'Invalid customer ID');
  if(!['approved','rejected'].includes(status))return bad(res,'Status must be approved or rejected');
  const reason=status==='rejected'?String(req.body.rejection_reason||'').trim().slice(0,500):null;
  if(status==='rejected'&&reason.length<3)return bad(res,'A rejection reason of at least 3 characters is required');
  const old=await supabase.from('student_verifications').select('*').eq('user_id',id).maybeSingle();
  if(old.error)throw old.error;if(!old.data)return bad(res,'Student verification not found',404);
  if(old.data.status!=='pending')return bad(res,'This verification has already been reviewed',409);
  if(status==='approved'&&!old.data.document_path)return bad(res,'The student ID document is missing. Reject this submission and ask the customer to resubmit.',409);
  if(status==='approved'){
   const other=await supabase.from('staff_verifications').select('status').eq('user_id',id).maybeSingle();
   if(other.error)throw other.error;
   if(other.data&&['pending','approved'].includes(other.data.status))return bad(res,'Resolve the customer’s staff verification before approving this student identity.',409);
   const auth=await supabase.auth.admin.getUserById(id);
   if(auth.error||!auth.data?.user)throw auth.error||new Error('Unable to load the customer auth profile.');
   const metadata={...(auth.data.user.app_metadata||{}),account_type:'student'};
   const saved=await supabase.auth.admin.updateUserById(id,{app_metadata:metadata});
   if(saved.error)throw saved.error;
  }
  const patch={status,rejection_reason:reason,reviewed_by:req.admin.id,reviewed_at:new Date().toISOString()};
  const updated=await supabase.from('student_verifications').update(patch).eq('user_id',id).eq('status','pending').select().single();
  if(updated.error)throw updated.error;
  await audit(req,'student_verification_'+status,'student_verification',id,old.data,updated.data,reason);
  let documentDeleted=!old.data.document_path,documentCleanupPending=false;
  if(old.data.document_path){
   const removed=await supabase.storage.from('student-id-documents').remove([old.data.document_path]);
   if(!removed.error){
    const cleared=await supabase.from('student_verifications').update({document_path:null}).eq('user_id',id);
    if(cleared.error){documentCleanupPending=true;console.error('Student ID path cleanup failed:',cleared.error);}
    else documentDeleted=true;
   }else{documentCleanupPending=true;console.error('Student ID file cleanup failed:',removed.error);}
  }
  res.json({success:true,verification:updated.data,document_deleted:documentDeleted,document_cleanup_pending:documentCleanupPending});
 }catch(e){next(e);}
}

async function studentVerificationDeleteDocument(req,res,next){
 try{
  if(req.admin.profile.role!=='super_admin')return bad(res,'Super Admin permission required',403);
  const id=req.params.id;
  if(!/^[0-9a-f-]{36}$/i.test(id))return bad(res,'Invalid customer ID');
  const old=await supabase.from('student_verifications').select('document_path,status').eq('user_id',id).maybeSingle();
  if(old.error)throw old.error;if(!old.data)return bad(res,'Student verification not found',404);
  if(old.data.status==='pending')return bad(res,'Review the pending verification before deleting its document',409);
  if(!old.data.document_path)return res.json({success:true,document_deleted:true});
  const removed=await supabase.storage.from('student-id-documents').remove([old.data.document_path]);
  if(removed.error)throw removed.error;
  const updated=await supabase.from('student_verifications').update({document_path:null}).eq('user_id',id).select().single();
  if(updated.error)throw updated.error;
  await audit(req,'student_verification_document_delete','student_verification',id,{document_path:old.data.document_path},{document_path:null},'Delete student ID document after review');
  res.json({success:true,document_deleted:true});
 }catch(e){next(e);}
}

module.exports={staffVerifications,staffVerificationDocument,staffVerificationReview,staffVerificationDeleteDocument,studentVerifications,studentVerificationDocument,studentVerificationReview,studentVerificationDeleteDocument,adminsList,adminUpdate,vendors,vendorDetail,vendorAction,orders,orderDetail,orderAction,customers,customerOrders,customerServiceFeeWaiver,customerBlock,disputes,disputeUpdate,settings,updateSettings,settlements,settlementRecord,exportOrders,exportSettlements};