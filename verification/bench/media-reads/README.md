# Media of a long thread

Media finds its pictures by reading a thread's messages. It keeps what it found and up to which message it read
(`plugins/artifacts/src/media-reads.ts`), so a thread is read once, in small steps, and later only its new messages are.

```sh
node verification/bench/media-reads/reads.ts [--messages 70000]
```

## First page

A scratch thread with 10,000 text messages followed by a picture took 10,001 rows to show the picture before the
change (fleet run `c0f65182b721e476`). The first page now takes 50 rows, the next page takes another 50 and
reopening takes zero (`ce7663c230ffb8e5`, `plugins/artifacts/test/media.test.ts`). The benchmark records
`firstRows` and follows every cursor to measure a complete read separately.

## Previous reader

A scratch database on emi (a shared fleet host with other work on it), one run, 2026-12-26. One message in fifty names a
picture, one in eight carries 2 KB. The panel asks again 250 ms after an answer that is not the whole thread yet; those
waits are in the whole time. "Standstill" is the longest time in which nothing else in the process ran, seen by a timer
of 1 ms: about 2 ms is the timer itself.

| messages | opening                 | messages read | first answer, ms | whole, ms | longest statement, ms | longest standstill, ms |
| -------- | ----------------------- | ------------- | ---------------- | --------- | --------------------- | ---------------------- |
| 1,000    | first                   | 1,000         | 66               | 66        | 0.3                   | 9.3                    |
|          | second                  | 0             | 1.8              | 1.8       | 0.6                   | 1.9                    |
|          | after a restart         | 0             | 1.8              | 1.8       | 0.2                   | 1.9                    |
|          | after five new messages | 5             | 3.3              | 3.3       | 0.5                   | 1.9                    |
| 10,000   | first                   | 10,000        | 446              | 446       | 0.8                   | 10.3                   |
|          | second                  | 0             | 3.7              | 3.7       | 0.1                   | 2.0                    |
|          | after a restart         | 0             | 3.4              | 3.4       | 0.2                   | 1.9                    |
|          | after five new messages | 5             | 3.2              | 3.2       | 0.1                   | 1.4                    |
| 70,000   | first                   | 70,000        | 1,019            | 3,250     | 1.3                   | 9.1                    |
|          | second                  | 0             | 12.9             | 12.9      | 0.9                   | 4.6                    |
|          | after a restart         | 0             | 13.1             | 13.1      | 0.8                   | 4.7                    |
|          | after five new messages | 5             | 17.9             | 17.9      | 0.7                   | 9.6                    |

The messages of the script are short, so real threads cost more.

## Plans

Each statement of a reading searches an index:

- messages: `sqlite_autoindex_messages_2 (thread_id=? AND seq>?)`
- the reading: `sqlite_autoindex_artifact_media_reads_1 (thread=? AND reader=?)`
- what it found: the primary key of `artifact_media_found (read_id=?)`
