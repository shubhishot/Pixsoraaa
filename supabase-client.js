// ------------------------------------------------------------
// Single shared Supabase client.
//
// Created exactly once and reused everywhere. Only PUBLIC
// values are used (project URL + publishable key); no
// secret / service-role key is ever referenced.
// ------------------------------------------------------------

import { createClient } from '@supabase/supabase-js';
import { SUPABASE_URL, SUPABASE_PUBLISHABLE_KEY } from './supabase.config.js';

export const supabase = createClient(SUPABASE_URL, SUPABASE_PUBLISHABLE_KEY, {
    auth: {
        // Persist the session so login survives reloads/new tabs.
        persistSession: true,
        // Silently refresh the access token before it expires.
        autoRefreshToken: true,
        // Pick up sessions/tokens in URLs (e.g. email-confirm links).
        detectSessionInUrl: true,
        // Where the session is stored in the browser.
        storage: window.localStorage
    }
});
