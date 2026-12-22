/**
 * Menu controller.
 *
 * Menu items can have variants (Small/Large/etc) and an optional stock
 * quantity. When stock is tracked we expose a manual restock endpoint that
 * records the adjustment in `stock_logs`.
 */
const supabase = require('../config/supabase');
const { suggestCategory } = require('../services/categories');
const { addStock } = require('../services/stock');

// Menu API prices are always integer kobo. UI forms convert entered naira to kobo.
const isValidPriceKobo = (value) => Number.isSafeInteger(value) && value > 0 && value <= 2147483647;

const hasValidCustomizationGroups = (groups) => {
    if (groups === undefined) return true;
    if (!Array.isArray(groups) || groups.length > 12) return false;
    const groupIds = new Set();
    for (const group of groups) {
        if (!group || typeof group.id !== 'string' || !group.id.trim()
            || typeof group.name !== 'string' || !group.name.trim()
            || !['single', 'multiple'].includes(group.selection_type)
            || !Array.isArray(group.options) || group.options.length < 1 || group.options.length > 30) return false;
        if (groupIds.has(group.id)) return false;
        groupIds.add(group.id);
        const min = Number(group.min_selections ?? (group.required ? 1 : 0));
        const max = Number(group.max_selections ?? (group.selection_type === 'single' ? 1 : group.options.length));
        if (!Number.isInteger(min) || !Number.isInteger(max) || min < 0 || max < 1
            || min > max || max > group.options.length
            || (group.selection_type === 'single' && max !== 1)) return false;
        if (group.required === true && min < 1) return false;
        const optionIds = new Set();
        for (const option of group.options) {
            if (!option || typeof option.id !== 'string' || !option.id.trim()
                || typeof option.name !== 'string' || !option.name.trim()
                || !Number.isSafeInteger(option.price) || option.price < 0 || option.price > 2147483647
                || (option.max_quantity !== undefined && (!Number.isInteger(option.max_quantity) || option.max_quantity < 1 || option.max_quantity > 20))) return false;
            if (optionIds.has(option.id)) return false;
            optionIds.add(option.id);
        }
    }
    return true;
};

const hasValidVariations = (variations) => !Array.isArray(variations) || variations.every((v) =>
    v && typeof v.name === 'string' && v.name.trim().length > 0 && isValidPriceKobo(v.price)
);

/**
 * GET /api/menu
 */
async function list(req, res) {
    const { data, error } = await supabase
        .from('menu_items')
        .select('*, item_variants(*)')
        .eq('vendor_id', req.vendor.id)
        .order('id');
    if (error) return res.status(500).json({ error: error.message });
    res.json({ success: true, menu: data });
}

/**
 * GET /api/menu/:itemId
 */
async function getOne(req, res) {
    const { data, error } = await supabase
        .from('menu_items')
        .select('*, item_variants(*)')
        .eq('id', req.params.itemId)
        .eq('vendor_id', req.vendor.id)
        .single();
    if (error) return res.status(404).json({ error: 'Item not found' });
    res.json({ success: true, item: data });
}

/**
 * POST /api/menu
 * Body: { name, price, category?, available?, quantity?, low_stock_threshold?, meal_time?, image_url?, variations? }
 */
async function create(req, res) {
    const {
        name,
        price,
        category,
        available,
        quantity,
        low_stock_threshold,
        meal_time,
        image_url,
        variations,
        customization_groups,
    } = req.body;

    if (!name || typeof name !== 'string' || !name.trim()) return res.status(400).json({ error: 'Name is required.' });
    if (!isValidPriceKobo(price)) return res.status(400).json({ error: 'Price must be a positive whole-number amount in kobo.' });
    if (!hasValidVariations(variations)) return res.status(400).json({ error: 'Each variation needs a name and a positive whole-number price in kobo.' });
    if (!hasValidCustomizationGroups(customization_groups)) return res.status(400).json({ error: 'Check the meal customisation groups, selection limits and option prices.' });
    if (quantity !== undefined && quantity < 0) return res.status(400).json({ error: 'Quantity cannot be negative' });
    if (low_stock_threshold !== undefined && low_stock_threshold < 0) return res.status(400).json({ error: 'Threshold cannot be negative' });

    const suggested = await suggestCategory(req.vendor.id, name);
    const finalCategory = category && String(category).trim().toUpperCase() !== 'CREATE_NEW' ? category : suggested;

    const { data: menuItem, error } = await supabase
        .from('menu_items')
        .insert({
            vendor_id: req.vendor.id,
            name,
            price,
            category: finalCategory,
            available: available !== undefined ? available : true,
            quantity: quantity ?? null,
            low_stock_threshold: low_stock_threshold ?? 5,
            meal_time: meal_time || [],
            image_url: image_url || null,
            customization_groups: customization_groups || [],
        })
        .select()
        .single();
    if (error) return res.status(500).json({ error: error.message });

    let savedVariants = [];
    if (Array.isArray(variations) && variations.length) {
        const variantInserts = variations.map((v) => ({
            menu_item_id: menuItem.id,
            name: v.name.trim(),
            price: v.price,
            quantity: v.quantity ?? null,
            available: v.available !== false,
        }));
        const { data: variants, error: variantsError } = await supabase
            .from('item_variants')
            .insert(variantInserts)
            .select();

        if (variantsError) {
            // Avoid leaving an apparently-created item when its variations failed.
            const { error: cleanupError } = await supabase
                .from('menu_items')
                .delete()
                .eq('id', menuItem.id)
                .eq('vendor_id', req.vendor.id);

            return res.status(500).json({
                error: cleanupError
                    ? 'Could not save item variations and automatic cleanup failed. Contact support before retrying.'
                    : 'Could not save item variations. The item creation was rolled back.',
                details: variantsError.message,
                cleanup_error: cleanupError?.message,
            });
        }
        savedVariants = variants || [];
    }

    res.status(201).json({
        success: true,
        item: { ...menuItem, item_variants: savedVariants },
    });

}

