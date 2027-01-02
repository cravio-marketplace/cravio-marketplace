/**
 * SignUp page (full vendor application form).
 *
 * Vendor signup page.
 * Creates a pending vendor account.
 * Email verification is handled by Supabase.

 * contact is read from sessionStorage. If it's missing the user is bounced
 * back to /verify-otp. The vendor can verify with email OR phone, so we
 * read whichever channel they used and only show the relevant pre-filled
 * field.
 *
 * Fields:
 *   - business name (required)
 *   - verified email OR phone (read-only, pre-filled)
 *   - the OTHER contact channel (required if email was verified, we still
 *     need a phone; optional if phone was verified)
 *   - password (+ confirm)
 *   - description, address (optional)
 *   - opening hours (per-day editor)
 *   - CAC document upload (optional)
 *
 * On success → toast + navigate('/pending'). The backend has created the
 * Supabase auth user but won't let them sign in until an admin approves.
 */
import { useState } from "react";
import { Link, useNavigate } from "react-router-dom";
import { ArrowRight, Lock, Mail, Phone, Eye, EyeOff } from "lucide-react";
import toast from "react-hot-toast";

import { useAuth } from "../contexts/AuthContext";

import Button from "../components/common/Button";
import Input from "../components/common/Input";
import Textarea from "../components/common/Textarea";
import AuthShell, {
    AuthFormBody,
    AuthFormFooter,
} from "../components/auth/AuthShell";
import PasswordStrength from "../components/auth/PasswordStrength";
import CacUploader from "../components/auth/CacUploader";
import HoursEditor, {
    hoursToPayload,
} from "../components/auth/HoursEditor";

import {
    isStrongPassword,
    passwordsMatch,
    runValidators,
    minLength,
    isPhone,
} from "../utils/validators";


async function fileToBase64(file) {
    const bytes = new Uint8Array(await file.arrayBuffer());
    let binary = '';
    const chunkSize = 0x8000;
    for (let offset = 0; offset < bytes.length; offset += chunkSize) {
        binary += String.fromCharCode(...bytes.subarray(offset, offset + chunkSize));
    }
    return btoa(binary);
}

