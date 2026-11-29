import { describe, expect, it } from 'vitest';
import { RelationshipService } from '../src/services/relationship.js';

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
