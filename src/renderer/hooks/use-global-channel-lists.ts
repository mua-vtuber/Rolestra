import { useMemo } from 'react';

import { useChatRooms } from './use-chat-rooms';
import type { Channel } from '../../shared/channel-types';

export interface GlobalChannelLists {
  available: Channel[];
  authoritative: Channel[] | null;
  /**
   * Why the room list could not be read. While it is set `authoritative`
   * stays null, so callers must show it instead of waiting silently
   * (spec 2026-10-08 F1, QA).
   */
  loadError: Error | null;
}

/** Render loaded chat rooms immediately; validate only after the list settles. */
export function useGlobalChannelLists(): GlobalChannelLists {
  const { rooms, loading: roomsLoading, error: roomsError } = useChatRooms();

  return useMemo(() => {
    const available: Channel[] = [...(rooms ?? [])];
    const authoritative =
      rooms !== null && !roomsLoading && roomsError === null ? available : null;
    return { available, authoritative, loadError: roomsError };
  }, [rooms, roomsLoading, roomsError]);
}
