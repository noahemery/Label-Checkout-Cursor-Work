import { describe, expect, it } from 'vitest';
import { DEFAULT_SETTINGS, parseSettings } from './settings';

describe('parseSettings — startFullscreen', () => {
  it('is off for a station that never set it', () => {
    expect(parseSettings(null).startFullscreen).toBe(false);
    expect(parseSettings(JSON.stringify({ soundEnabled: false })).startFullscreen).toBe(false);
  });

  it('keeps an explicit on', () => {
    expect(parseSettings(JSON.stringify({ startFullscreen: true })).startFullscreen).toBe(true);
  });

  it('treats anything other than true as off', () => {
    expect(parseSettings(JSON.stringify({ startFullscreen: 'yes' })).startFullscreen).toBe(false);
  });

  it('defaults to off', () => {
    expect(DEFAULT_SETTINGS.startFullscreen).toBe(false);
  });
});
