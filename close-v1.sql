-- Run this once the new page is live. It switches off the two functions that only the old page used.
-- Their samples stay. Someone who still has the old page open can't send any more until they reload it.
drop function if exists public.start_session(uuid, text, boolean, text);
drop function if exists public.submit_sample(uuid, text, text, text, jsonb, int, int, real, text);
