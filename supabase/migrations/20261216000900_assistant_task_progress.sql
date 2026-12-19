-- MTA migration 9: live task progress for Muyiwa turns.
--
-- A Muyiwa "task" IS a turn (migration 7): one row in assistant_turns per
-- client_turn_id. This adds its progress to that row instead of creating
-- parallel task tables:
--   stage   – the current lifecycle stage (see the check constraint)
--   seq     – increases by one with every progress event (stable ordering,
--             duplicate/out-of-order delivery is detectable by the client)
--   events  – the ordered event log: [{seq, stage, detail, lang, at}], ≤ 24
--
-- Progress events are written ONLY by the Edge Function, at the moment the
-- matching backend step actually runs (see _shared/muyiwa/progress.ts). They
-- carry codes, never names, amounts or message text; the browser maps codes to
-- fixed wording.
--
-- Every change to a turn is pushed to the owner over a PRIVATE Realtime
-- Broadcast topic `muyiwa:<user_id>`. Only that user may join it (policy on
-- realtime.messages below); clients cannot send on it. The row itself remains
-- the durable state that a reconnecting client reads.
--
-- Also: kind 'decision' (Confirm/Cancel taps get a task too), and a user may
-- have only one task in progress at a time (hint `turn_busy`).

-- ── Columns ──────────────────────────────────────────────────────────────
alter table public.assistant_turns
  add column stage  text    not null default 'received',
  add column seq    integer not null default 1,
  add column events jsonb   not null default '[]'::jsonb;

alter table public.assistant_turns
  add constraint assistant_turns_stage_check check (stage in (
    'received', 'interpreting', 'understood', 'retrieving_data', 'resolving_entities',
    'preparing_action', 'awaiting_confirmation', 'executing_action',
    'completed', 'failed', 'cancelled')),
  add constraint assistant_turns_seq_check check (seq between 1 and 1000),
  add constraint assistant_turns_events_check check (
    jsonb_typeof(events) = 'array' and jsonb_array_length(events) <= 24 and pg_column_size(events) <= 4096);

alter table public.assistant_turns drop constraint if exists assistant_turns_kind_check;
alter table public.assistant_turns
  add constraint assistant_turns_kind_check check (kind in ('voice', 'text', 'decision'));

-- Existing rows: give them a consistent final stage.
update public.assistant_turns
   set stage = case status when 'completed' then 'completed' when 'failed' then 'failed' else 'received' end,
       events = jsonb_build_array(jsonb_build_object('seq', 1, 'stage', case status when 'completed' then 'completed' when 'failed' then 'failed' else 'received' end, 'at', updated_at));

-- ── Helpers ──────────────────────────────────────────────────────────────
create or replace function private.turn_event(p_seq integer, p_stage text, p_detail text, p_lang text)
returns jsonb
language sql
volatile
set search_path = ''
as $$
  select jsonb_strip_nulls(jsonb_build_object(
    'seq', p_seq, 'stage', p_stage, 'detail', p_detail, 'lang', p_lang, 'at', clock_timestamp()))
$$;
revoke all on function private.turn_event(integer, text, text, text) from public;

create or replace function private.turn_busy(p_uid uuid, p_client_turn_id uuid)
returns boolean
language sql
stable
set search_path = ''
as $$
  select exists (
    select 1 from public.assistant_turns
     where user_id = p_uid and client_turn_id <> p_client_turn_id
       and status = 'processing' and updated_at > clock_timestamp() - interval '90 seconds')
$$;
revoke all on function private.turn_busy(uuid, uuid) from public;

