/**
 * Supabase browser client (for realtime order feed + storage uploads).
 */
import { createClient } from '@supabase/supabase-js';

const supabaseUrl = import.meta.env.VITE_SUPABASE_URL;
const supabaseAnonKey = import.meta.env.VITE_SUPABASE_ANON_KEY;

if (!supabaseUrl || !supabaseAnonKey) {
    // eslint-disable-next-line no-console
    console.warn('[supabase] missing VITE_SUPABASE_URL or VITE_SUPABASE_ANON_KEY');
}

let preferredStorage = typeof window !== 'undefined' ? window.localStorage : null;

// Read either storage so existing sessions survive a refresh after a browser
// reload, while the selected storage controls where new sessions are written.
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
    auth: { storage: authStorage, persistSession: true, autoRefreshToken: true, detectSessionInUrl: true },
});

export default supabase;
