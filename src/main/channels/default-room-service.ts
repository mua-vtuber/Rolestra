import type { ChatRoomService } from './chat-room-service';
import type { EnsureDefaultRoomRecord } from '../../shared/chat-room-types';
import type { AppLocale } from '../../shared/locale-types';
import type { ProviderRestoreReport } from '../providers/provider-restore';
import { tryGetLogger } from '../log/logger-accessor';
import { DEFAULT_ROOM_NAMES } from './default-room-labels';
import type { InstallMarkerRepository } from './install-marker-repository';

/**
 * Install marker saying the default chat room was made once (spec 2026-10-20
 * 4-2). Migration 042 spells the same name out for installs whose user had
 * already deleted the general channel (spec 4-4).
 */
export const DEFAULT_ROOM_PROVISIONED_MARKER = 'default_room_provisioned';

export type DefaultRoomResult = EnsureDefaultRoomRecord;

/** The registry view this service needs: every registered AI, in registry order. */
interface DefaultRoomProviderList {
  listAll(): ReadonlyArray<{ id: string }>;
}

/**
 * Makes the default chat room the first time the chat view opens with at
 * least one registered AI (spec 2026-10-20 4-2). Not called at boot: the
 * room name comes from the screen language in the request.
 */
export class DefaultRoomService {
  constructor(
    private readonly markers: InstallMarkerRepository,
    private readonly rooms: Pick<ChatRoomService, 'create'>,
    private readonly providers: DefaultRoomProviderList,
    private readonly restoreReport: ProviderRestoreReport,
  ) {}

  /**
   * Rules 1-4 of spec 4-2 in one transaction: the marker check, the room and
   * the marker are saved together or not at all. Synchronous on purpose, so
   * two requests in a row run one after the other and the second sees the
   * first one's marker. A creation failure rolls back and is rethrown, so the
   * next request tries again.
   */
  provisionIfDue(language: AppLocale): DefaultRoomResult {
    return this.markers.transaction((): DefaultRoomResult => {
      if (this.markers.hasMarker(DEFAULT_ROOM_PROVISIONED_MARKER)) return { status: 'already_provisioned' };

      const { failed } = this.restoreReport;
      if (failed.length > 0) {
        tryGetLogger()?.warn({
          component: 'default-room',
          action: 'skip-restore-incomplete',
          result: 'failure',
          metadata: { failedProviderIds: failed.map((item) => item.providerId) },
        });
        return { status: 'restore_incomplete' };
      }

      const registered = this.providers.listAll();
      if (registered.length === 0) return { status: 'no_providers' };

      const room = this.rooms.create({
        name: DEFAULT_ROOM_NAMES[language],
        participants: registered.map((provider) => ({ providerId: provider.id, personaSource: 'default' })),
        userSeat: 'player',
        progressionMode: 'manual',
        autoRoundLimit: null,
      });
      this.markers.recordMarker(DEFAULT_ROOM_PROVISIONED_MARKER, room.createdAt);
      return { status: 'created', room };
    });
  }
}
