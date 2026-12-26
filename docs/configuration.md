# Configuration

Every setting is an environment variable. The full list is in [deploy.md](deploy.md#environment-variables).

## Events

Set `EVENTS_URL` to hear about an answer without opening the dashboard. The server then sends a `POST`
to that address each time a client answers a pinned link:

```json
{"event":"answer","decision":"looks-good"}
```

- `decision` is `looks-good` or `needs-changes`. A client who only wrote a note sends no `decision`.
- There is nothing else in it: no title, no link, no name and none of the client's words. To read the
  answer, open the dashboard or ask the [API](api.md).
- Later versions can send other events to the same address. A receiver should ignore an `event` it does
  not know.
- The same answer sent twice is posted once. A receiver that answers late can get the same event twice.
- The client never waits for it. The server waits 5 seconds for the receiver and tries once more after a
  minute. Then it drops the event and writes one line to the log. Redirects are not followed.
- Events are held in memory, one post at a time and at most 100 of them. A restart drops those that wait.
- Without `EVENTS_URL` nothing is sent.

### Example: a push notification

Any service that takes a `POST` works. With [ntfy](https://ntfy.sh), pick a topic name that nobody can
guess, subscribe to it on your phone, and set:

```sh
EVENTS_URL=https://ntfy.sh/your-long-random-topic-name
```

The notification shows the JSON above. Anyone who knows the topic name can read it, so keep it to
yourself.
