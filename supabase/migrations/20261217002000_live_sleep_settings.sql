-- Migration 11: Live Mode sleep settings (Prototype 1.1).
--
-- Synced with the account so they follow the trader to another device:
--   sleep_after       — minutes of inactivity before Muyiwa sleeps in Live Mode, or 'never'.
--   wake_sensitivity  — how readily the local wake phrase is accepted.
-- NOT stored here (on purpose): the wake-phrase model (derived from the trader's
-- voice; kept only in the browser that recorded it) and microphone/speaker
-- choices (device-specific ids). Neither grants or affects any access.

alter table public.user_preferences
  add column sleep_after text not null default '5' check (sleep_after in ('2', '5', '10', '15', 'never')),
  add column wake_sensitivity text not null default 'balanced' check (wake_sensitivity in ('strict', 'balanced', 'relaxed'));

grant update (sleep_after, wake_sensitivity) on public.user_preferences to authenticated;