export default function SignUp() {
    const { signUp } = useAuth();
    const navigate = useNavigate();

    const [form, setForm] = useState({
        business_name: '',
        email: '',
        phone: '',
        password: '',
        confirm_password: '',
        description: '',
        address: '',
    });
    const [hours, setHours] = useState(null);
    const [cac, setCac] = useState({ file: null, fileName: null, size: null, contentType: null });
    const [evidenceMethod, setEvidenceMethod] = useState('');
    const [evidenceNote, setEvidenceNote] = useState('');
    const [errors, setErrors] = useState({});
    const [loading, setLoading] = useState(false);
    const [showPassword, setShowPassword] = useState(false);
    const [showConfirmPassword, setShowConfirmPassword] = useState(false);


    // Pre-fill the channel they verified on, and require the OTHER if it
    // was email (we need a phone number for delivery / contact).

    const set = (k) => (e) => setForm((f) => ({ ...f, [k]: e.target.value }));

    const validate = () => {
        // Build a plain { field: errorMessage | null } map. Each validator
        // returns null when the value is fine, or a string with the reason
        // when it isn't. We never put validators inside the submitted value.
        const next = {
            business_name: runValidators(form.business_name.trim(), [minLength(2)]),
            email: form.email.trim() ? null : 'Email is required',
            phone: form.phone.trim() ? null : 'Phone is required',
            password: isStrongPassword(form.password),
            confirm_password: passwordsMatch(form.password, form.confirm_password),
            verification_method: evidenceMethod ? null : 'Choose how Cravio can verify your business',
            verification_evidence: evidenceNote.trim().length >= 10 && evidenceNote.trim().length <= 500 ? null : 'Describe your evidence in 10–500 characters',
            verification_file: ['cac', 'stall_photo', 'kitchen_photo'].includes(evidenceMethod) && !cac.file ? 'Choose the selected evidence file' : null,
        };

        setErrors(next);

        // True iff every field has no error.
        return Object.values(next).every((v) => !v);
    };

    const submit = async (e) => {
        e.preventDefault();
        if (!validate()) return;

        setLoading(true);
        try {
            const fileBase64 = cac.file ? await fileToBase64(cac.file) : null;
            await signUp({
                business_name: form.business_name.trim(),
                email: form.email.trim(),
                phone: form.phone.trim(),
                password: form.password,
                description: form.description.trim() || undefined,
                address: form.address.trim() || undefined,
                opening_hours: hoursToPayload(hours),
                verification_evidence: {
                    method: evidenceMethod,
                    evidence_note: evidenceNote.trim(),
                    file_name: cac.fileName || null,
                    content_type: cac.contentType || null,
                    file_size: cac.size || null,
                    file_base64: fileBase64,
                },
            });
            
            toast.success(
                "Account created successfully. Check your email to verify your account."
            );
            
            navigate("/login", {
                replace: true,
                state: {
                    emailVerificationRequired: true,
                },
            });
        } catch (err) {
            if (err.isNetworkError) {
                toast.error(err.message);
            } else {
                const data = err.response?.data;
                if (data?.code === 'duplicate_email') {
                    setErrors((prev) => ({ ...prev, email: 'This email is already registered' }));
                } else if (data?.code === 'duplicate_phone') {
                    setErrors((prev) => ({ ...prev, phone: 'This phone number is already registered' }));
                }
                toast.error(
                    data?.error ??
                    err.message ??
                    "Unable to create your account."
                );
            }
        } finally {
            setLoading(false);
        }
    };

    return (
        <AuthShell
            title="Open your Cravio kitchen"
            subtitle="Tell us about your business to get started."
            maxWidth="max-w-md"
        >
            <form onSubmit={submit} className="flex flex-col flex-1 min-h-0">
                <AuthFormBody>
                    <Input
                        label="Business name *"
                        value={form.business_name}
                        onChange={set('business_name')}
                        error={errors.business_name}
                        required
                    />
                        <Input
                            label="Business Email *"
                            type="email"
                            value={form.email}
                            onChange={set("email")}
                            leftIcon={<Mail size={16} />}
                            error={errors.email}
                            required
                        />

                        <Input
                            label="Phone Number *"
                            type="tel"
                            value={form.phone}
                            onChange={set("phone")}
                            leftIcon={<Phone size={16} />}
                            error={errors.phone}
                            required
                        />                    

                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                        <div>
                            <Input
                                label="Password *"
                                type={showPassword ? "text" : "password"}
                                value={form.password}
                                onChange={set('password')}
                                error={errors.password}
                                hint="At least 8 characters, including one letter and one number."
                                autoComplete="new-password"
                                leftIcon={<Lock size={16} />}
                                rightIcon={
                                    <button type="button" onClick={() => setShowPassword((v) => !v)} aria-label={showPassword ? "Hide password" : "Show password"} className="text-gray-400 hover:text-gray-600">
                                        {showPassword ? <EyeOff size={16} /> : <Eye size={16} />}
                                    </button>
                                }
                                required
                            />
                            <PasswordStrength value={form.password} />
                        </div>
                        <Input
                            label="Confirm password *"
                            type={showConfirmPassword ? "text" : "password"}
                            value={form.confirm_password}
                            onChange={set('confirm_password')}
                            error={errors.confirm_password}
                            autoComplete="new-password"
                            rightIcon={
                                <button type="button" onClick={() => setShowConfirmPassword((v) => !v)} aria-label={showConfirmPassword ? "Hide password" : "Show password"} className="text-gray-400 hover:text-gray-600">
                                    {showConfirmPassword ? <EyeOff size={16} /> : <Eye size={16} />}
                                </button>
                            }
                            required
                        />
                    </div>

                    <Textarea
                        label="Description"
                        rows={2}
                        value={form.description}
                        onChange={set('description')}
                        placeholder="What makes your kitchen special?"
                    />

                    <Input
                        label="Address"
                        value={form.address}
                        onChange={set('address')}
                        placeholder="Campus / street address"
                    />

                    <div>
                        <label className="block text-sm font-medium text-gray-700 mb-1.5">
                            Opening hours
                        </label>
                        <HoursEditor value={hours} onChange={setHours} />
                    </div>

                    <div className="space-y-3 rounded-xl border border-gray-200 bg-gray-50 p-3">
                        <div>
                            <label className="mb-1 block text-sm font-semibold text-gray-800">Business verification evidence *</label>
                            <p className="mb-2 text-xs text-gray-500">CAC is optional. Small vendors can use a stall or kitchen photo, an in-person check, a live video call, or a trusted campus reference.</p>
                            <select
                                value={evidenceMethod}
                                onChange={(e) => { setEvidenceMethod(e.target.value); setCac({ file: null, fileName: null, size: null, contentType: null }); }}
                                className="w-full rounded-xl border border-gray-300 bg-white px-3 py-2.5 text-sm"
                                required
                            >
                                <option value="">Choose a verification method</option>
                                <option value="cac">CAC / business registration document</option>
                                <option value="stall_photo">Photo of your stall or shop</option>
                                <option value="kitchen_photo">Photo of your kitchen or food preparation area</option>
                                <option value="live_video">Live video verification with Cravio</option>
                                <option value="in_person">In-person campus verification</option>
                                <option value="campus_reference">Trusted campus vendor or staff reference</option>
                            </select>
                            {errors.verification_method && <p className="mt-1 text-xs text-red-500">{errors.verification_method}</p>}
                        </div>
                        {['cac', 'stall_photo', 'kitchen_photo'].includes(evidenceMethod) && (
                            <div>
                                <CacUploader
                                    value={cac}
                                    onChange={setCac}
                                    label={evidenceMethod === 'cac' ? 'Choose CAC document' : evidenceMethod === 'stall_photo' ? 'Choose stall/shop photo' : 'Choose kitchen/preparation photo'}
                                    allowPdf={evidenceMethod === 'cac'}
                                />
                                {errors.verification_file && <p className="mt-1 text-xs text-red-500">{errors.verification_file}</p>}
                            </div>
                        )}
                        <Textarea
                            label="Tell us what this evidence shows *"
                            rows={3}
                            value={evidenceNote}
                            onChange={(e) => setEvidenceNote(e.target.value)}
                            placeholder="Example: I operate the food stall beside the MIU library. The photo shows my stall and menu board."
                        />
                        {errors.verification_evidence && <p className="text-xs text-red-500">{errors.verification_evidence}</p>}
                    </div>
                </AuthFormBody>

                <AuthFormFooter>
                    <Button
                        type="submit"
                        loading={loading}
                        disabled={loading}
                        size="lg"
                        className="w-full text-base font-semibold shadow-lg shadow-brand-orange-500/30 hover:shadow-xl hover:shadow-brand-orange-500/40 hover:-translate-y-0.5 transition-all"
                    >
                        <ArrowRight size={18} /> Create my vendor account
                    </Button>

                    <p className="text-sm text-center text-gray-500 mt-3">
                        Already have an account?{' '}
                        <Link to="/login" className="text-brand-orange font-medium hover:underline">
                            Sign in
                        </Link>
                    </p>
                </AuthFormFooter>
            </form>
        </AuthShell>
    );
}