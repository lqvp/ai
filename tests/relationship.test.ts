import { describe, expect, it } from 'vitest';
import { RelationshipService } from '../src/services/relationship.js';

describe('RelationshipService.isVerifiedMasterUserId', () => {
  it('requires the configured local master user ID exactly', () => {
    const rel = new RelationshipService(
      { api: async () => [] as never },
      'bot-id',
      'admin',
      'master-uid'
    );

    expect(rel.isVerifiedMasterUserId({ id: 'master-uid', host: null })).toBe(
      true
    );
    expect(rel.isVerifiedMasterUserId({ id: 'other-uid', host: null })).toBe(
      false
    );
    expect(
      rel.isVerifiedMasterUserId({ id: 'master-uid', host: 'remote.example' })
    ).toBe(false);
  });

  it('does not fall back to username when masterUserId is absent', () => {
    const rel = new RelationshipService(
      { api: async () => [] as never },
      'bot-id',
      'admin'
    );

    expect(rel.isVerifiedMasterUserId({ id: 'master-uid', host: null })).toBe(
      false
    );
  });
});

describe('RelationshipService.isFollowing', () => {
  it('handles the object response returned for a single userId', async () => {
    const rel = new RelationshipService(
      { api: async () => ({ isFollowing: true }) as never },
      'bot-id'
    );

    await expect(rel.isFollowing('user-id')).resolves.toBe(true);
  });

  it('continues to handle array responses', async () => {
    const rel = new RelationshipService(
      { api: async () => [{ isFollowing: true }] as never },
      'bot-id'
    );

    await expect(rel.isFollowing('user-id')).resolves.toBe(true);
  });
});
