/**
 * Vendor Supabase browser client.
 *
 * The vendor portal uses a dedicated storage key so a customer session on
 * the same Cravio origin cannot overwrite the vendor portal's session.
 */
import { createClient } from '@supabase/supabase-js';

const supabaseUrl = import.meta.env.VITE_SUPABASE_URL;
const supabaseAnonKey = import.meta.env.VITE_SUPABASE_ANON_KEY;

if (!supabaseUrl || !supabaseAnonKey) {
    // eslint-disable-next-line no-console
    console.warn('[supabase] missing VITE_SUPABASE_URL or VITE_SUPABASE_ANON_KEY');
}

const VENDOR_AUTH_STORAGE_KEY = 'cravio-vendor-auth-token';
let preferredStorage = typeof window !== 'undefined' ? window.localStorage : null;

export function getStoredItem(key) {
    if (typeof window === 'undefined') return null;
    return window.localStorage.getItem(key) ?? window.sessionStorage.getItem(key);
}

export function setStoredItem(key, value) {
    if (typeof window === 'undefined') return;
    const target = window.localStorage.getItem(key) !== null
        ? window.localStorage
        : window.sessionStorage.getItem(key) !== null
            ? window.sessionStorage
            : preferredStorage || window.sessionStorage;
    window.localStorage.removeItem(key);
    window.sessionStorage.removeItem(key);
    target.setItem(key, value);
}

export function removeStoredItem(key) {
    if (typeof window === 'undefined') return;
    window.localStorage.removeItem(key);
    window.sessionStorage.removeItem(key);
}

export function setRememberMe(remember) {
    if (typeof window !== 'undefined') {
        preferredStorage = remember ? window.localStorage : window.sessionStorage;
    }
}

const authStorage = {
    getItem(key) {
        if (typeof window === 'undefined') return null;
        return window.localStorage.getItem(key) ?? window.sessionStorage.getItem(key);
    },
    setItem(key, value) {
        if (typeof window === 'undefined') return;
        const target = window.localStorage.getItem(key) !== null
            ? window.localStorage
            : window.sessionStorage.getItem(key) !== null
                ? window.sessionStorage
                : preferredStorage || window.sessionStorage;
        window.localStorage.removeItem(key);
        window.sessionStorage.removeItem(key);
        target.setItem(key, value);
    },
    removeItem(key) {
        if (typeof window === 'undefined') return;
        window.localStorage.removeItem(key);
        window.sessionStorage.removeItem(key);
    },
};

const supabase = createClient(supabaseUrl, supabaseAnonKey, {
    auth: {
        storage: authStorage,
        storageKey: VENDOR_AUTH_STORAGE_KEY,
        persistSession: true,
        autoRefreshToken: true,
        detectSessionInUrl: true,
    },
});

export default supabase;
