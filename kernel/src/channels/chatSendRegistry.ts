// Per-channel chat-send providers (#330 C3b). Same shape and
// ownership discipline as TargetedSendRegistry: one provider per channelType,
// first registrant owns it (a hijacked group-post capability would let a
// plugin speak INTO foreign chats), owner-tracked for deactivation.

import type { ChatSendProvider } from '@idaria/channel-sdk';

export class ChatSendRegistry {
  private readonly providers = new Map<string, ChatSendProvider>();
  private readonly owners = new Map<string, string>();

  constructor(
    private readonly log: (msg: string, fields?: Record<string, unknown>) => void = () => undefined,
  ) {}

  register(channelId: string, provider: ChatSendProvider): void {
    const owner = this.owners.get(provider.channelType);
    if (owner !== undefined && owner !== channelId) {
      throw new Error(
        `chat-send provider for '${provider.channelType}' already owned by channel '${owner}' (attempted: '${channelId}')`,
      );
    }
    const replaced = this.providers.has(provider.channelType);
    this.providers.set(provider.channelType, provider);
    this.owners.set(provider.channelType, channelId);
    this.log(
      `chatSendRegistry: ${replaced ? 'replaced' : 'registered'} provider for ${provider.channelType}`,
      { channelType: provider.channelType, channelId },
    );
  }

  /** Drop every provider a channel plugin registered. Idempotent. */
  unregisterChannel(channelId: string): void {
    for (const [channelType, owner] of this.owners) {
      if (owner !== channelId) continue;
      this.providers.delete(channelType);
      this.owners.delete(channelType);
      this.log(`chatSendRegistry: unregistered ${channelType} (channel ${channelId} deactivated)`);
    }
  }

  get(channelType: string): ChatSendProvider | undefined {
    return this.providers.get(channelType);
  }
}
