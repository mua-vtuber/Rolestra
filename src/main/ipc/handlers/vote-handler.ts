import type { IpcRequest, IpcResponse } from '../../../shared/ipc-types';
import type { ChatVoteService } from '../../meetings/chat-vote-service';

/**
 * `vote:*` handlers (spec 2026-10-21 unified-vote §9). The router checks the
 * room boundary first; these only call the vote service.
 */
let chatVoteAccessor: (() => ChatVoteService) | null = null;

export function setChatVoteServiceAccessor(fn: (() => ChatVoteService) | null): void {
  chatVoteAccessor = fn;
}

function getService(): ChatVoteService {
  if (!chatVoteAccessor) throw new Error('vote handler: chat vote service not initialized');
  return chatVoteAccessor();
}

export function handleVoteList(data: IpcRequest<'vote:list'>): IpcResponse<'vote:list'> {
  return { result: getService().listVotes(data.channelId) };
}

export function handleVoteGet(data: IpcRequest<'vote:get'>): IpcResponse<'vote:get'> {
  return { result: getService().getVote(data.questionId) };
}

export function handleVoteOpen(data: IpcRequest<'vote:open'>): IpcResponse<'vote:open'> {
  return { result: getService().openVote({ channelId: data.channelId, question: data.question,
    participate: data.participate, proposalId: data.proposalId }) };
}

export function handleVoteRestart(data: IpcRequest<'vote:restart'>): IpcResponse<'vote:restart'> {
  return { result: getService().restartVote(data.questionId) };
}

export function handleVoteSubmitBallot(data: IpcRequest<'vote:submitBallot'>): IpcResponse<'vote:submitBallot'> {
  return { result: getService().submitUserBallot({ questionId: data.questionId, vote: data.vote, reason: data.reason }) };
}

export function handleVoteSkipBallot(data: IpcRequest<'vote:skipBallot'>): IpcResponse<'vote:skipBallot'> {
  return { result: getService().skipUserBallot({ questionId: data.questionId }) };
}

export function handleVoteSendResult(data: IpcRequest<'vote:sendResult'>): IpcResponse<'vote:sendResult'> {
  return { result: getService().sendResult(data.questionId) };
}

export function handleVoteListProposals(data: IpcRequest<'vote:listProposals'>): IpcResponse<'vote:listProposals'> {
  return { result: getService().listProposals(data.channelId) };
}

export function handleVoteDismissProposal(
  data: IpcRequest<'vote:dismissProposal'>,
): IpcResponse<'vote:dismissProposal'> {
  return { result: getService().dismissProposal(data.proposalId) };
}
