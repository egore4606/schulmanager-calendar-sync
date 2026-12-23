import assert from "node:assert/strict";
import test from "node:test";
import { SchoolInfo, htmlToText } from "../src/school-info.mjs";

const file = (name) =>
  JSON.stringify([1, "letters", "file-id", "secret-key", "application/pdf", 1234, name]);

function createInfo(endpoints, { sessions = [] } = {}) {
  const calls = [];
  const api = {
    getBundleVersion: async () => "synthetic",
    getCurrentStudent: async () => ({ id: 9, firstname: "Example" }),
    callEndpoint: async (moduleName, endpointName, parameters) => {
      calls.push(endpointName);
      const result = endpoints[endpointName];
      return typeof result === "function" ? result(parameters) : result;
    }
  };
  const info = new SchoolInfo({
    createApi: async (bundleVersion) => {
      sessions.push(bundleVersion);
      return api;
    },
    now: () => new Date("2026-05-04T10:00:00Z")
  });
  return { info, calls };
}

const letter = (id, readTimestamp = "2026-05-01T00:00:00Z") => ({
  id,
  title: `Letter ${id}`,
  sentDate: "2026-05-01T00:00:00Z",
  studentStatuses: [{ studentId: 9, readTimestamp }]
});

test("letters are paged without repeating the lookahead entry", async () => {
  const all = Array.from({ length: 20 }, (_, index) => letter(index + 1));
  const { info } = createInfo({
    "get-letters": ({ offset }) => all.slice(offset, offset + 16)
  });
  const { letters } = await info.listLetters({ limit: 100 });
  assert.deepEqual(letters.map(({ id }) => id), all.map(({ id }) => id));
});

test("an unread letter is opened only with explicit permission", async () => {
  const { info, calls } = createInfo({
    "get-letters": [letter(1, null)],
    "get-letter-for-reading": { text: "<p>Hello</p>", attachments: [] }
  });
  await assert.rejects(info.readLetter({ letterId: 1 }), /unread/);
  await assert.rejects(
    info.getAttachmentLink({ source: "letter", parentId: "1", attachmentId: "1" }),
    /unread/
  );
  assert.ok(!calls.includes("get-letter-for-reading"));

  const opened = await info.readLetter({ letterId: 1, allowMarkAsRead: true });
  assert.equal(opened.text, "Hello");
});

test("letters list attachments without the file key and omit student data", async () => {
  const { info } = createInfo({
    "get-letters": [letter(1)],
    "get-letter-for-reading": {
      text: "Text",
      attachments: [{ id: 4, file: file("form.pdf") }],
      studentStatuses: [{ student: { lastname: "Private" } }]
    },
    "get-remote-storage-url": "https://school.example/"
  });
  const result = await info.readLetter({ letterId: 1 });
  assert.deepEqual(result.attachments, [
    { id: 4, name: "form.pdf", type: "application/pdf", sizeBytes: 1234 }
  ]);
  assert.doesNotMatch(JSON.stringify(result), /secret-key|Private/);

  const link = await info.getAttachmentLink({
    source: "letter",
    parentId: "1",
    attachmentId: "4"
  });
  const [prefix, encoded] = link.url.split("/download-file/");
  assert.equal(prefix, "https://school.example");
  assert.equal(Buffer.from(decodeURIComponent(encoded), "base64").toString(), file("form.pdf"));
});

test("conversations are filtered and sorted, and reading does not change read state", async () => {
  const subscription = (id, subject, lastMessageTimestamp, unreadCount = 0) => ({
    id,
    unreadCount,
    thread: { subject, senderString: "Teacher", recipientString: "", lastMessageTimestamp }
  });
  const { info, calls } = createInfo({
    "get-subscriptions": [
      subscription("a", "Trip", "2026-05-01"),
      subscription("b", "Club", "2026-05-03", 2),
      subscription("c", "Trip costs", "2026-05-02")
    ],
    "get-messages-by-subscription": {
      hasMoreMessages: false,
      messages: [
        { id: "2", createdAt: "2026-05-02", text: "second", sender: { firstname: "A", lastname: "B" } },
        { id: "1", createdAt: "2026-05-01", text: "first", sender: null }
      ]
    }
  });
  const ids = async (args) => (await info.listConversations(args)).conversations.map(({ id }) => id);
  assert.deepEqual(await ids(), ["b", "c", "a"]);
  assert.deepEqual(await ids({ query: "trip" }), ["c", "a"]);
  assert.deepEqual(await ids({ unreadOnly: true }), ["b"]);

  const { messages } = await info.readConversation({ conversationId: "b" });
  assert.deepEqual(messages.map(({ text, sender }) => [text, sender]), [
    ["first", ""],
    ["second", "A B"]
  ]);
  const latest = await info.readConversation({ conversationId: "b", limit: 1 });
  assert.deepEqual(latest.messages.map(({ text }) => text), ["second"]);
  assert.equal(latest.olderMessagesAvailable, true);
  assert.deepEqual([...new Set(calls)], ["get-subscriptions", "get-messages-by-subscription"]);
});

test("the discovered session is reused until reset", async () => {
  const sessions = [];
  const { info } = createInfo({ "get-homework": [] }, { sessions });
  await info.getHomework();
  await info.getHomework();
  assert.deepEqual(sessions, [undefined, "synthetic", "synthetic"]);
  info.reset();
  await info.getHomework();
  assert.equal(sessions.filter((version) => version === undefined).length, 2);
});

test("htmlToText keeps structure, links and special characters", () => {
  assert.equal(
    htmlToText(
      '<p>Gr&uuml;&szlig;e &amp; Info</p><ul><li>One</li><li>Two</li></ul><a href="https://school.example/x">Form</a><script>bad()</script>'
    ),
    "Grüße & Info\n\n- One\n- Two\nForm (https://school.example/x)"
  );
  assert.equal(htmlToText("&amp;lt; &#x41;&#66;"), "&lt; AB");
  assert.equal(htmlToText("1 < 2 and 3 > 2<br>next &unknown;"), "1 < 2 and 3 > 2\nnext &unknown;");
  assert.equal(
    htmlToText('<a href="https://school.example/?a=1&amp;b=2">https://school.example/?a=1&amp;b=2</a>'),
    "https://school.example/?a=1&b=2"
  );
  assert.equal(htmlToText("<scr<script>x</script>ipt>text<STYLE>p{}</STYLE> end"), "xipt>text end");
  assert.equal(htmlToText("unfinished <b"), "unfinished <b");
  assert.equal(htmlToText(null), "");
  assert.equal(htmlToText("&eacute;&agrave;&Oslash;&middot;&yuml;&nbsp;&constructor;"), "éàØ·ÿ &constructor;");
});