/**
 * PUT /api/menu/:itemId
 */
async function update(req, res) {
    const { itemId } = req.params;
    const {
        name,
        price,
        category,
        available,
        quantity,
        low_stock_threshold,
        meal_time,
        image_url,
        variations,
        customization_groups,
    } = req.body;

    if (!hasValidVariations(variations)) return res.status(400).json({ error: 'Each variation needs a name and a positive whole-number price in kobo.' });
    if (!hasValidCustomizationGroups(customization_groups)) return res.status(400).json({ error: 'Check the meal customisation groups, selection limits and option prices.' });

    const patch = {};
    for (const [key, value] of Object.entries({
        name,
        price,
        category,
        available,
        quantity,
        low_stock_threshold,
        meal_time,
        image_url,
        customization_groups,
    })) {
        if (value === undefined) continue;
        if (key === 'price' && !isValidPriceKobo(value)) return res.status(400).json({ error: 'Price must be a positive whole-number amount in kobo.' });
        if (key === 'quantity' && value < 0) return res.status(400).json({ error: 'Quantity cannot be negative' });
        if (key === 'low_stock_threshold' && value < 0) return res.status(400).json({ error: 'Threshold cannot be negative' });
        patch[key] = key === 'category' && typeof value === 'string' && value.trim().toUpperCase() === 'CREATE_NEW' ? null : value;
    }

    const { data, error } = await supabase
        .from('menu_items')
        .update(patch)
        .eq('id', itemId)
        .eq('vendor_id', req.vendor.id)
        .select()
        .single();
    if (error) return res.status(500).json({ error: error.message });

    if (Array.isArray(variations)) {
        await supabase.from('item_variants').delete().eq('menu_item_id', itemId);
        if (variations.length) {
            const variantInserts = variations.map((v) => ({
                menu_item_id: parseInt(itemId, 10),
                name: v.name,
                price: v.price,
                quantity: v.quantity ?? null,
                available: v.available !== false,
            }));
            await supabase.from('item_variants').insert(variantInserts);
        }
    }

    res.json({ success: true, item: data });
}

/**
 * DELETE /api/menu/:itemId
 */
async function remove(req, res) {
    const { error } = await supabase
        .from('menu_items')
        .delete()
        .eq('id', req.params.itemId)
        .eq('vendor_id', req.vendor.id);
    if (error) return res.status(500).json({ error: error.message });
    res.json({ success: true });
}

/**
 * PATCH /api/menu/:itemId/availability
 * Body: { available: boolean }
 */
async function toggleAvailability(req, res) {
    const { available } = req.body;
    if (typeof available !== 'boolean') {
        return res.status(400).json({ error: 'available must be boolean' });
    }
    const { data, error } = await supabase
        .from('menu_items')
        .update({ available })
        .eq('id', req.params.itemId)
        .eq('vendor_id', req.vendor.id)
        .select()
        .single();
    if (error) return res.status(500).json({ error: error.message });
    res.json({ success: true, item: data });
}

/**
 * POST /api/menu/:itemId/restock
 * Body: { quantity: number }
 */
async function restock(req, res) {
    const { quantity } = req.body;
    if (!quantity || quantity <= 0) {
        return res.status(400).json({ error: 'quantity must be positive' });
    }
    const updated = await addStock(supabase, req.vendor.id, parseInt(req.params.itemId, 10), Number(quantity));
    if (!updated) return res.status(404).json({ error: 'Item not found' });
    res.json({ success: true, item: updated });
}

/**
 * GET /api/menu/:itemId/stock-history
 */
async function stockHistory(req, res) {
    const { data, error } = await supabase
        .from('stock_logs')
        .select('*')
        .eq('vendor_id', req.vendor.id)
        .eq('item_id', req.params.itemId)
        .order('created_at', { ascending: false })
        .limit(50);
    if (error) return res.status(500).json({ error: error.message });
    res.json({ success: true, history: data });
}

module.exports = {
    list,
    getOne,
    create,
    update,
    remove,
    toggleAvailability,
    restock,
    stockHistory,
};
