-- The one-to-one chat a channel routine was created in, as the kernel
-- recorded it for the creating turn: channel type, scope, container, chat
-- type and the channel's chat id (`TurnOrigin` without the parts that belong
-- to one message). A run of the routine carries it as its origin, so the run is the
-- same person in the same room as a chat turn there: the sender resolves
-- through the channel identity (an account link included) and the readers
-- are the chat's.
--
-- NULL for web routines (their origin is built from the account), for
-- routines that deliver to another person, for routines created in a chat
-- more than one person reads (a run has no roster of it), and for routines
-- created before this migration: those run without an origin.
ALTER TABLE routines
  ADD COLUMN IF NOT EXISTS chat_origin JSONB NULL;

-- rollback: ALTER TABLE routines DROP COLUMN IF EXISTS chat_origin;
