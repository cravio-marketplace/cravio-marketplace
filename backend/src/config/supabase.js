/**
 * Supabase client configuration.
 *
 * Use the new server-only secret key for privileged database operations and
 * the publishable key for password/OTP authentication. Legacy keys remain
 * supported as fallbacks during migration, but never take precedence.
 */
const { createClient } = require('@supabase/supabase-js');

const supabaseUrl = process.env.SUPABASE_URL;
const supabaseSecretKey =
    process.env.SUPABASE_SECRET_KEY ||
    process.env.SUPABASE_SERVICE_ROLE_KEY;
const supabasePublishableKey =
    process.env.SUPABASE_PUBLISHABLE_KEY ||
    process.env.SUPABASE_ANON_KEY;

if (!supabaseUrl || !supabaseSecretKey) {
    console.warn('[supabase] Missing SUPABASE_URL or SUPABASE_SECRET_KEY.');
}
if (!supabasePublishableKey) {
    console.warn('[supabase] Missing SUPABASE_PUBLISHABLE_KEY for isolated auth operations.');
}

const authOptions = {
    auth: {
        autoRefreshToken: false,
        persistSession: false,
        detectSessionInUrl: false,
    },
};

const supabaseAdmin = createClient(supabaseUrl, supabaseSecretKey, authOptions);
const supabaseAuth = createClient(supabaseUrl, supabasePublishableKey, authOptions);

// Keep the default export compatible with existing database controllers.
module.exports = supabaseAdmin;
module.exports.adminClient = supabaseAdmin;
module.exports.authClient = supabaseAuth;
