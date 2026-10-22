import { afterEach, describe, expect, it } from 'vitest';
import type { Message } from '../../../shared/message-types';
import { ChatVoteRepository } from '../../meetings/chat-vote-repository';
import { ChatVoteProposalFlow } from '../chat-vote-proposal-flow';
import {
  createChatRuntime, modelFacingText, privateReply, publicReply, reply, roomTurn, type ChatRuntime,
} from './chat-runtime-harness';

const opened: ChatRuntime[] = [];
afterEach(() => { for (const rt of opened.splice(0)) rt.close(); });

/** A room with x and y, the proposal flow on the message event as in bootstrap. */
function proposalRoom(insertOpen?: () => number) {
  const rt = createChatRuntime({ api: ['x', 'y'] });
  opened.push(rt);
  const room = rt.createRoom('Room', ['x', 'y']);
  const proposals = new ChatVoteRepository(rt.db).proposals;
  const flow = new ChatVoteProposalFlow({
    channelService: rt.channels, roomService: rt.rooms, messageService: rt.messages,
    proposals: insertOpen ? { insertOpen } : proposals,
  });
  rt.messages.on('message', (message: Message) => flow.onMessage(message));
  const listed = () => proposals.listOpen(room.id).map((item) => [item.proposerName, item.question]).reverse();
  return { rt, room, flow, proposals, listed };
}

describe('AI vote proposals (spec 2026-10-21 unified-vote §6)', () => {
  it('makes one proposal per [##question] of an AI public message, named by the room display name', async () => {
    const { rt, room, listed } = proposalRoom();
    rt.script('x', publicReply('Two ideas: [##Adopt plan A?] and [## Adopt plan B? ]'));
    rt.script('y', publicReply('nothing to add'));
    await rt.sendUser(room, 'ideas?');
    expect(listed()).toEqual([['X', 'Adopt plan A?'], ['X', 'Adopt plan B?']]);
    const row = rt.db.prepare("SELECT proposer_provider_id, message_id, status FROM chat_vote_proposals WHERE question = 'Adopt plan A?'")
      .get() as { proposer_provider_id: string; message_id: string; status: string };
    expect(row.proposer_provider_id).toBe('x');
    expect(row.status).toBe('open');
    expect(rt.observer(room.id).find((m) => m.id === row.message_id)?.content).toContain('[##Adopt plan A?]');
  });

  it('keeps one open proposal per text in a room when an AI repeats it', async () => {
    const { rt, room, listed } = proposalRoom();
    rt.script('x', publicReply('[##Adopt plan A?] [##Adopt plan A?]'), publicReply('Again: [##Adopt plan A?]'));
    rt.script('y', publicReply('[##Adopt plan A?]'), publicReply('ok'));
    await rt.sendUser(room, 'one');
    await rt.sendUser(room, 'two');
    expect(listed()).toEqual([['X', 'Adopt plan A?']]);
  });

  it('makes nothing from user messages, whispers, whisper replies, DMs and system rows', async () => {
    const { rt, room, listed } = proposalRoom();
    rt.script('x', roomTurn(null, [['y', 'secret [##From a whisper?]']]), privateReply('reply [##From a reply?]'));
    rt.script('y', privateReply('back [##From a reply too?]'), publicReply('plain'));
    await rt.sendUser(room, 'user text [##From the user?]');
    await rt.sendWhisper(room, 'x', 'hi');
    rt.messages.append({ channelId: room.id, meetingId: null, authorId: 'system', authorKind: 'system',
      role: 'system', content: '[##From a system row?]', meta: { chatError: 'invalid_response' } });
    const dm = rt.channels.createDm('x');
    rt.script('x', reply('dm [##From a DM?]'));
    await rt.responder.handle(rt.messages.append({ channelId: dm.id, meetingId: null, authorId: 'user',
      authorKind: 'user', role: 'user', content: 'hello' }), dm);
    expect(rt.observer(dm.id).some((m) => m.content.includes('[##From a DM?]'))).toBe(true);
    const whispers = rt.observer(room.id).filter((m) => m.visibility === 'whisper').map((m) => m.content).join('\n');
    for (const text of ['[##From a whisper?]', '[##From a reply too?]', '[##From a reply?]']) {
      expect(whispers).toContain(text);
    }
    expect(listed()).toEqual([]);
    expect(rt.db.prepare('SELECT COUNT(*) AS n FROM chat_vote_proposals').get()).toEqual({ n: 0 });
  });

  it('makes nothing in an archived room', () => {
    const { rt, room, flow, listed } = proposalRoom();
    rt.rooms.archive(room.id);
    flow.onMessage({ id: 'late', channelId: room.id, meetingId: null, authorId: 'x', authorKind: 'member',
      role: 'assistant', content: '[##Too late?]', meta: null, createdAt: 1, visibility: 'public' } as Message);
    expect(listed()).toEqual([]);
  });

  it('shows a failed store to the observer as vote_proposal_failed and never to a model', async () => {
    const { rt, room } = proposalRoom(() => { throw new Error('disk full'); });
    rt.script('x', publicReply('[##Adopt plan A?]'), publicReply('next'));
    rt.script('y', publicReply('ok'), publicReply('next'));
    await rt.sendUser(room, 'one');
    expect(rt.notices(room.id)).toEqual(['vote_proposal_failed']);
    await rt.sendUser(room, 'two');
    const later = rt.calls.slice(-2);
    expect(later).toHaveLength(2);
    for (const call of later) {
      expect(modelFacingText(call)).toContain('Adopt plan A?');
      expect(modelFacingText(call)).not.toContain('vote_proposal_failed');
    }
  });

  it('never tells a model whether a proposal was opened or dismissed', async () => {
    const { rt, room, proposals } = proposalRoom();
    rt.script('x', publicReply('[##Adopt plan A?]'), publicReply('next'));
    rt.script('y', publicReply('ok'), publicReply('next'));
    await rt.sendUser(room, 'one');
    const [proposal] = proposals.listOpen(room.id);
    expect(proposals.dismiss(proposal!.id, room.id, Date.now())).toBe(true);
    const before = rt.calls.length;
    await rt.sendUser(room, 'two');
    expect(rt.calls.length).toBe(before + 2);
    for (const call of rt.calls.slice(before)) expect(modelFacingText(call)).not.toMatch(/dismiss|proposal_|opened/i);
  });
});
