/**
 * EditItemModal — create / edit a menu item.
 *
 * Image upload goes through `api/uploads.js` so the 5 MB limit, friendly
 * error messages, and folder convention live in exactly one place. The
 * modal owns the upload state (progress / failure) but the network
 * mechanics are centralised.
 *
 * On save the parent gets a payload ready for POST/PUT /api/menu.
 */
import { useState } from 'react';
import { Plus, Trash2, Upload, X, Sparkles } from 'lucide-react';
import toast from 'react-hot-toast';
import Modal from '../common/Modal';
import Input from '../common/Input';
import Select from '../common/Select';
import Button from '../common/Button';
import { uploadMenuImage } from '../../api/uploads';
import { mapError } from '../../api/client';
import { MEAL_TIME_OPTIONS } from '../../utils/constants';

export default function EditItemModal({ item, categories = [], vendorId, onClose, onSave }) {
    const [form, setForm] = useState({
        name: item?.name || '',
        price: item ? (item.price / 100).toString() : '',
        category: item?.category?.trim().toUpperCase() === 'CREATE_NEW' ? '' : (item?.category || ''),
        available: item?.available ?? true,
        quantity: item?.quantity ?? '',
        low_stock_threshold: item?.low_stock_threshold ?? 5,
        meal_time: item?.meal_time || [],
        image_url: item?.image_url || '',
        variations: item?.variations || [],
        customization_groups: (item?.customization_groups || []).map((group) => ({ ...group, options: (group.options || []).map((option) => ({ ...option, price: (Number(option.price || 0) / 100).toString() })) })),
    });
    const [loading, setLoading] = useState(false);
    const [uploading, setUploading] = useState(false);

    const set = (patch) => setForm((f) => ({ ...f, ...patch }));

    const suggestedVariations = () => {
        const text = `${form.name} ${form.category}`.toLowerCase();
        let names = ['Small', 'Medium', 'Large'];
        if (/drink|juice|water|smoothie|zobo|kunun|tea|coffee|soft drink/.test(text)) names = ['Small', 'Medium', 'Large'];
        else if (/shawarma|burger|sandwich|pizza|wrap/.test(text)) names = ['Regular', 'Large'];
        else if (/chicken|beef|fish|turkey|protein|egg/.test(text)) names = ['Chicken', 'Beef', 'Fish'];
        return names.map((name, index) => ({
            name,
            price: String(Number(form.price || 0) + (index * 300)),
            quantity: '',
            available: true,
        }));
    };

    const applySuggestedVariations = () => {
        set({ variations: suggestedVariations() });
        toast.success('Suggested options added. Review each price before saving.');
    };


    const addCustomizationGroup = () => set({ customization_groups: [...form.customization_groups, { id: crypto.randomUUID(), name: '', selection_type: 'multiple', required: false, min_selections: 0, max_selections: 1, options: [] }] });
    const updateCustomizationGroup = (index, patch) => {
        const groups = [...form.customization_groups]; groups[index] = { ...groups[index], ...patch };
        if (patch.selection_type === 'single') groups[index].max_selections = 1;
        set({ customization_groups: groups });
    };
    const removeCustomizationGroup = (index) => set({ customization_groups: form.customization_groups.filter((_, i) => i !== index) });
    const addCustomizationOption = (groupIndex) => {
        const groups = [...form.customization_groups];
        groups[groupIndex] = { ...groups[groupIndex], options: [...groups[groupIndex].options, { id: crypto.randomUUID(), name: '', price: '0', available: true, max_quantity: 1 }] };
        set({ customization_groups: groups });
    };
    const updateCustomizationOption = (groupIndex, optionIndex, patch) => {
        const groups = [...form.customization_groups], options = [...groups[groupIndex].options];
        options[optionIndex] = { ...options[optionIndex], ...patch }; groups[groupIndex] = { ...groups[groupIndex], options };
        set({ customization_groups: groups });
    };
    const removeCustomizationOption = (groupIndex, optionIndex) => {
        const groups = [...form.customization_groups];
        groups[groupIndex] = { ...groups[groupIndex], options: groups[groupIndex].options.filter((_, i) => i !== optionIndex) };
        set({ customization_groups: groups });
    };

    const toggleMeal = (id) =>
        set({
            meal_time: form.meal_time.includes(id)
                ? form.meal_time.filter((m) => m !== id)
                : [...form.meal_time, id],
        });

    const uploadImage = async (file) => {
        if (!file) return;
        setUploading(true);
        try {
            const { url } = await uploadMenuImage(file, vendorId);
            set({ image_url: url });
            toast.success('Image uploaded');
        } catch (e) {
            toast.error(e.message || 'Image upload failed');
        } finally {
            setUploading(false);
        }
    };

    const clearImage = () => set({ image_url: '' });

    const addVariation = () =>
        set({
            variations: [
                ...form.variations,
                { name: '', price: '', quantity: '', available: true, isNew: true },
            ],
        });
    const updateVariation = (idx, key, value) => {
        const v = [...form.variations];
        v[idx] = { ...v[idx], [key]: value };
        set({ variations: v });
    };
    const removeVariation = (idx) =>
        set({ variations: form.variations.filter((_, i) => i !== idx) });

    const handleSubmit = async (e) => {
        e.preventDefault();
        if (!form.name || !form.price) {
            toast.error('Name and price are required');
            return;
        }
        setLoading(true);
        try {
            // Normalize and validate customization groups before sending them.
            // Filtering blank option names can otherwise leave a group with no
            // valid options or selection limits larger than its saved options.
            const normalizedCustomizationGroups = [];
            for (const group of form.customization_groups) {
                const groupName = String(group.name || '').trim();
                const options = (group.options || []).filter((option) => String(option.name || '').trim());
                if (!groupName && options.length === 0) continue;
                if (!groupName) throw new Error('Give every meal customisation group a name.');
                if (options.length === 0) throw new Error(`Add at least one named option to the "${groupName}" group.`);

                const selectionType = group.selection_type;
                if (!['single', 'multiple'].includes(selectionType)) {
                    throw new Error(`Choose a valid selection type for "${groupName}".`);
                }
                const minSelections = group.required
                    ? Math.max(1, Number(group.min_selections || 1))
                    : Number(group.min_selections || 0);
                const maxSelections = selectionType === 'single'
                    ? 1
                    : Number(group.max_selections || options.length);
                if (!Number.isInteger(minSelections) || !Number.isInteger(maxSelections)
                    || minSelections < 0 || maxSelections < 1
                    || minSelections > maxSelections || maxSelections > options.length) {
                    throw new Error(`Check the minimum and maximum choices for "${groupName}". You have ${options.length} valid option(s).`);
                }

                const normalizedOptions = options.map((option) => {
                    const priceNaira = Number(option.price === '' || option.price == null ? 0 : option.price);
                    const priceKobo = Math.round(priceNaira * 100);
                    const maxQuantity = Number(option.max_quantity || 1);
                    if (!Number.isFinite(priceNaira) || priceNaira < 0
                        || !Number.isSafeInteger(priceKobo) || priceKobo > 2147483647) {
                        throw new Error(`Enter a valid non-negative price for "${option.name.trim()}".`);
                    }
                    if (!Number.isInteger(maxQuantity) || maxQuantity < 1 || maxQuantity > 20) {
                        throw new Error(`The maximum quantity for "${option.name.trim()}" must be between 1 and 20.`);
                    }
                    return {
                        ...option,
                        name: option.name.trim(),
                        price: priceKobo,
                        max_quantity: maxQuantity,
                        available: option.available !== false,
                    };
                });

                normalizedCustomizationGroups.push({
                    ...group,
                    id: String(group.id),
                    name: groupName,
                    selection_type: selectionType,
                    required: Boolean(group.required),
                    min_selections: minSelections,
                    max_selections: maxSelections,
                    options: normalizedOptions,
                });
            }

            const payload = {
                name: form.name,
                price: Math.round(parseFloat(form.price) * 100),
                category: form.category?.trim().toUpperCase() === 'CREATE_NEW' ? null : (form.category || null),
                available: form.available,
                quantity: form.quantity === '' ? null : parseInt(form.quantity, 10),
                low_stock_threshold: parseInt(form.low_stock_threshold, 10) || 5,
                meal_time: form.meal_time,
                image_url: form.image_url || null,
                customization_groups: normalizedCustomizationGroups,
                variations: form.variations
                    .filter((v) => v.name && v.price)
                    .map((v) => ({
                        name: v.name,
                        price: Math.round(parseFloat(v.price) * 100),
                        quantity: v.quantity === '' ? null : parseInt(v.quantity, 10),
                        available: v.available !== false,
                    })),
            };
            await onSave(payload);
            onClose?.();
        } catch (err) {
            toast.error(mapError(err));
        } finally {
            setLoading(false);
        }
    };

    return (
        <Modal
            open
            onClose={onClose}
            title={item ? 'Edit item' : 'Add a new item'}
            size="lg"
            footer={
                <>
                    <Button variant="ghost" onClick={onClose}>
                        Cancel
                    </Button>
                    <Button onClick={handleSubmit} loading={loading || uploading}>
                        {uploading ? 'Uploading image...' : 'Save item'}
                    </Button>
                </>
            }
        >
            <form onSubmit={handleSubmit} className="space-y-5">
                {/* Image uploader */}
                <div className="flex items-center gap-4">
                    <div className="h-24 w-24 rounded-xl bg-gray-100 flex items-center justify-center overflow-hidden border border-gray-200 relative">
                        {form.image_url ? (
                            <img
                                src={form.image_url}
                                alt=""
                                className="h-full w-full object-cover"
                            />
                        ) : (
                            <span className="text-xs text-gray-400">No image</span>
                        )}
                        {form.image_url && !uploading && (
                            <button
                                type="button"
                                onClick={clearImage}
                                aria-label="Remove image"
                                className="absolute top-1 right-1 h-6 w-6 rounded-full bg-white/90 text-gray-700 hover:bg-white flex items-center justify-center shadow"
                            >
                                <X size={12} />
                            </button>
                        )}
                    </div>
                    <label className="inline-flex items-center gap-2 rounded-xl border border-dashed border-gray-300 px-3 py-2 text-sm cursor-pointer hover:bg-gray-50 disabled:opacity-50">
                        <Upload size={14} />
                        {uploading ? 'Uploading…' : 'Upload image'}
                        <input
                            type="file"
                            accept="image/*"
                            className="hidden"
                            disabled={uploading}
                            onChange={(e) => uploadImage(e.target.files?.[0])}
                        />
                    </label>
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                    <Input
                        label="Name"
                        value={form.name}
                        onChange={(e) => set({ name: e.target.value })}
                        placeholder="Jollof rice"
                        required
                    />
                    <Input
                        label="Price (₦)"
                        type="number"
                        min={0.01}
                        step="0.01"
                        value={form.price}
                        onChange={(e) => set({ price: e.target.value })}
                        placeholder="1500"
                        required
                    />
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                    <Select
                        label="Category"
                        value={form.category}
                        onChange={(e) => set({ category: e.target.value })}
                        options={[
                            { value: '', label: 'Choose category' },
                            ...categories.filter((c) => c.name?.trim().toUpperCase() !== 'CREATE_NEW').map((c) => ({ value: c.name, label: c.name })),
                        ]}
                    />
                    <Input
                        label="Low-stock alert at"
                        type="number"
                        min={0}
                        value={form.low_stock_threshold}
                        onChange={(e) => set({ low_stock_threshold: e.target.value })}
                        hint="Show an orange badge when stock falls to or below this number."
                    />
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                    <Input
                        label="Stock (leave empty for unlimited)"
                        type="number"
                        min={0}
                        value={form.quantity}
                        onChange={(e) => set({ quantity: e.target.value })}
                    />
                    <Select
                        label="Available for ordering?"
                        value={String(form.available)}
                        onChange={(e) => set({ available: e.target.value === 'true' })}
                        options={[
                            { value: 'true', label: 'Available' },
                            { value: 'false', label: 'Hidden' },
                        ]}
                    />
                </div>

                <div>
                    <p className="text-sm font-medium text-gray-700 mb-2">Meal time</p>
                    <div className="flex flex-wrap gap-2">
                        {MEAL_TIME_OPTIONS.map((m) => {
                            const active = form.meal_time.includes(m.id);
                            return (
                                <button
                                    key={m.id}
                                    type="button"
                                    onClick={() => toggleMeal(m.id)}
                                    className={`rounded-xl px-3 py-1.5 text-sm flex items-center gap-1 border ${
                                        active
                                            ? 'bg-brand-orange-500 text-white border-brand-orange-500'
                                            : 'bg-white text-gray-700 border-gray-200 hover:bg-gray-50'
                                    }`}
                                >
                                    <span>{m.icon}</span> {m.label}
                                </button>
                            );
                        })}
                    </div>
                </div>

                <section className="space-y-3 rounded-2xl border border-orange-100 bg-orange-50/40 p-4">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                        <div><h3 className="text-sm font-semibold text-gray-900">Meal customisation</h3><p className="mt-1 text-xs text-gray-500">Add options specific to this meal. Extra prices are added to the base price.</p></div>
                        <Button type="button" variant="secondary" onClick={addCustomizationGroup}><Plus size={14}/> Add option group</Button>
                    </div>
                    {form.customization_groups.length === 0 && <p className="rounded-xl border border-dashed border-orange-200 bg-white p-4 text-xs text-gray-500">Examples: Proteins, Toppings, Sides, Quantity or Preparation style.</p>}
                    {form.customization_groups.map((group, groupIndex) => <div key={group.id} className="space-y-3 rounded-xl border border-gray-200 bg-white p-3">
                        <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
                            <input value={group.name} onChange={(e) => updateCustomizationGroup(groupIndex, { name: e.target.value })} placeholder="Group name (e.g. Proteins)" className="min-w-0 rounded-lg border border-gray-200 px-3 py-2 text-sm"/>
                            <select value={group.selection_type} onChange={(e) => updateCustomizationGroup(groupIndex, { selection_type: e.target.value })} className="min-w-0 rounded-lg border border-gray-200 px-3 py-2 text-sm"><option value="single">Choose one</option><option value="multiple">Choose multiple</option></select>
                        </div>
                        <div className="flex flex-wrap items-center gap-3 text-xs">
                            <label className="flex items-center gap-2"><input type="checkbox" checked={!!group.required} onChange={(e) => updateCustomizationGroup(groupIndex, { required: e.target.checked, min_selections: e.target.checked ? Math.max(1, Number(group.min_selections || 1)) : 0 })}/> Required</label>
                            <label className="flex items-center gap-2">Minimum <input type="number" min="0" max={group.options.length} value={group.min_selections} onChange={(e) => updateCustomizationGroup(groupIndex, { min_selections: Number(e.target.value) })} className="w-16 rounded-lg border border-gray-200 px-2 py-1.5"/></label>
                            {group.selection_type === 'multiple' && <label className="flex items-center gap-2">Maximum choices <input type="number" min="1" max={Math.max(1,group.options.length)} value={group.max_selections} onChange={(e) => updateCustomizationGroup(groupIndex, { max_selections: Number(e.target.value) })} className="w-16 rounded-lg border border-gray-200 px-2 py-1.5"/></label>}
                            <button type="button" onClick={() => removeCustomizationGroup(groupIndex)} className="ml-auto text-xs font-semibold text-red-500">Remove group</button>
                        </div>
                        <div className="space-y-2">
                            {group.options.map((option, optionIndex) => <div key={option.id} className="grid grid-cols-12 items-center gap-2 rounded-lg bg-gray-50 p-2">
                                <input value={option.name} onChange={(e) => updateCustomizationOption(groupIndex, optionIndex, { name: e.target.value })} placeholder="Choice (e.g. Chicken)" className="col-span-12 min-w-0 rounded-lg border border-gray-200 px-2 py-2 text-sm sm:col-span-4"/>
                                <input type="number" min="0" step="0.01" value={option.price} onChange={(e) => updateCustomizationOption(groupIndex, optionIndex, { price: e.target.value })} placeholder="Extra ₦" className="col-span-5 min-w-0 rounded-lg border border-gray-200 px-2 py-2 text-sm sm:col-span-3"/>
                                <label className="col-span-3 flex items-center gap-1 text-[10px] text-gray-600 sm:col-span-2">Max <input type="number" min="1" max="20" value={option.max_quantity || 1} onChange={(e) => updateCustomizationOption(groupIndex, optionIndex, { max_quantity: Number(e.target.value) })} className="w-10 rounded border border-gray-200 px-1 py-2"/></label>
                                <label className="col-span-2 flex items-center justify-center gap-1 text-[10px] text-gray-600 sm:col-span-2"><input type="checkbox" checked={option.available !== false} onChange={(e) => updateCustomizationOption(groupIndex, optionIndex, { available: e.target.checked })}/> Active</label>
                                <button type="button" onClick={() => removeCustomizationOption(groupIndex, optionIndex)} aria-label="Remove option" className="col-span-2 flex h-9 items-center justify-center rounded-lg text-red-500 hover:bg-red-50 sm:col-span-1"><Trash2 size={15}/></button>
                            </div>)}
                        </div>
                        <button type="button" onClick={() => addCustomizationOption(groupIndex)} className="inline-flex items-center gap-1 text-xs font-semibold text-brand-orange-600"><Plus size={13}/> Add choice</button>
                    </div>)}
                </section>

                <div>
                    <div className="flex items-center justify-between mb-2">
                        <div><p className="text-sm font-medium text-gray-700">Options / Variations</p><p className="text-xs text-gray-500">Use suggestions or customize sizes and prices.</p></div>
                        <button
                            type="button"
                            onClick={addVariation}
                            className="text-sm text-brand-orange-600 flex items-center gap-1 hover:text-brand-orange-700"
                        >
                            <Plus size={14} /> Add variation
                        </button>
                    </div>
                    {form.variations.length === 0 && (
                        <button type="button" onClick={applySuggestedVariations} className="mb-3 inline-flex items-center gap-2 rounded-lg border border-orange-200 bg-orange-50 px-3 py-2 text-sm font-medium text-orange-700 hover:bg-orange-100">
                            <Sparkles size={14} /> Suggest options for this food
                        </button>
                    )}
                    {form.variations.length > 0 && (
                        <div className="space-y-2">
                            {form.variations.map((v, idx) => (
                                <div
                                    key={idx}
                                    className="grid grid-cols-12 gap-2 items-center bg-gray-50 p-2 rounded-xl"
                                >
                                    <input
                                        value={v.name}
                                        onChange={(e) =>
                                            updateVariation(idx, 'name', e.target.value)
                                        }
                                        placeholder="Small"
                                        className="col-span-4 rounded-lg border border-gray-200 px-2 py-1.5 text-sm"
                                    />
                                    <input
                                        value={v.price}
                                        onChange={(e) =>
                                            updateVariation(idx, 'price', e.target.value)
                                        }
                                        placeholder="₦"
                                        type="number"
                                        min="0.01"
                                        step="0.01"
                                        className="col-span-3 rounded-lg border border-gray-200 px-2 py-1.5 text-sm"
                                    />
                                    <input
                                        value={v.quantity}
                                        onChange={(e) =>
                                            updateVariation(idx, 'quantity', e.target.value)
                                        }
                                        placeholder="Stock"
                                        type="number"
                                        className="col-span-3 rounded-lg border border-gray-200 px-2 py-1.5 text-sm"
                                    />
                                    <button
                                        type="button"
                                        onClick={() => removeVariation(idx)}
                                        aria-label="Remove variation"
                                        className="col-span-2 h-9 w-9 mx-auto text-red-500 hover:bg-red-50 rounded-lg flex items-center justify-center"
                                    >
                                        <Trash2 size={14} />
                                    </button>
                                </div>
                            ))}
                        </div>
                    )}
                </div>
            </form>
        </Modal>
    );
}
