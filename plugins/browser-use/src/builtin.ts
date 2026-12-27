import { Schema } from 'effect'
import { browseVersion } from './version.ts'

const BrowserUseConfig = Schema.Struct({
  sites: Schema.optionalKey(
    Schema.Array(Schema.String.check(Schema.isPattern(/^https?:\/\/[a-z0-9.-]+(?::\d+)?$/u))).annotate({
      description: 'The sites agents may use in your Chrome, each as `https://example.com`. Empty by default: no site at all.',
    }),
  ),
  command: Schema.optionalKey(Schema.NonEmptyString).annotate({
    description: 'The OpenCode Browse command, when it is not `browse` on the PATH.',
  }),
})
type BrowserUseConfig = typeof BrowserUseConfig.Type

/**
 * The `browser-use` built-in entry, as data (`chrome.*`). Off by default: it reaches the sites a person is signed in to.
 * Only a person turns it on, names the sites or changes the command that is run.
 */
export const browserUseBuiltin = {
  id: 'browser-use',
  description:
    'Your own Chrome, for agents, through the OpenCode Browse extension: they use the sites you list, in a tab of their own with your sign-ins. You are asked before the first page and before each button. A button whose words look like paying or sending is marked, as a best effort, so read what you allow.',
  enabledByDefault: false,
  config: BrowserUseConfig,
  personSettings: ['enabled', 'sites', 'command'],
  manifest: {
    name: 'Browser use',
    tags: ['agents'] as const,
    area: 'models' as const,
    requires: { plugins: ['threads'] },
    capabilities: { operations: ['chrome.*'], permissions: ['process'] as const },
    // Every step is the person's own: none installs anything for them, and an unattended setup leaves them all.
    onboarding: [
      {
        id: 'browse',
        title: 'Install OpenCode Browse',
        hint: 'Browse is the program that reaches your Chrome. Run this command in a terminal on the computer Chrome runs on.',
        check: { operation: 'chrome.status', path: 'installed' },
        command: `npm install -g @opencode/browse@${browseVersion}`,
        note: `If the terminal does not know npm, install Node.js from nodejs.org first. Only version ${browseVersion} is accepted: it is the one tried with this plugin.`,
        unattended: 'leave' as const,
        firstRun: false,
      },
      {
        id: 'extension',
        title: 'Add its extension to Chrome and pair it',
        hint: 'The extension can read and change every site you open. The sites you allow in the last step limit NOTREcode’s agents, not the extension, so remove it when you do not use it. Open Chrome, run this command in a terminal, then follow its two steps in Chrome.',
        check: { operation: 'chrome.status', path: 'connected' },
        command: 'browse install --agent none',
        unattended: 'leave' as const,
        firstRun: false,
      },
      {
        id: 'sites',
        title: 'Allow the first site',
        hint: 'Open the setting and type a site, like https://example.com, then press Enter. Agents can open the sites you list and no other. You are asked before the first page and before an agent presses any button.',
        check: { operation: 'chrome.status', path: 'sites' },
        action: {
          operation: 'config.set',
          input: { key: 'browser-use.sites', value: ['{{site}}'] },
          label: 'Allow this site',
          prompts: [{ key: 'site', label: 'Site (https://example.com)' }],
        },
        unattended: 'leave' as const,
        firstRun: false,
      },
    ],
  },
  notificationKinds: async () => (await import('./notification.ts')).chromeNotificationKinds,
  // Imported lazily: a boot with the entry off never evaluates the plugin.
  load: async (config: BrowserUseConfig) => {
    const { browserUsePlugin } = await import('./plugin.ts')
    return [browserUsePlugin(config)]
  },
}
