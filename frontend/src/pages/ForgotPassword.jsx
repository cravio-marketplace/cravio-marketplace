/**
 * Vendor password recovery request.
 * Supabase sends a recovery link; the user returns to /reset-password.
 */
import { useState } from 'react';
import { Link } from 'react-router-dom';
import { Mail, ArrowLeft, CheckCircle2 } from 'lucide-react';
import toast from 'react-hot-toast';
import Button from '../components/common/Button';
import Input from '../components/common/Input';
import AuthShell from '../components/auth/AuthShell';
import { useAuth } from '../contexts/AuthContext';

export default function ForgotPassword() {
    const { requestPasswordReset } = useAuth();
    const [email, setEmail] = useState('');
    const [loading, setLoading] = useState(false);
    const [sent, setSent] = useState(false);

    const submit = async (e) => {
        e.preventDefault();
        const normalizedEmail = email.trim().toLowerCase();
        if (!normalizedEmail) return;

        setLoading(true);
        try {
            const redirectTo = `${window.location.origin}/vendor/reset-password`;
            const { error } = await requestPasswordReset(normalizedEmail, redirectTo);
            if (error) throw error;
            setSent(true);
        } catch (err) {
            toast.error(err?.message || 'Unable to send the password reset email.');
        } finally {
            setLoading(false);
        }
    };

    if (sent) {
        return (
            <AuthShell
                title="Check your email"
                subtitle="If an account exists for that address, we’ve sent a password-reset link."
            >
                <div className="space-y-5 text-center">
                    <div className="mx-auto flex h-14 w-14 items-center justify-center rounded-full bg-orange-50 text-brand-orange">
                        <CheckCircle2 size={27} />
                    </div>
                    <p className="text-sm leading-6 text-gray-600">
                        Open the newest email from Cravio and follow its password-reset link. If it does not arrive, check your spam folder.
                    </p>
                    <Button type="button" size="lg" className="w-full" onClick={() => setSent(false)}>
                        Try another email
                    </Button>
                    <Link to="/login" className="block text-sm font-medium text-brand-orange hover:underline">
                        Back to sign in
                    </Link>
                </div>
            </AuthShell>
        );
    }

    return (
        <AuthShell
            title="Reset your password"
            subtitle="Enter the email tied to your vendor account."
        >
            <div className="mb-6">
                <Link
                    to="/login"
                    className="inline-flex items-center gap-2 text-sm font-medium text-gray-600 hover:text-brand-orange"
                >
                    <ArrowLeft size={16} />
                    Back to Sign In
                </Link>
            </div>

            <form onSubmit={submit} className="space-y-4">
                <Input
                    type="email"
                    label="Email"
                    placeholder="you@business.com"
                    value={email}
                    onChange={(e) => setEmail(e.target.value)}
                    leftIcon={<Mail size={16} />}
                    autoComplete="email"
                    required
                />
                <Button type="submit" size="lg" loading={loading} className="w-full">
                    Send reset link
                </Button>
                <p className="text-sm text-center text-gray-500">
                    Remembered it?{' '}
                    <Link to="/login" className="text-brand-orange font-medium hover:underline">
                        Back to sign in
                    </Link>
                </p>
            </form>
        </AuthShell>
    );
}
