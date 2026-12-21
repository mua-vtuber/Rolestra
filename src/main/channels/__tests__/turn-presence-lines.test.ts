import { afterEach, describe, expect, it } from 'vitest';
import {
  CHAT_NARRATION_CODE,
  CHAT_ROUND_ADVANCED_CODE,
  CHAT_SEAT_CHANGED_CODE,
} from '../../../shared/message-types';
import { USER_SEAT_HOLDER } from '../../../shared/room-seat-types';
import {
  ADVANCE_ROUND_LINE,
  NARRATION_ROUND_LINE,
  NARRATION_RULE_LINE,
  PLAYER_WHISPER_SENTENCE,
  SEAT_JOINED_LINE,
  SEAT_LEFT_LINE,
  SPECTATOR_VOTE_PROPOSAL_LINE,
  SPECTATOR_WHISPER_SENTENCE,
  VOTE_PROPOSAL_LINE,
  roomOutputPersona,
  roomTurnHint,
  turnPresenceLines,
  userNameHintLine,
} from '../chat-model-text';
import {
  createChatRuntime,
  hintOf,
  modelFacingText,
  privateReply,
  publicReply,
  whisperTo,
  type ChatRuntime,
} from './chat-runtime-harness';

let runtime: ChatRuntime | null = null;
afterEach(() => {
  runtime?.close();
  runtime = null;
});

