# Try federation with a friend who runs their own installation

Two people, two installations, one throwaway thread. You share that one thread with your friend. They read it, post
in it and follow it live from their own `notre`. Then you take the share back and look at the audit. About 20 minutes.
Every step was run between two installations on two machines on 2026-12-30 (scratch homes, see
[the federation README](../../plugins/federation/README.md#status)). Lines marked _unverified_ were not part of that run.

**Words.** The **owner** creates the thread and keeps it: their installation is the only one that writes it (the
**host**). The **guest** is the friend: they call the owner's installation, and their own database keeps none of the
thread's messages.

## Before you start: who can reach whom

Every call goes **from the guest to the host**: reading, posting, following, a shared agent. Only the host must be
reachable. Pick one:

1. **The guest can open your address** (same network, a Tailscale or WireGuard network you both join, or a port you
   forward): you are the owner, as written below.
2. **Only your friend's server is reachable** (a VPS, say): swap the roles. Your friend runs the owner steps and you
   run the guest steps.
3. Neither side is reachable: federation can go through the relay (`relays://…`). _Unverified_ between two machines;
   do not start the trial with it.

Federation speaks plain HTTP. Signatures stop anyone from forging or replaying a call, but they do not hide its
contents. Across the internet, put it behind a TLS proxy or a private network (Tailscale, WireGuard), not a bare open
port.

## What crosses, and what never does

| Goes to your friend                                                                        | Comes to you                                   | Never leaves its installation                                                   |
| ------------------------------------------------------------------------------------------ | ---------------------------------------------- | ------------------------------------------------------------------------------- |
| The shared thread's title and messages, with the author names and keys                     | Your friend's person key (`did:key:…`)         | Every other thread, project, file and setting                                   |
| Your installation's key and the address you publish (`federation.publicUrl`)               | Their messages in that thread, on your machine | Model accounts, API keys, `secret:` values, the `notre serve` token or password |
| Only if you also share an agent: its name, model and description, its replies and progress | One audit row for each call they make          | The databases: no one copies the other's                                        |

Everything that leaves goes through the redaction rules first: API keys, tokens, private keys, passwords in URLs and
your home folder (written `~`) are replaced. See them with `notre redaction preview '<text>'`. The rules catch accidents,
not every secret: do not paste one into the shared thread.

## Steps

`<…>` is something you fill in. Run the commands where the step says: **owner**, **guest** or **both**.

1. **Both: turn federation on.**

   ```sh
   notre plugins enable federation
   notre config set federation.publicUrl http://<the address the other side reaches you at>:<your notre serve port>
   ```

   Then restart `notre serve`. A server bound to `0.0.0.0` or to a random port (`--port 0`) refuses to boot without
   `federation.publicUrl`. The guest needs it too, even when the owner never dials them.

2. **Both: check it.** `notre federation id` prints three lines: your installation's key, the address you publish and
   `enabled true`.

3. **Guest: make your person key and send it to the owner.** First read the name local calls run as:
   `notre config get participant`. Then create a key with that same name:

   ```sh
   notre ops run identities.ensure '{"name":"<that participant id>"}'
   ```

   It prints `{"did": "did:key:z6Mk…"}`. Send that `did:key:…` to the owner (chat, mail). It is public, not a
   secret. _Unverified:_ an installation whose participant is still the default `local`. The run used a named
   participant.

4. **Owner: make the throwaway thread.** Do not share a real one.

   ```sh
   notre threads new "Federation trial (throwaway)"      # prints the thread id
   notre threads send <thread id> 'hello from <you>'
   ```

5. **Owner: share it with that key, for 24 hours.**

   ```sh
   notre share <thread id> --with <guest did:key>
   ```

   The first line is the invitation (one JSON line). Below it come the `notre://…` id of the thread, the key it is for,
   the rights (`send, list, watch`) and when it ends. `--ops list,watch` gives read-only. Send the JSON line to your
   friend. It only works with their key, so someone else who sees it can do nothing with it.

6. **Guest: accept it.**

   ```sh
   notre accept '<the JSON line>'
   notre threads remote list            # the notre://… thread, the owner's address, the rights, the end
   ```

7. **Guest: use it.** In the CLI:

   ```sh
   notre threads messages <notre://… id>
   notre threads send <notre://… id> 'hi from <friend>'
   notre threads tail <notre://… id>    # follows it live; Ctrl-C stops
   ```

   In the web UI, the thread shows in the list with a `remote` chip. Open it to read and reply.

8. **Owner: watch the other side arrive.** `notre threads tail <thread id>` shows your friend's message with their name
   and key. Post again, and it shows on their `tail` within a second.

9. **Owner, optional: share an agent.** This runs on **your** model accounts and spends your tokens. Your approvals and
   budgets still apply. Skip it unless you want to try it.

   ```sh
   notre agents share default --with <guest did:key> --scope invoke
   ```

   The guest runs `notre peers discover <owner address> --accept`, then
   `notre agents remote run notre://<owner key>/agent/default --text '<a question>'`. Only the reply comes back.

10. **Owner: see who did what.**

    ```sh
    notre shares list       # every share you gave: id, thread or agent, key, rights, end
    notre shares audit      # newest first: granted, allowed and denied calls with the caller's key, revoked
    ```

    While your friend runs `tail`, the audit gets about one row a second (fixed later, work item `sxtn24fm`).

11. **Owner: take it back.**

    ```sh
    notre shares revoke <share id from the list> --yes
    ```

    The guest's next call fails with "capability was revoked by the owner". To share again, repeat step 5. The guest
    accepts the new invitation.

## Undo everything

**Owner:**

1. `notre shares list`, then `notre shares revoke <id> --yes` for each share still live. A share also ends by itself
   after 24 hours.
2. `notre threads archive <thread id>`, if you want the throwaway thread out of your list.
3. `notre config unset federation.publicUrl` and `notre plugins disable federation`, then restart `notre serve`. Stop
   any port forward or proxy you opened for the trial.

**Guest:** `notre plugins disable federation`, then `notre config unset federation.publicUrl` and restart `notre serve`.

**What stays, on purpose:** history is kept, so nothing is erased. The installation and person keys stay in each database, and
so do the audit rows on the owner. On the guest, the accepted share stays listed until it expires: a guest cannot yet
remove one it accepted (work item `427xs47y`). No message of the thread is stored there.

## If something fails

| You see                                                      | Do                                                                                                         |
| ------------------------------------------------------------ | ---------------------------------------------------------------------------------------------------------- |
| `notre federation id` says federation is off                 | Step 1 on that installation, then restart `notre serve`.                                                   |
| `notre serve` refuses to boot, naming `federation.publicUrl` | Set it (step 1): a `0.0.0.0` bind or a random port needs it.                                               |
| The guest's call hangs, then fails as unreachable            | The owner's address is not reachable from the guest: check with `curl <address>` from the guest's machine. |
| `capability was revoked by the owner`                        | The owner revoked it, or it expired: ask for a new invitation.                                             |
| `notre accept` refuses: the key does not live here           | The owner shared with another key: send the output of step 3 again.                                        |
