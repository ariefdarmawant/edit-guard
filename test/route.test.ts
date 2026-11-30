// Uses the real @forge/api `route` (no mock). It is a pure tagged template and imports without
// any Forge runtime context.
import { describe, expect, it } from 'vitest';
import { route } from '@forge/api';

describe('real route() with hostile ids', () => {
  it('refuses a path-traversal page id', () => {
    const id = '1/../../admin?x=y';
    expect(() => route`/wiki/api/v2/pages/${id}`).toThrow(/path manipulation/);
  });

  it('accepts a normal numeric id', () => {
    expect(route`/wiki/api/v2/pages/${'98765'}?version=${4}&body-format=storage`.value).toBe(
      '/wiki/api/v2/pages/98765?version=4&body-format=storage',
    );
  });
});