-- ── claim (replaces migration 7's) ───────────────────────────────────────
create or replace function public.assistant_claim_turn(
  p_client_turn_id  uuid,
  p_conversation_id uuid,
  p_kind            text
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_uid    uuid := auth.uid();
  v_conv   public.assistant_conversations%rowtype;
  v_turn   public.assistant_turns%rowtype;
  v_state  text;
  v_recent integer;
begin
  if v_uid is null then
    raise exception 'Please sign in.' using errcode = '28000', hint = 'not_authenticated';
  end if;
  if p_client_turn_id is null or p_conversation_id is null or p_kind not in ('voice', 'text', 'decision') then
    raise exception 'Invalid turn.' using errcode = '22023', hint = 'invalid_turn';
  end if;
  select * into v_conv from public.assistant_conversations
   where id = p_conversation_id and user_id = v_uid;
  if not found or not private.is_business_member(v_conv.business_id) then
    raise exception 'Conversation not found.' using errcode = '42501', hint = 'conversation_not_found';
  end if;

  -- One task at a time per user (checked for new turns and retries; replays of
  -- a finished turn are always allowed). A turn stalled for 90 s no longer blocks.
  if not exists (select 1 from public.assistant_turns where user_id = v_uid and client_turn_id = p_client_turn_id)
     and private.turn_busy(v_uid, p_client_turn_id) then
    raise exception 'Muyiwa is still working on your last request.' using errcode = '55000', hint = 'turn_busy';
  end if;

  insert into public.assistant_turns (user_id, client_turn_id, business_id, conversation_id, kind, stage, seq, events)
  values (v_uid, p_client_turn_id, v_conv.business_id, p_conversation_id, p_kind, 'received', 1,
          jsonb_build_array(private.turn_event(1, 'received', null, null)))
  on conflict (user_id, client_turn_id) do nothing
  returning * into v_turn;

  if found then
    v_state := 'new';
  else
    select * into v_turn from public.assistant_turns
     where user_id = v_uid and client_turn_id = p_client_turn_id
     for update;
    if v_turn.conversation_id <> p_conversation_id or v_turn.kind <> p_kind then
      raise exception 'This turn belongs to a different conversation.' using errcode = '22023', hint = 'turn_mismatch';
    end if;
    if v_turn.status = 'completed' then
      v_state := 'completed';
    elsif v_turn.status = 'processing' and v_turn.updated_at > clock_timestamp() - interval '90 seconds' then
      v_state := 'processing';
    else
      if private.turn_busy(v_uid, p_client_turn_id) then
        raise exception 'Muyiwa is still working on your last request.' using errcode = '55000', hint = 'turn_busy';
      end if;
      if v_turn.attempts >= 10 then
        raise exception 'Too many attempts for this turn. Please record again.' using errcode = '22023', hint = 'turn_attempts_exceeded';
      end if;
      -- A retry starts a fresh progress log, continuing the sequence numbers.
      update public.assistant_turns
         set status = 'processing', attempts = attempts + 1, updated_at = clock_timestamp(),
             stage = 'received', seq = seq + 1,
             events = jsonb_build_array(private.turn_event(seq + 1, 'received', 'retry', null))
       where user_id = v_uid and client_turn_id = p_client_turn_id;
      v_state := 'retry';
    end if;
  end if;

  select count(*) into v_recent from public.assistant_turns
   where user_id = v_uid and kind <> 'decision' and updated_at > clock_timestamp() - interval '60 seconds';

  return jsonb_build_object(
    'state', v_state,
    'response', case when v_state = 'completed' then v_turn.response else null end,
    'recent_count', v_recent);
end;
$$;

-- ── progress ─────────────────────────────────────────────────────────────
-- Appends one event to the caller's in-flight turn. Returns the new seq, or
-- the current seq when nothing changed (same stage+detail as the last event,
-- or the log is full). Final stages are set only by assistant_complete_turn.
create or replace function public.assistant_turn_progress(
  p_client_turn_id uuid,
  p_stage          text,
  p_detail         text default null,
  p_lang           text default null
)
returns integer
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_uid  uuid := auth.uid();
  v_turn public.assistant_turns%rowtype;
  v_last jsonb;
begin
  if v_uid is null then
    raise exception 'Please sign in.' using errcode = '28000', hint = 'not_authenticated';
  end if;
  if p_stage not in ('interpreting', 'understood', 'retrieving_data', 'resolving_entities', 'preparing_action', 'executing_action')
     or (p_detail is not null and p_detail !~ '^[a-z_]{1,32}$')
     or (p_lang is not null and p_lang not in ('en', 'pcm', 'yo')) then
    raise exception 'Invalid progress event.' using errcode = '22023', hint = 'invalid_progress';
  end if;
  select * into v_turn from public.assistant_turns
   where user_id = v_uid and client_turn_id = p_client_turn_id and status = 'processing'
   for update;
  if not found then
    raise exception 'Turn is not in progress.' using errcode = '55000', hint = 'turn_not_processing';
  end if;
  v_last := v_turn.events -> -1;
  if (v_last ->> 'stage') = p_stage and (v_last ->> 'detail') is not distinct from p_detail then
    return v_turn.seq;  -- identical state: no write, no broadcast
  end if;
  if jsonb_array_length(v_turn.events) >= 23 then
    return v_turn.seq;  -- keep the last slot for the final event
  end if;
  update public.assistant_turns
     set stage = p_stage, seq = seq + 1, updated_at = clock_timestamp(),
         events = events || jsonb_build_array(private.turn_event(seq + 1, p_stage, p_detail, p_lang))
   where user_id = v_uid and client_turn_id = p_client_turn_id;
  return v_turn.seq + 1;
end;
$$;

-- ── complete (replaces migration 7's; old 3-argument calls still work) ──
drop function if exists public.assistant_complete_turn(uuid, text, jsonb);
create or replace function public.assistant_complete_turn(
  p_client_turn_id uuid,
  p_status         text,
  p_response       jsonb default null,
  p_stage          text default null,
  p_detail         text default null
)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_uid   uuid := auth.uid();
  v_stage text;
begin
  if v_uid is null then
    raise exception 'Please sign in.' using errcode = '28000', hint = 'not_authenticated';
  end if;
  if p_status not in ('completed', 'failed') then
    raise exception 'Invalid status.' using errcode = '22023', hint = 'invalid_status';
  end if;
  if p_response is not null and (jsonb_typeof(p_response) <> 'object' or pg_column_size(p_response) > 4096) then
    raise exception 'Invalid response.' using errcode = '22023', hint = 'invalid_response';
  end if;
  v_stage := coalesce(p_stage, case p_status when 'completed' then 'completed' else 'failed' end);
  -- A failed turn can only end as failed; a completed one ends in any final stage.
  if v_stage not in ('completed', 'failed', 'cancelled', 'awaiting_confirmation')
     or (p_status = 'failed' and v_stage <> 'failed')
     or (p_detail is not null and p_detail !~ '^[a-z_]{1,32}$') then
    raise exception 'Invalid final stage.' using errcode = '22023', hint = 'invalid_progress';
  end if;
  update public.assistant_turns
     set status = p_status,
         response = case when p_status = 'completed' then p_response else null end,
         stage = v_stage,
         seq = seq + 1,
         events = events || jsonb_build_array(private.turn_event(seq + 1, v_stage, p_detail, null)),
         updated_at = clock_timestamp()
   where user_id = v_uid and client_turn_id = p_client_turn_id and status = 'processing';
  if not found then
    raise exception 'Turn is not in progress.' using errcode = '55000', hint = 'turn_not_processing';
  end if;
end;
$$;

revoke all on function
  public.assistant_claim_turn(uuid, uuid, text),
  public.assistant_turn_progress(uuid, text, text, text),
  public.assistant_complete_turn(uuid, text, jsonb, text, text)
from public, anon;
grant execute on function
  public.assistant_claim_turn(uuid, uuid, text),
  public.assistant_turn_progress(uuid, text, text, text),
  public.assistant_complete_turn(uuid, text, jsonb, text, text)
to authenticated;

-- ── Realtime: push every turn change to its owner ────────────────────────
-- Payload: codes and ids only. A broadcast failure never fails the turn.
create or replace function private.broadcast_turn()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  begin
    perform realtime.send(
      jsonb_build_object(
        'client_turn_id', new.client_turn_id,
        'conversation_id', new.conversation_id,
        'kind', new.kind,
        'status', new.status,
        'stage', new.stage,
        'seq', new.seq,
        'events', new.events,
        'updated_at', new.updated_at),
      'turn',
      'muyiwa:' || new.user_id::text,
      true);
  exception when others then
    null;  -- progress is best-effort; the HTTP response remains authoritative
  end;
  return null;
end;
$$;
revoke all on function private.broadcast_turn() from public;

create trigger assistant_turns_broadcast
  after insert or update of stage, seq, status on public.assistant_turns
  for each row execute function private.broadcast_turn();

-- Only the owner may receive on `muyiwa:<their user id>`. No insert policy:
-- clients cannot send on the topic, so progress cannot be spoofed.
do $$
begin
  if to_regclass('realtime.messages') is not null then
    execute $p$
      create policy "muyiwa: owner receives own task progress" on realtime.messages
        for select to authenticated
        using (
          realtime.messages.extension = 'broadcast'
          and (select realtime.topic()) = 'muyiwa:' || (select auth.uid())::text
        )
    $p$;
  else
    raise notice 'realtime.messages not found: skipping the Realtime policy (local database without Realtime).';
  end if;
end $$;
