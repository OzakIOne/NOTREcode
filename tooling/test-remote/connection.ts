/** The calls of `host.sh` that stay open until a run starts, ends or their time is over. */
const staysOpen: ReadonlySet<string> = new Set(['wait', 'started'])

/**
 * How the test queue's client reaches a host. The first call opens the connection and the later ones of every workspace on
 * this machine go through it, so a call costs one round trip instead of a new handshake. The shared connection ends by
 * itself after ten idle minutes, and within 15 s when the network under it froze. A host takes ten sessions on one
 * connection (`MaxSessions`) and ssh opens another for each call past them, so the calls that stay open share a
 * connection of their own: on the same one they took every place, and each short call paid for a handshake.
 *
 * The tag tells ssh settings that share connections themselves that this call brings its own: without it, such settings
 * on the owner's Mac ran eight commands before each call and then declined. An ssh older than 9.4 has no tags and ignores
 * it; that option replaces the one in the person's own settings, so it repeats the name people most often put there.
 */
export const sshArgs = (sshTarget: string, command: string, connectSeconds: number, verb = ''): ReadonlyArray<string> => [
  '-T',
  ...[
    'BatchMode=yes',
    `ConnectTimeout=${String(connectSeconds)}`,
    'ForwardAgent=no',
    'ControlMaster=auto',
    'ControlPersist=600',
    `ControlPath=~/.ssh/notrecode-${staysOpen.has(verb) ? 'wait' : 'test'}-%C`,
    'ServerAliveInterval=5',
    'ServerAliveCountMax=3',
    'IgnoreUnknown=Tag,UseKeychain',
    'Tag=shared',
  ].flatMap(option => ['-o', option]),
  '--',
  sshTarget,
  command,
]
