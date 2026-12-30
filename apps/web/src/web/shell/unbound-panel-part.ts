import { pagePart } from '@notrecode/web-plugin/page-part'

export const UnboundPanelChild = pagePart('UnboundPanel', () => import('./unbound-panel.ts').then(module => module.UnboundPanel))
