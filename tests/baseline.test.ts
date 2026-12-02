import { describe, expect, it } from 'vitest';
import {
  BASELINE,
  BIND_REQUEST_TTL_SECONDS,
  CAST_UNDO_TTL_SECONDS,
  PRESENCE_STALE_SECONDS,
  SCENES,
  TERMINAL_CONNECTED_LIMIT,
  isScene,
} from '../src/lib/contracts';

describe('CO-001 baseline contracts', () => {
  it('uses the signed baseline', () => {
    expect(BASELINE).toBe('V3.0.1 / prototype V2.3.11 / CO-001');
  });

  it('keeps the four scene names', () => {
    expect(SCENES).toEqual(['standby', 'music', 'article', 'cast']);
    expect(isScene('standby')).toBe(true);
    expect(isScene('bible')).toBe(false);
  });

  it('matches CO-001 runtime limits', () => {
    expect(TERMINAL_CONNECTED_LIMIT).toBe(4);
    expect(PRESENCE_STALE_SECONDS).toBe(75);
    expect(BIND_REQUEST_TTL_SECONDS).toBe(60);
    expect(CAST_UNDO_TTL_SECONDS).toBe(3);
  });
});
