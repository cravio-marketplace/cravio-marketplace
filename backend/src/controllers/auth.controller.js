/**
 * Auth controller — login and signup.
 *
 * Database reads/writes use the isolated service-role client. Password
 * authentication uses a separate client so concurrent logins cannot replace
 * the service-role token used by database operations.
 */
const supabase = require('../config/supabase');
const supabaseAuth = supabase.authClient;
const { randomUUID } = require('crypto');
const { sendAdminNotification } = require('../services/notifications');
const { scoreVendorSignup, flagIfSuspicious } = require('../services/risk');
const { toE164 } = require('../services/phone');

const MIN_PASSWORD_LENGTH = 8;

async function login(req, res) {
    const { email, password } = req.body || {};
    if (!email || !password) {
        return res.status(400).json({ error: 'Email and password required' });
    }

    const { data, error } = await supabaseAuth.auth.signInWithPassword({ email, password });
    if (error) {
        if (/invalid login credentials/i.test(error.message || '')) {
            return res.status(401).json({
                error: 'Incorrect email or password.',
                code: 'INVALID_CREDENTIALS',
            });
        }
        console.error('[LOGIN] Supabase authentication failed:', error.message);
        return res.status(401).json({ error: 'Unable to sign in. Please try again.', code: 'LOGIN_FAILED' });
    }

    if (!data?.user?.email_confirmed_at) {
        return res.status(403).json({
            error: 'Please verify your email before logging in.',
            code: 'EMAIL_NOT_VERIFIED',
        });
    }

    // A vendor profile may predate the Auth account or share an Auth
    // identity with a student/staff account. Resolve by the explicit link,
    // while retaining id=auth.uid() compatibility for existing vendors.
    const { data: vendor, error: vendorError } = await supabase
        .from('vendors')
        .select('*')
        .or(`id.eq.${data.user.id},auth_user_id.eq.${data.user.id}`)
        .maybeSingle();

    if (vendorError || !vendor) {
        console.error('[LOGIN] Vendor profile lookup failed:', vendorError?.message || 'No vendor row');
        return res.status(403).json({ error: 'Not a registered vendor' });
    }

    if (vendor.admin_suspended === true) {
        return res.status(403).json({
            error: 'This vendor account has been suspended. Please contact Cravio support.',
            code: 'VENDOR_SUSPENDED',
            verification_status: vendor.verification_status,
        });
    }

    if (vendor.verification_status === 'pending') {
        return res.status(403).json({
            error: 'Your account is pending verification. Please check your email.',
            verification_status: 'pending',
        });
    }
    if (vendor.verification_status === 'rejected') {
        return res.status(403).json({
            error: `Account rejected: ${vendor.rejected_reason || 'Please contact support'}`,
            verification_status: 'rejected',
            rejected_reason: vendor.rejected_reason || null,
        });
    }
    // Keep login consistent with verifyVendor middleware and the accepted
    // status used by the vendor policies.
    if (vendor.verification_status !== 'accepted') {
        return res.status(403).json({
            error: 'Your account has not been approved yet.',
            verification_status: vendor.verification_status || 'pending',
        });
    }

    return res.json({
        success: true,
        token: data.session.access_token,
        refresh_token: data.session.refresh_token,
        vendor,
    });
}

