import { describe, expect, it } from 'vitest';
import {
  ROOM_CONTROL_REJECTIONS,
  roomControlRejectedMessage,
  roomControlRejectionOf,
} from '../room-control-types';

describe('room-control-types', () => {
  it('round-trips every rejection code through an IPC-wrapped message', () => {
    for (const code of ROOM_CONTROL_REJECTIONS) {
      const wrapped = new Error(`Error invoking remote method 'room:test': Error: ${roomControlRejectedMessage(code, 'c1')}`);
      expect(roomControlRejectionOf(wrapped)).toBe(code);
    }
  });

  it('returns null for unrelated errors', () => {
    expect(roomControlRejectionOf(new Error('Something else failed'))).toBeNull();
    expect(roomControlRejectionOf('plain string')).toBeNull();
    expect(roomControlRejectionOf(null)).toBeNull();
    expect(roomControlRejectionOf(new Error('room_control_rejected:unknown_code:c1'))).toBeNull();
  });
});
