/**
 * EditProfileModal — edit business info, hours, logo, cover.
 */
import { useState } from 'react';
import toast from 'react-hot-toast';
import { Upload, X } from 'lucide-react';
import Modal from '../common/Modal';
import Input from '../common/Input';
import Textarea from '../common/Textarea';
import Button from '../common/Button';
import HoursEditor, { hoursToPayload, parseHoursPayload } from '../auth/HoursEditor';
import { uploadVendorAsset } from '../../api/uploads';

const FORM_ID = 'vendor-edit-profile-form';
const MAX_IMAGE_BYTES = 5 * 1024 * 1024;

export default function EditProfileModal({ vendor, onClose, onSave }) {
    const [form, setForm] = useState({
        business_name: vendor?.business_name || '',
        phone: vendor?.phone || '',
        description: vendor?.description || '',
        address: vendor?.address || '',
        opening_hours_struct: parseHoursPayload(vendor?.opening_hours) || {},
        logo_url: vendor?.logo_url || '',
        cover_url: vendor?.cover_url || '',
    });
    const [saving, setSaving] = useState(false);
    const [uploading, setUploading] = useState({ logo: false, cover: false });

    const set = (patch) => setForm((f) => ({ ...f, ...patch }));
    const isUploading = uploading.logo || uploading.cover;

    const upload = async (file, kind, input) => {
        if (!file || !vendor?.id) return;
        if (!file.type?.startsWith('image/')) {
            toast.error('Choose a valid image file.');
            if (input) input.value = '';
            return;
        }
        if (file.size > MAX_IMAGE_BYTES) {
            toast.error('Image is too large. Maximum size is 5 MB.');
            if (input) input.value = '';
            return;
        }
        setUploading((u) => ({ ...u, [kind]: true }));
        try {
            const { url } = await uploadVendorAsset(kind, file, vendor.id);
            set({ [`${kind}_url`]: url });
            toast.success(`${kind === 'logo' ? 'Logo' : 'Cover'} uploaded`);
        } catch (e) {
            toast.error(e.message || 'Upload failed');
        } finally {
            setUploading((u) => ({ ...u, [kind]: false }));
            if (input) input.value = '';
        }
    };

    const submit = async (e) => {
        e.preventDefault();
        if (isUploading) {
            toast.error('Wait for image uploads to finish.');
            return;
        }
        const businessName = form.business_name.trim();
        const phone = form.phone.trim();
        const address = form.address.trim();
        if (businessName.length < 2) return toast.error('Enter a business name with at least 2 characters.');
        if (!phone) return toast.error('Enter a contact phone number.');
        if (!address) return toast.error('Enter the business address.');
        setSaving(true);
        try {
            const payload = {
                business_name: businessName,
                phone,
                description: form.description.trim(),
                address,
                opening_hours: hoursToPayload(form.opening_hours_struct),
                logo_url: form.logo_url || null,
                cover_url: form.cover_url || null,
            };
            await onSave(payload);
        } catch (err) {
            toast.error(err?.response?.data?.error || err?.message || 'Save failed');
        } finally {
            setSaving(false);
        }
    };

    return (
        <Modal
            open
            onClose={onClose}
            title="Edit profile"
            description="Keep your public business details accurate for customers."
            size="lg"
            footer={
                <>
                    <Button variant="ghost" onClick={onClose} disabled={saving || isUploading}>Cancel</Button>
                    <Button type="submit" form={FORM_ID} loading={saving} disabled={isUploading}>
                        {isUploading ? 'Uploading images…' : 'Save changes'}
                    </Button>
                </>
            }
        >
            <form id={FORM_ID} onSubmit={submit} className="space-y-4">
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                    <AssetField kind="cover" label="Cover image" url={form.cover_url}
                        uploading={uploading.cover} onUpload={(file, input) => upload(file, 'cover', input)}
                        onClear={() => set({ cover_url: '' })} />
                    <AssetField kind="logo" label="Logo" url={form.logo_url}
                        uploading={uploading.logo} onUpload={(file, input) => upload(file, 'logo', input)}
                        onClear={() => set({ logo_url: '' })} />
                </div>
                <Input label="Business name" value={form.business_name} maxLength={100}
                    onChange={(e) => set({ business_name: e.target.value })} required />
                <Input label="Phone" type="tel" autoComplete="tel" value={form.phone} maxLength={30}
                    onChange={(e) => set({ phone: e.target.value })} required />
                <Input label="Address" value={form.address} maxLength={250}
                    onChange={(e) => set({ address: e.target.value })} required />
                <div>
                    <label className="block text-sm font-medium text-gray-700 mb-1.5">Opening hours</label>
                    <HoursEditor value={form.opening_hours_struct}
                        onChange={(v) => set({ opening_hours_struct: v })} />
                </div>
                <Textarea label="Description" rows={3} maxLength={500}
                    value={form.description} onChange={(e) => set({ description: e.target.value })} />
            </form>
        </Modal>
    );
}

function AssetField({ kind, label, url, uploading, onUpload, onClear }) {
    const aspect = kind === 'cover' ? 'aspect-[3/1]' : 'aspect-square';
    return (
        <div className="space-y-2">
            <label className="block text-sm font-medium text-gray-700">{label}</label>
            <div className={`${aspect} rounded-xl bg-gray-100 flex items-center justify-center overflow-hidden relative border border-gray-200`}>
                {url ? <img src={url} className="h-full w-full object-cover" alt={`${label} preview`} />
                    : <span className="text-xs text-gray-400">No {label.toLowerCase()}</span>}
                {url && !uploading && (
                    <button type="button" onClick={onClear} aria-label={`Remove ${label.toLowerCase()}`}
                        className="absolute top-2 right-2 h-7 w-7 rounded-full bg-white/90 text-gray-700 hover:bg-white flex items-center justify-center shadow">
                        <X size={14} />
                    </button>
                )}
            </div>
            <label className="inline-flex items-center gap-2 text-sm text-brand-orange-600 cursor-pointer hover:text-brand-orange-700">
                <Upload size={14} />
                {uploading ? `Uploading ${label.toLowerCase()}…` : `Upload ${label.toLowerCase()}`}
                <input type="file" accept="image/png,image/jpeg,image/webp,image/gif" className="sr-only"
                    disabled={uploading} onChange={(e) => onUpload(e.target.files?.[0], e.currentTarget)} />
            </label>
            <p className="text-xs text-gray-400">PNG, JPG, WEBP or GIF. Maximum 5 MB.</p>
        </div>
    );
}