async function signup(req, res) {
    const {
        email,
        password,
        business_name,
        phone,
        description,
        address,
        opening_hours,
        verification_evidence,
    } = req.body || {};

    if (!email || !password || !business_name || !phone) {
        return res.status(400).json({
            error: 'Email, password, business name, and phone are required',
        });
    }
    if (typeof password !== 'string' || password.length < MIN_PASSWORD_LENGTH) {
        return res.status(400).json({
            error: `Password must be at least ${MIN_PASSWORD_LENGTH} characters`,
        });
    }

    const methods = ['cac', 'stall_photo', 'kitchen_photo', 'live_video', 'in_person', 'campus_reference'];
    const method = String(verification_evidence?.method || '').trim();
    const note = String(verification_evidence?.evidence_note || '').trim();
    const fileRequired = ['cac', 'stall_photo', 'kitchen_photo'].includes(method);
    const fileName = typeof verification_evidence?.file_name === 'string'
        ? verification_evidence.file_name.trim().slice(0, 180)
        : '';
    const contentType = String(verification_evidence?.content_type || '').trim().toLowerCase();
    const fileSize = Number(verification_evidence?.file_size);
    const fileBase64 = typeof verification_evidence?.file_base64 === 'string'
        ? verification_evidence.file_base64
        : '';
    const allowedTypes = method === 'cac'
        ? ['application/pdf', 'image/jpeg', 'image/png']
        : ['image/jpeg', 'image/png'];

    if (!methods.includes(method) || note.length < 10 || note.length > 500) {
        return res.status(400).json({ error: 'Choose a valid verification method and provide an evidence note of 10–500 characters.' });
    }

    let evidenceBuffer = null;
    if (fileRequired) {
        if (!fileName || !allowedTypes.includes(contentType) || !Number.isSafeInteger(fileSize) || fileSize < 1 || fileSize > 5 * 1024 * 1024 || !fileBase64 || fileBase64.length > 7 * 1024 * 1024 || !/^[A-Za-z0-9+/]+={0,2}$/.test(fileBase64)) {
            return res.status(400).json({ error: 'Upload a valid PDF, JPG, or PNG evidence file no larger than 5 MB.' });
        }
        evidenceBuffer = Buffer.from(fileBase64, 'base64');
        if (evidenceBuffer.length !== fileSize) {
            return res.status(400).json({ error: 'The verification file could not be validated. Please choose it again.' });
        }
        const isPdf = contentType === 'application/pdf' && evidenceBuffer.subarray(0, 5).toString() === '%PDF-';
        const isJpeg = contentType === 'image/jpeg' && evidenceBuffer[0] === 0xff && evidenceBuffer[1] === 0xd8 && evidenceBuffer[2] === 0xff;
        const isPng = contentType === 'image/png' && evidenceBuffer.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]));
        if (!isPdf && !isJpeg && !isPng) {
            return res.status(400).json({ error: 'The selected file does not match its file type.' });
        }
    }

    try {
        const normalizedEmail = String(email).trim().toLowerCase();
        const phoneE164 = toE164(phone);

        const { data: existingEmail, error: emailLookupError } = await supabase
            .from('vendors')
            .select('id')
            .ilike('email', normalizedEmail)
            .maybeSingle();
        if (emailLookupError) {
            console.error('[SIGNUP] Email duplicate check failed:', emailLookupError);
            return res.status(500).json({ error: 'Unable to validate signup details. Please try again.' });
        }
        if (existingEmail) {
            return res.status(409).json({
                error: 'An account with that email already exists',
                code: 'duplicate_email',
            });
        }

        const { data: existingPhone, error: phoneLookupError } = await supabase
            .from('vendors')
            .select('id')
            .eq('phone', phoneE164 || phone)
            .maybeSingle();
        if (phoneLookupError) {
            console.error('[SIGNUP] Phone duplicate check failed:', phoneLookupError);
            return res.status(500).json({ error: 'Unable to validate signup details. Please try again.' });
        }
        if (existingPhone) {
            return res.status(409).json({
                error: 'An account with that phone number already exists',
                code: 'duplicate_phone',
            });
        }

        // Use the public Auth sign-up flow so Supabase actually sends the
        // confirmation email. Admin createUser only creates an unconfirmed
        // user; it does not send a confirmation message.
        const vendorFrontendUrl = (process.env.VENDOR_FRONTEND_URL || 'https://cravio-main-marketplace.vercel.app/vendor').replace(/\/+$/, '');
        const { data: authData, error: authError } = await supabaseAuth.auth.signUp({
            email: normalizedEmail,
            password,
            options: {
                emailRedirectTo: `${vendorFrontendUrl}/email-confirmed`,
                data: { role: 'vendor' },
            },
        });

        if (authError) {
            if (/already registered|already exists/i.test(authError.message || '')) {
                return res.status(409).json({
                    error: 'An account with that email already exists. Sign in or request a new confirmation email.',
                    code: 'duplicate_email',
                });
            }
            console.error('[SIGNUP] Auth user creation failed:', authError);
            return res.status(502).json({
                error: 'Cravio could not send the account confirmation. Please try again shortly.',
                code: 'AUTH_SIGNUP_FAILED',
            });
        }

        // Supabase may return a synthetic user with no identities for an
        // address that already exists when email-enumeration protection is on.
        // Never create a vendor row or delete an existing account in that case.
        if (!authData?.user?.id || (Array.isArray(authData.user.identities) && authData.user.identities.length === 0)) {
            return res.status(409).json({
                error: 'An account with that email already exists. Sign in or request a new confirmation email.',
                code: 'duplicate_email',
            });
        }

        const authUserId = authData.user.id;
        let evidenceStoragePath = null;
        let evidencePublicUrl = null;
        if (evidenceBuffer) {
            const extension = contentType === 'application/pdf' ? 'pdf' : contentType === 'image/jpeg' ? 'jpg' : 'png';
            evidenceStoragePath = `pending/${authUserId}/${randomUUID()}.${extension}`;
            const { error: uploadError } = await supabase.storage.from('cac-documents').upload(
                evidenceStoragePath,
                evidenceBuffer,
                { contentType, cacheControl: '3600', upsert: false }
            );
            if (uploadError) {
                console.error('[SIGNUP] Private verification evidence upload failed:', uploadError.message);
                await supabase.auth.admin.deleteUser(authUserId);
                return res.status(500).json({ error: 'Could not securely store your verification evidence. Please try again.' });
            }
            evidencePublicUrl = supabase.storage.from('cac-documents').getPublicUrl(evidenceStoragePath).data.publicUrl;
        }

        const { data: vendor, error: vendorError } = await supabase
            .from('vendors')
            .insert({
                id: authUserId,
                auth_user_id: authUserId,
                email: normalizedEmail,
                phone: phoneE164 || phone,
                business_name: String(business_name).trim(),
                description: description || null,
                address: address || null,
                opening_hours: opening_hours || null,
                cac_document_url: method === 'cac' ? evidencePublicUrl : null,
                verification_status: 'pending',
                is_accepting_orders: false,
            })
            .select()
            .single();

        if (vendorError) {
            console.error('[SIGNUP] Vendor insert failed:', {
                message: vendorError.message,
                code: vendorError.code,
                details: vendorError.details,
                hint: vendorError.hint,
            });

            if (evidenceStoragePath) await supabase.storage.from('cac-documents').remove([evidenceStoragePath]);
            const { error: cleanupError } = await supabase.auth.admin.deleteUser(authUserId);
            if (cleanupError) {
                console.error('[SIGNUP] Failed to clean up orphan Auth user:', cleanupError.message);
            }

            return res.status(500).json({
                error: 'Could not create vendor profile. Please try again or contact support.',
                code: vendorError.code || 'VENDOR_PROFILE_INSERT_FAILED',
            });
        }

        // Evidence files are uploaded by this trusted service-role controller,
        // never directly by an unauthenticated browser. The bucket stays private.
        const { error: evidenceError } = await supabase.from('vendor_verification_evidence').insert({
            vendor_id: authUserId,
            evidence_method: method,
            evidence_note: note,
            storage_path: evidenceStoragePath,
            file_name: fileRequired ? fileName : null,
        });
        if (evidenceError) {
            console.error('[SIGNUP] Vendor evidence save failed:', evidenceError.message);
            await supabase.from('vendors').delete().eq('id', authUserId);
            if (evidenceStoragePath) await supabase.storage.from('cac-documents').remove([evidenceStoragePath]);
            await supabase.auth.admin.deleteUser(authUserId);
            return res.status(500).json({ error: 'Could not save your verification evidence. Please try again.' });
        }

        // Score both contact channels; phone-only scoring previously ignored email risk.
        // Risk is advisory and never auto-rejects an application.
        const risk = scoreVendorSignup({ email: normalizedEmail, phone: phoneE164 || phone });

        try {
            await flagIfSuspicious({ vendorId: vendor.id, risk });
        } catch (riskError) {
            console.error('[SIGNUP] Risk flag persistence failed:', riskError.message);
        }

        // Notification delivery is deliberately non-blocking for signup.
        Promise.resolve(sendAdminNotification({
            subject: 'New Vendor Registration',
            body:
                `Business: ${business_name}\n` +
                `Email: ${normalizedEmail}\n` +
                `Phone: ${phone}\n` +
                `Description: ${description || 'N/A'}\n` +
                `CAC: ${method === 'cac' ? (evidencePublicUrl || 'upload unavailable') : 'not provided'}`,
            vendor,
        })).catch((notificationError) => {
            console.error('[SIGNUP] Admin notification failed:', notificationError.message);
        });

        return res.status(201).json({
            success: true,
            message: 'Account created successfully. Please verify your email before signing in.',
            verificationRequired: true,
            approvalStatus: 'pending',
            risk: {
                score: risk.score,
                is_suspicious: risk.is_suspicious,
            },
        });
    } catch (error) {
        console.error('[SIGNUP] Unexpected error:', error);
        return res.status(500).json({
            error: 'Signup failed unexpectedly. Please try again.',
            code: 'SIGNUP_UNEXPECTED_ERROR',
        });
    }
}


async function resendConfirmation(req, res) {
    const email = String(req.body?.email || '').trim().toLowerCase();
    if (!email) return res.status(400).json({ error: 'Email is required.' });

    const vendorFrontendUrl = (process.env.VENDOR_FRONTEND_URL || 'https://cravio-main-marketplace.vercel.app/vendor').replace(/\/+$/, '');
    const { error } = await supabaseAuth.auth.resend({
        type: 'signup',
        email,
        options: { emailRedirectTo: `${vendorFrontendUrl}/email-confirmed` },
    });

    if (error) {
        console.error('[AUTH] Vendor confirmation resend failed:', error.message);
        return res.status(502).json({
            error: 'We could not send a confirmation email right now. Check the address and try again later.',
            code: 'CONFIRMATION_EMAIL_FAILED',
        });
    }

    return res.json({
        success: true,
        message: 'If this account needs confirmation, a fresh email has been requested. Check your inbox and spam folder.',
    });
}

module.exports = { login, signup, resendConfirmation };
