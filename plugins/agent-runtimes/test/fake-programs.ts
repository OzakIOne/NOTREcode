/**
 * Where one of this package's stand-in coding CLIs, or a folder of recorded answers, sits on disk (`fixtures/<name>`):
 * another plugin's test starts it from here instead of knowing this plugin's folders.
 */
export const fakeProgram = (name: 'claude-live' | 'fake-claude-warm.mjs' | 'fake-cli.mjs' | 'fake-vibe.mjs') => `${import.meta.dirname}/fixtures/${name}`
