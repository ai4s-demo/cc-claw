import { MessageRouter } from '../src/router';
import type { PlatformMessage } from '@claw/shared';

function makeMsg(overrides?: Partial<PlatformMessage>): PlatformMessage {
  return {
    text: 'hello',
    userId: 'user-1',
    userName: 'User 1',
    conversationId: 'conv-1',
    platform: 'feishu',
    agentId: '',
    replyContext: null,
    ...overrides,
  };
}

describe('MessageRouter', () => {
  beforeEach(() => {
    jest.spyOn(process.stdout, 'write').mockReturnValue(true);
    jest.spyOn(process.stderr, 'write').mockReturnValue(true);
  });

  afterEach(() => {
    jest.restoreAllMocks();
  });

  it('returns default agent when no rules match and no agentId on message', () => {
    const router = new MessageRouter('default-agent', ['default-agent', 'other']);
    expect(router.route(makeMsg())).toBe('default-agent');
  });

  it('uses agentId from message if it is a valid agent', () => {
    const router = new MessageRouter('default-agent', ['default-agent', 'ops-assistant']);
    expect(router.route(makeMsg({ agentId: 'ops-assistant' }))).toBe('ops-assistant');
  });

  it('falls back to default when message agentId is not in available agents', () => {
    const router = new MessageRouter('default-agent', ['default-agent']);
    expect(router.route(makeMsg({ agentId: 'unknown-agent' }))).toBe('default-agent');
  });

  it('matches routing rule by platform', () => {
    const router = new MessageRouter('default-agent', ['default-agent', 'slack-agent'], [
      { match: { platform: 'slack' }, agentId: 'slack-agent' },
    ]);
    expect(router.route(makeMsg({ platform: 'slack', agentId: '' }))).toBe('slack-agent');
    expect(router.route(makeMsg({ platform: 'feishu', agentId: '' }))).toBe('default-agent');
  });

  it('matches routing rule by keyword', () => {
    const router = new MessageRouter('default-agent', ['default-agent', 'deploy-agent'], [
      { match: { keyword: 'deploy' }, agentId: 'deploy-agent' },
    ]);
    expect(router.route(makeMsg({ text: 'please deploy the app', agentId: '' }))).toBe('deploy-agent');
    expect(router.route(makeMsg({ text: 'hello', agentId: '' }))).toBe('default-agent');
  });

  it('matches routing rule by channel', () => {
    const router = new MessageRouter('default-agent', ['default-agent', 'ops-agent'], [
      { match: { channel: 'ops-channel' }, agentId: 'ops-agent' },
    ]);
    expect(router.route(makeMsg({ conversationId: 'ops-channel', agentId: '' }))).toBe('ops-agent');
  });

  it('applies rules in order, first match wins', () => {
    const router = new MessageRouter('default-agent', ['default-agent', 'agent-a', 'agent-b'], [
      { match: { keyword: 'hello' }, agentId: 'agent-a' },
      { match: { keyword: 'hello' }, agentId: 'agent-b' },
    ]);
    expect(router.route(makeMsg({ text: 'hello world', agentId: '' }))).toBe('agent-a');
  });
});
