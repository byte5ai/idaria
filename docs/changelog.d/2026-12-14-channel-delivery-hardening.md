### Fixed — a shared-bot direct message drops a card (2026-12-14)

The targeted send through a channel's shared bot now drops a `card` from the message before the
channel provider sees it, as the own-bot direct send already did (#2895): cards go to chats only,
and an untyped caller could otherwise hand an unvalidated card to the channel. CHN-19 now states
which code a throwing provider gets: the contract's own closed-set code where it has one
(`graph_error`, `source_error`, `outcome_unknown` for an admin direct send) and `channel_error`
otherwise, and that the people directory refuses any code outside its contract (#2899).
