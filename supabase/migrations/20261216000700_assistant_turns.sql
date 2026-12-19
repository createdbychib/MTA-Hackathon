-- MTA migration 7: idempotent Muyiwa turns (voice and text).
--
-- One row per completed user turn, keyed by the client-generated
-- client_turn_id. A duplicate submission of a completed turn replays the stored
-- result instead of calling the model or preparing an action again.
--
-- Privacy: no audio, transcript, names or amounts are stored here. `response`
-- holds only the conversation id, the ids of the messages the turn created and
-- an optional navigation key.
--
-- Clients can READ their own turns; all writes go through the two
-- SECURITY DEFINER functions below, which check auth.uid() and ownership.

create table public.assistant_turns (
  user_id         uuid not null references auth.users (id) on delete cascade,
  client_turn_id  uuid not null,
  business_id     uuid not null references public.businesses (id) on delete restrict,
  conversation_id uuid not null references public.assistant_conversations (id) on delete cascade,
  kind            text not null check (kind in ('voice', 'text')),
  status          text not null default 'processing' check (status in ('processing', 'completed', 'failed')),
  attempts        integer not null default 1 check (attempts between 1 and 10),
  response        jsonb check (response is null or (jsonb_typeof(response) = 'object' and pg_column_size(response) <= 4096)),
  created_at      timestamptz not null default clock_timestamp(),
  updated_at      timestamptz not null default clock_timestamp(),
  primary key (user_id, client_turn_id)
);
create index assistant_turns_user_updated_idx on public.assistant_turns (user_id, updated_at desc);
create index assistant_turns_conversation_idx on public.assistant_turns (conversation_id);
create index assistant_turns_business_idx on public.assistant_turns (business_id);

revoke all on public.assistant_turns from anon, authenticated;
grant select on public.assistant_turns to authenticated;
alter table public.assistant_turns enable row level security;
create policy "assistant turns: own read" on public.assistant_turns
  for select to authenticated
  using (user_id = (select auth.uid()) and private.is_business_member(business_id));

-- ── claim ────────────────────────────────────────────────────────────────
-- Returns { state, response, recent_count }:
--   new        – first time this turn is seen; caller must process it
--   retry      – the earlier attempt failed (or stalled); caller may process it again
--   processing – another request for this turn is in flight; caller must not process
--   completed  – already done; `response` is the stored result to replay
-- recent_count = turns this user started or retried in the last 60 seconds.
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
  if p_client_turn_id is null or p_conversation_id is null or p_kind not in ('voice', 'text') then
    raise exception 'Invalid turn.' using errcode = '22023', hint = 'invalid_turn';
  end if;
  select * into v_conv from public.assistant_conversations
   where id = p_conversation_id and user_id = v_uid;
  if not found or not private.is_business_member(v_conv.business_id) then
    raise exception 'Conversation not found.' using errcode = '42501', hint = 'conversation_not_found';
  end if;

  insert into public.assistant_turns (user_id, client_turn_id, business_id, conversation_id, kind)
  values (v_uid, p_client_turn_id, v_conv.business_id, p_conversation_id, p_kind)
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
      if v_turn.attempts >= 10 then
        raise exception 'Too many attempts for this turn. Please record again.' using errcode = '22023', hint = 'turn_attempts_exceeded';
      end if;
      update public.assistant_turns
         set status = 'processing', attempts = attempts + 1, updated_at = clock_timestamp()
       where user_id = v_uid and client_turn_id = p_client_turn_id;
      v_state := 'retry';
    end if;
  end if;

  select count(*) into v_recent from public.assistant_turns
   where user_id = v_uid and updated_at > clock_timestamp() - interval '60 seconds';

  return jsonb_build_object(
    'state', v_state,
    'response', case when v_state = 'completed' then v_turn.response else null end,
    'recent_count', v_recent);
end;
$$;

-- ── complete ─────────────────────────────────────────────────────────────
-- Marks the caller's in-flight turn completed (with its result) or failed.
create or replace function public.assistant_complete_turn(
  p_client_turn_id uuid,
  p_status         text,
  p_response       jsonb default null
)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_uid uuid := auth.uid();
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
  update public.assistant_turns
     set status = p_status,
         response = case when p_status = 'completed' then p_response else null end,
         updated_at = clock_timestamp()
   where user_id = v_uid and client_turn_id = p_client_turn_id and status = 'processing';
  if not found then
    raise exception 'Turn is not in progress.' using errcode = '55000', hint = 'turn_not_processing';
  end if;
end;
$$;

revoke all on function
  public.assistant_claim_turn(uuid, uuid, text),
  public.assistant_complete_turn(uuid, text, jsonb)
from public, anon;
grant execute on function
  public.assistant_claim_turn(uuid, uuid, text),
  public.assistant_complete_turn(uuid, text, jsonb)
to authenticated;
