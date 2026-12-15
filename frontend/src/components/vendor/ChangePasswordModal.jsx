/**
 * ChangePasswordModal — verify current password, set a new one.
 */
import { useState } from 'react';
import toast from 'react-hot-toast';
import Modal from '../common/Modal';
import Input from '../common/Input';
import Button from '../common/Button';
import { changePassword } from '../../api/auth';

const FORM_ID = 'vendor-change-password-form';

export default function ChangePasswordModal({ onClose }) {
    const [form, setForm] = useState({ current: '', next: '', confirm: '' });
    const [saving, setSaving] = useState(false);
    const [error, setError] = useState('');

    const submit = async (e) => {
        e.preventDefault();
        setError('');
        if (!form.current) return setError('Enter your current password.');
        if (form.next.length < 8) return setError('Your new password must contain at least 8 characters.');
        if (form.next !== form.confirm) return setError('Your new passwords do not match.');
        if (form.current === form.next) return setError('Choose a password different from your current password.');

        setSaving(true);
        try {
            await changePassword({ current_password: form.current, new_password: form.next });
            toast.success('Password updated successfully.');
            onClose?.();
        } catch (e) {
            const message = e?.response?.data?.error || 'We could not update your password. Check your current password and try again.';
            setError(message);
        } finally {
            setSaving(false);
        }
    };

    return (
        <Modal
            open
            onClose={onClose}
            title="Change password"
            description="Confirm your current password before choosing a new one."
            size="sm"
            footer={
                <>
                    <Button variant="ghost" onClick={onClose} disabled={saving}>Cancel</Button>
                    <Button type="submit" form={FORM_ID} loading={saving}>Update password</Button>
                </>
            }
        >
            <form id={FORM_ID} onSubmit={submit} className="space-y-4">
                <Input type="password" label="Current password" autoComplete="current-password"
                    value={form.current} onChange={(e) => setForm({ ...form, current: e.target.value })} required />
                <Input type="password" label="New password" autoComplete="new-password"
                    value={form.next} onChange={(e) => setForm({ ...form, next: e.target.value })}
                    required minLength={8} hint="Use at least 8 characters." />
                <Input type="password" label="Confirm new password" autoComplete="new-password"
                    value={form.confirm} onChange={(e) => setForm({ ...form, confirm: e.target.value })}
                    required minLength={8} />
                {error && <p role="alert" className="rounded-lg bg-red-50 p-3 text-sm text-red-700">{error}</p>}
            </form>
        </Modal>
    );
}