describe('seat-aware presence lines and room prompts (spec 2026-12-10 §4-3, §5-4, §5-5)', () => {
  it('lists no user alias, name line or "user"/"human" word for a spectator', async () => {
    const rt = runtime = createChatRuntime({ api: ['alice', 'bob'] });
    const room = rt.createRoom('Spectator Room', ['alice', 'bob']);
    rt.setUserNickname('Mina');
    rt.seats.writeSeat(room.id, USER_SEAT_HOLDER, 'spectator');

    const nar = rt.messages.append({
      channelId: room.id, meetingId: null, authorId: 'system', authorKind: 'system', role: 'system',
      content: CHAT_NARRATION_CODE, meta: { chatNarration: { text: 'Two travelers meet.' } },
    });
    rt.script('alice', publicReply('Greetings!'));
    rt.script('bob', publicReply('Well met.'));
    await rt.startRound(room, nar, 'narration');

    const aliceCall = rt.callsFor('alice')[0]!;
    const fullText = modelFacingText(aliceCall);
    expect(fullText).not.toMatch(/\buser\b/i);
    expect(fullText).not.toMatch(/\bhuman\b/i);
    expect(fullText).not.toContain('Mina');
    expect(hintOf(aliceCall)).toContain(SPECTATOR_WHISPER_SENTENCE);
    expect(hintOf(aliceCall)).toContain(SPECTATOR_VOTE_PROPOSAL_LINE);
    expect(hintOf(aliceCall)).toContain(NARRATION_RULE_LINE);
    expect(hintOf(aliceCall)).toContain(NARRATION_ROUND_LINE);
  });

  it('gives a player room the same whisper sentence and user name line on all three turn kinds', async () => {
    const rt = runtime = createChatRuntime({ api: ['alice', 'bob'] });
    const room = rt.createRoom('Player Room', ['alice', 'bob']);
    rt.setUserNickname('Mina');

    // 1. Regular turn + 2. AI whisper reply turn
    rt.script('alice', whisperTo('bob', 'psst'), privateReply(null));
    rt.script('bob', privateReply('got it'), publicReply('done'));
    await rt.sendUser(room, 'hello');

    // 3. User whisper reply turn
    rt.script('alice', privateReply('hi Mina'));
    await rt.sendWhisper(room, 'alice', 'secret');

    const expectedLines = [userNameHintLine('Mina'), PLAYER_WHISPER_SENTENCE];
    expect(turnPresenceLines('player', 'Mina')).toEqual(expectedLines);
    expect(turnPresenceLines('spectator', 'Mina')).toEqual([SPECTATOR_WHISPER_SENTENCE]);

    const regularHint = hintOf(rt.callsFor('alice')[0])!;
    const aiReplyHint = hintOf(rt.callsFor('bob')[0])!;
    const userReplyHint = hintOf(rt.callsFor('alice').at(-1))!;
    for (const hint of [regularHint, aiReplyHint, userReplyHint]) {
      expect(hint).toContain(userNameHintLine('Mina'));
      expect(hint).toContain(PLAYER_WHISPER_SENTENCE);
    }
  });

  it('keeps the player vote proposal line unchanged and switches it for spectator', () => {
    const playerHint = roomTurnHint('player', [{ id: 'a', name: 'Alice' }]);
    const spectatorHint = roomTurnHint('spectator', [{ id: 'a', name: 'Alice' }]);
    expect(playerHint).toContain(VOTE_PROPOSAL_LINE);
    expect(spectatorHint).toContain(SPECTATOR_VOTE_PROPOSAL_LINE);
    expect(spectatorHint).not.toMatch(/\buser\b/i);
  });

  it('roomOutputPersona has no user sentence', () => {
    const persona = roomOutputPersona('Base persona');
    expect(persona).not.toMatch(/\buser\b/i);
    expect(persona).not.toMatch(/\bhuman\b/i);
    expect(persona).toContain('Never repeat private content in a public message.');
  });

  it('adds the narration rule line to roomTurnHint for both seats', () => {
    expect(roomTurnHint('player', [])).toContain(NARRATION_RULE_LINE);
    expect(roomTurnHint('spectator', [])).toContain(NARRATION_RULE_LINE);
  });

  it('adds ADVANCE_ROUND_LINE and NARRATION_ROUND_LINE by source kind', () => {
    expect(roomTurnHint('spectator', [], 'advance')).toContain(ADVANCE_ROUND_LINE);
    expect(roomTurnHint('spectator', [], 'narration')).toContain(NARRATION_ROUND_LINE);
    expect(roomTurnHint('player', [], 'message')).not.toContain(ADVANCE_ROUND_LINE);
    expect(roomTurnHint('player', [], 'message')).not.toContain(NARRATION_ROUND_LINE);
  });

  it('keeps the CLI session fingerprint when the seat changes or a narration row appears', async () => {
    const rt = runtime = createChatRuntime({ cli: ['bob'] });
    const room = rt.createRoom('CLI Seat Switch', ['bob']);
    rt.script('bob', publicReply('first'), publicReply('second'));

    await rt.sendUser(room, 'hi');
    const firstSession = rt.callsFor('bob')[0]!;
    expect(firstSession.resumed).toBeNull();

    // Switch seat and add narration + seat_changed -> session must resume without rebuild!
    rt.seats.writeSeat(room.id, USER_SEAT_HOLDER, 'spectator');
    rt.messages.append({
      channelId: room.id, meetingId: null, authorId: 'system', authorKind: 'system', role: 'system',
      content: CHAT_SEAT_CHANGED_CODE, meta: { chatSeatChanged: { seat: 'spectator' } },
    });
    const adv = rt.messages.append({
      channelId: room.id, meetingId: null, authorId: 'system', authorKind: 'system', role: 'system',
      content: CHAT_ROUND_ADVANCED_CODE, meta: { chatRoundAdvanced: {} },
    });
    await rt.startRound(room, adv, 'advance');

    const secondCall = rt.callsFor('bob')[1]!;
    expect(secondCall.resumed).toBe(`session:${room.id}:bob`);
    expect(secondCall.hint).toContain(SPECTATOR_WHISPER_SENTENCE);
    expect(secondCall.hint).toContain(ADVANCE_ROUND_LINE);
  });

  it('seat_changed lines have no "human" and no providerId', () => {
    expect(SEAT_LEFT_LINE('Mina')).toBe('[Room notice] "Mina" left the conversation.');
    expect(SEAT_JOINED_LINE('Mina')).toBe('[Room notice] "Mina" joined the conversation.');
    expect(SEAT_LEFT_LINE('Mina')).not.toMatch(/human|provider/i);
    expect(SEAT_JOINED_LINE('Mina')).not.toMatch(/human|provider/i);
  });
});
