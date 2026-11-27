// ------------------------------------------------------------
// Single bundle entry for the landing page.
//
// Auth and rooms both import the same `supabase` client, so bundling
// them together keeps exactly ONE GoTrueClient instance on the page.
// ------------------------------------------------------------

import './auth.js';
import './rooms.js';
import './randomchat.js';
import './ttt-multiplayer.js';
import './friends.js';
