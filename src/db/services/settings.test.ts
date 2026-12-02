import { describe, expect, it } from 'vitest';
import { DEFAULT_SETTINGS, withDefaults } from './settings';

describe('withDefaults mobileNav migration', () => {
  it('new installs get notes', () => {
    expect(withDefaults(undefined).mobileNav).toEqual(['today', 'tasks', 'habits', 'notes']);
    expect(DEFAULT_SETTINGS.mobileNav).toContain('notes');
  });
  it('migrates the old default', () => {
    expect(withDefaults({ mobileNav: ['today', 'tasks', 'habits', 'finance'] }).mobileNav).toEqual(['today', 'tasks', 'habits', 'notes']);
  });
  it('keeps customised lists', () => {
    expect(withDefaults({ mobileNav: ['today', 'finance'] }).mobileNav).toEqual(['today', 'finance']);
    expect(withDefaults({ mobileNav: ['notes', 'tasks', 'habits', 'finance'] }).mobileNav).toEqual(['notes', 'tasks', 'habits', 'finance']);
  });
});
