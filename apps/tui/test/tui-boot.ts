import { registerTuiBoot } from '@notrecode/cli-plugin/testing/tui-registry'
import { localConnection } from '@notrecode/sdk'

export type { Connection } from '@notrecode/sdk/client'

import { TuiActions } from '../src/app/actions.ts'
import { runCommand } from '../src/app/commands.ts'
import { Layout } from '../src/app/layout.ts'
import { Lists } from '../src/app/lists.ts'
import { step } from '../src/app/loop.ts'
import { emptyField, TuiModel } from '../src/app/model.ts'
import { ScreenRegistry } from '../src/app/screens/index.ts'
import { Slash } from '../src/app/slash.ts'
import { darkTheme } from '../src/app/theme.ts'
import { emptyLive, Timeline, timelineItems } from '../src/app/timeline.ts'
import { Update } from '../src/app/update.ts'
import { view } from '../src/app/view.ts'
import { loopFrame, tuiLoop } from '../src/loop-host.ts'
import { Paint } from '../src/render/paint.ts'
import { Canvas } from '../src/render/screen.ts'
import { Text } from '../src/render/text.ts'
import { runTui } from '../src/runtime.ts'
import { sceneConnection } from '../sandbox/connection.ts'
import { SceneIndex, SceneKernel } from '../sandbox/viewer.ts'
import { bootedConnection, loadedBuiltins, threadScreenBuiltins } from './booted-connection.ts'
import { demoPlugin, keyInput, makeFrames, makeRawDriver, makeTestTerminal, scratchHome } from './harness.ts'
import { atScratch, callsUntil, frameMatching, settledFrame } from './screen-frames.ts'

export const tuiBoot = {
  tuiLoop,
  loopFrame,
  runTui,
  TuiModel,
  emptyField,
  TuiActions,
  step,
  view,
  darkTheme,
  ScreenRegistry: {
    of: ScreenRegistry.of,
    remember: ScreenRegistry.remember,
    loader: ScreenRegistry.loader,
    entries: ScreenRegistry.entries,
    /**
     * A screen as it is before anyone opened it. Test files share one worker and so one registry: a test about the first
     * opening says so itself, whatever ran before it. The app never unloads a screen, so this reaches in from the test side.
     */
    forget: (id: string): void => void ScreenRegistry['loaded'].delete(id),
  },
  runCommand,
  Layout,
  Canvas,
  Paint,
  Text,
  Lists,
  Slash,
  Update,
  Timeline,
  timelineItems,
  emptyLive,
  makeTestTerminal,
  makeFrames,
  scratchHome,
  demoPlugin,
  makeRawDriver,
  keyInput,
  frameMatching,
  callsUntil,
  atScratch,
  settledFrame,
  sceneConnection,
  SceneIndex,
  SceneKernel,
  localConnection,
  bootedConnection,
  loadedBuiltins,
  threadScreenBuiltins,
} as const

registerTuiBoot(tuiBoot)
